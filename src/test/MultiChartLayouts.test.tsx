import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { ChartViewportSlot } from '../components/chart/ChartViewportSlot';
import { FavoriteDrawingFloatingBar } from '../components/chart/FavoriteDrawingFloatingBar';
import { sanitizeUserWorkspacePreferences } from '../store/sanitizers';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import { historicalDataManager } from '../services/historical-data-manager';
import { SecondaryChartSlot } from '../components/chart/SecondaryChartSlot';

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

    // Click opens layout menu with 1x, 2h, 2v, 3l, 3c, 4x
    fireEvent.click(layoutBtn);
    expect(screen.getByTestId('multichart-layout-menu')).toBeInTheDocument();
    expect(screen.getByTestId('layout-btn-1x')).toBeInTheDocument();
    expect(screen.getByTestId('layout-btn-2h')).toBeInTheDocument();
    expect(screen.getByTestId('layout-btn-2v')).toBeInTheDocument();
    expect(screen.getByTestId('layout-btn-3l')).toBeInTheDocument();
    expect(screen.getByTestId('layout-btn-3c')).toBeInTheDocument();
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

  it('excludes COT/Calendar/Journal tabs from 4x multi-chart slots, heals legacy corrupted COT tabs, and hides floating favorite bar in 4x/2v', async () => {
    // 1. Legacy corrupted COT tab (e.g. title: "USOIL · 1W", symbol: "USOIL") auto-heals on profile sanitization
    const healed = sanitizeUserWorkspacePreferences({
      chartTabs: [
        {
          id: 'tab-chart-1',
          title: 'AUDCAD · 15m',
          instrumentId: 'EXNESS:FOREX:AUDCAD',
          symbol: 'AUDCAD',
          timeframe: '15m',
          chartType: 'candlestick',
          tabType: 'chart',
        },
        {
          id: 'tab-cot-corrupt',
          title: 'USOIL · 1W',
          instrumentId: 'EXNESS:FOREX:USOIL',
          symbol: 'USOIL',
          timeframe: '1W',
          chartType: 'candlestick',
          tabType: 'cot',
        },
      ],
    });
    const healedCot = healed.chartTabs?.find((t) => t.id === 'tab-cot-corrupt');
    expect(healedCot?.title).toBe('COT Report');
    expect(healedCot?.symbol).toBe('COT');
    expect(healedCot?.instrumentId).toBe('COT');

    // 2. Switching to 4x with [AUDCAD, COT Report] MUST create 3 more regular chart tabs (4 total regular charts)
    //    and NEVER render COT Report in slot #2!
    act(() => {
      useAppStore.setState({
        multiChartLayout: '1x',
        showFavoriteBar: true,
        favoriteDrawingTools: ['trendline', 'hline'],
        chartTabs: healed.chartTabs!,
        activeTabId: 'tab-chart-1',
        selectedInstrumentId: 'EXNESS:FOREX:AUDCAD',
        selectedSymbol: 'AUDCAD',
        activeTimeframe: '15m',
      });
      useAppStore.getState().setMultiChartLayout('4x');
    });

    const st = useAppStore.getState();
    const regularChartTabs = st.chartTabs.filter((t) => t.tabType !== 'cot');
    expect(regularChartTabs.length).toBe(4);
    expect(st.chartTabs.some((t) => t.id === 'tab-cot-corrupt' && t.title === 'COT Report')).toBe(true);

    render(
      <>
        <ChartViewportSlot />
        <FavoriteDrawingFloatingBar />
      </>,
    );

    // All 3 secondary slots (#1, #2, #3) must render real chart symbols, NEVER "COT" or "USOIL" from the COT tab!
    const slot1Header = await screen.findByTestId('slot-header-1');
    const slot2Header = await screen.findByTestId('slot-header-2');
    const slot3Header = await screen.findByTestId('slot-header-3');
    expect(slot1Header.textContent).not.toContain('COT');
    expect(slot2Header.textContent).not.toContain('COT');
    expect(slot3Header.textContent).not.toContain('COT');

    // Floating favorite bar MUST auto-hide in 4x so it never covers the small active chart cell
    expect(screen.queryByTestId('chart-favorites-floating-bar')).toBeNull();
  });

  it('formats 5-decimal Forex prices (CADCHF) accurately and bypasses 1-bar stale cache stubs in SecondaryChartSlot', async () => {
    const baseMs = Date.UTC(2026, 11, 20, 0, 0, 0);
    const cadchfCandles = Array.from({ length: 30 }, (_, i) => ({
      instrumentId: 'EXNESS:FOREX:CADCHF',
      symbol: 'CADCHF',
      timeframe: '30m' as const,
      openTimeMs: baseMs + i * 1_800_000,
      closeTimeMs: baseMs + (i + 1) * 1_800_000 - 1,
      open: 0.60105 + i * 0.00003,
      high: 0.60125 + i * 0.00003,
      low: 0.60095 + i * 0.00003,
      close: i === 29 ? 0.60205 : 0.60115 + i * 0.00003,
      volume: 100 + i,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(baseMs + (i + 1) * 1_800_000).toISOString(),
    }));

    const solCandles = Array.from({ length: 25 }, (_, i) => ({
      instrumentId: 'BINANCE:SPOT:SOLUSDT',
      symbol: 'SOLUSDT',
      timeframe: '4h' as const,
      openTimeMs: baseMs + i * 14_400_000,
      closeTimeMs: baseMs + (i + 1) * 14_400_000 - 1,
      open: 58.5 + i * 0.04,
      high: 59.1 + i * 0.04,
      low: 58.2 + i * 0.04,
      close: i === 24 ? 59.67 : 58.8 + i * 0.04,
      volume: 1200 + i * 10,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(baseMs + (i + 1) * 14_400_000).toISOString(),
    }));

    // Simulate a 1-bar live fragment stuck in cache for SOLUSDT 4h
    vi.spyOn(historicalDataManager, 'getSeriesWindow').mockImplementation((id, tf) => {
      if (id.includes('SOLUSDT') && tf === '4h') {
        return {
          key: 'BINANCE:SPOT:SOLUSDT::4h',
          instrumentId: 'BINANCE:SPOT:SOLUSDT',
          symbol: 'SOLUSDT',
          timeframe: '4h',
          candles: [solCandles[solCandles.length - 1]],
          gaps: [],
          coverage: null,
          hasMoreBefore: false,
          hasMoreAfter: false,
          liveCandle: null,
          isLoadingMore: false,
          lastError: null,
          lastAccessedAtMs: Date.now(),
        };
      }
      return null;
    });

    const loadSpy = vi
      .spyOn(historicalDataManager, 'loadInitialWindow')
      .mockImplementation(async (params) => {
        const list = params.symbol === 'CADCHF' ? cadchfCandles : solCandles;
        return {
          candles: list,
          gaps: [],
          coverage: null,
          hasMoreBefore: true,
          hasMoreAfter: false,
          addedCount: list.length,
          evictedCount: 0,
          fetchDurationMs: 5,
          error: null,
        };
      });

    render(
      <>
        <SecondaryChartSlot
          tab={{
            id: 'tab-cadchf',
            title: 'CADCHF · 30m',
            instrumentId: 'EXNESS:FOREX:CADCHF',
            symbol: 'CADCHF',
            timeframe: '30m',
            chartType: 'candlestick',
          }}
          slotIndex={3}
          isActive={false}
          onSelect={() => {}}
        />
        <SecondaryChartSlot
          tab={{
            id: 'tab-sol',
            title: 'SOLUSDT · 4h',
            instrumentId: 'BINANCE:SPOT:SOLUSDT',
            symbol: 'SOLUSDT',
            timeframe: '4h',
            chartType: 'candlestick',
          }}
          slotIndex={2}
          isActive={false}
          onSelect={() => {}}
        />
      </>,
    );

    // CADCHF must display 5 decimals (0.60205), NOT 4 (0.6020) or 2 (0.60)
    const cadHeader = await screen.findByTestId('slot-header-3');
    await vi.waitFor(() => {
      expect(cadHeader.textContent).toContain('0.60205');
    });

    // SOLUSDT must NOT settle for the 1-bar cache fragment — it must call loadInitialWindow with bypassCache: true
    await vi.waitFor(() => {
      expect(loadSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: 'SOLUSDT',
          timeframe: '4h',
          bypassCache: true,
        }),
      );
    });
    const solHeader = await screen.findByTestId('slot-header-2');
    await vi.waitFor(() => {
      expect(solHeader.textContent).toContain('$59.67');
    });
  });

  it('renders live candle-close countdown badge, LIVE indicator, and bullish/bearish price color on secondary multi-chart panes', async () => {
    const nowMs = Date.now();
    const tf15mMs = 15 * 60_000;
    const currentBucketOpenMs = Math.floor(nowMs / tf15mMs) * tf15mMs;
    const bearishCandles = Array.from({ length: 25 }, (_, i) => {
      const openTimeMs = currentBucketOpenMs - (24 - i) * tf15mMs;
      const isLast = i === 24;
      return {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '15m' as const,
        openTimeMs,
        closeTimeMs: openTimeMs + tf15mMs - 1,
        open: isLast ? 95200 : 95000 + i * 5,
        high: isLast ? 95250 : 95050 + i * 5,
        low: isLast ? 94950 : 94950 + i * 5,
        close: isLast ? 95010 : 95020 + i * 5,
        volume: 500 + i,
        isComplete: !isLast,
        source: 'test',
        ingestedAt: new Date(openTimeMs + 1000).toISOString(),
      };
    });

    vi.spyOn(historicalDataManager, 'getSeriesWindow').mockReturnValue(null);
    vi.spyOn(historicalDataManager, 'loadInitialWindow').mockResolvedValue({
      candles: bearishCandles,
      gaps: [],
      coverage: null,
      hasMoreBefore: true,
      hasMoreAfter: false,
      addedCount: bearishCandles.length,
      evictedCount: 0,
      fetchDurationMs: 4,
      error: null,
    });

    act(() => {
      useAppStore.setState({
        connectionState: 'CONNECTED',
        streamState: 'CONNECTED',
        isReplayActive: false,
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          bullishColor: '#089981',
          bearishColor: '#F23645',
        },
      });
    });

    render(
      <SecondaryChartSlot
        tab={{
          id: 'tab-btc-15m',
          title: 'BTCUSDT · 15m',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '15m',
          chartType: 'candlestick',
        }}
        slotIndex={1}
        isActive={false}
        onSelect={() => {}}
      />,
    );

    // 1. Live badge must render with LIVE status
    const liveBadge = await screen.findByTestId('slot-live-badge-1');
    expect(liveBadge).toHaveAttribute('data-live-state', 'LIVE');
    expect(liveBadge.textContent).toContain('LIVE');

    // 2. Price in slot header must match bearish candle polarity (#F23645 -> rgb(242, 54, 69))
    const priceEl = await screen.findByTestId('slot-price-1');
    expect(priceEl.textContent).toContain('$95010.00');
    expect(priceEl.style.color).toBe('rgb(242, 54, 69)');

    // 3. Right-axis candle closure countdown badge must render with MM:SS text and bearish background
    const countdownEl = await screen.findByTestId('secondary-slot-countdown-1');
    expect(countdownEl.textContent).toMatch(/^\d{2}:\d{2}(:\d{2})?$/);
    expect(countdownEl.style.backgroundColor).toBe('rgb(242, 54, 69)');
  });

  it('matches BINANCE:SPOT <-> BINANCE_SPOT without provider conflict and never wipes full history on 12-bar candles_reconciled', async () => {
    historicalDataManager.clear();
    const baseMs = Date.UTC(2026, 11, 15, 0, 0, 0);
    const tf1hMs = 3_600_000;
    const full150 = Array.from({ length: 150 }, (_, i) => ({
      instrumentId: 'BINANCE:SPOT:ETHUSDT',
      symbol: 'ETHUSDT',
      timeframe: '1h' as const,
      openTimeMs: baseMs + i * tf1hMs,
      closeTimeMs: baseMs + (i + 1) * tf1hMs - 1,
      open: 1500 + i * 0.25,
      high: 1505 + i * 0.25,
      low: 1495 + i * 0.25,
      close: 1502 + i * 0.25,
      volume: 1000 + i,
      isComplete: i < 149,
      source: 'binance_rest',
      ingestedAt: new Date(baseMs + (i + 1) * tf1hMs).toISOString(),
    }));

    vi.spyOn(backendClient, 'fetchCandles').mockResolvedValueOnce({
      instrumentId: 'BINANCE:SPOT:ETHUSDT',
      symbol: 'ETHUSDT',
      timeframe: '1h',
      count: full150.length,
      candles: full150,
      gaps: [],
      coverage: {
        instrumentId: 'BINANCE:SPOT:ETHUSDT',
        symbol: 'ETHUSDT',
        provider: 'binance',
        productType: 'SPOT',
        timeframe: '1h',
        isAggregated: false,
        sourceTimeframe: '1h',
        retrievedCount: full150.length,
        gapsDetected: 0,
      },
    });

    await historicalDataManager.loadInitialWindow({
      instrumentId: 'BINANCE:SPOT:ETHUSDT',
      symbol: 'ETHUSDT',
      timeframe: '1h',
      limit: 150,
    });

    // 1. Canonical alias BINANCE_SPOT:ETHUSDT tail (12 bars) MUST reconcile cleanly into the 150-bar window
    const tail12 = full150.slice(-12).map((c, idx) => ({
      ...c,
      instrumentId: 'BINANCE_SPOT:ETHUSDT',
      close: idx === 11 ? 1545.55 : c.close,
    }));
    const recSpot = historicalDataManager.reconcileCandles('BINANCE:SPOT:ETHUSDT', '1h', tail12);
    expect(recSpot.updatedWindow).toBe(true);
    expect(recSpot.candles?.length).toBe(150);
    expect(recSpot.candles?.[149].close).toBe(1545.55);

    // 2. Different product type (BINANCE_FUTURES:ETHUSDT) MUST STILL be rejected as a provider conflict
    const futuresTail = tail12.map((c) => ({ ...c, instrumentId: 'BINANCE_FUTURES:ETHUSDT' }));
    const recFut = historicalDataManager.reconcileCandles('BINANCE:SPOT:ETHUSDT', '1h', futuresTail);
    expect(recFut.updatedWindow).toBe(false);
    expect(recFut.candles).toBeNull();

    // 3. Canonical peekSeriesWindow lookup works across BINANCE_SPOT <-> BINANCE:SPOT
    const peeked = historicalDataManager.peekSeriesWindow('BINANCE_SPOT:ETHUSDT', '1h');
    expect(peeked?.candles.length).toBe(150);
  });

  it('supports 3-Chart layouts: 3 Split (1 Big + 2 Stacked) and 3 Columns with persistence', async () => {
    render(<TopToolbar />);
    fireEvent.click(screen.getByTestId('toolbar-layout-button'));

    act(() => {
      fireEvent.click(screen.getByTestId('layout-btn-3l'));
    });

    expect(useAppStore.getState().multiChartLayout).toBe('3l');
    expect(useAppStore.getState().chartTabs.length).toBeGreaterThanOrEqual(3);
    expect(sanitizeUserWorkspacePreferences({ multiChartLayout: '3l' }).multiChartLayout).toBe('3l');
    expect(sanitizeUserWorkspacePreferences({ multiChartLayout: '3c' }).multiChartLayout).toBe('3c');

    const { rerender } = render(<ChartViewportSlot />);
    const grid = screen.getByTestId('multi-chart-grid');
    expect(grid).toHaveAttribute('data-layout-mode', '3l');
    expect(screen.getByTestId('multi-chart-cell-0').style.gridRow).toBe('1 / span 2');
    expect(await screen.findByTestId('multi-chart-slot-1')).toBeInTheDocument();
    expect(await screen.findByTestId('multi-chart-slot-2')).toBeInTheDocument();
    expect(screen.queryByTestId('multi-chart-cell-3')).toBeNull();

    act(() => {
      useAppStore.getState().setMultiChartLayout('3c');
    });
    rerender(<ChartViewportSlot />);
    expect(screen.getByTestId('multi-chart-grid')).toHaveAttribute('data-layout-mode', '3c');
    expect(screen.getByTestId('multi-chart-grid').style.gridTemplateColumns).toBe('1fr 1fr 1fr');
    expect(screen.getByTestId('multi-chart-cell-0').style.gridRow).toBe('');
  });

  it('renders synced drawings spanning past history & future right-offset on secondary panes and clears selectedDrawingId on pane switch', async () => {
    const baseMs = Date.UTC(2026, 11, 22, 0, 0, 0);
    const tf15mMs = 15 * 60_000;
    const aud15mCandles = Array.from({ length: 40 }, (_, i) => ({
      instrumentId: 'EXNESS:FOREX:AUDUSD',
      symbol: 'AUDUSD',
      timeframe: '15m' as const,
      openTimeMs: baseMs + i * tf15mMs,
      closeTimeMs: baseMs + (i + 1) * tf15mMs - 1,
      open: 0.6500 + i * 0.00005,
      high: 0.6515 + i * 0.00005,
      low: 0.6490 + i * 0.00005,
      close: 0.6508 + i * 0.00005,
      volume: 100 + i,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(baseMs + (i + 1) * tf15mMs).toISOString(),
    }));

    vi.spyOn(historicalDataManager, 'getSeriesWindow').mockReturnValue(null);
    vi.spyOn(historicalDataManager, 'loadInitialWindow').mockResolvedValue({
      candles: aud15mCandles,
      gaps: [],
      coverage: null,
      hasMoreBefore: true,
      hasMoreAfter: false,
      addedCount: aud15mCandles.length,
      evictedCount: 0,
      fetchDurationMs: 4,
      error: null,
    });

    const olderDec11Sec = Math.floor(Date.UTC(2026, 11, 11, 0, 0, 0) / 1000);
    const midBarSec = Math.floor((baseMs + 10 * tf15mMs) / 1000);
    const futureRightOffsetSec = Math.floor((baseMs + 55 * tf15mMs) / 1000);

    act(() => {
      useAppStore.setState({
        drawingsHidden: false,
        selectedDrawingId: 'draw-trend-1',
        drawings: [
          {
            id: 'draw-rect-1',
            instrumentId: 'EXNESS:FOREX:AUDUSD',
            tool: 'rectangle',
            color: '#A855F7',
            fillColor: '#A855F7',
            fillOpacity: 0.2,
            lineWidth: 2,
            points: [
              { timeSec: olderDec11Sec, price: 0.6512 },
              { timeSec: futureRightOffsetSec, price: 0.6502 },
            ],
            createdAtMs: Date.now(),
          },
          {
            id: 'draw-trend-1',
            instrumentId: 'EXNESS:FOREX:AUDUSD',
            tool: 'trendline',
            color: '#2962FF',
            lineWidth: 2,
            points: [
              { timeSec: midBarSec, price: 0.6495 },
              { timeSec: futureRightOffsetSec, price: 0.6498 },
            ],
            createdAtMs: Date.now(),
          },
        ],
      });
    });

    render(
      <SecondaryChartSlot
        tab={{
          id: 'tab-aud-15m',
          title: 'AUDUSD · 15m',
          instrumentId: 'EXNESS:FOREX:AUDUSD',
          symbol: 'AUDUSD',
          timeframe: '15m',
          chartType: 'candlestick',
        }}
        slotIndex={1}
        isActive={false}
        onSelect={() => {}}
      />,
    );

    const svg = await screen.findByTestId('secondary-slot-drawings-1');
    // Both the past-to-future purple rectangle AND the future-extended blue trendline MUST render!
    await vi.waitFor(() => {
      const rect = svg.querySelector('rect');
      const line = svg.querySelector('line');
      expect(rect).not.toBeNull();
      expect(rect?.getAttribute('stroke')).toBe('#A855F7');
      expect(line).not.toBeNull();
      expect(line?.getAttribute('stroke')).toBe('#2962FF');
    });

    // Switching active chart tab MUST clear selectedDrawingId so floating DrawingQuickToolbar never lingers on another pane
    act(() => {
      useAppStore.setState({
        chartTabs: [
          {
            id: 'tab-1',
            title: 'AUDUSD · 4h',
            instrumentId: 'EXNESS:FOREX:AUDUSD',
            symbol: 'AUDUSD',
            timeframe: '4h',
            chartType: 'candlestick',
          },
          {
            id: 'tab-2',
            title: 'AUDUSD · 15m',
            instrumentId: 'EXNESS:FOREX:AUDUSD',
            symbol: 'AUDUSD',
            timeframe: '15m',
            chartType: 'candlestick',
          },
        ],
        activeTabId: 'tab-1',
        selectedDrawingId: 'draw-trend-1',
      });
      useAppStore.getState().setActiveChartTab('tab-2');
    });
    expect(useAppStore.getState().selectedDrawingId).toBeNull();
  });

  it('synchronizes Bar Replay cutoff, stepping, and exit across SecondaryChartSlot panes with zero future leak', async () => {
    const baseMs = Date.UTC(2026, 11, 22, 0, 0, 0);
    const tf4hMs = 4 * 3_600_000;
    const tf15mMs = 15 * 60_000;

    // Active pane: 6 x 4h bars (24 hours)
    const active4hBars = Array.from({ length: 6 }, (_, i) => ({
      instrumentId: 'EXNESS:FOREX:AUDUSD',
      symbol: 'AUDUSD',
      timeframe: '4h' as const,
      openTimeMs: baseMs + i * tf4hMs,
      closeTimeMs: baseMs + (i + 1) * tf4hMs - 1,
      open: 0.6480 + i * 0.0005,
      high: 0.6486 + i * 0.0005,
      low: 0.6478 + i * 0.0005,
      close: 0.6484 + i * 0.0005,
      volume: 1000,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(baseMs + (i + 1) * tf4hMs).toISOString(),
    }));

    // Secondary pane: 96 x 15m bars covering the exact same 24 hours (16 per 4h bar)
    const sec15mBars = Array.from({ length: 96 }, (_, i) => ({
      instrumentId: 'EXNESS:FOREX:AUDUSD',
      symbol: 'AUDUSD',
      timeframe: '15m' as const,
      openTimeMs: baseMs + i * tf15mMs,
      closeTimeMs: baseMs + (i + 1) * tf15mMs - 1,
      open: 0.6480 + i * 0.00004,
      high: 0.6482 + i * 0.00004,
      low: 0.6479 + i * 0.00004,
      close: Number((0.64805 + i * 0.00004).toFixed(5)),
      volume: 100,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(baseMs + (i + 1) * tf15mMs).toISOString(),
    }));

    vi.spyOn(historicalDataManager, 'getSeriesWindow').mockReturnValue(null);
    vi.spyOn(historicalDataManager, 'loadInitialWindow').mockResolvedValue({
      candles: sec15mBars,
      gaps: [],
      coverage: null,
      hasMoreBefore: true,
      hasMoreAfter: false,
      addedCount: sec15mBars.length,
      evictedCount: 0,
      fetchDurationMs: 4,
      error: null,
    });

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'EXNESS:FOREX:AUDUSD',
        selectedSymbol: 'AUDUSD',
        activeTimeframe: '4h',
        candles: active4hBars,
        isReplayActive: false,
        isReplaySelecting: false,
        isReplayPlaying: false,
        replayFullCandles: [],
        replayCutIndex: 0,
        replayCurrentTicks: [],
        replayTickIndex: 0,
        selectedDrawingId: 'draw-rect-1',
        activeDrawingTool: 'rectangle',
      });
    });

    render(
      <SecondaryChartSlot
        tab={{
          id: 'tab-aud-15m',
          title: 'AUDUSD · 15m',
          instrumentId: 'EXNESS:FOREX:AUDUSD',
          symbol: 'AUDUSD',
          timeframe: '15m',
          chartType: 'candlestick',
        }}
        slotIndex={1}
        isActive={false}
        onSelect={() => {}}
      />,
    );

    // Initially displays the latest 15m close (bar index 95 -> 0.65185)
    const priceEl = await screen.findByTestId('slot-price-1');
    await vi.waitFor(() => {
      expect(priceEl.textContent).toBe(sec15mBars[95].close.toFixed(5));
    });

    // Start Replay & cut at 4h bar index 1 (covers 15m bars 0..31 -> bar 31 close)
    act(() => {
      useAppStore.getState().startReplaySelect();
    });
    expect(useAppStore.getState().selectedDrawingId).toBeNull();
    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');

    act(() => {
      useAppStore.getState().setReplayCutIndex(1);
    });

    // Secondary 15m pane MUST cut immediately to bar 31 (hiding bars 32..95!)
    await vi.waitFor(() => {
      expect(screen.getByTestId('slot-price-1').textContent).toBe(sec15mBars[31].close.toFixed(5));
    });
    expect(screen.getByTestId('slot-live-badge-1')).toHaveAttribute('data-live-state', 'REPLAY');
    expect(screen.queryByTestId('secondary-slot-countdown-1')).toBeNull();

    // Stepping forward 1 x 4h bar (index 2) MUST advance secondary 15m pane to bar 47
    act(() => {
      useAppStore.getState().setReplayCutIndex(2);
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId('slot-price-1').textContent).toBe(sec15mBars[47].close.toFixed(5));
    });

    // Exiting Replay MUST immediately restore full 15m history back to bar 95
    act(() => {
      useAppStore.getState().exitReplay();
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId('slot-price-1').textContent).toBe(sec15mBars[95].close.toFixed(5));
    });
  });

  it('allows resizing Multi-Chart panes smoothly via mouse drag splitters and resetting via double-click or Reset Size button', () => {
    try {
      window.localStorage.removeItem('insiderview_multichart_splits_v1');
    } catch {
      // ignore
    }

    act(() => {
      useAppStore.getState().setMultiChartLayout('2h');
    });

    const { rerender } = render(<ChartViewportSlot />);
    const grid = screen.getByTestId('multi-chart-grid');
    vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 600,
      right: 1000,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const colSplitter = screen.getByTestId('multichart-splitter-col');
    expect(grid.style.gridTemplateColumns).toBe('1fr 1fr');

    // Drag vertical divider from 50% -> 70%
    fireEvent.mouseDown(colSplitter, { clientX: 500, clientY: 300 });
    fireEvent.mouseMove(window, { clientX: 700, clientY: 300 });
    fireEvent.mouseUp(window);

    expect(grid.style.gridTemplateColumns).toBe('70.00fr 30.00fr');
    expect(screen.getByTestId('multichart-reset-sizes')).toBeInTheDocument();

    // Drag past extreme right edge -> safely clamped to 85% / 15%
    fireEvent.mouseDown(colSplitter, { clientX: 700, clientY: 300 });
    fireEvent.mouseMove(window, { clientX: 990, clientY: 300 });
    fireEvent.mouseUp(window);
    expect(grid.style.gridTemplateColumns).toBe('85.00fr 15.00fr');

    // Double-click splitter resets back to default equal tracks
    fireEvent.doubleClick(colSplitter);
    expect(grid.style.gridTemplateColumns).toBe('1fr 1fr');
    expect(screen.queryByTestId('multichart-reset-sizes')).not.toBeInTheDocument();

    // Switch to 4x and verify 4-way center handle resizes BOTH columns and rows simultaneously
    act(() => {
      useAppStore.getState().setMultiChartLayout('4x');
    });
    rerender(<ChartViewportSlot />);

    const grid4x = screen.getByTestId('multi-chart-grid');
    vi.spyOn(grid4x, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 600,
      right: 1000,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const centerHandle = screen.getByTestId('multichart-splitter-both');
    fireEvent.mouseDown(centerHandle, { clientX: 500, clientY: 300 });
    fireEvent.mouseMove(window, { clientX: 650, clientY: 240 });
    fireEvent.mouseUp(window);

    expect(grid4x.style.gridTemplateColumns).toBe('65.00fr 35.00fr');
    expect(grid4x.style.gridTemplateRows).toBe('40.00fr 60.00fr');

    // Reset Size button restores default 50/50 tracks
    fireEvent.click(screen.getByTestId('multichart-reset-sizes'));
    expect(grid4x.style.gridTemplateColumns).toBe('1fr 1fr');
    expect(grid4x.style.gridTemplateRows).toBe('1fr 1fr');
  });

  it('maximizes charting space: no extra Multi-Chart Sync bar strip, sync toggles live in TopToolbar layout menu, and Left/Right rails collapse & expand cleanly', () => {
    try {
      window.localStorage.removeItem('insiderview_left_bar_collapsed_v1');
      window.localStorage.removeItem('insiderview_right_rail_collapsed_v1');
    } catch {
      // ignore
    }

    act(() => {
      useAppStore.getState().setMultiChartLayout('2h');
    });

    // Multi-chart grid has zero extra 26px top sync strip
    const { unmount: unmountGrid } = render(<ChartViewportSlot />);
    expect(screen.queryByTestId('multichart-sync-bar')).not.toBeInTheDocument();
    unmountGrid();

    // Sync controls (Crosshair / Symbol / Timeframe) live cleanly inside TopToolbar's layout menu
    const { unmount: unmountTop } = render(<TopToolbar />);
    fireEvent.click(screen.getByTestId('toolbar-layout-button'));
    expect(screen.getByTestId('multichart-sync-crosshair')).toBeInTheDocument();
    expect(screen.getByTestId('multichart-sync-symbol')).toBeInTheDocument();
    expect(screen.getByTestId('multichart-sync-timeframe')).toBeInTheDocument();
    const prevSymbolSync = useAppStore.getState().multiChartSync.symbol;
    fireEvent.click(screen.getByTestId('multichart-sync-symbol'));
    expect(useAppStore.getState().multiChartSync.symbol).toBe(!prevSymbolSync);
    unmountTop();

    // Left Drawing Bar collapses via button and restores via expand button or Alt+L
    const { unmount: unmountLeft } = render(<LeftDrawingBar />);
    expect(screen.getByTestId('left-drawing-toolbar')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('left-toolbar-collapse-btn'));
    expect(screen.queryByTestId('left-drawing-toolbar')).not.toBeInTheDocument();
    expect(screen.getByTestId('left-toolbar-expand-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('left-toolbar-expand-btn'));
    expect(screen.getByTestId('left-drawing-toolbar')).toBeInTheDocument();
    unmountLeft();

    // Right Rail collapses via button and restores via expand button
    const { unmount: unmountRight } = render(<RightMarketDock />);
    expect(screen.getByTestId('right-vertical-rail')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('right-rail-collapse-btn'));
    expect(screen.queryByTestId('right-vertical-rail')).not.toBeInTheDocument();
    expect(screen.getByTestId('right-rail-expand-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('right-rail-expand-btn'));
    expect(screen.getByTestId('right-vertical-rail')).toBeInTheDocument();
    unmountRight();
  });
});
