import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, createEvent } from '@testing-library/react';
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
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            timeframe: '1h',
            chartType: 'candlestick',
          },
        ],
        activeTabId: 'tab-1',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '1h',
        activeChartType: 'candlestick',
      });
    });
  });

  it('renders titlebar with logo brand and the initial chart tab', () => {
    render(<TitleBar />);
    expect(screen.getByTestId('titlebar-brand')).toBeInTheDocument();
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

  it('renders Option Chain tab with OPT badge and handles switching and closing', () => {
    render(<TitleBar />);

    act(() => {
      useAppStore.getState().openOptionChainTab('ETH', 'DERIBIT');
    });

    const state = useAppStore.getState();
    expect(state.chartTabs.length).toBe(2);
    const optTab = state.chartTabs[1];
    expect(optTab.tabType).toBe('option-chain');
    expect(optTab.symbol).toBe('ETH');
    expect(state.activeTabId).toBe(optTab.id);

    // Verify TitleBar renders OPT badge
    const optTabEl = screen.getByTestId(`chart-tab-${optTab.id}`);
    expect(optTabEl).toBeInTheDocument();
    expect(optTabEl).toHaveClass('option-chain-tab');
    expect(optTabEl).toHaveTextContent('OPT');
    expect(optTabEl).toHaveTextContent('Option Chain · ETH');

    // Switch back to chart tab
    const chartTabEl = screen.getByTestId('chart-tab-tab-1');
    act(() => {
      fireEvent.click(chartTabEl);
    });
    expect(useAppStore.getState().activeTabId).toBe('tab-1');

    // Switch back to option chain tab
    act(() => {
      fireEvent.click(optTabEl);
    });
    expect(useAppStore.getState().activeTabId).toBe(optTab.id);

    // Close option chain tab
    const closeBtn = screen.getByTestId(`chart-tab-close-${optTab.id}`);
    act(() => {
      fireEvent.click(closeBtn);
    });
    expect(useAppStore.getState().chartTabs.length).toBe(1);
    expect(useAppStore.getState().activeTabId).toBe('tab-1');
  });

  it('supports drag-and-drop reordering of tabs', () => {
    render(<TitleBar />);

    act(() => {
      useAppStore.getState().addChartTab({
        id: 'tab-2',
        symbol: 'ETHUSDT',
        timeframe: '5m',
      });
      useAppStore.getState().addChartTab({
        id: 'tab-3',
        symbol: 'SOLUSDT',
        timeframe: '15m',
      });
    });

    expect(useAppStore.getState().chartTabs.map((t) => t.id)).toEqual(['tab-1', 'tab-2', 'tab-3']);

    const tab1El = screen.getByTestId('chart-tab-tab-1');
    const tab3El = screen.getByTestId('chart-tab-tab-3');

    // Simulate drag start on tab-1
    fireEvent.dragStart(tab1El, {
      screenX: 100,
      screenY: 20,
      dataTransfer: { setData: vi.fn(), effectAllowed: 'move' },
    });

    // Simulate drag over tab-3
    fireEvent.dragOver(tab3El, {
      screenX: 300,
      screenY: 20,
      clientX: 300,
      currentTarget: {
        getBoundingClientRect: () => ({ left: 250, width: 100, top: 0, bottom: 30, right: 350 }),
      },
      dataTransfer: { dropEffect: 'move' },
    });

    // Simulate drop on tab-3
    fireEvent.drop(tab3El, {
      screenX: 300,
      screenY: 20,
      dataTransfer: { dropEffect: 'move' },
    });

    // Verify tabs reordered: tab-1 moved to index 2
    expect(useAppStore.getState().chartTabs.map((t) => t.id)).toEqual(['tab-2', 'tab-3', 'tab-1']);
  });

  it('triggers popout window when tab is dragged and released outside window onto desktop', () => {
    const popoutMock = vi.fn().mockResolvedValue(true);
    (window as any).insiderview = {
      ...(window as any).insiderview,
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        close: vi.fn(),
        popoutTab: popoutMock,
      },
    };

    render(<TitleBar />);

    act(() => {
      useAppStore.getState().addChartTab({
        id: 'tab-2',
        symbol: 'ETHUSDT',
        timeframe: '5m',
      });
    });

    expect(useAppStore.getState().chartTabs.length).toBe(2);
    const tab2El = screen.getByTestId('chart-tab-tab-2');

    // Drag tab-2
    fireEvent.dragStart(tab2El, {
      screenX: 200,
      screenY: 20,
      dataTransfer: { setData: vi.fn(), effectAllowed: 'move' },
    });

    // Drag end outside window bounds (e.g. drop on desktop at screenX: 9999, screenY: 9999)
    const dragEndEvt = createEvent.dragEnd(tab2El);
    Object.defineProperty(dragEndEvt, 'screenX', { value: 9999 });
    Object.defineProperty(dragEndEvt, 'screenY', { value: 9999 });
    Object.defineProperty(dragEndEvt, 'dataTransfer', { value: { dropEffect: 'none' } });
    fireEvent(tab2El, dragEndEvt);

    // Verify popoutTab was invoked with tab-2 payload
    expect(popoutMock).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: 'ETHUSDT',
        timeframe: '5m',
        x: 9999,
        y: 9999,
      }),
    );

    // Verify tab-2 was detached/closed from the current window
    expect(useAppStore.getState().chartTabs.length).toBe(1);
    expect(useAppStore.getState().chartTabs[0].id).toBe('tab-1');
  });

  it('triggers tear-off popout when tab is dragged down and dropped into the window workspace', () => {
    const popoutMock = vi.fn().mockResolvedValue(true);
    (window as any).insiderview = {
      ...(window as any).insiderview,
      windowControls: {
        minimize: vi.fn(),
        toggleMaximize: vi.fn(),
        close: vi.fn(),
        popoutTab: popoutMock,
      },
    };

    render(
      <div>
        <TitleBar />
        <div data-testid="mock-workspace" style={{ height: 400 }}>Workspace</div>
      </div>
    );

    act(() => {
      useAppStore.getState().addChartTab({
        id: 'tab-2',
        symbol: 'BTC',
        tabType: 'option-chain',
        optionChainUnderlying: 'BTC',
      });
    });

    const tab2El = screen.getByTestId('chart-tab-tab-2');

    // Drag start on tab 2
    fireEvent.dragStart(tab2El, {
      screenX: 250,
      screenY: 30,
      dataTransfer: { setData: vi.fn(), effectAllowed: 'move' },
    });

    // Drag movement
    fireEvent.drag(tab2El, {
      screenX: 250,
      screenY: 200,
    });

    // Drop onto workspace (outside titlebar tabs container)
    const workspaceEl = screen.getByTestId('mock-workspace');
    const dropEvt = createEvent.drop(workspaceEl);
    Object.defineProperty(dropEvt, 'screenX', { value: 250 });
    Object.defineProperty(dropEvt, 'screenY', { value: 200 });
    fireEvent(workspaceEl, dropEvt);

    expect(popoutMock).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: 'BTC',
        tabType: 'option-chain',
        optionChainUnderlying: 'BTC',
        x: 250,
        y: 200,
      })
    );

    expect(useAppStore.getState().chartTabs.length).toBe(1);
  });

  it('docks a tab dragged from another window onto the titlebar tabs container', () => {
    render(<TitleBar />);
    expect(useAppStore.getState().chartTabs.length).toBe(1);

    const tabsContainer = screen.getByTestId('titlebar-tabs-container');

    const foreignTabPayload = {
      sourceWindowId: 'win-foreign-999',
      tab: {
        id: 'tab-foreign-1',
        symbol: 'SOLUSDT',
        instrumentId: 'BINANCE:SPOT:SOLUSDT',
        timeframe: '15m',
        chartType: 'candlestick',
        title: 'SOLUSDT · 15m',
      },
    };

    // Simulate drag over and drop onto the tabs container
    fireEvent.dragOver(tabsContainer, {
      dataTransfer: { dropEffect: 'move' },
    });

    fireEvent.drop(tabsContainer, {
      dataTransfer: {
        getData: (format: string) => {
          if (format === 'application/insiderview-tab' || format === 'text/plain') {
            return JSON.stringify(foreignTabPayload);
          }
          return '';
        },
      },
    });

    const state = useAppStore.getState();
    expect(state.chartTabs.length).toBe(2);
    expect(state.chartTabs[1].symbol).toBe('SOLUSDT');
    expect(state.chartTabs[1].timeframe).toBe('15m');
    expect(state.activeTabId).toBe(state.chartTabs[1].id);
  });

  it('docks an option chain tab dragged from another window and activates option workspace', () => {
    render(<TitleBar />);
    expect(useAppStore.getState().chartTabs.length).toBe(1);

    const tabsContainer = screen.getByTestId('titlebar-tabs-container');

    const foreignOptionTabPayload = {
      sourceWindowId: 'win-popout-888',
      tab: {
        id: 'tab-opt-foreign',
        symbol: 'BTC',
        instrumentId: 'OPTION:BTC-DERIBIT',
        timeframe: '1m',
        tabType: 'option-chain',
        title: 'Option Chain · BTC',
        optionChainUnderlying: 'BTC',
        optionChainProvider: 'DERIBIT',
      },
    };

    fireEvent.drop(tabsContainer, {
      dataTransfer: {
        getData: (format: string) => {
          if (format === 'application/insiderview-tab') {
            return JSON.stringify(foreignOptionTabPayload);
          }
          return '';
        },
      },
    });

    const state = useAppStore.getState();
    expect(state.chartTabs.length).toBe(2);
    const dockedOptTab = state.chartTabs[1];
    expect(dockedOptTab.tabType).toBe('option-chain');
    expect(dockedOptTab.optionChainUnderlying).toBe('BTC');
    expect(state.optionChainUnderlying).toBe('BTC');
  });
});
