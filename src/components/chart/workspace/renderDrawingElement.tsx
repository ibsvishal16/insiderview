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
    openFRVPSettingsModal,
    openDeltaProfileSettingsModal,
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
        p0 = { x: x0, y: y0 ?? 0 };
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
            } else {
              setEditingDrawingId(drawing.id);
            }
          },
        }
      : {};

    const renderHandle = (ptCoord: { x: number; y: number }, pointIdx: number) => (
      <circle
        key={`anchor-${drawing.id}-${pointIdx}`}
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
  return renderBasicDrawing(drawing, isDraft, ctx, frame);
}
