import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
import { IndicatorQuickToolbar } from '../components/chart/IndicatorQuickToolbar';
import { VolumeProfileQuickToolbar } from '../components/chart/VolumeProfileQuickToolbar';
import {
  CandlestickChartWorkspace,
  getSmoothPathD,
} from '../components/chart/CandlestickChartWorkspace';
import { ChartIndicatorStatusList } from '../components/chart/ChartLiveOverlays';
import { ChartLeftIndicatorStack } from '../components/chart/workspace/ChartLeftIndicatorStack';
import {
  DEFAULT_VOLUME_BUBBLE_SETTINGS,
  DEFAULT_VOLUME_PROFILE_SETTINGS,
  DEFAULT_SVP_SETTINGS,
} from '../types/market';

describe('Indicator & Volume Profile Selection & Deletion', () => {
  beforeEach(() => {
    useAppStore.setState({
      selectedIndicatorId: null,
      selectedVolumeProfileId: null,
      indicators: [
        {
          id: 'ind-vwap-1',
          typeId: 'vwap',
          name: 'VWAP',
          enabled: true,
          color: '#2962FF',
          lineWidth: 2,
          source: 'hlc3',
          period: 'Session',
          params: {},
        },
        {
          id: 'ind-ema-1',
          typeId: 'ema',
          name: 'EMA 20',
          enabled: true,
          color: '#FF6D00',
          lineWidth: 1,
          params: { period: 20 },
        },
      ],
      volumeProfileSettings: {
        ...DEFAULT_VOLUME_PROFILE_SETTINGS,
        enabled: true,
      },
      svpSettings: {
        ...DEFAULT_SVP_SETTINGS,
        enabled: true,
      },
    });
  });

  it('selects indicator and removes it via IndicatorQuickToolbar delete button', () => {
    const ind = useAppStore.getState().indicators[0];
    useAppStore.getState().setSelectedIndicatorId(ind.id);
    expect(useAppStore.getState().selectedIndicatorId).toBe('ind-vwap-1');

    const onDelete = vi.fn(() => {
      useAppStore.getState().removeIndicator(ind.id);
      useAppStore.getState().setSelectedIndicatorId(null);
    });
    const onOpenSettings = vi.fn();
    const onUpdate = vi.fn();
    const onClose = vi.fn();

    render(
      <IndicatorQuickToolbar
        indicator={ind}
        onUpdate={onUpdate}
        onOpenSettings={onOpenSettings}
        onDelete={onDelete}
        onClose={onClose}
      />
    );

    expect(screen.getByTestId('indicator-quick-toolbar')).toBeDefined();
    expect(screen.getByText('VWAP')).toBeDefined();

    const delBtn = screen.getByTestId('indicator-quick-delete-btn');
    fireEvent.click(delBtn);

    expect(onDelete).toHaveBeenCalled();
    expect(useAppStore.getState().indicators.some((i) => i.id === 'ind-vwap-1')).toBe(false);
    expect(useAppStore.getState().selectedIndicatorId).toBeNull();
  });

  it('selects volume profile and removes it via removeSelectedVolumeProfile for VRVP and SVP', () => {
    // VRVP
    useAppStore.getState().setSelectedVolumeProfileId('vrvp');
    expect(useAppStore.getState().selectedVolumeProfileId).toBe('vrvp');

    const onDelVrvp = vi.fn(() => {
      useAppStore.getState().removeSelectedVolumeProfile('vrvp');
    });

    const { unmount } = render(
      <VolumeProfileQuickToolbar
        target="vrvp"
        onOpenSettings={vi.fn()}
        onDelete={onDelVrvp}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId('volume-profile-quick-toolbar')).toBeDefined();
    expect(screen.getByText('Visible Range Volume Profile')).toBeDefined();

    fireEvent.click(screen.getByTestId('volume-profile-quick-delete-btn'));
    expect(onDelVrvp).toHaveBeenCalled();
    expect(useAppStore.getState().volumeProfileSettings.enabled).toBe(false);
    expect(useAppStore.getState().selectedVolumeProfileId).toBeNull();

    unmount();

    // SVP
    useAppStore.getState().setSelectedVolumeProfileId('svp');
    useAppStore.getState().removeSelectedVolumeProfile('svp');
    expect(useAppStore.getState().svpSettings.enabled).toBe(false);
    expect(useAppStore.getState().selectedVolumeProfileId).toBeNull();
  });

  it('verifies smooth bezier brush curve calculation without stepped/jagged path', () => {
    // Empty & single points
    expect(getSmoothPathD([])).toBe('');
    expect(getSmoothPathD([{ x: 10, y: 10 }])).toBe('M 10.0 10.0 L 10.0 10.0');

    // 2 points
    expect(getSmoothPathD([{ x: 10, y: 10 }, { x: 20, y: 30 }])).toBe('M 10.0 10.0 L 20.0 30.0');

    // Multi-point smooth curve produces quadratic bezier segments Q xc yc, x y
    const points = [
      { x: 10, y: 20 },
      { x: 15, y: 25 },
      { x: 22, y: 35 },
      { x: 30, y: 50 },
      { x: 45, y: 40 },
    ];
    const pathD = getSmoothPathD(points);
    expect(pathD.startsWith('M 10.0 20.0')).toBe(true);
    expect(pathD).toContain('Q');
    // Ensure smooth midpoint curves are rendered
    expect(pathD.split('Q').length).toBeGreaterThan(2);
  });

  it('selects any indicator pill on click (standard, Compare, SVP, Big Trade Bubbles, HTF) with visual selected state', () => {
    useAppStore.setState({
      selectedIndicatorId: null,
      selectedVolumeProfileId: null,
      compareOverlayConfig: {
        ...useAppStore.getState().compareOverlayConfig,
        enabled: true,
        benchmarkSymbol: 'ETHUSDT',
      },
      volumeBubbleSettings: {
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
        enabled: true,
      },
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        statusShowIndicatorTitles: true,
        statusShowIndicatorInputs: true,
        showHtfCandles: true,
        eventsShowEconomic: true,
      },
    });

    const st = useAppStore.getState();
    const { rerender } = render(
      <ChartLeftIndicatorStack
        chartSettings={st.chartSettings}
        updateChartSettings={st.updateChartSettings}
        isPaperBuySellWidgetOpen={false}
        isFootprintActive={false}
        isCandleVisible={true}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        indicators={st.indicators}
        precomputedIndicatorMap={new Map()}
        candles={[]}
        activeTimeframe="15m"
        effectivePrecision={2}
        toggleIndicator={st.toggleIndicator}
        openIndicatorSettingsModal={st.openIndicatorSettingsModal}
        removeIndicator={st.removeIndicator}
        svpSettings={st.svpSettings}
        openFRVPSettingsModal={st.openFRVPSettingsModal}
        updateSVPSettings={st.updateSVPSettings}
        toggleSVP={st.toggleSVP}
        pvpSettings={st.pvpSettings}
        updatePVPSettings={st.updatePVPSettings}
        togglePVP={st.togglePVP}
        volumeBubbleSettings={st.volumeBubbleSettings}
        updateVolumeBubbleSettings={st.updateVolumeBubbleSettings}
        toggleVolumeBubbles={st.toggleVolumeBubbles}
        setVolumeBubbleSettingsModalOpen={st.setVolumeBubbleSettingsModalOpen}
        visibleDrawings={[]}
        selectedDrawing={null}
        frdpSettings={st.frdpSettings}
        openDeltaProfileSettingsModal={st.openDeltaProfileSettingsModal}
        updateFRDPSettings={st.updateFRDPSettings}
        adpSettings={st.adpSettings}
        updateADPSettings={st.updateADPSettings}
        avpSettings={DEFAULT_VOLUME_PROFILE_SETTINGS}
        updateAVPSettings={st.updateAVPSettings}
        drawings={[]}
        removeDrawing={st.removeDrawing}
        setSelectedDrawingId={st.setSelectedDrawingId}
        setLeftIndicatorStackEl={vi.fn()}
      />,
    );

    // 1. Click EMA indicator pill -> selects ind-ema-1
    const emaPill = screen.getByTestId('indicator-status-ind-ema-1');
    fireEvent.click(emaPill);
    expect(useAppStore.getState().selectedIndicatorId).toBe('ind-ema-1');
    expect(emaPill.className).toContain('selected');

    // 2. Click Compare pill -> selects __overlay:compare
    const comparePill = screen.getByTestId('indicator-status-compare-overlay');
    fireEvent.click(comparePill);
    expect(useAppStore.getState().selectedIndicatorId).toBe('__overlay:compare');

    // 3. Click Big Trade Bubbles pill -> selects __overlay:volume_bubbles
    const bubblesPill = screen.getByTestId('indicator-status-volume-bubbles');
    fireEvent.click(bubblesPill);
    expect(useAppStore.getState().selectedIndicatorId).toBe('__overlay:volume_bubbles');

    // 4. Click SVP pill -> selects volumeProfileId 'svp' and clears selectedIndicatorId
    const svpPill = screen.getByTestId('indicator-status-svp');
    fireEvent.click(svpPill);
    expect(useAppStore.getState().selectedVolumeProfileId).toBe('svp');
    expect(useAppStore.getState().selectedIndicatorId).toBeNull();

    // 5. Click HTF Candles pill -> selects __overlay:htf_candles
    const htfPill = screen.getByTestId('indicator-status-htf-candles');
    fireEvent.click(htfPill);
    expect(useAppStore.getState().selectedIndicatorId).toBe('__overlay:htf_candles');
    expect(useAppStore.getState().selectedVolumeProfileId).toBeNull();

    // Re-render sanity for ChartIndicatorStatusList standalone
    rerender(
      <ChartIndicatorStatusList
        indicators={useAppStore.getState().indicators}
        precomputedIndicators={new Map()}
        candles={[]}
        effectivePrecision={2}
        showTitle={true}
        showInputs={true}
        showValues={false}
        topPx={0}
        leftPx={0}
        onToggleIndicator={st.toggleIndicator}
        onOpenSettings={st.openIndicatorSettingsModal}
        onRemoveIndicator={st.removeIndicator}
      />,
    );
    fireEvent.click(screen.getByTestId('indicator-status-ind-vwap-1'));
    expect(useAppStore.getState().selectedIndicatorId).toBe('ind-vwap-1');
  });

  it('deletes any selected indicator, profile, built-in overlay, COT sub-pane, or Python overlay on Delete/Backspace key', () => {
    useAppStore.setState({
      activeWorkspace: 'chart',
      authState: 'AUTHENTICATED',
      selectedIndicatorId: null,
      selectedVolumeProfileId: null,
      selectedDrawingId: null,
      isIndicatorsModalOpen: false,
      isSettingsModalOpen: false,
      volumeBubbleSettings: { ...DEFAULT_VOLUME_BUBBLE_SETTINGS, enabled: true },
      compareOverlayConfig: {
        ...useAppStore.getState().compareOverlayConfig,
        enabled: true,
        benchmarkSymbol: 'BTCUSDT',
      },
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showHtfCandles: true,
        showCotSubPane: true,
      },
      activePythonOverlays: [
        {
          scriptId: 'py-script-1',
          scriptName: 'Custom RSI',
          plots: [],
          markers: [],
        },
      ],
    });

    const { unmount } = render(<CandlestickChartWorkspace />);

    // 1. Select standard indicator (EMA 20) & press Delete -> removed!
    useAppStore.getState().setSelectedIndicatorId('ind-ema-1');
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(useAppStore.getState().indicators.some((i) => i.id === 'ind-ema-1')).toBe(false);
    expect(useAppStore.getState().selectedIndicatorId).toBeNull();

    // 2. Select Big Trade Bubbles & press Delete -> turned off!
    useAppStore.getState().setSelectedIndicatorId('__overlay:volume_bubbles');
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(useAppStore.getState().volumeBubbleSettings.enabled).toBe(false);
    expect(useAppStore.getState().selectedIndicatorId).toBeNull();

    // 3. Select Compare overlay & press Backspace -> turned off!
    useAppStore.getState().setSelectedIndicatorId('__overlay:compare');
    fireEvent.keyDown(window, { key: 'Backspace' });
    expect(useAppStore.getState().compareOverlayConfig.enabled).toBe(false);
    expect(useAppStore.getState().selectedIndicatorId).toBeNull();

    // 4. Select HTF Candles & press Delete -> turned off!
    useAppStore.getState().setSelectedIndicatorId('__overlay:htf_candles');
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(useAppStore.getState().chartSettings.showHtfCandles).toBe(false);

    // 5. Select COT Sub-Pane & press Delete -> turned off!
    useAppStore.getState().setSelectedIndicatorId('__overlay:cot');
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(useAppStore.getState().chartSettings.showCotSubPane).toBe(false);

    // 6. Select Python Script overlay & press Delete -> removed!
    useAppStore.getState().setSelectedIndicatorId('py:py-script-1');
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(useAppStore.getState().activePythonOverlays).toHaveLength(0);

    // 7. Select SVP volume profile & press Delete -> turned off!
    useAppStore.getState().setSelectedVolumeProfileId('svp');
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(useAppStore.getState().svpSettings.enabled).toBe(false);
    expect(useAppStore.getState().selectedVolumeProfileId).toBeNull();

    unmount();
  });

  it('hides indicators without strikethrough text-decoration and toggles multiple-indicator collapse cleanly', () => {
    try {
      window.localStorage.removeItem('insiderview.indicatorStackCollapsed');
    } catch {
      // ignore
    }

    useAppStore.setState({
      indicators: [
        {
          id: 'ind-vwap-1',
          typeId: 'vwap',
          name: 'VWAP',
          enabled: false, // hidden indicator!
          color: '#2962FF',
          lineWidth: 2,
          source: 'hlc3',
          period: 'Session',
          params: {},
        },
        {
          id: 'ind-ema-1',
          typeId: 'ema',
          name: 'EMA 20',
          enabled: true,
          color: '#FF6D00',
          lineWidth: 1,
          params: { period: 20 },
        },
      ],
      svpSettings: {
        ...DEFAULT_SVP_SETTINGS,
        enabled: true,
        hidden: true, // hidden overlay!
      },
      volumeBubbleSettings: {
        ...DEFAULT_VOLUME_BUBBLE_SETTINGS,
        enabled: true,
        hidden: true,
      },
      volumeProfileSettings: {
        ...DEFAULT_VOLUME_PROFILE_SETTINGS,
        enabled: false,
      },
      compareOverlayConfig: {
        ...useAppStore.getState().compareOverlayConfig,
        enabled: false,
      },
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        statusShowIndicatorTitles: true,
        statusShowIndicatorInputs: true,
        showHtfCandles: false,
        eventsShowEconomic: false,
        showPeriodSeparators: false,
        showDayBreak: false,
        showWeekBreak: false,
        showMonthBreak: false,
      },
    });

    const st = useAppStore.getState();
    render(
      <ChartLeftIndicatorStack
        chartSettings={st.chartSettings}
        updateChartSettings={st.updateChartSettings}
        isPaperBuySellWidgetOpen={false}
        isFootprintActive={false}
        isCandleVisible={true}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        indicators={st.indicators}
        precomputedIndicatorMap={new Map()}
        candles={[]}
        activeTimeframe="15m"
        effectivePrecision={2}
        toggleIndicator={st.toggleIndicator}
        openIndicatorSettingsModal={st.openIndicatorSettingsModal}
        removeIndicator={st.removeIndicator}
        svpSettings={st.svpSettings}
        openFRVPSettingsModal={st.openFRVPSettingsModal}
        updateSVPSettings={st.updateSVPSettings}
        toggleSVP={st.toggleSVP}
        pvpSettings={st.pvpSettings}
        updatePVPSettings={st.updatePVPSettings}
        togglePVP={st.togglePVP}
        volumeBubbleSettings={st.volumeBubbleSettings}
        updateVolumeBubbleSettings={st.updateVolumeBubbleSettings}
        toggleVolumeBubbles={st.toggleVolumeBubbles}
        setVolumeBubbleSettingsModalOpen={st.setVolumeBubbleSettingsModalOpen}
        visibleDrawings={[]}
        selectedDrawing={null}
        frdpSettings={st.frdpSettings}
        openDeltaProfileSettingsModal={st.openDeltaProfileSettingsModal}
        updateFRDPSettings={st.updateFRDPSettings}
        adpSettings={st.adpSettings}
        updateADPSettings={st.updateADPSettings}
        avpSettings={st.avpSettings}
        updateAVPSettings={st.updateAVPSettings}
        drawings={[]}
        removeDrawing={st.removeDrawing}
        setSelectedDrawingId={st.setSelectedDrawingId}
        setLeftIndicatorStackEl={vi.fn()}
      />,
    );

    // 1. Verify hidden indicator names have NO strikethrough (`line-through`)
    const vwapTitle = screen.getByText('VWAP');
    expect(vwapTitle.style.textDecoration).not.toBe('line-through');
    const svpTitle = screen.getByText('Session Volume Profile');
    expect(svpTitle.style.textDecoration).not.toBe('line-through');

    // 2. Verify TradingView-style chevron collapse button sits below the legend when expanded (no count clutter)
    const toggleBtn = screen.getByTestId('indicator-stack-collapse-toggle');
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    expect(toggleBtn.getAttribute('title')).toBe('Hide indicator legend');
    expect(screen.queryByTestId('indicator-stack-count')).toBeNull();

    const itemsWrap = screen.getByTestId('indicator-stack-items');
    expect(itemsWrap.style.display).toBe('flex');

    // 3. Click collapse -> hides all indicator pills cleanly and shows compact chevron + count (4)
    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(toggleBtn.getAttribute('title')).toBe('Show indicator legend (4)');
    expect(screen.getByTestId('indicator-stack-count').textContent).toBe('4');
    expect(itemsWrap.style.display).toBe('none');

    // 4. Click expand -> restores all indicator pills cleanly
    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    expect(itemsWrap.style.display).toBe('flex');
  });
});
