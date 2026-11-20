import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
import { PaperTradingPanel } from '../components/layout/PaperTradingPanel';
import { BottomTradingPanel } from '../components/layout/BottomTradingPanel';
import { ChartBuySellWidget } from '../components/chart/ChartBuySellWidget';
import { ChartSettingsModal } from '../components/chart/ChartSettingsModal';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import type { CanonicalCandle, Instrument } from '../types/market';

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
      expect(pos.unrealizedPnl).toBe(0);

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
      expect(state.paperAccount.balance).toBe(102000); // 100,000 + 2,000
      expect(state.paperAccount.equity).toBe(102000);
      expect(state.paperTradeHistory.length).toBe(1);

      const trade = state.paperTradeHistory[0];
      expect(trade.realizedPnl).toBe(2000);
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

      // Close at price $58,000 (+$2,000 profit on short)
      act(() => {
        useAppStore.getState().closePaperPosition(posId, 58000, 'CLOSE_MARKET');
      });

      const state = useAppStore.getState();
      expect(state.paperPositions.length).toBe(0);
      expect(state.paperAccount.balance).toBe(102000);
      expect(state.paperTradeHistory[0].realizedPnl).toBe(2000);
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
      expect(state.paperTradeHistory[0].realizedPnl).toBe(-2000); // 58,000 - 60,000 = -2,000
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
      expect(state.paperTradeHistory[0].realizedPnl).toBe(5000); // 65,000 - 60,000 = +5,000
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
  });

  describe('BottomTradingPanel Component (TradingView Bottom Panel)', () => {
    it('renders collapsed bottom strip with Paper Trading toggle pill button by default', () => {
      useAppStore.setState({ isPaperBottomPanelOpen: false });
      render(<BottomTradingPanel />);

      expect(screen.getByTestId('bottom-trading-strip-collapsed')).toBeInTheDocument();
      expect(screen.getByTestId('bottom-panel-toggle-pill')).toBeInTheDocument();
      expect(screen.queryByTestId('bottom-trading-panel')).not.toBeInTheDocument();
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
      // 1. Test Light Mode
      useAppStore.setState({ isPaperBottomPanelOpen: true, appTheme: 'light' });
      const { unmount } = render(<BottomTradingPanel />);
      const panelLight = screen.getByTestId('bottom-trading-panel');
      expect(panelLight).toHaveStyle({ background: '#ffffff', color: '#131722' });
      unmount();

      // 2. Test Dark Mode
      useAppStore.setState({ isPaperBottomPanelOpen: true, appTheme: 'dark' });
      render(<BottomTradingPanel />);
      const panelDark = screen.getByTestId('bottom-trading-panel');
      expect(panelDark).toHaveStyle({ background: '#131722', color: '#f0f3fa' });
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
});
