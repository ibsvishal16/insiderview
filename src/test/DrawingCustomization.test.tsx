import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { formatVerticalLineBadgeText } from '../components/chart/CandlestickChartWorkspace';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import { backendClient } from '../services/backend-client';
import {
  DEFAULT_INDICATORS,
  DEFAULT_WORKSPACE_LAYOUT,
  useAppStore,
} from '../store/useAppStore';
import type { CanonicalCandle, Instrument } from '../types/market';

const CATALOG: Instrument[] = [
  {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether (Spot)',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    productType: 'SPOT',
    providerSymbol: 'BTCUSDT',
    providerPair: 'B-BTC_USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    quantityPrecision: 5,
    isActive: true,
    feedStatus: 'DISCOVERED_ACTIVE',
  },
];

function makeCandles(count = 40): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  const baseMs = Date.UTC(2026, 9, 10, 0, 0, 0);
  let price = 74000;
  for (let i = 0; i < count; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const open = price;
    const close = price + dir * 25;
    out.push({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: baseMs + i * 3600_000,
      open,
      high: Math.max(open, close) + 15,
      low: Math.min(open, close) - 12,
      close,
      volume: 10 + i,
      isComplete: true,
      source: 'BINANCE_SPOT_REST',
      ingestedAt: new Date(baseMs).toISOString(),
    });
    price = close;
  }
  return out;
}

const TEST_CANDLES = makeCandles(40);

function setupMockBridge() {
  const savedWorkspace: Record<string, unknown> = {};
  window.insiderview = {
    system: {
      getStatus: vi.fn().mockResolvedValue({
        state: 'CONNECTED',
        port: 55100,
        uptimeSeconds: 10,
        database: {
          connected: true,
          path: 'market.sqlite3',
          journalMode: 'wal',
          foreignKeys: true,
          schemaVersion: '3',
          instrumentCount: 1,
        },
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      }),
      getDiagnostics: vi.fn().mockResolvedValue({ status: 'healthy' }),
      onStatusChanged: () => () => {},
    },
    instruments: {
      list: vi.fn().mockResolvedValue({ count: 1, instruments: CATALOG }),
    },
    candles: {
      get: vi.fn().mockResolvedValue({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        count: TEST_CANDLES.length,
        candles: TEST_CANDLES,
        gaps: [],
      }),
    },
    auth: {
      getSession: vi.fn().mockResolvedValue({
        ok: true,
        authenticated: true,
        rememberMe: true,
        user: {
          id: 'user-draw',
          fullName: 'Drawing Trader',
          email: 'draw@insiderview.local',
          termsAcceptedAt: '2026-11-10T18:00:00Z',
          termsVersion: '1.0',
          isActive: true,
          createdAt: '2026-11-10T18:00:00Z',
          updatedAt: '2026-11-10T18:00:00Z',
          lastLoginAt: '2026-11-10T18:00:00Z',
          version: 1,
        },
        workspace: savedWorkspace,
      }),
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn().mockResolvedValue({ ok: true }),
      importLegacyWorkspace: vi.fn(),
    },
    workspace: {
      getAll: vi.fn().mockResolvedValue({ userId: 'user-draw', settings: savedWorkspace }),
      saveKey: vi.fn().mockImplementation(async (req: { key: string; value: unknown }) => {
        savedWorkspace[req.key] = { value: req.value, version: 1, updatedAt: new Date().toISOString() };
        return { ok: true, key: req.key, updatedAt: new Date().toISOString() };
      }),
    },
    windowControls: {
      minimize: vi.fn(),
      toggleMaximize: vi.fn(),
      isMaximized: vi.fn(),
      close: vi.fn(),
    },
  } as unknown as typeof window.insiderview;
  return savedWorkspace;
}

