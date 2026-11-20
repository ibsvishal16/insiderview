import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { useAppStore } from '../store/useAppStore';

describe('TopToolbar — Icon-Only Chart Type & Timeframe Overflow Slider', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        activeChartType: 'candlestick',
        activeTimeframe: '5s',
        favoriteTimeframes: ['5s', '15s', '1m', '3m', '5m', '15m', '30m', '1h', '2h', '3h', '4h', '6h', '8h', '12h', '1D'],
        customTimeframes: [],
        favoriteChartTypes: ['candlestick'],
        selectedSymbol: 'USOIL',
        selectedInstrumentId: 'EXNESS:USOIL',
      });
    });
  });

  it('renders chart type dropdown button with ONLY icon and no text (no "Candles" text)', () => {
    render(<TopToolbar />);
    const chartTypeBtn = screen.getByTestId('chart-type-dropdown-btn');
    expect(chartTypeBtn).toBeInTheDocument();

    // Must NOT contain text like "Candles" or "Vol Candles"
    expect(chartTypeBtn.textContent?.trim()).toBe('');

    // Must NOT have a favorite star button attached to the candle trigger
    expect(screen.queryByTestId('chart-type-favorite-btn')).not.toBeInTheDocument();

    // Must contain SVG icon
    const svgIcon = chartTypeBtn.querySelector('svg');
    expect(svgIcon).not.toBeNull();
  });

  it('updates chart type on option click while keeping the trigger button icon-only with zero text', () => {
    render(<TopToolbar />);
    const chartTypeBtn = screen.getByTestId('chart-type-dropdown-btn');

    fireEvent.click(chartTypeBtn);
    const volCandlesOption = screen.getByTestId('chart-type-menu-option-volume-candles');
    expect(volCandlesOption).toHaveTextContent('Volume Candles');

    fireEvent.click(volCandlesOption);
    expect(useAppStore.getState().activeChartType).toBe('volume-candles');

    // Trigger button must still have NO text (icon only)
    expect(chartTypeBtn.textContent?.trim()).toBe('');
    expect(chartTypeBtn).toHaveAttribute('title', expect.stringContaining('Volume Candles'));
  });

  it('renders timeframe slider wrapper containing the favorite timeframes strip', () => {
    render(<TopToolbar />);
    const strip = screen.getByTestId('favorite-timeframes-strip');
    expect(strip).toBeInTheDocument();
    expect(strip.closest('.tf-slider-wrapper')).toBeInTheDocument();

    // All favorite timeframes must be rendered
    expect(screen.getAllByText('5s').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('15s')).toBeInTheDocument();
    expect(screen.getByText('1m')).toBeInTheDocument();
    expect(screen.getByText('1D')).toBeInTheDocument();
  });

  it('handles wheel scroll on timeframe strip without errors', () => {
    render(<TopToolbar />);
    const strip = screen.getByTestId('favorite-timeframes-strip');

    // Emulate wheel event on strip
    fireEvent.wheel(strip, { deltaY: 50 });
    expect(strip).toBeInTheDocument();
  });

  it('renders Camera snapshot tool button and opens snapshot menu with download and copy options', async () => {
    render(<TopToolbar />);
    const cameraBtn = screen.getByTestId('toolbar-camera-button');
    expect(cameraBtn).toBeInTheDocument();
    expect(cameraBtn).toHaveAttribute('title', expect.stringContaining('snapshot'));

    // Menu is closed initially
    expect(screen.queryByTestId('camera-snapshot-menu')).not.toBeInTheDocument();

    // Click camera button to open menu
    fireEvent.click(cameraBtn);
    expect(screen.getByTestId('camera-snapshot-menu')).toBeInTheDocument();
    expect(screen.getByTestId('camera-download-btn')).toBeInTheDocument();
    expect(screen.getByTestId('camera-copy-btn')).toBeInTheDocument();

    // Escape closes the menu
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('camera-snapshot-menu')).not.toBeInTheDocument();
  });

  it('opens user profile dropdown and reveals Chart Settings and Chart Snapshot options', () => {
    render(<TopToolbar />);
    const userBadge = screen.getByTestId('titlebar-user-badge');
    expect(userBadge).toBeInTheDocument();

    // Click to open user dropdown
    fireEvent.click(userBadge);

    expect(screen.getByTestId('user-profile-dropdown')).toBeInTheDocument();
    expect(screen.getByTestId('menu-chart-settings-btn')).toBeInTheDocument();
    expect(screen.getByTestId('menu-camera-download-btn')).toBeInTheDocument();
    expect(screen.getByTestId('menu-camera-copy-btn')).toBeInTheDocument();

    // Clicking Chart Settings opens settings modal
    fireEvent.click(screen.getByTestId('menu-chart-settings-btn'));
    expect(useAppStore.getState().isSettingsModalOpen).toBe(true);
  });
});
