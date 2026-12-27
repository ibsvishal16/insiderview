import React from 'react';
import {
  computeStrokeDashArray,
  getDefaultDrawingStyleForTool,
  hexToRgba,
  resolveDrawingFontStack,
} from '../../../chart-engine';
import type { DrawingRenderInput, DrawingRenderContext, DrawingRenderFrame } from './drawingRenderTypes';
import { renderBasicDrawing } from './renderBasicDrawings';
import { renderVolumeProfileDrawing } from './renderVolumeProfileDrawings';
import { renderDeltaProfileDrawing } from './renderDeltaProfileDrawings';
import { computeRangePriceBounds } from './chartWorkspaceHelpers';

function renderFixedRangeVdtDrawing(
  drawing: DrawingRenderInput,
  isDraft: boolean,
  ctx: DrawingRenderContext,
  frame: DrawingRenderFrame,
): React.ReactNode {
  const { controller, w, h, p0, isSelected, showHandles, selectHandlers, renderHandle, groupCursor } = frame;
  const { drawingsLocked, appTheme, candles } = ctx;
  const pt0 = drawing.points[0];
  const pt1 = drawing.points[1];
  if (!pt0 || !pt1) return null;

  const x0Raw = controller.timeToCoordinate(pt0.timeSec);
  const x1Raw = controller.timeToCoordinate(pt1.timeSec);
  const y1Raw = controller.priceToCoordinate(pt1.price);

  const isDark = appTheme !== 'light';
  const accentColor = '#22D3EE';
  const guideColor = isDark ? 'rgba(103, 232, 249, 0.72)' : 'rgba(2, 132, 199, 0.72)';

  const formatAxisDate = (sec: number) => {
    const d = new Date(sec * 1000);
    const day = String(d.getUTCDate()).padStart(2, '0');
    const month = d.toLocaleDateString('en-US', { month: 'short' });
    const yr = String(d.getUTCFullYear()).slice(-2);
    return `${day} ${month} '${yr}`;
  };

  if (isDraft) {
    if (x1Raw === null || !Number.isFinite(x1Raw)) return null;
    const p1 = { x: x1Raw, y: y1Raw !== null && Number.isFinite(y1Raw) ? y1Raw : p0.y };
    return (
      <g key={drawing.id} data-testid={`frvdt-draft-${drawing.id}`} style={{ pointerEvents: 'none' }}>
        <rect
          x={Math.min(p0.x, p1.x)}
          y={h - 22}
          width={Math.max(2, Math.abs(p1.x - p0.x))}
          height={20}
          fill={accentColor}
          fillOpacity={0.22}
        />
        <line x1={p0.x} y1={0} x2={p0.x} y2={h} stroke={guideColor} strokeWidth={1.2} strokeDasharray="3 3" />
        <line x1={p1.x} y1={0} x2={p1.x} y2={h} stroke={guideColor} strokeWidth={1.2} strokeDasharray="3 3" />
        <line
          x1={p0.x}
          y1={p0.y}
          x2={p1.x}
          y2={p1.y}
          stroke={accentColor}
          strokeWidth={1.2}
          data-testid="frvdt-draft-line"
        />
        <rect x={p0.x - 42} y={h - 22} width={84} height={20} rx={3} fill="#0891B2" />
        <text
          x={p0.x}
          y={h - 11}
          fill="#FFFFFF"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={10}
          fontWeight={600}
        >
          {formatAxisDate(pt0.timeSec)}
        </text>
        <rect x={p1.x - 42} y={h - 22} width={84} height={20} rx={3} fill="#0E7490" />
        <text
          x={p1.x}
          y={h - 11}
          fill="#FFFFFF"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={10}
          fontWeight={600}
        >
          {formatAxisDate(pt1.timeSec)}
        </text>
      </g>
    );
  }

  const minT = Math.min(pt0.timeSec, pt1.timeSec);
  const maxT = Math.max(pt0.timeSec, pt1.timeSec);
  const pt0IsLeft = pt0.timeSec <= pt1.timeSec;
  const leftRaw = pt0IsLeft ? x0Raw : x1Raw;
  const rightRaw = pt0IsLeft ? x1Raw : x0Raw;
  if (
    (leftRaw === null || !Number.isFinite(leftRaw)) &&
    (rightRaw === null || !Number.isFinite(rightRaw))
  ) {
    return null;
  }
  const resolvedLeftX = leftRaw !== null && Number.isFinite(leftRaw) ? leftRaw : 0;
  const resolvedRightX = rightRaw !== null && Number.isFinite(rightRaw) ? rightRaw : w;
  const minX = Math.min(resolvedLeftX, resolvedRightX);
  const maxX = Math.max(resolvedLeftX, resolvedRightX);
  if (maxX < 0 || minX > w) return null;

  const { pHigh, pLow } = computeRangePriceBounds(
    candles,
    minT,
    maxT,
    Math.max(pt0.price, pt1.price),
    Math.min(pt0.price, pt1.price),
  );

  const yHighRaw = controller.priceToCoordinate(pHigh);
  const yLowRaw = controller.priceToCoordinate(pLow);
  const minY = Math.min(yHighRaw ?? p0.y, yLowRaw ?? (y1Raw ?? p0.y)) - 4;
  const maxY = Math.max(yHighRaw ?? p0.y, yLowRaw ?? (y1Raw ?? p0.y)) + 4;
  const rectW = Math.max(12, maxX - minX);
  const rectH = Math.max(16, maxY - minY);
  const midY = (minY + maxY) * 0.5;

  const leftIdx = pt0IsLeft ? 0 : 1;
  const rightIdx = pt0IsLeft ? 1 : 0;

  return (
    <g
      key={drawing.id}
      data-testid={`drawing-shape-${drawing.id}`}
      data-selected={isSelected ? 'true' : 'false'}
      {...selectHandlers}
      style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
    >
      <rect
        data-testid={`frvdt-hit-area-${drawing.id}`}
        x={minX}
        y={minY}
        width={rectW}
        height={rectH}
        fill="rgba(0, 0, 0, 0.001)"
        style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
      />
      <rect
        data-testid={`frvdt-box-${drawing.id}`}
        x={minX}
        y={minY}
        width={rectW}
        height={rectH}
        rx={3}
        fill="none"
        stroke={accentColor}
        strokeWidth={isSelected ? 1.6 : 1}
        strokeOpacity={isSelected ? 0.85 : 0.36}
        strokeDasharray={isSelected ? undefined : '4 3'}
        style={{ pointerEvents: 'none' }}
      />
      {showHandles && renderHandle({ x: minX, y: midY }, leftIdx)}
      {showHandles && renderHandle({ x: maxX, y: midY }, rightIdx)}
    </g>
  );
}

