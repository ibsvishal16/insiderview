import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { TimeSalesPanel } from '../components/layout/TimeSalesPanel';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import {
  aggregateOrderBookSnapshot,
  aggregateTapeSweeps,
  computeDomAggregationOptions,
  computeTapeVelocity,
} from '../utils/orderflowDom';
import type { OrderBookSnapshotView, TimeSalesResponse, TimeSalesTradeRecord } from '../types/market';

const rawBook: OrderBookSnapshotView = {
  instrumentId: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  provider: 'BINANCE',
  productType: 'SPOT',
  tickSize: 0.01,
  status: 'SYNCHRONIZED',
  statusReason: null,
  sequence: 100,
  exchangeTimestampMs: Date.now(),
  updatedAtMs: Date.now(),
  requestedDepth: 50,
  supportedMaxDepth: 1000,
  aggregationStep: 0,
  rawBidCount: 4,
  rawAskCount: 4,
  bestBid: 95409.5,
  bestAsk: 95410.5,
  spread: 1.0,
  spreadPct: 0.001,
  midpoint: 95410.0,
  totalBidQty: 10.0,
  totalAskQty: 10.0,
  bids: [
    { price: 95409.5, quantity: 2.0, total: 2.0 },
    { price: 95405.0, quantity: 3.0, total: 5.0 },
    { price: 95399.0, quantity: 2.5, total: 7.5 },
    { price: 95392.0, quantity: 2.5, total: 10.0 },
  ],
  asks: [
    { price: 95410.5, quantity: 1.5, total: 1.5 },
    { price: 95418.0, quantity: 2.5, total: 4.0 },
    { price: 95421.0, quantity: 3.0, total: 7.0 },
    { price: 95429.0, quantity: 3.0, total: 10.0 },
  ],
  metrics: { snapshotCount: 1, updateCount: 1, gapResyncCount: 0, staleEventsCount: 0 },
};

