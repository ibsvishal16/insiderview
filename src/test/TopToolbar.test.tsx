import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { BottomTradingLeftTabs } from '../components/layout/BottomTradingDockControls';
import { TitleBar } from '../components/layout/TitleBar';
import { ChartSettingsModal } from '../components/chart/ChartSettingsModal';
import { useAppStore, sanitizeUserWorkspacePreferences } from '../store/useAppStore';

describe('TopToolbar — Icon-Only Chart Type & Timeframe Overflow Slider', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'chart',
        activeChartType: 'candlestick',
        activeTimeframe: '15m',
        favoriteTimeframes: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '3h', '4h', '6h', '8h', '12h', '1D', '1W'],
        customTimeframes: [],
        favoriteChartTypes: ['candlestick'],
        selectedSymbol: 'USOIL',
        selectedInstrumentId: 'EXNESS:USOIL',
      });
    });
  });

  it('renders chart type dropdown button with ONLY icon and no text (no "Candles" text)', () => {
    render(<TopToolbar />);
    const chartTypeBtn = screen.getByTestId('chart-type-dropdown-btn');
    expect(chartTypeBtn).toBeInTheDocument();

    // Must NOT contain text like "Candles" or "Vol Candles"
    expect(chartTypeBtn.textContent?.trim()).toBe('');

    // Must NOT have a favorite star button attached to the candle trigger
    expect(screen.queryByTestId('chart-type-favorite-btn')).not.toBeInTheDocument();

    // Must contain SVG icon
    const svgIcon = chartTypeBtn.querySelector('svg');
    expect(svgIcon).not.toBeNull();
  });

  it('updates chart type on option click while keeping the trigger button icon-only with zero text', () => {
    render(<TopToolbar />);
    const chartTypeBtn = screen.getByTestId('chart-type-dropdown-btn');

    fireEvent.click(chartTypeBtn);
    expect(screen.getByTestId('chart-type-menu-option-footprint')).toBeInTheDocument();
    expect(screen.queryByTestId('chart-type-menu-option-footprint-inner')).not.toBeInTheDocument();
    const volCandlesOption = screen.getByTestId('chart-type-menu-option-volume-candles');
    expect(volCandlesOption).toHaveTextContent('Volume Candles');

    fireEvent.click(volCandlesOption);
    expect(useAppStore.getState().activeChartType).toBe('volume-candles');

    // Trigger button must still have NO text (icon only)
    expect(chartTypeBtn.textContent?.trim()).toBe('');
    expect(chartTypeBtn).toHaveAttribute('title', expect.stringContaining('Volume Candles'));
  });

  it('renders all favorite timeframes directly without scroll arrows', () => {
    render(<TopToolbar />);
    const strip = screen.getByTestId('favorite-timeframes-strip');
    expect(strip).toBeInTheDocument();
    expect(strip.closest('.tf-slider-wrapper')).toBeInTheDocument();
    expect(screen.queryByTestId('tf-slider-prev-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tf-slider-next-btn')).not.toBeInTheDocument();

    // All favorite timeframes must be rendered directly
    expect(screen.getByText('1m')).toBeInTheDocument();
    expect(screen.getAllByText('15m').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('1h')).toBeInTheDocument();
    expect(screen.getByText('4h')).toBeInTheDocument();
    expect(screen.getByText('12h')).toBeInTheDocument();
    expect(screen.getByText('1D')).toBeInTheDocument();
    expect(screen.getByText('1W')).toBeInTheDocument();
  });

  it('handles wheel scroll on timeframe strip without errors', () => {
    render(<TopToolbar />);
    const strip = screen.getByTestId('favorite-timeframes-strip');

    // Emulate wheel event on strip
    fireEvent.wheel(strip, { deltaY: 50 });
    expect(strip).toBeInTheDocument();
  });

  it('moves UserProfileMenu to TopToolbar right corner with Chart Settings and Chart Snapshot inside dropdown', () => {
    render(
      <>
        <TitleBar />
        <TopToolbar />
      </>,
    );

    // Top-left TitleBar displays clean Insiderview branding without user profile menu
    const titleBarBrand = screen.getByTestId('titlebar-brand');
    expect(titleBarBrand).toHaveTextContent('Insiderview');
    expect(screen.queryByTestId('toolbar-settings-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('toolbar-camera-button')).not.toBeInTheDocument();

    // UserProfileMenu is mounted inside TopToolbar right corner
    const toolbar = screen.getByTestId('top-toolbar');
    const userBadge = screen.getByTestId('titlebar-user-badge');
    expect(toolbar.contains(userBadge)).toBe(true);
    expect(titleBarBrand.contains(userBadge)).toBe(false);
    expect(userBadge).not.toHaveTextContent('Insiderview');

    // Dropdown opens right-aligned and reveals Chart Settings + Chart Snapshot submenu
    fireEvent.click(userBadge);

    const dropdown = screen.getByTestId('user-profile-dropdown');
    expect(dropdown).toBeInTheDocument();
    expect(dropdown.className).toContain('profile-popover-right');
    expect(screen.getByTestId('menu-chart-settings-btn')).toBeInTheDocument();

    const snapTrigger = screen.getByTestId('profile-sub-snapshot');
    expect(snapTrigger).not.toHaveTextContent('.PNG');
    expect(screen.getByTestId('profile-sub-brokers')).not.toHaveTextContent('3');
    fireEvent.click(snapTrigger);
    expect(screen.getByTestId('menu-camera-download-btn')).toBeInTheDocument();
    expect(screen.getByTestId('menu-camera-copy-btn')).toBeInTheDocument();

    // Escape closes the profile menu
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('user-profile-dropdown')).not.toBeInTheDocument();

    // Reopen and click Chart Settings
    fireEvent.click(userBadge);
    fireEvent.click(screen.getByTestId('menu-chart-settings-btn'));
    expect(useAppStore.getState().isSettingsModalOpen).toBe(true);
  });

  it('renders TradingView-style Seconds, Minutes, Hours, Days, and Ticks groups inside Chart interval popover', () => {
    render(<TopToolbar />);
    const tfDropdownBtn = screen.getByTestId('timeframe-dropdown-btn');
    fireEvent.click(tfDropdownBtn);

    // Seconds & Ticks groups plus standard Intraday/Swing/Positional groups are all present
    expect(screen.getByTestId('tf-group-seconds')).toBeInTheDocument();
    expect(screen.getByTestId('tf-group-minutes')).toBeInTheDocument();
    expect(screen.getByTestId('tf-group-hours')).toBeInTheDocument();
    expect(screen.getByTestId('tf-group-days')).toBeInTheDocument();
    expect(screen.getByTestId('tf-group-ticks')).toBeInTheDocument();
    expect(screen.getByTestId('tf-option-5s')).toBeInTheDocument();
    expect(screen.getByTestId('tf-option-45s')).toBeInTheDocument();
    expect(screen.getByTestId('tf-option-1T')).toBeInTheDocument();
    expect(screen.getByTestId('tf-option-100T')).toBeInTheDocument();

    // Clicking 4h selects it as active timeframe
    const fourHourButtons = screen.getAllByText('4h');
    fireEvent.click(fourHourButtons[fourHourButtons.length - 1]);
    expect(useAppStore.getState().activeTimeframe).toBe('4h');
  });

  it('keeps TopToolbar clean on Chart and launches Options/Scanner from the bottom bar', () => {
    render(
      <>
        <TopToolbar />
        <BottomTradingLeftTabs />
      </>,
    );
    expect(screen.queryByTestId('workspace-dropdown-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workspace-nav-options')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workspace-nav-scanner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workspace-nav-chart')).not.toBeInTheDocument();

    const optionsBtn = screen.getByTestId('bottom-panel-options-pill');
    const scannerBtn = screen.getByTestId('bottom-panel-scanner-pill');
    expect(optionsBtn).toHaveTextContent('Option Chain');
    expect(scannerBtn).toHaveTextContent('Scanner');

    fireEvent.click(optionsBtn);
    expect(useAppStore.getState().activeWorkspace).toBe('options');
    const optState = useAppStore.getState();
    const activeTab = optState.chartTabs.find((t) => t.id === optState.activeTabId);
    expect(activeTab?.tabType).toBe('option-chain');
    expect(optState.chartTabs.some((t) => t.tabType !== 'option-chain')).toBe(true);
    expect(optionsBtn).toHaveClass('active');
    expect(screen.getByTestId('workspace-nav-chart')).toHaveTextContent('Back to Chart');
  });

  it('hides chart-only toolbar controls when Options or Full-Tab Scanner workspace is active', () => {
    render(
      <>
        <TopToolbar />
        <BottomTradingLeftTabs />
      </>,
    );

    // Chart workspace shows symbol search, timeframe bar, replay, and layout controls
    expect(screen.getByTestId('active-symbol-pill')).toBeInTheDocument();
    expect(screen.getByTestId('timeframe-dropdown-btn')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-replay-button')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-layout-button')).toBeInTheDocument();

    // Switching to Full-Tab Scanner hides chart-only controls while preserving Back-to-Chart and profile menu
    act(() => {
      useAppStore.getState().setActiveWorkspace('scanner');
    });
    expect(screen.queryByTestId('active-symbol-pill')).not.toBeInTheDocument();
    expect(screen.queryByTestId('timeframe-dropdown-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('toolbar-replay-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('toolbar-layout-button')).not.toBeInTheDocument();
    expect(screen.getByTestId('workspace-nav-chart')).toBeInTheDocument();
    expect(screen.getByTestId('titlebar-user-badge')).toBeInTheDocument();

    // Switching to Options from bottom bar also hides chart-only controls
    fireEvent.click(screen.getByTestId('bottom-panel-options-pill'));
    expect(screen.queryByTestId('active-symbol-pill')).not.toBeInTheDocument();
    expect(screen.queryByTestId('timeframe-dropdown-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('toolbar-replay-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('toolbar-layout-button')).not.toBeInTheDocument();

    // Returning to Chart brings chart controls right back and hides Back-to-Chart button
    fireEvent.click(screen.getByTestId('workspace-nav-chart'));
    expect(screen.getByTestId('active-symbol-pill')).toBeInTheDocument();
    expect(screen.getByTestId('timeframe-dropdown-btn')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-replay-button')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-layout-button')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-screenshot-btn')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-trade-cta')).toHaveTextContent('Trade');
    expect(screen.queryByTestId('workspace-nav-chart')).not.toBeInTheDocument();

    // Clicking high-contrast Trade CTA opens the bottom trading panel / broker hub
    act(() => {
      useAppStore.setState({ isPaperBottomPanelOpen: false });
    });
    fireEvent.click(screen.getByTestId('toolbar-trade-cta'));
    expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(true);
  });

  it('resets the symbol search input cleanly after selecting a symbol or closing the search dialog', () => {
    act(() => {
      useAppStore.setState({
        selectedExchange: 'ALL',
        categoryFilter: 'ALL',
        instruments: [
          {
            id: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            displayName: 'Bitcoin / TetherUS',
            assetCategory: 'CRYPTO',
            baseCurrency: 'BTC',
            quoteCurrency: 'USDT',
            dataProvider: 'BINANCE',
            productType: 'SPOT',
            pipSize: 0.01,
            pricePrecision: 2,
            isActive: true,
            feedStatus: 'LIVE',
          },
        ],
      });
    });

    render(<TopToolbar />);

    // Open search dialog and type a query
    fireEvent.click(screen.getByTestId('active-symbol-pill'));
    const input = screen.getByTestId('header-symbol-search-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'BTC' } });
    expect(input.value).toBe('BTC');

    // Open matching instrument result
    const result = screen.getByTestId('header-search-result-BINANCE:SPOT:BTCUSDT');
    fireEvent.click(result);

    // Reopening symbol search dialog must show an empty reset search box
    fireEvent.click(screen.getByTestId('active-symbol-pill'));
    expect((screen.getByTestId('header-symbol-search-input') as HTMLInputElement).value).toBe('');
  });

  it('keeps orderflow range/volume/delta bar settings out of TopToolbar and opens Range Bars section in Settings Modal', () => {
    act(() => {
      useAppStore.setState({
        activeChartType: 'range-bars',
        isSettingsModalOpen: false,
        settingsModalSection: null,
      });
    });

    render(
      <>
        <TitleBar />
        <TopToolbar />
        <ChartSettingsModal />
      </>,
    );

    expect(screen.queryByTestId('orderflow-bar-size-controls')).not.toBeInTheDocument();
    expect(screen.queryByTestId('range-bar-mode-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('range-bar-wickless-btn')).not.toBeInTheDocument();

    act(() => {
      useAppStore.setState({ activeChartType: 'range-bars' });
    });

    fireEvent.click(screen.getByTestId('titlebar-user-badge'));
    fireEvent.click(screen.getByTestId('menu-chart-settings-btn'));

    expect(screen.getByTestId('chart-settings-modal')).toBeInTheDocument();
    expect(screen.getByTestId('settings-section-range-bars')).toBeInTheDocument();
    expect(screen.getByTestId('setting-range-bar-mode')).toBeInTheDocument();
    expect(screen.getByTestId('setting-range-bar-wickless')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('setting-range-bar-mode'), { target: { value: 'fixed' } });
    expect(screen.getByTestId('setting-range-bar-size')).toBeInTheDocument();
  });

  it('places Undo, Redo, and Replay on the right and horizontally scrolls favorite timeframes on wheel', () => {
    render(<TopToolbar />);

    const strip = screen.getByTestId('favorite-timeframes-strip');
    const rightGroup = screen.getByTestId('toolbar-right-group');
    const undoBtn = screen.getByTestId('toolbar-undo-button');
    const redoBtn = screen.getByTestId('toolbar-redo-button');
    const replayBtn = screen.getByTestId('toolbar-replay-button');
    const layoutBtn = screen.getByTestId('toolbar-layout-button');

    expect(rightGroup).toContainElement(undoBtn);
    expect(rightGroup).toContainElement(redoBtn);
    expect(rightGroup).toContainElement(replayBtn);

    expect(Boolean(strip.compareDocumentPosition(rightGroup) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(rightGroup.compareDocumentPosition(layoutBtn) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    expect(strip.scrollLeft).toBe(0);
    fireEvent.wheel(strip, { deltaY: 80 });
    expect(strip.scrollLeft).toBe(80);
    fireEvent.wheel(strip, { deltaX: 30, deltaY: 5 });
    expect(strip.scrollLeft).toBe(110);

    expect(document.querySelector('.tf-slider-prev-btn')).toBeNull();
    expect(document.querySelector('.tf-slider-next-btn')).toBeNull();
  });

  it('includes clean labels for Volume Candles, Renko, Range, Line break, and Point & Figure and omits removed chart styles', () => {
    render(<TopToolbar />);
    fireEvent.click(screen.getByTestId('chart-type-dropdown-btn'));

    const lineBreakOption = screen.getByTestId('chart-type-menu-option-line-break');
    expect(lineBreakOption).toHaveTextContent('Line break');
    expect(screen.getByTestId('chart-type-menu-option-point-and-figure')).toHaveTextContent('Point & Figure');
    expect(screen.getByTestId('chart-type-menu-option-volume-candles').textContent?.trim()).toBe('Volume Candles');
    expect(screen.getByTestId('chart-type-menu-option-renko').textContent?.trim()).toBe('Renko');
    expect(screen.getByTestId('chart-type-menu-option-range-bars').textContent?.trim()).toBe('Range');
    for (const removedType of [
      'bar',
      'area',
      'volume-bars',
      'delta-bars',
      'step-line',
      'price-histogram',
      'baseline',
      'hlc-bars',
      'kagi',
      'reversal-bars',
      'columns',
    ]) {
      expect(screen.queryByTestId(`chart-type-menu-option-${removedType}`)).not.toBeInTheDocument();
    }

    fireEvent.click(lineBreakOption);
    expect(useAppStore.getState().activeChartType).toBe('line-break');
  });

  it('hides custom and built-in timeframes immediately when unstarred and never leaves orphans after deleting a custom timeframe', () => {
    act(() => {
      useAppStore.setState({
        activeTimeframe: '2h',
        favoriteTimeframes: ['15m', '1h'],
        customTimeframes: [],
      });
    });

    render(<TopToolbar />);

    // Add custom timeframe 23h -> pinned immediately with gold star
    fireEvent.click(screen.getByTestId('timeframe-dropdown-btn'));
    fireEvent.change(screen.getByTestId('custom-tf-number'), { target: { value: '23' } });
    fireEvent.change(screen.getByTestId('custom-tf-unit'), { target: { value: 'h' } });
    fireEvent.click(screen.getByTestId('custom-tf-submit'));
    expect(useAppStore.getState().customTimeframes).toContain('23h');
    expect(useAppStore.getState().favoriteTimeframes).toContain('23h');
    expect(screen.getByTestId('quick-custom-tf-23h')).toBeInTheDocument();

    // Unstar 23h -> immediately disappears from top bar while staying saved in customTimeframes
    fireEvent.click(screen.getByTestId('tf-star-23h'));
    expect(useAppStore.getState().favoriteTimeframes).not.toContain('23h');
    expect(useAppStore.getState().customTimeframes).toContain('23h');
    expect(screen.queryByTestId('quick-custom-tf-23h')).not.toBeInTheDocument();

    // Re-star 23h, then delete via X -> removed from BOTH customTimeframes and favoriteTimeframes
    fireEvent.click(screen.getByTestId('tf-star-23h'));
    expect(screen.getByTestId('quick-custom-tf-23h')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('remove-custom-tf-23h'));
    expect(useAppStore.getState().customTimeframes).not.toContain('23h');
    expect(useAppStore.getState().favoriteTimeframes).not.toContain('23h');
    expect(screen.queryByTestId('quick-custom-tf-23h')).not.toBeInTheDocument();

    // Switch to 2h and unstar remaining favorites -> strip disappears completely leaving only active trigger
    fireEvent.click(screen.getByTestId('tf-option-2h'));
    fireEvent.click(screen.getByTestId('timeframe-dropdown-btn'));
    fireEvent.click(screen.getByTestId('tf-star-15m'));
    fireEvent.click(screen.getByTestId('tf-star-1h'));
    expect(useAppStore.getState().favoriteTimeframes).toEqual([]);
    expect(screen.queryByTestId('favorite-timeframes-strip')).not.toBeInTheDocument();
    expect(screen.getByTestId('timeframe-dropdown-btn')).toHaveTextContent('2h');

    // Sanitizer auto-cleans legacy orphaned custom timeframes (e.g. '23h' left in favoriteTimeframes after delete)
    const cleaned = sanitizeUserWorkspacePreferences({
      favoriteTimeframes: ['23h'],
      customTimeframes: [],
    });
    expect(cleaned.favoriteTimeframes).toEqual([]);
  });
});
