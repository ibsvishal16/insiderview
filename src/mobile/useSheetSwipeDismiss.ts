import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

export interface UseSheetSwipeDismissOptions {
  /** Threshold in pixels after which releasing dismisses the sheet cleanly. Default: 72px */
  thresholdPx?: number;
  /** Controlled open key/flag — resets any active drag offset when sheet opens or swaps tabs. */
  resetKey?: unknown;
  /** Optional haptic feedback trigger invoked right before dismissal. */
  onWillDismiss?: () => void;
}

export interface SheetSwipeDismissResult {
  dragY: number;
  isDragging: boolean;
  /** Merge into the bottom sheet's inline `style` for GPU transform + spring snap-back. */
  dragStyle: React.CSSProperties;
  /** Attach directly to the top drag-handle pill / non-scrollable header zone. */
  handleTouchHandlers: {
    onTouchStart: (e: React.TouchEvent<HTMLElement>) => void;
    onTouchMove: (e: React.TouchEvent<HTMLElement>) => void;
    onTouchEnd: (e?: React.TouchEvent<HTMLElement>) => void;
    onTouchCancel: (e?: React.TouchEvent<HTMLElement>) => void;
  };
  /** Attach to the outer scrollable sheet container (activates only when scrollTop <= 0). */
  containerTouchHandlers: {
    onTouchStart: (e: React.TouchEvent<HTMLElement>) => void;
    onTouchMove: (e: React.TouchEvent<HTMLElement>) => void;
    onTouchEnd: () => void;
    onTouchCancel: () => void;
  };
}

function isInteractiveInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Reusable mobile bottom-sheet downward swipe-to-dismiss physics hook.
 * Tracks single-finger downward drags without interfering with inner vertical scroll
 * when `scrollTop > 0`, and either dismisses (distance or velocity threshold) or springs back.
 */
export function useSheetSwipeDismiss(
  onDismiss: () => void,
  options: UseSheetSwipeDismissOptions = {},
): SheetSwipeDismissResult {
  const { thresholdPx = 72, resetKey, onWillDismiss } = options;
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const trackingRef = useRef(false);
  const startYRef = useRef(0);
  const startTimeRef = useRef(0);
  const lastDragYRef = useRef(0);
  const onDismissRef = useRef(onDismiss);
  const onWillDismissRef = useRef(onWillDismiss);
  onDismissRef.current = onDismiss;
  onWillDismissRef.current = onWillDismiss;

  useEffect(() => {
    trackingRef.current = false;
    lastDragYRef.current = 0;
    setDragY(0);
    setIsDragging(false);
  }, [resetKey]);

  const beginTrack = useCallback((clientY: number) => {
    trackingRef.current = true;
    startYRef.current = clientY;
    startTimeRef.current = Date.now();
    lastDragYRef.current = 0;
    setDragY(0);
    setIsDragging(true);
  }, []);

  const updateTrack = useCallback((clientY: number) => {
    if (!trackingRef.current) return;
    const rawDy = clientY - startYRef.current;
    if (rawDy <= 0) {
      lastDragYRef.current = 0;
      setDragY(0);
      return;
    }
    // Slight resistance past threshold feels natural before release
    const damped = rawDy <= 140 ? rawDy : 140 + (rawDy - 140) * 0.45;
    const clamped = Math.min(280, Math.round(damped));
    lastDragYRef.current = clamped;
    setDragY(clamped);
  }, []);

  const finishTrack = useCallback(() => {
    if (!trackingRef.current) return;
    trackingRef.current = false;
    const finalY = lastDragYRef.current;
    const elapsedMs = Math.max(16, Date.now() - startTimeRef.current);
    const velocity = finalY / elapsedMs;

    setIsDragging(false);
    lastDragYRef.current = 0;

    if (finalY >= thresholdPx || (finalY >= 28 && velocity >= 0.45)) {
      setDragY(0);
      onWillDismissRef.current?.();
      onDismissRef.current();
      return;
    }
    setDragY(0);
  }, [thresholdPx]);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLElement>) => {
      if (e.touches.length !== 1) return;
      e.stopPropagation();
      beginTrack(e.touches[0].clientY);
    },
    [beginTrack],
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent<HTMLElement>) => {
      if (!trackingRef.current || e.touches.length !== 1) return;
      e.stopPropagation();
      updateTrack(e.touches[0].clientY);
    },
    [updateTrack],
  );

  const handleTouchEnd = useCallback(
    (e?: React.TouchEvent<HTMLElement>) => {
      e?.stopPropagation();
      finishTrack();
    },
    [finishTrack],
  );

  const containerTouchStart = useCallback(
    (e: React.TouchEvent<HTMLElement>) => {
      if (e.touches.length !== 1 || isInteractiveInputTarget(e.target)) return;
      if (e.currentTarget.scrollTop > 2) return;
      beginTrack(e.touches[0].clientY);
    },
    [beginTrack],
  );

  const containerTouchMove = useCallback(
    (e: React.TouchEvent<HTMLElement>) => {
      if (!trackingRef.current || e.touches.length !== 1) return;
      if (e.currentTarget.scrollTop > 2 && lastDragYRef.current === 0) {
        trackingRef.current = false;
        setIsDragging(false);
        return;
      }
      updateTrack(e.touches[0].clientY);
    },
    [updateTrack],
  );

  const opacityFade = dragY > 0 ? Math.max(0.45, 1 - dragY / 360) : 1;

  return {
    dragY,
    isDragging,
    dragStyle: {
      transform: dragY > 0 ? `translate3d(0, ${dragY}px, 0)` : 'translate3d(0, 0, 0)',
      opacity: opacityFade,
      transition: isDragging
        ? 'none'
        : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease-out',
      touchAction: dragY > 0 ? 'none' : 'pan-y',
    },
    handleTouchHandlers: {
      onTouchStart: handleTouchStart,
      onTouchMove: handleTouchMove,
      onTouchEnd: handleTouchEnd,
      onTouchCancel: handleTouchEnd,
    },
    containerTouchHandlers: {
      onTouchStart: containerTouchStart,
      onTouchMove: containerTouchMove,
      onTouchEnd: finishTrack,
      onTouchCancel: finishTrack,
    },
  };
}
