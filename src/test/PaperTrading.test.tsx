import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import { PaperTradingPanel } from '../components/layout/PaperTradingPanel';
import { BottomTradingPanel } from '../components/layout/BottomTradingPanel';
import { ChartBuySellWidget } from '../components/chart/ChartBuySellWidget';
import { ChartSettingsModal } from '../components/chart/ChartSettingsModal';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import {
  doesPaperTradeMatchChart,
  evaluateAnchoredOptionPrice,
  normalizeOptionUnderlyingKey,
  parseOptionExpiryTimestampMs,
} from '../services/trading/OptionPricingEngine';
import {
  calculateOrderFees,
  getExchangeSpecification,
} from '../services/trading/ExchangeSpecEngine';
import { getMarketSessionStatus } from '../utils/marketHours';
import { evaluateMobilePendingOrdersAndPositions } from '../services/trading/MobilePaperBrokerEngine';
import { ChartTradingOverlay } from '../components/chart/ChartTradingOverlay';
import type { CanonicalCandle, Instrument, OptionChainSnapshot } from '../types/market';

const mockInstrument: Instrument = {
  id: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / US Dollar',
  assetCategory: 'CRYPTO',
  baseCurrency: 'BTC',
  quoteCurrency: 'USDT',
  dataProvider: 'BINANCE',
  productType: 'SPOT',
  pricePrecision: 2,
  pipSize: 0.01,
  isActive: true,
  feedStatus: 'ACTIVE',
};

function generateMockCandle(price = 60000): CanonicalCandle {
  return {
    instrumentId: mockInstrument.id,
    symbol: mockInstrument.symbol,
    timeframe: '1m',
    openTimeMs: 1700000000000,
    open: price,
    high: price + 100,
    low: price - 100,
    close: price,
    volume: 10,
    isComplete: true,
    source: 'LIVE_STREAM',
    ingestedAt: new Date().toISOString(),
  };
}

