import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
import { FRVPSettingsModal } from '../components/chart/FRVPSettingsModal';
import { VolumeProfileQuickToolbar } from '../components/chart/VolumeProfileQuickToolbar';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { DRAWING_TOOLS_META } from '../chart-engine/drawing-tools';
import { DEFAULT_AVP_SETTINGS } from '../types/market';

describe('Anchored Volume Profile (AVP)', () => {
  beforeEach(() => {
    useAppStore.setState({
      isFRVPSettingsModalOpen: false,
      frvpSettingsModalTarget: 'frvp',
      avpSettings: { ...DEFAULT_AVP_SETTINGS },
      activeDrawingTool: 'crosshair',
      selectedDrawingId: null,
      selectedVolumeProfileId: null,
      isIndicatorsModalOpen: false,
    });
  });

  it('registers AVP in drawing tools metadata with 1 point required', () => {
    const avpMeta = DRAWING_TOOLS_META.find((t) => t.id === 'avp');
    expect(avpMeta).toBeDefined();
    expect(avpMeta?.label).toBe('Anchored Volume Profile');
    expect(avpMeta?.pointsRequired).toBe(1);
    expect(avpMeta?.group).toBe('annotate');
  });

  it('activates AVP drawing tool from IndicatorsModal Profiles category', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(<IndicatorsModal />);

    const avpRow = screen.getByTestId('script-row-anchored_volume_profile');
    expect(avpRow).toBeInTheDocument();
    expect(avpRow).toHaveTextContent('Anchored volume profile');

    fireEvent.click(avpRow);
    expect(useAppStore.getState().activeDrawingTool).toBe('avp');
    expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
  });

  it('supports updating and toggling AVP settings in useAppStore', () => {
    expect(useAppStore.getState().avpSettings.enabled).toBe(false);

    useAppStore.getState().toggleAVP();
    expect(useAppStore.getState().avpSettings.enabled).toBe(true);

    useAppStore.getState().updateAVPSettings({
      widthPercent: 45,
      rowSize: 80,
      placement: 'right',
    });
    expect(useAppStore.getState().avpSettings.widthPercent).toBe(45);
    expect(useAppStore.getState().avpSettings.rowSize).toBe(80);
    expect(useAppStore.getState().avpSettings.placement).toBe('right');
  });

  it('renders FRVPSettingsModal with target avp, correct title and Anchor (bar) coordinate', () => {
    useAppStore.getState().openFRVPSettingsModal('avp');
    render(<FRVPSettingsModal />);

    expect(screen.getByTestId('frvp-settings-modal')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-modal-header')).toHaveTextContent('Anchored Volume Profile');

    // Should default to coordinates tab for avp
    expect(screen.getByTestId('frvp-coord-bar1')).toBeInTheDocument();
    expect(screen.queryByTestId('frvp-coord-bar2')).not.toBeInTheDocument();
    expect(screen.getByText('Anchor (bar)')).toBeInTheDocument();

    // Switch to Inputs tab
    fireEvent.click(screen.getByTestId('frvp-tab-inputs'));
    expect(screen.getByTestId('frvp-input-rows-layout')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-input-row-size')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-input-volume-mode')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-input-va-volume')).toBeInTheDocument();

    // Modify row size and apply
    fireEvent.change(screen.getByTestId('frvp-input-row-size'), { target: { value: '95' } });
    fireEvent.click(screen.getByTestId('frvp-ok-btn'));

    expect(useAppStore.getState().isFRVPSettingsModalOpen).toBe(false);
    expect(useAppStore.getState().avpSettings.rowSize).toBe(95);
  });

  it('renders VolumeProfileQuickToolbar for avp target with title and action callbacks', () => {
    let settingsOpened = false;
    let deleted = false;
    let closed = false;

    render(
      <VolumeProfileQuickToolbar
        target="avp"
        onOpenSettings={() => {
          settingsOpened = true;
        }}
        onDelete={() => {
          deleted = true;
        }}
        onClose={() => {
          closed = true;
        }}
      />
    );

    expect(screen.getByTestId('volume-profile-quick-title')).toHaveTextContent('Anchored Volume Profile');

    fireEvent.click(screen.getByTestId('volume-profile-quick-settings-btn'));
    expect(settingsOpened).toBe(true);

    fireEvent.click(screen.getByTestId('volume-profile-quick-delete-btn'));
    expect(deleted).toBe(true);

    fireEvent.click(screen.getByTestId('volume-profile-quick-close-btn'));
    expect(closed).toBe(true);
  });

  it('renders a vertical pointer guideline when AVP or FRVP is active and mouse moves over the chart', async () => {
    useAppStore.setState({
      activeDrawingTool: 'avp',
      candles: [
        {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '15m',
          source: 'TEST',
          ingestedAt: '2026-11-14T12:00:00Z',
          isComplete: true,
          openTimeMs: 1000000,
          open: 65000,
          high: 65100,
          low: 64900,
          close: 65050,
          volume: 15,
        },
      ],
    });

    const { unmount } = render(<CandlestickChartWorkspace />);
    const svg = screen.getByTestId('chart-drawings-svg');
    const wrapper = svg.parentElement!;
    Object.defineProperty(wrapper, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }),
    });

    // Move mouse over the chart
    fireEvent.mouseMove(svg, { clientX: 200, clientY: 250 });

    const guideline = await screen.findByTestId('vp-cursor-guideline');
    expect(guideline).toBeInTheDocument();
    expect(guideline.getAttribute('stroke')).toBe('#2962FF');
    expect(screen.getByTestId('vp-cursor-guideline-layer')).toHaveTextContent('Anchored Volume Profile');

    unmount();

    // Now test FRVP pre-click pointer guideline
    useAppStore.setState({ activeDrawingTool: 'frvp' });
    render(<CandlestickChartWorkspace />);
    const svgFrvp = screen.getByTestId('chart-drawings-svg');
    const wrapperFrvp = svgFrvp.parentElement!;
    Object.defineProperty(wrapperFrvp, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }),
    });

    fireEvent.mouseMove(svgFrvp, { clientX: 220, clientY: 260 });
    const guidelineFrvp = await screen.findByTestId('vp-cursor-guideline');
    expect(guidelineFrvp).toBeInTheDocument();
    expect(screen.getByTestId('vp-cursor-guideline-layer')).toHaveTextContent('Fixed Range Volume Profile');
  });

  it('places AVP on chart click and renders AVP histogram bars, POC, and hit area', () => {
    const candles = [
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '15m',
        source: 'TEST',
        ingestedAt: '2026-11-14T12:00:00Z',
        isComplete: true,
        openTimeMs: 1700000000000,
        open: 65000,
        high: 65200,
        low: 64900,
        close: 65150,
        volume: 25,
      },
      {
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '15m',
        source: 'TEST',
        ingestedAt: '2026-11-14T12:15:00Z',
        isComplete: true,
        openTimeMs: 1700000900000,
        open: 65150,
        high: 65400,
        low: 65100,
        close: 65350,
        volume: 35,
      },
    ];

    useAppStore.setState({
      activeDrawingTool: 'avp',
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      candles,
      drawings: [],
    });

    render(<CandlestickChartWorkspace />);
    const svg = screen.getByTestId('chart-drawings-svg');
    const wrapper = svg.parentElement!;
    Object.defineProperty(wrapper, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }),
    });

    // Click to place AVP
    fireEvent.mouseDown(svg, { clientX: 150, clientY: 200, button: 0 });

    const drawings = useAppStore.getState().drawings;
    expect(drawings.length).toBe(1);
    expect(drawings[0].tool).toBe('avp');
    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');

    // Drawing shape should render with bars and hit area
    const drawingId = drawings[0].id;
    expect(screen.getByTestId(`drawing-shape-${drawingId}`)).toBeInTheDocument();
    expect(screen.getByTestId(`avp-hit-area-${drawingId}`)).toBeInTheDocument();
    expect(screen.getByTestId(`avp-box-${drawingId}`)).toBeInTheDocument();
  });

  it('preserves AVP drawings in store sanitization (ALLOWED_DRAWING_TOOLS)', () => {
    useAppStore.setState({
      drawings: [
        {
          id: 'test-avp-1',
          tool: 'avp',
          color: '#2962FF',
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          points: [{ timeSec: 1700000000, price: 65000 }],
          createdAtMs: Date.now(),
        },
      ],
    });

    // Updating a drawing object runs through sanitizeDrawingStyleSettings and ALLOWED_DRAWING_TOOLS
    useAppStore.getState().updateDrawingObject('test-avp-1', { color: '#00BCD4' });
    const updated = useAppStore.getState().drawings.find((d) => d.id === 'test-avp-1');
    expect(updated).toBeDefined();
    expect(updated?.tool).toBe('avp');
    expect(updated?.color).toBe('#00BCD4');
  });
});
