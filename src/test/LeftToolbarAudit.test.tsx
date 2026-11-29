import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { useAppStore } from '../store/useAppStore';

describe('LeftToolbarAudit — Smoothness, Persistence & Bug-Free Controls', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        activeDrawingTool: 'crosshair',
        drawModeLocked: false,
        chartZoomTrigger: null,
        activeSticker: null,
        magnetEnabled: false,
        drawingsLocked: false,
        drawingsHidden: false,
        drawings: [],
      });
    });
  });

  it('toggles Stay in Drawing Mode (drawModeLocked) and updates store', () => {
    render(<LeftDrawingBar />);

    const drawModeBtn = screen.getByTestId('drawing-toggle-draw-mode');
    expect(drawModeBtn).toBeInTheDocument();
    expect(useAppStore.getState().drawModeLocked).toBe(false);

    fireEvent.click(drawModeBtn);
    expect(useAppStore.getState().drawModeLocked).toBe(true);

    fireEvent.click(drawModeBtn);
    expect(useAppStore.getState().drawModeLocked).toBe(false);
  });

  it('triggers chart zoom-in action on Zoom button click', () => {
    render(<LeftDrawingBar />);

    const zoomBtn = screen.getByTestId('drawing-action-zoom');
    expect(zoomBtn).toBeInTheDocument();

    fireEvent.click(zoomBtn);
    const trigger = useAppStore.getState().chartZoomTrigger;
    expect(trigger).not.toBeNull();
    expect(trigger?.direction).toBe('in');
  });

  it('opens Trader Stickers & Emojis flyout and selects a sticker for text annotation', () => {
    render(<LeftDrawingBar />);

    const iconsBtn = screen.getByTestId('drawing-tool-icons');
    expect(iconsBtn).toBeInTheDocument();

    // Open flyout
    fireEvent.click(iconsBtn);
    const flyout = screen.getByTestId('drawing-icons-menu');
    expect(flyout).toBeInTheDocument();

    // Select target sticker
    const targetSticker = screen.getByTestId('sticker-🎯');
    expect(targetSticker).toBeInTheDocument();

    fireEvent.click(targetSticker);
    expect(useAppStore.getState().activeSticker).toBe('🎯');
    expect(useAppStore.getState().activeDrawingTool).toBe('text');
  });

  it('toggles Magnet Snap and reflects in store', () => {
    render(<LeftDrawingBar />);

    const magnetBtn = screen.getByTestId('drawing-toggle-magnet');
    expect(magnetBtn).toBeInTheDocument();
    expect(useAppStore.getState().magnetEnabled).toBe(false);

    fireEvent.click(magnetBtn);
    expect(useAppStore.getState().magnetEnabled).toBe(true);

    fireEvent.click(magnetBtn);
    expect(useAppStore.getState().magnetEnabled).toBe(false);
  });

  it('toggles Lock Drawings and Hide Drawings', () => {
    render(<LeftDrawingBar />);

    const lockBtn = screen.getByTestId('drawing-toggle-lock');
    const hideBtn = screen.getByTestId('drawing-toggle-hide');

    expect(useAppStore.getState().drawingsLocked).toBe(false);
    expect(useAppStore.getState().drawingsHidden).toBe(false);

    fireEvent.click(lockBtn);
    expect(useAppStore.getState().drawingsLocked).toBe(true);

    fireEvent.click(hideBtn);
    expect(useAppStore.getState().drawingsHidden).toBe(true);
  });
});
