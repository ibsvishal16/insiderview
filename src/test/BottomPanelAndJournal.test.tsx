import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BottomTradingPanel } from '../components/layout/BottomTradingPanel';
import { TitleBar } from '../components/layout/TitleBar';
import { ChartBuySellWidget } from '../components/chart/ChartBuySellWidget';
import { TradingJournalPanel } from '../components/journal/TradingJournalPanel';
import { PythonStudioModal } from '../components/scripts/PythonStudioModal';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';

describe('Allrounder-Style Separate Bottom Panel, Live Trading Desk & Trading Journal', () => {
  beforeEach(() => {
    try {
      window.localStorage?.clear?.();
    } catch {
      // Ignore unavailable localStorage in headless Node
    }
    useAppStore.setState({
      isPaperBottomPanelOpen: false,
      bottomTradingMode: 'paper',
      connectedTradingAccount: 'PAPER',
      isLiveChartOrderArmed: false,
      activeWorkspace: 'chart',
      isAiAssistantOpen: false,
      isPaperBuySellWidgetOpen: true,
      paperPositions: [],
      paperOrders: [],
      journalEntries: [],
      liveOrders: [],
      paperTradeHistory: [
        {
          id: 'pt-101',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          side: 'BUY',
          qty: 0.5,
          entryPrice: 90_000,
          exitPrice: 91_200,
          entryTimeMs: Date.now() - 3_600_000,
          exitTimeMs: Date.now() - 600_000,
          realizedPnl: 600,
          realizedPnlPercent: 1.33,
          reason: 'TAKE_PROFIT',
          currency: 'USD',
          feesPaid: 5,
        },
      ],
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      chartTabs: [
        {
          id: 'tab-chart-1',
          title: 'BTCUSDT · 1h',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          exchange: 'BINANCE',
          timeframe: '1h',
          chartType: 'candlestick',
          tabType: 'chart',
        },
      ],
      activeTabId: 'tab-chart-1',
    });
  });

  it('opens Trading Journal in a new upper TitleBar tab and keeps Paper/Broker bottom drawers above the fixed dock bar', () => {
    render(
      <>
        <TitleBar />
        <BottomTradingPanel />
      </>,
    );

    expect(screen.getByTestId('bottom-trading-strip-collapsed')).toBeInTheDocument();
    expect(screen.getByTestId('bottom-panel-toggle-pill')).toHaveTextContent('Paper Trading');
    expect(screen.getByTestId('bottom-panel-journal-pill')).toHaveTextContent('Trading Journal');
    // Gemini AI and Custom Script were shifted to Right Panel split dock
    expect(screen.queryByTestId('open-ai-assistant-bottom-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('open-python-studio-bottom-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('bottom-dock-connect-account-btn')).toHaveTextContent('Switch Account');

    // 1. Click Trading Journal -> opens a NEW upper tab in TitleBar (full workspace, NOT cramped bottom drawer)
    fireEvent.click(screen.getByTestId('bottom-panel-journal-pill'));
    const afterJournalClick = useAppStore.getState();
    expect(afterJournalClick.activeWorkspace).toBe('journal');
    expect(afterJournalClick.isPaperBottomPanelOpen).toBe(false);
    const journalTab = afterJournalClick.chartTabs.find((t) => t.tabType === 'journal');
    expect(journalTab).toBeDefined();
    expect(journalTab?.title).toBe('Trading Journal');
    expect(afterJournalClick.activeTabId).toBe(journalTab?.id);
    expect(afterJournalClick.selectedSymbol).toBe('BTCUSDT'); // Chart symbol stays intact
    expect(screen.getByTestId(`chart-tab-${journalTab!.id}`)).toHaveTextContent('Trading Journal');

    // Clicking Trading Journal again switches back to the chart tab cleanly without duplicating tabs
    fireEvent.click(screen.getByTestId('bottom-panel-journal-pill'));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
    expect(useAppStore.getState().activeTabId).toBe('tab-chart-1');

    // Clicking Trading Journal a second time reuses the existing upper tab instead of creating duplicates
    fireEvent.click(screen.getByTestId('bottom-panel-journal-pill'));
    expect(useAppStore.getState().chartTabs.filter((t) => t.tabType === 'journal')).toHaveLength(1);
    expect(useAppStore.getState().activeWorkspace).toBe('journal');

    // Closing the Trading Journal upper tab via X returns cleanly to the chart tab
    fireEvent.click(screen.getByTestId(`chart-tab-close-${journalTab!.id}`));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
    expect(useAppStore.getState().activeTabId).toBe('tab-chart-1');
    expect(useAppStore.getState().chartTabs.some((t) => t.tabType === 'journal')).toBe(false);

    // 2. Open Broker Connect panel -> sits ABOVE the fixed bottom dock bar, and FYERS requires Login Modal first
    fireEvent.click(screen.getByTestId('bottom-dock-connect-account-btn'));
    const drawer = screen.getByTestId('bottom-trading-panel');
    const fixedDock = screen.getByTestId('bottom-trading-strip-dock');
    expect(drawer.compareDocumentPosition(fixedDock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('broker-connect-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('broker-connect-fyers-btn'));
    expect(screen.getByTestId('trading-broker-login-modal')).toBeInTheDocument();
    expect(useAppStore.getState().connectedTradingAccount).toBe('PAPER');
    // Complete login verification -> NOW FYERS connects & ONLY Live Trading Desk renders
    fireEvent.click(screen.getByTestId('broker-verify-connect-btn'));
    expect(useAppStore.getState().connectedTradingAccount).toBe('FYERS');
    expect(useAppStore.getState().bottomTradingMode).toBe('live');
    expect(screen.getByTestId('bottom-panel-toggle-pill')).toHaveTextContent('FYERS Live');
    expect(screen.getByTestId('bottom-live-trading-desk')).toBeInTheDocument();
    expect(screen.queryByTestId('bottom-panel-nav')).not.toBeInTheDocument();

    // 5. Switch back to Paper Trading via Broker Connect -> ONLY Paper Trading renders
    fireEvent.click(screen.getByTestId('trading-switch-broker-btn'));
    expect(screen.getByTestId('broker-connect-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('broker-connect-paper-btn'));
    expect(useAppStore.getState().connectedTradingAccount).toBe('PAPER');
    expect(useAppStore.getState().bottomTradingMode).toBe('paper');
    expect(screen.getByTestId('bottom-panel-nav')).toBeInTheDocument();

    // 6. Re-clicking the active pill on the fixed bottom dock bar minimizes the drawer cleanly
    fireEvent.click(screen.getByTestId('bottom-panel-toggle-pill'));
    expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(false);
    expect(screen.getByTestId('bottom-trading-strip-collapsed')).toBeInTheDocument();
  });

  it('connects FYERS/Exness from Broker Connect, enforces live arm safety, and routes Chart BUY/SELL orders to connected account', () => {
    useAppStore.setState({
      candles: [
        {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: Date.now() - 60_000,
          open: 91_000,
          high: 91_200,
          low: 90_900,
          close: 91_100,
          volume: 10,
          isComplete: false,
          source: 'test',
          ingestedAt: new Date().toISOString(),
        },
      ],
    });

    render(
      <>
        <ChartBuySellWidget />
        <BottomTradingPanel />
      </>,
    );

    // 1. Default connected account is PAPER -> chart BUY routes to Paper Trading (NO live LOCK badge shown!)
    expect(screen.getByTestId('chart-widget-account-btn')).toHaveTextContent('PAPER');
    expect(screen.queryByTestId('chart-widget-live-arm-btn')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('chart-widget-buy-btn'));
    expect(useAppStore.getState().paperPositions).toHaveLength(1);
    expect(useAppStore.getState().liveOrders).toHaveLength(0);

    // 2. Click chart account pill -> opens Broker Connect -> clicking Exness requires Login first (NO fake EXNESS LIVE / LOCK before login!)
    fireEvent.click(screen.getByTestId('chart-widget-account-btn'));
    expect(screen.getByTestId('broker-connect-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('broker-connect-exness-btn'));
    expect(screen.getByTestId('trading-broker-login-modal')).toBeInTheDocument();
    expect(useAppStore.getState().connectedTradingAccount).toBe('PAPER');
    expect(screen.queryByTestId('chart-widget-live-arm-btn')).not.toBeInTheDocument();

    // Complete Exness login -> NOW EXNESS LIVE and LOCK badge appear!
    fireEvent.click(screen.getByTestId('broker-verify-connect-btn'));
    expect(useAppStore.getState().connectedTradingAccount).toBe('EXNESS');
    expect(screen.getByTestId('chart-widget-account-btn')).toHaveTextContent('EXNESS LIVE');
    expect(screen.getByTestId('chart-widget-live-arm-btn')).toBeInTheDocument();

    // 3. Unarmed live chart BUY is blocked safely
    fireEvent.click(screen.getByTestId('chart-widget-buy-btn'));
    expect(useAppStore.getState().liveOrders).toHaveLength(0);

    // 4. Arm live execution directly from chart widget & place live BUY -> routes to Exness liveOrders (never optimistically marks FILLED before broker confirmation!)
    fireEvent.click(screen.getByTestId('chart-widget-live-arm-btn'));
    fireEvent.click(screen.getByTestId('chart-widget-buy-btn'));
    expect(useAppStore.getState().liveOrders).toHaveLength(1);
    expect(useAppStore.getState().liveOrders[0].broker).toBe('EXNESS');
    expect(useAppStore.getState().liveOrders[0].status).toBe('OPEN');
    expect(useAppStore.getState().liveOrders[0].executionState).toBe('LOCAL_DESK');

    // 5. Disconnect account -> chart BUY prompts Broker Connect instead of placing an order
    fireEvent.click(screen.getByTestId('trading-disconnect-btn'));
    expect(useAppStore.getState().connectedTradingAccount).toBe('NONE');
    expect(screen.getByTestId('chart-widget-account-btn')).toHaveTextContent('CONNECT');
    expect(screen.getByTestId('broker-connect-panel')).toBeInTheDocument();

    // 6. Connect CoinDCX from Broker Connect -> open isolated Trading Broker Login Modal (separate from Chart Data API)
    expect(screen.getByTestId('broker-card-coindcx')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('broker-login-coindcx-btn'));
    expect(screen.getByTestId('trading-broker-login-modal')).toBeInTheDocument();
    expect(screen.getByTestId('trading-vault-isolation-badge')).toHaveTextContent(
      'Separate from Chart Data API',
    );
    fireEvent.click(screen.getByTestId('broker-verify-connect-btn'));
    expect(useAppStore.getState().connectedTradingAccount).toBe('COINDCX');
    expect(screen.getByTestId('chart-widget-account-btn')).toHaveTextContent('COINDCX LIVE');

    // 7. Arm & route direct chart BUY to CoinDCX Live!
    fireEvent.click(screen.getByTestId('chart-widget-live-arm-btn'));
    fireEvent.click(screen.getByTestId('chart-widget-buy-btn'));
    expect(useAppStore.getState().liveOrders).toHaveLength(2);
    expect(useAppStore.getState().liveOrders[0].broker).toBe('COINDCX');
  });

  it('imports Paper trades into TradingJournalPanel without duplicates, logs manual trades, and renders Overview/Calendar/Log', () => {
    render(<TradingJournalPanel />);

    expect(screen.getByTestId('trading-journal-panel')).toBeInTheDocument();
    expect(screen.getByTestId('journal-trade-count-badge')).toHaveTextContent('0 TRADES');

    // 1-click import from Paper Trading
    fireEvent.click(screen.getByTestId('journal-import-trades-btn'));
    expect(useAppStore.getState().journalEntries).toHaveLength(1);
    expect(screen.getByTestId('journal-kpi-net-pnl')).toHaveTextContent('+$600.00');

    // Second import deduplicates cleanly
    fireEvent.click(screen.getByTestId('journal-import-trades-btn'));
    expect(useAppStore.getState().journalEntries).toHaveLength(1);

    // Log Manual Trade via modal
    fireEvent.click(screen.getByTestId('journal-add-manual-btn'));
    expect(screen.getByTestId('journal-manual-modal')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('journal-form-symbol'), { target: { value: 'ETHUSDT' } });
    fireEvent.change(screen.getByTestId('journal-form-qty'), { target: { value: '2' } });
    fireEvent.change(screen.getByTestId('journal-form-entry'), { target: { value: '3000' } });
    fireEvent.change(screen.getByTestId('journal-form-exit'), { target: { value: '3150' } });
    fireEvent.click(screen.getByTestId('journal-form-submit'));

    expect(useAppStore.getState().journalEntries).toHaveLength(2);
    expect(screen.getByTestId('journal-kpi-net-pnl')).toHaveTextContent('+$900.00');

    // Switch between Calendar and Trade Log sub-tabs
    fireEvent.click(screen.getByTestId('journal-tab-calendar'));
    expect(screen.getByText('Week Total')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('journal-tab-trades'));
    expect(screen.getByText('ETHUSDT')).toBeInTheDocument();

    // Return to chart
    fireEvent.click(screen.getByTestId('journal-back-to-chart-btn'));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
  });

  it('survives PythonStudioModal run/save responses with missing plots/scripts arrays without crashing', async () => {
    const listSpy = vi
      .spyOn(backendClient, 'fetchPythonScripts')
      .mockResolvedValue({ templates: [], scripts: [] });
    const runSpy = vi.spyOn(backendClient, 'runPythonScript').mockResolvedValue({
      status: 'UNAVAILABLE',
      error: 'Python runtime sidecar is disabled in zero-server local mode.',
    } as never);
    const saveSpy = vi
      .spyOn(backendClient, 'savePythonScript')
      .mockResolvedValue({ ok: true, script: { id: 's1' } } as never);

    useAppStore.setState({ isPythonStudioOpen: true, pythonStudioInitialMode: 'backtest' });

    try {
      render(<PythonStudioModal />);
      expect(screen.getByTestId('python-studio-modal')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('py-run-script-btn'));
      await waitFor(() => {
        expect(screen.getByTestId('py-error-box')).toHaveTextContent(
          'Python runtime sidecar is disabled',
        );
      });

      fireEvent.click(screen.getByTestId('py-save-script-btn'));
      await waitFor(() => {
        expect(screen.getByTestId('python-studio-modal')).toBeInTheDocument();
      });
    } finally {
      useAppStore.setState({ isPythonStudioOpen: false });
      listSpy.mockRestore();
      runSpy.mockRestore();
      saveSpy.mockRestore();
    }
  });

  it('keeps BottomTradingPanel strictly inside workspace-center-column between LeftDrawingBar and RightMarketDock with fluid width', () => {
    const { rerender } = render(<BottomTradingPanel />);
    const collapsed = screen.getByTestId('bottom-trading-strip-collapsed');
    expect(collapsed.style.width).toBe('100%');
    expect(collapsed.style.minWidth).toMatch(/^0(px)?$/);
    expect(collapsed.style.boxSizing).toBe('border-box');
    expect(collapsed.style.flexShrink).toBe('0');

    useAppStore.setState({ isPaperBottomPanelOpen: true });
    rerender(<BottomTradingPanel />);
    const expanded = screen.getByTestId('bottom-trading-panel');
    expect(expanded.style.width).toBe('100%');
    expect(expanded.style.minWidth).toMatch(/^0(px)?$/);
    expect(expanded.style.boxSizing).toBe('border-box');
    expect(expanded.style.flexShrink).toBe('0');

    // Connect Broker Account panel auto-fits snugly around broker cards without leaving blank bottom space
    useAppStore.setState({ isPaperBottomPanelOpen: true, bottomTradingMode: 'connect' });
    rerender(<BottomTradingPanel />);
    expect(screen.getByTestId('bottom-trading-panel').style.height).toBe('auto');

    // Verify App.tsx mounts BottomTradingPanel (with dockInStatusBar) inside workspace-center-column strictly between LeftDrawingBar and RightMarketDock
    const appSource = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const leftIdx = appSource.indexOf('<LeftDrawingBar />');
    const centerIdx = appSource.indexOf('className="workspace-center-column"');
    const chartIdx = appSource.indexOf('<ChartViewportSlot />');
    const bottomInCenterIdx = appSource.indexOf('<BottomTradingPanel dockInStatusBar />', chartIdx);
    const rightIdx = appSource.indexOf('<RightMarketDock />');

    expect(leftIdx).toBeGreaterThan(-1);
    expect(centerIdx).toBeGreaterThan(leftIdx);
    expect(chartIdx).toBeGreaterThan(centerIdx);
    expect(bottomInCenterIdx).toBeGreaterThan(chartIdx);
    expect(rightIdx).toBeGreaterThan(bottomInCenterIdx);

    // Ensure no outer full-width BottomTradingPanel remains directly before StatusBar
    const statusIdx = appSource.indexOf('<StatusBar />');
    const betweenRightAndStatus = appSource.slice(rightIdx, statusIdx);
    expect(betweenRightAndStatus).not.toContain('<BottomTradingPanel');

    // When dockInStatusBar is enabled and panel is collapsed, BottomTradingPanel occupies 0px (renders null) so StatusBar hosts the tabs cleanly
    useAppStore.setState({ isPaperBottomPanelOpen: false });
    rerender(<BottomTradingPanel dockInStatusBar />);
    expect(screen.queryByTestId('bottom-trading-strip-collapsed')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bottom-trading-panel')).not.toBeInTheDocument();
  });

  it('opens both Scanner and Option Chain in dedicated upper tabs from the bottom bar without duplicating tabs', () => {
    render(
      <>
        <TitleBar />
        <BottomTradingPanel />
      </>,
    );

    const scannerPill = screen.getByTestId('bottom-panel-scanner-pill');
    const optionsPill = screen.getByTestId('bottom-panel-options-pill');
    expect(scannerPill).toHaveTextContent('Scanner');
    expect(optionsPill).toHaveTextContent('Option Chain');

    // 1. Click Scanner -> opens dedicated upper tab (identical to Option Chain & Trading Journal)
    fireEvent.click(scannerPill);
    expect(useAppStore.getState().activeWorkspace).toBe('scanner');
    expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(false);
    const scannerTab = useAppStore.getState().chartTabs.find((t) => t.tabType === 'scanner');
    expect(scannerTab).toBeDefined();
    expect(screen.getByTestId(`chart-tab-${scannerTab!.id}`)).toHaveTextContent('Scanner');

    // Clicking Scanner again switches cleanly back to Chart
    fireEvent.click(scannerPill);
    expect(useAppStore.getState().activeWorkspace).toBe('chart');

    // Clicking Scanner a second time reuses the existing upper tab instead of duplicating
    fireEvent.click(scannerPill);
    expect(useAppStore.getState().chartTabs.filter((t) => t.tabType === 'scanner')).toHaveLength(1);
    expect(useAppStore.getState().activeWorkspace).toBe('scanner');

    // 2. Click Option Chain pill -> opens dedicated upper tab cleanly (reuses on repeat, toggles back to chart)
    fireEvent.click(optionsPill);
    expect(useAppStore.getState().activeWorkspace).toBe('options');
    const optTab = useAppStore.getState().chartTabs.find((t) => t.tabType === 'option-chain');
    expect(optTab).toBeDefined();
    expect(screen.getByTestId(`chart-tab-${optTab!.id}`)).toBeInTheDocument();

    // Clicking Option Chain pill again switches back to Chart
    fireEvent.click(optionsPill);
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
  });

  it('opens TradingView-style Paper Trading header dropdown to jump directly to All 13 Brokers or Disconnect', () => {
    useAppStore.setState({
      isPaperBottomPanelOpen: true,
      bottomTradingMode: 'paper',
      connectedTradingAccount: 'PAPER',
    });

    render(<BottomTradingPanel />);

    const trigger = screen.getByTestId('trading-account-dropdown-trigger');
    expect(trigger).toHaveTextContent('Paper Trading');
    expect(screen.queryByTestId('trading-account-dropdown-menu')).not.toBeInTheDocument();

    // Open dropdown -> shows Paper Active, quick live brokers, All Brokers (13), and Disconnect
    fireEvent.click(trigger);
    const menu = screen.getByTestId('trading-account-dropdown-menu');
    expect(menu).toBeInTheDocument();
    expect(screen.getByTestId('account-menu-paper-btn')).toHaveTextContent('Active ✓');
    expect(screen.getByTestId('account-menu-broker-fyers')).toBeInTheDocument();
    expect(screen.getByTestId('account-menu-all-brokers-btn')).toHaveTextContent('All Brokers (13)');
    expect(screen.getByTestId('account-menu-disconnect-btn')).toHaveTextContent('Disconnect Paper Trading');

    // Escape closes menu cleanly
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('trading-account-dropdown-menu')).not.toBeInTheDocument();

    // Reopen and click All Brokers (13) -> opens the 13-Broker Hub immediately
    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('account-menu-all-brokers-btn'));
    expect(useAppStore.getState().bottomTradingMode).toBe('connect');
    expect(screen.getByTestId('broker-connect-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('trading-account-dropdown-menu')).not.toBeInTheDocument();
  });
});
