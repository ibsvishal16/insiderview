import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DrawingQuickToolbar } from '../components/chart/DrawingQuickToolbar';
import { DeltaProfileQuickToolbar } from '../components/chart/DeltaProfileQuickToolbar';
import type { ChartDrawingObject } from '../chart-engine';

describe('Unified Profile Engine (Volume & Delta Parity & Performance)', () => {
  it('renders 1-click VOL / DELTA mode toggle on DrawingQuickToolbar when FRVP is selected', () => {
    const mockDrawing: ChartDrawingObject = {
      id: 'draw-frvp-1',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      createdAtMs: Date.now(),
      tool: 'frvp',
      points: [
        { timeSec: 1700000000, price: 60000 },
        { timeSec: 1700003600, price: 61000 },
      ],
      color: '#2962FF',
    };

    const handleUpdate = vi.fn();
    render(
      <DrawingQuickToolbar
        drawing={mockDrawing}
        globalLocked={false}
        onUpdate={handleUpdate}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const modeGroup = screen.getByTestId('dqt-profile-mode-group');
    expect(modeGroup).toBeInTheDocument();

    const volBtn = screen.getByTestId('dqt-profile-mode-vol');
    const deltaBtn = screen.getByTestId('dqt-profile-mode-delta');
    expect(volBtn).toBeInTheDocument();
    expect(deltaBtn).toBeInTheDocument();

    // Click DELTA to switch tool
    fireEvent.click(deltaBtn);
    expect(handleUpdate).toHaveBeenCalledWith({ tool: 'frdp' });
  });

  it('renders 1-click VOL / DELTA mode toggle on DrawingQuickToolbar when AVP is selected', () => {
    const mockDrawing: ChartDrawingObject = {
      id: 'draw-avp-1',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      createdAtMs: Date.now(),
      tool: 'avp',
      points: [{ timeSec: 1700000000, price: 60000 }],
      color: '#2962FF',
    };

    const handleUpdate = vi.fn();
    render(
      <DrawingQuickToolbar
        drawing={mockDrawing}
        globalLocked={false}
        onUpdate={handleUpdate}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const deltaBtn = screen.getByTestId('dqt-profile-mode-delta');
    fireEvent.click(deltaBtn);
    expect(handleUpdate).toHaveBeenCalledWith({ tool: 'adp' });
  });

  it('renders 1-click VOL / DELTA mode toggle on DeltaProfileQuickToolbar and switches back to FRVP', () => {
    const handleSwitchTool = vi.fn();
    render(
      <DeltaProfileQuickToolbar
        target="frdp"
        onSwitchTool={handleSwitchTool}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const modeGroup = screen.getByTestId('delta-profile-mode-group');
    expect(modeGroup).toBeInTheDocument();

    const volBtn = screen.getByTestId('delta-profile-mode-vol');
    fireEvent.click(volBtn);
    expect(handleSwitchTool).toHaveBeenCalledWith('frvp');
  });

  it('switches ADP back to AVP on DeltaProfileQuickToolbar', () => {
    const handleSwitchTool = vi.fn();
    render(
      <DeltaProfileQuickToolbar
        target="adp"
        onSwitchTool={handleSwitchTool}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const volBtn = screen.getByTestId('delta-profile-mode-vol');
    fireEvent.click(volBtn);
    expect(handleSwitchTool).toHaveBeenCalledWith('avp');
  });
});
