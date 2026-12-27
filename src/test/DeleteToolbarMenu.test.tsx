import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { useAppStore } from '../store/useAppStore';

describe('Left Toolbar Delete Button 3-Option Menu', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:BTCUSDT',
        drawings: [
          {
            id: 'd1',
            tool: 'trendline',
            instrumentId: 'BINANCE:BTCUSDT',
            points: [
              { timeSec: 1000, price: 100 },
              { timeSec: 2000, price: 200 },
            ],
            color: '#2962FF',
            lineWidth: 2,
            createdAtMs: Date.now(),
          },
        ],
        indicators: [
          {
            id: 'ind-rsi',
            typeId: 'rsi',
            name: 'RSI',
            enabled: true,
            color: '#7E57C2',
            lineWidth: 2,
            params: { period: 14 },
          },
        ],
        selectedIndicatorId: 'ind-rsi',
        liquidityRadarSettings: {
          ...useAppStore.getState().liquidityRadarSettings,
          enabled: false,
        },
        isLiquidityRadarSettingsOpen: false,
      });
    });
  });

  it('renders disabled delete button when there are no drawings or indicators', () => {
    act(() => {
      useAppStore.setState({ drawings: [], indicators: [] });
    });
    render(<LeftDrawingBar />);
    const delBtn = screen.getByTestId('drawing-action-delete');
    expect(delBtn).toBeDisabled();
  });

  it('clicking delete button opens menu with exactly 3 options', () => {
    render(<LeftDrawingBar />);
    const delBtn = screen.getByTestId('drawing-action-delete');
    expect(delBtn).not.toBeDisabled();

    // Menu should be closed initially
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();

    // Click delete button -> opens menu
    fireEvent.click(delBtn);
    expect(screen.getByTestId('drawing-delete-menu')).toBeInTheDocument();

    // 3 options must be present
    expect(screen.getByTestId('drawing-delete-drawings-btn')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-delete-indicators-btn')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-delete-both-btn')).toBeInTheDocument();

    expect(screen.getByTestId('drawing-delete-drawings-btn')).toHaveTextContent(/delete drawings/i);
    expect(screen.getByTestId('drawing-delete-indicators-btn')).toHaveTextContent(/delete indicators/i);
    expect(screen.getByTestId('drawing-delete-both-btn')).toHaveTextContent(/delete both/i);
  });

  it('option 1 (Delete Drawings) removes drawings while preserving indicators', () => {
    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    fireEvent.click(screen.getByTestId('drawing-delete-drawings-btn'));

    // Drawings removed, indicator still exists
    expect(useAppStore.getState().drawings.length).toBe(0);
    expect(useAppStore.getState().indicators.length).toBe(1);
    expect(useAppStore.getState().indicators[0].id).toBe('ind-rsi');
    // Menu is closed
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();
  });

  it('option 2 (Delete Indicators) removes indicators while preserving drawings', () => {
    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    fireEvent.click(screen.getByTestId('drawing-delete-indicators-btn'));

    // Indicator removed, drawing still exists
    expect(useAppStore.getState().indicators.length).toBe(0);
    expect(useAppStore.getState().drawings.length).toBe(1);
    expect(useAppStore.getState().drawings[0].id).toBe('d1');
    // Menu is closed
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();
  });

  it('enables delete button and removes Liquidity Radar when only Liquidity Radar is active', () => {
    act(() => {
      useAppStore.setState({
        drawings: [],
        indicators: [],
        selectedIndicatorId: null,
        liquidityRadarSettings: {
          ...useAppStore.getState().liquidityRadarSettings,
          enabled: true,
        },
        isLiquidityRadarSettingsOpen: true,
      });
    });

    render(<LeftDrawingBar />);
    const delBtn = screen.getByTestId('drawing-action-delete');
    expect(delBtn).not.toBeDisabled();

    fireEvent.click(delBtn);
    expect(screen.getByTestId('drawing-delete-menu')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('drawing-delete-indicators-btn'));
    expect(useAppStore.getState().liquidityRadarSettings.enabled).toBe(false);
    expect(useAppStore.getState().isLiquidityRadarSettingsOpen).toBe(false);
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();
  });

  it('option 3 (Delete Both) removes both drawings and indicators simultaneously', () => {
    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    fireEvent.click(screen.getByTestId('drawing-delete-both-btn'));

    // Both removed
    expect(useAppStore.getState().drawings.length).toBe(0);
    expect(useAppStore.getState().indicators.length).toBe(0);
    // Menu is closed
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();
  });

  it('closes menu when Escape key is pressed', () => {
    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    expect(screen.getByTestId('drawing-delete-menu')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();
  });

  it('works properly on dynamic option symbols where selectedInstrumentId is undefined', () => {
    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTC-23NOV26-61000-C',
        selectedInstrumentId: undefined,
        drawings: [
          {
            id: 'drw-opt-1',
            tool: 'hray',
            instrumentId: 'SYM:BTC-23NOV26-61000-C',
            points: [{ timeSec: 1000, price: 1000.86 }],
            color: '#2962FF',
            lineWidth: 2,
            createdAtMs: Date.now(),
          },
        ],
        indicators: [],
      });
    });

    render(<LeftDrawingBar />);
    const delBtn = screen.getByTestId('drawing-action-delete');
    expect(delBtn).not.toBeDisabled();

    // Click opens menu
    fireEvent.click(delBtn);
    expect(screen.getByTestId('drawing-delete-menu')).toBeInTheDocument();

    // Option 1 deletes the option contract drawings cleanly
    fireEvent.click(screen.getByTestId('drawing-delete-drawings-btn'));
    expect(useAppStore.getState().drawings).toHaveLength(0);
  });

  it('deletes selected drawing directly when clicking delete button with an active selection', () => {
    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTC-23NOV26-61000-C',
        selectedDrawingId: 'drw-opt-1',
        drawingsLocked: false,
        drawings: [
          {
            id: 'drw-opt-1',
            tool: 'hray',
            instrumentId: 'SYM:BTC-23NOV26-61000-C',
            points: [{ timeSec: 1000, price: 1000.86 }],
            color: '#2962FF',
            lineWidth: 2,
            createdAtMs: Date.now(),
          },
          {
            id: 'drw-opt-2',
            tool: 'hray',
            instrumentId: 'SYM:BTC-23NOV26-61000-C',
            points: [{ timeSec: 1000, price: 83.80 }],
            color: '#2962FF',
            lineWidth: 2,
            createdAtMs: Date.now(),
          },
        ],
      });
    });

    render(<LeftDrawingBar />);
    const delBtn = screen.getByTestId('drawing-action-delete');
    fireEvent.click(delBtn);

    // Selected drawing must be removed immediately, leaving the second drawing intact
    expect(useAppStore.getState().drawings).toHaveLength(1);
    expect(useAppStore.getState().drawings[0].id).toBe('drw-opt-2');
    expect(useAppStore.getState().selectedDrawingId).toBeNull();
  });

  it('option 3 (Delete Both) clears ALL indicator types including L2 Heatmap, OI/GEX, Volume, Python overlays, Market Profile, and indicator-anchored profiles', () => {
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        selectedDrawingId: null,
        drawings: [
          {
            id: 'd-trend-1',
            tool: 'trendline',
            instrumentId: 'BINANCE:BTCUSDT', // short form vs canonical selectedInstrumentId
            points: [
              { timeSec: 1000, price: 100 },
              { timeSec: 2000, price: 200 },
            ],
            color: '#2962FF',
            lineWidth: 2,
            createdAtMs: Date.now(),
          },
          {
            id: 'd-avwap-1',
            tool: 'avwap',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            points: [{ timeSec: 1500, price: 150 }],
            color: '#F59E0B',
            lineWidth: 2,
            createdAtMs: Date.now(),
          },
        ],
        indicators: [
          {
            id: 'ind-ema-20',
            typeId: 'ema',
            name: 'EMA (20)',
            enabled: true,
            color: '#2962FF',
            lineWidth: 2,
            params: { period: 20 },
          },
        ],
        isMarketProfileActive: true,
        marketProfileSettings: {
          ...useAppStore.getState().marketProfileSettings,
          enabled: true,
        },
        volumeProfileSettings: {
          ...useAppStore.getState().volumeProfileSettings,
          enabled: true,
        },
        vdpSettings: {
          ...useAppStore.getState().vdpSettings,
          enabled: true,
        },
        compareOverlayConfig: {
          ...useAppStore.getState().compareOverlayConfig,
          enabled: true,
        },
        activePythonOverlays: [
          {
            scriptId: 'py-1',
            scriptName: 'Custom EMA',
            plots: [{ key: 'ema', name: 'EMA', color: '#00FF00', lineWidth: 2, dashed: false, overlay: true, data: [] }],
          },
        ],
        activePythonMarkers: [
          { timeSec: 1000, side: 'BUY', price: 100, label: 'Long', color: '#22C55E' },
        ],
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
          showGexLevels: true,
          showVolume: true,
          orderflowBarFootprintOverlay: true,
        },
      });
    });

    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    fireEvent.click(screen.getByTestId('drawing-delete-both-btn'));

    const st = useAppStore.getState();
    expect(st.drawings).toHaveLength(0);
    expect(st.indicators).toHaveLength(0);
    expect(st.isMarketProfileActive).toBe(false);
    expect(st.marketProfileSettings.enabled).toBe(false);
    expect(st.volumeProfileSettings.enabled).toBe(false);
    expect(st.vdpSettings.enabled).toBe(false);
    expect(st.compareOverlayConfig.enabled).toBe(false);
    expect(st.activePythonOverlays).toHaveLength(0);
    expect(st.activePythonMarkers).toHaveLength(0);
    expect(st.chartSettings.showOiLevels).toBe(false);
    expect(st.chartSettings.showGexLevels).toBe(false);
    expect(st.chartSettings.showVolume).toBe(false);
    expect(st.chartSettings.orderflowBarFootprintOverlay).toBe(false);
  });

  it('enables trash button when only OI Levels is active and option 2 removes indicator-anchored AVWAP while keeping regular trendlines', () => {
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        selectedDrawingId: null,
        drawings: [],
        indicators: [],
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
        },
      });
    });

    const { rerender } = render(<LeftDrawingBar />);
    expect(screen.getByTestId('drawing-action-delete')).not.toBeDisabled();

    // Add both a regular trendline and an indicator-anchored AVWAP
    act(() => {
      useAppStore.setState({
        drawings: [
          {
            id: 'd-trend-keep',
            tool: 'trendline',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            points: [
              { timeSec: 1000, price: 100 },
              { timeSec: 2000, price: 200 },
            ],
            color: '#2962FF',
            lineWidth: 2,
            createdAtMs: Date.now(),
          },
          {
            id: 'd-avwap-remove',
            tool: 'avwap',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            points: [{ timeSec: 1500, price: 150 }],
            color: '#F59E0B',
            lineWidth: 2,
            createdAtMs: Date.now(),
          },
        ],
      });
    });
    rerender(<LeftDrawingBar />);

    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    fireEvent.click(screen.getByTestId('drawing-delete-indicators-btn'));

    const st = useAppStore.getState();
    expect(st.chartSettings.showOiLevels).toBe(false);
    expect(st.drawings.map((d) => d.id)).toEqual(['d-trend-keep']);
  });

  it('keeps legacy L2 Heatmap removed from IndicatorsModal while exposing dedicated Order Book and Time & Sales right-dock tabs', () => {
    act(() => {
      useAppStore.setState({ isIndicatorsModalOpen: true });
    });
    const indRender = render(<IndicatorsModal />);
    expect(screen.queryByTestId('script-row-volume_bubbles')).toBeNull();
    expect(screen.queryByText(/Volume Bubbles/i)).toBeNull();
    expect(screen.queryByTestId('script-row-l2_heatmap')).toBeNull();
    expect(screen.queryByText(/L2 Liquidity Heatmap/i)).toBeNull();
    indRender.unmount();

    act(() => {
      useAppStore.getState().setRightDockTab('unknown_legacy_tab' as unknown as 'watchlist');
    });
    expect(useAppStore.getState().rightDockTab).toBe('watchlist');

    act(() => {
      useAppStore.getState().setRightDockTab('orderbook');
    });
    expect(useAppStore.getState().rightDockTab).toBe('orderbook');

    act(() => {
      useAppStore.getState().setRightDockTab('timesales');
    });
    expect(useAppStore.getState().rightDockTab).toBe('timesales');

    const dockRender = render(<RightMarketDock />);
    expect(screen.getByTestId('right-dock-tab-orderbook')).toBeInTheDocument();
    expect(screen.getByTestId('right-dock-tab-timesales')).toBeInTheDocument();
    expect(screen.getByTestId('right-dock-tab-watchlist')).toBeInTheDocument();
    expect(screen.getByTestId('right-dock-tab-alerts')).toBeInTheDocument();
    expect(screen.getByTestId('right-dock-tab-objects')).toBeInTheDocument();
    dockRender.unmount();
  });
});
