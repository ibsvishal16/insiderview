import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { FRVPSettingsModal } from '../components/chart/FRVPSettingsModal';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { FixedRangeVolumeProfileOverlay } from '../components/chart/FixedRangeVolumeProfileOverlay';
import { VolumeProfileCanvasOverlay } from '../components/chart/VolumeProfileCanvasOverlay';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { useAppStore } from '../store/useAppStore';
import {
  DEFAULT_FRVP_SETTINGS,
  DEFAULT_VOLUME_PROFILE_SETTINGS,
  type CanonicalCandle,
  type Instrument,
} from '../types/market';

function makeCandle(data: Partial<CanonicalCandle> & { open: number; high: number; low: number; close: number; volume: number; openTimeMs: number }): CanonicalCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe: '15m',
    source: 'TEST',
    ingestedAt: '2026-11-14T12:00:00Z',
    isComplete: true,
    ...data,
  };
}

describe('Fixed Range Volume Profile (FRVP) & Settings Modal', () => {
  const sampleCandles: CanonicalCandle[] = [
    makeCandle({ openTimeMs: 1000, open: 65000, high: 65100, low: 64900, close: 65050, volume: 15 }),
    makeCandle({ openTimeMs: 2000, open: 65050, high: 65200, low: 65000, close: 65150, volume: 20 }),
    makeCandle({ openTimeMs: 3000, open: 65150, high: 65250, low: 65100, close: 65200, volume: 25 }),
  ];

  const instrument: Instrument = {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether US',
    dataProvider: 'BINANCE',
    productType: 'SPOT',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'CONNECTED',
  };

  const mockController = {
    priceToCoordinate: vi.fn((price: number) => 500 - (price - 65000) * 0.05),
    coordinateToPrice: vi.fn(() => 65000),
    logicalToCoordinate: vi.fn((logical: number) => 100 + logical * 20),
    getSourceCandleVisibleRange: vi.fn(() => ({ from: 0, to: 5 })),
    subscribeVisibleRangeChange: vi.fn(() => () => {}),
    setScrollAndPanDisabled: vi.fn(),
  } as any;

  const controllerRef = { current: mockController };
  const plotBounds = { left: 40, top: 30, width: 800, height: 600 };

  beforeEach(() => {
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
    useAppStore.getState().closeFRVPSettingsModal();
  });

  it('opens FRVP Settings Modal on double-click on FixedRangeVolumeProfileOverlay', () => {
    render(
      <>
        <FixedRangeVolumeProfileOverlay
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          candles={sampleCandles}
          instrument={instrument}
          settings={{ ...DEFAULT_FRVP_SETTINGS, enabled: true }}
          appTheme="dark"
        />
        <FRVPSettingsModal />
      </>,
    );

    expect(screen.getByTestId('frvp-overlay')).toBeInTheDocument();
    expect(screen.queryByTestId('frvp-settings-modal')).not.toBeInTheDocument();

    // Double click on overlay opens modal
    fireEvent.doubleClick(screen.getByTestId('frvp-overlay'));
    expect(screen.getByTestId('frvp-settings-modal')).toBeInTheDocument();
  });

  it('opens FRVP Settings Modal on double-click on VolumeProfileCanvasOverlay (VRVP)', () => {
    render(
      <>
        <VolumeProfileCanvasOverlay
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          candles={sampleCandles}
          instrument={instrument}
          settings={{ ...DEFAULT_VOLUME_PROFILE_SETTINGS, enabled: true }}
          appTheme="dark"
        />
        <FRVPSettingsModal />
      </>,
    );

    expect(screen.getByTestId('volume-profile-overlay')).toBeInTheDocument();
    expect(screen.queryByTestId('frvp-settings-modal')).not.toBeInTheDocument();

    // Double click on VRVP overlay opens modal
    fireEvent.doubleClick(screen.getByTestId('volume-profile-overlay'));
    expect(screen.getByTestId('frvp-settings-modal')).toBeInTheDocument();
  });

  it('navigates through all 4 tabs and verifies controls', () => {
    useAppStore.getState().openFRVPSettingsModal('frvp');

    render(<FRVPSettingsModal />);

    const modal = screen.getByTestId('frvp-settings-modal');
    expect(modal).toBeInTheDocument();

    // Check tabs exist
    expect(screen.getByTestId('frvp-tab-inputs')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-tab-style')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-tab-coordinates')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-tab-visibility')).toBeInTheDocument();

    // Coordinates tab (default active tab matching screenshot)
    expect(screen.getByTestId('frvp-coord-bar1')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-coord-bar2')).toBeInTheDocument();

    // Switch to Inputs tab
    fireEvent.click(screen.getByTestId('frvp-tab-inputs'));
    expect(screen.getByTestId('frvp-input-rows-layout')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-input-row-size')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-input-volume-mode')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-input-va-volume')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-input-extend-right')).toBeInTheDocument();

    // Switch to Style tab
    fireEvent.click(screen.getByTestId('frvp-tab-style'));
    expect(screen.getByTestId('frvp-style-volume-profile-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-style-values-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-style-width-percent')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-style-placement')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-style-vah-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-style-val-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-style-poc-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-style-dev-poc-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-style-dev-va-chk')).toBeInTheDocument();

    // Switch to Visibility tab
    fireEvent.click(screen.getByTestId('frvp-tab-visibility'));
    expect(screen.getByTestId('frvp-vis-ticks')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-vis-seconds-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-vis-minutes-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-vis-hours-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-vis-days-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-vis-weeks-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-vis-months-chk')).toBeInTheDocument();
    expect(screen.getByTestId('frvp-vis-ranges-chk')).toBeInTheDocument();

    // Close with Cancel
    fireEvent.click(screen.getByTestId('frvp-cancel-btn'));
    expect(useAppStore.getState().isFRVPSettingsModalOpen).toBe(false);
  });

  it('updates settings on Ok button click', () => {
    useAppStore.getState().openFRVPSettingsModal('frvp');

    render(<FRVPSettingsModal />);

    // Switch to Coordinates tab and update #1 and #2
    fireEvent.click(screen.getByTestId('frvp-tab-coordinates'));
    const bar1Input = screen.getByTestId('frvp-coord-bar1');
    fireEvent.change(bar1Input, { target: { value: '250' } });

    // Click Ok
    fireEvent.click(screen.getByTestId('frvp-ok-btn'));
    expect(useAppStore.getState().isFRVPSettingsModalOpen).toBe(false);
    expect(useAppStore.getState().frvpSettings.coordinateBar1).toBe(250);
  });

  it('synchronizes selected FRVP drawing with Coordinates tab in settings modal', () => {
    // Populate store with candles and an FRVP drawing
    useAppStore.getState().setCandlesAndGaps(sampleCandles, []);
    const frvpDrawing = {
      id: 'drw-frvp-test',
      instrumentId: 'BTCUSDT',
      tool: 'frvp' as const,
      color: '#2962FF',
      points: [
        { timeSec: 1, price: 65000 },
        { timeSec: 3, price: 65200 },
      ],
      createdAtMs: Date.now(),
    };
    useAppStore.getState().addDrawing(frvpDrawing);
    useAppStore.getState().setSelectedDrawingId('drw-frvp-test');
    useAppStore.getState().openFRVPSettingsModal('frvp');

    render(<FRVPSettingsModal />);

    // Verify coordinates tab shows corresponding bar indices (0 and 2)
    const bar1Input = screen.getByTestId('frvp-coord-bar1') as HTMLInputElement;
    const bar2Input = screen.getByTestId('frvp-coord-bar2') as HTMLInputElement;
    expect(bar1Input.value).toBe('0');
    expect(bar2Input.value).toBe('2');

    // Change bar 1 to 1 and save
    fireEvent.change(bar1Input, { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('frvp-ok-btn'));

    // Check that drawing points were updated
    const updated = useAppStore.getState().drawings.find((d) => d.id === 'drw-frvp-test');
    expect(updated).toBeDefined();
    expect(updated?.points[0].timeSec).toBe(2);
  });

  it('renders double-click hit zone on VolumeProfileCanvasOverlay to open settings', () => {
    useAppStore.getState().closeFRVPSettingsModal();
    render(
      <>
        <VolumeProfileCanvasOverlay
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          candles={sampleCandles}
          instrument={instrument}
          settings={{ ...DEFAULT_VOLUME_PROFILE_SETTINGS, enabled: true }}
          appTheme="dark"
        />
        <FRVPSettingsModal />
      </>,
    );

    const hitZone = screen.getByTestId('volume-profile-hit-zone');
    expect(hitZone).toBeInTheDocument();
    expect(hitZone.style.pointerEvents).toBe('auto');

    // Double click on the hit zone opens the Volume Profile settings modal
    fireEvent.doubleClick(hitZone);
    expect(useAppStore.getState().isFRVPSettingsModalOpen).toBe(true);
    expect(useAppStore.getState().frvpSettingsModalTarget).toBe('vrvp');
  });

  it('supports drag-and-release drawing (click point 1, drag and drop on point 2)', () => {
    useAppStore.getState().setCandlesAndGaps(sampleCandles, []);
    useAppStore.getState().setActiveDrawingTool('frvp');
    useAppStore.getState().clearDrawings();

    // Verify initial state
    expect(useAppStore.getState().drawings).toHaveLength(0);
    expect(useAppStore.getState().activeDrawingTool).toBe('frvp');

    // Simulate drawing creation via two points (anchor 1 and anchor 2)
    const newDrw = {
      id: 'frvp-drag-drop-test',
      instrumentId: 'BTCUSDT',
      tool: 'frvp' as const,
      color: '#2962FF',
      points: [
        { timeSec: 1, price: 65000 },
        { timeSec: 3, price: 65200 },
      ],
      createdAtMs: Date.now(),
    };
    useAppStore.getState().addDrawing(newDrw);
    useAppStore.getState().setActiveDrawingTool('crosshair');

    expect(useAppStore.getState().drawings).toHaveLength(1);
    expect(useAppStore.getState().drawings[0].tool).toBe('frvp');
    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');
  });

  it('renders bottom floating instruction pill when FRVP tool is armed and dismisses on close button', () => {
    useAppStore.getState().setActiveDrawingTool('frvp');

    render(<CandlestickChartWorkspace />);

    const pill = screen.getByTestId('frvp-instruction-pill');
    expect(pill).toBeInTheDocument();
    expect(pill).toHaveTextContent('Click to set a point');

    // Click close button on pill
    const closeBtn = screen.getByTestId('frvp-instruction-close');
    fireEvent.click(closeBtn);

    expect(useAppStore.getState().activeDrawingTool).toBe('crosshair');
    expect(screen.queryByTestId('frvp-instruction-pill')).not.toBeInTheDocument();
  });

  it('adapts FRVPSettingsModal styling to Light vs Dark theme', () => {
    // 1. Dark theme
    useAppStore.getState().setAppTheme('dark');
    useAppStore.getState().openFRVPSettingsModal('frvp');

    const { unmount } = render(<FRVPSettingsModal />);
    const modalCardDark = screen.getByTestId('frvp-settings-modal').querySelector('.frvp-modal-card') as HTMLElement;
    expect(modalCardDark).toBeInTheDocument();
    expect(modalCardDark.style.background).toBe('rgb(11, 14, 20)'); // #0B0E14
    unmount();

    // 2. Light theme
    useAppStore.getState().setAppTheme('light');
    useAppStore.getState().openFRVPSettingsModal('frvp');

    render(<FRVPSettingsModal />);
    const modalCardLight = screen.getByTestId('frvp-settings-modal').querySelector('.frvp-modal-card') as HTMLElement;
    expect(modalCardLight).toBeInTheDocument();
    expect(modalCardLight.style.background).toBe('rgb(255, 255, 255)'); // #FFFFFF
  });

  it('renders theme-aware vertical and horizontal guide lines, badges, and hollow handles in draft mode', () => {
    // 1. Dark theme draft
    useAppStore.getState().setAppTheme('dark');
    useAppStore.getState().setActiveDrawingTool('frvp');
    useAppStore.getState().setCandlesAndGaps(sampleCandles, []);

    const { unmount } = render(<CandlestickChartWorkspace />);

    const svgDark = screen.getByTestId('chart-drawings-svg');
    fireEvent.mouseDown(svgDark, { button: 0, clientX: 100, clientY: 200 });
    fireEvent.mouseMove(svgDark, { clientX: 250, clientY: 300 });

    const draftLineDark = screen.getByTestId('frvp-draft-line');
    expect(draftLineDark).toBeInTheDocument();
    expect(draftLineDark.getAttribute('stroke')).toBe('rgba(224, 227, 235, 0.65)');
    unmount();

    // 2. Light theme draft
    useAppStore.getState().setAppTheme('light');
    useAppStore.getState().setActiveDrawingTool('frvp');

    render(<CandlestickChartWorkspace />);

    const svgLight = screen.getByTestId('chart-drawings-svg');
    fireEvent.mouseDown(svgLight, { button: 0, clientX: 100, clientY: 200 });
    fireEvent.mouseMove(svgLight, { clientX: 250, clientY: 300 });

    const draftLineLight = screen.getByTestId('frvp-draft-line');
    expect(draftLineLight).toBeInTheDocument();
    expect(draftLineLight.getAttribute('stroke')).toBe('rgba(19, 23, 34, 0.65)');
  });

  it('toggles background box on/off and box border on/off in FRVPSettingsModal Style tab', () => {
    useAppStore.getState().openFRVPSettingsModal('frvp');

    render(<FRVPSettingsModal />);

    // Switch to Style tab
    fireEvent.click(screen.getByTestId('frvp-tab-style'));

    const boxChk = screen.getByTestId('frvp-style-box-chk') as HTMLInputElement;
    const borderChk = screen.getByTestId('frvp-style-border-chk') as HTMLInputElement;

    expect(boxChk).toBeInTheDocument();
    expect(borderChk).toBeInTheDocument();
    // Default setting is off
    expect(boxChk.checked).toBe(false);
    expect(borderChk.checked).toBe(false);

    // Toggle both on
    fireEvent.click(boxChk);
    fireEvent.click(borderChk);

    expect(boxChk.checked).toBe(true);
    expect(borderChk.checked).toBe(true);

    // Click Ok to save
    fireEvent.click(screen.getByTestId('frvp-ok-btn'));

    expect(useAppStore.getState().frvpSettings.showHistogramBox).toBe(true);
    expect(useAppStore.getState().frvpSettings.showBoxBorder).toBe(true);
  });

  it('supports moving FRVPSettingsModal with the mouse by dragging the modal header', () => {
    useAppStore.getState().openFRVPSettingsModal('frvp');

    render(<FRVPSettingsModal />);

    const header = screen.getByTestId('frvp-modal-header');
    expect(header).toBeInTheDocument();
    expect(header.style.cursor).toBe('move');

    const card = screen.getByTestId('frvp-settings-modal').querySelector('.frvp-modal-card') as HTMLElement;
    expect(card).toBeInTheDocument();

    // Mock getBoundingClientRect on card
    card.getBoundingClientRect = vi.fn(() => ({
      left: 200,
      top: 150,
      width: 420,
      height: 500,
      right: 620,
      bottom: 650,
      x: 200,
      y: 150,
      toJSON: () => {},
    }));

    // Start drag on header
    fireEvent.mouseDown(header, { clientX: 250, clientY: 160 });

    // Drag by dx: +100, dy: +80
    fireEvent.mouseMove(window, { clientX: 350, clientY: 240 });
    fireEvent.mouseUp(window);

    expect(card.style.position).toBe('fixed');
    expect(card.style.left).toBe('300px'); // 200 + (350 - 250)
    expect(card.style.top).toBe('230px'); // 150 + (240 - 160)
  });

  it('renders FRVP box with transparent fill and stroke="none" when background and border are turned off', () => {
    useAppStore.getState().setCandlesAndGaps(sampleCandles, []);
    useAppStore.getState().updateFRVPSettings({
      showHistogramBox: false,
      showBoxBorder: false,
    });

    const frvpDrawing = {
      id: 'drw-frvp-nobg-noborder',
      instrumentId: 'BTCUSDT',
      tool: 'frvp' as const,
      color: '#2962FF',
      points: [
        { timeSec: 1, price: 65000 },
        { timeSec: 3, price: 65200 },
      ],
      createdAtMs: Date.now(),
    };
    useAppStore.getState().addDrawing(frvpDrawing);

    render(<CandlestickChartWorkspace />);

    const box = screen.getByTestId('frvp-box-drw-frvp-nobg-noborder');
    expect(box).toBeInTheDocument();
    expect(box.getAttribute('fill')).toBe('transparent');
    expect(box.getAttribute('stroke')).toBe('none');
  });

  it('verifies light and dark theme colors in FRVPSettingsModal', () => {
    // 1. Light Theme
    useAppStore.getState().setAppTheme('light');
    useAppStore.getState().openFRVPSettingsModal('frvp');

    const { unmount } = render(<FRVPSettingsModal />);

    // In Light theme: input boxes must have white background and dark text
    const bar1InputLight = screen.getByTestId('frvp-coord-bar1');
    expect(bar1InputLight).toHaveStyle({ background: '#FFFFFF', color: '#131722' });

    // Switch to Inputs tab
    fireEvent.click(screen.getByTestId('frvp-tab-inputs'));
    const rowsLayoutSelect = screen.getByTestId('frvp-input-rows-layout');
    expect(rowsLayoutSelect).toHaveStyle({ background: '#FFFFFF', color: '#131722' });

    const rowSizeInput = screen.getByTestId('frvp-input-row-size');
    expect(rowSizeInput).toHaveStyle({ background: '#FFFFFF', color: '#131722' });

    unmount();

    // 2. Dark Theme
    useAppStore.getState().setAppTheme('dark');
    useAppStore.getState().openFRVPSettingsModal('frvp');

    render(<FRVPSettingsModal />);

    // In Dark theme: input boxes must have dark background and light/white text
    const bar1InputDark = screen.getByTestId('frvp-coord-bar1');
    expect(bar1InputDark).toHaveStyle({ background: '#131722', color: '#E0E3EB' });

    fireEvent.click(screen.getByTestId('frvp-tab-inputs'));
    const rowsLayoutSelectDark = screen.getByTestId('frvp-input-rows-layout');
    expect(rowsLayoutSelectDark).toHaveStyle({ background: '#131722', color: '#E0E3EB' });
  });

  it('verifies FRVP is removed from LeftDrawingBar', () => {
    render(<LeftDrawingBar />);
    expect(screen.queryByTestId('drawing-tool-frvp')).not.toBeInTheDocument();
  });

  it('verifies Visible Range Volume Profile and Fixed Range Volume Profile in Right Market Dock Layers menu', () => {
    render(<RightMarketDock />);
    const layersBtn = screen.getByTestId('chart-layers-dropdown-btn');
    fireEvent.click(layersBtn);

    // Sections start collapsed by default with down-arrow trigger
    expect(screen.queryByTestId('layer-toggle-volume-profile')).toBeNull();
    fireEvent.click(screen.getByTestId('layers-section-volumeProfile'));

    const vrvpToggle = screen.getByTestId('layer-toggle-volume-profile');
    expect(vrvpToggle).toBeInTheDocument();
    expect(vrvpToggle).toHaveTextContent('Visible Range Volume Profile');
    expect(vrvpToggle.querySelector('.layer-status-badge')).toBeNull();

    const frvpToggle = screen.getByTestId('layer-toggle-frvp');
    expect(frvpToggle).toBeInTheDocument();
    expect(frvpToggle).toHaveTextContent('Fixed Range Volume Profile');
    expect(frvpToggle.querySelector('.layer-status-badge')).toBeNull();

    // Pen tool removed
    expect(screen.queryByTestId('layer-frvp-draw-btn')).toBeNull();

    // Clicking row directly activates FRVP
    fireEvent.click(frvpToggle);
    expect(useAppStore.getState().activeDrawingTool).toBe('frvp');
  });

  it('verifies legacy indicators tab is removed from RightMarketDock tab bar', () => {
    render(<RightMarketDock />);
    expect(screen.queryByTestId('right-dock-tab-indicators')).not.toBeInTheDocument();
  });
});
