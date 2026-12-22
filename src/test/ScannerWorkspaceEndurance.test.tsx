import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { useAppStore } from '../store/useAppStore';

describe('ISTS-6.6 — Frontend Scanner Endurance & High-Volume Stability', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'scanner',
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

  it('preserves active workspace state across rapid switcher toggles', () => {
    const { unmount } = render(<TopToolbar />);
    const chartTab = screen.getByTestId('workspace-nav-chart');
    const scannerTab = screen.getByTestId('workspace-nav-scanner');

    // Rapid toggle 10 times
    for (let i = 0; i < 10; i++) {
      fireEvent.click(chartTab);
      expect(useAppStore.getState().activeWorkspace).toBe('chart');
      fireEvent.click(scannerTab);
      expect(useAppStore.getState().activeWorkspace).toBe('scanner');
    }

    unmount();
  });
});
