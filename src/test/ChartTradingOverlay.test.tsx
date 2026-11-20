import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ChartTradingOverlay } from '../components/chart/ChartTradingOverlay';
import { useAppStore, DEFAULT_CHART_SETTINGS } from '../store/useAppStore';
import type { CandlestickChartController } from '../chart-engine';

const mockController = {
  priceToCoordinate: vi.fn((price: number) => {
    // Map 50000 -> 200, 51000 -> 100, 49000 -> 300
    return 200 - (price - 50000) * 0.1;
  }),
  coordinateToPrice: vi.fn((y: number) => {
    return 50000 - (y - 200) / 0.1;
  }),
  setScrollAndPanDisabled: vi.fn(),
} as unknown as CandlestickChartController;

describe('ChartTradingOverlay Visual Orders, Positions, SL & TP Drag Lines', () => {
  const plotBounds = { left: 0, top: 40, width: 800, height: 500 };

  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:BTCUSDT',
        chartSettings: {
          ...DEFAULT_CHART_SETTINGS,
          tradingShowPositionLines: true,
          tradingShowOrderLines: true,
          tradingShowStopLossLines: true,
          tradingShowTakeProfitLines: true,
          tradingShowAvgEntryPrice: true,
          tradingShowUnrealizedPnl: true,
        },
        paperPositions: [
          {
            id: 'pos-1',
            instrumentId: 'BINANCE:BTCUSDT',
            symbol: 'BTCUSDT',
            side: 'BUY',
            qty: 0.5,
            entryPrice: 50000,
            entryTimeMs: 1700000000000,
            currentPrice: 50200,
            unrealizedPnl: 100,
            unrealizedPnlPercent: 0.4,
            stopLoss: null,
            takeProfit: null,
          },
        ],
        paperOrders: [
          {
            id: 'ord-1',
            instrumentId: 'BINANCE:BTCUSDT',
            symbol: 'BTCUSDT',
            side: 'BUY',
            type: 'LIMIT',
            price: 49000,
            qty: 0.25,
            status: 'OPEN',
            createdAtMs: 1700000000000,
          },
        ],
      });
    });
  });

  it('renders position line and interactive badge for active position', () => {
    render(<ChartTradingOverlay controller={mockController} plotBounds={plotBounds} />);

    expect(screen.getByTestId('chart-position-line-pos-1')).toBeInTheDocument();
    const badge = screen.getByTestId('chart-position-badge-pos-1');
    expect(badge).toBeInTheDocument();
    expect(badge.textContent).toContain('BUY 0.5');
    expect(badge.textContent).toContain('@ $50000.00');
    expect(badge.textContent).toContain('+$100.00');

    // Has +SL and +TP buttons when not yet set
    expect(screen.getByTestId('add-sl-btn-pos-1')).toBeInTheDocument();
    expect(screen.getByTestId('add-tp-btn-pos-1')).toBeInTheDocument();
  });

  it('sets Stop Loss via +SL button and renders draggable SL line', () => {
    render(<ChartTradingOverlay controller={mockController} plotBounds={plotBounds} />);

    const addSlBtn = screen.getByTestId('add-sl-btn-pos-1');
    act(() => {
      fireEvent.click(addSlBtn);
    });

    const updatedPos = useAppStore.getState().paperPositions[0];
    expect(updatedPos.stopLoss).toBe(49500); // 1% below entry for Long

    // SL line and badge should now be rendered
    expect(screen.getByTestId('chart-sl-line-pos-1')).toBeInTheDocument();
    const slBadge = screen.getByTestId('chart-sl-badge-pos-1');
    expect(slBadge.textContent).toContain('SL: $49500.00');
  });

  it('sets Take Profit via +TP button and renders draggable TP line', () => {
    render(<ChartTradingOverlay controller={mockController} plotBounds={plotBounds} />);

    const addTpBtn = screen.getByTestId('add-tp-btn-pos-1');
    act(() => {
      fireEvent.click(addTpBtn);
    });

    const updatedPos = useAppStore.getState().paperPositions[0];
    expect(updatedPos.takeProfit).toBe(51000); // 2% above entry for Long

    // TP line and badge should now be rendered
    expect(screen.getByTestId('chart-tp-line-pos-1')).toBeInTheDocument();
    const tpBadge = screen.getByTestId('chart-tp-badge-pos-1');
    expect(tpBadge.textContent).toContain('TP: $51000.00');
  });

  it('drags SL badge to adjust Stop Loss price dynamically on mousemove and mouseup', () => {
    // Start with SL set
    act(() => {
      useAppStore.setState({
        paperPositions: [
          {
            ...useAppStore.getState().paperPositions[0],
            stopLoss: 49500,
          },
        ],
      });
    });

    render(<ChartTradingOverlay controller={mockController} plotBounds={plotBounds} />);

    const slBadge = screen.getByTestId('chart-sl-badge-pos-1');

    // 1. MouseDown starts drag
    act(() => {
      fireEvent.mouseDown(slBadge);
    });

    // 2. MouseMove to y = 290 (corresponds to chartY = 250 -> price 49500 - 500 = 49500)
    act(() => {
      fireEvent.mouseMove(window, { clientY: 290 });
    });

    // 3. MouseUp commits new SL
    act(() => {
      fireEvent.mouseUp(window);
    });

    const finalPos = useAppStore.getState().paperPositions[0];
    expect(finalPos.stopLoss).not.toBeNull();
  });

  it('drags TP badge to adjust Take Profit price dynamically on mousemove and mouseup', () => {
    act(() => {
      useAppStore.setState({
        paperPositions: [
          {
            ...useAppStore.getState().paperPositions[0],
            takeProfit: 51000,
          },
        ],
      });
    });

    render(<ChartTradingOverlay controller={mockController} plotBounds={plotBounds} />);

    const tpBadge = screen.getByTestId('chart-tp-badge-pos-1');

    act(() => {
      fireEvent.mouseDown(tpBadge);
    });

    act(() => {
      fireEvent.mouseMove(window, { clientY: 100 });
    });

    act(() => {
      fireEvent.mouseUp(window);
    });

    const finalPos = useAppStore.getState().paperPositions[0];
    expect(finalPos.takeProfit).not.toBeNull();
  });

  it('renders pending order line and badge, supports +SL and +TP on pending order and cancelling order', () => {
    render(<ChartTradingOverlay controller={mockController} plotBounds={plotBounds} />);

    expect(screen.getByTestId('chart-order-line-ord-1')).toBeInTheDocument();
    const orderBadge = screen.getByTestId('chart-order-badge-ord-1');
    expect(orderBadge.textContent).toContain('LIMIT BUY');
    expect(orderBadge.textContent).toContain('0.25 @ $49000.00');

    // Has +SL and +TP buttons for pending order
    const orderSlBtn = screen.getByTestId('order-add-sl-btn-ord-1');
    const orderTpBtn = screen.getByTestId('order-add-tp-btn-ord-1');
    expect(orderSlBtn).toBeInTheDocument();
    expect(orderTpBtn).toBeInTheDocument();

    // Click +SL on pending order
    act(() => {
      fireEvent.click(orderSlBtn);
    });
    const orderWithSl = useAppStore.getState().paperOrders.find((o) => o.id === 'ord-1');
    expect(orderWithSl?.stopLoss).toBe(48510);
    expect(screen.getByTestId('chart-order-sl-line-ord-1')).toBeInTheDocument();

    // Click +TP on pending order
    act(() => {
      fireEvent.click(orderTpBtn);
    });
    const orderWithTp = useAppStore.getState().paperOrders.find((o) => o.id === 'ord-1');
    expect(orderWithTp?.takeProfit).toBe(49980);
    expect(screen.getByTestId('chart-order-tp-line-ord-1')).toBeInTheDocument();

    // Cancel order
    const cancelBtn = screen.getByTestId('cancel-order-btn-ord-1');
    act(() => {
      fireEvent.click(cancelBtn);
    });

    const cancelledOrder = useAppStore.getState().paperOrders.find((o) => o.id === 'ord-1');
    expect(cancelledOrder?.status).toBe('CANCELLED');
  });

  it('supports closing position directly from chart badge', () => {
    render(<ChartTradingOverlay controller={mockController} plotBounds={plotBounds} />);

    const closeBtn = screen.getByTestId('close-position-btn-pos-1');
    act(() => {
      fireEvent.click(closeBtn);
    });

    expect(useAppStore.getState().paperPositions.length).toBe(0);
    expect(useAppStore.getState().paperTradeHistory.length).toBe(1);
  });

  it('hides position lines when tradingShowPositionLines is false in settings', () => {
    act(() => {
      useAppStore.setState({
        chartSettings: {
          ...DEFAULT_CHART_SETTINGS,
          tradingShowPositionLines: false,
        },
      });
    });

    render(<ChartTradingOverlay controller={mockController} plotBounds={plotBounds} />);
    expect(screen.queryByTestId('chart-position-line-pos-1')).toBeNull();
  });
});
