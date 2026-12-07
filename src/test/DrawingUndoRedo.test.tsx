import { describe, expect, it } from 'vitest';
import { useAppStore } from '../store/useAppStore';
import type { ChartDrawingObject } from '../chart-engine/drawing-tools';

describe('Drawing Undo / Redo System', () => {
  it('restores a deleted drawing upon Undo (Ctrl+Z) and deletes again on Redo (Ctrl+Y)', () => {
    // 1. Reset state
    useAppStore.setState({
      drawings: [],
      drawingsHistory: [],
      drawingsFuture: [],
      selectedDrawingId: null,
    });

    const lineDrawing: ChartDrawingObject = {
      id: 'draw-trendline-123',
      tool: 'trendline',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      points: [
        { timeSec: 1700000000, price: 65000 },
        { timeSec: 1700003600, price: 66000 },
      ],
      color: '#2962FF',
      lineWidth: 2,
      lineStyle: 'solid',
      createdAtMs: Date.now(),
    };

    // 2. Add drawing
    useAppStore.getState().addDrawing(lineDrawing);
    expect(useAppStore.getState().drawings).toHaveLength(1);
    expect(useAppStore.getState().drawings[0].id).toBe('draw-trendline-123');

    // 3. Delete drawing
    useAppStore.getState().removeDrawing('draw-trendline-123');
    expect(useAppStore.getState().drawings).toHaveLength(0);

    // 4. Undo (Ctrl+Z) -> Should bring back the line
    useAppStore.getState().undoDrawings();
    expect(useAppStore.getState().drawings).toHaveLength(1);
    const restored = useAppStore.getState().drawings[0];
    expect(restored.id).toBe('draw-trendline-123');
    expect(restored.tool).toBe('trendline');
    expect(restored.points).toEqual([
      { timeSec: 1700000000, price: 65000 },
      { timeSec: 1700003600, price: 66000 },
    ]);
    expect(restored.color).toBe('#2962FF');

    // 5. Redo (Ctrl+Y) -> Should delete it again
    useAppStore.getState().redoDrawings();
    expect(useAppStore.getState().drawings).toHaveLength(0);

    // 6. Undo again -> Restores it
    useAppStore.getState().undoDrawings();
    expect(useAppStore.getState().drawings).toHaveLength(1);
  });

  it('restores multiple cleared drawings on Undo', () => {
    useAppStore.setState({
      drawings: [],
      drawingsHistory: [],
      drawingsFuture: [],
      selectedDrawingId: null,
    });

    const d1: ChartDrawingObject = {
      id: 'draw-1',
      tool: 'hline',
      instrumentId: 'EXNESS:EURUSD',
      points: [{ timeSec: 1700000000, price: 1.085 }],
      color: '#089981',
      lineWidth: 1,
      lineStyle: 'dashed',
      createdAtMs: Date.now(),
    };

    const d2: ChartDrawingObject = {
      id: 'draw-2',
      tool: 'rectangle',
      instrumentId: 'EXNESS:EURUSD',
      points: [
        { timeSec: 1700000000, price: 1.09 },
        { timeSec: 1700003600, price: 1.08 },
      ],
      color: '#F23645',
      lineWidth: 1,
      lineStyle: 'solid',
      createdAtMs: Date.now(),
    };

    useAppStore.getState().addDrawing(d1);
    useAppStore.getState().addDrawing(d2);
    expect(useAppStore.getState().drawings).toHaveLength(2);

    // Clear drawings for EXNESS:EURUSD
    useAppStore.getState().clearDrawings('EXNESS:EURUSD');
    expect(useAppStore.getState().drawings).toHaveLength(0);

    // Undo -> Restores both drawings
    useAppStore.getState().undoDrawings();
    expect(useAppStore.getState().drawings).toHaveLength(2);
    expect(useAppStore.getState().drawings.map((d) => d.id)).toEqual(['draw-1', 'draw-2']);

    // Redo -> Clears them again
    useAppStore.getState().redoDrawings();
    expect(useAppStore.getState().drawings).toHaveLength(0);
  });

  it('undoes drawing style and point edits', () => {
    useAppStore.setState({
      drawings: [],
      drawingsHistory: [],
      drawingsFuture: [],
      selectedDrawingId: null,
    });

    const d1: ChartDrawingObject = {
      id: 'draw-edit-1',
      tool: 'trendline',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      points: [
        { timeSec: 1700000000, price: 60000 },
        { timeSec: 1700003600, price: 61000 },
      ],
      color: '#2962FF',
      lineWidth: 2,
      lineStyle: 'solid',
      createdAtMs: Date.now(),
    };

    useAppStore.getState().addDrawing(d1);

    // Edit color and line width
    useAppStore.getState().updateDrawingObject('draw-edit-1', {
      color: '#F23645',
      lineWidth: 4,
    });

    expect(useAppStore.getState().drawings[0].color).toBe('#F23645');
    expect(useAppStore.getState().drawings[0].lineWidth).toBe(4);

    // Undo -> Restores original style
    useAppStore.getState().undoDrawings();
    expect(useAppStore.getState().drawings[0].color).toBe('#2962FF');
    expect(useAppStore.getState().drawings[0].lineWidth).toBe(2);

    // Redo -> Re-applies edited style
    useAppStore.getState().redoDrawings();
    expect(useAppStore.getState().drawings[0].color).toBe('#F23645');
    expect(useAppStore.getState().drawings[0].lineWidth).toBe(4);
  });
});
