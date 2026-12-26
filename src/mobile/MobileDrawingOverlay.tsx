import React, { memo, useEffect, useRef, useState } from 'react';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import {
  computeStrokeDashArray,
  getDefaultDrawingStyleForTool,
  type ChartDrawingObject,
  type ChartPoint,
  type DrawingToolId,
  type DrawingToolType,
} from '../chart-engine/drawing-tools';
import {
  matchesInstrumentDrawing,
  normalizeInstrumentIdForSync,
} from '../services/cloudSyncClient';
import type { CanonicalCandle, Timeframe } from '../types/market';

export type MobileDrawingToolId = DrawingToolId;

interface MobileDrawingOverlayProps {
  controller: CandlestickChartController | null;
  instrumentId: string;
  symbol?: string;
  drawings: ChartDrawingObject[];
  candles?: readonly CanonicalCandle[];
  timeframe?: Timeframe;
  activeTool: MobileDrawingToolId;
  pricePrecision: number;
  onAddDrawing: (drawing: ChartDrawingObject) => void;
  onUpdateDrawing?: (drawing: ChartDrawingObject) => void;
  onSelectDrawing?: (drawingId: string | null) => void;
  onOpenDrawingSettings?: (drawingId: string) => void;
  selectedDrawingId?: string | null;
  alertDrawingIds?: ReadonlySet<string>;
}

type ActiveDragState =
  | {
      mode: 'handle';
      drawingId: string;
      pointIndex: number;
      pointerId: number;
      touchId?: number | null;
      startClientX: number;
      startClientY: number;
      origHandleCoord: { x: number; y: number } | null;
      origDrawing: ChartDrawingObject;
      currentDrawing: ChartDrawingObject;
      moved: boolean;
    }
  | {
      mode: 'move';
      drawingId: string;
      pointerId: number;
      touchId?: number | null;
      startClientX: number;
      startClientY: number;
      origCoords: Array<{ x: number; y: number } | null>;
      startPoint: ChartPoint;
      origDrawing: ChartDrawingObject;
      currentDrawing: ChartDrawingObject;
      moved: boolean;
    };

const FIB_RATIOS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const SINGLE_TAP_TOOLS = new Set<DrawingToolId>(['hline', 'vline', 'hray', 'text', 'avwap', 'avp', 'adp']);
const CANDLE_SNAP_TOOLS = new Set<string>(['vline', 'avwap', 'avp', 'adp', 'frvp', 'frdp', 'frvdt']);
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDurationSpan(secDiff: number): string {
  const abs = Math.abs(Math.round(secDiff));
  if (abs < 3600) return `${Math.max(1, Math.round(abs / 60))}m`;
  if (abs < 86400) return `${(abs / 3600).toFixed(1)}h`;
  return `${(abs / 86400).toFixed(1)}d`;
}

