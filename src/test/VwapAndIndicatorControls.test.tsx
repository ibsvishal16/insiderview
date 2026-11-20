import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { IndicatorSettingsModal } from '../components/chart/IndicatorSettingsModal';
import type { CanonicalCandle } from '../types/market';

function makeMockCandles(count = 40): CanonicalCandle[] {
  const baseTime = 1700000000000;
  return Array.from({ length: count }, (_, i) => ({
    symbol: 'BTCUSDT',
    timeframe: '1h',
    source: 'TEST',
    ingestedAt: '2026-11-14T12:00:00Z',
    isComplete: true,
    openTimeMs: baseTime + i * 3600000,
    closeTimeMs: baseTime + (i + 1) * 3600000 - 1,
    open: 65000 + i * 10,
    high: 65050 + i * 10,
    low: 64980 + i * 10,
    close: 65020 + i * 10,
    volume: 100 + i * 5,
    isClosed: true,
  }));
}

describe('VWAP Settings Modal & Indicator Status Legend Controls', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        candles: makeMockCandles(50),
        indicators: [
          {
            id: 'vwap-1',
            typeId: 'vwap',
            name: 'VWAP',
            enabled: true,
            color: '#2962FF',
            lineWidth: 2,
            lineStyle: 'solid',
            source: 'hlc3',
            period: 'Session',
            resetTimezone: 'UTC',
            params: {},
          },
          {
            id: 'ema-1',
            typeId: 'ema',
            name: 'EMA (20)',
            enabled: true,
            color: '#F59E0B',
            lineWidth: 2,
            lineStyle: 'solid',
            params: { period: 20 },
          },
        ],
        isIndicatorSettingsModalOpen: false,
        editingIndicatorId: null,
      });
    });
  });

  it('renders hide, setting, and remove buttons for every applied indicator in the chart title row', () => {
    render(
      <div>
        <CandlestickChartWorkspace />
        <IndicatorSettingsModal />
      </div>,
    );

    // Indicator status rows exist for both VWAP and EMA
    expect(screen.getByTestId('indicator-status-vwap-1')).toBeInTheDocument();
    expect(screen.getByTestId('indicator-status-ema-1')).toBeInTheDocument();

    // Check action buttons for VWAP
    expect(screen.getByTestId('indicator-hide-btn-vwap-1')).toBeInTheDocument();
    expect(screen.getByTestId('indicator-settings-btn-vwap-1')).toBeInTheDocument();
    expect(screen.getByTestId('indicator-remove-btn-vwap-1')).toBeInTheDocument();

    // Check action buttons for EMA
    expect(screen.getByTestId('indicator-hide-btn-ema-1')).toBeInTheDocument();
    expect(screen.getByTestId('indicator-settings-btn-ema-1')).toBeInTheDocument();
    expect(screen.getByTestId('indicator-remove-btn-ema-1')).toBeInTheDocument();

    // 1. Click Hide on EMA -> disables EMA without deleting it
    fireEvent.click(screen.getByTestId('indicator-hide-btn-ema-1'));
    expect(useAppStore.getState().indicators.find((i) => i.id === 'ema-1')?.enabled).toBe(false);

    // Click Show on EMA -> re-enables EMA
    fireEvent.click(screen.getByTestId('indicator-hide-btn-ema-1'));
    expect(useAppStore.getState().indicators.find((i) => i.id === 'ema-1')?.enabled).toBe(true);

    // 2. Click Remove (Cut) on EMA -> removes EMA cleanly
    fireEvent.click(screen.getByTestId('indicator-remove-btn-ema-1'));
    expect(useAppStore.getState().indicators.some((i) => i.id === 'ema-1')).toBe(false);
  });

  it('opens VWAP settings modal on double-click of VWAP title and configures Options, Appearance & View', () => {
    render(<CandlestickChartWorkspace />);

    // Double-clicking the VWAP title opens VWAP settings modal
    fireEvent.doubleClick(screen.getByTestId('indicator-status-vwap-1'));
    expect(screen.getByTestId('indicator-settings-modal')).toBeInTheDocument();
    expect(screen.getByTestId('indicator-settings-title')).toHaveTextContent('VWAP');

    // Tab 1: Options (Source, Period, TimeZone, Deviations)
    expect(screen.getByTestId('vwap-source-trigger')).toHaveTextContent('HLC3');
    expect(screen.getByTestId('vwap-period-trigger')).toHaveTextContent('Session');
    expect(screen.getByTestId('vwap-timezone-trigger')).toHaveTextContent('UTC');

    // Switch Source to Close
    fireEvent.click(screen.getByTestId('vwap-source-trigger'));
    fireEvent.click(screen.getByTestId('vwap-source-opt-close'));
    expect(screen.getByTestId('vwap-source-trigger')).toHaveTextContent('Close');

    // Switch Period to Weekly
    fireEvent.click(screen.getByTestId('vwap-period-trigger'));
    fireEvent.click(screen.getByTestId('vwap-period-opt-Weekly'));
    expect(screen.getByTestId('vwap-period-trigger')).toHaveTextContent('Weekly');

    // Change Band #1 multiplier
    const band1Mult = screen.getByTestId('vwap-band1-mult');
    fireEvent.change(band1Mult, { target: { value: '1.5' } });

    // Tab 2: Appearance
    fireEvent.click(screen.getByTestId('indicator-tab-appearance'));
    expect(screen.getByTestId('indicator-toggle-last-value')).toBeInTheDocument();
    expect(screen.getByTestId('indicator-toggle-name')).toBeInTheDocument();
    expect(screen.getByTestId('vwap-toggle-band1')).toBeChecked();
    expect(screen.getByTestId('vwap-toggle-band2')).toBeChecked();
    expect(screen.getByTestId('vwap-toggle-fill')).toBeInTheDocument();

    // Change line width
    fireEvent.click(screen.getByTestId('indicator-width-trigger'));
    fireEvent.click(screen.getByTestId('indicator-width-opt-3'));

    // Tab 3: View (Timeframe Visibility matching reference Image 2)
    fireEvent.click(screen.getByTestId('indicator-tab-view'));
    expect(screen.getByTestId('indicator-view-seconds')).toBeChecked();
    expect(screen.getByTestId('indicator-view-minutes')).toBeChecked();
    expect(screen.getByTestId('indicator-view-hours')).toBeChecked();
    expect(screen.getByTestId('indicator-view-days')).toBeChecked();
    expect(screen.getByTestId('indicator-view-weeks')).toBeChecked();
    expect(screen.getByTestId('indicator-view-months')).toBeChecked();

    // Click OK / Apply
    fireEvent.click(screen.getByTestId('indicator-settings-apply-btn'));
    expect(screen.queryByTestId('indicator-settings-modal')).not.toBeInTheDocument();

    // Verify updates applied in store
    const vwapInd = useAppStore.getState().indicators.find((i) => i.id === 'vwap-1');
    expect(vwapInd?.source).toBe('close');
    expect(vwapInd?.period).toBe('Weekly');
    expect(vwapInd?.lineWidth).toBe(3);
    expect(vwapInd?.bands?.band1Mult).toBe(1.5);
  });

  it('opens indicator settings modal on clicking settings gear icon', () => {
    render(<CandlestickChartWorkspace />);

    fireEvent.click(screen.getByTestId('indicator-settings-btn-vwap-1'));
    expect(screen.getByTestId('indicator-settings-modal')).toBeInTheDocument();

    // Close with close button
    fireEvent.click(screen.getByTestId('indicator-settings-close-btn'));
    expect(screen.queryByTestId('indicator-settings-modal')).not.toBeInTheDocument();
  });

  it('resets VWAP settings to defaults when Reset Defaults is clicked', () => {
    act(() => {
      useAppStore.setState({
        indicators: [
          {
            id: 'vwap-1',
            typeId: 'vwap',
            name: 'VWAP',
            enabled: true,
            color: '#FF0000',
            lineWidth: 4,
            lineStyle: 'dotted',
            source: 'open',
            period: 'Monthly',
            resetTimezone: 'Asia/Kolkata',
            params: {},
            bands: {
              band1Enabled: true,
              band1Mult: 3.5,
              band1Color: '#FF0000',
              band1Width: 3,
              band1Style: 'dotted',
              band2Enabled: false,
              band2Mult: 4,
              band2Color: '#FF0000',
              band2Width: 1,
              band2Style: 'dashed',
              band3Enabled: true,
              band3Mult: 5,
              band3Color: '#FF0000',
              band3Width: 1,
              band3Style: 'dashed',
              fillEnabled: true,
              fillColor: '#FF0000',
              fillOpacity: 0.3,
            },
          },
        ],
      });
    });

    render(<CandlestickChartWorkspace />);

    // Open settings modal
    fireEvent.click(screen.getByTestId('indicator-settings-btn-vwap-1'));
    expect(screen.getByTestId('indicator-settings-modal')).toBeInTheDocument();
    expect(screen.getByTestId('vwap-source-trigger')).toHaveTextContent('Open');
    expect(screen.getByTestId('vwap-period-trigger')).toHaveTextContent('Monthly');

    // Click Reset Defaults in the Options tab
    fireEvent.click(screen.getByTestId('vwap-options-reset-defaults-btn'));

    // Check that draft fields immediately restored to defaults
    expect(screen.getByTestId('vwap-source-trigger')).toHaveTextContent('HLC3');
    expect(screen.getByTestId('vwap-period-trigger')).toHaveTextContent('Session');
    expect((screen.getByTestId('vwap-band1-mult') as HTMLInputElement).value).toBe('1');

    // Check that store was updated with default values
    const resetVwap = useAppStore.getState().indicators.find((i) => i.id === 'vwap-1');
    expect(resetVwap?.source).toBe('hlc3');
    expect(resetVwap?.period).toBe('Session');
    expect(resetVwap?.resetTimezone).toBe('UTC');
    expect(resetVwap?.lineWidth).toBe(2);
    expect(resetVwap?.lineStyle).toBe('solid');
    expect(resetVwap?.bands?.band1Mult).toBe(1);
  });
});
