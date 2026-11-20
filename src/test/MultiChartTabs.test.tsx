import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TitleBar } from '../components/layout/TitleBar';
import { useAppStore } from '../store/useAppStore';

describe('TitleBar Multi-Tab Chart Workspace', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        chartTabs: [
          {
            id: 'tab-1',
            title: 'BTCUSDT · 1h',
            instrumentId: 'COINDCX:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            timeframe: '1h',
            chartType: 'candlestick',
          },
        ],
        activeTabId: 'tab-1',
        selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '1h',
        activeChartType: 'candlestick',
      });
    });
  });

  it('renders titlebar with INSIDERVIEW DESKTOP and the initial chart tab', () => {
    render(<TitleBar />);
    expect(screen.getByText('INSIDERVIEW DESKTOP')).toBeInTheDocument();
    expect(screen.getByTestId('titlebar-tabs-container')).toBeInTheDocument();
    expect(screen.getByTestId('titlebar-add-tab-btn')).toBeInTheDocument();

    const firstTab = screen.getByTestId('chart-tab-tab-1');
    expect(firstTab).toBeInTheDocument();
    expect(firstTab).toHaveClass('active');
    expect(firstTab).toHaveTextContent('BTCUSDT · 1h');

    // When only 1 tab exists, close button is hidden to prevent 0 tabs
    expect(screen.queryByTestId('chart-tab-close-tab-1')).not.toBeInTheDocument();
  });

  it('adds a new tab when clicking the + button', () => {
    render(<TitleBar />);
    const addBtn = screen.getByTestId('titlebar-add-tab-btn');

    act(() => {
      fireEvent.click(addBtn);
    });

    const state = useAppStore.getState();
    expect(state.chartTabs.length).toBe(2);
    expect(state.activeTabId).toBe(state.chartTabs[1].id);

    // Both tabs should now have close buttons available
    expect(screen.getByTestId(`chart-tab-close-${state.chartTabs[0].id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`chart-tab-close-${state.chartTabs[1].id}`)).toBeInTheDocument();
  });

  it('switches between tabs and updates active chart state', () => {
    render(<TitleBar />);
    const addBtn = screen.getByTestId('titlebar-add-tab-btn');

    // Add 2nd tab and set its symbol to ETHUSDT
    act(() => {
      fireEvent.click(addBtn);
      useAppStore.getState().setSelectedSymbol('ETHUSDT');
      useAppStore.getState().setActiveTimeframe('15m');
    });

    let state = useAppStore.getState();
    const secondTabId = state.chartTabs[1].id;
    expect(state.activeTabId).toBe(secondTabId);
    expect(state.selectedSymbol).toBe('ETHUSDT');
    expect(state.activeTimeframe).toBe('15m');

    // Click back to first tab
    const firstTab = screen.getByTestId('chart-tab-tab-1');
    act(() => {
      fireEvent.click(firstTab);
    });

    state = useAppStore.getState();
    expect(state.activeTabId).toBe('tab-1');
    expect(state.selectedSymbol).toBe('BTCUSDT');
    expect(state.activeTimeframe).toBe('1h');
  });

  it('closes a tab when clicking its close (X) button and selects remaining tab', () => {
    render(<TitleBar />);
    const addBtn = screen.getByTestId('titlebar-add-tab-btn');

    act(() => {
      fireEvent.click(addBtn);
    });

    const stateAfterAdd = useAppStore.getState();
    expect(stateAfterAdd.chartTabs.length).toBe(2);
    const tab2Id = stateAfterAdd.chartTabs[1].id;

    // Close the second tab
    const closeBtnTab2 = screen.getByTestId(`chart-tab-close-${tab2Id}`);
    act(() => {
      fireEvent.click(closeBtnTab2);
    });

    const finalState = useAppStore.getState();
    expect(finalState.chartTabs.length).toBe(1);
    expect(finalState.activeTabId).toBe('tab-1');
    expect(screen.queryByTestId(`chart-tab-${tab2Id}`)).not.toBeInTheDocument();
  });
});
