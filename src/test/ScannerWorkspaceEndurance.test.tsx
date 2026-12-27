import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { BottomTradingLeftTabs } from '../components/layout/BottomTradingDockControls';
import { useAppStore } from '../store/useAppStore';

describe('ISTS-6.6 — Frontend Scanner Endurance & High-Volume Stability', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
        isPaperBottomPanelOpen: false,
        bottomTradingMode: 'paper',
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        scanners: [],
        scannerStatuses: {},
        selectedScannerId: null,
        scannerConfigToEdit: null,
        inspectedAlertEvent: null,
      });
    });
    vi.clearAllMocks();
  });

  it('preserves active workspace state across rapid bottom-bar Scanner toggles', () => {
    const { unmount } = render(
      <>
        <TopToolbar />
        <BottomTradingLeftTabs />
      </>,
    );
    const scannerBtn = screen.getByTestId('bottom-panel-scanner-pill');

    // Return from full-tab scanner to chart via TopToolbar Back-to-Chart
    fireEvent.click(screen.getByTestId('workspace-nav-chart'));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');

    // Rapid Scanner upper tab open/close toggle 10 times without duplicating tabs
    for (let i = 0; i < 10; i++) {
      fireEvent.click(scannerBtn);
      expect(useAppStore.getState().activeWorkspace).toBe('scanner');
      expect(useAppStore.getState().chartTabs.filter((t) => t.tabType === 'scanner')).toHaveLength(1);
      fireEvent.click(scannerBtn);
      expect(useAppStore.getState().activeWorkspace).toBe('chart');
    }

    unmount();
  });
});
