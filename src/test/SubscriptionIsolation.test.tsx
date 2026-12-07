import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { OhlcHeader } from '../components/chart/OhlcHeader';
import { ChartBuySellWidget } from '../components/chart/ChartBuySellWidget';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { orderBookFormatCache } from '../utils/orderBookFormatCache';
import { backendClient } from '../services/backend-client';
import type { CanonicalCandle, OrderBookSnapshotView } from '../types/market';

describe('OPT-04: Subscription Isolation & Cross-Component Render Propagation', () => {
  let streamCallbacks: ((event: any) => void)[] = [];

  const mockCandle: CanonicalCandle = {
    symbol: 'BTCUSDT',
    timeframe: '15m',
    isComplete: true,
    source: 'LIVE_WS',
    ingestedAt: '2026-11-19T21:40:00.000Z',
    openTimeMs: 1700000000000,
    open: 65000,
    high: 65100,
    low: 64900,
    close: 65050,
    volume: 10.5,
  };

  const mockOrderBook = {
    instrumentId: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    provider: 'BINANCE',
    productType: 'SPOT',
    tickSize: 0.5,
    status: 'SYNCHRONIZED',
    statusReason: null,
    sequence: 1001,
    bestBid: 65000.0,
    bestAsk: 65000.5,
    midpoint: 65000.25,
    spread: 0.5,
    spreadPct: 0.0008,
    totalBidQty: 50.0,
    totalAskQty: 50.0,
    exchangeTimestampMs: Date.now(),
    updatedAtMs: Date.now(),
    requestedDepth: 50,
    supportedMaxDepth: 50,
    bids: Array.from({ length: 50 }, (_, i) => ({
      price: 65000.0 - i * 0.5,
      quantity: 1.0,
      total: i + 1.0,
    })),
    asks: Array.from({ length: 50 }, (_, i) => ({
      price: 65000.5 + i * 0.5,
      quantity: 1.0,
      total: i + 1.0,
    })),
  } as unknown as OrderBookSnapshotView;

  beforeEach(() => {
    streamCallbacks = [];
    (window as any).__componentRenderCounts = {
      orderBookPanel: 0,
      chartWorkspace: 0,
      ohlcHeader: 0,
      rightMarketDock: 0,
      chartBuySellWidget: 0,
    };
    (window as any).__orderBookRowRenderCounts = {
      totalRenders: 0,
      bySide: { ask: 0, bid: 0 },
      byTestId: {},
    };

    orderBookFormatCache.reset();

    (window as any).insiderview = {
      stream: {
        onEvent: vi.fn((cb) => {
          streamCallbacks.push(cb);
          return () => {
            streamCallbacks = streamCallbacks.filter((c) => c !== cb);
          };
        }),
      },
      auth: {},
    };

    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(mockOrderBook);
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      candles: [mockCandle],
    } as any);

    useAppStore.setState({
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '15m',
      activeChartType: 'candlestick',
      instruments: [
        {
          id: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          name: 'Bitcoin',
          dataProvider: 'BINANCE',
          productType: 'SPOT',
          baseCurrency: 'BTC',
          quoteCurrency: 'USDT',
          pricePrecision: 2,
          quantityPrecision: 4,
          tickSize: 0.5,
          minQuantity: 0.0001,
        } as any,
      ],
      candles: [mockCandle],
      latestLiveCandle: mockCandle,
      isOrderBookEnabled: true,
      rightDockTab: 'orderbook',
    });
  });

  afterEach(() => {
    delete (window as any).__componentRenderCounts;
    delete (window as any).__orderBookRowRenderCounts;
    delete (window as any).insiderview;
    vi.restoreAllMocks();
  });

  it('proves that Candle-only updates do NOT trigger OrderBookPanel rerenders', async () => {
    render(<OrderBookPanel />);
    await screen.findByTestId('orderbook-spread-bar');

    // Record baseline render counts
    const obInitialRenders = (window as any).__componentRenderCounts.orderBookPanel;
    expect(obInitialRenders).toBeGreaterThanOrEqual(1);

    // Simulate 10 live candle updates through store (simulating chart receiving candle stream at 4Hz)
    act(() => {
      for (let i = 1; i <= 10; i++) {
        const nextCandle: CanonicalCandle = {
          ...mockCandle,
          close: 65050 + i * 2,
          openTimeMs: mockCandle.openTimeMs + i * 60000,
        };
        useAppStore.getState().recordLiveCandleUpdate(nextCandle);
      }
    });

    // OrderBookPanel must NOT have re-rendered!
    const obFinalRenders = (window as any).__componentRenderCounts.orderBookPanel;
    expect(obFinalRenders).toBe(obInitialRenders);
  });

  it('proves that RightMarketDock does NOT rerender on candle updates with isolated subscriptions', async () => {
    render(<RightMarketDock />);

    const dockInitialRenders = (window as any).__componentRenderCounts.rightMarketDock;
    expect(dockInitialRenders).toBeGreaterThanOrEqual(1);

    // Dispatch candle update that updates tickerSnapshots
    act(() => {
      const nextCandle: CanonicalCandle = {
        ...mockCandle,
        close: 65120,
      };
      useAppStore.getState().recordLiveCandleUpdate(nextCandle);
    });

    // RightMarketDock must NOT re-render because it no longer subscribes to broad tickerSnapshots!
    const dockFinalRenders = (window as any).__componentRenderCounts.rightMarketDock;
    expect(dockFinalRenders).toBe(dockInitialRenders);
  });

  it('proves that OrderBook-only updates do NOT trigger OhlcHeader rerenders', async () => {
    render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin"
        provider="BINANCE"
        timeframe="15m"
        chartType="candlestick"
        pricePrecision={2}
      />
    );

    const ohlcInitialRenders = (window as any).__componentRenderCounts.ohlcHeader;
    expect(ohlcInitialRenders).toBeGreaterThanOrEqual(1);

    // Dispatch 10 live OrderBook updates through stream
    act(() => {
      for (let i = 1; i <= 10; i++) {
        const obUpdate: OrderBookSnapshotView = {
          ...mockOrderBook,
          sequence: 1001 + i,
          bids: mockOrderBook.bids.map((b) => ({ ...b, quantity: b.quantity + 0.1 * i })),
        };
        for (const cb of streamCallbacks) {
          cb({
            type: 'live_orderbook_update',
            isBenchmark: true,
            payload: obUpdate,
          });
        }
      }
    });

    // OhlcHeader must NOT have re-rendered!
    const ohlcFinalRenders = (window as any).__componentRenderCounts.ohlcHeader;
    expect(ohlcFinalRenders).toBe(ohlcInitialRenders);
  });

  it('proves that OrderBook-only updates do NOT trigger ChartBuySellWidget rerenders', async () => {
    useAppStore.setState({
      chartSettings: {
        tradingShowBuySellButtons: true,
      } as any,
      isPaperBuySellWidgetOpen: true,
    });

    render(<ChartBuySellWidget />);

    const widgetInitialRenders = (window as any).__componentRenderCounts.chartBuySellWidget;
    expect(widgetInitialRenders).toBeGreaterThanOrEqual(1);

    // Dispatch OrderBook events
    act(() => {
      for (const cb of streamCallbacks) {
        cb({
          type: 'live_orderbook_update',
          isBenchmark: true,
          payload: mockOrderBook,
        });
      }
    });

    // ChartBuySellWidget must NOT re-render from OrderBook updates
    const widgetFinalRenders = (window as any).__componentRenderCounts.chartBuySellWidget;
    expect(widgetFinalRenders).toBe(widgetInitialRenders);
  });

  it('proves that OhlcHeader receives required candle and crosshair updates', async () => {
    render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin"
        provider="BINANCE"
        timeframe="15m"
        chartType="candlestick"
        pricePrecision={2}
        candles={[mockCandle]}
      />
    );

    expect(screen.getByTestId('ohlc-close')).toHaveTextContent('65050.00');

    // Update crosshair data
    act(() => {
      useAppStore.getState().setCrosshairData({
        timeMs: mockCandle.openTimeMs,
        open: 65000,
        high: 66200,
        low: 64800,
        close: 66100.25,
        change: 1100.25,
        changePercent: 1.69,
        volume: 50.0,
        isBullish: true,
      });
    });

    expect(screen.getByTestId('ohlc-close')).toHaveTextContent('66100.25');
  });

  it('proves that OPT-01, OPT-02, and OPT-03 invariants are fully preserved', async () => {
    render(<OrderBookPanel />);
    await screen.findByTestId('orderbook-spread-bar');

    // OPT-02: Virtualized window renders bounded rows (significantly fewer than 100 logical levels)
    const renderedBids = screen.getAllByTestId(/^orderbook-bid-row-/);
    const renderedAsks = screen.getAllByTestId(/^orderbook-ask-row-/);
    const totalRenderedRows = renderedBids.length + renderedAsks.length;
    expect(totalRenderedRows).toBeLessThan(100);
    expect(totalRenderedRows).toBeGreaterThan(0);

    // Spacers exist
    expect(screen.getByTestId('orderbook-asks-top-spacer')).toBeInTheDocument();
    expect(screen.getByTestId('orderbook-bids-bottom-spacer')).toBeInTheDocument();

    // OPT-03: Format cache is active and populates numbers
    const stats = orderBookFormatCache.getStats();
    expect(stats.totalCalls).toBeGreaterThan(0);
    expect(stats.cacheSize).toBeGreaterThan(0);

    // Numerical correctness check
    expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('65000.00');
    expect(screen.getByTestId('orderbook-ask-row-49')).toHaveTextContent('65000.50');
  });
});
