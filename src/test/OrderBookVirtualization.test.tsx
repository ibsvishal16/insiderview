import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, act, renderHook } from '@testing-library/react';
import { useOrderBookVirtualization } from '../components/layout/useOrderBookVirtualization';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';

describe('OrderBook Virtualized Windowing Tests (OPT-02)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    if (typeof window !== 'undefined') {
      delete (window as any).__orderBookRowRenderCounts;
      delete (window as any).__DISABLE_ORDERBOOK_VIRTUALIZATION__;
      delete (window as any).insiderview;
    }
  });

  afterEach(() => {
    try {
      vi.useRealTimers();
    } catch {}
    if (typeof window !== 'undefined') {
      delete (window as any).insiderview;
    }
  });

  describe('Mathematical Window & Spacer Invariants', () => {
    it('bounds rendered row count to viewport + overscan', () => {
      const ladderRef = { current: null };
      const spreadRef = { current: null };

      const { result } = renderHook(() =>
        useOrderBookVirtualization({
          totalAsks: 50,
          totalBids: 50,
          ladderRef,
          spreadRef,
          rowHeight: 22,
          spreadHeight: 36,
          overscan: 4,
          enabled: true,
          forcedViewportHeight: 440,
          forcedScrollTop: 866, // centered around spread bar
        })
      );

      // Total asks = 50, total bids = 50 -> total 100 rows
      expect(result.current.totalRowCount).toBe(100);
      expect(result.current.isVirtualized).toBe(true);

      // Rendered rows should be strictly bounded: ~15 asks + ~15 bids = ~30 rows (strictly <= 35)
      expect(result.current.renderedRowCount).toBeLessThanOrEqual(35);
      expect(result.current.renderedRowCount).toBeGreaterThanOrEqual(20);

      // Asks total height invariant: topSpacer + visibleAsksHeight + bottomSpacer === 50 * 22 (1100)
      const visibleAsksCount = result.current.askEndIndex - result.current.askStartIndex;
      const totalAsksCalculatedHeight =
        result.current.topAskSpacer + visibleAsksCount * 22 + result.current.bottomAskSpacer;
      expect(totalAsksCalculatedHeight).toBe(50 * 22);

      // Bids total height invariant: topSpacer + visibleBidsHeight + bottomSpacer === 50 * 22 (1100)
      const visibleBidsCount = result.current.bidEndIndex - result.current.bidStartIndex;
      const totalBidsCalculatedHeight =
        result.current.topBidSpacer + visibleBidsCount * 22 + result.current.bottomBidSpacer;
      expect(totalBidsCalculatedHeight).toBe(50 * 22);
    });

    it('centers spread bar and includes best bid (index 0) and best ask (index 49)', () => {
      const ladderRef = { current: null };
      const spreadRef = { current: null };

      const { result } = renderHook(() =>
        useOrderBookVirtualization({
          totalAsks: 50,
          totalBids: 50,
          ladderRef,
          spreadRef,
          rowHeight: 22,
          spreadHeight: 36,
          overscan: 4,
          enabled: true,
          forcedViewportHeight: 500,
          forcedScrollTop: 866, // centered
        })
      );

      // In centered view, best ask (index 49 in descending asks) MUST be included
      expect(result.current.askEndIndex).toBe(50);
      expect(result.current.askStartIndex).toBeLessThanOrEqual(49);

      // In centered view, best bid (index 0 in descending bids) MUST be included
      expect(result.current.bidStartIndex).toBe(0);
      expect(result.current.bidEndIndex).toBeGreaterThan(0);
    });

    it('scrolling to top of asks renders top asks and collapses bids to 0', () => {
      const ladderRef = { current: null };
      const spreadRef = { current: null };

      const { result } = renderHook(() =>
        useOrderBookVirtualization({
          totalAsks: 50,
          totalBids: 50,
          ladderRef,
          spreadRef,
          rowHeight: 22,
          spreadHeight: 36,
          overscan: 4,
          enabled: true,
          forcedViewportHeight: 440,
          forcedScrollTop: 0, // top of asks
        })
      );

      // Top asks starting from index 0 should be rendered
      expect(result.current.askStartIndex).toBe(0);
      expect(result.current.topAskSpacer).toBe(0);
      expect(result.current.askEndIndex).toBeLessThan(50);

      // Bids are completely off-screen below: rendered bids should be 0
      expect(result.current.bidStartIndex).toBe(0);
      expect(result.current.bidEndIndex).toBe(0);
      expect(result.current.bottomBidSpacer).toBe(50 * 22);
    });

    it('scrolling to bottom of bids renders bottom bids and collapses asks to 0', () => {
      const ladderRef = { current: null };
      const spreadRef = { current: null };

      const { result } = renderHook(() =>
        useOrderBookVirtualization({
          totalAsks: 50,
          totalBids: 50,
          ladderRef,
          spreadRef,
          rowHeight: 22,
          spreadHeight: 36,
          overscan: 4,
          enabled: true,
          forcedViewportHeight: 440,
          forcedScrollTop: 1800, // bottom of bids
        })
      );

      // Asks are completely off-screen above: rendered asks should be 0
      expect(result.current.askStartIndex).toBe(0);
      expect(result.current.askEndIndex).toBe(0);
      expect(result.current.topAskSpacer).toBe(0);
      expect(result.current.bottomAskSpacer).toBe(50 * 22);

      // Bottom bids including level 49 should be rendered
      expect(result.current.bidEndIndex).toBe(50);
      expect(result.current.bidStartIndex).toBeGreaterThan(0);
      expect(result.current.bottomBidSpacer).toBe(0);
    });

    it('falls back safely to un-virtualized full ladder when viewportHeight is 0', () => {
      const ladderRef = { current: null };
      const spreadRef = { current: null };

      const { result } = renderHook(() =>
        useOrderBookVirtualization({
          totalAsks: 50,
          totalBids: 50,
          ladderRef,
          spreadRef,
          enabled: true,
          forcedViewportHeight: 0,
        })
      );

      expect(result.current.isVirtualized).toBe(false);
      expect(result.current.askStartIndex).toBe(0);
      expect(result.current.askEndIndex).toBe(50);
      expect(result.current.bidStartIndex).toBe(0);
      expect(result.current.bidEndIndex).toBe(50);
      expect(result.current.renderedRowCount).toBe(100);
      expect(result.current.topAskSpacer).toBe(0);
      expect(result.current.bottomAskSpacer).toBe(0);
    });
  });

  describe('Component-Level Virtualization & DOM Correctness', () => {
    const generate50x50OrderBook = (basePrice = 65000.0) => {
      const bids = [];
      const asks = [];
      let cumBid = 0;
      let cumAsk = 0;
      for (let i = 1; i <= 50; i++) {
        const bp = Number((basePrice - i * 0.5).toFixed(2));
        const ap = Number((basePrice + i * 0.5).toFixed(2));
        cumBid = Number((cumBid + 1.5).toFixed(4));
        cumAsk = Number((cumAsk + 1.5).toFixed(4));
        bids.push({ price: bp, quantity: 1.5, total: cumBid });
        asks.push({ price: ap, quantity: 1.5, total: cumAsk });
      }
      return {
        instrumentId: 'COINDCX:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        status: 'SYNCHRONIZED',
        depth: 50,
        requestedDepth: 50,
        supportedMaxDepth: 1000,
        aggregationStep: 0,
        rawBidCount: 50,
        rawAskCount: 50,
        bestBid: bids[0].price,
        bestAsk: asks[0].price,
        spread: 1.0,
        spreadPct: 0.0015,
        midpoint: basePrice,
        totalBidQty: cumBid,
        totalAskQty: cumAsk,
        bids,
        asks,
      };
    };

    it('renders bounded DOM row count when centered on spread bar', async () => {
      const mockData = generate50x50OrderBook(65000.0);
      vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(mockData as any);

      act(() => {
        useAppStore.setState({
          selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
          rightDockTab: 'orderbook',
          isOrderBookEnabled: true,
          workspaceLayout: {
            watchlistWidth: 320,
            watchlistCollapsed: false,
            leftPanelWidth: 236,
            leftPanelCollapsed: false,
            multiChartLayout: '1x',
          },
        });
      });

      render(<OrderBookPanel />);

      const spreadBar = await screen.findByTestId('orderbook-spread-bar');
      expect(spreadBar).toBeInTheDocument();
      expect(spreadBar).toHaveTextContent('65000.00');

      // Best bid (index 0) and best ask (index 49) right next to spread must be visible
      expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('64999.50');
      expect(screen.getByTestId('orderbook-ask-row-49')).toHaveTextContent('65000.50');

      // DOM row count MUST be bounded (far below 100 total levels)
      const allBidRows = screen.getAllByTestId(/^orderbook-bid-row-/);
      const allAskRows = screen.getAllByTestId(/^orderbook-ask-row-/);
      const totalRenderedRows = allBidRows.length + allAskRows.length;

      // Virtualization keeps rendered rows <= 40 (cutting DOM nodes by >60%)
      expect(totalRenderedRows).toBeLessThanOrEqual(40);
      expect(totalRenderedRows).toBeGreaterThan(0);

      // Verify bottom totals card calculates full 50x50 book totals correctly
      expect(screen.getByTestId('orderbook-total-bids-card')).toHaveTextContent('75.0000');
      expect(screen.getByTestId('orderbook-total-asks-card')).toHaveTextContent('75.0000');

      // Verify no duplicated testIds exist in DOM
      const bidIds = allBidRows.map((el) => el.getAttribute('data-testid'));
      const askIds = allAskRows.map((el) => el.getAttribute('data-testid'));
      expect(new Set(bidIds).size).toBe(bidIds.length);
      expect(new Set(askIds).size).toBe(askIds.length);
    });

    it('preserves OPT-01 row memoization when combined with virtualization', async () => {
      let streamCallback: ((event: any) => void) | null = null;
      (window as any).insiderview = {
        stream: {
          onEvent: vi.fn().mockImplementation((cb: (event: any) => void) => {
            streamCallback = cb;
            return () => {
              streamCallback = null;
            };
          }),
        },
      };

      const mockData = generate50x50OrderBook(65000.0);
      vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(mockData as any);

      render(<OrderBookPanel />);
      await screen.findByTestId('orderbook-spread-bar');

      const initialRenders = (window as any).__orderBookRowRenderCounts?.totalRenders || 0;
      expect(initialRenders).toBeGreaterThan(0);

      // Dispatch stream event modifying ONLY best bid (row 0)
      const updatedData = {
        ...mockData,
        sequence: 1002,
        bestBid: 64999.75,
        bids: [
          { price: 64999.75, quantity: 2.5, total: 2.5 },
          ...mockData.bids.slice(1),
        ],
      };

      await act(async () => {
        if (streamCallback) {
          streamCallback({
            type: 'live_orderbook_update',
            isBenchmark: true,
            seq: 1002,
            timestampMs: Date.now(),
            payload: updatedData,
          });
        }
        await new Promise((r) => setTimeout(r, 150));
      });

      // Best bid should now show updated price 64999.75
      expect(screen.getByTestId('orderbook-bid-row-0')).toHaveTextContent('64999.75');

      // OPT-01 memoization strictly preserved: row 0 rendered twice (initial + update)
      expect((window as any).__orderBookRowRenderCounts.byTestId['orderbook-bid-row-0']).toBe(2);
    });

    it('maintains independent bid and ask container geometry and spacers', async () => {
      const mockData = generate50x50OrderBook(65000.0);
      vi.spyOn(backendClient, 'fetchOrderBook').mockResolvedValue(mockData as any);

      render(<OrderBookPanel />);
      await screen.findByTestId('orderbook-spread-bar');

      const asksContainer = screen.getByTestId('orderbook-asks-container');
      const bidsContainer = screen.getByTestId('orderbook-bids-container');
      const spreadBar = screen.getByTestId('orderbook-spread-bar');

      // Containers exist and are distinct
      expect(asksContainer).toBeInTheDocument();
      expect(bidsContainer).toBeInTheDocument();
      expect(spreadBar).toBeInTheDocument();

      // Top spacer for asks should be present when centered (since top asks are virtualized away)
      const topAskSpacer = await screen.findByTestId('orderbook-asks-top-spacer');
      expect(topAskSpacer).toBeInTheDocument();

      // Spread bar sits between asks and bids
      const ladder = screen.getByTestId('orderbook-ladder');
      expect(ladder.children[0]).toBe(asksContainer);
      expect(ladder.children[1]).toBe(spreadBar);
      expect(ladder.children[2]).toBe(bidsContainer);
    });
  });
});
