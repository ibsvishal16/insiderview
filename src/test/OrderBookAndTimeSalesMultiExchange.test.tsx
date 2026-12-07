import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { TimeSalesPanel } from '../components/layout/TimeSalesPanel';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import { matchesOrderflowTarget, normalizeOrderflowProvider } from '../utils/orderflowTarget';
import { CoinDcxRestAdapter } from '../../electron/feeds/coindcx-rest-adapter';
import { FyersRestAdapter } from '../../electron/feeds/fyers-rest-adapter';
import { LiveEventBatcher } from '../../electron/feeds/live-event-batcher';
import type { OrderBookSnapshotView, TimeSalesResponse } from '../types/market';

const mockCoinDcxBook: OrderBookSnapshotView = {
  instrumentId: 'COINDCX_SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  provider: 'COINDCX_SPOT',
  productType: 'SPOT',
  tickSize: 0.01,
  status: 'SYNCHRONIZED',
  statusReason: null,
  sequence: 700,
  exchangeTimestampMs: 1_760_000_000_000,
  updatedAtMs: 1_760_000_000_000,
  requestedDepth: 50,
  supportedMaxDepth: 50,
  aggregationStep: 0,
  rawBidCount: 2,
  rawAskCount: 2,
  bestBid: 89100.0,
  bestAsk: 89105.0,
  spread: 5.0,
  spreadPct: 0.0056,
  midpoint: 89102.5,
  totalBidQty: 3.5,
  totalAskQty: 2.2,
  bids: [
    { price: 89100.0, quantity: 1.5, total: 1.5 },
    { price: 89095.0, quantity: 2.0, total: 3.5 },
  ],
  asks: [
    { price: 89105.0, quantity: 1.0, total: 1.0 },
    { price: 89110.0, quantity: 1.2, total: 2.2 },
  ],
  metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
};

const mockCoinDcxTape: TimeSalesResponse = {
  instrumentId: 'COINDCX_SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  provider: 'COINDCX_SPOT',
  productType: 'SPOT',
  available: true,
  reason: null,
  count: 2,
  trades: [
    {
      tradeId: 'cdx-1',
      hasExplicitTradeId: true,
      instrumentId: 'COINDCX_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX_SPOT',
      productType: 'SPOT',
      price: 89105.0,
      quantity: 0.42,
      timestampMs: 1_760_000_002_000,
      receiveTimestampMs: 1_760_000_002_020,
      aggressorSide: 'BUY',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'coindcx_rest',
    },
    {
      tradeId: 'cdx-2',
      hasExplicitTradeId: true,
      instrumentId: 'COINDCX_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX_SPOT',
      productType: 'SPOT',
      price: 89100.0,
      quantity: 0.25,
      timestampMs: 1_760_000_001_000,
      receiveTimestampMs: 1_760_000_001_020,
      aggressorSide: 'SELL',
      isOutOfOrder: false,
      isDelayed: false,
      source: 'coindcx_rest',
    },
  ],
};

