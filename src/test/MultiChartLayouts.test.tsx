import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { ChartViewportSlot } from '../components/chart/ChartViewportSlot';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';

describe('Option 5: Multi-Chart Layouts (Split Screen 2x / 4x)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '15m',
      count: 0,
      candles: [],
      gaps: [],
      coverage: {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        provider: 'binance',
        productType: 'SPOT',
        timeframe: '15m',
        isAggregated: false,
        sourceTimeframe: '15m',
        retrievedCount: 0,
        gapsDetected: 0,
      },
    });

    act(() => {
      useAppStore.setState({
        multiChartLayout: '1x',
        chartTabs: [
          {
            id: 'tab-1',
            title: 'BTCUSDT · 15m',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            timeframe: '15m',
            chartType: 'candlestick',
          },
        ],
        activeTabId: 'tab-1',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '15m',
        activeChartType: 'candlestick',
      });
    });
  });

  it('renders Multi-Chart layout picker button on TopToolbar and opens layout menu', () => {
    render(<TopToolbar />);
    const layoutBtn = screen.getByTestId('toolbar-layout-button');
    expect(layoutBtn).toBeInTheDocument();
    expect(layoutBtn).toHaveAttribute('title', expect.stringContaining('Multi-Chart Layout'));

    // Layout menu is initially closed
    expect(screen.queryByTestId('multichart-layout-menu')).not.toBeInTheDocument();

    // Click opens layout menu with 1x, 2h, 2v, 4x
    fireEvent.click(layoutBtn);
    expect(screen.getByTestId('multichart-layout-menu')).toBeInTheDocument();
    expect(screen.getByTestId('layout-btn-1x')).toBeInTheDocument();
    expect(screen.getByTestId('layout-btn-2h')).toBeInTheDocument();
    expect(screen.getByTestId('layout-btn-2v')).toBeInTheDocument();
    expect(screen.getByTestId('layout-btn-4x')).toBeInTheDocument();

    // Escape closes layout menu
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('multichart-layout-menu')).not.toBeInTheDocument();
  });

  it('switches to 2h (2 Side-by-Side) layout and auto-allocates 2nd chart tab', () => {
    render(<TopToolbar />);
    const layoutBtn = screen.getByTestId('toolbar-layout-button');
    fireEvent.click(layoutBtn);

    const btn2h = screen.getByTestId('layout-btn-2h');
    act(() => {
      fireEvent.click(btn2h);
    });

    const state = useAppStore.getState();
    expect(state.multiChartLayout).toBe('2h');
    expect(state.chartTabs.length).toBeGreaterThanOrEqual(2);
  });

  it('switches to 4x (2x2 Quad Grid) layout and auto-allocates 4 chart tabs', () => {
    render(<TopToolbar />);
    const layoutBtn = screen.getByTestId('toolbar-layout-button');
    fireEvent.click(layoutBtn);

    const btn4x = screen.getByTestId('layout-btn-4x');
    act(() => {
      fireEvent.click(btn4x);
    });

    const state = useAppStore.getState();
    expect(state.multiChartLayout).toBe('4x');
    expect(state.chartTabs.length).toBeGreaterThanOrEqual(4);
  });

  it('renders multi-chart split screen grid in ChartViewportSlot with active and secondary slots', async () => {
    act(() => {
      useAppStore.getState().setMultiChartLayout('2h');
    });

    render(<ChartViewportSlot />);

    const grid = screen.getByTestId('multi-chart-grid');
    expect(grid).toBeInTheDocument();
    expect(grid).toHaveAttribute('data-layout-mode', '2h');

    // Slot 0 is active (renders CandlestickChartWorkspace)
    // Slot 1 is secondary (lazy-loaded SecondaryChartSlot)
    expect(await screen.findByTestId('multi-chart-slot-1')).toBeInTheDocument();
    expect(screen.getByTestId('slot-header-1')).toBeInTheDocument();
  });

  it('clicking a secondary chart slot activates it as the active tab', async () => {
    act(() => {
      useAppStore.getState().setMultiChartLayout('2h');
    });

    render(<ChartViewportSlot />);

    const secondSlot = await screen.findByTestId('multi-chart-slot-1');
    const tabs = useAppStore.getState().chartTabs;
    const secondTabId = tabs[1].id;

    act(() => {
      fireEvent.click(secondSlot);
    });

    expect(useAppStore.getState().activeTabId).toBe(secondTabId);
  });

  it('enables drawing tools (like rectangle/box) on the active slot in multi-chart split screen', () => {
    act(() => {
      useAppStore.getState().setMultiChartLayout('2h');
      useAppStore.getState().setActiveDrawingTool('box');
    });

    render(<ChartViewportSlot />);

    // The active chart renders the drawings SVG overlay with drawing interaction
    const drawingsSvg = screen.getByTestId('chart-drawings-svg');
    expect(drawingsSvg).toBeInTheDocument();
    expect(drawingsSvg).toHaveAttribute('data-active-tool', 'box');
  });

  it('renders multi-chart grid, secondary slot header, and layout picker with Light Mode friendly colors', async () => {
    act(() => {
      useAppStore.setState({ appTheme: 'light' });
      useAppStore.getState().setMultiChartLayout('2h');
    });

    render(<TopToolbar />);
    fireEvent.click(screen.getByTestId('toolbar-layout-button'));
    expect(screen.getByTestId('layout-btn-2h')).toHaveClass('multichart-layout-option', 'active');
    expect(screen.getByTestId('layout-btn-4x')).toHaveClass('multichart-layout-option');
    expect(screen.getByTestId('layout-btn-4x')).not.toHaveClass('active');

    render(<ChartViewportSlot />);
    const grid = screen.getByTestId('multi-chart-grid');
    expect(grid.style.background).not.toBe('rgb(11, 14, 20)');
    const slot1 = await screen.findByTestId('multi-chart-slot-1');
    expect(slot1.style.background).toBe('rgb(255, 255, 255)');
    const slot1Badge = screen.getByTestId('slot-badge-1');
    expect(slot1Badge.style.color).toBe('rgb(30, 41, 59)');
  });
});
