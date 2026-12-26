import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

export interface UseDraggableModalResult {
  cardRef: React.RefObject<HTMLDivElement | null>;
  isDragging: boolean;
  offset: { x: number; y: number };
  dragStyle: React.CSSProperties;
  headerDragProps: {
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => void;
    style: React.CSSProperties;
  };
  resetPosition: () => void;
}

/**
 * Shared viewport-clamped mouse-drag hook for settings modals.
 * Attach `cardRef` + `dragStyle` to the modal card and spread `headerDragProps` on its header bar.
 */
export function useDraggableModal(isOpen: boolean): UseDraggableModalResult {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const dragStateRef = useRef<{
    startMouseX: number;
    startMouseY: number;
    startOffsetX: number;
    startOffsetY: number;
    minDx: number;
    maxDx: number;
    minDy: number;
    maxDy: number;
  } | null>(null);

  const resetPosition = useCallback(() => {
    dragStateRef.current = null;
    setIsDragging(false);
    setOffset({ x: 0, y: 0 });
  }, []);

  // Reset modal position to center whenever it opens or closes
  useEffect(() => {
    if (!isOpen) {
      dragStateRef.current = null;
      setIsDragging(false);
      setOffset({ x: 0, y: 0 });
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      const st = dragStateRef.current;
      if (!st) return;
      const rawDx = e.clientX - st.startMouseX;
      const rawDy = e.clientY - st.startMouseY;
      const clampedDx = Math.max(st.minDx, Math.min(st.maxDx, rawDx));
      const clampedDy = Math.max(st.minDy, Math.min(st.maxDy, rawDy));
      setOffset({
        x: Math.round(st.startOffsetX + clampedDx),
        y: Math.round(st.startOffsetY + clampedDy),
      });
    };

    const handleMouseUp = () => {
      dragStateRef.current = null;
      setIsDragging(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', handleMouseUp);
    };
  }, [isDragging]);

  const handleHeaderMouseDown = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        target.closest('button, input, select, textarea, a, [role="button"], [data-no-drag="true"]')
      ) {
        return;
      }

      e.preventDefault();

      const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
      const rect = cardRef.current?.getBoundingClientRect();
      const pad = 12;

      let minDx = -vw;
      let maxDx = vw;
      let minDy = -vh;
      let maxDy = vh;

      if (rect && rect.width > 0 && rect.height > 0) {
        // Keep header accessible inside viewport at all times
        minDx = pad - rect.left;
        maxDx = Math.max(minDx, vw - pad - rect.right);
        minDy = pad - rect.top;
        maxDy = Math.max(minDy, vh - Math.min(rect.height, 80) - rect.top);
      }

      dragStateRef.current = {
        startMouseX: e.clientX,
        startMouseY: e.clientY,
        startOffsetX: offset.x,
        startOffsetY: offset.y,
        minDx,
        maxDx,
        minDy,
        maxDy,
      };
      setIsDragging(true);
    },
    [offset.x, offset.y],
  );

  const dragStyle: React.CSSProperties = {
    transform: `translate3d(${offset.x}px, ${offset.y}px, 0)`,
    willChange: isDragging ? 'transform' : undefined,
  };

  return {
    cardRef,
    isDragging,
    offset,
    dragStyle,
    headerDragProps: {
      onMouseDown: handleHeaderMouseDown,
      style: {
        cursor: isDragging ? 'grabbing' : 'grab',
        userSelect: 'none',
      },
    },
    resetPosition,
  };
}
