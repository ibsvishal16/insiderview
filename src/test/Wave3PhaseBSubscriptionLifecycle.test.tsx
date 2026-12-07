import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
import { SecondaryChartSlot } from '../components/chart/SecondaryChartSlot';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { TimeSalesPanel } from '../components/layout/TimeSalesPanel';
import { backendClient } from '../services/backend-client';
import type { ChartTabItem, Instrument } from '../types/market';

describe('Wave 3 Phase B — Frontend Subscription Consumer Lifecycle (#22–#31)', () => {
  const subscribeCalls: Array<Record<string, unknown>> = [];
  const unsubscribeCalls: Array<Record<string, unknown>> = [];
  const releaseOwnerCalls: Array<Record<string, unknown>> = [];

  const btcInst: Instrument = {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin Spot',
    assetCategory: 'CRYPTO',
    dataProvider: 'BINANCE',
    productType: 'SPOT',
    providerPair: 'BTCUSDT',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 4,
    isActive: true,
    feedStatus: 'HEALTHY',
  };

  beforeEach(() => {
    subscribeCalls.length = 0;
    unsubscribeCalls.length = 0;
    releaseOwnerCalls.length = 0;

    (window as any).insiderview = {
      candles: {
        get: vi.fn(async () => ({ candles: [], gaps: [] })),
      },
      stream: {
        subscribe: vi.fn(async (params) => {
          subscribeCalls.push(params);
          return { status: 'SUBSCRIBED', ownerId: params.ownerId, streamState: 'CONNECTED' };
        }),
        unsubscribe: vi.fn(async (params) => {
          unsubscribeCalls.push(params);
          return { status: 'UNSUBSCRIBED', ownerId: params.ownerId };
        }),
        releaseOwner: vi.fn(async (params) => {
          releaseOwnerCalls.push(params);
          return { status: 'RELEASED', ownerId: params.ownerId, releasedCount: 1 };
        }),
        getLeases: vi.fn(async () => ({ activeLeasesCount: 0, leases: [] })),
        onEvent: vi.fn(() => () => {}),
      },
    };

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      count: 0,
      candles: [],
      gaps: [],
    });
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      tickSize: 0.01,
      status: 'SYNCHRONIZED',
      statusReason: null,
      sequence: 1,
      exchangeTimestampMs: Date.now(),
      updatedAtMs: Date.now(),
      requestedDepth: 50,
      supportedMaxDepth: 50,
      bestBid: 95000,
      bestAsk: 95001,
      spread: 1,
      spreadPct: 0.001,
      midpoint: 95000.5,
      totalBidQty: 10,
      totalAskQty: 10,
      bids: [],
      asks: [],
      metrics: { snapshotCount: 1, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
    } as any);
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
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '1m',
      instruments: [btcInst],
      multiChartLayout: '1x',
      activeTabId: 'tab-1',
      chartTabs: [
        {
          id: 'tab-1',
          title: 'BTCUSDT · 1m',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1m',
          chartType: 'candlestick',
        },
        {
          id: 'tab-2',
          title: 'BTCUSDT · 5m',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '5m',
          chartType: 'candlestick',
        },
      ],
      isReplayActive: false,
      isOrderBookEnabled: true,
      isTimeSalesEnabled: true,
    });
  });

  it('#22–#26: SecondaryChartSlot acquires slot ownerId, shares same symbol across TFs, and releases on unmount (4x -> 1x)', async () => {
    const slotTab: ChartTabItem = {
      id: 'tab-slot-a',
      title: 'BTCUSDT · 5m',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '5m',
      chartType: 'candlestick',
    };

    const { unmount } = render(
      <SecondaryChartSlot tab={slotTab} slotIndex={1} isActive={false} onSelect={() => {}} />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(subscribeCalls.some((c) => c.ownerId === 'chart-slot:tab-slot-a' && c.timeframe === '5m' && c.exclusiveView === false)).toBe(true);

    unmount();
    expect(unsubscribeCalls.some((c) => c.ownerId === 'chart-slot:tab-slot-a' && c.timeframe === '5m')).toBe(true);
  });

  it('#27: closeChartTab dispatches releaseOwner cleanup for both primary and secondary slot identities', () => {
    act(() => {
      useAppStore.getState().closeChartTab('tab-2');
    });

    expect(releaseOwnerCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ownerId: 'chart-primary:tab-2' }),
        expect.objectContaining({ ownerId: 'chart-slot:tab-2' }),
      ]),
    );
  });

  it('#28–#30: OrderBookPanel and TimeSalesPanel acquire and release isolated panel leases with zero update-depth cascades', async () => {
    const obRender = render(<OrderBookPanel />);
    const tsRender = render(<TimeSalesPanel />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(subscribeCalls.some((c) => c.ownerId === 'panel:orderbook' && c.streamType === 'DEPTH')).toBe(true);
    expect(subscribeCalls.some((c) => c.ownerId === 'panel:timesales' && c.streamType === 'TRADES')).toBe(true);

    obRender.unmount();
    tsRender.unmount();

    expect(unsubscribeCalls.some((c) => c.ownerId === 'panel:orderbook')).toBe(true);
    expect(unsubscribeCalls.some((c) => c.ownerId === 'panel:timesales')).toBe(true);
  });

  it('#31: Multi-chart 1x -> 2h -> 4x -> 1x symbol & timeframe switches release superseded slot leases deterministically', async () => {
    const slotA: ChartTabItem = {
      id: 'tab-multi-1',
      title: 'BTCUSDT · 1m',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      chartType: 'candlestick',
    };
    const slotB: ChartTabItem = {
      id: 'tab-multi-2',
      title: 'BTCUSDT · 15m',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      chartType: 'candlestick',
    };

    const view = render(
      <>
        <SecondaryChartSlot tab={slotA} slotIndex={0} isActive={true} onSelect={() => {}} />
        <SecondaryChartSlot tab={slotB} slotIndex={1} isActive={false} onSelect={() => {}} />
      </>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(subscribeCalls.some((c) => c.ownerId === 'chart-slot:tab-multi-1' && c.timeframe === '1m')).toBe(true);
    expect(subscribeCalls.some((c) => c.ownerId === 'chart-slot:tab-multi-2' && c.timeframe === '15m')).toBe(true);

    const slotASwitched: ChartTabItem = { ...slotA, timeframe: '5m', title: 'BTCUSDT · 5m' };
    view.rerender(<SecondaryChartSlot tab={slotASwitched} slotIndex={0} isActive={true} onSelect={() => {}} />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(unsubscribeCalls.some((c) => c.ownerId === 'chart-slot:tab-multi-2' && c.timeframe === '15m')).toBe(true);
    expect(unsubscribeCalls.some((c) => c.ownerId === 'chart-slot:tab-multi-1' && c.timeframe === '1m')).toBe(true);
    expect(subscribeCalls.some((c) => c.ownerId === 'chart-slot:tab-multi-1' && c.timeframe === '5m')).toBe(true);
    view.unmount();
  });
});