describe('DOM Pro Upgrades (Tick Aggregation, Pulling/Stacking, Traded Vol, Tape Sweep & Speed)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        isOrderBookEnabled: true,
        isTimeSalesEnabled: true,
      });
    });
  });

  it('computes DOM aggregation options and groups bids/asks into step buckets cleanly', () => {
    const opts = computeDomAggregationOptions(0.01, 95410);
    expect(opts[0]).toEqual({ step: 0, label: 'Raw' });
    expect(opts.some((o) => o.step === 10)).toBe(true);

    const grouped = aggregateOrderBookSnapshot(rawBook, 10);
    expect(grouped).not.toBeNull();
    // Bids: 95409.5 & 95405 -> 95400 (qty=5); 95399 & 95392 -> 95390 (qty=5)
    expect(grouped!.bids).toEqual([
      { price: 95400, quantity: 5, total: 5 },
      { price: 95390, quantity: 5, total: 10 },
    ]);
    // Asks: 95410.5 & 95418 -> 95420 (qty=4); 95421 & 95429 -> 95430 (qty=6)
    expect(grouped!.asks).toEqual([
      { price: 95420, quantity: 4, total: 4 },
      { price: 95430, quantity: 6, total: 10 },
    ]);
  });

  it('tracks DOM Tick Aggregation selector, Pulling/Stacking deltas, and live Traded Volume at Price', async () => {
    let streamListener: ((ev: any) => void) | null = null;
    (window as any).insiderview = {
      ...(window as any).insiderview,
      stream: {
        onEvent: (cb: (ev: any) => void) => {
          streamListener = cb;
          return () => {
            streamListener = null;
          };
        },
      },
    };

    const fetchSpy = vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(rawBook);
    render(<OrderBookPanel isCollapsed={false} />);

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-bid-row-0')).toBeInTheDocument();
    });

    // Pro columns (P/S and Vol) visible cleanly
    expect(screen.getByTestId('orderbook-table-header')).toHaveTextContent('P/S');
    expect(screen.getByTestId('orderbook-table-header')).toHaveTextContent('Vol');

    // Emit live orderbook update (+3.5 stacked on best bid 95409.5, -1.0 pulled on ask 95410.5)
    act(() => {
      streamListener?.({
        type: 'live_orderbook_update',
        payload: {
          ...rawBook,
          sequence: 101,
          bids: [
            { price: 95409.5, quantity: 5.5, total: 5.5 },
            ...rawBook.bids.slice(1),
          ],
          asks: [
            { price: 95410.5, quantity: 0.5, total: 0.5 },
            ...rawBook.asks.slice(1),
          ],
        },
      });
      streamListener?.({
        type: 'live_trade_update',
        payload: {
          tradeId: 'tr-1',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          price: 95409.5,
          quantity: 1.75,
          timestampMs: Date.now(),
          aggressorSide: 'SELL',
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('orderbook-pullstack-orderbook-bid-row-0')).toHaveTextContent('+3.5');
      expect(screen.getByTestId('orderbook-tradedvol-orderbook-bid-row-0')).toHaveTextContent('1.75');
    });

    // Reset P/S baseline & Reset Traded Volume
    fireEvent.click(screen.getByTestId('orderbook-reset-ps-btn'));
    fireEvent.click(screen.getByTestId('orderbook-reset-vol-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('orderbook-pullstack-orderbook-bid-row-0')).toHaveTextContent('·');
      expect(screen.getByTestId('orderbook-tradedvol-orderbook-bid-row-0')).toHaveTextContent('·');
    });

    // Switch DOM Tick Aggregation to 10
    fireEvent.click(screen.getByTestId('orderbook-agg-trigger'));
    fireEvent.click(screen.getByTestId('orderbook-agg-10'));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(expect.objectContaining({ aggregationStep: 10 }));
      expect(screen.getByTestId('orderbook-agg-trigger')).toHaveTextContent('×10');
    });
  });

  it('reconstructs consecutive same-side fills into Market Sweeps and computes Speed of Tape', async () => {
    const now = 1794950000000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    try {
    const sweepTrades: TimeSalesTradeRecord[] = [
      {
        tradeId: 's-1',
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        price: 95420.0,
        quantity: 0.6,
        timestampMs: now,
        receiveTimestampMs: now,
        aggressorSide: 'BUY',
        isOutOfOrder: false,
        isDelayed: false,
        source: 'LIVE_WS',
      },
      {
        tradeId: 's-2',
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        price: 95410.0,
        quantity: 0.4,
        timestampMs: now - 30,
        receiveTimestampMs: now - 30,
        aggressorSide: 'BUY',
        isOutOfOrder: false,
        isDelayed: false,
        source: 'LIVE_WS',
      },
      {
        tradeId: 's-3',
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        price: 95405.0,
        quantity: 0.25,
        timestampMs: now - 1500,
        receiveTimestampMs: now - 1500,
        aggressorSide: 'SELL',
        isOutOfOrder: false,
        isDelayed: false,
        source: 'LIVE_WS',
      },
    ];

    const reconstructed = aggregateTapeSweeps(sweepTrades, true, 75);
    expect(reconstructed).toHaveLength(2);
    expect(reconstructed[0].isSweep).toBe(true);
    expect(reconstructed[0].fillCount).toBe(2);
    expect(reconstructed[0].quantity).toBeCloseTo(1.0, 6);
    expect(reconstructed[0].price).toBeCloseTo(95416.0, 2);

    const velocity = computeTapeVelocity(sweepTrades, now, 5000);
    expect(velocity.recentCount).toBe(3);
    expect(velocity.tradesPerSec).toBeCloseTo(0.6, 2);
    expect(velocity.volumePerSec).toBeCloseTo(0.25, 2);

    const mockResp: TimeSalesResponse = {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: sweepTrades.length,
      trades: sweepTrades,
    };
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue(mockResp);

    render(<TimeSalesPanel isCollapsed={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
      expect(screen.getByTestId('timesales-speed-meter')).toHaveTextContent('0.6/s');
    });

    // Enable Sweep Aggregator toggle -> merges 2 BUY fills into 1 sweep row with ×2 badge
    fireEvent.click(screen.getByTestId('timesales-sweep-toggle-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('timesales-sweep-badge')).toHaveTextContent('×2');
      expect(screen.getByTestId('timesales-row-0')).toHaveTextContent('1.0000');
      expect(screen.queryByTestId('timesales-row-2')).not.toBeInTheDocument();
    });
    } finally {
      vi.useRealTimers();
    }
  });
});