describe('Paper Trading System (Simulated Execution & UI)', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        instruments: [mockInstrument],
        selectedInstrumentId: mockInstrument.id,
        selectedSymbol: mockInstrument.symbol,
        candles: [generateMockCandle(60000)],
        tickerSnapshots: {
          [mockInstrument.id]: {
            instrumentId: mockInstrument.id,
            lastPrice: 60000,
            changePercent: 1.5,
            volume: 1000,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
        },
        paperAccount: {
          initialBalance: 100000,
          balance: 100000,
          equity: 100000,
          currency: 'USD',
        },
        paperPositions: [],
        paperOrders: [],
        paperTradeHistory: [],
        isPaperBuySellWidgetOpen: true,
        paperDefaultQty: 0.1,
        isReplayActive: false,
      });
    });
  });

  describe('Paper Trading Store Actions', () => {
    it('initializes with $100,000 balance and empty positions', () => {
      const state = useAppStore.getState();
      expect(state.paperAccount.balance).toBe(100000);
      expect(state.paperAccount.equity).toBe(100000);
      expect(state.paperPositions.length).toBe(0);
      expect(state.paperOrders.length).toBe(0);
    });

    it('places a MARKET BUY order and creates an open Long position', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 0.5,
          stopLoss: 58000,
          takeProfit: 65000,
        });
      });

      const state = useAppStore.getState();
      expect(state.paperPositions.length).toBe(1);
      const pos = state.paperPositions[0];
      expect(pos.side).toBe('BUY');
      expect(pos.qty).toBe(0.5);
      expect(pos.entryPrice).toBe(60000);
      expect(pos.stopLoss).toBe(58000);
      expect(pos.takeProfit).toBe(65000);
      // Real Binance Spot 0.10% entry fee = 0.5 * 60000 * 0.001 = $30
      expect(pos.feesPaid).toBeCloseTo(30, 2);
      expect(pos.unrealizedPnl).toBeCloseTo(-30, 2);

      // Order history records filled market order
      expect(state.paperOrders.length).toBe(1);
      expect(state.paperOrders[0].status).toBe('FILLED');
    });

    it('places a MARKET SELL order and creates an open Short position', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'SELL',
          type: 'MARKET',
          qty: 0.25,
        });
      });

      const state = useAppStore.getState();
      expect(state.paperPositions.length).toBe(1);
      const pos = state.paperPositions[0];
      expect(pos.side).toBe('SELL');
      expect(pos.qty).toBe(0.25);
      expect(pos.entryPrice).toBe(60000);
    });

    it('places a non-immediate LIMIT order and keeps it as OPEN', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'LIMIT',
          price: 55000, // below market 60,000
          qty: 1.0,
        });
      });

      const state = useAppStore.getState();
      expect(state.paperPositions.length).toBe(0);
      expect(state.paperOrders.length).toBe(1);
      const order = state.paperOrders[0];
      expect(order.status).toBe('OPEN');
      expect(order.price).toBe(55000);
      expect(order.type).toBe('LIMIT');
    });

    it('closes an open Long position with profit and books realized P&L', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 1.0,
        });
      });

      const posId = useAppStore.getState().paperPositions[0].id;

      // Close at price $62,000 (+$2,000 profit)
      act(() => {
        useAppStore.getState().closePaperPosition(posId, 62000, 'CLOSE_MARKET');
      });

      const state = useAppStore.getState();
      expect(state.paperPositions.length).toBe(0);
      // Real Binance Spot 0.10% fee on entry ($60) + exit ($62) = $122 -> Net Profit = $2,000 - $122 = $1,878
      expect(state.paperAccount.balance).toBeCloseTo(101878, 2);
      expect(state.paperAccount.equity).toBeCloseTo(101878, 2);
      expect(state.paperTradeHistory.length).toBe(1);

      const trade = state.paperTradeHistory[0];
      expect(trade.realizedPnl).toBeCloseTo(1878, 2);
      expect(trade.feesPaid).toBeCloseTo(122, 2);
      expect(trade.exitPrice).toBe(62000);
      expect(trade.reason).toBe('CLOSE_MARKET');
    });

    it('closes an open Short position with profit when price drops', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'SELL',
          type: 'MARKET',
          qty: 1.0,
        });
      });

      const posId = useAppStore.getState().paperPositions[0].id;

      // Close at price $58,000 (+$2,000 gross - $60 entry fee - $58 exit fee = +$1,882 net)
      act(() => {
        useAppStore.getState().closePaperPosition(posId, 58000, 'CLOSE_MARKET');
      });

      const state = useAppStore.getState();
      expect(state.paperPositions.length).toBe(0);
      expect(state.paperAccount.balance).toBeCloseTo(101882, 2);
      expect(state.paperTradeHistory[0].realizedPnl).toBeCloseTo(1882, 2);
    });

    it('cancels an open working order', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'LIMIT',
          price: 52000,
          qty: 0.5,
        });
      });

      const orderId = useAppStore.getState().paperOrders[0].id;
      act(() => {
        useAppStore.getState().cancelPaperOrder(orderId);
      });

      expect(useAppStore.getState().paperOrders[0].status).toBe('CANCELLED');
    });

    it('updates Stop Loss and Take Profit on an open position', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 0.5,
        });
      });

      const posId = useAppStore.getState().paperPositions[0].id;
      act(() => {
        useAppStore.getState().updatePaperPositionSlTp(posId, 57000, 68000);
      });

      const pos = useAppStore.getState().paperPositions[0];
      expect(pos.stopLoss).toBe(57000);
      expect(pos.takeProfit).toBe(68000);
    });

    it('resetPaperAccount wipes positions, orders, and restores $100,000', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({ side: 'BUY', type: 'MARKET', qty: 1 });
        useAppStore.getState().resetPaperAccount(100000);
      });

      const state = useAppStore.getState();
      expect(state.paperAccount.balance).toBe(100000);
      expect(state.paperPositions.length).toBe(0);
      expect(state.paperOrders.length).toBe(0);
      expect(state.paperTradeHistory.length).toBe(0);
    });

    it('evaluates open orders and triggers fills when price touches limit', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'LIMIT',
          price: 58000,
          qty: 0.5,
        });
      });

      expect(useAppStore.getState().paperOrders[0].status).toBe('OPEN');
      expect(useAppStore.getState().paperPositions.length).toBe(0);

      // Price drops to 57,500 (touches 58,000 buy limit)
      act(() => {
        useAppStore.getState().evaluatePaperOrdersAndPositions(57500);
      });

      const state = useAppStore.getState();
      expect(state.paperOrders[0].status).toBe('FILLED');
      expect(state.paperPositions.length).toBe(1);
      expect(state.paperPositions[0].entryPrice).toBe(58000);
    });

    it('evaluates Stop Loss and automatically closes position', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 1.0,
          stopLoss: 58000,
        });
      });

      expect(useAppStore.getState().paperPositions.length).toBe(1);

      // Price plunges to 57,000 (hits 58,000 SL)
      act(() => {
        useAppStore.getState().evaluatePaperOrdersAndPositions(57000);
      });

      const state = useAppStore.getState();
      expect(state.paperPositions.length).toBe(0);
      expect(state.paperTradeHistory.length).toBe(1);
      expect(state.paperTradeHistory[0].reason).toBe('STOP_LOSS');
      expect(state.paperTradeHistory[0].realizedPnl).toBeCloseTo(-2118, 2); // -$2,000 gross - ($60 + $58 fees)
    });

    it('evaluates Take Profit and automatically closes position with profit', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 1.0,
          takeProfit: 65000,
        });
      });

      // Price surges to 66,000 (hits 65,000 TP)
      act(() => {
        useAppStore.getState().evaluatePaperOrdersAndPositions(66000);
      });

      const state = useAppStore.getState();
      expect(state.paperPositions.length).toBe(0);
      expect(state.paperTradeHistory.length).toBe(1);
      expect(state.paperTradeHistory[0].reason).toBe('TAKE_PROFIT');
      expect(state.paperTradeHistory[0].realizedPnl).toBeCloseTo(4875, 2); // +$5,000 gross - ($60 + $65 fees)
    });
  });

  describe('PaperTradingPanel Component', () => {
    it('renders account balance cards and navigation tabs', () => {
      render(<PaperTradingPanel />);
      expect(screen.getByTestId('paper-trading-panel')).toBeInTheDocument();
      expect(screen.getByTestId('paper-equity-val')).toHaveTextContent('$100,000.00');
      expect(screen.getByTestId('paper-unrealized-pnl')).toHaveTextContent('$0.00');

      expect(screen.getByTestId('paper-tab-trade')).toBeInTheDocument();
      expect(screen.getByTestId('paper-tab-positions')).toBeInTheDocument();
      expect(screen.getByTestId('paper-tab-orders')).toBeInTheDocument();
      expect(screen.getByTestId('paper-tab-history')).toBeInTheDocument();
    });

    it('submits a new Market Buy order from the order form', () => {
      render(<PaperTradingPanel />);

      const qtyInput = screen.getByTestId('paper-qty-input');
      act(() => {
        fireEvent.change(qtyInput, { target: { value: '0.2' } });
      });

      const submitBtn = screen.getByTestId('paper-submit-order-btn');
      act(() => {
        fireEvent.click(submitBtn);
      });

      expect(useAppStore.getState().paperPositions.length).toBe(1);
      expect(useAppStore.getState().paperPositions[0].qty).toBe(0.2);
    });

    it('closes an open position from the positions tab', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({ side: 'BUY', type: 'MARKET', qty: 0.5 });
      });

      render(<PaperTradingPanel />);

      // Switch to positions tab
      const posTab = screen.getByTestId('paper-tab-positions');
      act(() => {
        fireEvent.click(posTab);
      });

      const posId = useAppStore.getState().paperPositions[0].id;
      const closeBtn = screen.getByTestId(`paper-close-pos-${posId}`);

      act(() => {
        fireEvent.click(closeBtn);
      });

      expect(useAppStore.getState().paperPositions.length).toBe(0);
    });

    it('cancels a working limit order from the orders tab', () => {
      act(() => {
        useAppStore.getState().placePaperOrder({ side: 'BUY', type: 'LIMIT', price: 54000, qty: 0.1 });
      });

      render(<PaperTradingPanel />);

      const ordTab = screen.getByTestId('paper-tab-orders');
      act(() => {
        fireEvent.click(ordTab);
      });

      const ordId = useAppStore.getState().paperOrders[0].id;
      const cancelBtn = screen.getByTestId(`paper-cancel-order-${ordId}`);

      act(() => {
        fireEvent.click(cancelBtn);
      });

      expect(useAppStore.getState().paperOrders[0].status).toBe('CANCELLED');
    });

    it('confirms and resets the paper account', () => {
      render(<PaperTradingPanel />);

      const resetBtn = screen.getByTestId('paper-reset-btn');
      act(() => {
        fireEvent.click(resetBtn);
      });

      const confirmBtn = screen.getByTestId('paper-confirm-reset-btn');
      act(() => {
        fireEvent.click(confirmBtn);
      });

      expect(useAppStore.getState().paperAccount.balance).toBe(100000);
    });
  });

  describe('ChartBuySellWidget Component', () => {
    it('renders instant Buy and Sell buttons', () => {
      render(<ChartBuySellWidget />);
      expect(screen.getByTestId('chart-buy-sell-widget')).toBeInTheDocument();
      expect(screen.getByTestId('chart-widget-sell-btn')).toBeInTheDocument();
      expect(screen.getByTestId('chart-widget-buy-btn')).toBeInTheDocument();
      expect(screen.getByTestId('chart-widget-qty-btn')).toBeInTheDocument();
    });

    it('places an instant 1-click Buy order when Buy button is clicked', () => {
      render(<ChartBuySellWidget />);
      const buyBtn = screen.getByTestId('chart-widget-buy-btn');

      act(() => {
        fireEvent.click(buyBtn);
      });

      expect(useAppStore.getState().paperPositions.length).toBe(1);
      expect(useAppStore.getState().paperPositions[0].side).toBe('BUY');
      expect(useAppStore.getState().paperPositions[0].qty).toBe(0.1);
    });

    it('places an instant 1-click Sell order when Sell button is clicked', () => {
      render(<ChartBuySellWidget />);
      const sellBtn = screen.getByTestId('chart-widget-sell-btn');

      act(() => {
        fireEvent.click(sellBtn);
      });

      expect(useAppStore.getState().paperPositions.length).toBe(1);
      expect(useAppStore.getState().paperPositions[0].side).toBe('SELL');
    });

    it('changes quantity from quantity popover', () => {
      render(<ChartBuySellWidget />);
      const qtyBtn = screen.getByTestId('chart-widget-qty-btn');

      act(() => {
        fireEvent.click(qtyBtn);
      });

      const opt05 = screen.getByTestId('chart-widget-qty-opt-0.5');
      act(() => {
        fireEvent.click(opt05);
      });

      expect(useAppStore.getState().paperDefaultQty).toBe(0.5);
    });

    it('minimizes and restores widget with toggle button', () => {
      render(<ChartBuySellWidget />);
      const minimizeBtn = screen.getByTestId('chart-widget-minimize-btn');

      act(() => {
        fireEvent.click(minimizeBtn);
      });

      expect(screen.queryByTestId('chart-buy-sell-widget')).not.toBeInTheDocument();
      expect(screen.getByTestId('paper-widget-toggle-btn')).toBeInTheDocument();

      act(() => {
        fireEvent.click(screen.getByTestId('paper-widget-toggle-btn'));
      });

      expect(screen.getByTestId('chart-buy-sell-widget')).toBeInTheDocument();
    });

    it('updates BUY and SELL prices in real time on live candle ticks, same-provider aliases, and L1 quotes', () => {
      const exnessBtc: Instrument = {
        id: 'EXNESS_API:FOREX:BTCUSD',
        symbol: 'BTCUSD',
        displayName: 'Bitcoin / US Dollar (Exness CFD)',
        assetCategory: 'FOREX',
        baseCurrency: 'BTC',
        quoteCurrency: 'USD',
        dataProvider: 'EXNESS_API',
        productType: 'FOREX',
        pricePrecision: 2,
        pipSize: 0.01,
        isActive: true,
        feedStatus: 'ACTIVE',
      };
      const binanceBtcUsd: Instrument = {
        id: 'BINANCE:SPOT:BTCUSD',
        symbol: 'BTCUSD',
        displayName: 'Bitcoin / US Dollar Spot',
        assetCategory: 'CRYPTO',
        baseCurrency: 'BTC',
        quoteCurrency: 'USD',
        dataProvider: 'BINANCE',
        productType: 'SPOT',
        pricePrecision: 2,
        pipSize: 0.01,
        isActive: true,
        feedStatus: 'ACTIVE',
      };

      const baseCandle: CanonicalCandle = {
        instrumentId: 'BINANCE:SPOT:BTCUSD',
        symbol: 'BTCUSD',
        timeframe: '30m',
        openTimeMs: 1796029200000,
        open: 59500,
        high: 59560,
        low: 59370,
        close: 59408.81,
        volume: 100,
        isComplete: false,
        source: 'BINANCE_SPOT_WS',
        ingestedAt: new Date(Date.now() - 2000).toISOString(),
      };

      act(() => {
        // Deliberately place EXNESS_API:FOREX:BTCUSD first so naive .find(id || symbol) would pick $25 spread
        useAppStore.setState({
          instruments: [exnessBtc, binanceBtcUsd],
          selectedInstrumentId: 'BINANCE:SPOT:BTCUSD',
          selectedSymbol: 'BTCUSD',
          selectedExchange: 'BINANCE',
        });
        useAppStore.getState().setCandlesAndGaps([baseCandle], []);
      });

      render(<ChartBuySellWidget />);
      const sellBtn = screen.getByTestId('chart-widget-sell-btn');
      const buyBtn = screen.getByTestId('chart-widget-buy-btn');

      // Should reflect Binance Spot tight spread around 59408.81 (NOT Exness $25 spread 59396.31 / 59421.31)
      expect(sellBtn).toHaveTextContent('59408.81');
      expect(buyBtn).toHaveTextContent('59408.81');

      // Simulate real-time candle tick where exchange stream uses BTCUSDT instrumentId alias
      act(() => {
        useAppStore.getState().recordLiveCandleUpdate({
          ...baseCandle,
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          close: 59455.25,
          ingestedAt: new Date(Date.now() + 500).toISOString(),
        });
      });

      expect(sellBtn).toHaveTextContent('59455.25');
      expect(buyBtn).toHaveTextContent('59455.25');

      // Simulate direct latestLiveCandle state tick without manual snapshot update
      act(() => {
        useAppStore.setState({
          latestLiveCandle: {
            ...baseCandle,
            instrumentId: 'binance:spot:btcusd',
            close: 59472.5,
            ingestedAt: new Date(Date.now() + 2000).toISOString(),
          },
        });
      });

      expect(sellBtn).toHaveTextContent('59472.50');
      expect(buyBtn).toHaveTextContent('59472.50');

      // Switch to Exness FX instrument and verify real-time L1 bid/ask quote updates
      act(() => {
        useAppStore.setState({
          instruments: [exnessBtc, binanceBtcUsd],
          selectedInstrumentId: 'EXNESS_API:FOREX:BTCUSD',
          selectedSymbol: 'BTCUSD',
          selectedExchange: 'EXNESS_API',
          candles: [],
          latestLiveCandle: null,
        });
        useAppStore.getState().setTickerSnapshot('EXNESS_API:FOREX:BTCUSD', {
          instrumentId: 'EXNESS_API:FOREX:BTCUSD',
          lastPrice: 59410.0,
          bidPrice: 59398.2,
          askPrice: 59421.8,
          changePercent: 0,
          volume: 0,
          isPartial: false,
          updatedAtMs: Date.now() + 5000,
        });
      });

      expect(sellBtn).toHaveTextContent('59398.20');
      expect(buyBtn).toHaveTextContent('59421.80');
    });
  });

  describe('BottomTradingPanel Component (TradingView Bottom Panel)', () => {
    it('renders collapsed bottom strip with Paper Trading toggle pill button without extra Replay button', () => {
      useAppStore.setState({ isPaperBottomPanelOpen: false });
      render(<BottomTradingPanel />);

      expect(screen.getByTestId('bottom-trading-strip-collapsed')).toBeInTheDocument();
      expect(screen.getByTestId('bottom-panel-toggle-pill')).toBeInTheDocument();
      expect(screen.queryByTestId('bottom-panel-replay-btn')).not.toBeInTheDocument();
      expect(screen.queryByTestId('bottom-trading-panel')).not.toBeInTheDocument();
    });

    it('does not render Replay button in expanded bottom trading panel header', () => {
      useAppStore.setState({ isPaperBottomPanelOpen: true });
      render(<BottomTradingPanel />);

      expect(screen.getByTestId('bottom-trading-panel')).toBeInTheDocument();
      expect(screen.queryByTestId('bottom-panel-replay-btn-expanded')).not.toBeInTheDocument();
    });

    it('expands into full bottom trading panel when toggle pill is clicked', () => {
      useAppStore.setState({ isPaperBottomPanelOpen: false });
      render(<BottomTradingPanel />);

      const pill = screen.getByTestId('bottom-panel-toggle-pill');
      act(() => {
        fireEvent.click(pill);
      });

      expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(true);
    });

    it('renders expanded bottom trading panel with headers, subtabs, and resizer', () => {
      useAppStore.setState({ isPaperBottomPanelOpen: true, paperBottomPanelHeight: 250 });
      render(<BottomTradingPanel />);

      expect(screen.getByTestId('bottom-trading-panel')).toBeInTheDocument();
      expect(screen.getByTestId('bottom-panel-header')).toBeInTheDocument();
      expect(screen.getByTestId('bottom-panel-nav')).toBeInTheDocument();
      expect(screen.getByTestId('bottom-panel-resizer')).toBeInTheDocument();
      expect(screen.getByTestId('bottom-panel-tab-positions')).toBeInTheDocument();
      expect(screen.getByTestId('bottom-panel-tab-orders')).toBeInTheDocument();
      expect(screen.getByTestId('bottom-panel-tab-history')).toBeInTheDocument();
      expect(screen.getByTestId('bottom-panel-tab-trade')).toBeInTheDocument();
    });

    it('adapts theme colors for light mode and dark mode', () => {
      // 1. Test Light Mode — BottomTradingPanel uses CSS theme variables (--bg-panel / --text-bright)
      useAppStore.setState({ isPaperBottomPanelOpen: true, appTheme: 'light' });
      const { unmount } = render(<BottomTradingPanel />);
      const panelLight = screen.getByTestId('bottom-trading-panel');
      expect(panelLight).toHaveStyle({ background: 'var(--bg-panel)', color: 'var(--text-bright)' });
      unmount();

      // 2. Test Dark Mode
      useAppStore.setState({ isPaperBottomPanelOpen: true, appTheme: 'dark' });
      render(<BottomTradingPanel />);
      const panelDark = screen.getByTestId('bottom-trading-panel');
      expect(panelDark).toHaveStyle({ background: 'var(--bg-panel)', color: 'var(--text-bright)' });
    });

    it('switches tabs to orders, history, and order entry form', () => {
      useAppStore.setState({ isPaperBottomPanelOpen: true });
      render(<BottomTradingPanel />);

      // Switch to Orders
      act(() => {
        fireEvent.click(screen.getByTestId('bottom-panel-tab-orders'));
      });
      expect(screen.getByTestId('bottom-tab-orders')).toBeInTheDocument();

      // Switch to History
      act(() => {
        fireEvent.click(screen.getByTestId('bottom-panel-tab-history'));
      });
      expect(screen.getByTestId('bottom-tab-history')).toBeInTheDocument();

      // Switch to Order Entry Form
      act(() => {
        fireEvent.click(screen.getByTestId('bottom-panel-tab-trade'));
      });
      expect(screen.getByTestId('bottom-tab-trade')).toBeInTheDocument();
    });

    it('places an order through the bottom order entry form', () => {
      useAppStore.setState({ isPaperBottomPanelOpen: true });
      render(<BottomTradingPanel />);

      act(() => {
        fireEvent.click(screen.getByTestId('bottom-panel-tab-trade'));
      });

      const qtyInput = screen.getByTestId('bottom-form-qty-input');
      act(() => {
        fireEvent.change(qtyInput, { target: { value: '0.25' } });
      });

      const submitBtn = screen.getByTestId('bottom-form-submit-btn');
      act(() => {
        fireEvent.click(submitBtn);
      });

      expect(useAppStore.getState().paperPositions.length).toBe(1);
      expect(useAppStore.getState().paperPositions[0].qty).toBe(0.25);
    });

    it('closes an active position from the bottom positions table', () => {
      useAppStore.setState({
        isPaperBottomPanelOpen: true,
        paperPositions: [
          {
            id: 'pos-bottom-1',
            instrumentId: mockInstrument.id,
            symbol: mockInstrument.symbol,
            side: 'BUY',
            qty: 1,
            entryPrice: 60000,
            currentPrice: 61000,
            stopLoss: null,
            takeProfit: null,
            unrealizedPnl: 1000,
            unrealizedPnlPercent: 1.67,
            entryTimeMs: Date.now(),
          },
        ],
      });
      render(<BottomTradingPanel />);

      const closeBtn = screen.getByTestId('bottom-close-pos-btn-pos-bottom-1');
      expect(closeBtn).toBeInTheDocument();

      act(() => {
        fireEvent.click(closeBtn);
      });

      expect(useAppStore.getState().paperPositions.length).toBe(0);
      expect(useAppStore.getState().paperTradeHistory.length).toBe(1);
    });

    it('minimizes back to collapsed strip with minimize chevron', () => {
      useAppStore.setState({ isPaperBottomPanelOpen: true });
      render(<BottomTradingPanel />);

      const minimizeBtn = screen.getByTestId('bottom-panel-minimize-btn');
      act(() => {
        fireEvent.click(minimizeBtn);
      });

      expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(false);
    });

    it('opens Set Virtual Capital modal and allows setting custom balance from presets or input', () => {
      useAppStore.setState({ isPaperBottomPanelOpen: true, paperAccount: { initialBalance: 100000, balance: 100000, equity: 100000, currency: 'USD' } });
      render(<BottomTradingPanel />);

      // 1. Click Set Capital button
      const setCapitalBtn = screen.getByTestId('paper-set-balance-btn');
      act(() => {
        fireEvent.click(setCapitalBtn);
      });

      expect(screen.getByTestId('paper-balance-modal')).toBeInTheDocument();

      // 2. Click $25,000 preset
      const preset25k = screen.getByTestId('paper-preset-bal-25000');
      act(() => {
        fireEvent.click(preset25k);
      });

      const input = screen.getByTestId('paper-custom-balance-input') as HTMLInputElement;
      expect(input.value).toBe('25000');

      // 3. Type custom balance $12,500
      act(() => {
        fireEvent.change(input, { target: { value: '12500' } });
      });
      expect(input.value).toBe('12500');

      // 4. Click Set Balance
      const applyBtn = screen.getByTestId('paper-apply-balance-btn');
      act(() => {
        fireEvent.click(applyBtn);
      });

      expect(useAppStore.getState().paperAccount.balance).toBe(12500);
      expect(screen.queryByTestId('paper-balance-modal')).not.toBeInTheDocument();
    });

    it('opens balance modal via clickable balance header and resets fresh with custom balance', () => {
      useAppStore.setState({
        isPaperBottomPanelOpen: true,
        paperAccount: { initialBalance: 100000, balance: 100000, equity: 100000, currency: 'USD' },
        paperPositions: [
          {
            id: 'pos-test',
            instrumentId: mockInstrument.id,
            symbol: mockInstrument.symbol,
            side: 'BUY',
            qty: 0.1,
            entryPrice: 60000,
            currentPrice: 60000,
            unrealizedPnl: 0,
            unrealizedPnlPercent: 0,
            entryTimeMs: Date.now(),
          },
        ],
      });
      render(<BottomTradingPanel />);

      // Click balance in header
      const balanceClickable = screen.getByTestId('paper-header-balance-clickable');
      act(() => {
        fireEvent.click(balanceClickable);
      });

      expect(screen.getByTestId('paper-balance-modal')).toBeInTheDocument();

      // Select $50,000
      const preset50k = screen.getByTestId('paper-preset-bal-50000');
      act(() => {
        fireEvent.click(preset50k);
      });

      // Click Reset Fresh
      const resetFreshBtn = screen.getByTestId('paper-reset-with-balance-btn');
      act(() => {
        fireEvent.click(resetFreshBtn);
      });

      // State should be reset fresh to $50,000 and positions cleared
      expect(useAppStore.getState().paperAccount.balance).toBe(50000);
      expect(useAppStore.getState().paperAccount.initialBalance).toBe(50000);
      expect(useAppStore.getState().paperPositions.length).toBe(0);
    });
  });

  describe('Chart Settings -> Trading Tab Integration', () => {
    it('displays Paper Trading Connected banner with live account metrics', () => {
      useAppStore.setState({
        isSettingsModalOpen: true,
        settingsModalSection: 'trading',
        paperAccount: { initialBalance: 100000, balance: 75000, equity: 76500, currency: 'USD' },
      });
      render(<ChartSettingsModal />);

      expect(screen.getByTestId('trading-connection-banner')).toBeInTheDocument();
      expect(screen.getByText('Paper Trading Connected')).toBeInTheDocument();
      expect(screen.getByText('SIMULATED EXECUTION ACTIVE')).toBeInTheDocument();
      expect(screen.getByText(/75,000.00/)).toBeInTheDocument();
    });

    it('opens Paper Trading Panel and closes settings modal when Open Paper Trading Panel button is clicked', () => {
      useAppStore.setState({
        isSettingsModalOpen: true,
        settingsModalSection: 'trading',
        isPaperBottomPanelOpen: false,
      });
      render(<ChartSettingsModal />);

      const openPanelBtn = screen.getByTestId('trading-settings-open-panel-btn');
      act(() => {
        fireEvent.click(openPanelBtn);
      });

      expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(true);
      expect(useAppStore.getState().isSettingsModalOpen).toBe(false);
    });

    it('hides ChartBuySellWidget when tradingShowBuySellButtons is false in chartSettings', () => {
      useAppStore.setState({
        chartSettings: {
          ...DEFAULT_CHART_SETTINGS,
          tradingShowBuySellButtons: false,
        },
      });
      const { rerender } = render(<ChartBuySellWidget />);

      // When tradingShowBuySellButtons is false, widget should be completely hidden
      expect(screen.queryByTestId('chart-buy-sell-widget')).not.toBeInTheDocument();
      expect(screen.queryByTestId('paper-widget-toggle-btn')).not.toBeInTheDocument();

      // Enable tradingShowBuySellButtons
      act(() => {
        useAppStore.setState({
          chartSettings: {
            ...DEFAULT_CHART_SETTINGS,
            tradingShowBuySellButtons: true,
          },
        });
      });
      rerender(<ChartBuySellWidget />);

      expect(screen.getByTestId('chart-buy-sell-widget')).toBeInTheDocument();
    });
  });

  describe('NSE & Option Contract Paper Trading Accuracy', () => {
    const niftyInstrument: Instrument = {
      id: 'FYERS:INDEX:NIFTY50',
      symbol: 'NIFTY50',
      displayName: 'NIFTY 50 Index',
      assetCategory: 'INDEX',
      baseCurrency: 'NIFTY',
      quoteCurrency: 'INR',
      dataProvider: 'FYERS',
      productType: 'SPOT',
      pricePrecision: 2,
      pipSize: 0.05,
      isActive: true,
      feedStatus: 'ACTIVE',
    };

    it('parses Indian NSE option expiry at 15:30 IST (10:00 UTC) matching live DTE', () => {
      const refNowMs = Date.parse('2026-11-27T07:35:32Z');
      const expiryMs = parseOptionExpiryTimestampMs('01-Dec-2026', {
        isIndian: true,
        referenceNowMs: refNowMs,
      });
      expect(expiryMs).toBe(Date.UTC(2026, 11, 1, 10, 0, 0));
      const dteDays = (expiryMs - refNowMs) / 86400000;
      expect(dteDays).toBeCloseTo(4.1, 1);
    });

    it('executes NSE Call option orders, calibrates spot ticks without false BS drop, syncs chain LTP, and closes at option price', () => {
      const refNowMs = Date.parse('2026-11-27T07:35:32Z');
      vi.useFakeTimers();
      vi.setSystemTime(refNowMs);
      try {
      const expiryMs = parseOptionExpiryTimestampMs('01-Dec-2026', {
        isIndian: true,
        referenceNowMs: refNowMs,
      });

      act(() => {
        useAppStore.setState({
          instruments: [niftyInstrument],
          selectedInstrumentId: niftyInstrument.id,
          selectedSymbol: 'NIFTY50',
          candles: [
            {
              ...generateMockCandle(25690.05),
              instrumentId: niftyInstrument.id,
              symbol: 'NIFTY50',
              open: 25687.9,
              high: 25697.2,
              low: 25688.15,
              close: 25690.05,
              openTimeMs: refNowMs,
            },
          ],
          tickerSnapshots: {
            [niftyInstrument.id]: {
              instrumentId: niftyInstrument.id,
              lastPrice: 25690.05,
              changePercent: 0.01,
              volume: 112215,
              isPartial: false,
              updatedAtMs: refNowMs,
            },
          },
          paperPositions: [],
          paperOrders: [],
          paperTradeHistory: [],
        });

        // 1. Place Limit Buy at ₹143.67 when Option LTP is ₹143.67 (must NOT compare against Spot ₹25,690!)
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'LIMIT',
          price: 143.67,
          qty: 1,
          symbol: 'NIFTY 25700 CE',
          currency: 'INR',
          exchange: 'INDIAN_MARKET',
          optionDetails: {
            strike: 25700,
            optionType: 'CALL',
            expiryMs,
            iv: 12.83,
            delta: 0.5145,
            theta: -19.49,
            underlyingSymbol: 'NIFTY',
            contractSymbol: 'OPTIDXNIFTY01-12-2026CE25700.00',
            riskFreeRate: 0.07,
            entrySpotPrice: 25690.05,
            lastExchangeQuote: 143.67,
            lastExchangeQuoteAtMs: refNowMs,
            lastExchangeSpot: 25690.05,
          },
        });
      });

      let state = useAppStore.getState();
      expect(state.paperPositions).toHaveLength(1);
      expect(state.paperOrders.filter((o) => o.status === 'OPEN')).toHaveLength(0);
      expect(state.paperPositions[0].entryPrice).toBe(143.67);
      expect(state.paperPositions[0].multiplier).toBe(75);
      expect(state.paperPositions[0].currency).toBe('INR');

      // 2. Unrelated BTCUSDT watchlist tick must NEVER overwrite or corrupt NIFTY option pricing
      act(() => {
        useAppStore.getState().evaluatePaperOrdersAndPositions(60744, refNowMs + 500, 'BINANCE:SPOT:BTCUSDT');
      });
      expect(useAppStore.getState().paperPositions[0].currentPrice).toBe(143.67);

      // 3. Minor NIFTY spot tick (25690.05 -> 25688.90, -1.15 pts) must stay near ₹143, NOT drop to ₹124!
      act(() => {
        useAppStore.getState().evaluatePaperOrdersAndPositions(25688.9, refNowMs + 1000, niftyInstrument.id);
      });
      state = useAppStore.getState();
      expect(state.paperPositions[0].currentPrice).toBeGreaterThan(141);
      expect(state.paperPositions[0].currentPrice).toBeLessThan(144);

      // Verify pure anchored helper behavior as well
      const anchoredCheck = evaluateAnchoredOptionPrice(
        state.paperPositions[0].optionDetails!,
        25688.9,
        refNowMs + 1000,
      );
      expect(anchoredCheck.currentMarkPrice).toBeGreaterThan(141);

      // 4. Resting BUY LIMIT below current option premium (₹138.50) stays OPEN, then fills when Option Chain hits ₹138.00
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'LIMIT',
          price: 138.5,
          qty: 1,
          symbol: 'NIFTY 25700 CE',
          currency: 'INR',
          exchange: 'INDIAN_MARKET',
          optionDetails: {
            strike: 25700,
            optionType: 'CALL',
            expiryMs,
            iv: 12.83,
            underlyingSymbol: 'NIFTY',
            contractSymbol: 'OPTIDXNIFTY01-12-2026CE25700.00',
            riskFreeRate: 0.07,
            entrySpotPrice: 25688.9,
            lastExchangeQuote: 143.0,
            lastExchangeQuoteAtMs: refNowMs + 1000,
            lastExchangeSpot: 25688.9,
          },
        });
      });
      expect(useAppStore.getState().paperOrders.filter((o) => o.status === 'OPEN')).toHaveLength(1);

      const mockChainUpdate: OptionChainSnapshot = {
        underlying: 'NIFTY',
        provider: 'NSE',
        exchange: 'NSE',
        spotPrice: 25688.9,
        spotChange24hPct: 0.18,
        status: 'LIVE',
        statusReason: null,
        coverageStatus: 'FULL',
        availableExpiries: ['01-Dec-2026'],
        selectedExpiry: '01-Dec-2026',
        dte: 4.1,
        totalCallOi: 4266662,
        totalPutOi: 2981851,
        pcrRatio: 0.699,
        maxPainStrike: 25750,
        updatedAtMs: refNowMs + 5000,
        source: 'NSE_INDIA',
        dataProvenance: 'EXCHANGE_REAL',
        isStale: false,
        strikes: [
          {
            strike: 25700,
            isAtm: true,
            distanceFromSpotPct: 0.04,
            call: {
              symbol: 'OPTIDXNIFTY01-12-2026CE25700.00',
              strike: 25700,
              side: 'CALL',
              expiry: '01-Dec-2026',
              expiryDateFormatted: '01 Dec 2026',
              dte: 4.1,
              ltp: 138.0,
              bid: 137.9,
              ask: 138.1,
              iv: 12.83,
              delta: 0.5145,
              theta: -19.49,
              oi: 151873,
              oiChange: 1000,
              volume: 1974764,
              isItm: false,
            },
            put: {
              symbol: 'OPTIDXNIFTY01-12-2026PE25700.00',
              strike: 25700,
              side: 'PUT',
              expiry: '01-Dec-2026',
              expiryDateFormatted: '01 Dec 2026',
              dte: 4.1,
              ltp: 175.66,
              bid: 175.5,
              ask: 175.8,
              iv: 13.1,
              delta: -0.4855,
              theta: -18.2,
              oi: 169354,
              oiChange: 500,
              volume: 3926275,
              isItm: true,
            },
          },
        ],
      };

      act(() => {
        useAppStore.getState().syncPaperOptionsFromChain(mockChainUpdate);
      });

      state = useAppStore.getState();
      // Both open order filled and open positions synced to exact exchange quote ₹138.00!
      expect(state.paperOrders.filter((o) => o.status === 'OPEN')).toHaveLength(0);
      expect(state.paperPositions).toHaveLength(2);
      expect(state.paperPositions[1].currentPrice).toBe(138.0);
      expect(state.paperPositions[1].theta).toBe(-19.49);

      // 5. Closing the option position without explicit exitPrice uses option quote (~₹138), NEVER Spot (₹25,690)!
      const posToCloseId = state.paperPositions[1].id;
      act(() => {
        useAppStore.getState().closePaperPosition(posToCloseId);
      });
      state = useAppStore.getState();
      expect(state.paperTradeHistory[0].exitPrice).toBeCloseTo(138.0, 2);
      expect(state.paperTradeHistory[0].exitPrice).toBeLessThan(200);
      } finally {
        vi.useRealTimers();
      }
    });

    it('repairs legacy saved NSE option positions without contractSymbol and renders Strike, CE/PE, Expiry and Date/Time in UI', () => {
      const refNowMs = Date.parse('2026-11-27T07:54:04Z');
      const staleFallbackExp = refNowMs + 7 * 86400000;
      const frontExpMs = parseOptionExpiryTimestampMs('01-Dec-2026', {
        isIndian: true,
        referenceNowMs: refNowMs,
      });

      act(() => {
        useAppStore.setState({
          isPaperBottomPanelOpen: true,
          instruments: [niftyInstrument],
          selectedInstrumentId: niftyInstrument.id,
          selectedSymbol: 'NIFTY50',
          selectedExchange: 'FYERS',
          paperPositions: [
            {
              id: 'legacy-opt-pos-1',
              instrumentId: niftyInstrument.id,
              symbol: 'NIFTY',
              side: 'BUY',
              qty: 1,
              entryPrice: 143.67,
              entryTimeMs: refNowMs,
              currentPrice: 120.16,
              unrealizedPnl: -1763.25,
              unrealizedPnlPercent: -16.36,
              multiplier: 75,
              currency: 'INR',
              exchange: 'INDIAN_MARKET',
              optionDetails: {
                strike: 25700,
                optionType: 'CALL',
                expiryMs: staleFallbackExp,
                iv: 12.83,
                underlyingSymbol: 'NIFTY',
              },
            },
          ],
          paperOrders: [
            {
              id: 'legacy-opt-ord-1',
              instrumentId: niftyInstrument.id,
              symbol: 'NIFTY 25400 PE',
              side: 'BUY',
              type: 'LIMIT',
              price: 55.0,
              qty: 1,
              status: 'OPEN',
              createdAtMs: refNowMs,
              currency: 'INR',
              exchange: 'INDIAN_MARKET',
              optionDetails: {
                strike: 25400,
                optionType: 'PUT',
                expiryMs: frontExpMs,
                iv: 13.5,
                underlyingSymbol: 'NIFTY',
              },
            },
          ],
          paperTradeHistory: [],
        });

        useAppStore.getState().syncPaperOptionsFromChain({
          underlying: 'NIFTY',
          provider: 'NSE',
          exchange: 'NSE',
          spotPrice: 25666.45,
          spotChange24hPct: 0.06,
          status: 'LIVE',
          statusReason: null,
          coverageStatus: 'FULL',
          availableExpiries: ['01-Dec-2026', '08-Dec-2026'],
          selectedExpiry: '01-Dec-2026',
          dte: 4.1,
          totalCallOi: 4266662,
          totalPutOi: 2981851,
          pcrRatio: 0.7,
          maxPainStrike: 25700,
          updatedAtMs: refNowMs + 1000,
          source: 'NSE_INDIA',
          dataProvenance: 'EXCHANGE_REAL',
          isStale: false,
          strikes: [
            {
              strike: 25700,
              isAtm: true,
              distanceFromSpotPct: 0.13,
              call: {
                symbol: 'OPTIDXNIFTY01-12-2026CE25700.00',
                strike: 25700,
                side: 'CALL',
                expiry: '01-Dec-2026',
                expiryDateFormatted: '01 Dec 2026',
                dte: 4.1,
                ltp: 132.4,
                bid: 132.3,
                ask: 132.5,
                iv: 12.83,
                delta: 0.51,
                theta: -19.49,
                oi: 151000,
                oiChange: 100,
                volume: 100000,
                isItm: false,
              },
              put: {
                symbol: 'OPTIDXNIFTY01-12-2026PE25700.00',
                strike: 25700,
                side: 'PUT',
                expiry: '01-Dec-2026',
                expiryDateFormatted: '01 Dec 2026',
                dte: 4.1,
                ltp: 170.0,
                bid: 169.9,
                ask: 170.1,
                iv: 13.0,
                delta: -0.49,
                theta: -18.5,
                oi: 160000,
                oiChange: 100,
                volume: 100000,
                isItm: true,
              },
            },
          ],
        });
      });

      const repairedPos = useAppStore.getState().paperPositions[0];
      expect(repairedPos.currentPrice).toBe(132.4);
      expect(repairedPos.optionDetails?.contractSymbol).toBe('OPTIDXNIFTY01-12-2026CE25700.00');
      expect(repairedPos.optionDetails?.expiryMs).toBe(frontExpMs);

      const { unmount } = render(<BottomTradingPanel />);
      expect(screen.getByText('Strike / Expiry')).toBeInTheDocument();
      expect(screen.getAllByText('Date & Time').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/25,700/)).toBeInTheDocument();
      expect(screen.getByText('CE')).toBeInTheDocument();
      expect(screen.getByText(/01 Dec 2026/)).toBeInTheDocument();
      expect(screen.getByText(/27 Nov/)).toBeInTheDocument();

      // Switch to Orders tab and verify Strike / PE / Expiry / Date & Time render there too
      act(() => {
        fireEvent.click(screen.getByTestId('bottom-panel-tab-orders'));
      });
      expect(screen.getByText(/25,400/)).toBeInTheDocument();
      expect(screen.getByText('PE')).toBeInTheDocument();
      unmount();

      // Verify sidebar PaperTradingPanel also displays Strike, CE/PE, Expiry and Date & Time
      render(<PaperTradingPanel />);
      act(() => {
        fireEvent.click(screen.getByTestId('paper-tab-positions'));
      });
      expect(screen.getByText(/25,700 CE/)).toBeInTheDocument();
      expect(screen.getByText(/Exp: 01 Dec 2026/)).toBeInTheDocument();
    });

    it('opens option strike chart when clicking strike price in BottomTradingPanel or PaperTradingPanel', async () => {
      const refNowMs = Date.parse('2026-11-27T07:54:04Z');
      const frontExpMs = parseOptionExpiryTimestampMs('01-Dec-2026', {
        isIndian: true,
        referenceNowMs: refNowMs,
      });

      const prevBridge = (window as any).insiderview;
      (window as any).insiderview = {
        ...(prevBridge || {}),
        fyers: {
          searchOptions: vi.fn().mockResolvedValue({
            totalMatches: 1,
            count: 1,
            totalCatalog: 81705,
            instruments: [
              {
                id: 'FYERS:OPTIONS:NIFTY26D0125650PE',
                symbol: 'NIFTY26D0125650PE',
                displayName: 'NIFTY 01 Dec 26 25650 PE',
                assetCategory: 'OPTIONS',
                dataProvider: 'FYERS',
                productType: 'OPTIONS',
                baseCurrency: 'NIFTY',
                quoteCurrency: 'INR',
                providerSymbol: 'NSE:NIFTY26D0125650PE',
                pipSize: 0.05,
                pricePrecision: 2,
                isActive: true,
                feedStatus: 'CONNECTED',
                underlying: 'NIFTY',
                strike: 25650,
                optionType: 'PUT',
                expiryMs: frontExpMs,
              },
            ],
          }),
        },
      };

      try {
        act(() => {
          useAppStore.setState({
            isPaperBottomPanelOpen: true,
            activeWorkspace: 'options',
            activeTimeframe: '1M',
            chartTabs: [
              {
                id: 'tab-1',
                instrumentId: niftyInstrument.id,
                symbol: 'NIFTY50',
                title: 'NIFTY50 · 1M',
                timeframe: '1M',
                chartType: 'candlestick',
                exchange: 'FYERS',
              },
            ],
            activeTabId: 'tab-1',
            paperPositions: [
              {
                id: 'pos-strike-click-1',
                instrumentId: niftyInstrument.id,
                symbol: 'NIFTY 25650 PE',
                side: 'BUY',
                qty: 1,
                entryPrice: 164.75,
                entryTimeMs: refNowMs,
                currentPrice: 187.75,
                unrealizedPnl: 1663.82,
                unrealizedPnlPercent: 13.47,
                currency: 'INR',
                exchange: 'INDIAN_MARKET',
                multiplier: 75,
                optionDetails: {
                  strike: 25650,
                  optionType: 'PUT',
                  expiryMs: frontExpMs,
                  iv: 13.2,
                  underlyingSymbol: 'NIFTY',
                  contractSymbol: 'OPTIDXNIFTY01-12-2026PE25650.00',
                },
              },
            ],
            paperOrders: [],
            paperTradeHistory: [],
          });
        });

        const { unmount } = render(<BottomTradingPanel />);
        const bottomStrikeBtn = screen.getByTestId('paper-strike-chart-btn');
        fireEvent.click(bottomStrikeBtn);

        await waitFor(() => {
          expect(useAppStore.getState().selectedInstrumentId).toBe('FYERS:OPTIONS:NIFTY26D0125650PE');
          expect(useAppStore.getState().selectedSymbol).toBe('NIFTY26D0125650PE');
          expect(useAppStore.getState().activeWorkspace).toBe('chart');
          // Inheriting coarse 1M monthly timeframe automatically switches option strike chart to 5m intraday candles
          expect(useAppStore.getState().activeTimeframe).toBe('5m');
        });
        unmount();

        // Verify trade overlays match NIFTY 25650 PE position onto FYERS:OPTIONS:NIFTY26D0125650PE chart
        const openedPos = useAppStore.getState().paperPositions[0];
        expect(
          doesPaperTradeMatchChart(openedPos, 'NIFTY26D0125650PE', 'FYERS:OPTIONS:NIFTY26D0125650PE'),
        ).toBe(true);
        expect(
          doesPaperTradeMatchChart(openedPos, 'NIFTY26D0125400PE', 'FYERS:OPTIONS:NIFTY26D0125400PE'),
        ).toBe(false);

        const fakeController = {
          priceToCoordinate: () => 120,
          timeToCoordinate: () => 240,
        } as any;
        const overlayRender = render(
          <ChartTradingOverlay
            controller={fakeController}
            plotBounds={{ left: 0, top: 0, width: 800, height: 400 }}
          />,
        );
        expect(screen.getByTestId(`chart-position-badge-${openedPos.id}`)).toHaveTextContent('₹164.75');
        expect(screen.getByTestId(`chart-position-badge-${openedPos.id}`)).toHaveTextContent('+₹1663.82');
        expect(screen.getByTestId(`chart-pos-entry-marker-${openedPos.id}`)).toBeInTheDocument();
        overlayRender.unmount();

        const openSpy = vi.spyOn(backendClient, 'openOptionStrikeChart');
        render(<PaperTradingPanel />);
        fireEvent.click(screen.getByTestId('paper-tab-positions'));
        fireEvent.click(screen.getByTestId('paper-panel-strike-chart-btn'));
        expect(openSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            symbol: 'NIFTY 25650 PE',
            currency: 'INR',
            referenceLtp: 187.75,
          }),
        );
        openSpy.mockRestore();
      } finally {
        (window as any).insiderview = prevBridge;
      }
    });

    it('calculates realistic Indian broker NSE option charges, direct FYERS option ticks, spot-up Put loss, and Theta decay', () => {
      const refNowMs = Date.parse('2026-11-26T08:01:11Z'); // Thu 13:31:11 IST (+24h = Fri 13:31:11 IST, open session!)
      vi.useFakeTimers();
      vi.setSystemTime(refNowMs);
      try {
        const frontExpMs = parseOptionExpiryTimestampMs('01-Dec-2026', {
        isIndian: true,
        referenceNowMs: refNowMs,
      });
      const spec = getExchangeSpecification({ dataProvider: 'FYERS' }, 'FYERS:OPTIONS:NIFTY26D0125650PE');
      expect(spec.contractMultiplier).toBe(75);
      expect(normalizeOptionUnderlyingKey('FYERS:OPTIONS:NIFTY26D0125650PE')).toBe('NIFTY');

      // 1. Realistic Indian Broker Charges for NSE Options (₹20 flat + NSE Txn 0.03503% + SEBI/IPFT + Stamp BUY / 0.1% STT SELL + 18% GST)
      const buyFee = calculateOrderFees(spec, 'BUY', 164.75, 1, 'FYERS:OPTIONS:NIFTY26D0125650PE');
      const sellFee = calculateOrderFees(spec, 'SELL', 186.65, 1, 'FYERS:OPTIONS:NIFTY26D0125650PE');
      // Buy notional = 164.75 * 75 = ₹12,356.25 -> brokerage ₹20 + NSE/SEBI ~₹4.40 + GST ~₹4.39 + stamp ~₹0.37 ≈ ₹29.16
      expect(buyFee).toBeGreaterThan(28);
      expect(buyFee).toBeLessThan(31);
      // Sell includes 0.1% Option STT (~₹14) + ₹20 + NSE/SEBI + GST ≈ ₹43.9
      expect(sellFee).toBeGreaterThan(42);
      expect(sellFee).toBeLessThan(47);

      act(() => {
        useAppStore.getState().resetPaperAccount(100000);
        useAppStore.setState({
          instruments: [
            {
              id: 'FYERS:INDEX:NIFTY50',
              symbol: 'NIFTY 50',
              displayName: 'NIFTY 50',
              assetCategory: 'INDEX',
              baseCurrency: 'NIFTY50',
              quoteCurrency: 'INR',
              dataProvider: 'FYERS',
              productType: 'SPOT',
              pricePrecision: 2,
              pipSize: 0.05,
              isActive: true,
              feedStatus: 'ACTIVE',
            },
            {
              id: 'FYERS:OPTIONS:NIFTY26D0125650PE',
              symbol: 'NIFTY26D0125650PE',
              displayName: 'NIFTY 01 Dec 26 25650 PE',
              assetCategory: 'OPTIONS',
              baseCurrency: 'NIFTY',
              quoteCurrency: 'INR',
              dataProvider: 'FYERS',
              productType: 'OPTIONS',
              pricePrecision: 2,
              pipSize: 0.05,
              isActive: true,
              feedStatus: 'ACTIVE',
            },
          ],
          selectedInstrumentId: 'FYERS:OPTIONS:NIFTY26D0125650PE',
          selectedSymbol: 'NIFTY26D0125650PE',
          tickerSnapshots: {
            'FYERS:INDEX:NIFTY50': {
              instrumentId: 'FYERS:INDEX:NIFTY50',
              lastPrice: 25683.4,
              changeAbs: 0,
              changePercent: 0,
              volume: 1000,
              isPartial: false,
              updatedAtMs: refNowMs,
            },
            'FYERS:OPTIONS:NIFTY26D0125650PE': {
              instrumentId: 'FYERS:OPTIONS:NIFTY26D0125650PE',
              lastPrice: 164.75,
              changeAbs: 0,
              changePercent: 0,
              volume: 1000,
              isPartial: false,
              updatedAtMs: refNowMs,
            },
          },
          candles: [
            {
              instrumentId: 'FYERS:OPTIONS:NIFTY26D0125650PE',
              symbol: 'NIFTY26D0125650PE',
              provider: 'FYERS',
              productType: 'OPTIONS',
              timeframe: '5m',
              openTimeMs: refNowMs,
              open: 164,
              high: 165,
              low: 163.5,
              close: 164.75,
              volume: 1000,
              volumeAvailable: true,
              isComplete: true,
              source: 'LIVE_STREAM',
              ingestedAt: new Date(refNowMs).toISOString(),
            },
          ],
          paperPositions: [],
          paperOrders: [],
          paperTradeHistory: [],
        });

        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          price: 164.75,
          qty: 1,
          symbol: 'NIFTY 25650 PE',
          currency: 'INR',
          exchange: 'INDIAN_MARKET',
          optionDetails: {
            strike: 25650,
            optionType: 'PUT',
            expiryMs: frontExpMs,
            iv: 13.2,
            theta: 18.64, // upstream positive magnitude must normalize to buyer decay <= 0
            underlyingSymbol: 'NIFTY',
            contractSymbol: 'OPTIDXNIFTY01-12-2026PE25650.00',
            riskFreeRate: 0.07,
            lastExchangeQuote: 164.75,
            lastExchangeQuoteAtMs: refNowMs,
          },
        });
      });

      let state = useAppStore.getState();
      expect(state.paperPositions).toHaveLength(1);
      // Should record real NIFTY spot (25683.40), NEVER option premium 164.75!
      expect(state.paperPositions[0].optionDetails?.entrySpotPrice).toBeCloseTo(25683.4, 1);
      // Theta should be negative daily decay for buyer
      expect(state.paperPositions[0].theta).toBeLessThan(0);
      // Initial open P&L includes entry Indian broker charges (-buyFee)
      expect(state.paperPositions[0].unrealizedPnl).toBeCloseTo(-buyFee, 2);

      // 2. When NIFTY Spot rallies UP (+60 pts -> 25743.4), PUT BUY loses value AND loses money!
      act(() => {
        useAppStore.getState().evaluatePaperOrdersAndPositions(25743.4, refNowMs + 60_000, 'FYERS:INDEX:NIFTY50');
      });
      state = useAppStore.getState();
      expect(state.paperPositions[0].currentPrice).toBeLessThan(164.75);
      expect(state.paperPositions[0].unrealizedPnl).toBeLessThan(0);

      // 3. Passing 24 hours with NIFTY Spot returning to entry (25683.4) STILL loses value from Theta time decay!
      act(() => {
        useAppStore.getState().evaluatePaperOrdersAndPositions(25683.4, refNowMs + 86_400_000, 'FYERS:INDEX:NIFTY50');
      });
      state = useAppStore.getState();
      expect(state.paperPositions[0].currentPrice).toBeLessThan(164.75);
      expect(state.paperPositions[0].unrealizedPnl).toBeLessThan(-buyFee);

      // 4. Direct FYERS Option Strike chart tick (FYERS:OPTIONS:NIFTY26D0125650PE @ ₹186.65) updates currentPrice & P&L directly (not BS spot!)
      act(() => {
        useAppStore.getState().evaluatePaperOrdersAndPositions(
          186.65,
          Date.parse('2026-11-27T09:55:00Z'), // Fri 15:25:00 IST (within live NSE market hours)
          'FYERS:OPTIONS:NIFTY26D0125650PE',
        );
      });
      state = useAppStore.getState();
      expect(state.paperPositions[0].currentPrice).toBe(186.65);
      const expectedOpenPnl = (186.65 - 164.75) * 75 - buyFee;
      expect(state.paperPositions[0].unrealizedPnl).toBeCloseTo(expectedOpenPnl, 2);
      // Synced lastExchangeSpot stays valid (25683.4) for future spot moves
      expect(state.paperPositions[0].optionDetails?.lastExchangeSpot).toBeCloseTo(25683.4, 1);

      // 5. Closing deducts both Entry + Exit Indian Broker fees from Net Realized P&L
      const posId = state.paperPositions[0].id;
      act(() => {
        useAppStore.getState().closePaperPosition(posId, 186.65);
      });
      state = useAppStore.getState();
      expect(state.paperPositions).toHaveLength(0);
        expect(state.paperTradeHistory[0].realizedPnl).toBeCloseTo((186.65 - 164.75) * 75 - (buyFee + sellFee), 2);
        expect(state.paperTradeHistory[0].feesPaid).toBeCloseTo(buyFee + sellFee, 2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('hides historical traded markers by default on startup and toggles them ON/OFF from Paper Trading header', () => {
      try {
        window.localStorage.removeItem('insiderview_paper_historical_levels_visible');
        window.localStorage.removeItem('insiderview_dismissed_exec_markers');
      } catch {}

      const nowMs = Date.now();
      act(() => {
        useAppStore.setState({
          selectedSymbol: 'CHFJPY',
          selectedInstrumentId: 'EXNESS_API:FOREX:CHFJPY',
          isPaperBottomPanelOpen: true,
          isHistoricalTradeLevelsVisible: false,
          paperPositions: [],
          paperOrders: [],
          paperTradeHistory: [
            {
              id: 'hist-chfjpy-1',
              instrumentId: 'EXNESS_API:FOREX:CHFJPY',
              symbol: 'CHFJPY',
              side: 'SELL',
              qty: 0.1,
              entryPrice: 191.0,
              exitPrice: 190.85,
              entryTimeMs: nowMs - 120_000,
              exitTimeMs: nowMs - 60_000,
              realizedPnl: 15.0,
              realizedPnlPercent: 0.08,
              reason: 'CLOSE_MARKET',
              currency: 'USD',
              exchange: 'FOREX',
            },
          ],
        });
      });

      const mockController = {
        priceToCoordinate: () => 220,
        timeToCoordinate: () => 340,
        setScrollAndPanDisabled: () => {},
      } as any;

      render(
        <>
          <ChartTradingOverlay
            controller={mockController}
            plotBounds={{ left: 0, top: 0, width: 900, height: 600 }}
          />
          <BottomTradingPanel />
        </>,
      );

      // Default OFF on restart: historical SELL marker & level must NOT render
      const toggleBtn = screen.getByTestId('paper-toggle-historical-levels-btn');
      expect(toggleBtn).toHaveTextContent('Historical Levels: OFF');
      expect(screen.queryByTestId('chart-exec-marker-hist-chfjpy-1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('chart-exec-level-hist-chfjpy-1')).not.toBeInTheDocument();

      // Toggle ON inside Paper Trading -> marker & horizontal traded level render immediately
      fireEvent.click(toggleBtn);
      expect(toggleBtn).toHaveTextContent('Historical Levels: ON');
      expect(screen.getByTestId('chart-exec-marker-hist-chfjpy-1')).toHaveTextContent('SELL 0.1');
      expect(screen.getByTestId('chart-exec-level-hist-chfjpy-1')).toBeInTheDocument();
      expect(useAppStore.getState().isHistoricalTradeLevelsVisible).toBe(true);
      expect(useAppStore.getState().chartSettings.tradingShowExecutedTrades).toBe(true);

      // Toggle OFF -> cleanly removes from chart again & syncs OFF state
      fireEvent.click(toggleBtn);
      expect(toggleBtn).toHaveTextContent('Historical Levels: OFF');
      expect(screen.queryByTestId('chart-exec-marker-hist-chfjpy-1')).not.toBeInTheDocument();
      expect(useAppStore.getState().isHistoricalTradeLevelsVisible).toBe(false);
      expect(useAppStore.getState().chartSettings.tradingShowExecutedTrades).toBe(false);
    });
  });

  describe('Market-Hours Enforcement, AMO Queue & Replay Bypass', () => {
    const nseRelianceInst: Instrument = {
      id: 'FYERS:STOCK:RELIANCE',
      symbol: 'RELIANCE',
      displayName: 'Reliance Industries',
      assetCategory: 'STOCK',
      baseCurrency: 'RELIANCE',
      quoteCurrency: 'INR',
      dataProvider: 'FYERS',
      productType: 'STOCK',
      pricePrecision: 2,
      pipSize: 0.05,
      isActive: true,
      feedStatus: 'ACTIVE',
    };

    const eurusdInst: Instrument = {
      id: 'EXNESS_API:FOREX:EURUSD',
      symbol: 'EURUSD',
      displayName: 'EUR / USD',
      assetCategory: 'FOREX',
      baseCurrency: 'EUR',
      quoteCurrency: 'USD',
      dataProvider: 'EXNESS_API',
      productType: 'FOREX',
      pricePrecision: 5,
      pipSize: 0.0001,
      isActive: true,
      feedStatus: 'ACTIVE',
    };

    it('classifies Crypto 24/7, NSE/BSE (09:15-15:30 IST), MCX (09:00-23:30 IST), and DST-aware Forex/CFD hours cleanly', () => {
      // Fri 2026-12-18 22:15 IST (= 16:45 UTC): NSE closed, MCX open, Forex (EST) open, Crypto open
      const fri2215Ist = Date.UTC(2026, 11, 18, 16, 45, 0);
      expect(getMarketSessionStatus('RELIANCE', 'FYERS', fri2215Ist).isOpen).toBe(false);
      expect(getMarketSessionStatus('NIFTY', 'NSE', fri2215Ist).isOpen).toBe(false);
      expect(getMarketSessionStatus('CRUDEOIL', 'MCX', fri2215Ist).isOpen).toBe(true);
      expect(getMarketSessionStatus('EURUSD', 'EXNESS', fri2215Ist).isOpen).toBe(true);
      expect(getMarketSessionStatus('BTCUSDT', 'BINANCE', fri2215Ist).isOpen).toBe(true);
      expect(getMarketSessionStatus('SOLINR', 'COINDCX', fri2215Ist).isOpen).toBe(true);

      // NSE exact IST boundaries: 09:14 closed, 09:15 open, 15:29 open, 15:30 closed
      expect(getMarketSessionStatus('NIFTY', 'NSE', Date.UTC(2026, 11, 18, 3, 44, 0)).isOpen).toBe(false);
      expect(getMarketSessionStatus('NIFTY', 'NSE', Date.UTC(2026, 11, 18, 3, 45, 0)).isOpen).toBe(true);
      expect(getMarketSessionStatus('NIFTY', 'NSE', Date.UTC(2026, 11, 18, 9, 59, 0)).isOpen).toBe(true);
      expect(getMarketSessionStatus('NIFTY', 'NSE', Date.UTC(2026, 11, 18, 10, 0, 0)).isOpen).toBe(false);

      // MCX exact IST boundaries: 08:59 closed, 09:00 open, 23:29 open, 23:30 closed
      expect(getMarketSessionStatus('GOLD', 'MCX', Date.UTC(2026, 11, 18, 3, 29, 0)).isOpen).toBe(false);
      expect(getMarketSessionStatus('GOLD', 'MCX', Date.UTC(2026, 11, 18, 3, 30, 0)).isOpen).toBe(true);
      expect(getMarketSessionStatus('NATURALGAS', 'MCX', Date.UTC(2026, 11, 18, 17, 59, 0)).isOpen).toBe(true);
      expect(getMarketSessionStatus('NATURALGAS', 'MCX', Date.UTC(2026, 11, 18, 18, 0, 0)).isOpen).toBe(false);

      // Forex DST check: Summer EDT rollover at 21:00 UTC vs Winter EST rollover at 22:00 UTC
      expect(getMarketSessionStatus('XAUUSD', 'EXNESS', Date.UTC(2026, 6, 17, 20, 59, 0)).isOpen).toBe(true);
      expect(getMarketSessionStatus('XAUUSD', 'EXNESS', Date.UTC(2026, 6, 17, 21, 0, 0)).isOpen).toBe(false);
      expect(getMarketSessionStatus('USOIL', 'DUKASCOPY', Date.UTC(2026, 6, 19, 20, 59, 0)).isOpen).toBe(false);
      expect(getMarketSessionStatus('USOIL', 'DUKASCOPY', Date.UTC(2026, 6, 19, 21, 0, 0)).isOpen).toBe(true);
      expect(getMarketSessionStatus('EURUSD', 'EXNESS', Date.UTC(2026, 11, 18, 21, 59, 0)).isOpen).toBe(true);
      expect(getMarketSessionStatus('EURUSD', 'EXNESS', Date.UTC(2026, 11, 18, 22, 0, 0)).isOpen).toBe(false);
      expect(getMarketSessionStatus('US500', 'EXNESS', Date.UTC(2026, 11, 19, 12, 0, 0)).isOpen).toBe(false);
    });

    it('enforces NSE closed-market blocks, AMO queueing (even when marketable), cancel/modify, paused SL/TP, and Monday reopen fill', () => {
      const friOpenMs = Date.UTC(2026, 11, 18, 7, 30, 0); // Fri 13:00 IST (open)
      const friClosedMs = Date.UTC(2026, 11, 18, 16, 45, 0); // Fri 22:15 IST (closed)
      const sunClosedMs = Date.UTC(2026, 11, 20, 6, 30, 0); // Sun 12:00 IST (closed)
      const monOpenMs = Date.UTC(2026, 11, 21, 3, 46, 0); // Mon 09:16 IST (reopen!)

      vi.useFakeTimers();
      try {
        // 1. Seed an open NSE position during live hours (Fri 13:00 IST) with SL/TP
        vi.setSystemTime(friOpenMs);
        act(() => {
          useAppStore.getState().resetPaperAccount(500_000, 'nse_inr');
          useAppStore.getState().switchPaperAccount('nse_inr');
          useAppStore.setState({
            instruments: [nseRelianceInst],
            selectedInstrumentId: nseRelianceInst.id,
            selectedSymbol: nseRelianceInst.symbol,
            selectedExchange: 'FYERS',
            connectedTradingAccount: 'PAPER',
            isPaperBottomPanelOpen: true,
            isReplayActive: false,
            candles: [
              {
                ...generateMockCandle(1300),
                instrumentId: nseRelianceInst.id,
                symbol: 'RELIANCE',
                openTimeMs: friOpenMs,
              },
            ],
            tickerSnapshots: {
              [nseRelianceInst.id]: {
                instrumentId: nseRelianceInst.id,
                lastPrice: 1300,
                changePercent: 0,
                volume: 5000,
                isPartial: false,
                updatedAtMs: friOpenMs,
              },
            },
            paperPositions: [],
            paperOrders: [],
            paperTradeHistory: [],
          });

          const openRes = useAppStore.getState().placePaperOrder({
            side: 'BUY',
            type: 'MARKET',
            qty: 10,
            stopLoss: 1270,
            takeProfit: 1350,
            nowMs: friOpenMs,
          });
          expect(openRes.ok).toBe(true);
        });
        expect(useAppStore.getState().paperPositions).toHaveLength(1);
        const posId = useAppStore.getState().paperPositions[0].id;

        // 2. Switch clock to Fri 22:15 IST (CLOSED): Market order & Close Position MUST be rejected cleanly
        vi.setSystemTime(friClosedMs);
        let mktBlockedRes: ReturnType<ReturnType<typeof useAppStore.getState>['placePaperOrder']>;
        let routedBlockedRes: ReturnType<ReturnType<typeof useAppStore.getState>['placeChartRoutedOrder']>;
        let closeBlockedRes: ReturnType<ReturnType<typeof useAppStore.getState>['closePaperPosition']>;
        act(() => {
          mktBlockedRes = useAppStore.getState().placePaperOrder({
            side: 'BUY',
            type: 'MARKET',
            qty: 5,
            nowMs: friClosedMs,
          });
          routedBlockedRes = useAppStore.getState().placeChartRoutedOrder({
            side: 'BUY',
            type: 'MARKET',
            qty: 5,
            symbol: 'RELIANCE',
            instrumentId: nseRelianceInst.id,
            nowMs: friClosedMs,
          });
          closeBlockedRes = useAppStore.getState().closePaperPosition(posId, 1300, 'CLOSE_MARKET', friClosedMs);
        });
        expect(mktBlockedRes!.ok).toBe(false);
        expect(mktBlockedRes!.reason).toContain('09:15–15:30 IST');
        expect(routedBlockedRes!.ok).toBe(false);
        expect(routedBlockedRes!.routedTo).toBe('BLOCKED');
        expect(closeBlockedRes!.ok).toBe(false);
        expect(useAppStore.getState().paperPositions).toHaveLength(1);

        // 3. Even if BUY LIMIT (₹1320) is ABOVE last closed LTP (₹1300), it MUST NOT fill when closed — queued as AMO!
        let amoBuyRes: ReturnType<ReturnType<typeof useAppStore.getState>['placePaperOrder']>;
        let amoStopRes: ReturnType<ReturnType<typeof useAppStore.getState>['placePaperOrder']>;
        act(() => {
          amoBuyRes = useAppStore.getState().placePaperOrder({
            side: 'BUY',
            type: 'LIMIT',
            price: 1320,
            qty: 4,
            nowMs: sunClosedMs,
          });
          amoStopRes = useAppStore.getState().placePaperOrder({
            side: 'SELL',
            type: 'STOP',
            price: 1250,
            qty: 2,
            nowMs: sunClosedMs,
          });
        });
        expect(amoBuyRes!.ok).toBe(true);
        expect(amoBuyRes!.isAmo).toBe(true);
        expect(amoBuyRes!.message).toContain('AMO queued');
        expect(amoStopRes!.ok).toBe(true);
        expect(amoStopRes!.isAmo).toBe(true);

        const openAmoOrders = useAppStore.getState().paperOrders.filter((o) => o.status === 'OPEN');
        expect(openAmoOrders).toHaveLength(2);
        expect(openAmoOrders.every((o) => o.isAmo === true)).toBe(true);
        expect(useAppStore.getState().paperPositions).toHaveLength(1); // Marketable AMO Buy Limit did NOT fill!

        // 4. Modify and cancel AMO orders MUST work while market is closed
        const amoBuyId = amoBuyRes!.orderId!;
        const amoStopId = amoStopRes!.orderId!;
        act(() => {
          useAppStore.getState().updatePaperOrderPrice(amoBuyId, 1295);
          useAppStore.getState().updatePaperOrderSlTp(amoBuyId, 1260, 1340);
          useAppStore.getState().cancelPaperOrder(amoStopId);
        });
        const modOrd = useAppStore.getState().paperOrders.find((o) => o.id === amoBuyId);
        const canOrd = useAppStore.getState().paperOrders.find((o) => o.id === amoStopId);
        expect(modOrd?.price).toBe(1295);
        expect(modOrd?.stopLoss).toBe(1260);
        expect(canOrd?.status).toBe('CANCELLED');

        // 5. Render UI: Closed Market order error banner + AMO badge & queued banner in BottomTradingPanel & PaperTradingPanel
        const { unmount } = render(<BottomTradingPanel />);
        fireEvent.click(screen.getByTestId('bottom-panel-tab-trade'));
        fireEvent.click(screen.getByTestId('bottom-form-type-market'));
        fireEvent.click(screen.getByTestId('bottom-form-submit-btn'));
        expect(screen.getByTestId('bottom-paper-order-notice')).toHaveTextContent('09:15–15:30 IST');
        fireEvent.click(screen.getByTestId('bottom-panel-tab-orders'));
        expect(screen.getByTestId(`bottom-order-amo-badge-${amoBuyId}`)).toHaveTextContent('AMO');
        unmount();

        const sidePanel = render(<PaperTradingPanel />);
        fireEvent.click(screen.getByTestId('paper-tab-trade'));
        fireEvent.click(screen.getByTestId('paper-type-limit'));
        fireEvent.change(screen.getByTestId('paper-qty-input'), { target: { value: '5' } });
        fireEvent.change(screen.getByTestId('paper-price-input'), { target: { value: '1290' } });
        fireEvent.click(screen.getByTestId('paper-submit-order-btn'));
        expect(screen.getByTestId('paper-panel-order-notice')).toHaveTextContent('AMO queued');
        expect(screen.getByTestId(`paper-order-amo-badge-${amoBuyId}`)).toHaveTextContent('AMO');
        sidePanel.unmount();

        // 6. Resting SL (1270) / TP (1350) & AMO Limit (1295) MUST NOT fill on closed-market ticks
        act(() => {
          useAppStore.getState().evaluatePaperOrdersAndPositions(
            { open: 1200, high: 1400, low: 1200, close: 1290 },
            friClosedMs,
            nseRelianceInst.id,
          );
          useAppStore.getState().evaluatePaperOrdersAndPositions(
            { open: 1200, high: 1400, low: 1200, close: 1290 },
            sunClosedMs,
            nseRelianceInst.id,
          );
        });
        expect(useAppStore.getState().paperPositions).toHaveLength(1);
        expect(useAppStore.getState().paperOrders.find((o) => o.id === amoBuyId)?.status).toBe('OPEN');
        expect(useAppStore.getState().paperTradeHistory).toHaveLength(0);

        // 7. Reopen on Mon 09:16 IST -> queued AMO Buy Limit @ 1295 fills cleanly!
        vi.setSystemTime(monOpenMs);
        act(() => {
          useAppStore.getState().evaluatePaperOrdersAndPositions(
            { open: 1298, high: 1299, low: 1292, close: 1296 },
            monOpenMs,
            nseRelianceInst.id,
          );
        });
        const filledAmo = useAppStore.getState().paperOrders.find((o) => o.id === amoBuyId);
        expect(filledAmo?.status).toBe('FILLED');
        expect(filledAmo?.fillPrice).toBe(1295);
        expect(useAppStore.getState().paperPositions).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('bypasses closed-market blocks during Bar Replay, blocks Forex weekend market orders, allows Crypto 24/7, and guards Mobile evaluator', () => {
      const friClosedIst = Date.UTC(2026, 11, 18, 16, 45, 0); // Fri 22:15 IST (NSE closed)
      const satNoonUtc = Date.UTC(2026, 11, 19, 12, 0, 0); // Sat 12:00 UTC (Forex & NSE closed, Crypto open)
      const friOpenForexUtc = Date.UTC(2026, 11, 18, 14, 0, 0); // Fri 14:00 UTC (Forex open)
      const monOpenIst = Date.UTC(2026, 11, 21, 3, 46, 0); // Mon 09:16 IST (NSE open)

      // 1. NSE Replay Mode ON at Fri 22:15 IST -> Market order + fills succeed cleanly
      act(() => {
        useAppStore.getState().resetPaperAccount(500_000, 'nse_inr');
        useAppStore.getState().switchPaperAccount('nse_inr');
        useAppStore.setState({
          instruments: [nseRelianceInst, eurusdInst, mockInstrument],
          selectedInstrumentId: nseRelianceInst.id,
          selectedSymbol: nseRelianceInst.symbol,
          selectedExchange: 'FYERS',
          isReplayActive: true,
          candles: [
            {
              ...generateMockCandle(1300),
              instrumentId: nseRelianceInst.id,
              symbol: 'RELIANCE',
              openTimeMs: friClosedIst,
            },
          ],
          paperPositions: [],
          paperOrders: [],
          paperTradeHistory: [],
        });
        const replayRes = useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 5,
          takeProfit: 1325,
          nowMs: friClosedIst,
        });
        expect(replayRes.ok).toBe(true);
        expect(replayRes.isAmo).toBe(false);
        useAppStore.getState().evaluatePaperOrdersAndPositions(1330, friClosedIst + 60_000, nseRelianceInst.id);
      });
      expect(useAppStore.getState().paperPositions).toHaveLength(0);
      expect(useAppStore.getState().paperTradeHistory).toHaveLength(1);
      expect(useAppStore.getState().paperTradeHistory[0].reason).toBe('TAKE_PROFIT');

      // 2. Forex weekend (Sat 12:00 UTC, Replay OFF): Market blocked, Limit queued as AMO; Replay ON bypasses; Fri 14:00 UTC allowed
      act(() => {
        useAppStore.getState().resetPaperAccount(100_000, 'exness_usd');
        useAppStore.getState().switchPaperAccount('exness_usd');
        useAppStore.setState({
          isReplayActive: false,
          selectedInstrumentId: eurusdInst.id,
          selectedSymbol: 'EURUSD',
          selectedExchange: 'EXNESS_API',
          candles: [
            {
              ...generateMockCandle(1.08),
              instrumentId: eurusdInst.id,
              symbol: 'EURUSD',
              openTimeMs: friOpenForexUtc,
            },
          ],
          tickerSnapshots: {
            [eurusdInst.id]: {
              instrumentId: eurusdInst.id,
              lastPrice: 1.08,
              changePercent: 0,
              volume: 1000,
              isPartial: false,
              updatedAtMs: satNoonUtc,
            },
          },
          paperPositions: [],
          paperOrders: [],
          paperTradeHistory: [],
        });

        const fxMktClosed = useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 0.1,
          nowMs: satNoonUtc,
        });
        expect(fxMktClosed.ok).toBe(false);

        const fxLimitAmo = useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'LIMIT',
          price: 1.09, // marketable vs 1.08 close, must still queue as AMO!
          qty: 0.1,
          nowMs: satNoonUtc,
        });
        expect(fxLimitAmo.ok).toBe(true);
        expect(fxLimitAmo.isAmo).toBe(true);
        expect(useAppStore.getState().paperPositions).toHaveLength(0);

        useAppStore.setState({ isReplayActive: true });
        const fxReplay = useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 0.1,
          nowMs: satNoonUtc,
        });
        expect(fxReplay.ok).toBe(true);

        useAppStore.setState({ isReplayActive: false });
        const fxOpenMkt = useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 0.1,
          nowMs: friOpenForexUtc,
        });
        expect(fxOpenMkt.ok).toBe(true);
        expect(fxOpenMkt.isAmo).toBe(false);
      });

      // 3. Crypto (BTCUSDT & COINDCX SOLINR on Sat 12:00 UTC): Market allowed 24/7 with isAmo: false
      act(() => {
        useAppStore.setState({
          isReplayActive: false,
          selectedInstrumentId: mockInstrument.id,
          selectedSymbol: 'BTCUSDT',
          selectedExchange: 'BINANCE',
          tickerSnapshots: {
            [mockInstrument.id]: {
              instrumentId: mockInstrument.id,
              lastPrice: 60_000,
              changePercent: 0,
              volume: 1000,
              isPartial: false,
              updatedAtMs: satNoonUtc,
            },
            'COINDCX_SPOT:SOLINR': {
              instrumentId: 'COINDCX_SPOT:SOLINR',
              lastPrice: 16_000,
              changePercent: 0,
              volume: 500,
              isPartial: false,
              updatedAtMs: satNoonUtc,
            },
          },
          paperPositions: [],
          paperOrders: [],
        });

        const btcSat = useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 0.1,
          nowMs: satNoonUtc,
        });
        expect(btcSat.ok).toBe(true);
        expect(btcSat.isAmo).toBe(false);

        const solInrSat = useAppStore.getState().placePaperOrder({
          instrumentId: 'COINDCX_SPOT:SOLINR',
          symbol: 'SOLINR',
          exchange: 'COINDCX',
          currency: 'INR',
          side: 'BUY',
          type: 'MARKET',
          qty: 1,
          nowMs: satNoonUtc,
        });
        expect(solInrSat.ok).toBe(true);
        expect(solInrSat.isAmo).toBe(false);
      });

      // 4. MobilePendingOrders & Position SL/TP Evaluator pauses closed NSE/Forex & resumes at Mon 09:16 IST
      const mobilePending = [
        {
          id: 'm_amo_nse',
          accountId: 'nse_inr' as const,
          instrumentId: 'FYERS:STOCK:RELIANCE',
          symbol: 'RELIANCE',
          orderType: 'BUY_LIMIT' as const,
          limitPrice: 1300,
          isAmo: true,
        },
        {
          id: 'm_crypto_sat',
          accountId: 'binance_usd' as const,
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          orderType: 'BUY_LIMIT' as const,
          limitPrice: 60000,
          isAmo: false,
        },
      ];
      const mobilePositions = [
        {
          id: 'm_pos_nse',
          accountId: 'nse_inr' as const,
          instrumentId: 'FYERS:STOCK:RELIANCE',
          symbol: 'RELIANCE',
          side: 'LONG' as const,
          slPrice: 1280,
          tpPrice: 1350,
        },
      ];
      const livePriceMap: Record<string, number> = {
        'FYERS:STOCK:RELIANCE': 1250,
        'BINANCE_SPOT:BTCUSDT': 59500,
      };
      const satEval = evaluateMobilePendingOrdersAndPositions({
        pendingOrders: mobilePending,
        positions: mobilePositions,
        resolveLivePrice: (id) => livePriceMap[id] ?? null,
        nowMs: satNoonUtc,
      });
      // Crypto fills 24/7 on Saturday, while NSE AMO & NSE SL are paused
      expect(satEval.triggeredOrders.map((t) => t.ord.id)).toEqual(['m_crypto_sat']);
      expect(satEval.triggeredSlTp).toHaveLength(0);

      // Reopen Mon 09:16 IST -> NSE AMO fills and SL evaluates normally
      const monEval = evaluateMobilePendingOrdersAndPositions({
        pendingOrders: [mobilePending[0]],
        positions: mobilePositions,
        resolveLivePrice: (id) => livePriceMap[id] ?? null,
        nowMs: monOpenIst,
      });
      expect(monEval.triggeredOrders.map((t) => t.ord.id)).toEqual(['m_amo_nse']);
      expect(monEval.triggeredSlTp.map((s) => `${s.pos.id}:${s.reason}`)).toEqual(['m_pos_nse:SL']);
    });
  });
});