describe('Per-Tool Drawing Customization, Move-From-Any-Point, Floating Bar & Double-Click Settings', () => {
  beforeEach(() => {
    backendClient.invalidateCache();
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    useAppStore.setState({
      connectionState: 'CONNECTED',
      instruments: CATALOG,
      workspaceLayout: { ...DEFAULT_WORKSPACE_LAYOUT },
      indicators: DEFAULT_INDICATORS.map((i) => ({ ...i, params: { ...i.params } })),
      drawings: [],
      drawingToolDefaults: {},
      drawingTemplates: [],
      selectedDrawingId: null,
      editingDrawingId: null,
      chartSettings: { ...DEFAULT_CHART_SETTINGS },
    });
  });

  it('shows floating quick toolbar on single-click, opens tool modal on double-click, moves from any point, and honors lock', async () => {
    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    const t0 = Math.floor(TEST_CANDLES[5].openTimeMs / 1000);
    const t1 = Math.floor(TEST_CANDLES[15].openTimeMs / 1000);

    act(() => {
      useAppStore.getState().addDrawing({
        id: 'drw-trend-1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'trendline',
        points: [
          { timeSec: t0, price: 74010 },
          { timeSec: t1, price: 74060 },
        ],
        color: '#2962FF',
        createdAtMs: Date.now(),
      });
      useAppStore.getState().setSelectedDrawingId(null);
    });

    const wrapper = screen.getByTestId('chart-drawings-svg').parentElement!;
    Object.defineProperty(wrapper, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }),
    });

    // Single-click selects the drawing & displays the floating quick toolbar
    const shapeEl = await waitFor(() => screen.getByTestId('drawing-shape-drw-trend-1'));
    fireEvent.mouseDown(shapeEl, { button: 0, clientX: 250, clientY: 220 });
    expect(useAppStore.getState().selectedDrawingId).toBe('drw-trend-1');

    // Finish click cycle cleanly so dragMove ends before quick toolbar renders
    fireEvent.mouseUp(window, { clientX: 250, clientY: 220 });
    expect(screen.getByTestId('drawing-quick-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('dqt-tool-label')).toHaveTextContent('Trend Line');

    // Change thickness & style via floating toolbar
    fireEvent.click(screen.getByTestId('dqt-line-style-btn'));
    fireEvent.click(screen.getByTestId('dqt-width-4'));
    fireEvent.click(screen.getByTestId('dqt-dash-dashed'));
    expect(useAppStore.getState().drawings[0].lineWidth).toBe(4);
    expect(useAppStore.getState().drawings[0].lineStyle).toBe('dashed');

    // Move drawing from its body (not an anchor handle): drag mouse 40px right, 25px down
    const beforePts = useAppStore.getState().drawings[0].points.map((p) => ({ ...p }));
    fireEvent.mouseDown(shapeEl, { button: 0, clientX: 260, clientY: 220 });
    fireEvent.mouseMove(window, { clientX: 300, clientY: 245 });
    fireEvent.mouseUp(window, { clientX: 300, clientY: 245 });

    const afterPts = useAppStore.getState().drawings[0].points;
    const dt0 = afterPts[0].timeSec - beforePts[0].timeSec;
    const dt1 = afterPts[1].timeSec - beforePts[1].timeSec;
    const dp0 = afterPts[0].price - beforePts[0].price;
    const dp1 = afterPts[1].price - beforePts[1].price;
    // Both points must translate identically!
    expect(dt0).not.toBe(0);
    expect(dt1).toBe(dt0);
    expect(Math.abs(dp1 - dp0)).toBeLessThan(1e-6);

    // Lock the drawing via quick toolbar -> dragging must no longer move it, delete must be disabled
    fireEvent.click(screen.getByTestId('drawing-quick-lock'));
    expect(useAppStore.getState().drawings[0].locked).toBe(true);
    expect(screen.getByTestId('drawing-quick-delete')).toBeDisabled();
    const lockedPts = useAppStore.getState().drawings[0].points.map((p) => ({ ...p }));
    fireEvent.mouseDown(shapeEl, { button: 0, clientX: 260, clientY: 220 });
    fireEvent.mouseMove(window, { clientX: 340, clientY: 270 });
    fireEvent.mouseUp(window, { clientX: 340, clientY: 270 });
    expect(useAppStore.getState().drawings[0].points).toEqual(lockedPts);

    // Double-click opens the Tool Customization modal (and NEVER deletes the drawing!)
    fireEvent.doubleClick(shapeEl);
    expect(useAppStore.getState().drawings).toHaveLength(1);
    expect(await screen.findByTestId('drawing-tool-settings-modal')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Trend Line');

    unmount();
  });

  it('maintains separate per-tool defaults & templates, edits Shape & View timeframe visibility, and supports Cancel vs Apply', async () => {
    const savedWorkspace = setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    const t0 = Math.floor(TEST_CANDLES[10].openTimeMs / 1000);
    act(() => {
      useAppStore.getState().addDrawing({
        id: 'drw-hline-1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'hline',
        points: [{ timeSec: t0, price: 74000 }],
        color: '#2962FF',
        createdAtMs: Date.now(),
      });
    });

    const hShape = await waitFor(() => screen.getByTestId('drawing-shape-drw-hline-1'));
    fireEvent.doubleClick(hShape);
    expect(screen.getByTestId('drawing-tool-settings-modal')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Horizontal Line');

    // Appearance tab: change line color, width, show label, text, show interval -> Cancel reverts!
    fireEvent.click(screen.getByTestId('drawing-appearance-stroke-color'));
    fireEvent.change(screen.getByTestId('drawing-appearance-stroke-color-hex'), { target: { value: '#FF9800' } });
    fireEvent.click(screen.getByTestId('drawing-appearance-stroke-color-apply'));
    fireEvent.change(screen.getByTestId('drawing-appearance-line-width'), { target: { value: '3' } });
    expect(useAppStore.getState().drawings[0].color).toBe('#FF9800');
    fireEvent.click(screen.getByTestId('drawing-settings-cancel-btn'));
    expect(useAppStore.getState().drawings[0].color).toBe('#2962FF');

    // Reopen -> customize Horizontal Line, enable text + Save as Default + Template + Shape + View
    fireEvent.doubleClick(screen.getByTestId('drawing-shape-drw-hline-1'));
    fireEvent.click(screen.getByTestId('drawing-appearance-stroke-color'));
    fireEvent.change(screen.getByTestId('drawing-appearance-stroke-color-hex'), { target: { value: '#FF9800' } });
    fireEvent.click(screen.getByTestId('drawing-appearance-stroke-color-apply'));
    fireEvent.click(screen.getByTestId('drawing-appearance-show-text'));
    fireEvent.change(screen.getByTestId('drawing-appearance-text-input'), { target: { value: 'Key Support' } });
    fireEvent.click(screen.getByTestId('drawing-save-default-btn'));
    expect(useAppStore.getState().drawingToolDefaults.hline?.color).toBe('#FF9800');
    expect(useAppStore.getState().drawingToolDefaults.trendline).toBeUndefined();

    // Save hline-specific template
    fireEvent.click(screen.getByTestId('drawing-template-btn'));
    fireEvent.change(screen.getByTestId('drawing-template-save-input'), { target: { value: 'Orange Support' } });
    fireEvent.click(screen.getByTestId('drawing-template-save-btn'));
    expect(useAppStore.getState().drawingTemplates[0].tool).toBe('hline');

    // Shape tab -> adjust Price to 74123.5
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    fireEvent.change(screen.getByTestId('drawing-shape-p0-price'), { target: { value: '74123.5' } });
    expect(useAppStore.getState().drawings[0].points[0].price).toBe(74123.5);

    // View tab -> disable Minutes so hline hides on 15m while remaining visible on 1h
    fireEvent.click(screen.getByTestId('drawing-settings-tab-view'));
    fireEvent.click(screen.getByTestId('drawing-view-enable-minutes'));
    fireEvent.click(screen.getByTestId('drawing-settings-apply-btn'));

    expect(screen.getByTestId('drawing-shape-drw-hline-1')).toBeInTheDocument();
    act(() => {
      useAppStore.getState().setActiveTimeframe('15m');
    });
    expect(screen.queryByTestId('drawing-shape-drw-hline-1')).not.toBeInTheDocument();
    act(() => {
      useAppStore.getState().setActiveTimeframe('1h');
    });
    expect(screen.getByTestId('drawing-shape-drw-hline-1')).toBeInTheDocument();

    // Create a second Horizontal Line via toolbar -> inherits hline default (#FF9800), NOT trendline!
    fireEvent.click(screen.getByTestId('drawing-tool-lines-trigger'));
    fireEvent.click(screen.getByTestId('drawing-line-option-hline'));
    fireEvent.mouseDown(screen.getByTestId('chart-drawings-svg'), { button: 0, clientX: 300, clientY: 200 });
    const secondHline = useAppStore.getState().drawings[1];
    expect(secondHline.tool).toBe('hline');
    expect(secondHline.color).toBe('#FF9800');
    expect(secondHline.text).toBe('Key Support');

    await waitFor(() => {
      const persisted = savedWorkspace.chart_drawings as { value?: { templates?: unknown[]; toolDefaults?: Record<string, unknown> } } | undefined;
      expect(persisted?.value?.toolDefaults?.hline).toBeDefined();
      expect(persisted?.value?.templates).toHaveLength(1);
    });

    unmount();
  });

  it('renders rich Price Range (measure) with center arrow, pill badge, Info card, 3 color swatches, and settings modal controls', async () => {
    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    const t0 = Math.floor(TEST_CANDLES[4].openTimeMs / 1000);
    const t1 = Math.floor(TEST_CANDLES[16].openTimeMs / 1000);
    act(() => {
      useAppStore.getState().addDrawing({
        id: 'drw-pr-1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'measure',
        points: [
          { timeSec: t0, price: 74200 },
          { timeSec: t1, price: 73950 },
        ],
        color: '#2962FF',
        createdAtMs: Date.now(),
      });
    });

    const shape = await waitFor(() => screen.getByTestId('drawing-shape-drw-pr-1'));
    expect(screen.getByTestId('measure-info-drw-pr-1')).toHaveTextContent(/bars/);
    expect(screen.getByTestId('measure-info-drw-pr-1')).toHaveTextContent(/Angle:/);

    expect(screen.getByTestId('drawing-quick-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('dqt-tool-label')).toHaveTextContent('Price Range');
    expect(screen.getByTestId('dqt-stroke-color')).toBeInTheDocument();
    expect(screen.getByTestId('dqt-fill-color')).toBeInTheDocument();
    expect(screen.getByTestId('dqt-text-bg-color')).toBeInTheDocument();

    fireEvent.doubleClick(shape);
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Price Range');
    expect(screen.getByTestId('drawing-appearance-text-bg-color')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-option-extend-left')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-option-extend-right')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-option-stats')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-option-price-label')).toBeInTheDocument();

    // Toggle Information off -> info card disappears
    fireEvent.click(screen.getByTestId('drawing-option-stats'));
    expect(screen.queryByTestId('measure-info-drw-pr-1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('drawing-settings-apply-btn'));

    unmount();
  });

  it('renders pips on Price Range (measure) tool for Exness / Forex instruments', async () => {
    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    const t0 = Math.floor(TEST_CANDLES[4].openTimeMs / 1000);
    const t1 = Math.floor(TEST_CANDLES[16].openTimeMs / 1000);
    const audCadInstrument = {
      id: 'EXNESS:FOREX:AUDCAD',
      symbol: 'AUDCAD',
      displayName: 'Australian Dollar / Canadian Dollar',
      assetCategory: 'FOREX' as const,
      baseCurrency: 'AUD',
      quoteCurrency: 'CAD',
      dataProvider: 'EXNESS_API',
      pipSize: 0.0001,
      pricePrecision: 5,
      isActive: true,
      feedStatus: 'CONNECTED',
    };

    act(() => {
      const currentInsts = useAppStore.getState().instruments;
      useAppStore.setState({
        instruments: [...currentInsts, audCadInstrument],
        selectedExchange: 'EXNESS_API',
        selectedInstrumentId: 'EXNESS:FOREX:AUDCAD',
        selectedSymbol: 'AUDCAD',
      });
      useAppStore.getState().addDrawing({
        id: 'drw-pr-exness',
        instrumentId: 'EXNESS:FOREX:AUDCAD',
        tool: 'measure',
        points: [
          { timeSec: t0, price: 0.96200 },
          { timeSec: t1, price: 0.97041 },
        ],
        color: '#2962FF',
        createdAtMs: Date.now(),
      });
    });

    const shape = await waitFor(() => screen.getByTestId('drawing-shape-drw-pr-exness'));
    expect(shape).toHaveTextContent(/pips/);
    expect(shape).toHaveTextContent(/\+84\.1 pips/);
    expect(screen.getByTestId('measure-info-drw-pr-exness')).toHaveTextContent(/\+84\.1 pips/);

    unmount();
  });

  it('supports Rectangle & Path tools with multi-handle resize, move from any position, and full customization settings', async () => {
    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    const wrapper = screen.getByTestId('chart-drawings-svg').parentElement!;
    Object.defineProperty(wrapper, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }),
    });

    // 1. Add Rectangle and verify move + corner/edge resize + appearance options
    const t0 = Math.floor(TEST_CANDLES[5].openTimeMs / 1000);
    const t1 = Math.floor(TEST_CANDLES[15].openTimeMs / 1000);
    act(() => {
      useAppStore.getState().addDrawing({
        id: 'drw-rect-1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'rectangle',
        points: [
          { timeSec: t0, price: 74060 },
          { timeSec: t1, price: 73980 },
        ],
        color: '#9C27B0',
        createdAtMs: Date.now(),
      });
    });

    const rectShape = await waitFor(() => screen.getByTestId('drawing-shape-drw-rect-1'));
    expect(screen.getByTestId('dqt-tool-label')).toHaveTextContent('Rectangle');
    // All 8 resize handles should render when selected
    expect(screen.getByTestId('drawing-resize-drw-rect-1-nw')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-resize-drw-rect-1-se')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-resize-drw-rect-1-e')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-resize-drw-rect-1-n')).toBeInTheDocument();

    // Drag East edge handle -> only maxT/width resizes while minT & prices stay anchored!
    const rectBeforeResize = useAppStore.getState().drawings[0].points.map((p) => ({ ...p }));
    fireEvent.mouseDown(screen.getByTestId('drawing-resize-drw-rect-1-e'), { button: 0, clientX: 500, clientY: 250 });
    fireEvent.mouseMove(window, { clientX: 620, clientY: 250 });
    fireEvent.mouseUp(window, { clientX: 620, clientY: 250 });
    const rectAfterResize = useAppStore.getState().drawings[0].points;
    expect(rectAfterResize[0].timeSec).toBe(rectBeforeResize[0].timeSec);
    expect(rectAfterResize[1].timeSec).not.toBe(rectBeforeResize[1].timeSec);
    expect(rectAfterResize[0].price).toBe(rectBeforeResize[0].price);

    // Move rectangle from any point inside its body -> shifts both points identically
    const rectBeforeMove = useAppStore.getState().drawings[0].points.map((p) => ({ ...p }));
    fireEvent.mouseDown(rectShape, { button: 0, clientX: 350, clientY: 250 });
    fireEvent.mouseMove(window, { clientX: 390, clientY: 280 });
    fireEvent.mouseUp(window, { clientX: 390, clientY: 280 });
    const rectAfterMove = useAppStore.getState().drawings[0].points;
    expect(rectAfterMove[1].timeSec - rectBeforeMove[1].timeSec).toBe(
      rectAfterMove[0].timeSec - rectBeforeMove[0].timeSec,
    );

    // Double-click Rectangle -> check Extend All & Show Middle Line toggles
    fireEvent.doubleClick(rectShape);
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Rectangle');
    fireEvent.click(screen.getByTestId('drawing-option-extend-all'));
    fireEvent.click(screen.getByTestId('drawing-option-middle-line'));
    expect(useAppStore.getState().drawings[0].extendAll).toBe(true);
    expect(useAppStore.getState().drawings[0].showMiddleLine).toBe(true);
    fireEvent.click(screen.getByTestId('drawing-settings-apply-btn'));

    // 2. Create multi-point Path via Trade Position flyout clicks + Enter finish -> resize vertex + move segment + settings
    fireEvent.click(screen.getByTestId('drawing-tool-pos-trigger'));
    fireEvent.click(screen.getByTestId('drawing-pos-option-path'));
    const svg = screen.getByTestId('chart-drawings-svg');
    fireEvent.mouseDown(svg, { button: 0, clientX: 200, clientY: 300 });
    fireEvent.mouseDown(svg, { button: 0, clientX: 280, clientY: 200 });
    fireEvent.mouseDown(svg, { button: 0, clientX: 360, clientY: 260 });
    fireEvent.keyDown(window, { key: 'Enter' });

    const pathDrawing = useAppStore.getState().drawings[1];
    expect(pathDrawing.tool).toBe('path');
    expect(pathDrawing.points).toHaveLength(3);
    // Drawing tool & newly drawn shape auto-deselect cleanly upon completion
    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');
    expect(useAppStore.getState().selectedDrawingId).toBeNull();
    // Click Path shape to select and open quick toolbar + anchor handles
    fireEvent.mouseDown(screen.getByTestId(`drawing-shape-${pathDrawing.id}`), { button: 0, clientX: 280, clientY: 200 });
    fireEvent.mouseUp(window, { clientX: 280, clientY: 200 });
    expect(screen.getByTestId('dqt-tool-label')).toHaveTextContent('Path');

    // Reshape middle vertex independently via handle
    const midBefore = { ...pathDrawing.points[1] };
    fireEvent.mouseDown(screen.getByTestId(`drawing-anchor-${pathDrawing.id}-1`), {
      button: 0,
      clientX: 280,
      clientY: 200,
    });
    fireEvent.mouseMove(window, { clientX: 300, clientY: 170 });
    fireEvent.mouseUp(window, { clientX: 300, clientY: 170 });
    expect(useAppStore.getState().drawings[1].points[1]).not.toEqual(midBefore);
    expect(useAppStore.getState().drawings[1].points[0]).toEqual(pathDrawing.points[0]);

    // Double-click Path -> Arrow Start/End & Shape lists all 3 vertices
    const pathEl = screen.getByTestId(`drawing-shape-${pathDrawing.id}`);
    fireEvent.doubleClick(pathEl);
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Path');
    fireEvent.click(screen.getByTestId('drawing-option-arrow-start'));
    expect(useAppStore.getState().drawings[1].arrowStart).toBe(true);
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    expect(screen.getByTestId('drawing-shape-p2-price')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('drawing-settings-apply-btn'));

    unmount();
  });

  it('adds Horizontal Ray and Date Range tools with customization settings, resizing, and universal keyboard Delete', async () => {
    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    const svg = screen.getByTestId('chart-drawings-svg');
    const wrapper = svg.parentElement!;
    Object.defineProperty(wrapper, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }),
    });

    // 1. Place Horizontal Ray via Lines flyout -> 1 click
    fireEvent.click(screen.getByTestId('drawing-tool-lines-trigger'));
    fireEvent.click(screen.getByTestId('drawing-line-option-hray'));
    expect(useAppStore.getState().activeDrawingTool).toBe('hray');

    fireEvent.mouseDown(svg, { button: 0, clientX: 200, clientY: 250 });
    expect(useAppStore.getState().drawings).toHaveLength(1);
    const hray = useAppStore.getState().drawings[0];
    expect(hray.tool).toBe('hray');
    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');
    expect(useAppStore.getState().selectedDrawingId).toBeNull();
    fireEvent.mouseDown(screen.getByTestId(`drawing-shape-${hray.id}`), { button: 0, clientX: 250, clientY: 250 });
    fireEvent.mouseUp(window, { clientX: 250, clientY: 250 });
    expect(screen.getByTestId('dqt-tool-label')).toHaveTextContent('Horizontal Ray');

    // Move hray from anywhere along its shape
    const hrayBefore = { ...hray.points[0] };
    const hrayShape = screen.getByTestId(`drawing-shape-${hray.id}`);
    fireEvent.mouseDown(hrayShape, { button: 0, clientX: 350, clientY: 250 });
    fireEvent.mouseMove(window, { clientX: 390, clientY: 210 });
    fireEvent.mouseUp(window, { clientX: 390, clientY: 210 });
    expect(useAppStore.getState().drawings[0].points[0].price).not.toBe(hrayBefore.price);
    expect(useAppStore.getState().drawings[0].points[0].timeSec).not.toBe(hrayBefore.timeSec);

    // Double-click Horizontal Ray -> change Type to Full Horizontal (BOTH)
    fireEvent.doubleClick(screen.getByTestId(`drawing-shape-${hray.id}`));
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Horizontal Ray');
    const typeSelect = screen.getByTestId('drawing-option-hray-type') as HTMLSelectElement;
    fireEvent.change(typeSelect, { target: { value: 'BOTH' } });
    expect(useAppStore.getState().drawings[0].extendLeft).toBe(true);
    expect(useAppStore.getState().drawings[0].extendRight).toBe(true);
    fireEvent.click(screen.getByTestId('drawing-settings-apply-btn'));

    // 2. Place Date Range via left drawing bar Trade Position flyout -> 2 clicks
    fireEvent.click(screen.getByTestId('drawing-tool-pos-trigger'));
    fireEvent.click(screen.getByTestId('drawing-pos-option-dateRange'));
    expect(useAppStore.getState().activeDrawingTool).toBe('dateRange');

    fireEvent.mouseDown(svg, { button: 0, clientX: 160, clientY: 180 });
    fireEvent.mouseDown(svg, { button: 0, clientX: 380, clientY: 320 });
    expect(useAppStore.getState().drawings).toHaveLength(2);
    const dr = useAppStore.getState().drawings[1];
    expect(dr.tool).toBe('dateRange');
    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');
    expect(useAppStore.getState().selectedDrawingId).toBeNull();
    fireEvent.mouseDown(screen.getByTestId(`drawing-shape-${dr.id}`), { button: 0, clientX: 260, clientY: 250 });
    fireEvent.mouseUp(window, { clientX: 260, clientY: 250 });
    expect(screen.getByTestId('dqt-tool-label')).toHaveTextContent('Date Range');
    expect(screen.getByTestId(`daterange-stats-${dr.id}`)).toBeInTheDocument();

    // Verify 8-handle resize works on Date Range
    const drBeforeP1 = { ...dr.points[1] };
    fireEvent.mouseDown(screen.getByTestId(`drawing-resize-${dr.id}-se`), {
      button: 0,
      clientX: 380,
      clientY: 320,
    });
    fireEvent.mouseMove(window, { clientX: 430, clientY: 360 });
    fireEvent.mouseUp(window, { clientX: 430, clientY: 360 });
    expect(useAppStore.getState().drawings[1].points[1]).not.toEqual(drBeforeP1);

    // Double-click Date Range -> toggle Extend Top
    fireEvent.doubleClick(screen.getByTestId(`drawing-shape-${dr.id}`));
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Date Range');
    fireEvent.click(screen.getByTestId('drawing-option-extend-top'));
    expect(useAppStore.getState().drawings[1].extendTop).toBe(true);
    fireEvent.click(screen.getByTestId('drawing-settings-apply-btn'));

    // 3. Universal Keyboard Delete: click drawing -> press Delete -> removes from chart
    fireEvent.mouseDown(screen.getByTestId(`drawing-shape-${dr.id}`), {
      button: 0,
      clientX: 250,
      clientY: 250,
    });
    expect(useAppStore.getState().selectedDrawingId).toBe(dr.id);
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(useAppStore.getState().drawings).toHaveLength(1);
    expect(useAppStore.getState().drawings[0].id).toBe(hray.id);

    // Click remaining Horizontal Ray -> press Backspace -> deletes it too
    fireEvent.mouseDown(screen.getByTestId(`drawing-shape-${hray.id}`), {
      button: 0,
      clientX: 390,
      clientY: 210,
    });
    fireEvent.keyDown(window, { key: 'Backspace' });
    expect(useAppStore.getState().drawings).toHaveLength(0);

    unmount();
  });

  it('adds Long Position & Short Position tools with P&L math, Flip toggle, resize handles, settings, and Delete', async () => {
    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    const svg = screen.getByTestId('chart-drawings-svg');
    const wrapper = svg.parentElement!;
    Object.defineProperty(wrapper, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }),
    });

    // Select Long Position -> 1-click placement initializes 3 points [entry, target, stop]
    fireEvent.click(screen.getByTestId('drawing-tool-longPosition'));
    expect(useAppStore.getState().activeDrawingTool).toBe('longPosition');

    fireEvent.mouseDown(svg, { button: 0, clientX: 240, clientY: 260 });
    expect(useAppStore.getState().drawings).toHaveLength(1);
    const pos = useAppStore.getState().drawings[0];
    expect(pos.tool).toBe('longPosition');
    expect(pos.points).toHaveLength(3);
    expect(pos.points[1].price).toBeGreaterThan(pos.points[0].price);
    expect(pos.points[2].price).toBeLessThan(pos.points[0].price);
    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');
    expect(useAppStore.getState().selectedDrawingId).toBeNull();

    // Select placed Long Position by clicking its shape -> reveals Target, Stop, Entry pills & Quick Toolbar
    fireEvent.mouseDown(screen.getByTestId(`drawing-shape-${pos.id}`), { button: 0, clientX: 250, clientY: 250 });
    fireEvent.mouseUp(window, { clientX: 250, clientY: 250 });
    expect(useAppStore.getState().selectedDrawingId).toBe(pos.id);

    // Verify Target, Stop, and Entry/Risk/Return solid-background pills render while selected
    const targetPill = screen.getByTestId(`position-target-pill-${pos.id}`);
    const stopPill = screen.getByTestId(`position-stop-pill-${pos.id}`);
    const entryPill = screen.getByTestId(`position-entry-pill-${pos.id}`);
    expect(targetPill).toHaveTextContent('Target:');
    expect(stopPill).toHaveTextContent('Stop:');
    expect(entryPill).toHaveTextContent('Risk/Return:');
    expect(targetPill.querySelector('rect')?.getAttribute('fill')).toBe('#089981');
    expect(stopPill.querySelector('rect')?.getAttribute('fill')).toBe('#F23645');
    expect(entryPill.querySelector('rect')).not.toBeNull();
    expect(screen.getByTestId('dqt-tool-label')).toHaveTextContent('Long Position');

    // Clicking empty chart hides SL/TP/Entry pills immediately (TradingView clean view)
    fireEvent.mouseDown(wrapper, { button: 0, clientX: 50, clientY: 50 });
    expect(useAppStore.getState().selectedDrawingId).toBeNull();
    expect(screen.queryByTestId(`position-target-pill-${pos.id}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId(`position-stop-pill-${pos.id}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId(`position-entry-pill-${pos.id}`)).not.toBeInTheDocument();

    // Hovering mouse over the position box reveals all 3 colored pills; mouse leave hides them again
    fireEvent.mouseEnter(screen.getByTestId(`drawing-shape-${pos.id}`));
    expect(screen.getByTestId(`position-target-pill-${pos.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`position-stop-pill-${pos.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`position-entry-pill-${pos.id}`)).toBeInTheDocument();
    fireEvent.mouseLeave(screen.getByTestId(`drawing-shape-${pos.id}`));
    expect(screen.queryByTestId(`position-target-pill-${pos.id}`)).not.toBeInTheDocument();

    // Re-select position box for Flip / Resize / Settings assertions
    fireEvent.mouseDown(screen.getByTestId(`drawing-shape-${pos.id}`), { button: 0, clientX: 250, clientY: 250 });
    fireEvent.mouseUp(window, { clientX: 250, clientY: 250 });
    expect(useAppStore.getState().selectedDrawingId).toBe(pos.id);

    // Flip Long <-> Short via Quick Toolbar button
    fireEvent.click(screen.getByTestId('drawing-quick-flip'));
    const flipped = useAppStore.getState().drawings[0];
    expect(flipped.tool).toBe('shortPosition');
    expect(flipped.points[1].price).toBeLessThan(flipped.points[0].price);
    expect(flipped.points[2].price).toBeGreaterThan(flipped.points[0].price);
    expect(screen.getByTestId('dqt-tool-label')).toHaveTextContent('Short Position');

    // Resize Target handle independently + resize right-edge width handle
    const targetBefore = flipped.points[1].price;
    fireEvent.mouseDown(screen.getByTestId(`drawing-anchor-${flipped.id}-1`), {
      button: 0,
      clientX: 240,
      clientY: 290,
    });
    fireEvent.mouseMove(window, { clientX: 240, clientY: 360 });
    fireEvent.mouseUp(window, { clientX: 240, clientY: 360 });
    expect(useAppStore.getState().drawings[0].points[1].price).not.toBe(targetBefore);

    const endTimeBefore = useAppStore.getState().drawings[0].points[1].timeSec;
    fireEvent.mouseDown(screen.getByTestId(`drawing-anchor-${flipped.id}-width`), {
      button: 0,
      clientX: 340,
      clientY: 260,
    });
    fireEvent.mouseMove(window, { clientX: 460, clientY: 260 });
    fireEvent.mouseUp(window, { clientX: 460, clientY: 260 });
    expect(useAppStore.getState().drawings[0].points[1].timeSec).toBeGreaterThan(endTimeBefore);
    expect(useAppStore.getState().drawings[0].points[2].timeSec).toBe(
      useAppStore.getState().drawings[0].points[1].timeSec,
    );

    // Double-click Position -> update Account Size & Risk, check Shape tab coordinates
    fireEvent.doubleClick(screen.getByTestId(`drawing-shape-${flipped.id}`));
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Short Position');
    fireEvent.change(screen.getByTestId('drawing-pos-account-size'), { target: { value: '2000' } });
    fireEvent.change(screen.getByTestId('drawing-pos-risk'), { target: { value: '0.5' } });
    expect(useAppStore.getState().drawings[0].accountSize).toBe(2000);
    expect(useAppStore.getState().drawings[0].riskValue).toBe(0.5);

    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    expect(screen.getByTestId('drawing-shape-p1-price')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-shape-p2-price')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('drawing-settings-apply-btn'));

    // Locked drawing cannot be deleted by Delete key; unlocked can!
    act(() => {
      useAppStore.getState().updateDrawingObject(flipped.id, { locked: true });
    });
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(useAppStore.getState().drawings).toHaveLength(1);

    act(() => {
      useAppStore.getState().updateDrawingObject(flipped.id, { locked: false });
    });
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(useAppStore.getState().drawings).toHaveLength(0);

    // Can also launch Short Position, Price Range, and Date Range directly from the Position flyout
    fireEvent.click(screen.getByTestId('drawing-tool-pos-trigger'));
    expect(screen.getByTestId('drawing-pos-option-longPosition')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-pos-option-shortPosition')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-pos-option-measure')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-pos-option-dateRange')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-pos-option-path')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('drawing-pos-option-shortPosition'));
    expect(useAppStore.getState().activeDrawingTool).toBe('shortPosition');

    unmount();
  });

  it('adds Fibonacci Retracement tool with 24 customizable level rows, Options, Text Format, Resize & Delete', async () => {
    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    const svg = screen.getByTestId('chart-drawings-svg');
    const wrapper = svg.parentElement!;
    Object.defineProperty(wrapper, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }),
    });

    // Click Fibonacci Retracement tool -> 2-click placement
    fireEvent.click(screen.getByTestId('drawing-tool-fibRetracement'));
    expect(useAppStore.getState().activeDrawingTool).toBe('fibRetracement');

    fireEvent.mouseDown(svg, { button: 0, clientX: 180, clientY: 160 });
    fireEvent.mouseDown(svg, { button: 0, clientX: 460, clientY: 360 });
    expect(useAppStore.getState().drawings).toHaveLength(1);
    const fib = useAppStore.getState().drawings[0];
    expect(fib.tool).toBe('fibRetracement');
    expect(fib.points).toHaveLength(2);
    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');
    expect(useAppStore.getState().selectedDrawingId).toBeNull();
    fireEvent.mouseDown(screen.getByTestId(`drawing-shape-${fib.id}`), { button: 0, clientX: 300, clientY: 250 });
    fireEvent.mouseUp(window, { clientX: 300, clientY: 250 });
    expect(screen.getByTestId('dqt-tool-label')).toHaveTextContent('Fibonacci Retracement');

    // Verify default enabled Fib levels (0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236) render
    expect(screen.getByTestId(`fib-level-${fib.id}-fib-0`)).toBeInTheDocument();
    expect(screen.getByTestId(`fib-level-${fib.id}-fib-0.618`)).toHaveTextContent('61.800%');
    expect(screen.getByTestId(`fib-level-${fib.id}-fib-1.618`)).toBeInTheDocument();
    expect(screen.queryByTestId(`fib-level-${fib.id}-fib-1.272`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`fib-band-${fib.id}-fib-0.618`)).toBeInTheDocument();

    // Move Fib from anywhere inside its area + resize SE handle
    const fibBeforeMove = useAppStore.getState().drawings[0].points.map((p) => ({ ...p }));
    const fibShape = screen.getByTestId(`drawing-shape-${fib.id}`);
    fireEvent.mouseDown(fibShape, { button: 0, clientX: 300, clientY: 250 });
    fireEvent.mouseMove(window, { clientX: 340, clientY: 270 });
    fireEvent.mouseUp(window, { clientX: 340, clientY: 270 });
    expect(useAppStore.getState().drawings[0].points[0]).not.toEqual(fibBeforeMove[0]);

    const fibBeforeResize = useAppStore.getState().drawings[0].points[1].price;
    fireEvent.mouseDown(screen.getByTestId(`drawing-anchor-${fib.id}-1`), {
      button: 0,
      clientX: 460,
      clientY: 360,
    });
    fireEvent.mouseMove(window, { clientX: 500, clientY: 410 });
    fireEvent.mouseUp(window, { clientX: 500, clientY: 410 });
    expect(useAppStore.getState().drawings[0].points[1].price).not.toBe(fibBeforeResize);

    // Double-click Fib -> toggle hidden row 1.272 ON, Percent OFF, Reverse ON, Information ON
    fireEvent.doubleClick(screen.getByTestId(`drawing-shape-${fib.id}`));
    expect(screen.getByTestId('drawing-settings-title')).toHaveTextContent('Fibonacci Retracement');
    fireEvent.click(screen.getByTestId('fib-row-toggle-fib-1.272'));
    expect(screen.getByTestId(`fib-level-${fib.id}-fib-1.272`)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('drawing-fib-show-percent'));
    expect(screen.getByTestId(`fib-level-${fib.id}-fib-0.618`)).toHaveTextContent('0.618');

    fireEvent.click(screen.getByTestId('drawing-fib-reverse'));
    expect(useAppStore.getState().drawings[0].fibReverse).toBe(true);

    fireEvent.click(screen.getByTestId('drawing-option-stats'));
    expect(screen.getByTestId(`fib-stats-${fib.id}`)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    expect(screen.getByTestId('drawing-shape-p0-bar')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-shape-p1-price')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('drawing-settings-apply-btn'));

    // Click + Delete key removes Fibonacci Retracement
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(useAppStore.getState().drawings).toHaveLength(0);

    unmount();
  });

  it('shows favorited tools in a draggable floating bar on the chart instead of inside the left toolbar', async () => {
    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    // Left toolbar must NOT render the inline favorites strip
    expect(screen.queryByTestId('drawing-favorites-strip')).not.toBeInTheDocument();

    // Chart canvas renders the floating favorites bar
    const floatingBar = screen.getByTestId('chart-favorites-floating-bar');
    expect(floatingBar).toBeInTheDocument();
    expect(screen.getByTestId('left-drawing-toolbar').contains(floatingBar)).toBe(false);

    // Star Horizontal Ray & Fibonacci Retracement -> appear inside the chart floating bar
    fireEvent.click(screen.getByTestId('drawing-tool-lines-trigger'));
    fireEvent.click(screen.getByTestId('drawing-line-fav-hray'));
    fireEvent.click(screen.getByTestId('drawing-tool-fav-fibRetracement'));

    const favHraySvg = screen.getByTestId('drawing-fav-quick-hray').querySelector('svg');
    expect(favHraySvg?.getAttribute('width')).toBe('22');
    expect(favHraySvg?.getAttribute('stroke-width')).toBe('1.25');
    expect(screen.getByTestId('drawing-fav-quick-fibRetracement')).toBeInTheDocument();

    // Clicking a tool inside the chart floating bar activates it
    fireEvent.click(screen.getByTestId('drawing-fav-quick-hray'));
    expect(useAppStore.getState().activeDrawingTool).toBe('hray');

    // Drag the floating favorites bar on the chart
    fireEvent.mouseDown(screen.getByTestId('chart-favorites-drag-grip'), {
      button: 0,
      clientX: 400,
      clientY: 40,
    });
    fireEvent.mouseMove(window, { clientX: 460, clientY: 85 });
    fireEvent.mouseUp(window, { clientX: 460, clientY: 85 });
    expect(floatingBar.style.left).not.toBe('');

    // Closing via X hides the floating bar; clicking Heart toggle on LeftDrawingBar brings it back
    fireEvent.click(screen.getByTestId('chart-favorites-close-btn'));
    expect(screen.queryByTestId('chart-favorites-floating-bar')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('drawing-toggle-favorites-bar'));
    expect(screen.getByTestId('chart-favorites-floating-bar')).toBeInTheDocument();

    unmount();
  });

  it('adds Volume Candles chart type with volume-scaled fill opacity and custom chart type icons', async () => {
    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    // Favorite chart type chip in header shows ONLY the icon (no text) with larger candle/style icon
    const favCandleChip = screen.getByTestId('chart-type-btn-candlestick');
    expect(favCandleChip.textContent?.trim()).toBe('');
    expect(favCandleChip.querySelector('svg')).not.toBeNull();
    expect(favCandleChip.querySelector('svg')?.getAttribute('width')).toBe('26');

    // Open Chart Types dropdown and verify Volume Candles + custom SVG icons
    fireEvent.click(screen.getByTestId('chart-type-dropdown-btn'));
    const volOpt = screen.getByTestId('chart-type-menu-option-volume-candles');
    expect(volOpt).toHaveTextContent('Volume Candles');
    expect(volOpt.querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('chart-type-menu-option-candlestick').querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('chart-type-menu-option-heikin-ashi').querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('chart-type-menu-option-renko').querySelector('svg')).not.toBeNull();

    // Select Volume Candles -> updates activeChartType without redundant backend calls
    fireEvent.click(volOpt);
    expect(useAppStore.getState().activeChartType).toBe('volume-candles');
    expect(screen.getByTestId('chart-type-dropdown-btn')).toHaveAttribute(
      'title',
      expect.stringContaining('Volume Candles'),
    );
    expect(screen.getByTestId('chart-type-dropdown-btn').textContent?.trim()).toBe('');

    // Verify buildChartSeriesForType scales opacity proportionally between low and high volume candles
    const { buildChartSeriesForType } = await import('../chart-engine/chart-type-switcher');
    const out = buildChartSeriesForType({
      chartType: 'volume-candles',
      candles: [
        { ...TEST_CANDLES[0], volume: 10 },
        { ...TEST_CANDLES[1], volume: 500 },
      ],
    });
    expect(out.candleData).toHaveLength(2);
    expect(out.candleData[0].color).not.toBe(out.candleData[1].color);

    unmount();
  });

  it('renders live candle close countdown on the price scale and syncs drawings immediately with chart pan/wheel', async () => {
    const { formatCandleCloseCountdown } = await import('../utils/timeframe');
    const openMs = Date.UTC(2026, 10, 11, 10, 0, 0);
    expect(formatCandleCloseCountdown('15m', openMs, openMs + 5 * 60_000 + 8_000)).toBe('09:52');
    expect(formatCandleCloseCountdown('1D', Date.UTC(2026, 10, 11, 0, 0, 0), Date.UTC(2026, 10, 11, 13, 5, 44))).toBe('10:54:16');

    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    const wrapper = screen.getByTestId('chart-drawings-svg').parentElement!;
    Object.defineProperty(wrapper, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }),
    });

    // Countdown badge renders inside the right price scale column
    const countdown = await waitFor(() => screen.getByTestId('candle-close-countdown'));
    expect(countdown).toBeInTheDocument();
    expect(countdown.textContent).toMatch(/^\d{2}:\d{2}:\d{2}$/);

    // Hiding price scale hides the countdown pill
    act(() => {
      useAppStore.getState().updateChartSettings({ priceScalePosition: 'none' });
    });
    expect(screen.queryByTestId('candle-close-countdown')).not.toBeInTheDocument();
    act(() => {
      useAppStore.getState().updateChartSettings({ priceScalePosition: 'right' });
    });
    expect(screen.getByTestId('candle-close-countdown')).toBeInTheDocument();

    // Place a trendline and verify chart pan triggers immediate viewport sync signature + SVG re-sync
    const t0 = Math.floor(TEST_CANDLES[5].openTimeMs / 1000);
    const t1 = Math.floor(TEST_CANDLES[15].openTimeMs / 1000);
    act(() => {
      useAppStore.getState().addDrawing({
        id: 'drw-sync-1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'trendline',
        points: [
          { timeSec: t0, price: 74020 },
          { timeSec: t1, price: 74080 },
        ],
        color: '#2962FF',
        createdAtMs: Date.now(),
      });
    });
    const lineBefore = await waitFor(() => screen.getByTestId('drawing-shape-drw-sync-1'));
    expect(lineBefore).toBeInTheDocument();

    fireEvent.mouseDown(wrapper, { button: 0, clientX: 300, clientY: 250 });
    fireEvent.wheel(wrapper, { deltaY: -120 });
    fireEvent.mouseMove(window, { clientX: 240, clientY: 220 });
    fireEvent.mouseUp(window, { clientX: 240, clientY: 220 });
    expect(screen.getByTestId('drawing-shape-drw-sync-1')).toBeInTheDocument();

    unmount();
  });

  it('shows pointer handles on hover and hides them on mouse leave across all drawing tools', async () => {
    setupMockBridge();
    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('chart-drawings-svg')).toBeInTheDocument();
    });

    const t0 = Math.floor(TEST_CANDLES[5].openTimeMs / 1000);
    const t1 = Math.floor(TEST_CANDLES[15].openTimeMs / 1000);
    const t2 = Math.floor(TEST_CANDLES[25].openTimeMs / 1000);

    const cases: Array<{
      id: string;
      tool:
        | 'hline'
        | 'hray'
        | 'vline'
        | 'text'
        | 'brush'
        | 'path'
        | 'trendline'
        | 'ray'
        | 'rectangle'
        | 'measure'
        | 'dateRange'
        | 'longPosition'
        | 'shortPosition'
        | 'fibRetracement';
      points: Array<{ timeSec: number; price: number }>;
      handleTestId: string;
    }> = [
      { id: 'hv-hline', tool: 'hline', points: [{ timeSec: t0, price: 74010 }], handleTestId: 'drawing-anchor-hv-hline-0' },
      { id: 'hv-hray', tool: 'hray', points: [{ timeSec: t0, price: 74020 }], handleTestId: 'drawing-anchor-hv-hray-0' },
      { id: 'hv-vline', tool: 'vline', points: [{ timeSec: t0, price: 74000 }], handleTestId: 'drawing-anchor-hv-vline-0' },
      { id: 'hv-text', tool: 'text', points: [{ timeSec: t0, price: 74030 }], handleTestId: 'drawing-anchor-hv-text-0' },
      {
        id: 'hv-brush',
        tool: 'brush',
        points: [
          { timeSec: t0, price: 74000 },
          { timeSec: t1, price: 74040 },
          { timeSec: t2, price: 74020 },
        ],
        handleTestId: 'drawing-anchor-hv-brush-0',
      },
      {
        id: 'hv-path',
        tool: 'path',
        points: [
          { timeSec: t0, price: 74000 },
          { timeSec: t1, price: 74050 },
          { timeSec: t2, price: 74020 },
        ],
        handleTestId: 'drawing-anchor-hv-path-0',
      },
      {
        id: 'hv-trend',
        tool: 'trendline',
        points: [
          { timeSec: t0, price: 74010 },
          { timeSec: t1, price: 74060 },
        ],
        handleTestId: 'drawing-anchor-hv-trend-0',
      },
      {
        id: 'hv-ray',
        tool: 'ray',
        points: [
          { timeSec: t0, price: 74015 },
          { timeSec: t1, price: 74065 },
        ],
        handleTestId: 'drawing-anchor-hv-ray-0',
      },
      {
        id: 'hv-rect',
        tool: 'rectangle',
        points: [
          { timeSec: t0, price: 74010 },
          { timeSec: t1, price: 74070 },
        ],
        handleTestId: 'drawing-anchor-hv-rect-0',
      },
      {
        id: 'hv-measure',
        tool: 'measure',
        points: [
          { timeSec: t0, price: 74010 },
          { timeSec: t1, price: 74070 },
        ],
        handleTestId: 'drawing-anchor-hv-measure-0',
      },
      {
        id: 'hv-date',
        tool: 'dateRange',
        points: [
          { timeSec: t0, price: 74010 },
          { timeSec: t1, price: 74070 },
        ],
        handleTestId: 'drawing-anchor-hv-date-0',
      },
      {
        id: 'hv-long',
        tool: 'longPosition',
        points: [
          { timeSec: t0, price: 74030 },
          { timeSec: t1, price: 74090 },
          { timeSec: t1, price: 73990 },
        ],
        handleTestId: 'drawing-anchor-hv-long-0',
      },
      {
        id: 'hv-short',
        tool: 'shortPosition',
        points: [
          { timeSec: t0, price: 74030 },
          { timeSec: t1, price: 73970 },
          { timeSec: t1, price: 74070 },
        ],
        handleTestId: 'drawing-anchor-hv-short-0',
      },
      {
        id: 'hv-fib',
        tool: 'fibRetracement',
        points: [
          { timeSec: t0, price: 74000 },
          { timeSec: t1, price: 74090 },
        ],
        handleTestId: 'drawing-anchor-hv-fib-0',
      },
    ];

    act(() => {
      for (const item of cases) {
        useAppStore.getState().addDrawing({
          id: item.id,
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          tool: item.tool,
          points: item.points,
          color: '#2962FF',
          text: item.tool === 'text' ? 'Note' : undefined,
          createdAtMs: Date.now(),
        });
      }
      useAppStore.getState().setSelectedDrawingId(null);
    });

    for (const item of cases) {
      const shape = await waitFor(() => screen.getByTestId(`drawing-shape-${item.id}`));

      // Initially unselected & unhovered: pointer handles must NOT be visible
      expect(screen.queryByTestId(item.handleTestId)).not.toBeInTheDocument();

      // Mouse enter shows pointer handles immediately without clicking
      fireEvent.mouseEnter(shape);
      expect(screen.getByTestId(item.handleTestId)).toBeInTheDocument();

      // Mouse leave hides pointer handles again when unselected
      fireEvent.mouseLeave(shape);
      expect(screen.queryByTestId(item.handleTestId)).not.toBeInTheDocument();

      // Clicking keeps pointer handles visible while selected
      fireEvent.mouseDown(shape, { button: 0, clientX: 250, clientY: 220 });
      fireEvent.mouseUp(window);
      expect(screen.getByTestId(item.handleTestId)).toBeInTheDocument();

      // Deselect hides handles again
      act(() => {
        useAppStore.getState().setSelectedDrawingId(null);
      });
      expect(screen.queryByTestId(item.handleTestId)).not.toBeInTheDocument();
    }

    unmount();
  });

  it('renders vertical line bottom time badge with month, date, time, and day', async () => {
    setupMockBridge();

    // 1. Direct unit test of formatVerticalLineBadgeText
    // Tuesday, November 17, 2026, 15:45:00 UTC
    const nov17UtcSec = Math.floor(Date.UTC(2026, 10, 17, 15, 45, 0) / 1000);
    const badgeInfo = formatVerticalLineBadgeText(nov17UtcSec, '15m', 'UTC');

    expect(badgeInfo.fullText).toBe("Tue 17 Nov '26 15:45");
    expect(badgeInfo.fullText).toContain('Tue'); // Day
    expect(badgeInfo.fullText).toContain('17');  // Date
    expect(badgeInfo.fullText).toContain('Nov'); // Month
    expect(badgeInfo.fullText).toContain('15:45'); // Time

    // 2. Integration test in CandlestickChartWorkspace via App
    const lastCandleSec = Math.floor(TEST_CANDLES[15].openTimeMs / 1000);

    const { unmount } = render(<App />);
    await waitFor(() => screen.getByTestId('chart-drawings-svg'));

    act(() => {
      useAppStore.getState().addDrawing({
        id: 'test-vline-badge-1',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        tool: 'vline',
        points: [{ timeSec: lastCandleSec, price: 74000 }],
        color: '#2962FF',
        createdAtMs: Date.now(),
      });
    });

    const vlineBadge = await waitFor(() =>
      screen.getByTestId('chart-drawing-time-scale-badge-test-vline-badge-1'),
    );
    expect(vlineBadge).toBeInTheDocument();

    const expectedText = formatVerticalLineBadgeText(lastCandleSec, '1h', 'UTC').fullText;
    expect(vlineBadge).toHaveTextContent(expectedText);

    // Verify it is interactive: click selects the drawing
    fireEvent.click(vlineBadge);
    expect(useAppStore.getState().selectedDrawingId).toBe('test-vline-badge-1');

    unmount();
  });
});
