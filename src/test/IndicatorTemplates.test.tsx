import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine';
import { TopToolbar } from '../components/layout/TopToolbar';
import { useAppStore } from '../store/useAppStore';

describe('Separate Templates Section in TopToolbar', () => {
  beforeEach(() => {
    try {
      window.localStorage?.removeItem('insiderview_indicator_templates::guest');
      window.localStorage?.removeItem('insiderview_indicator_templates');
    } catch {}
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'chart',
        activeTimeframe: '15m',
        activeChartType: 'candlestick',
        indicators: [],
        indicatorTemplates: [],
        activeIndicatorTemplateId: null,
        chartSettings: { ...DEFAULT_CHART_SETTINGS },
        svpSettings: { ...useAppStore.getState().svpSettings, enabled: false },
        volumeProfileSettings: { ...useAppStore.getState().volumeProfileSettings, enabled: false },
        volumeBubbleSettings: { ...useAppStore.getState().volumeBubbleSettings, enabled: false },
        isMarketProfileActive: false,
      });
    });
  });

  it('renders a separate Templates button next to Indicators and saves/applies/deletes indicator templates', () => {
    render(<TopToolbar />);

    const indicatorsBtn = screen.getByTestId('header-indicators-btn');
    const templatesBtn = screen.getByTestId('header-templates-btn');
    expect(indicatorsBtn).toBeInTheDocument();
    expect(templatesBtn).toBeInTheDocument();
    expect(templatesBtn.textContent).toContain('Templates');

    // Configure an active chart setup (EMA + SVP + HTF 4H + Economic News)
    act(() => {
      useAppStore.getState().addIndicator('ema');
      useAppStore.getState().updateSVPSettings({ enabled: true });
      useAppStore.getState().updateChartSettings({
        showHtfCandles: true,
        htfCandlesMode: 'single',
        htfCandlesCustomTimeframes: '4h',
        eventsShowEconomic: true,
      });
    });

    // Open Templates dropdown -> click Save indicator template...
    fireEvent.click(templatesBtn);
    expect(screen.getByTestId('templates-dropdown-popover')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('template-menu-save-btn'));
    expect(screen.getByTestId('indicator-templates-modal')).toBeInTheDocument();

    // Save template remembering interval & chart type
    fireEvent.change(screen.getByTestId('indicator-template-name-input'), {
      target: { value: 'Gold Intraday Pro' },
    });
    fireEvent.click(screen.getByTestId('indicator-template-remember-tf'));
    fireEvent.click(screen.getByTestId('indicator-template-save-confirm'));

    const savedList = useAppStore.getState().indicatorTemplates;
    expect(savedList.length).toBe(1);
    expect(savedList[0].name).toBe('Gold Intraday Pro');
    expect(savedList[0].indicators.length).toBe(1);
    expect(savedList[0].overlays.svpEnabled).toBe(true);
    expect(savedList[0].overlays.htfCandlesEnabled).toBe(true);
    expect(savedList[0].overlays.economicNewsEnabled).toBe(true);
    expect(savedList[0].rememberTimeframe).toBe(true);
    expect(savedList[0].timeframe).toBe('15m');

    // Clear all indicators & overlays via store action + switch TF to 1h
    act(() => {
      useAppStore.getState().clearAllIndicatorsAndOverlays();
      useAppStore.getState().setActiveTimeframe('1h');
    });
    expect(useAppStore.getState().indicators.length).toBe(0);
    expect(useAppStore.getState().svpSettings.enabled).toBe(false);
    expect(useAppStore.getState().chartSettings.showHtfCandles).toBe(false);
    expect(useAppStore.getState().activeTimeframe).toBe('1h');

    // Quick Presets must NOT appear in the Templates dropdown
    fireEvent.click(templatesBtn);
    expect(screen.queryByTestId('template-preset-intraday')).toBeNull();
    expect(screen.queryByTestId('template-preset-swing')).toBeNull();
    expect(screen.queryByTestId('template-preset-clear')).toBeNull();

    // Re-apply saved template in 1 click directly from Templates dropdown
    fireEvent.click(screen.getByTestId(`template-menu-row-${savedList[0].id}`));

    expect(useAppStore.getState().indicators.length).toBe(1);
    expect(useAppStore.getState().svpSettings.enabled).toBe(true);
    expect(useAppStore.getState().chartSettings.showHtfCandles).toBe(true);
    expect(useAppStore.getState().chartSettings.eventsShowEconomic).toBe(true);
    expect(useAppStore.getState().activeTimeframe).toBe('15m');

    // Open Manage Templates modal and delete template
    fireEvent.click(templatesBtn);
    fireEvent.click(screen.getByTestId('template-menu-manage-btn'));
    expect(screen.getByTestId(`manage-template-row-${savedList[0].id}`)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId(`manage-template-delete-${savedList[0].id}`));
    expect(useAppStore.getState().indicatorTemplates.length).toBe(0);
  });
});
