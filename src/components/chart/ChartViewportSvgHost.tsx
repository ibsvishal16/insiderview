import React, { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

export interface ChartViewportSvgHostHandle {
  syncNow: (useFlushSync?: boolean) => void;
}

interface ChartViewportSvgHostProps {
  render: (viewportTick: number) => React.ReactNode;
}

/**
 * Isolated viewport host for `<svg className="chart-drawings-svg">` and price badge overlays.
 * Updating `viewportTick` via `flushSync` inside this leaf component keeps chart pan/zoom
 * locked 1:1 with the Lightweight Charts canvas paint without re-rendering the parent workspace.
 */
export const ChartViewportSvgHost = forwardRef<ChartViewportSvgHostHandle, ChartViewportSvgHostProps>(
  function ChartViewportSvgHost({ render }, ref) {
    const [viewportTick, setViewportTick] = useState(0);
    const isCommittingRef = useRef(true);
    isCommittingRef.current = true;

    useLayoutEffect(() => {
      isCommittingRef.current = false;
    });

    useImperativeHandle(
      ref,
      () => ({
        syncNow: (useFlushSync = false) => {
          const bump = () => setViewportTick((t) => (t + 1) % 1_000_000_000);
          if (useFlushSync && !isCommittingRef.current) {
            try {
              flushSync(bump);
              return;
            } catch {
              // Fall back to scheduled update if called from an unsupported lifecycle context
            }
          }
          bump();
        },
      }),
      [],
    );

    return <>{render(viewportTick)}</>;
  },
);