export function renderDrawingElement(
  drawing: DrawingRenderInput,
  isDraft: boolean,
  ctx: DrawingRenderContext,
): React.ReactNode {
  const {
    controllerRef,
    wrapperRef,
    plotBounds,
    svgTick,
    selectedDrawingId,
    hoveredDrawingId,
    isDrawingInteractive,
    dragAnchor,
    dragBoxResize,
    drawingsLocked,
    activeTimeframe,
    magnetEnabled,
    resolveCanvasPoint,
    openChartContextMenu,
    openCreateAlertModal: _openCreateAlertModal,
    openFRVPSettingsModal,
    openDeltaProfileSettingsModal,
    openVdtProfileSettingsModal,
    setSelectedDrawingId,
    setEditingDrawingId,
    setHoveredDrawingId,
    setDragAnchor,
    setDragMove,
  } = ctx;

    const controller = controllerRef.current;
    const wrapper = wrapperRef.current;
    if (!controller || !wrapper || drawing.points.length === 0) return null;
    const w = plotBounds.width > 0 ? plotBounds.width : wrapper.clientWidth || 800;
    const h = plotBounds.height > 0 ? plotBounds.height : wrapper.clientHeight || 500;
    // Reference svgTick so React projects freshly on chart zoom/pan
    void svgTick;

    let p0 = controller.pointToCoordinate(drawing.points[0].timeSec, drawing.points[0].price);
    if (!p0) {
      const x0 = controller.timeToCoordinate(drawing.points[0].timeSec);
      const y0 = controller.priceToCoordinate(drawing.points[0].price);
      if (x0 !== null && Number.isFinite(x0)) {
        if (y0 !== null && Number.isFinite(y0)) {
          p0 = { x: x0, y: y0 };
        } else if (drawing.tool === 'vline') {
          p0 = { x: x0, y: 0 };
        }
      }
    }
    if (!p0) return null;

    const defaults = getDefaultDrawingStyleForTool(drawing.tool);
    const strokeWidth = drawing.lineWidth ?? defaults.lineWidth;
    const lineStyle = drawing.lineStyle ?? defaults.lineStyle;
    const opacity = drawing.opacity ?? defaults.opacity;
    const strokeColor = hexToRgba(drawing.color, opacity);
    const dash = isDraft ? '4 4' : computeStrokeDashArray(lineStyle, strokeWidth);
    const isSelected = !isDraft && selectedDrawingId === drawing.id;
    const isHovered = !isDraft && !isDrawingInteractive && hoveredDrawingId === drawing.id;
    const isDraggingThis =
      !isDraft &&
      (dragAnchor?.drawingId === drawing.id || dragBoxResize?.drawingId === drawing.id);
    const showHandles = isDraft || isSelected || isHovered || isDraggingThis;
    const isItemLocked = Boolean(drawingsLocked || drawing.locked);
    const effectiveStrokeW = isSelected ? Math.min(5, strokeWidth + 0.8) : strokeWidth;

    const labelText = [
      drawing.showInterval ? `[${activeTimeframe}]` : '',
      drawing.text?.trim() ?? '',
    ]
      .filter(Boolean)
      .join(' ');
    const labelEnabled =
      drawing.tool === 'text' ? true : Boolean(drawing.showText && labelText);
    const labelFontSize = drawing.fontSize ?? defaults.fontSize;
    const labelFamily = resolveDrawingFontStack(drawing.fontFamily);
    const labelColor = drawing.textColor ?? defaults.textColor;
    const labelWeight = (drawing.fontBold ?? defaults.fontBold) ? 700 : 400;
    const labelStyle = (drawing.fontItalic ?? defaults.fontItalic) ? 'italic' : 'normal';
    const labelDeco = (drawing.fontUnderline ?? defaults.fontUnderline) ? 'underline' : 'none';
    const alignV = drawing.textAlignV ?? defaults.textAlignV;
    const alignH = drawing.textAlignH ?? defaults.textAlignH;

    const renderOptionalLabel = (ax: number, ay: number) => {
      if (!labelEnabled || !labelText) return null;
      const dy =
        alignV === 'top' ? -7 : alignV === 'bottom' ? labelFontSize + 6 : Math.round(labelFontSize * 0.35);
      const anchor = alignH === 'left' ? 'start' : alignH === 'right' ? 'end' : 'middle';
      return (
        <text
          data-custom-drawing-font="true"
          x={ax}
          y={ay + dy}
          fill={labelColor}
          fontSize={labelFontSize}
          fontFamily={labelFamily}
          fontWeight={labelWeight}
          fontStyle={labelStyle}
          textDecoration={labelDeco}
          textAnchor={anchor}
          style={{
            paintOrder: 'stroke',
            stroke: 'rgba(11, 14, 20, 0.85)',
            strokeWidth: '2.5px',
            strokeLinejoin: 'round',
          }}
        >
          {labelText}
        </text>
      );
    };

    const selectHandlers = !isDraft
      ? {
          'data-drawing-id': drawing.id,
          onMouseEnter: () => {
            if (!isDrawingInteractive && !drawingsLocked) {
              setHoveredDrawingId(drawing.id);
            }
          },
          onMouseLeave: () => {
            setHoveredDrawingId((curr) => (curr === drawing.id ? null : curr));
          },
          onMouseDown: (ev: React.MouseEvent<SVGGElement>) => {
            if (ev.button !== 0 || isDrawingInteractive) return;
            ev.stopPropagation();
            if (document.activeElement instanceof HTMLElement) {
              document.activeElement.blur();
            }
            setSelectedDrawingId(drawing.id);
            if (!isItemLocked) {
              const isBrushDraw = drawing.tool === 'brush';
              const usePreciseStart =
                isBrushDraw ||
                (!magnetEnabled &&
                  drawing.tool !== 'frvp' &&
                  drawing.tool !== 'frdp' &&
                  drawing.tool !== 'frvdt' &&
                  drawing.tool !== 'avp' &&
                  drawing.tool !== 'adp' &&
                  drawing.tool !== 'avwap' &&
                  drawing.tool !== 'vline');
              const hit = resolveCanvasPoint(ev.clientX, ev.clientY, true, usePreciseStart, isBrushDraw);
              if (hit) {
                setDragMove({
                  drawingId: drawing.id,
                  startClientX: ev.clientX,
                  startClientY: ev.clientY,
                  startPt: hit.pt,
                  originalPoints: drawing.points.map((p) => ({ ...p })),
                  moved: false,
                });
              }
            }
          },
          onContextMenu: (ev: React.MouseEvent<SVGGElement>) => {
            openChartContextMenu(ev, drawing.id);
          },
          onDoubleClick: (ev: React.MouseEvent<SVGGElement>) => {
            ev.stopPropagation();
            setSelectedDrawingId(drawing.id);
            if (drawing.tool === 'frvp') {
              openFRVPSettingsModal('frvp');
            } else if (drawing.tool === 'avp') {
              openFRVPSettingsModal('avp');
            } else if (drawing.tool === 'adp') {
              openDeltaProfileSettingsModal('adp', drawing.id);
            } else if (drawing.tool === 'frdp') {
              openDeltaProfileSettingsModal('frdp', drawing.id);
            } else if (drawing.tool === 'frvdt') {
              openVdtProfileSettingsModal();
            } else {
              setEditingDrawingId(drawing.id);
            }
          },
        }
      : {};

    const renderHandle = (ptCoord: { x: number; y: number }, pointIdx: number) => (
      <circle
        key={`anchor-${drawing.id}-${pointIdx}`}
        data-drawing-id={drawing.id}
        data-testid={`drawing-anchor-${drawing.id}-${pointIdx}`}
        cx={ptCoord.x}
        cy={ptCoord.y}
        r={isSelected ? 5.5 : 4.8}
        fill="#FFFFFF"
        stroke={drawing.color}
        strokeWidth={isSelected ? 2 : 1.8}
        style={{
          pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
          cursor: isItemLocked ? 'default' : 'grab',
        }}
        onMouseDown={(ev) => {
          if (isItemLocked || isDraft) return;
          ev.stopPropagation();
          setSelectedDrawingId(drawing.id);
          setDragAnchor({ drawingId: drawing.id, pointIndex: pointIdx });
        }}
      />
    );

    const groupCursor = isItemLocked ? 'pointer' : 'move';


  const frame: DrawingRenderFrame = {
    controller,
    wrapper,
    w,
    h,
    p0,
    defaults,
    strokeWidth,
    lineStyle,
    opacity,
    strokeColor,
    dash,
    isSelected,
    isHovered,
    isDraggingThis,
    showHandles,
    isItemLocked,
    effectiveStrokeW,
    labelText,
    labelEnabled,
    labelFontSize,
    labelFamily,
    labelColor,
    labelWeight,
    labelStyle,
    labelDeco,
    alignV,
    alignH,
    renderOptionalLabel,
    selectHandlers,
    renderHandle,
    groupCursor,
  };

  if (drawing.tool === 'avp' || drawing.tool === 'frvp') {
    return renderVolumeProfileDrawing(drawing, isDraft, ctx, frame);
  }
  if (drawing.tool === 'adp' || drawing.tool === 'frdp') {
    return renderDeltaProfileDrawing(drawing, isDraft, ctx, frame);
  }
  if (drawing.tool === 'frvdt') {
    return renderFixedRangeVdtDrawing(drawing, isDraft, ctx, frame);
  }
  return renderBasicDrawing(drawing, isDraft, ctx, frame);
}
