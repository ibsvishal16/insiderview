import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import type { CandlestickChartController } from '../../../chart-engine';

/**
 * Lightweight, geometry-gated viewport sync hook for React.memo chart overlays
 * (Alerts, HTF Candles, Economic News, COT Sub-Pane) that sit outside ChartViewportSvgHost.
 * Subscribes to controller afterPaint & visibleRangeChange and coalesces re-renders via rAF
 * ONLY when horizontal range, plot bounds, or vertical price scale actually changed.
 */
export function useControllerViewportSync(
  controllerRef: React.MutableRefObject<CandlestickChartController | null>,
  enabled: boolean,
  rebindKey?: unknown,
): number {
  const [tick, setTick] = useState(0);
  const rafRef = useRef(0);
  const lastGeoSigRef = useRef('');

  useEffect(() => {
    if (!enabled) {
      lastGeoSigRef.current = '';
      return;
    }
    const ctrl = controllerRef.current;
    if (!ctrl) return;

    let disposed = false;
    const scheduleSync = () => {
      if (disposed) return;
      const curCtrl = controllerRef.current;
      if (!curCtrl) return;
      const range =
        typeof curCtrl.getVisibleLogicalRange === 'function'
          ? curCtrl.getVisibleLogicalRange()
          : null;
      const bounds =
        typeof curCtrl.getPlotAreaBounds === 'function' ? curCtrl.getPlotAreaBounds() : null;
      const valid = typeof curCtrl.getValidCandles === 'function' ? curCtrl.getValidCandles() : [];
      const refBar = valid.length > 0 ? valid[valid.length - 1] : null;
      const yHi =
        refBar && typeof curCtrl.priceToCoordinate === 'function'
          ? curCtrl.priceToCoordinate(refBar.high)
          : null;
      const yLo =
        refBar && typeof curCtrl.priceToCoordinate === 'function'
          ? curCtrl.priceToCoordinate(refBar.low)
          : null;
      const sig = `${range ? `${range.from.toFixed(2)},${range.to.toFixed(2)}` : 'n'}|${bounds ? `${Math.round(bounds.left)},${Math.round(bounds.width)},${Math.round(bounds.height)}` : 'n'}|${yHi !== null && Number.isFinite(yHi) ? yHi.toFixed(1) : 'n'}|${yLo !== null && Number.isFinite(yLo) ? yLo.toFixed(1) : 'n'}`;
      if (sig === lastGeoSigRef.current) return;
      lastGeoSigRef.current = sig;

      if (rafRef.current) return;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = 0;
          if (!disposed) {
            setTick((t) => (t + 1) % 1_000_000);
          }
        });
      } else {
        setTick((t) => (t + 1) % 1_000_000);
      }
    };

    const unsubAfterPaint =
      typeof ctrl.subscribeAfterPaint === 'function'
        ? ctrl.subscribeAfterPaint(scheduleSync)
        : () => {};
    const unsubRange =
      typeof ctrl.subscribeVisibleRangeChange === 'function'
        ? ctrl.subscribeVisibleRangeChange(scheduleSync)
        : () => {};

    return () => {
      disposed = true;
      if (rafRef.current && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      unsubAfterPaint();
      unsubRange();
    };
  }, [controllerRef, enabled, rebindKey]);

  return tick;
}
