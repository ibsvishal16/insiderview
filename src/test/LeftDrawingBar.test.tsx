import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LeftDrawingBar } from '../components/layout/LeftDrawingBar';
import { useAppStore } from '../store/useAppStore';

describe('LeftDrawingBar — Path in Trade Position & Brush/Text Dropdown', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        activeDrawingTool: 'cursor',
        favoriteDrawingTools: [],
        drawings: [],
      });
    });
  });

  it('contains Path inside the Trade Position flyout menu and activates on click', () => {
    render(<LeftDrawingBar />);

    // Trade Position trigger
    const posTrigger = screen.getByTestId('drawing-tool-pos-trigger');
    expect(posTrigger).toBeInTheDocument();

    // Open Trade Position flyout
    fireEvent.click(posTrigger);
    const posMenu = screen.getByTestId('drawing-pos-menu');
    expect(posMenu).toBeInTheDocument();

    // Verify Path option is inside Trade Position flyout
    const pathOption = screen.getByTestId('drawing-pos-option-path');
    expect(pathOption).toBeInTheDocument();
    expect(pathOption).toHaveTextContent('Path');

    // Clicking Path option sets activeDrawingTool to path
    fireEvent.click(pathOption);
    expect(useAppStore.getState().activeDrawingTool).toBe('path');
  });

  it('groups Brush and Text together in a single dropdown and switches between them', () => {
    render(<LeftDrawingBar />);

    // Brush & Text trigger caret
    const brushTextTrigger = screen.getByTestId('drawing-tool-brush-text-trigger');
    expect(brushTextTrigger).toBeInTheDocument();

    // Open Brush & Text flyout
    fireEvent.click(brushTextTrigger);
    const brushTextMenu = screen.getByTestId('drawing-brush-text-menu');
    expect(brushTextMenu).toBeInTheDocument();

    // Both Brush and Text must be inside the menu
    const brushOption = screen.getByTestId('drawing-brush-text-option-brush');
    const textOption = screen.getByTestId('drawing-brush-text-option-text');
    expect(brushOption).toBeInTheDocument();
    expect(brushOption).toHaveTextContent('Brush');
    expect(textOption).toBeInTheDocument();
    expect(textOption).toHaveTextContent('Text');

    // Selecting Text updates active tool
    fireEvent.click(textOption);
    expect(useAppStore.getState().activeDrawingTool).toBe('text');

    // Open menu again and select Brush
    fireEvent.click(brushTextTrigger);
    fireEvent.click(screen.getByTestId('drawing-brush-text-option-brush'));
    expect(useAppStore.getState().activeDrawingTool).toBe('brush');
  });
});
