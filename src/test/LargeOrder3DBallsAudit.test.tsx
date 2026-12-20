import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { getCanvasRenderedBubbles } from '../components/chart/bubble-layout';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';

const mockSpotInstrument = {
  id: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'BTCUSDT Spot',
  dataProvider: 'BINANCE',
  productType: 'SPOT' as const,
  baseCurrency: 'BTC',
  quoteCurrency: 'USDT',
  pricePrecision: 2,
  quantityPrecision: 4,
  pipSize: 0.01,
  isTradable: true,
};

const mockFuturesInstrument = {
  id: 'BINANCE:FUTURES:B-BTC_USDT',
  symbol: 'BTCUSDT',
  displayName: 'BTCUSDT Perpetual Futures',
  dataProvider: 'BINANCE',
  productType: 'FUTURES' as const,
  baseCurrency: 'BTC',
  quoteCurrency: 'USDT',
  pricePrecision: 2,
  quantityPrecision: 4,
  pipSize: 0.5,
  isTradable: true,
};

describe('TASK: Large Order 3D Balls Final Engineering Audit Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        instruments: [mockSpotInstrument, mockFuturesInstrument] as any,
        activeTabId: 'tab-1',
        chartTabs: [
          {
            id: 'tab-1',
            symbol: 'BTCUSDT',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            timeframe: '30m',
            chartType: 'candlestick',
            title: 'BTCUSDT · 30m',
          },
        ],
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showLargeOrderBubbles: true,
        },
      });
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('1. Trade Data Integrity & Deduplication', () => {
    it('prefers genuine provider trade ID over synthetic fingerprint', async () => {
      vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        available: true,
        reason: null,
        count: 1,
        trades: [
          {
            tradeId: 'binance-tx-999888',
            hasExplicitTradeId: true,
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            provider: 'BINANCE',
            productType: 'SPOT',
            timestampMs: 1795000000000,
            receiveTimestampMs: 1795000000050,
            price: 65000,
            quantity: 10.5,
            aggressorSide: 'BUY',
            isOutOfOrder: false,
            isDelayed: false,
            source: 'REST',
          },
        ],
      });

      render(<CandlestickChartWorkspace />);

      await waitFor(() => {
        const canvas = screen.getByTestId('volume-bubbles-overlay');
        const buyBalls = getCanvasRenderedBubbles(canvas).filter((b) => b.isLivePrint && b.side === 'BUY');
        expect(buyBalls).toHaveLength(1);
        // Hover tooltip shows exact unmutated trade values
        expect(buyBalls[0].tooltip).toContain('🟢 LARGE BUY');
        expect(buyBalls[0].tooltip).toContain('10.50');
        expect(buyBalls[0].tooltip).toContain('65,000');
      });
    });

    it('generates deterministic fingerprint for missing trade IDs without Date.now() drift', async () => {
      // Simulate trade without tradeId
      const tradeWithoutId = {
        tradeId: undefined as any,
        hasExplicitTradeId: false,
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        timestampMs: 1795000010000,
        receiveTimestampMs: 1795000010050,
        price: 64900,
        quantity: 5.0,
        aggressorSide: 'SELL' as const,
        isOutOfOrder: false,
        isDelayed: false,
        source: 'REST',
      };

      vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        available: true,
        reason: null,
        count: 1,
        trades: [tradeWithoutId],
      });

      render(<CandlestickChartWorkspace />);

      await waitFor(() => {
        const canvas = screen.getByTestId('volume-bubbles-overlay');
        const sellBalls = getCanvasRenderedBubbles(canvas).filter((b) => b.isLivePrint && b.side === 'SELL');
        expect(sellBalls).toHaveLength(1);
      });

      // On subsequent poll with identical trade, verify no duplicate bubble is created
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });

      const sellBalls = getCanvasRenderedBubbles(screen.getByTestId('volume-bubbles-overlay')).filter(
        (b) => b.isLivePrint && b.side === 'SELL',
      );
      expect(sellBalls).toHaveLength(1);
    });

    it('disambiguates identical batch fills so distinct trades are not silently discarded', async () => {
      // Two distinct genuine trades occurring at the exact same millisecond and price/qty (block fill)
      const fill1: any = {
        hasExplicitTradeId: false,
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        timestampMs: 1795000020000,
        receiveTimestampMs: 1795000020050,
        price: 64800,
        quantity: 8.0,
        aggressorSide: 'BUY' as const,
        isOutOfOrder: false,
        isDelayed: false,
        source: 'REST',
      };
      const fill2: any = { ...fill1 }; // identical fill

      vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        available: true,
        reason: null,
        count: 2,
        trades: [fill1, fill2],
      });

      render(<CandlestickChartWorkspace />);

      await waitFor(() => {
        const buyBalls = getCanvasRenderedBubbles(screen.getByTestId('volume-bubbles-overlay')).filter(
          (b) => b.isLivePrint && b.side === 'BUY',
        );
        expect(buyBalls).toHaveLength(2);
      });
    });
  });

  describe('2. Polling Overlap & Error Resilience', () => {
    it('prevents overlapping polling requests via in-flight mutex', async () => {
      let activeRequests = 0;
      let maxConcurrentRequests = 0;

      vi.spyOn(backendClient, 'fetchTimeSales').mockImplementation(async () => {
        activeRequests++;
        maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests);
        // Simulate network latency longer than polling tick
        await new Promise((r) => setTimeout(r, 60));
        activeRequests--;
        return {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          available: true,
          reason: null,
          count: 0,
          trades: [],
        };
      });

      render(<CandlestickChartWorkspace />);

      await act(async () => {
        await new Promise((r) => setTimeout(r, 120));
      });

      expect(maxConcurrentRequests).toBe(1);
    });

    it('preserves existing 3D bubbles when API call encounters network error', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
      try {
        const initialTrade = {
          tradeId: 't-pre-error',
          hasExplicitTradeId: true,
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          timestampMs: 1795000030000,
          receiveTimestampMs: 1795000030050,
          price: 64700,
          quantity: 15.0,
          aggressorSide: 'BUY' as const,
          isOutOfOrder: false,
          isDelayed: false,
          source: 'REST',
        };

        const fetchSpy = vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          available: true,
          reason: null,
          count: 1,
          trades: [initialTrade],
        });

        render(<CandlestickChartWorkspace />);

        // Flush initial load
        await act(async () => {
          await Promise.resolve();
        });

        expect(
          getCanvasRenderedBubbles(screen.getByTestId('volume-bubbles-overlay')).some(
            (b) => b.isLivePrint && b.side === 'BUY',
          ),
        ).toBe(true);

        // Subsequent fetch fails with network timeout / error
        fetchSpy.mockRejectedValueOnce(new Error('ETIMEDOUT: Exchange gateway unreachable'));

        // Advance 2100ms to trigger polling interval with error
        await act(async () => {
          vi.advanceTimersByTime(2100);
          await Promise.resolve();
        });

        // Bubble MUST remain intact and visible
        expect(
          getCanvasRenderedBubbles(screen.getByTestId('volume-bubbles-overlay')).some(
            (b) => b.isLivePrint && b.side === 'BUY',
          ),
        ).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('3. Instrument Identity & Context Switching Race Protection', () => {
    it('isolates BTCUSDT Spot and BTCUSDT Futures, preventing cross-market bubble leakage', async () => {
      const spotTrade = {
        tradeId: 'spot-large-tx-1',
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        timestampMs: 1795000040000,
        receiveTimestampMs: 1795000040050,
        price: 64600,
        quantity: 25.0,
        aggressorSide: 'BUY' as const,
        isOutOfOrder: false,
        isDelayed: false,
        source: 'REST',
      };

      const futuresTrade = {
        tradeId: 'futures-large-tx-2',
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:FUTURES:B-BTC_USDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'FUTURES',
        timestampMs: 1795000045000,
        receiveTimestampMs: 1795000045050,
        price: 64750,
        quantity: 40.0,
        aggressorSide: 'SELL' as const,
        isOutOfOrder: false,
        isDelayed: false,
        source: 'REST',
      };

      vi.spyOn(backendClient, 'fetchTimeSales').mockImplementation(async (params) => {
        const id = (params.instrumentId || '').toUpperCase();
        if (id.includes('FUTURES') || id.includes('B-BTC_USDT')) {
          return {
            instrumentId: 'BINANCE:FUTURES:B-BTC_USDT',
            symbol: 'BTCUSDT',
            provider: 'BINANCE',
            productType: 'FUTURES',
            available: true,
            reason: null,
            count: 1,
            trades: [futuresTrade],
          };
        }
        return {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          available: true,
          reason: null,
          count: 1,
          trades: [spotTrade],
        };
      });

      const { rerender } = render(<CandlestickChartWorkspace />);

      // Step 1: Render on Spot
      await waitFor(() => {
        const rendered = getCanvasRenderedBubbles(screen.getByTestId('volume-bubbles-overlay'));
        expect(rendered.some((b) => b.isLivePrint && b.side === 'BUY')).toBe(true);
        expect(rendered.some((b) => b.isLivePrint && b.side === 'SELL')).toBe(false);
      });

      // Step 2: Switch to Futures (same symbol BTCUSDT, different instrument identity)
      act(() => {
        useAppStore.setState({
          selectedSymbol: 'BTCUSDT',
          selectedInstrumentId: 'BINANCE:FUTURES:B-BTC_USDT',
        });
      });

      rerender(<CandlestickChartWorkspace />);

      // Verify Spot bubbles are cleared and Futures SELL ball is rendered
      await waitFor(() => {
        const rendered = getCanvasRenderedBubbles(screen.getByTestId('volume-bubbles-overlay'));
        expect(rendered.some((b) => b.isLivePrint && b.side === 'SELL')).toBe(true);
        expect(rendered.some((b) => b.isLivePrint && b.side === 'BUY')).toBe(false);
      });

      // Step 3: Switch back to Spot
      act(() => {
        useAppStore.setState({
          selectedSymbol: 'BTCUSDT',
          selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        });
      });

      rerender(<CandlestickChartWorkspace />);

      await waitFor(() => {
        const rendered = getCanvasRenderedBubbles(screen.getByTestId('volume-bubbles-overlay'));
        expect(rendered.some((b) => b.isLivePrint && b.side === 'BUY')).toBe(true);
        expect(rendered.some((b) => b.isLivePrint && b.side === 'SELL')).toBe(false);
      });
    });

    it('discards delayed in-flight response when instrument switched before response returns', async () => {
      let resolveDelayedSpot: ((val: any) => void) | null = null;

      vi.spyOn(backendClient, 'fetchTimeSales').mockImplementation(async (params) => {
        const id = (params.instrumentId || '').toUpperCase();
        if (id.includes('BTC')) {
          return new Promise((resolve) => {
            resolveDelayedSpot = resolve;
          });
        }
        return {
          instrumentId: 'BINANCE:SPOT:ETHUSDT',
          symbol: 'ETHUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          available: true,
          reason: null,
          count: 1,
          trades: [
            {
              tradeId: 'eth-real-trade',
              hasExplicitTradeId: true,
              instrumentId: 'BINANCE:SPOT:ETHUSDT',
              symbol: 'ETHUSDT',
              provider: 'BINANCE',
              productType: 'SPOT',
              timestampMs: 1795000050000,
              receiveTimestampMs: 1795000050050,
              price: 3500,
              quantity: 20.0,
              aggressorSide: 'BUY',
              isOutOfOrder: false,
              isDelayed: false,
              source: 'REST',
            },
          ],
        };
      });

      const { rerender } = render(<CandlestickChartWorkspace />);

      // While Spot request is still pending, switch immediately to ETHUSDT
      act(() => {
        useAppStore.setState({
          selectedSymbol: 'ETHUSDT',
          selectedInstrumentId: 'BINANCE:SPOT:ETHUSDT',
        });
      });

      rerender(<CandlestickChartWorkspace />);

      await waitFor(() => {
        const rendered = getCanvasRenderedBubbles(screen.getByTestId('volume-bubbles-overlay'));
        expect(rendered.some((b) => b.isLivePrint && b.side === 'BUY')).toBe(true);
      });

      // Now delayed Spot response finally returns
      act(() => {
        if (resolveDelayedSpot) {
          resolveDelayedSpot({
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            provider: 'BINANCE',
            productType: 'SPOT',
            available: true,
            reason: null,
            count: 1,
            trades: [
              {
                tradeId: 'stale-btc-trade',
                hasExplicitTradeId: true,
                instrumentId: 'BINANCE:SPOT:BTCUSDT',
                symbol: 'BTCUSDT',
                provider: 'BINANCE',
                productType: 'SPOT',
                timestampMs: 1795000055000,
                price: 64000,
                quantity: 50.0,
                aggressorSide: 'SELL',
              },
            ],
          });
        }
      });

      // Stale Spot response MUST be rejected: SELL ball from BTCUSDT must NOT appear on ETHUSDT chart
      expect(
        getCanvasRenderedBubbles(screen.getByTestId('volume-bubbles-overlay')).some(
          (b) => b.isLivePrint && b.side === 'SELL',
        ),
      ).toBe(false);
    });
  });

  describe('4. Multi-Chart Isolated Canvas Overlays', () => {
    it('mounts independent HiDPI canvas overlays per chart workspace without shared ID collisions', async () => {
      let container: HTMLElement = document.createElement('div');
      await act(async () => {
        const res = render(
          <div>
            <div data-testid="chart-instance-1">
              <CandlestickChartWorkspace />
            </div>
            <div data-testid="chart-instance-2">
              <CandlestickChartWorkspace />
            </div>
          </div>
        );
        container = res.container;
      });

      const canvases = container.querySelectorAll('canvas[data-testid="volume-bubbles-overlay"]');
      expect(canvases.length).toBe(2);
      expect(canvases[0]).not.toBe(canvases[1]);
      expect(canvases[0].getAttribute('data-renderer')).toBe('canvas');
      expect(canvases[1].getAttribute('data-renderer')).toBe('canvas');
    });
  });

  describe('5. Presentation-Only Visual Stagger & Data Immutability', () => {
    it('preserves underlying trade price, quantity and timestamp without mutating model for staggering', async () => {
      const originalTrade = {
        tradeId: 'immutable-check-1',
        hasExplicitTradeId: true,
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        timestampMs: 1795000060000,
        receiveTimestampMs: 1795000060050,
        price: 64321.5,
        quantity: 18.75,
        aggressorSide: 'BUY' as const,
        isOutOfOrder: false,
        isDelayed: false,
        source: 'REST',
      };

      vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        productType: 'SPOT',
        available: true,
        reason: null,
        count: 1,
        trades: [originalTrade],
      });

      render(<CandlestickChartWorkspace />);

      await waitFor(() => {
        const buyBalls = getCanvasRenderedBubbles(screen.getByTestId('volume-bubbles-overlay')).filter(
          (b) => b.isLivePrint && b.side === 'BUY',
        );
        expect(buyBalls).toHaveLength(1);
        // Tooltip must contain original unrounded price and quantity
        expect(buyBalls[0].tooltip).toContain('18.75');
        expect(buyBalls[0].tooltip).toContain('64,321.5');
      });

      // Original trade object must not have been mutated with layout fields
      expect((originalTrade as any).x).toBeUndefined();
      expect((originalTrade as any).y).toBeUndefined();
    });
  });
});