describe('Multi-Exchange Order Book & Time & Sales (Binance, CoinDCX, FYERS)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    delete (window as any).insiderview;
  });

  it('unlocks CoinDCX Spot & Futures in OrderBookPanel and TimeSalesPanel with COINDCX badge', async () => {
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(mockCoinDcxBook);
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(mockCoinDcxTape);

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'COINDCX_SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        isOrderBookEnabled: true,
        isTimeSalesEnabled: true,
        isReplayActive: false,
        instruments: [
          {
            id: 'COINDCX_SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'BTC/USDT Spot (CoinDCX)',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'COINDCX_SPOT',
            productType: 'SPOT',
            providerSymbol: 'BTCUSDT',
            providerPair: 'B-BTC_USDT',
            pipSize: 0.01,
            pricePrecision: 2,
            quantityPrecision: 4,
            isActive: true,
            feedStatus: 'HTTP_REST',
            lastDiscoveredAt: new Date().toISOString(),
          },
        ],
      });
    });

    render(
      <>
        <OrderBookPanel isCollapsed={false} />
        <TimeSalesPanel isCollapsed={false} />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-panel')).toBeInTheDocument();
      expect(screen.getByTestId('orderbook-header')).toHaveTextContent('COINDCX');
      expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('89100.00');
      expect(screen.getByTestId('timesales-panel')).toBeInTheDocument();
      expect(screen.getByTestId('timesales-header')).toHaveTextContent('COINDCX');
      expect(screen.getByTestId('timesales-row-0')).toHaveTextContent('89105.00');
    });
  });

  it('prevents cross-exchange and cross-segment BTCUSDT leakage in target matching', () => {
    expect(normalizeOrderflowProvider('COINDCX_FUTURES', 'COINDCX_FUTURES:BTCUSDT')).toBe('COINDCX');
    expect(normalizeOrderflowProvider('BINANCE_FUTURES', 'BINANCE_FUTURES:BTCUSDT')).toBe('BINANCE');
    expect(normalizeOrderflowProvider('FYERS', 'FYERS:STOCK:RELIANCE')).toBe('FYERS');

    // CoinDCX Spot target must reject Binance Spot BTCUSDT and CoinDCX Futures BTCUSDT
    const target = {
      instrumentId: 'COINDCX_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX' as const,
      productType: 'SPOT',
    };

    expect(
      matchesOrderflowTarget(
        {
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
        },
        target,
      ),
    ).toBe(false);

    expect(
      matchesOrderflowTarget(
        {
          instrumentId: 'COINDCX_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX_FUTURES',
          productType: 'FUTURES',
        },
        target,
      ),
    ).toBe(false);

    expect(
      matchesOrderflowTarget(
        {
          instrumentId: 'COINDCX:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'COINDCX',
          productType: 'SPOT',
        },
        target,
      ),
    ).toBe(true);
  });

  it('shows honest FYERS login banner and opens FYERS Settings modal when unauthenticated', async () => {
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue({
      ...mockCoinDcxBook,
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      provider: 'FYERS',
      productType: 'STOCK',
      status: 'UNAVAILABLE',
      statusReason: 'FYERS Level-2 order book requires a valid FYERS access token in FYERS Settings.',
      bestBid: null,
      bestAsk: null,
      spread: null,
      spreadPct: null,
      midpoint: null,
      totalBidQty: 0,
      totalAskQty: 0,
      bids: [],
      asks: [],
    });
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      provider: 'FYERS',
      productType: 'STOCK',
      available: false,
      reason: 'FYERS live Time & Sales requires a valid FYERS access token in FYERS Settings.',
      count: 0,
      trades: [],
    });

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'FYERS:STOCK:RELIANCE',
        selectedSymbol: 'RELIANCE',
        isOrderBookEnabled: true,
        isTimeSalesEnabled: true,
        isReplayActive: false,
        isFyersSettingsModalOpen: false,
        instruments: [
          {
            id: 'FYERS:STOCK:RELIANCE',
            symbol: 'RELIANCE',
            displayName: 'Reliance Industries',
            assetCategory: 'STOCK',
            baseCurrency: 'RELIANCE',
            quoteCurrency: 'INR',
            dataProvider: 'FYERS',
            productType: 'STOCK',
            providerSymbol: 'NSE:RELIANCE-EQ',
            providerPair: 'NSE:RELIANCE-EQ',
            pipSize: 0.05,
            pricePrecision: 2,
            quantityPrecision: 0,
            isActive: true,
            feedStatus: 'ACTIVE',
            lastDiscoveredAt: new Date().toISOString(),
          },
        ],
      });
    });

    render(
      <>
        <OrderBookPanel isCollapsed={false} />
        <TimeSalesPanel isCollapsed={false} />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-unavailable-banner')).toBeInTheDocument();
      expect(screen.getByTestId('timesales-unavailable-notice')).toBeInTheDocument();
      expect(screen.getByTestId('timesales-status-badge')).toHaveTextContent('UNAVAILABLE');
    });

    fireEvent.click(screen.getByTestId('orderbook-fyers-auth-btn'));
    expect(useAppStore.getState().isFyersSettingsModalOpen).toBe(true);

    act(() => {
      useAppStore.setState({ isFyersSettingsModalOpen: false });
    });
    fireEvent.click(screen.getByTestId('timesales-fyers-auth-btn'));
    expect(useAppStore.getState().isFyersSettingsModalOpen).toBe(true);
  });

  it('CoinDcxRestAdapter uses pcode=f for Futures trades and v3 orderbook for Futures depth', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      if (url.includes('/market_data/v3/orderbook/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ts: 1_760_000_000_000,
            vs: 55,
            bids: { '89100.5': '2.4', '89099.0': '1.6' },
            asks: { '89101.0': '1.2', '89102.5': '3.0' },
          }),
        } as unknown as Response;
      }
      if (url.includes('/market_data/trade_history')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { p: 89101.0, q: 0.5, T: 1_760_000_001_000, m: false },
            { p: 89100.5, q: 0.3, T: 1_760_000_000_500, m: true },
          ],
        } as unknown as Response;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const adapter = new CoinDcxRestAdapter({ fetchFn: mockFetch as unknown as typeof fetch });

    const book = await adapter.fetchOrderBook({
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      depth: 50,
    });
    expect(book.status).toBe('SYNCHRONIZED');
    expect(book.provider).toBe('COINDCX_FUTURES');
    expect(book.bestBid).toBe(89100.5);
    expect(book.bestAsk).toBe(89101.0);
    expect(requestedUrls.some((u) => u.includes('/market_data/v3/orderbook/B-BTC_USDT-futures/50'))).toBe(true);

    const trades = await adapter.fetchRecentTrades({
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      limit: 10,
    });
    expect(trades).toHaveLength(2);
    expect(trades[0].side).toBe('SELL');
    expect(trades[1].side).toBe('BUY');
    expect(requestedUrls.some((u) => u.includes('market_data/trade_history?pair=B-BTC_USDT&pcode=f&limit=10'))).toBe(true);
  });

  it('FyersRestAdapter builds 5-level DOM and Lee-Ready Quote-Rule Time & Sales ticks when authenticated', async () => {
    let callNum = 0;
    const mockFetch = vi.fn(async (url: string) => {
      if (!url.includes('/data/depth')) {
        throw new Error(`Unexpected FYERS URL: ${url}`);
      }
      callNum += 1;
      const isSecond = callNum >= 2;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          s: 'ok',
          d: {
            'NSE:RELIANCE-EQ': {
              ltp: isSecond ? 1280.1 : 1280.0,
              ltq: isSecond ? 75 : 50,
              v: isSecond ? 10075 : 10000,
              ltt: isSecond ? 1_760_000_005 : 1_760_000_001,
              totalbuyqty: 1500,
              totalsellqty: 1800,
              bids: [
                { price: 1280.0, volume: 100, ord: 2 },
                { price: 1279.95, volume: 200, ord: 4 },
              ],
              ask: [
                { price: 1280.1, volume: 120, ord: 3 },
                { price: 1280.15, volume: 240, ord: 5 },
              ],
            },
          },
        }),
      } as unknown as Response;
    });

    const adapter = new FyersRestAdapter({
      fetchFn: mockFetch as unknown as typeof fetch,
      getCredentials: () => ({ appId: 'APP12345-100', accessToken: 'test-token-123' }),
    });

    expect(adapter.hasActiveAuth()).toBe(true);

    // 1. Order book returns real 5-level DOM
    const book = await adapter.fetchOrderBook({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      depth: 50,
    });
    expect(book.status).toBe('SYNCHRONIZED');
    expect(book.bids[0].price).toBe(1280.0);
    expect(book.asks[0].price).toBe(1280.1);

    // 2. First trade read shares the 450ms raw cache and classifies ltp === bestBid as SELL
    const ticks1 = await adapter.fetchRecentTrades({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      limit: 20,
    });
    expect(ticks1).toHaveLength(1);
    expect(ticks1[0].side).toBe('SELL');
    expect(ticks1[0].qty).toBe(50);

    // 3. Expire 450ms cache to trigger second depth snapshot with volume delta +75 at bestAsk -> BUY
    (adapter as any).lastDepthRawCache.clear();
    const ticks2 = await adapter.fetchRecentTrades({
      instrumentId: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      limit: 20,
    });
    expect(ticks2).toHaveLength(1);
    expect(ticks2[0].side).toBe('BUY');
    expect(ticks2[0].qty).toBe(75);
    expect(ticks2[0].price).toBe(1280.1);

    // 4. Verify LiveEventBatcher preserves FYERS STOCK productType on emitted live_trade_update
    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const batcher = new LiveEventBatcher({
      sink: (event) => emitted.push({ type: event.type, payload: event.payload }),
    });
    batcher.pushTradeUpdate(ticks2[0], 'fyers_rest');
    batcher.flushNow();
    expect(emitted).toHaveLength(1);
    expect(emitted[0].type).toBe('live_trade_update');
    expect(emitted[0].payload.productType).toBe('STOCK');
    expect(emitted[0].payload.provider).toBe('FYERS');
  });

  it('rejects live Binance BTCUSDT stream events when OrderBookPanel & TimeSalesPanel are viewing CoinDCX Spot BTCUSDT', async () => {
    vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(mockCoinDcxBook);
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(mockCoinDcxTape);

    const listeners: Array<(event: any) => void> = [];
    (window as any).insiderview = {
      stream: {
        onEvent: vi.fn((cb: (event: any) => void) => {
          listeners.push(cb);
          return () => {
            const idx = listeners.indexOf(cb);
            if (idx >= 0) listeners.splice(idx, 1);
          };
        }),
      },
    };

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'COINDCX_SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        isOrderBookEnabled: true,
        isTimeSalesEnabled: true,
        isReplayActive: false,
        instruments: [
          {
            id: 'COINDCX_SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'BTC/USDT Spot (CoinDCX)',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'COINDCX_SPOT',
            productType: 'SPOT',
            providerSymbol: 'BTCUSDT',
            providerPair: 'B-BTC_USDT',
            pipSize: 0.01,
            pricePrecision: 2,
            quantityPrecision: 4,
            isActive: true,
            feedStatus: 'HTTP_REST',
            lastDiscoveredAt: new Date().toISOString(),
          },
        ],
      });
    });

    render(
      <>
        <OrderBookPanel isCollapsed={false} />
        <TimeSalesPanel isCollapsed={false} />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('89100.00');
      expect(screen.getByTestId('timesales-row-0')).toHaveTextContent('89105.00');
    });

    // Inject a Binance Spot BTCUSDT book + trade event (must be rejected by CoinDCX panels)
    act(() => {
      for (const cb of listeners) {
        cb({
          type: 'live_orderbook_update',
          payload: {
            ...mockCoinDcxBook,
            instrumentId: 'BINANCE_SPOT:BTCUSDT',
            provider: 'BINANCE_SPOT',
            sequence: 9999,
            bestBid: 77777.0,
            bestAsk: 77778.0,
            bids: [{ price: 77777.0, quantity: 9.0, total: 9.0 }],
            asks: [{ price: 77778.0, quantity: 8.0, total: 8.0 }],
          },
        });
        cb({
          type: 'live_trade_update',
          payload: {
            tradeId: 'binance-leak-1',
            hasExplicitTradeId: true,
            instrumentId: 'BINANCE_SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            provider: 'BINANCE_SPOT',
            productType: 'SPOT',
            price: 77778.0,
            quantity: 5.0,
            timestampMs: 1_760_000_009_000,
            receiveTimestampMs: 1_760_000_009_020,
            aggressorSide: 'BUY',
            isOutOfOrder: false,
            isDelayed: false,
            source: 'binance_rest',
          },
        });
      }
    });

    await new Promise((r) => setTimeout(r, 180));

    // CoinDCX prices must remain intact; Binance 77777/77778 must NOT leak into DOM or Tape
    expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('89100.00');
    expect(screen.getByTestId('orderbook-panel')).not.toHaveTextContent('77777.00');
    expect(screen.getByTestId('timesales-panel')).not.toHaveTextContent('77778.00');
  });
});
