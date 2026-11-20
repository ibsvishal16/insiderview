import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
import { IndicatorQuickToolbar } from '../components/chart/IndicatorQuickToolbar';
import { VolumeProfileQuickToolbar } from '../components/chart/VolumeProfileQuickToolbar';
import { getSmoothPathD } from '../components/chart/CandlestickChartWorkspace';
import {
  DEFAULT_VOLUME_PROFILE_SETTINGS,
  DEFAULT_SVP_SETTINGS,
  DEFAULT_PVP_SETTINGS,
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
      pvpSettings: {
        ...DEFAULT_PVP_SETTINGS,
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

  it('selects volume profile and removes it via removeSelectedVolumeProfile for VRVP, SVP, and PVP', () => {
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

    // PVP
    useAppStore.getState().setSelectedVolumeProfileId('pvp');
    useAppStore.getState().removeSelectedVolumeProfile('pvp');
    expect(useAppStore.getState().pvpSettings.enabled).toBe(false);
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
});
