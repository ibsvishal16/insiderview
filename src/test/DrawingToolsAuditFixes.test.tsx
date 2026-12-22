import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  DRAWING_TOOLS_META,
  getDefaultDrawingStyleForTool,
  snapPriceToNearestOhlc,
  type ChartDrawingObject,
} from '../chart-engine';
import { getSmoothPathD } from '../components/chart/CandlestickChartWorkspace';
import { DrawingToolSettingsModal } from '../components/chart/DrawingToolSettingsModal';
import { DrawingQuickToolbar } from '../components/chart/DrawingQuickToolbar';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { sanitizeDrawingStyleSettings, useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

describe('Drawing Tools & Toolbars Audit Fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('getSmoothPathD generates smooth midpoint quadratic Bezier curves with clean tail (zero hook)', () => {
    const pts = [
      { x: 10, y: 100 },
      { x: 30, y: 80 },
      { x: 60, y: 120 },
      { x: 95, y: 70 },
    ];
    const d = getSmoothPathD(pts);
    expect(d.startsWith('M 10.0 100.0')).toBe(true);
    expect(d).toContain(' Q ');
    expect(d.endsWith(' L 95.0 70.0')).toBe(true);
    // Exactly pts.length - 2 quadratic segments (no duplicate tail control point hook)
    expect(d.split(' Q ').length - 1).toBe(pts.length - 2);
  });

  it('snapPriceToNearestOhlc binary search snaps accurately to nearest OHLC level', () => {
    const baseSec = 1700000000;
    const candles: CanonicalCandle[] = Array.from({ length: 100 }, (_, i) => ({
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: (baseSec + i * 3600) * 1000,
      open: 60000 + i * 10,
      high: 60050 + i * 10,
      low: 59950 + i * 10,
      close: 60020 + i * 10,
      volume: 100,
      isComplete: true,
      source: 'LIVE',
      ingestedAt: '2026-01-01T00:00:00.000Z',
    }));

    // Target bar 50: high = 60550
    const snapped = snapPriceToNearestOhlc(60542, baseSec + 50 * 3600 + 200, candles);
    expect(snapped).toBe(60550);
  });

  it('sanitizes Long/Short infoOpacity and Anchored VWAP (avwap) style fields', () => {
    const posSan = sanitizeDrawingStyleSettings({ infoOpacity: 0.45, showStats: false }, 'longPosition');
    expect(posSan.infoOpacity).toBe(0.45);
    expect(posSan.showStats).toBe(false);

    const posClamped = sanitizeDrawingStyleSettings({ infoOpacity: 2.5 }, 'shortPosition');
    expect(posClamped.infoOpacity).toBe(1);

    const avwapSan = sanitizeDrawingStyleSettings(
      { avwapSource: 'close', avwapBand1Enabled: false, avwapBand3Enabled: true },
      'avwap',
    );
    expect(avwapSan.avwapSource).toBe('close');
    expect(avwapSan.avwapBand1Enabled).toBe(false);
    expect(avwapSan.avwapBand3Enabled).toBe(true);
    expect(DRAWING_TOOLS_META.some((m) => m.id === 'avwap' && m.label === 'Anchored VWAP')).toBe(true);
  });

  it('DrawingToolSettingsModal exposes Risk/Reward Info Opacity for Long/Short and atomically updates Right Edge X Bar', () => {
    const t0 = 1700000000;
    const candles: CanonicalCandle[] = Array.from({ length: 10 }, (_, i) => ({
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: (t0 + i * 3600) * 1000,
      open: 60000,
      high: 61000,
      low: 59000,
      close: 60500,
      volume: 100,
      isComplete: true,
      source: 'LIVE',
      ingestedAt: '2026-01-01T00:00:00.000Z',
    }));

    const posDrawing: ChartDrawingObject = {
      id: 'pos-opacity-test',
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      tool: 'longPosition',
      ...getDefaultDrawingStyleForTool('longPosition'),
      points: [
        { timeSec: t0, price: 60000 },
        { timeSec: t0 + 3 * 3600, price: 61000 },
        { timeSec: t0 + 3 * 3600, price: 59500 },
      ],
      createdAtMs: Date.now(),
    };

    useAppStore.setState({
      candles,
      drawings: [posDrawing],
      editingDrawingId: posDrawing.id,
    });

    const { unmount } = render(<DrawingToolSettingsModal />);

    const slider = screen.getByTestId('drawing-pos-info-opacity') as HTMLInputElement;
    expect(slider).toBeInTheDocument();
    expect(screen.getByTestId('drawing-pos-info-opacity-pct')).toHaveTextContent('92%');

    fireEvent.change(slider, { target: { value: '0.45' } });
    expect(useAppStore.getState().drawings.find((d) => d.id === posDrawing.id)?.infoOpacity).toBe(0.45);
    expect(screen.getByTestId('drawing-pos-info-opacity-pct')).toHaveTextContent('45%');

    // Toggle Show Risk/Reward Info off -> slider disables
    fireEvent.click(screen.getByTestId('drawing-pos-show-stats'));
    expect(useAppStore.getState().drawings.find((d) => d.id === posDrawing.id)?.showStats).toBe(false);
    expect(slider).toBeDisabled();

    // Switch to Shape tab and verify Right Edge X (Bar) atomically updates BOTH points[1] and points[2]
    fireEvent.click(screen.getByTestId('drawing-settings-tab-shape'));
    const rightBarInput = screen.getByTestId('drawing-shape-p1-bar') as HTMLInputElement;
    fireEvent.change(rightBarInput, { target: { value: '8' } });

    const updated = useAppStore.getState().drawings.find((d) => d.id === posDrawing.id)!;
    const expectedBar8Sec = t0 + 7 * 3600;
    expect(updated.points[1].timeSec).toBe(expectedBar8Sec);
    expect(updated.points[2].timeSec).toBe(expectedBar8Sec);

    useAppStore.setState({ editingDrawingId: null });
    unmount();
  });

  it('DrawingQuickToolbar offsets below FavoriteDrawingFloatingBar to prevent visual collision', () => {
    useAppStore.setState({
      showFavoriteBar: true,
      favoriteDrawingTools: ['trendline', 'rectangle', 'brush'],
    });
    const rectDrawing: ChartDrawingObject = {
      id: 'rect-qtb-1',
      instrumentId: 'BINANCE:FUTURES:BTCUSDT',
      tool: 'rectangle',
      ...getDefaultDrawingStyleForTool('rectangle'),
      points: [
        { timeSec: 1700000000, price: 60000 },
        { timeSec: 1700003600, price: 60500 },
      ],
      createdAtMs: Date.now(),
    };

    const { rerender, unmount } = render(
      <DrawingQuickToolbar
        drawing={rectDrawing}
        globalLocked={false}
        onUpdate={vi.fn()}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('drawing-quick-toolbar')).toHaveStyle({ top: '56px' });

    useAppStore.setState({ showFavoriteBar: false });
    rerender(
      <DrawingQuickToolbar
        drawing={rectDrawing}
        globalLocked={false}
        onUpdate={vi.fn()}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('drawing-quick-toolbar').style.top).toBe('');
    unmount();
  });

  it('LeftDrawingBar closes icons menu when opening another flyout and exposes visible Favorites toggle', () => {
    useAppStore.setState({
      activeDrawingTool: 'crosshair',
      showFavoriteBar: false,
      drawings: [],
      selectedDrawingId: null,
    });

    const { unmount } = render(<LeftDrawingBar />);

    fireEvent.click(screen.getByTestId('drawing-tool-icons'));
    expect(screen.getByTestId('drawing-icons-menu')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('drawing-tool-lines-trigger'));
    expect(screen.getByTestId('drawing-lines-menu')).toBeInTheDocument();
    expect(screen.queryByTestId('drawing-icons-menu')).not.toBeInTheDocument();

    // Favorites toggle is visible (not display: none) and restores Favorites bar
    const favToggle = screen.getByTestId('drawing-toggle-favorites-bar');
    expect(favToggle).toBeVisible();
    fireEvent.click(favToggle);
    expect(useAppStore.getState().showFavoriteBar).toBe(true);

    unmount();
  });

  it('DrawingQuickToolbar shows TradingView-style Templates dropdown to save, 1-click apply, reset default, and delete', () => {
    useAppStore.setState({ drawingTemplates: [] });
    const onUpdate = vi.fn();
    const hrayDrawing: ChartDrawingObject = {
      id: 'hray-tpl-1',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      tool: 'hray',
      ...getDefaultDrawingStyleForTool('hray'),
      color: '#F59E0B',
      lineWidth: 4,
      lineStyle: 'dashed',
      points: [{ timeSec: 1700000000, price: 65184.89 }],
      createdAtMs: Date.now(),
    };

    const { unmount } = render(
      <DrawingQuickToolbar
        drawing={hrayDrawing}
        globalLocked={false}
        onUpdate={onUpdate}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Open template dropdown from floating toolbar
    fireEvent.click(screen.getByTestId('dqt-template-btn'));
    expect(screen.getByTestId('dqt-template-popover')).toBeInTheDocument();

    // Save current drawing style as "knl"
    fireEvent.click(screen.getByTestId('dqt-tpl-save-toggle'));
    fireEvent.change(screen.getByTestId('dqt-tpl-save-input'), { target: { value: 'knl' } });
    fireEvent.click(screen.getByTestId('dqt-tpl-save-confirm'));

    const saved = useAppStore.getState().drawingTemplates.find((t) => t.name === 'knl');
    expect(saved).toBeDefined();
    expect(screen.getByTestId(`dqt-tpl-apply-${saved!.id}`)).toHaveTextContent('knl');

    // 1-click apply saved template directly onto chart drawing
    fireEvent.click(screen.getByTestId(`dqt-tpl-apply-${saved!.id}`));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ color: '#F59E0B', lineWidth: 4, lineStyle: 'dashed' }),
    );
    expect(screen.queryByTestId('dqt-template-popover')).not.toBeInTheDocument();

    // Reopen -> Apply default drawing template
    fireEvent.click(screen.getByTestId('dqt-template-btn'));
    fireEvent.click(screen.getByTestId('dqt-tpl-apply-default'));
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ lineWidth: getDefaultDrawingStyleForTool('hray').lineWidth }),
    );

    // Reopen -> Delete saved template
    fireEvent.click(screen.getByTestId('dqt-template-btn'));
    fireEvent.click(screen.getByTestId(`dqt-tpl-delete-${saved!.id}`));
    expect(useAppStore.getState().drawingTemplates.find((t) => t.id === saved!.id)).toBeUndefined();

    unmount();
  });
});
