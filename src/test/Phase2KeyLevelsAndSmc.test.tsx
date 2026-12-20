import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { OrderflowMarkersCanvasOverlay } from '../components/chart/OrderflowMarkersCanvasOverlay';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { useAppStore } from '../store/useAppStore';

describe('Removed Overlays & Streamlined Indicators Verification', () => {
  beforeEach(() => {
    try {
      window.localStorage.clear();
    } catch {
      // Ignore node localStorage warning
    }
    useAppStore.setState({
      isIndicatorsModalOpen: false,
      indicators: [],
      drawings: [],
    });
  });

  it('keeps all removed indicators & overlays completely absent from IndicatorsModal and supports clean Delete All Indicators', () => {
    useAppStore.setState({ isIndicatorsModalOpen: true });
    render(
      <>
        <IndicatorsModal />
        <LeftDrawingBar />
      </>,
    );

    const removedIds = [
      'key_structural_levels',
      'atas_cluster_search',
      'smart_money_concepts',
      'bar_statistics',
      'pvp',
      'fixed_range_dp',
      'anchored_delta_profile',
      'wma',
      'hma',
      'stoch',
      'adx',
      'ichimoku',
      'obv',
      'pivot',
      'bar_delta',
    ];

    for (const tabId of ['indicators-pill-indicators', 'indicators-pill-profiles', 'indicators-pill-delta_profiles']) {
      fireEvent.click(screen.getByTestId(tabId));
      for (const id of removedIds) {
        expect(screen.queryByTestId(`script-row-${id}`), `${id} should be removed in ${tabId}`).toBeNull();
      }
    }

    // Core indicators remain available and deletable from LeftDrawingBar
    fireEvent.click(screen.getByTestId('indicators-pill-indicators'));
    fireEvent.click(screen.getByTestId('script-row-ema'));
    expect(useAppStore.getState().indicators.some((i) => i.typeId === 'ema')).toBe(true);

    const deleteBtn = screen.getByTestId('drawing-action-delete') as HTMLButtonElement;
    expect(deleteBtn.disabled).toBe(false);
    fireEvent.click(deleteBtn);
    fireEvent.click(screen.getByTestId('drawing-delete-indicators-btn'));
    expect(useAppStore.getState().indicators).toHaveLength(0);
  });

  it('renders Eye/Hide toggle on Delta Divergence HUD row while keeping removed overlays absent', () => {
    const portalEl = document.createElement('div');
    document.body.appendChild(portalEl);
    const dummyCtrlRef = { current: null };

    const ofmState = {
      ...useAppStore.getState().orderflowMarkersSettings,
      dynamicLevelsEnabled: true,
      absorptionMarkersEnabled: true,
      divergenceMarkersEnabled: true,
    };

    const onUpdateOfm = (patch: Partial<typeof ofmState>) => Object.assign(ofmState, patch);

    render(
      <OrderflowMarkersCanvasOverlay
        controllerRef={dummyCtrlRef}
        plotBounds={{ left: 0, top: 0, width: 800, height: 500 }}
        candles={[]}
        instrument={null}
        settings={ofmState}
        appTheme="dark"
        onUpdateSettings={onUpdateOfm}
        hudPortalContainer={portalEl}
      />,
    );

    expect(screen.queryByTestId('indicator-status-key-levels')).toBeNull();
    expect(screen.queryByTestId('indicator-status-smc')).toBeNull();
    expect(screen.queryByTestId('indicator-status-cluster-search')).toBeNull();
    expect(screen.queryByTestId('indicator-status-dynamic-levels')).toBeNull();
    expect(screen.queryByTestId('indicator-status-absorption-iceberg')).toBeNull();

    fireEvent.click(screen.getByTestId('divergence-hide-btn'));
    expect(ofmState.divergenceMarkersHidden).toBe(true);

    portalEl.remove();
  });
});
