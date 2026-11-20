import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { useAppStore } from '../store/useAppStore';

describe('Left Toolbar Delete Button 3-Option Menu', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:BTCUSDT',
        drawings: [
          {
            id: 'd1',
            tool: 'trendline',
            instrumentId: 'BINANCE:BTCUSDT',
            points: [
              { timeSec: 1000, price: 100 },
              { timeSec: 2000, price: 200 },
            ],
            color: '#2962FF',
            lineWidth: 2,
            createdAtMs: Date.now(),
          },
        ],
        indicators: [
          {
            id: 'ind-rsi',
            typeId: 'rsi',
            name: 'RSI',
            enabled: true,
            color: '#7E57C2',
            lineWidth: 2,
            params: { period: 14 },
          },
        ],
        selectedIndicatorId: 'ind-rsi',
      });
    });
  });

  it('renders disabled delete button when there are no drawings or indicators', () => {
    act(() => {
      useAppStore.setState({ drawings: [], indicators: [] });
    });
    render(<LeftDrawingBar />);
    const delBtn = screen.getByTestId('drawing-action-delete');
    expect(delBtn).toBeDisabled();
  });

  it('clicking delete button opens menu with exactly 3 options', () => {
    render(<LeftDrawingBar />);
    const delBtn = screen.getByTestId('drawing-action-delete');
    expect(delBtn).not.toBeDisabled();

    // Menu should be closed initially
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();

    // Click delete button -> opens menu
    fireEvent.click(delBtn);
    expect(screen.getByTestId('drawing-delete-menu')).toBeInTheDocument();

    // 3 options must be present
    expect(screen.getByTestId('drawing-delete-drawings-btn')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-delete-indicators-btn')).toBeInTheDocument();
    expect(screen.getByTestId('drawing-delete-both-btn')).toBeInTheDocument();

    expect(screen.getByTestId('drawing-delete-drawings-btn')).toHaveTextContent(/delete drawings/i);
    expect(screen.getByTestId('drawing-delete-indicators-btn')).toHaveTextContent(/delete indicators/i);
    expect(screen.getByTestId('drawing-delete-both-btn')).toHaveTextContent(/delete both/i);
  });

  it('option 1 (Delete Drawings) removes drawings while preserving indicators', () => {
    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    fireEvent.click(screen.getByTestId('drawing-delete-drawings-btn'));

    // Drawings removed, indicator still exists
    expect(useAppStore.getState().drawings.length).toBe(0);
    expect(useAppStore.getState().indicators.length).toBe(1);
    expect(useAppStore.getState().indicators[0].id).toBe('ind-rsi');
    // Menu is closed
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();
  });

  it('option 2 (Delete Indicators) removes indicators while preserving drawings', () => {
    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    fireEvent.click(screen.getByTestId('drawing-delete-indicators-btn'));

    // Indicator removed, drawing still exists
    expect(useAppStore.getState().indicators.length).toBe(0);
    expect(useAppStore.getState().drawings.length).toBe(1);
    expect(useAppStore.getState().drawings[0].id).toBe('d1');
    // Menu is closed
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();
  });

  it('option 3 (Delete Both) removes both drawings and indicators simultaneously', () => {
    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    fireEvent.click(screen.getByTestId('drawing-delete-both-btn'));

    // Both removed
    expect(useAppStore.getState().drawings.length).toBe(0);
    expect(useAppStore.getState().indicators.length).toBe(0);
    // Menu is closed
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();
  });

  it('closes menu when Escape key is pressed', () => {
    render(<LeftDrawingBar />);
    fireEvent.click(screen.getByTestId('drawing-action-delete'));
    expect(screen.getByTestId('drawing-delete-menu')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('drawing-delete-menu')).toBeNull();
  });
});