const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function formatVLineAxisDate(timeSec: number, timeframe?: Timeframe): string {
  const d = new Date(timeSec * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const wd = WEEKDAYS_SHORT[d.getDay()] || '';
  const day = String(d.getDate()).padStart(2, '0');
  const mon = MONTHS_SHORT[d.getMonth()] || '';
  const yr = String(d.getFullYear()).slice(-2);
  const tfStr = String(timeframe || '').trim();
  const isHigherTf =
    tfStr === '1D' || tfStr === '1W' || tfStr === '1M' || tfStr === '12M' || /(?:D|W|M)$/.test(tfStr);
  if (isHigherTf) {
    return `${wd} ${day} ${mon} '${yr}`;
  }
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${wd} ${day} ${mon} ${hh}:${mm}`;
}

export const MobileDrawingOverlay: React.FC<MobileDrawingOverlayProps> = memo(({
  controller,
  instrumentId,
  symbol,
  drawings,
  candles = [],
  timeframe,
  activeTool,
  pricePrecision,
  onAddDrawing,
  onUpdateDrawing,
  onSelectDrawing,
  onOpenDrawingSettings,
  selectedDrawingId,
  alertDrawingIds,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const svgRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const [, setRenderTick] = useState(0);
  const [draftPoints, setDraftPoints] = useState<ChartPoint[]>([]);
  const [hoverPoint, setHoverPoint] = useState<ChartPoint | null>(null);
  const [draggingDrawing, setDraggingDrawing] = useState<ChartDrawingObject | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const [pendingTextPoint, setPendingTextPoint] = useState<ChartPoint | null>(null);
  const [pendingTextValue, setPendingTextValue] = useState('Key Level');

  const isBrushDrawingRef = useRef(false);
  const brushPointsRef = useRef<ChartPoint[]>([]);
  const pressDraftStartPxRef = useRef<{ x: number; y: number } | null>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const pendingDragClientRef = useRef<{ x: number; y: number } | null>(null);
  const dragRafIdRef = useRef<number | null>(null);
  const pendingDraftMoveRef = useRef<{ x: number; y: number } | null>(null);
  const draftMoveRafRef = useRef<number | null>(null);
  const repaintRafIdRef = useRef<number | null>(null);
  const lastViewportSigRef = useRef<string>('');
  const winDragCleanupRef = useRef<(() => void) | null>(null);
  const lastBodyTapRef = useRef<{ id: string; timeMs: number; x: number; y: number }>({
    id: '',
    timeMs: 0,
    x: 0,
    y: 0,
  });
  const profileCacheRef = useRef<Map<string, unknown>>(new Map());
  const isSelectMode = activeTool === 'cursor' || activeTool === 'crosshair';

  const refreshSvgRect = () => {
    if (svgRef.current) {
      const r = svgRef.current.getBoundingClientRect();
      svgRectRef.current = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
  };

  useEffect(() => {
    if (dragRef.current) {
      finishActiveDragRef.current(dragRef.current.pointerId);
    }
    if (draftMoveRafRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(draftMoveRafRef.current);
      draftMoveRafRef.current = null;
    }
    pendingDraftMoveRef.current = null;
    setDraftPoints([]);
    setHoverPoint(null);
    setPendingTextPoint(null);
    isBrushDrawingRef.current = false;
    brushPointsRef.current = [];
    pressDraftStartPxRef.current = null;
  }, [activeTool, instrumentId]);

  useEffect(() => {
    refreshSvgRect();
    if (typeof ResizeObserver === 'undefined' || !svgRef.current) return;
    let lastW = svgRectRef.current?.width ?? 0;
    let lastH = svgRectRef.current?.height ?? 0;
    let resizeRaf: number | null = null;
    const ro = new ResizeObserver(() => {
      refreshSvgRect();
      const nextW = svgRectRef.current?.width ?? 0;
      const nextH = svgRectRef.current?.height ?? 0;
      if (Math.abs(nextW - lastW) > 0.5 || Math.abs(nextH - lastH) > 0.5) {
        lastW = nextW;
        lastH = nextH;
        lastViewportSigRef.current = '';
        if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
          setRenderTick((t) => (t + 1) % 1_000_000);
        } else if (resizeRaf === null) {
          resizeRaf = window.requestAnimationFrame(() => {
            resizeRaf = null;
            setRenderTick((t) => (t + 1) % 1_000_000);
          });
        }
      }
    });
    ro.observe(svgRef.current);
    return () => {
      ro.disconnect();
      if (resizeRaf !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(resizeRaf);
      }
    };
  }, [controller]);

  // Safety cleanup: always re-enable chart scroll, detach window drag listeners & cancel rAFs on unmount
  useEffect(() => {
    return () => {
      winDragCleanupRef.current?.();
      winDragCleanupRef.current = null;
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        if (dragRafIdRef.current !== null) {
          window.cancelAnimationFrame(dragRafIdRef.current);
          dragRafIdRef.current = null;
        }
        if (draftMoveRafRef.current !== null) {
          window.cancelAnimationFrame(draftMoveRafRef.current);
          draftMoveRafRef.current = null;
        }
        if (repaintRafIdRef.current !== null) {
          window.cancelAnimationFrame(repaintRafIdRef.current);
          repaintRafIdRef.current = null;
        }
      }
      if (dragRef.current) {
        dragRef.current = null;
        controller?.setScrollEnabled(true);
      }
    };
  }, [controller]);

  const hasRenderableDrawings = drawings.some(
    (d) =>
      d.visible !== false &&
      matchesInstrumentDrawing(d.instrumentId, instrumentId, symbol),
  );
  const shouldTrackViewportPaint = hasRenderableDrawings || draftPoints.length > 0 || isDragActive;

  // Ensure drawings pulled asynchronously from Cloud Sync or loaded before candles finish
  // immediately re-project once layout/candles settle.
  useEffect(() => {
    if (!controller || !hasRenderableDrawings) return;
    lastViewportSigRef.current = '';
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setRenderTick((t) => (t + 1) % 1_000_000);
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      refreshSvgRect();
      setRenderTick((t) => (t + 1) % 1_000_000);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [controller, hasRenderableDrawings, candles.length, instrumentId, timeframe]);

  // Repaint SVG drawings once per animation frame in lockstep with chart pan/zoom/candles
  // (skipped completely when no drawings exist on this chart or viewport signature hasn't changed!)
  useEffect(() => {
    if (!controller || !shouldTrackViewportPaint) return;
    lastViewportSigRef.current = controller.getViewportSyncSignature?.() ?? '';
    const scheduleRepaint = () => {
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        const sig = controller.getViewportSyncSignature?.() ?? '';
        if (!sig || sig !== lastViewportSigRef.current) {
          lastViewportSigRef.current = sig;
          setRenderTick((t) => (t + 1) % 1_000_000);
        }
        return;
      }
      if (repaintRafIdRef.current !== null) return;
      repaintRafIdRef.current = window.requestAnimationFrame(() => {
        repaintRafIdRef.current = null;
        const sig = controller.getViewportSyncSignature?.() ?? '';
        if (sig && sig === lastViewportSigRef.current) return;
        lastViewportSigRef.current = sig;
        setRenderTick((t) => (t + 1) % 1_000_000);
      });
    };
    const unsubPaint = controller.subscribeAfterPaint(scheduleRepaint);
    const unsubRange = !controller.hasAfterPaintSupport?.()
      ? controller.subscribeVisibleRangeChange(scheduleRepaint)
      : () => {};
    return () => {
      unsubPaint();
      unsubRange();
      if (repaintRafIdRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(repaintRafIdRef.current);
        repaintRafIdRef.current = null;
      }
    };
  }, [controller, shouldTrackViewportPaint]);

  const toChartPoint = (
    clientX: number,
    clientY: number,
    clampInside = false,
    preciseTime = true,
  ): ChartPoint | null => {
    if (!controller || !svgRef.current) return null;
    if (!svgRectRef.current) refreshSvgRect();
    const rect = svgRectRef.current ?? svgRef.current.getBoundingClientRect();
    const bounds = controller.getPlotAreaBounds();
    const x = clientX - rect.left - bounds.left;
    const y = clientY - rect.top - bounds.top;
    return controller.coordinateToPoint(x, y, clampInside, preciseTime);
  };

  const toLocalPlotPoint = (
    plotX: number,
    plotY: number,
    preciseTime = true,
    clampInside = true,
  ): ChartPoint | null => {
    if (!controller) return null;
    return controller.coordinateToPoint(plotX, plotY, clampInside, preciseTime);
  };

  const commitDrawing = (toolType: DrawingToolType, pts: ChartPoint[], extra?: Partial<ChartDrawingObject>) => {
    const defaults = getDefaultDrawingStyleForTool(toolType);
    const nowMs = Date.now();
    const drawing: ChartDrawingObject = {
      ...defaults,
      ...extra,
      id: `drw_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      instrumentId: normalizeInstrumentIdForSync(instrumentId),
      tool: toolType,
      points: pts,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };
    onAddDrawing(drawing);
    onSelectDrawing?.(null);
    setDraftPoints([]);
    setHoverPoint(null);
  };

  const startWindowDragListeners = () => {
    winDragCleanupRef.current?.();
    if (typeof window === 'undefined') return;
    const onWinPointerMove = (ev: PointerEvent) => {
      if (
        dragRef.current &&
        (ev.pointerId === undefined || dragRef.current.pointerId === undefined || ev.pointerId === dragRef.current.pointerId) &&
        Number.isFinite(ev.clientX) &&
        Number.isFinite(ev.clientY)
      ) {
        ev.preventDefault();
        scheduleDragMoveRef.current(ev.clientX, ev.clientY);
      }
    };
    const onWinTouchMove = (ev: TouchEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      let matched: Touch | null = null;
      if (drag.touchId !== undefined && drag.touchId !== null) {
        for (let i = 0; i < ev.touches.length; i += 1) {
          if (ev.touches[i].identifier === drag.touchId) {
            matched = ev.touches[i];
            break;
          }
        }
      } else if (ev.touches.length === 1) {
        matched = ev.touches[0];
        drag.touchId = matched.identifier;
      }
      if (!matched) return;
      ev.preventDefault();
      scheduleDragMoveRef.current(matched.clientX, matched.clientY);
    };
    const onWinPointerEnd = (ev: PointerEvent) => {
      if (
        dragRef.current &&
        (ev.pointerId === undefined || dragRef.current.pointerId === undefined || ev.pointerId === dragRef.current.pointerId)
      ) {
        finishActiveDragRef.current(ev.pointerId);
      }
    };
    const onWinTouchEnd = (ev: TouchEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.touchId !== undefined && drag.touchId !== null) {
        for (let i = 0; i < ev.touches.length; i += 1) {
          if (ev.touches[i].identifier === drag.touchId) return;
        }
      } else if (ev.touches.length > 0 && ev.type === 'touchend') {
        return;
      }
      finishActiveDragRef.current(drag.pointerId);
    };
    const onWinBlur = () => {
      if (dragRef.current) {
        finishActiveDragRef.current(dragRef.current.pointerId);
      }
    };
    window.addEventListener('pointermove', onWinPointerMove, { passive: false });
    window.addEventListener('pointerup', onWinPointerEnd);
    window.addEventListener('pointercancel', onWinPointerEnd);
    window.addEventListener('touchmove', onWinTouchMove, { passive: false });
    window.addEventListener('touchend', onWinTouchEnd);
    window.addEventListener('touchcancel', onWinTouchEnd);
    window.addEventListener('blur', onWinBlur);
    winDragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onWinPointerMove);
      window.removeEventListener('pointerup', onWinPointerEnd);
      window.removeEventListener('pointercancel', onWinPointerEnd);
      window.removeEventListener('touchmove', onWinTouchMove);
      window.removeEventListener('touchend', onWinTouchEnd);
      window.removeEventListener('touchcancel', onWinTouchEnd);
      window.removeEventListener('blur', onWinBlur);
    };
  };

  // Start dragging an individual control handle to resize/reposition an endpoint smoothly at 60 FPS
  const startHandleDrag = (e: React.PointerEvent, d: ChartDrawingObject, pointIndex: number) => {
    if (!isSelectMode || d.locked) return;
    e.preventDefault();
    e.stopPropagation();
    refreshSvgRect();
    onSelectDrawing?.(d.id);
    controller?.setScrollEnabled(false);
    if (svgRef.current) {
      svgRef.current.style.pointerEvents = 'auto';
    }
    const targetPt = d.points[pointIndex];
    const origHandleCoord =
      controller && targetPt ? controller.pointToCoordinate(targetPt.timeSec, targetPt.price) : null;
    dragRef.current = {
      mode: 'handle',
      drawingId: d.id,
      pointIndex,
      pointerId: e.pointerId,
      touchId: null,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origHandleCoord,
      origDrawing: d,
      currentDrawing: d,
      moved: false,
    };
    startWindowDragListeners();
    setIsDragActive(true);
    setDraggingDrawing(d);
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Non-fatal
    }
  };

  // Start dragging a drawing body to move the entire shape cleanly at 60 FPS
  const startBodyDrag = (e: React.PointerEvent, d: ChartDrawingObject) => {
    if (!isSelectMode) return;
    if (d.locked) {
      // Locked drawings remain selectable on tap without blocking chart touch pan
      e.stopPropagation();
      onSelectDrawing?.(d.id);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    refreshSvgRect();
    onSelectDrawing?.(d.id);

    const nowMs = Date.now();
    const isDoubleTap =
      lastBodyTapRef.current.id === d.id &&
      nowMs - lastBodyTapRef.current.timeMs < 320 &&
      Math.hypot(e.clientX - lastBodyTapRef.current.x, e.clientY - lastBodyTapRef.current.y) <= 18;
    lastBodyTapRef.current = { id: d.id, timeMs: nowMs, x: e.clientX, y: e.clientY };
    if (isDoubleTap && onOpenDrawingSettings) {
      onOpenDrawingSettings(d.id);
      return;
    }

    const startPt = toChartPoint(e.clientX, e.clientY, true, !CANDLE_SNAP_TOOLS.has(d.tool));
    if (!startPt) return;
    controller?.setScrollEnabled(false);
    if (svgRef.current) {
      svgRef.current.style.pointerEvents = 'auto';
    }
    const origCoords = d.points.map((p) =>
      controller ? controller.pointToCoordinate(p.timeSec, p.price) : null,
    );
    dragRef.current = {
      mode: 'move',
      drawingId: d.id,
      pointerId: e.pointerId,
      touchId: null,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origCoords,
      startPoint: startPt,
      origDrawing: d,
      currentDrawing: d,
      moved: false,
    };
    startWindowDragListeners();
    setIsDragActive(true);
    setDraggingDrawing(d);
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Non-fatal
    }
  };

  const applyActiveDragMove = (clientX: number, clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = clientX - drag.startClientX;
    const dy = clientY - drag.startClientY;

    let nextPoints: ChartPoint[];
    const usePreciseForDrag = !CANDLE_SNAP_TOOLS.has(drag.origDrawing.tool);

    if (drag.mode === 'handle') {
      let pt: ChartPoint | null = null;
      if (drag.origHandleCoord) {
        pt = toLocalPlotPoint(drag.origHandleCoord.x + dx, drag.origHandleCoord.y + dy, usePreciseForDrag);
      }
      if (!pt) {
        pt = toChartPoint(clientX, clientY, true, usePreciseForDrag);
      }
      if (!pt) return;

      nextPoints = drag.origDrawing.points.map((p, idx) => {
        if (idx !== drag.pointIndex) return p;
        if (drag.origDrawing.tool === 'hline') {
          return { timeSec: p.timeSec, price: pt.price };
        }
        if (drag.origDrawing.tool === 'vline') {
          return { timeSec: pt.timeSec, price: p.price };
        }
        return pt;
      });
      // For longPosition/shortPosition: dragging handle 1 or 2 also keeps the right edge X synced
      if (
        (drag.origDrawing.tool === 'longPosition' || drag.origDrawing.tool === 'shortPosition') &&
        nextPoints.length >= 3 &&
        (drag.pointIndex === 1 || drag.pointIndex === 2)
      ) {
        const otherIdx = drag.pointIndex === 1 ? 2 : 1;
        nextPoints[otherIdx] = { ...nextPoints[otherIdx], timeSec: pt.timeSec };
      }
    } else {
      const hasAllPixelCoords =
        drag.origCoords.length === drag.origDrawing.points.length &&
        drag.origCoords.every((c) => c !== null);

      const bounds = controller?.getPlotAreaBounds();
      const allPointsInsideViewport =
        Boolean(bounds) &&
        hasAllPixelCoords &&
        drag.origCoords.every(
          (c) => c !== null && c.x >= 0 && c.x <= bounds!.width && c.y >= 0 && c.y <= bounds!.height,
        );
      if (allPointsInsideViewport && drag.origDrawing.points.length <= 1) {
        nextPoints = drag.origDrawing.points.map((p, idx) => {
          const origC = drag.origCoords[idx]!;
          const mapped = toLocalPlotPoint(origC.x + dx, origC.y + dy, usePreciseForDrag, true);
          if (!mapped) return p;
          if (drag.origDrawing.tool === 'hline') {
            return { timeSec: p.timeSec, price: mapped.price };
          }
          if (drag.origDrawing.tool === 'vline') {
            return { timeSec: mapped.timeSec, price: p.price };
          }
          return mapped;
        });
      } else {
        // Translate multi-point / partially off-screen drawings in (timeSec, price) delta space so
        // off-screen endpoints NEVER get clamped/teleported to the viewport edge!
        const pt = toChartPoint(clientX, clientY, true, usePreciseForDrag);
        if (!pt) return;
        const dt = pt.timeSec - drag.startPoint.timeSec;
        const dp = pt.price - drag.startPoint.price;
        nextPoints = drag.origDrawing.points.map((p) => ({
          timeSec:
            drag.origDrawing.tool === 'hline'
              ? p.timeSec
              : drag.origDrawing.tool === 'vline'
                ? pt.timeSec
                : Math.round(p.timeSec + dt),
          price: drag.origDrawing.tool === 'vline' ? p.price : p.price + dp,
        }));
      }
    }

    const updated: ChartDrawingObject = {
      ...drag.origDrawing,
      points: nextPoints,
      updatedAtMs: Date.now(),
    };
    drag.currentDrawing = updated;
    drag.moved = drag.moved || Math.hypot(dx, dy) >= 2;
    setDraggingDrawing(updated);
  };

  const scheduleDragMove = (clientX: number, clientY: number) => {
    pendingDragClientRef.current = { x: clientX, y: clientY };
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      applyActiveDragMove(clientX, clientY);
      pendingDragClientRef.current = null;
      return;
    }
    if (dragRafIdRef.current !== null) return;
    dragRafIdRef.current = window.requestAnimationFrame(() => {
      dragRafIdRef.current = null;
      const pending = pendingDragClientRef.current;
      pendingDragClientRef.current = null;
      if (pending && dragRef.current) {
        applyActiveDragMove(pending.x, pending.y);
      }
    });
  };

  const finishActiveDrag = (pointerId?: number) => {
    winDragCleanupRef.current?.();
    winDragCleanupRef.current = null;
    if (dragRafIdRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(dragRafIdRef.current);
      dragRafIdRef.current = null;
    }
    const pending = pendingDragClientRef.current;
    pendingDragClientRef.current = null;
    if (pending && dragRef.current) {
      applyActiveDragMove(pending.x, pending.y);
    }

    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    controller?.setScrollEnabled(true);
    if (svgRef.current) {
      svgRef.current.style.pointerEvents = isSelectMode ? 'none' : 'auto';
    }
    if (pointerId !== undefined) {
      try {
        svgRef.current?.releasePointerCapture(pointerId);
      } catch {
        // Non-fatal
      }
    }
    if (drag.moved) {
      lastBodyTapRef.current = { id: '', timeMs: 0, x: 0, y: 0 };
      onUpdateDrawing?.(drag.currentDrawing);
    }
    setIsDragActive(false);
    setDraggingDrawing(null);
  };

  const scheduleDragMoveRef = useRef(scheduleDragMove);
  scheduleDragMoveRef.current = scheduleDragMove;
  const finishActiveDragRef = useRef(finishActiveDrag);
  finishActiveDragRef.current = finishActiveDrag;

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (isSelectMode) return;
    e.preventDefault();
    e.stopPropagation();
    refreshSvgRect();
    const usePreciseForTool = !CANDLE_SNAP_TOOLS.has(activeTool);
    const pt = toChartPoint(e.clientX, e.clientY, false, usePreciseForTool);
    if (!pt) return;

    const toolType = activeTool as DrawingToolType;

    // Freehand Brush: press & drag, commit on pointerup
    if (toolType === 'brush') {
      isBrushDrawingRef.current = true;
      brushPointsRef.current = [pt];
      setDraftPoints([pt]);
      setHoverPoint(pt);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Non-fatal
      }
      return;
    }

    // Single-tap tools (hline, vline, hray, text, avwap, avp, adp)
    if (SINGLE_TAP_TOOLS.has(activeTool)) {
      if (toolType === 'text') {
        setPendingTextPoint(pt);
        setPendingTextValue('Key Level');
        return;
      }
      commitDrawing(toolType, [pt]);
      return;
    }

    // Multi-point Path tool: tap vertices; tap near previous vertex (or 5th point) finishes
    if (toolType === 'path') {
      if (draftPoints.length >= 2 && controller) {
        const prev = draftPoints[draftPoints.length - 1];
        const prevPx = controller.pointToCoordinate(prev.timeSec, prev.price);
        const curPx = controller.pointToCoordinate(pt.timeSec, pt.price);
        if (prevPx && curPx && Math.hypot(curPx.x - prevPx.x, curPx.y - prevPx.y) < 18) {
          commitDrawing('path', draftPoints);
          return;
        }
      }
      const next = [...draftPoints, pt];
      if (next.length >= 5) {
        commitDrawing('path', next);
      } else {
        setDraftPoints(next);
        setHoverPoint(pt);
      }
      return;
    }

    // Two-tap OR Press-Drag-Release tools
    if (draftPoints.length === 0) {
      setDraftPoints([pt]);
      setHoverPoint(pt);
      pressDraftStartPxRef.current = { x: e.clientX, y: e.clientY };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Non-fatal
      }
      return;
    }

    if (toolType === 'longPosition' || toolType === 'shortPosition') {
      const entry = draftPoints[0];
      const delta = Math.abs(pt.price - entry.price);
      const minDelta = Math.max(delta, Math.abs(entry.price) * 0.004 || 1);
      const isLong = toolType === 'longPosition';
      const targetPt: ChartPoint = {
        timeSec: pt.timeSec,
        price: isLong ? entry.price + minDelta : entry.price - minDelta,
      };
      const stopPt: ChartPoint = {
        timeSec: pt.timeSec,
        price: isLong ? entry.price - minDelta * 0.5 : entry.price + minDelta * 0.5,
      };
      commitDrawing(toolType, [entry, targetPt, stopPt]);
      return;
    }

    commitDrawing(toolType, [draftPoints[0], pt]);
  };

  const applyDraftMove = (clientX: number, clientY: number) => {
    if (isSelectMode || dragRef.current) return;
    if (activeTool === 'brush' && isBrushDrawingRef.current) {
      const pt = toChartPoint(clientX, clientY, true);
      if (pt) {
        const arr = brushPointsRef.current;
        const last = arr[arr.length - 1];
        if (!last || last.timeSec !== pt.timeSec || last.price !== pt.price) {
          arr.push(pt);
          setDraftPoints([...arr]);
        }
      }
      return;
    }
    if (draftPoints.length === 0) return;
    const pt = toChartPoint(clientX, clientY, true, !CANDLE_SNAP_TOOLS.has(activeTool));
    if (pt) setHoverPoint(pt);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (isSelectMode || dragRef.current) return;
    pendingDraftMoveRef.current = { x: e.clientX, y: e.clientY };
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      applyDraftMove(e.clientX, e.clientY);
      pendingDraftMoveRef.current = null;
      return;
    }
    if (draftMoveRafRef.current !== null) return;
    draftMoveRafRef.current = window.requestAnimationFrame(() => {
      draftMoveRafRef.current = null;
      const p = pendingDraftMoveRef.current;
      pendingDraftMoveRef.current = null;
      if (p) applyDraftMove(p.x, p.y);
    });
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draftMoveRafRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(draftMoveRafRef.current);
      draftMoveRafRef.current = null;
    }
    pendingDraftMoveRef.current = null;
    if (dragRef.current) {
      finishActiveDrag(e.pointerId);
      return;
    }
    if (activeTool === 'brush' && isBrushDrawingRef.current) {
      isBrushDrawingRef.current = false;
      const pts = brushPointsRef.current;
      brushPointsRef.current = [];
      if (pts.length >= 2) {
        commitDrawing('brush', pts);
      } else {
        setDraftPoints([]);
      }
      return;
    }

    // Smooth Press-Drag-Release support for 2-point tools
    if (
      !isSelectMode &&
      !SINGLE_TAP_TOOLS.has(activeTool) &&
      activeTool !== 'path' &&
      draftPoints.length === 1 &&
      pressDraftStartPxRef.current
    ) {
      const dist = Math.hypot(
        e.clientX - pressDraftStartPxRef.current.x,
        e.clientY - pressDraftStartPxRef.current.y,
      );
      pressDraftStartPxRef.current = null;
      if (dist >= 14) {
        const endPt = toChartPoint(e.clientX, e.clientY, true, !CANDLE_SNAP_TOOLS.has(activeTool));
        if (endPt) {
          const toolType = activeTool as DrawingToolType;
          if (toolType === 'longPosition' || toolType === 'shortPosition') {
            const entry = draftPoints[0];
            const delta = Math.abs(endPt.price - entry.price);
            const minDelta = Math.max(delta, Math.abs(entry.price) * 0.004 || 1);
            const isLong = toolType === 'longPosition';
            commitDrawing(toolType, [
              entry,
              { timeSec: endPt.timeSec, price: isLong ? entry.price + minDelta : entry.price - minDelta },
              { timeSec: endPt.timeSec, price: isLong ? entry.price - minDelta * 0.5 : entry.price + minDelta * 0.5 },
            ]);
          } else {
            commitDrawing(toolType, [draftPoints[0], endPt]);
          }
        }
      }
    }
  };

  const bounds = controller?.getPlotAreaBounds() ?? { left: 0, top: 0, width: 320, height: 320 };
  const svgW = svgRef.current?.clientWidth || svgRectRef.current?.width || bounds.left + bounds.width + 66;
  const svgH = svgRef.current?.clientHeight || svgRectRef.current?.height || bounds.top + bounds.height + 26;
  const rightAxisX = bounds.left + bounds.width;
  const bottomAxisY = bounds.top + bounds.height;

  const toSvgPoint = (timeSec: number, price: number): { x: number; y: number } | null => {
    if (!controller) return null;
    const pt = controller.pointToCoordinate(timeSec, price);
    return pt ? { x: bounds.left + pt.x, y: bounds.top + pt.y } : null;
  };
  const toSvgX = (timeSec: number): number | null => {
    if (!controller) return null;
    const x = controller.timeToCoordinate(timeSec);
    return x !== null && Number.isFinite(x) ? bounds.left + x : null;
  };
  const toSvgY = (price: number): number | null => {
    if (!controller) return null;
    const y = controller.priceToCoordinate(price);
    return y !== null && Number.isFinite(y) ? bounds.top + y : null;
  };

  const visibleDrawings = drawings
    .filter((d) => matchesInstrumentDrawing(d.instrumentId, instrumentId, symbol))
    .map((d) => (draggingDrawing && draggingDrawing.id === d.id ? draggingDrawing : d));

  const renderHandle = (
    d: ChartDrawingObject,
    pointIndex: number,
    cx: number,
    cy: number,
    ringColor = '#38BDF8',
  ) => {
    if (!isSelectMode || d.locked) return null;
    return (
      <g
        key={`handle-${d.id}-${pointIndex}`}
        data-testid={`drawing-handle-${d.id}-${pointIndex}`}
        onPointerDown={(e) => startHandleDrag(e, d, pointIndex)}
        style={{ pointerEvents: 'all', touchAction: 'none', cursor: 'grab' }}
      >
        {/* Invisible thumb-friendly 48px touch target */}
        <circle cx={cx} cy={cy} r={24} fill="transparent" />
        {/* Crisp TradingView-style resize handle */}
        <circle cx={cx} cy={cy} r={7} fill="#0B0F19" stroke={ringColor} strokeWidth={2.3} />
        <circle cx={cx} cy={cy} r={2.4} fill={ringColor} />
      </g>
    );
  };

  const renderRightPriceAxisBadge = (y: number, price: number, color: string, keyId: string) => {
    if (y < bounds.top - 2 || y > bottomAxisY + 2) return null;
    const labelText = price.toFixed(pricePrecision);
    const availW = Math.max(40, svgW - rightAxisX - 1);
    const pillW = availW;
    const fontSize = labelText.length * 6.0 + 6 > availW ? 9 : 10.5;
    const clampedY = Math.max(bounds.top + 10, Math.min(bottomAxisY - 10, y));
    return (
      <g key={`axis-price-${keyId}`} style={{ pointerEvents: 'none' }}>
        <rect
          x={rightAxisX + 1}
          y={clampedY - 10}
          width={pillW}
          height={20}
          rx={2}
          fill={color}
        />
        <text
          x={rightAxisX + 1 + pillW - 3}
          y={clampedY + 3.5}
          textAnchor="end"
          fill="#FFFFFF"
          fontSize={fontSize}
          fontWeight={700}
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {labelText}
        </text>
      </g>
    );
  };

  const renderBottomTimeAxisBadge = (x: number, timeSec: number, color: string, keyId: string) => {
    if (x < bounds.left - 2 || x > rightAxisX + 2) return null;
    const labelText =
      controller?.formatChartAxisTimestamp(timeSec, timeframe) || formatVLineAxisDate(timeSec, timeframe);
    if (!labelText) return null;
    const pillW = Math.min(Math.max(88, labelText.length * 6.3 + 14), Math.max(92, bounds.width - 8));
    const clampedX = Math.max(bounds.left + 2, Math.min(rightAxisX - pillW - 2, x - pillW / 2));
    const badgeY = Math.max(2, svgH - 22);
    return (
      <g key={`axis-time-${keyId}`} style={{ pointerEvents: 'none' }}>
        <rect x={clampedX} y={badgeY} width={pillW} height={20} rx={3} fill={color} />
        <text
          x={clampedX + pillW / 2}
          y={badgeY + 13.5}
          textAnchor="middle"
          fill="#FFFFFF"
          fontSize={10}
          fontWeight={700}
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {labelText}
        </text>
      </g>
    );
  };

  const lastCandleKey = candles.length > 0 ? `${candles.length}:${candles[candles.length - 1].openTimeMs}:${candles[candles.length - 1].close}` : '0';

  const renderProfileOverlay = (
    d: ChartDrawingObject,
    startSec: number,
    endSec: number | null,
    isDeltaMode: boolean,
    isSelected: boolean,
  ) => {
    if (!controller || candles.length === 0) return null;
    const color = d.color || (isDeltaMode ? '#A855F7' : '#3B82F6');
    const opacity = d.opacity ?? 1;
    const strokeWidth = d.lineWidth || 1.2;
    const dashArray = computeStrokeDashArray(d.lineStyle, strokeWidth) || '3 3';
    const startMs = startSec * 1000;
    const endMs = endSec !== null ? endSec * 1000 : Number.POSITIVE_INFINITY;
    const loMs = Math.min(startMs, endMs);
    const hiMs = Math.max(startMs, endMs);
    const rows = 24;

    // Historical fixed-range profiles that end before the live bar don't depend on live ticks!
    const lastBarOpenMs = candles[candles.length - 1]?.openTimeMs ?? 0;
    const touchesLiveBar = hiMs >= lastBarOpenMs;
    const liveKeyPart = touchesLiveBar ? lastCandleKey : `${candles.length}`;
    const cacheKey = `prof:${d.id}:${loMs}:${hiMs}:${isDeltaMode ? 1 : 0}:${liveKeyPart}`;
    type CachedProfile = {
      minP: number;
      maxP: number;
      step: number;
      buyBins: Float64Array;
      sellBins: Float64Array;
      maxBin: number;
      pocIdx: number;
    };
    let cached = profileCacheRef.current.get(cacheKey) as CachedProfile | undefined;
    if (!cached) {
      const slice = candles.filter((c) => c.openTimeMs >= loMs && c.openTimeMs <= hiMs);
      if (slice.length === 0) return null;
      let minP = Infinity;
      let maxP = -Infinity;
      for (const c of slice) {
        if (c.low < minP) minP = c.low;
        if (c.high > maxP) maxP = c.high;
      }
      if (!(maxP > minP)) return null;

      const step = (maxP - minP) / rows;
      const buyBins = new Float64Array(rows);
      const sellBins = new Float64Array(rows);
      for (const c of slice) {
        const idx = Math.max(0, Math.min(rows - 1, Math.floor(((c.close - minP) / (maxP - minP)) * (rows - 1))));
        const vol = Math.max(1, c.volume || 1);
        if (c.close >= c.open) buyBins[idx] += vol;
        else sellBins[idx] += vol;
      }

      let maxBin = 0;
      let pocIdx = 0;
      for (let i = 0; i < rows; i += 1) {
        const val = isDeltaMode ? Math.abs(buyBins[i] - sellBins[i]) : buyBins[i] + sellBins[i];
        if (val > maxBin) {
          maxBin = val;
          pocIdx = i;
        }
      }
      if (maxBin <= 0) return null;
      cached = { minP, maxP, step, buyBins, sellBins, maxBin, pocIdx };
      if (profileCacheRef.current.size > 48) profileCacheRef.current.clear();
      profileCacheRef.current.set(cacheKey, cached);
    }

    const { minP, step, buyBins, sellBins, maxBin, pocIdx } = cached;
    const xLeftRaw = toSvgX(Math.floor(loMs / 1000));
    const xRightRaw = endSec !== null ? toSvgX(Math.floor(hiMs / 1000)) : rightAxisX;
    const xStart = xLeftRaw !== null ? Math.min(xLeftRaw, xRightRaw ?? rightAxisX) : bounds.left;
    const xEnd = xRightRaw !== null ? Math.max(xLeftRaw ?? bounds.left, xRightRaw) : rightAxisX;
    const maxBarW = Math.max(36, Math.min(140, (xEnd - xStart) * 0.45));
    const pocPrice = minP + (pocIdx + 0.5) * step;
    const pocY = toSvgY(pocPrice);
    const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
    const p2 = d.points[1] ? toSvgPoint(d.points[1].timeSec, d.points[1].price) : null;

    return {
      geom: (
        <g key={d.id} opacity={opacity}>
          <g
            onPointerDown={(e) => startBodyDrag(e, d)}
            style={{
              pointerEvents: isSelectMode ? (isSelected && !d.locked ? 'all' : 'stroke') : 'none',
              touchAction: 'none',
              cursor: d.locked ? 'pointer' : 'move',
            }}
          >
            {d.showFill !== false && (
              <rect
                x={xStart}
                y={bounds.top}
                width={Math.max(8, xEnd - xStart)}
                height={bounds.height}
                fill={d.fillColor || (isDeltaMode ? 'rgba(168,85,247,0.05)' : 'rgba(59,130,246,0.05)')}
                fillOpacity={d.fillOpacity ?? 1}
                stroke={isSelected ? '#38BDF8' : color}
                strokeOpacity={isSelected ? 1 : 0.45}
                strokeWidth={isSelected ? Math.max(1.5, strokeWidth) : strokeWidth}
                strokeDasharray={dashArray}
              />
            )}
            {Array.from({ length: rows }, (_, i) => {
              const pLow = minP + i * step;
              const pHigh = pLow + step;
              const y1 = toSvgY(pHigh);
              const y2 = toSvgY(pLow);
              if (y1 === null || y2 === null) return null;
              const barH = Math.max(1.5, Math.abs(y2 - y1) - 1);
              const yTop = Math.min(y1, y2);
              const delta = buyBins[i] - sellBins[i];
              const tot = buyBins[i] + sellBins[i];
              const ratio = isDeltaMode ? Math.abs(delta) / maxBin : tot / maxBin;
              const w = Math.max(1, ratio * maxBarW);
              const fill = isDeltaMode
                ? delta >= 0
                  ? 'rgba(16,185,129,0.58)'
                  : 'rgba(244,63,94,0.58)'
                : i === pocIdx
                  ? 'rgba(245,158,11,0.72)'
                  : 'rgba(56,189,248,0.42)';
              return <rect key={i} x={xStart} y={yTop} width={w} height={barH} fill={fill} rx={1} />;
            })}
            {pocY !== null && (
              <line
                x1={xStart}
                y1={pocY}
                x2={xEnd}
                y2={pocY}
                stroke="#F59E0B"
                strokeWidth={1.4}
                strokeDasharray="4 2"
              />
            )}
          </g>
          {isSelected && p1 && renderHandle(d, 0, p1.x, p1.y, color)}
          {isSelected && p2 && renderHandle(d, 1, p2.x, p2.y, color)}
        </g>
      ),
      badge: null,
    };
  };

  interface RenderedShapeSplit {
    geom: React.ReactNode;
    badge?: React.ReactNode;
  }

  const renderShape = (d: ChartDrawingObject, isDraft = false): RenderedShapeSplit | null => {
    if (!controller || d.points.length === 0) return null;
    if (d.visible === false) return null;
    const color = d.color || '#38BDF8';
    const strokeWidth = d.lineWidth || 2;
    const opacity = d.opacity ?? 1;
    const dashArray = isDraft ? '4 4' : computeStrokeDashArray(d.lineStyle, strokeWidth);
    const isSelected = !isDraft && selectedDrawingId === d.id;
    const hasAlert = !isDraft && Boolean(alertDrawingIds?.has(d.id));
    const bodyPointerStyle = isSelectMode ? 'stroke' : 'none';
    const boxPointerStyle = isSelectMode ? (d.locked ? 'stroke' : 'all') : 'none';

    const renderAlertBellBadge = (cx: number, cy: number, keyId: string) => {
      if (cy < bounds.top + 4 || cy > bottomAxisY - 4) return null;
      const clampedX = Math.max(bounds.left + 14, Math.min(rightAxisX - 14, cx));
      return (
        <g key={`alert-bell-${keyId}`} data-testid={`drawing-alert-badge-${keyId}`} style={{ pointerEvents: 'none' }}>
          <circle cx={clampedX} cy={cy} r={8.5} fill="#0F172A" stroke="#F59E0B" strokeWidth={1.4} />
          <path
            d={`M${clampedX - 3.3} ${cy + 1.8}h6.6l-.7-1.1v-1.7a2.6 2.6 0 0 0-5.2 0v1.7z`}
            fill="#FBBF24"
          />
          <circle cx={clampedX} cy={cy + 3.1} r={1} fill="#FBBF24" />
        </g>
      );
    };

    // 1. HORIZONTAL LINE (Movable vertically + Live Right Price Axis Badge!)
    if (d.tool === 'hline') {
      const y = toSvgY(d.points[0].price);
      if (y === null) return null;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'ns-resize' }}
            >
              <line x1={bounds.left} y1={y} x2={rightAxisX} y2={y} stroke="transparent" strokeWidth={34} />
              <line
                x1={bounds.left}
                y1={y}
                x2={rightAxisX}
                y2={y}
                stroke={color}
                strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth}
                strokeDasharray={dashArray}
              />
            </g>
            {hasAlert && renderAlertBellBadge(rightAxisX - 18, y, d.id)}
            {isSelected && renderHandle(d, 0, bounds.left + bounds.width * 0.5, y, color)}
          </g>
        ),
        badge: renderRightPriceAxisBadge(y, d.points[0].price, color, d.id),
      };
    }

    // 2. HORIZONTAL RAY (Movable + Resizable Anchor + Live Right Price Axis Badge!)
    if (d.tool === 'hray') {
      const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      if (!p1) return null;
      const startX = d.extendLeft ? bounds.left : p1.x;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <line x1={startX} y1={p1.y} x2={rightAxisX} y2={p1.y} stroke="transparent" strokeWidth={34} />
              <line
                x1={startX}
                y1={p1.y}
                x2={rightAxisX}
                y2={p1.y}
                stroke={color}
                strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth}
                strokeDasharray={dashArray}
              />
            </g>
            {hasAlert && renderAlertBellBadge(Math.max(startX + 18, rightAxisX - 18), p1.y, d.id)}
            {isSelected && !d.locked ? renderHandle(d, 0, p1.x, p1.y, color) : <circle cx={p1.x} cy={p1.y} r={3.5} fill={color} style={{ pointerEvents: 'none' }} />}
          </g>
        ),
        badge: renderRightPriceAxisBadge(p1.y, d.points[0].price, color, d.id),
      };
    }

    // 3. VERTICAL LINE (Movable horizontally + Live Bottom Time Axis Date & Time Badge!)
    if (d.tool === 'vline') {
      const x = toSvgX(d.points[0].timeSec);
      if (x === null) return null;
      const vDash = d.lineStyle ? dashArray : '4 3';
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'ew-resize' }}
            >
              <line x1={x} y1={bounds.top} x2={x} y2={bottomAxisY} stroke="transparent" strokeWidth={34} />
              <line
                x1={x}
                y1={bounds.top}
                x2={x}
                y2={bottomAxisY}
                stroke={color}
                strokeWidth={isSelected ? strokeWidth + 1.2 : strokeWidth}
                strokeDasharray={vDash}
              />
            </g>
            {isSelected && renderHandle(d, 0, x, bounds.top + bounds.height * 0.5, color)}
          </g>
        ),
        badge: renderBottomTimeAxisBadge(x, d.points[0].timeSec, color, d.id),
      };
    }

    // 4. TEXT ANNOTATION (Movable)
    if (d.tool === 'text') {
      const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      if (!p1) return null;
      const label = d.text || 'Note';
      const fSize = d.fontSize ?? 12;
      const txtCol = d.textColor || color;
      const boxW = Math.max(48, label.length * (fSize * 0.62) + 14);
      const boxH = Math.max(22, fSize + 10);
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              {d.showTextBg !== false && (
                <rect
                  x={p1.x - 4}
                  y={p1.y - boxH + 6}
                  width={boxW}
                  height={boxH}
                  rx={5}
                  fill={d.textBgColor || 'rgba(15, 23, 42, 0.88)'}
                  fillOpacity={d.textBgOpacity ?? 0.9}
                  stroke={isSelected ? '#FBBF24' : color}
                  strokeWidth={isSelected ? 1.6 : 1}
                />
              )}
              <text x={p1.x + 3} y={p1.y - 1} fill={txtCol} fontSize={fSize} fontWeight={d.fontBold === false ? 500 : 700}>
                {label}
              </text>
            </g>
            {isSelected && renderHandle(d, 0, p1.x - 4, p1.y - 5, '#FBBF24')}
          </g>
        ),
      };
    }

    // 5. ANCHORED VWAP (Movable anchor + Memoized cumulative VWAP)
    if (d.tool === 'avwap') {
      const startMs = d.points[0].timeSec * 1000;
      const avwapColor = d.color || '#F472B6';
      const cacheKey = `avwap:${d.id}:${startMs}:${lastCandleKey}`;
      let vwapPts = profileCacheRef.current.get(cacheKey) as Array<{ timeSec: number; price: number }> | undefined;
      if (!vwapPts) {
        const slice = candles.filter((c) => c.openTimeMs >= startMs);
        vwapPts = [];
        let cumPV = 0;
        let cumV = 0;
        for (const c of slice) {
          const tp = (c.high + c.low + c.close) / 3;
          const v = Math.max(1, c.volume || 1);
          cumPV += tp * v;
          cumV += v;
          vwapPts.push({ timeSec: Math.floor(c.openTimeMs / 1000), price: cumPV / cumV });
        }
        if (profileCacheRef.current.size > 48) profileCacheRef.current.clear();
        profileCacheRef.current.set(cacheKey, vwapPts);
      }
      const pAnchor = toSvgPoint(d.points[0].timeSec, d.points[0].price);
      if (vwapPts.length >= 2) {
        // Clip Anchored VWAP polyline to visible viewport window + decimate for 60 FPS SVG rendering
        const visRange = controller.getVisibleLogicalRange();
        let visStartSec = -Infinity;
        let visEndSec = Infinity;
        if (visRange && candles.length > 0) {
          const loIdx = Math.max(0, Math.floor(visRange.from) - 2);
          const hiIdx = Math.min(candles.length - 1, Math.ceil(visRange.to) + 2);
          if (loIdx <= hiIdx) {
            visStartSec = Math.floor(candles[loIdx].openTimeMs / 1000);
            visEndSec = Math.floor(candles[hiIdx].openTimeMs / 1000);
          }
        }
        const clippedPts = vwapPts.filter((vp) => vp.timeSec >= visStartSec && vp.timeSec <= visEndSec);
        const sourcePts = clippedPts.length >= 2 ? clippedPts : vwapPts;
        const maxPolyPts = Math.max(120, Math.round(bounds.width * 1.5));
        const stride = sourcePts.length > maxPolyPts ? Math.ceil(sourcePts.length / maxPolyPts) : 1;
        const pts: string[] = [];
        for (let i = 0; i < sourcePts.length; i += stride) {
          const vp = sourcePts[i];
          const coord = toSvgPoint(vp.timeSec, vp.price);
          if (coord) pts.push(`${coord.x.toFixed(1)},${coord.y.toFixed(1)}`);
        }
        if (stride > 1 && sourcePts.length > 0) {
          const lastVp = sourcePts[sourcePts.length - 1];
          const lastCoord = toSvgPoint(lastVp.timeSec, lastVp.price);
          if (lastCoord) pts.push(`${lastCoord.x.toFixed(1)},${lastCoord.y.toFixed(1)}`);
        }
        if (pts.length >= 2) {
          return {
            geom: (
              <g key={d.id} opacity={opacity}>
                <g
                  onPointerDown={(e) => startBodyDrag(e, d)}
                  style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
                >
                  <polyline points={pts.join(' ')} fill="none" stroke="transparent" strokeWidth={34} />
                  <polyline
                    points={pts.join(' ')}
                    fill="none"
                    stroke={avwapColor}
                    strokeWidth={isSelected ? strokeWidth + 0.8 : strokeWidth}
                    strokeDasharray={dashArray}
                  />
                </g>
                {isSelected && pAnchor && renderHandle(d, 0, pAnchor.x, pAnchor.y, avwapColor)}
              </g>
            ),
          };
        }
      }
      if (!pAnchor) return null;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <line x1={pAnchor.x} y1={pAnchor.y} x2={rightAxisX} y2={pAnchor.y} stroke="transparent" strokeWidth={34} />
              <line
                x1={pAnchor.x}
                y1={pAnchor.y}
                x2={rightAxisX}
                y2={pAnchor.y}
                stroke={avwapColor}
                strokeWidth={strokeWidth}
                strokeDasharray={dashArray || '4 2'}
              />
            </g>
            {isSelected && renderHandle(d, 0, pAnchor.x, pAnchor.y, avwapColor)}
          </g>
        ),
      };
    }

    if (d.tool === 'avp' || d.tool === 'adp') {
      return renderProfileOverlay(d, d.points[0].timeSec, null, d.tool === 'adp', isSelected);
    }

    // 6. FREEHAND BRUSH & MULTI-POINT PATH (Movable + Resizable vertices on Path)
    if (d.tool === 'brush' || d.tool === 'path') {
      const coords: Array<{ x: number; y: number; idx: number }> = [];
      d.points.forEach((pt, idx) => {
        const c = toSvgPoint(pt.timeSec, pt.price);
        if (c) coords.push({ x: c.x, y: c.y, idx });
      });
      if (coords.length < 2) return null;
      const polyStr = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <polyline points={polyStr} fill="none" stroke="transparent" strokeWidth={32} />
              <polyline
                points={polyStr}
                fill="none"
                stroke={color}
                strokeWidth={isSelected ? strokeWidth + 1.5 : strokeWidth}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={dashArray}
              />
            </g>
            {d.tool === 'path' &&
              coords.map((c) =>
                isSelected && !d.locked ? (
                  renderHandle(d, c.idx, c.x, c.y, color)
                ) : (
                  <circle key={c.idx} cx={c.x} cy={c.y} r={3.2} fill={color} style={{ pointerEvents: 'none' }} />
                ),
              )}
            {d.tool === 'brush' && isSelected && coords.length >= 2 && (
              <>
                {renderHandle(d, 0, coords[0].x, coords[0].y, color)}
                {renderHandle(d, coords[coords.length - 1].idx, coords[coords.length - 1].x, coords[coords.length - 1].y, color)}
              </>
            )}
          </g>
        ),
      };
    }

    if (d.points.length < 2) return null;
    const p1 = toSvgPoint(d.points[0].timeSec, d.points[0].price);
    const p2 = toSvgPoint(d.points[1].timeSec, d.points[1].price);
    if (!p1 || !p2) return null;

    if (d.tool === 'frvp' || d.tool === 'frdp' || d.tool === 'frvdt') {
      return renderProfileOverlay(d, d.points[0].timeSec, d.points[1].timeSec, d.tool === 'frdp', isSelected);
    }

    // 7. LONG / SHORT POSITION (Movable body + 3 Resizable handles: Entry, TP Target, SL Stop!)
    if (d.tool === 'longPosition' || d.tool === 'shortPosition') {
      const isLong = d.tool === 'longPosition';
      const entry = d.points[0];
      const target = d.points[1];
      const stop = d.points[2] ?? {
        timeSec: target.timeSec,
        price: isLong
          ? entry.price - Math.abs(target.price - entry.price) * 0.5
          : entry.price + Math.abs(target.price - entry.price) * 0.5,
      };
      const yEntry = toSvgY(entry.price);
      const yTarget = toSvgY(target.price);
      const yStop = toSvgY(stop.price);
      if (yEntry === null || yTarget === null || yStop === null) return null;
      const rx = Math.min(p1.x, p2.x);
      const rw = Math.max(54, Math.abs(p2.x - p1.x));
      const reward = Math.abs(target.price - entry.price);
      const risk = Math.max(1e-9, Math.abs(entry.price - stop.price));
      const rr = (reward / risk).toFixed(2);
      const fillOp = d.showFill === false ? 0 : d.targetFillOpacity ?? d.fillOpacity ?? 0.2;
      const stopFillOp = d.showFill === false ? 0 : d.stopFillOpacity ?? d.fillOpacity ?? 0.2;
      const targetColor = d.targetFillColor || '#089981';
      const stopColor = d.stopFillColor || '#F23645';
      const entryColor = d.color || '#787B86';
      const showStats = d.showStats !== false && (Boolean(d.alwaysShowStats) || isSelected);
      const midX = rx + rw / 2;
      const targetPct = entry.price !== 0 ? (reward / entry.price) * 100 : 0;
      const stopPct = entry.price !== 0 ? (risk / entry.price) * 100 : 0;
      const targetTxt = `Target: ${reward.toFixed(pricePrecision)} (${targetPct.toFixed(2)}%)`;
      const stopTxt = `Stop: ${risk.toFixed(pricePrecision)} (${stopPct.toFixed(2)}%)`;
      const entryTxt = `${isLong ? 'Long' : 'Short'} · R/R: ${rr}`;
      const tPillW = Math.max(106, Math.round(targetTxt.length * 6.2 + 14));
      const sPillW = Math.max(100, Math.round(stopTxt.length * 6.2 + 14));
      const ePillW = Math.max(96, Math.round(entryTxt.length * 6.2 + 14));
      const tTop = Math.min(yEntry, yTarget);
      const tH = Math.max(2, Math.abs(yTarget - yEntry));
      const sTop = Math.min(yEntry, yStop);
      const sH = Math.max(2, Math.abs(yStop - yEntry));
      const targetPillY = yTarget <= yEntry ? tTop - 22 : tTop + tH + 4;
      const stopPillY = yStop >= yEntry ? sTop + sH + 4 : sTop - 22;
      const entryPillY = yTarget <= yEntry ? yEntry - 22 : yEntry + 4;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <rect
                x={rx}
                y={tTop}
                width={rw}
                height={tH}
                fill={targetColor}
                fillOpacity={fillOp}
                stroke="none"
              />
              <rect
                x={rx}
                y={sTop}
                width={rw}
                height={sH}
                fill={stopColor}
                fillOpacity={stopFillOp}
                stroke="none"
              />
              <line x1={rx} y1={yEntry} x2={rx + rw} y2={yEntry} stroke={entryColor} strokeWidth={Math.max(1, strokeWidth)} />
            </g>
            {showStats && (
              <g style={{ pointerEvents: 'none' }}>
                <rect x={midX - tPillW / 2} y={targetPillY} width={tPillW} height={19} rx={4} fill={targetColor} />
                <text x={midX} y={targetPillY + 13} textAnchor="middle" fill="#FFFFFF" fontSize={10} fontWeight={600}>
                  {targetTxt}
                </text>
                <rect x={midX - sPillW / 2} y={stopPillY} width={sPillW} height={19} rx={4} fill={stopColor} />
                <text x={midX} y={stopPillY + 13} textAnchor="middle" fill="#FFFFFF" fontSize={10} fontWeight={600}>
                  {stopTxt}
                </text>
                <rect x={midX - ePillW / 2} y={entryPillY} width={ePillW} height={19} rx={4} fill={entryColor} />
                <text x={midX} y={entryPillY + 13} textAnchor="middle" fill="#FFFFFF" fontSize={10} fontWeight={600}>
                  {entryTxt}
                </text>
              </g>
            )}
            {isSelected && (
              <>
                {renderHandle(d, 0, p1.x, yEntry, '#2962FF')}
                {renderHandle(d, 1, p2.x, yTarget, '#2962FF')}
                {d.points.length >= 3 && renderHandle(d, 2, p2.x, yStop, '#2962FF')}
              </>
            )}
          </g>
        ),
      };
    }

    // 8. PRICE RANGE / DATE RANGE (Movable + 2 Corner Resize Handles)
    if (d.tool === 'measure' || d.tool === 'dateRange') {
      const rx = Math.min(p1.x, p2.x);
      const ry = Math.min(p1.y, p2.y);
      const rw = Math.max(4, Math.abs(p2.x - p1.x));
      const rh = Math.max(4, Math.abs(p2.y - p1.y));
      const diff = d.points[1].price - d.points[0].price;
      const pct = d.points[0].price > 0 ? (diff / d.points[0].price) * 100 : 0;
      const dur = formatDurationSpan(d.points[1].timeSec - d.points[0].timeSec);
      const isUp = diff >= 0;
      const fillCol = d.color || (d.tool === 'dateRange' ? '#38BDF8' : isUp ? '#10B981' : '#F43F5E');
      const label =
        d.tool === 'dateRange'
          ? `${dur}`
          : `${diff >= 0 ? '+' : ''}${diff.toFixed(pricePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <rect
                x={rx}
                y={ry}
                width={rw}
                height={rh}
                fill={d.fillColor || fillCol}
                fillOpacity={d.showFill === false ? 0 : d.fillOpacity ?? 0.16}
                stroke={fillCol}
                strokeWidth={isSelected ? strokeWidth + 0.6 : strokeWidth}
                strokeDasharray={dashArray}
              />
              <rect x={rx} y={Math.max(bounds.top + 4, ry - 20)} width={Math.max(66, label.length * 6.5 + 12)} height={18} rx={4} fill={fillCol} />
              <text x={rx + 6} y={Math.max(bounds.top + 16, ry - 8)} fill="#FFFFFF" fontSize={10} fontWeight={700}>
                {label}
              </text>
            </g>
            {isSelected && (
              <>
                {renderHandle(d, 0, p1.x, p1.y, fillCol)}
                {renderHandle(d, 1, p2.x, p2.y, fillCol)}
              </>
            )}
          </g>
        ),
      };
    }

    // 9. RECTANGLE / ZONE BOX (Movable + 2 Corner Resize Handles + Fill/Dash/Text Support)
    if (d.tool === 'rectangle') {
      const rx = Math.min(p1.x, p2.x);
      const ry = Math.min(p1.y, p2.y);
      const rw = Math.max(4, Math.abs(p2.x - p1.x));
      const rh = Math.max(4, Math.abs(p2.y - p1.y));
      const fillCol = d.fillColor || color;
      const fillOp = d.showFill === false ? 0 : d.fillOpacity ?? 0.14;
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{ pointerEvents: boxPointerStyle, touchAction: 'none', cursor: 'move' }}
            >
              <rect
                x={rx}
                y={ry}
                width={rw}
                height={rh}
                fill={fillCol}
                fillOpacity={fillOp}
                stroke={color}
                strokeWidth={isSelected ? strokeWidth + 1.5 : strokeWidth}
                strokeDasharray={dashArray}
              />
              {d.text && d.showText !== false && (
                <text
                  x={rx + rw * 0.5}
                  y={ry + rh * 0.5 + 4}
                  textAnchor="middle"
                  fill={d.textColor || color}
                  fontSize={d.fontSize ?? 12}
                  fontWeight={700}
                >
                  {d.text}
                </text>
              )}
            </g>
            {isSelected && (
              <>
                {renderHandle(d, 0, p1.x, p1.y, color)}
                {renderHandle(d, 1, p2.x, p2.y, color)}
              </>
            )}
          </g>
        ),
      };
    }

    // 10. FIB RETRACEMENT (Movable + 2 Anchor Resize Handles + Synced Levels)
    if (d.tool === 'fibRetracement') {
      const xStart = Math.min(p1.x, p2.x);
      const xEnd = Math.max(p1.x, p2.x, xStart + 80);
      const priceDiff = d.points[1].price - d.points[0].price;
      const fibRatios =
        Array.isArray(d.fibLevels) && d.fibLevels.length > 0
          ? d.fibLevels.filter((lv) => lv.enabled !== false)
          : FIB_RATIOS.map((ratio) => ({ ratio, color: ratio === 0.5 || ratio === 0.618 ? '#F59E0B' : color, enabled: true }));
      return {
        geom: (
          <g key={d.id} opacity={opacity}>
            <g
              onPointerDown={(e) => startBodyDrag(e, d)}
              style={{
                pointerEvents: isSelectMode ? (isSelected && !d.locked ? 'all' : 'stroke') : 'none',
                touchAction: 'none',
                cursor: 'move',
              }}
            >
              {isSelected && (
                <rect
                  x={xStart}
                  y={Math.min(p1.y, p2.y)}
                  width={Math.max(4, xEnd - xStart)}
                  height={Math.max(8, Math.abs(p2.y - p1.y))}
                  fill="transparent"
                />
              )}
              {fibRatios.map((lv) => {
                const ratio = lv.ratio;
                const levelPrice = d.points[1].price - priceDiff * ratio;
                const ly = toSvgY(levelPrice);
                if (ly === null) return null;
                const lvCol = lv.color || (ratio === 0.5 || ratio === 0.618 ? '#F59E0B' : color);
                return (
                  <g key={ratio}>
                    <line
                      x1={xStart}
                      y1={ly}
                      x2={xEnd}
                      y2={ly}
                      stroke="transparent"
                      strokeWidth={22}
                    />
                    <line
                      x1={xStart}
                      y1={ly}
                      x2={xEnd}
                      y2={ly}
                      stroke={lvCol}
                      strokeWidth={ratio === 0.618 ? Math.max(1.6, strokeWidth) : strokeWidth * 0.75}
                      strokeDasharray={dashArray || (ratio === 0 || ratio === 1 ? undefined : '3 3')}
                    />
                    <text x={xStart + 4} y={ly - 3} fill="#CBD5E1" fontSize={9.5}>
                      {(ratio * 100).toFixed(1)}% ({levelPrice.toFixed(pricePrecision)})
                    </text>
                  </g>
                );
              })}
            </g>
            {isSelected && (
              <>
                {renderHandle(d, 0, p1.x, p1.y, '#F59E0B')}
                {renderHandle(d, 1, p2.x, p2.y, '#F59E0B')}
              </>
            )}
          </g>
        ),
      };
    }

    // 11. TRENDLINE & RAY (Movable body + 2 Endpoint Resize Handles + Extend Left/Right + Dash Styles)
    let x1 = p1.x;
    let y1 = p1.y;
    let x2 = p2.x;
    let y2 = p2.y;
    if (Math.abs(p2.x - p1.x) > 0.5) {
      const slope = (p2.y - p1.y) / (p2.x - p1.x);
      if (d.tool === 'ray') {
        const edgeX = p2.x > p1.x ? rightAxisX : bounds.left;
        x2 = edgeX;
        y2 = p1.y + slope * (edgeX - p1.x);
        if (d.extendLeft || d.extendAll) {
          const oppEdgeX = p2.x > p1.x ? bounds.left : rightAxisX;
          x1 = oppEdgeX;
          y1 = p1.y + slope * (oppEdgeX - p1.x);
        }
      } else {
        // Normalize left-to-right endpoints so right-to-left drawn trendlines extend cleanly
        const leftPt = p1.x <= p2.x ? p1 : p2;
        const rightPt = p1.x <= p2.x ? p2 : p1;
        x1 = leftPt.x;
        y1 = leftPt.y;
        x2 = rightPt.x;
        y2 = rightPt.y;
        if (d.extendRight || d.extendAll) {
          x2 = rightAxisX;
          y2 = leftPt.y + slope * (rightAxisX - leftPt.x);
        }
        if (d.extendLeft || d.extendAll) {
          x1 = bounds.left;
          y1 = leftPt.y + slope * (bounds.left - leftPt.x);
        }
      }
    }

    return {
      geom: (
        <g key={d.id} opacity={opacity}>
          <g
            onPointerDown={(e) => startBodyDrag(e, d)}
            style={{ pointerEvents: bodyPointerStyle, touchAction: 'none', cursor: 'move' }}
          >
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={34} />
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={color}
              strokeWidth={isSelected ? strokeWidth + 1.5 : strokeWidth}
              strokeDasharray={dashArray}
            />
          </g>
          {isSelected && !d.locked ? (
            <>
              {renderHandle(d, 0, p1.x, p1.y, color)}
              {renderHandle(d, 1, p2.x, p2.y, color)}
            </>
          ) : (
            <>
              <circle cx={p1.x} cy={p1.y} r={3.5} fill={color} style={{ pointerEvents: 'none' }} />
              <circle cx={p2.x} cy={p2.y} r={3.5} fill={color} style={{ pointerEvents: 'none' }} />
            </>
          )}
        </g>
      ),
    };
  };

  const draftDrawing: ChartDrawingObject | null =
    !isSelectMode && !SINGLE_TAP_TOOLS.has(activeTool) && draftPoints.length > 0
      ? {
          ...getDefaultDrawingStyleForTool(activeTool as DrawingToolType),
          id: '__draft__',
          instrumentId,
          tool: activeTool as DrawingToolType,
          points:
            activeTool === 'brush'
              ? draftPoints
              : hoverPoint
                ? [...draftPoints, hoverPoint]
                : draftPoints,
          createdAtMs: 0,
        }
      : null;

  const renderedItems = visibleDrawings
    .map((d) => renderShape(d, false))
    .filter((item): item is RenderedShapeSplit => Boolean(item));
  const draftRendered = draftDrawing ? renderShape(draftDrawing, true) : null;
  const clipId = 'mobile-drawings-plot-clip';

  return (
    <>
      <svg
        ref={svgRef}
        data-testid="mobile-drawing-overlay"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={(e) => {
          if (draftMoveRafRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(draftMoveRafRef.current);
            draftMoveRafRef.current = null;
          }
          pendingDraftMoveRef.current = null;
          isBrushDrawingRef.current = false;
          brushPointsRef.current = [];
          pressDraftStartPxRef.current = null;
          setDraftPoints([]);
          setHoverPoint(null);
          if (dragRef.current) finishActiveDrag(e.pointerId);
        }}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          zIndex: 13,
          overflow: 'hidden',
          pointerEvents: isSelectMode && !isDragActive ? 'none' : 'auto',
          touchAction: 'none',
        }}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={bounds.left} y={bounds.top} width={bounds.width} height={bounds.height} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          {renderedItems.map((it) => it.geom)}
          {draftRendered?.geom}
        </g>
        {renderedItems.map((it) => it.badge)}
        {draftRendered?.badge}
      </svg>

      {pendingTextPoint && (
        <div
          data-interactive-overlay="true"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setPendingTextPoint(null);
          }}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 55,
            background: 'rgba(2, 6, 23, 0.62)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <form
            onSubmit={(ev) => {
              ev.preventDefault();
              const trimmed = pendingTextValue.trim();
              if (trimmed) {
                commitDrawing('text', [pendingTextPoint], { text: trimmed });
              }
              setPendingTextPoint(null);
            }}
            style={{
              width: '100%',
              maxWidth: 300,
              background: '#111827',
              border: '1px solid #1E293B',
              borderRadius: 12,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              boxShadow: '0 16px 38px rgba(0,0,0,0.55)',
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 700, color: '#F1F5F9' }}>Add Chart Note</div>
            <input
              autoFocus
              type="text"
              maxLength={64}
              value={pendingTextValue}
              onChange={(ev) => setPendingTextValue(ev.target.value)}
              placeholder="Enter note text..."
              style={{
                width: '100%',
                padding: '9px 11px',
                borderRadius: 8,
                border: '1px solid #334155',
                background: '#0B0F19',
                color: '#F8FAFC',
                fontSize: 13,
                outline: 'none',
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={() => setPendingTextPoint(null)}
                style={{
                  padding: '7px 12px',
                  borderRadius: 8,
                  border: '1px solid #334155',
                  background: 'transparent',
                  color: '#94A3B8',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                style={{
                  padding: '7px 14px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#2563EB',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                Add Note
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
});
