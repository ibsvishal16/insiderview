import React from 'react';
import {
  calculateAnchoredVwapSeries,
  cloneDefaultFibLevels,
  computeStrokeDashArray,
  hexToRgba,
} from '../../../chart-engine';
import { formatPipMovement } from '../../../utils/pip-calculator';
import { getSmoothPathD } from './chartWorkspaceHelpers';
import type { DrawingRenderInput, DrawingRenderContext, DrawingRenderFrame } from './drawingRenderTypes';

// Bounded LRU cache for Anchored VWAP series so 60fps pan/zoom never recomputes full history
const avwapSeriesCache = new Map<string, ReturnType<typeof calculateAnchoredVwapSeries>>();
const MAX_AVWAP_CACHE_ENTRIES = 16;

function getCachedAnchoredVwap(
  cacheKey: string,
  candleList: readonly import('../../../types/market').CanonicalCandle[],
  anchorTimeSec: number,
  options: Parameters<typeof calculateAnchoredVwapSeries>[2],
): ReturnType<typeof calculateAnchoredVwapSeries> {
  const hit = avwapSeriesCache.get(cacheKey);
  if (hit) {
    avwapSeriesCache.delete(cacheKey);
    avwapSeriesCache.set(cacheKey, hit);
    return hit;
  }
  const computed = calculateAnchoredVwapSeries(candleList, anchorTimeSec, options);
  if (avwapSeriesCache.size >= MAX_AVWAP_CACHE_ENTRIES) {
    const oldest = avwapSeriesCache.keys().next().value;
    if (oldest !== undefined) avwapSeriesCache.delete(oldest);
  }
  avwapSeriesCache.set(cacheKey, computed);
  return computed;
}

export function renderBasicDrawing(
  drawing: DrawingRenderInput,
  isDraft: boolean,
  ctx: DrawingRenderContext,
  frame: DrawingRenderFrame,
): React.ReactNode {
  const {
    drawingsLocked,
    activeTimeframe,
    activeInstrument,
    selectedSymbol,
    selectedInstrumentId,
    selectedExchange,
    candles,
    effectivePrecision,
    alerts,
    openCreateAlertModal,
    setSelectedDrawingId,
    setEditingDrawingId,
    setDragAnchor,
    setDragBoxResize,
  } = ctx;
  const {
    controller,
    w,
    h,
    p0,
    defaults,
    strokeWidth,
    opacity,
    strokeColor,
    dash,
    isSelected,
    isHovered,
    isDraggingThis,
    showHandles,
    isItemLocked,
    effectiveStrokeW,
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
  } = frame;

    if (drawing.tool === 'hline') {
      const lblX = alignH === 'right' ? w - 12 : alignH === 'center' ? Math.round(w * 0.5) : 12;
      const matchingAlert = alerts.find(
        (a) =>
          a.status === 'ACTIVE' &&
          (a.drawingId === drawing.id ||
            Math.abs(a.targetPrice - drawing.points[0].price) < 0.000001),
      );
      const hasAlertBadge = Boolean(matchingAlert);

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <line x1={0} y1={p0.y} x2={w} y2={p0.y} stroke="transparent" strokeWidth={14} />
          <line
            x1={0}
            y1={p0.y}
            x2={w}
            y2={p0.y}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />
          {/* Upper left alert icon badge if active alert is set on line */}
          {hasAlertBadge && (
            <g
              transform={`translate(8, ${p0.y - 18})`}
              className="chart-alert-line-badge"
              data-testid="drawing-alert-badge"
              onClick={(e) => {
                e.stopPropagation();
                openCreateAlertModal({
                  symbol: selectedSymbol,
                  instrumentId: drawing.instrumentId || selectedInstrumentId,
                  price: drawing.points[0].price,
                  drawingId: drawing.id,
                });
              }}
              style={{ cursor: 'pointer' }}
            >
              <title>{`Alert active at ${drawing.points[0].price}`}</title>
              <rect
                x={-2}
                y={-2}
                width={18}
                height={18}
                rx={4}
                fill="#2962ff"
                opacity={0.9}
              />
              <path
                d="M7 1a4 4 0 0 0-4 4v3l-1.5 2h11L11 8V5a4 4 0 0 0-4-4zm-1.5 11a1.5 1.5 0 0 0 3 0h-3z"
                fill="#ffffff"
                transform="scale(0.85) translate(2, 2)"
              />
            </g>
          )}
          {/* Price badge is rendered on the right price scale matching TradingView */}
          {renderOptionalLabel(lblX, p0.y)}
          {showHandles && renderHandle({ x: Math.round(w * 0.5), y: p0.y }, 0)}
        </g>
      );
    }

    if (drawing.tool === 'hray') {
      const extL = drawing.extendLeft ?? defaults.extendLeft;
      const extR = drawing.extendRight ?? defaults.extendRight ?? true;
      const sx = extL ? 0 : p0.x;
      const ex = extR || !extL ? w : p0.x;
      const lblX = alignH === 'right' ? Math.max(p0.x + 12, w - 16) : alignH === 'center' ? Math.round((sx + ex) / 2) : Math.max(8, p0.x + 10);
      const matchingAlert = alerts.find(
        (a) =>
          a.status === 'ACTIVE' &&
          (a.drawingId === drawing.id ||
            Math.abs(a.targetPrice - drawing.points[0].price) < 0.000001),
      );
      const hasAlertBadge = Boolean(matchingAlert);

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <line x1={sx} y1={p0.y} x2={ex} y2={p0.y} stroke="transparent" strokeWidth={14} />
          <line
            x1={sx}
            y1={p0.y}
            x2={ex}
            y2={p0.y}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />
          {/* Upper left alert badge for horizontal ray */}
          {hasAlertBadge && (
            <g
              transform={`translate(${sx + 8}, ${p0.y - 18})`}
              className="chart-alert-line-badge"
              data-testid="drawing-alert-badge"
              onClick={(e) => {
                e.stopPropagation();
                openCreateAlertModal({
                  symbol: selectedSymbol,
                  instrumentId: drawing.instrumentId || selectedInstrumentId,
                  price: drawing.points[0].price,
                  drawingId: drawing.id,
                });
              }}
              style={{ cursor: 'pointer' }}
            >
              <title>{`Alert active at ${drawing.points[0].price}`}</title>
              <rect
                x={-2}
                y={-2}
                width={18}
                height={18}
                rx={4}
                fill="#2962ff"
                opacity={0.9}
              />
              <path
                d="M7 1a4 4 0 0 0-4 4v3l-1.5 2h11L11 8V5a4 4 0 0 0-4-4zm-1.5 11a1.5 1.5 0 0 0 3 0h-3z"
                fill="#ffffff"
                transform="scale(0.85) translate(2, 2)"
              />
            </g>
          )}
          {/* Price badge is rendered on the right price scale matching TradingView */}
          {renderOptionalLabel(lblX, p0.y)}
          {showHandles && renderHandle(p0, 0)}
        </g>
      );
    }

    if (drawing.tool === 'vline') {
      const lblY = alignV === 'bottom' ? h - 28 : alignV === 'middle' ? Math.round(h * 0.5) : 18;
      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <line x1={p0.x} y1={0} x2={p0.x} y2={h} stroke="transparent" strokeWidth={14} />
          <line
            x1={p0.x}
            y1={0}
            x2={p0.x}
            y2={h}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />
          {renderOptionalLabel(p0.x + 6, lblY)}
          {showHandles && renderHandle({ x: p0.x, y: Math.round(h * 0.5) }, 0)}
        </g>
      );
    }

    if (drawing.tool === 'text') {
      const displayTxt = [drawing.showInterval ? `[${activeTimeframe}]` : '', drawing.text || 'Note']
        .filter(Boolean)
        .join(' ');
      const showBoxFill = drawing.showFill ?? defaults.showFill;
      const boxFill = showBoxFill
        ? hexToRgba(drawing.fillColor ?? defaults.fillColor, drawing.fillOpacity ?? defaults.fillOpacity)
        : 'transparent';
      const boxW = Math.max(48, displayTxt.length * (labelFontSize * 0.62) + 14);
      const boxH = labelFontSize + 10;
      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <rect
            x={p0.x - 4}
            y={p0.y - boxH + 4}
            width={boxW}
            height={boxH}
            rx={3}
            fill={boxFill}
            stroke={isSelected || isHovered || showBoxFill ? strokeColor : 'transparent'}
            strokeWidth={isSelected ? 2 : isHovered ? 1.5 : 1}
            strokeDasharray={dash}
          />
          <text
            data-custom-drawing-font="true"
            x={p0.x + 3}
            y={p0.y - 1}
            fill={labelColor}
            fontSize={labelFontSize}
            fontFamily={labelFamily}
            fontWeight={labelWeight}
            fontStyle={labelStyle}
            textDecoration={labelDeco}
          >
            {displayTxt}
          </text>
          {showHandles && renderHandle(p0, 0)}
        </g>
      );
    }

    if (drawing.tool === 'brush') {
      const pts = drawing.points
        .map((pt) => controller.pointToCoordinate(pt.timeSec, pt.price))
        .filter((c): c is { x: number; y: number } => Boolean(c));
      if (pts.length < 2) return null;
      const pathD = getSmoothPathD(pts);
      if (!pathD) return null;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <path
            d={pathD}
            fill="none"
            stroke="transparent"
            strokeWidth={14}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={pathD}
            fill="none"
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {renderOptionalLabel(pts[0].x, pts[0].y)}
          {showHandles && (
            <>
              {/* TradingView brush has no dashed bounding box border */}
              {pts.length >= 2 && (
                <>
                  <circle
                    key={`brush-anchor-start`}
                    data-testid={`drawing-anchor-${drawing.id}-0`}
                    cx={pts[0].x}
                    cy={pts[0].y}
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
                      setDragAnchor({ drawingId: drawing.id, pointIndex: 0 });
                    }}
                  />
                  <circle
                    key={`brush-anchor-end`}
                    data-testid={`drawing-anchor-${drawing.id}-${drawing.points.length - 1}`}
                    cx={pts[pts.length - 1].x}
                    cy={pts[pts.length - 1].y}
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
                      setDragAnchor({ drawingId: drawing.id, pointIndex: drawing.points.length - 1 });
                    }}
                  />
                </>
              )}
            </>
          )}
        </g>
      );
    }

    if (drawing.tool === 'path') {
      const pts = drawing.points
        .map((pt) => controller.pointToCoordinate(pt.timeSec, pt.price))
        .filter((c): c is { x: number; y: number } => Boolean(c));
      if (pts.length < 2) return null;
      const poly = pts.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
      const showPathFill = drawing.showFill ?? defaults.showFill;
      const pathFill = showPathFill
        ? hexToRgba(drawing.fillColor ?? defaults.fillColor, drawing.fillOpacity ?? defaults.fillOpacity)
        : 'none';
      const showArrowStart = drawing.arrowStart ?? defaults.arrowStart;
      const showArrowEnd = drawing.arrowEnd ?? defaults.arrowEnd;

      const buildArrowHead = (from: { x: number; y: number }, to: { x: number; y: number }) => {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const len = Math.hypot(dx, dy);
        if (len < 4) return null;
        const ux = dx / len;
        const uy = dy / len;
        const size = 9 + strokeWidth;
        const spread = 4.5 + strokeWidth * 0.6;
        const bx = to.x - ux * size;
        const by = to.y - uy * size;
        const pAx = bx - uy * spread;
        const pAy = by + ux * spread;
        const pBx = bx + uy * spread;
        const pBy = by - ux * spread;
        return `${to.x.toFixed(1)},${to.y.toFixed(1)} ${pAx.toFixed(1)},${pAy.toFixed(1)} ${pBx.toFixed(1)},${pBy.toFixed(1)}`;
      };

      const startArrowPoly =
        showArrowStart && pts.length >= 2 ? buildArrowHead(pts[1], pts[0]) : null;
      const endArrowPoly =
        showArrowEnd && pts.length >= 2
          ? buildArrowHead(pts[pts.length - 2], pts[pts.length - 1])
          : null;

      const netDelta = drawing.points[drawing.points.length - 1].price - drawing.points[0].price;
      const netPct =
        drawing.points[0].price !== 0 ? (netDelta / drawing.points[0].price) * 100 : 0;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {showPathFill && (
            <polygon points={poly} fill={pathFill} stroke="none" />
          )}
          <polyline
            points={poly}
            fill="none"
            stroke="transparent"
            strokeWidth={14}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <polyline
            points={poly}
            fill="none"
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {startArrowPoly && <polygon points={startArrowPoly} fill={strokeColor} />}
          {endArrowPoly && <polygon points={endArrowPoly} fill={strokeColor} />}
          {drawing.showPriceLabel &&
            pts.map((pt, idx) => (
              <text
                key={`path-edge-${idx}`}
                x={pt.x + 6}
                y={pt.y - 6}
                fill={strokeColor}
                fontSize={10}
                fontFamily="var(--font-ui)"
              >
                {drawing.points[idx].price.toFixed(effectivePrecision)}
              </text>
            ))}
          {drawing.showStats && (
            <text
              x={pts[pts.length - 1].x + 8}
              y={pts[pts.length - 1].y + 14}
              fill={strokeColor}
              fontSize={10.5}
              fontFamily="var(--font-ui)"
            >
              {`${drawing.points.length - 1} legs · ${netDelta >= 0 ? '+' : ''}${netDelta.toFixed(effectivePrecision)} (${netPct >= 0 ? '+' : ''}${netPct.toFixed(2)}%)`}
            </text>
          )}
          {renderOptionalLabel(pts[0].x, pts[0].y)}
          {showHandles && pts.map((pt, idx) => renderHandle(pt, idx))}
        </g>
      );
    }


    if (drawing.tool === 'avwap') {
      const chartCandles = controller.getValidCandles();
      const candleList = chartCandles.length > 0 ? chartCandles : candles;
      const band1On = drawing.avwapBand1Enabled ?? true;
      const band2On = drawing.avwapBand2Enabled ?? true;
      const band3On = drawing.avwapBand3Enabled ?? false;
      const avwapSrc = drawing.avwapSource ?? 'hlc3';
      const anchorSec = drawing.points[0].timeSec;
      const firstC = candleList[0];
      const lastC = candleList[candleList.length - 1];
      const avwapCacheKey = `${drawing.id}|${anchorSec}|${avwapSrc}|${band1On ? 1 : 0}${band2On ? 1 : 0}${band3On ? 1 : 0}|${candleList.length}|${firstC?.openTimeMs ?? 0}|${lastC?.openTimeMs ?? 0}|${lastC?.close ?? 0}|${lastC?.volume ?? 0}`;

      const avwapRes = getCachedAnchoredVwap(avwapCacheKey, candleList, anchorSec, {
        source: avwapSrc,
        bands: {
          band1Enabled: band1On,
          band1Mult: 1,
          band2Enabled: band2On,
          band2Mult: 2,
          band3Enabled: band3On,
          band3Mult: 3,
        },
      });

      const visRange =
        typeof controller.getVisibleLogicalRange === 'function'
          ? controller.getVisibleLogicalRange()
          : null;
      let visMinSec = -Infinity;
      let visMaxSec = Infinity;
      if (visRange && candleList.length > 0) {
        const fIdx = Math.max(0, Math.min(candleList.length - 1, Math.floor(visRange.from) - 6));
        const tIdx = Math.max(0, Math.min(candleList.length - 1, Math.ceil(visRange.to) + 6));
        visMinSec = Math.floor(candleList[fIdx].openTimeMs / 1000);
        visMaxSec = Math.floor(candleList[tIdx].openTimeMs / 1000);
      }

      const toCoords = (pts?: Array<{ time: number; value: number }>) => {
        if (!pts || pts.length === 0) return [];
        const n = pts.length;
        let startIdx = 0;
        let endIdx = n - 1;
        if (Number.isFinite(visMinSec) && Number.isFinite(visMaxSec) && n > 64) {
          let lo = 0;
          let hi = n - 1;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (pts[mid].time < visMinSec) lo = mid + 1;
            else hi = mid;
          }
          startIdx = Math.max(0, lo - 2);
          lo = startIdx;
          hi = n - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (pts[mid].time > visMaxSec) hi = mid - 1;
            else lo = mid;
          }
          endIdx = Math.min(n - 1, lo + 2);
        }
        const out: Array<{ x: number; y: number }> = [];
        for (let i = startIdx; i <= endIdx; i++) {
          const pt = pts[i];
          const x = controller.timeToCoordinate(pt.time);
          const y = controller.priceToCoordinate(pt.value);
          if (x !== null && y !== null && Number.isFinite(x) && Number.isFinite(y)) {
            out.push({ x, y });
          }
        }
        return out;
      };

      const toPath = (coords: Array<{ x: number; y: number }>) => {
        if (coords.length < 2) return null;
        let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
        for (let i = 1; i < coords.length; i++) {
          d += ` L ${coords[i].x.toFixed(1)} ${coords[i].y.toFixed(1)}`;
        }
        return d;
      };

      const mainCoords = toCoords(avwapRes.vwap as Array<{ time: number; value: number }>);
      const u1Coords = band1On ? toCoords(avwapRes.upper1 as Array<{ time: number; value: number }>) : [];
      const l1Coords = band1On ? toCoords(avwapRes.lower1 as Array<{ time: number; value: number }>) : [];
      const u2Coords = band2On ? toCoords(avwapRes.upper2 as Array<{ time: number; value: number }>) : [];
      const l2Coords = band2On ? toCoords(avwapRes.lower2 as Array<{ time: number; value: number }>) : [];
      const u3Coords = band3On ? toCoords(avwapRes.upper3 as Array<{ time: number; value: number }>) : [];
      const l3Coords = band3On ? toCoords(avwapRes.lower3 as Array<{ time: number; value: number }>) : [];

      const mainPath = toPath(mainCoords);
      const u1Path = toPath(u1Coords);
      const l1Path = toPath(l1Coords);
      const u2Path = toPath(u2Coords);
      const l2Path = toPath(l2Coords);
      const u3Path = toPath(u3Coords);
      const l3Path = toPath(l3Coords);

      let band1Polygon: string | null = null;
      if (u1Coords.length >= 2 && l1Coords.length >= 2) {
        const rev = [...l1Coords].reverse();
        band1Polygon = [...u1Coords, ...rev].map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      }

      const lastMainPt = mainCoords.length > 0 ? mainCoords[mainCoords.length - 1] : p0;
      const latestVwapVal =
        avwapRes.vwap.length > 0 ? avwapRes.vwap[avwapRes.vwap.length - 1].value : drawing.points[0].price;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-object-${drawing.id}`}
          data-drawing-tool="avwap"
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Anchor vertical marker at selected candle */}
          <line
            x1={p0.x}
            y1={Math.max(0, p0.y - 45)}
            x2={p0.x}
            y2={Math.min(h, p0.y + 45)}
            stroke={strokeColor}
            strokeWidth={1}
            strokeDasharray="3 3"
            opacity={0.55}
          />
          <circle cx={p0.x} cy={p0.y} r={4} fill={strokeColor} stroke="#FFFFFF" strokeWidth={1.2} />

          {band1Polygon && (
            <polygon points={band1Polygon} fill={hexToRgba(strokeColor, 0.08)} stroke="none" pointerEvents="none" />
          )}
          {u1Path && (
            <path d={u1Path} fill="none" stroke={strokeColor} strokeWidth={1.2} strokeDasharray="4 4" opacity={0.85} />
          )}
          {l1Path && (
            <path d={l1Path} fill="none" stroke={strokeColor} strokeWidth={1.2} strokeDasharray="4 4" opacity={0.85} />
          )}
          {u2Path && (
            <path d={u2Path} fill="none" stroke="#8B5CF6" strokeWidth={1.1} strokeDasharray="3 3" opacity={0.8} />
          )}
          {l2Path && (
            <path d={l2Path} fill="none" stroke="#8B5CF6" strokeWidth={1.1} strokeDasharray="3 3" opacity={0.8} />
          )}
          {u3Path && (
            <path d={u3Path} fill="none" stroke="#F59E0B" strokeWidth={1.1} strokeDasharray="2 3" opacity={0.75} />
          )}
          {l3Path && (
            <path d={l3Path} fill="none" stroke="#F59E0B" strokeWidth={1.1} strokeDasharray="2 3" opacity={0.75} />
          )}
          {mainPath ? (
            <>
              <path d={mainPath} fill="none" stroke="transparent" strokeWidth={12} />
              <path
                d={mainPath}
                fill="none"
                stroke={strokeColor}
                strokeWidth={Math.max(1.8, strokeWidth)}
                opacity={opacity}
              />
            </>
          ) : (
            <line x1={p0.x} y1={p0.y} x2={Math.min(w - 20, p0.x + 60)} y2={p0.y} stroke={strokeColor} strokeWidth={2} />
          )}

          {/* Right endpoint AVWAP label pill */}
          <g transform={`translate(${Math.min(w - 92, lastMainPt.x + 6)}, ${lastMainPt.y - 9})`}>
            <rect width={86} height={18} rx={4} fill={strokeColor} opacity={0.92} />
            <text
              x={43}
              y={9}
              fill="#FFFFFF"
              fontSize={9.5}
              fontWeight={600}
              fontFamily="var(--font-ui)"
              textAnchor="middle"
              dominantBaseline="central"
            >
              {`AVWAP ${latestVwapVal.toFixed(effectivePrecision)}`}
            </text>
          </g>

          {showHandles && renderHandle(p0, 0)}
        </g>
      );
    }


    const pt1 = drawing.points[1];
    if (!pt1) return null;
    let p1 = controller.pointToCoordinate(pt1.timeSec, pt1.price);
    if (!p1) {
      const x1 = controller.timeToCoordinate(pt1.timeSec);
      const y1 = controller.priceToCoordinate(pt1.price);
      if (x1 !== null && Number.isFinite(x1) && y1 !== null && Number.isFinite(y1)) {
        p1 = { x: x1, y: y1 };
      }
    }
    if (!p1) return null;

    const projectExtendedLine = (
      a: { x: number; y: number },
      b: { x: number; y: number },
      extL: boolean,
      extR: boolean,
    ) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      let sx = a.x;
      let sy = a.y;
      let ex = b.x;
      let ey = b.y;
      const yMinBound = -2000;
      const yMaxBound = h + 2000;
      const clampProjectedEnd = (
        fromX: number,
        fromY: number,
        toX: number,
        toY: number,
      ): { x: number; y: number } => {
        if (toY >= yMinBound && toY <= yMaxBound) return { x: toX, y: toY };
        const clampedY = toY < yMinBound ? yMinBound : yMaxBound;
        const spanY = toY - fromY;
        if (Math.abs(spanY) < 1e-6) return { x: toX, y: clampedY };
        const frac = (clampedY - fromY) / spanY;
        return { x: fromX + (toX - fromX) * frac, y: clampedY };
      };
      if (Math.abs(dx) > 0.5) {
        if (extL) {
          const targetX = dx > 0 ? 0 : w;
          const t = (targetX - a.x) / dx;
          const clamped = clampProjectedEnd(b.x, b.y, targetX, a.y + dy * t);
          sx = clamped.x;
          sy = clamped.y;
        }
        if (extR) {
          const targetX = dx > 0 ? w : 0;
          const t = (targetX - a.x) / dx;
          const clamped = clampProjectedEnd(a.x, a.y, targetX, a.y + dy * t);
          ex = clamped.x;
          ey = clamped.y;
        }
      }
      return { sx, sy, ex, ey };
    };

    if (drawing.tool === 'trendline' || drawing.tool === 'ray') {
      const extL = drawing.extendLeft ?? defaults.extendLeft;
      const extR =
        drawing.tool === 'ray'
          ? (drawing.extendRight ?? true)
          : (drawing.extendRight ?? defaults.extendRight);
      const { sx, sy, ex, ey } = projectExtendedLine(p0, p1, extL, extR);
      const midX = (p0.x + p1.x) / 2;
      const midY = (p0.y + p1.y) / 2;
      const lx = alignH === 'left' ? p0.x : alignH === 'right' ? p1.x : midX;
      const ly = alignH === 'left' ? p0.y : alignH === 'right' ? p1.y : midY;
      const deltaPrice = pt1.price - drawing.points[0].price;
      const deltaPct = drawing.points[0].price !== 0 ? (deltaPrice / drawing.points[0].price) * 100 : 0;
      const showStatsFlag = drawing.showStats ?? defaults.showStats;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <line x1={sx} y1={sy} x2={ex} y2={ey} stroke="transparent" strokeWidth={14} />
          <line
            x1={sx}
            y1={sy}
            x2={ex}
            y2={ey}
            stroke={strokeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />
          {showStatsFlag && (
            <text
              x={midX + 6}
              y={midY - 6}
              fill={strokeColor}
              fontSize={10.5}
              fontFamily="var(--font-ui)"
            >
              {`${deltaPrice >= 0 ? '+' : ''}${deltaPrice.toFixed(effectivePrecision)} (${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(2)}%)`}
            </text>
          )}
          {renderOptionalLabel(lx, ly)}
          {showHandles && renderHandle(p0, 0)}
          {showHandles && renderHandle(p1, 1)}
        </g>
      );
    }

    const renderBox8Handles = () => {
      if (!showHandles || drawing.points.length < 2) return null;
      if (isDraft) {
        return (
          <>
            {renderHandle(p0, 0)}
            {renderHandle(p1, 1)}
          </>
        );
      }
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;

      const t0 = drawing.points[0].timeSec;
      const t1 = pt1.timeSec;
      const pr0 = drawing.points[0].price;
      const pr1 = pt1.price;
      const minTIdx = t0 <= t1 ? 0 : 1;
      const maxTIdx = t0 <= t1 ? 1 : 0;
      const minPIdx = pr0 <= pr1 ? 0 : 1;
      const maxPIdx = pr0 <= pr1 ? 1 : 0;
      // Dynamically detect whether top visual edge (minY) corresponds to higher price or inverted scale
      const topIsMaxP =
        Math.abs(p0.y - p1.y) > 0.5 && Math.abs(pr0 - pr1) > 1e-12
          ? (p0.y < p1.y ? pr0 > pr1 : pr1 > pr0)
          : true;
      const topAdjustMinP = !topIsMaxP;
      const topAdjustMaxP = topIsMaxP;
      const botAdjustMinP = topIsMaxP;
      const botAdjustMaxP = !topIsMaxP;

      const makeBoxHandle = (
        cx: number,
        cy: number,
        role: string,
        adjustMinT: boolean,
        adjustMaxT: boolean,
        adjustMinP: boolean,
        adjustMaxP: boolean,
        cursor: string,
      ) => (
        <circle
          key={`box-h-${role}`}
          data-testid={`drawing-resize-${drawing.id}-${role}`}
          data-resize-role={role}
          cx={cx}
          cy={cy}
          r={isSelected ? 4.8 : 4.2}
          fill="#FFFFFF"
          stroke={drawing.color}
          strokeWidth={1.8}
          style={{
            pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
            cursor: isItemLocked ? 'default' : cursor,
          }}
          onMouseDown={(ev) => {
            if (isItemLocked || isDraft) return;
            ev.stopPropagation();
            setSelectedDrawingId(drawing.id);
            setDragBoxResize({
              drawingId: drawing.id,
              adjustMinT,
              adjustMaxT,
              adjustMinP,
              adjustMaxP,
              minTIdx,
              maxTIdx,
              minPIdx,
              maxPIdx,
              origMinT: Math.min(t0, t1),
              origMaxT: Math.max(t0, t1),
              origMinP: Math.min(pr0, pr1),
              origMaxP: Math.max(pr0, pr1),
              origPoints: drawing.points.map((p) => ({ ...p })),
            });
          }}
        />
      );

      return (
        <>
          {/* Non-visual anchor markers preserve anchor test selectors without stacking duplicate visible circles */}
          <circle data-testid={`drawing-anchor-${drawing.id}-0`} cx={p0.x} cy={p0.y} r={0.1} fill="none" stroke="none" style={{ pointerEvents: 'none' }} />
          <circle data-testid={`drawing-anchor-${drawing.id}-1`} cx={p1.x} cy={p1.y} r={0.1} fill="none" stroke="none" style={{ pointerEvents: 'none' }} />
          {makeBoxHandle(minX, minY, 'nw', true, false, topAdjustMinP, topAdjustMaxP, 'nwse-resize')}
          {makeBoxHandle(midX, minY, 'n', false, false, topAdjustMinP, topAdjustMaxP, 'ns-resize')}
          {makeBoxHandle(maxX, minY, 'ne', false, true, topAdjustMinP, topAdjustMaxP, 'nesw-resize')}
          {makeBoxHandle(maxX, midY, 'e', false, true, false, false, 'ew-resize')}
          {makeBoxHandle(maxX, maxY, 'se', false, true, botAdjustMinP, botAdjustMaxP, 'nwse-resize')}
          {makeBoxHandle(midX, maxY, 's', false, false, botAdjustMinP, botAdjustMaxP, 'ns-resize')}
          {makeBoxHandle(minX, maxY, 'sw', true, false, botAdjustMinP, botAdjustMaxP, 'nesw-resize')}
          {makeBoxHandle(minX, midY, 'w', true, false, false, false, 'ew-resize')}
        </>
      );
    };

    if (drawing.tool === 'rectangle') {
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      const rectW = Math.max(2, maxX - minX);
      const rectH = Math.max(2, maxY - minY);
      const midX = minX + rectW / 2;
      const midY = minY + rectH / 2;

      const extAll = Boolean(drawing.extendAll);
      const extL = extAll || Boolean(drawing.extendLeft);
      const extR = extAll || Boolean(drawing.extendRight);
      const lineStartX = extL ? 0 : minX;
      const lineEndX = extR ? w : maxX;
      const showRectFill = drawing.showFill ?? defaults.showFill;
      const rectFill = showRectFill
        ? hexToRgba(drawing.fillColor ?? defaults.fillColor, drawing.fillOpacity ?? defaults.fillOpacity)
        : 'transparent';
      const fillStartX = extAll || extL ? 0 : minX;
      const rawFillWidth = extAll || (extL && extR) ? w : extL ? maxX : extR ? w - minX : rectW;
      const fillWidth = Math.max(0, rawFillWidth);

      const customText = [drawing.showInterval ? `[${activeTimeframe}]` : '', drawing.text?.trim() ?? '']
        .filter(Boolean)
        .join(' ');
      const textAx = alignH === 'left' ? minX + 8 : alignH === 'right' ? maxX - 8 : midX;
      const textAy = alignV === 'top' ? minY - 6 : alignV === 'bottom' ? maxY + labelFontSize + 4 : midY + Math.round(labelFontSize * 0.35);
      const textAnchorVal = alignH === 'left' ? 'start' : alignH === 'right' ? 'end' : 'middle';

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : showRectFill ? 'all' : 'visibleStroke', cursor: groupCursor }}
        >
          {fillWidth > 0 && (
            <rect
              x={fillStartX}
              y={minY}
              width={fillWidth}
              height={rectH}
              fill={rectFill}
              stroke="none"
              style={{ pointerEvents: drawingsLocked || !showRectFill ? 'none' : 'all' }}
            />
          )}
          {/* Generous transparent 10px edge hit-areas for effortless TradingView-like border selection */}
          {lineEndX > lineStartX && (
            <>
              <line x1={lineStartX} y1={minY} x2={lineEndX} y2={minY} stroke="transparent" strokeWidth={10} style={{ pointerEvents: drawingsLocked ? 'none' : 'stroke' }} />
              <line x1={lineStartX} y1={maxY} x2={lineEndX} y2={maxY} stroke="transparent" strokeWidth={10} style={{ pointerEvents: drawingsLocked ? 'none' : 'stroke' }} />
            </>
          )}
          {!extL && (
            <line x1={minX} y1={minY} x2={minX} y2={maxY} stroke="transparent" strokeWidth={10} style={{ pointerEvents: drawingsLocked ? 'none' : 'stroke' }} />
          )}
          {!extR && (
            <line x1={maxX} y1={minY} x2={maxX} y2={maxY} stroke="transparent" strokeWidth={10} style={{ pointerEvents: drawingsLocked ? 'none' : 'stroke' }} />
          )}
          {!extL && !extR ? (
            <rect
              x={minX}
              y={minY}
              width={rectW}
              height={rectH}
              fill="none"
              stroke={strokeColor}
              strokeWidth={effectiveStrokeW}
              strokeDasharray={dash}
              strokeLinejoin="miter"
              style={{ pointerEvents: 'none' }}
            />
          ) : (
            <>
              <line x1={lineStartX} y1={minY} x2={lineEndX} y2={minY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} strokeLinecap="round" style={{ pointerEvents: 'none' }} />
              <line x1={lineStartX} y1={maxY} x2={lineEndX} y2={maxY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} strokeLinecap="round" style={{ pointerEvents: 'none' }} />
              {!extL && (
                <line x1={minX} y1={minY} x2={minX} y2={maxY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} strokeLinecap="round" style={{ pointerEvents: 'none' }} />
              )}
              {!extR && (
                <line x1={maxX} y1={minY} x2={maxX} y2={maxY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} strokeLinecap="round" style={{ pointerEvents: 'none' }} />
              )}
            </>
          )}
          {drawing.showMiddleLine && (
            <line
              x1={lineStartX}
              y1={midY}
              x2={lineEndX}
              y2={midY}
              stroke={strokeColor}
              strokeWidth={1.2}
              strokeDasharray="4 4"
            />
          )}
          {drawing.showText && customText ? (
            <text
              data-custom-drawing-font="true"
              x={textAx}
              y={textAy}
              fill={labelColor}
              fontSize={labelFontSize}
              fontFamily={labelFamily}
              fontWeight={labelWeight}
              fontStyle={labelStyle}
              textDecoration={labelDeco}
              textAnchor={textAnchorVal}
            >
              {customText}
            </text>
          ) : (
            isSelected && !isDraft && (
              <text
                x={midX}
                y={minY - 8}
                fill={labelColor}
                fillOpacity={0.72}
                fontSize={11}
                textAnchor="middle"
                style={{ cursor: 'pointer', pointerEvents: 'all' }}
                onMouseDown={(ev) => ev.stopPropagation()}
                onClick={(ev) => {
                  ev.stopPropagation();
                  setEditingDrawingId(drawing.id);
                }}
              >
                + Add Text +
              </text>
            )
          )}
          {drawing.showPriceLabel && (
            <>
              <text x={maxX + 4} y={minY + 4} fill={strokeColor} fontSize={10} fontFamily="var(--font-ui)">
                {Math.max(drawing.points[0].price, pt1.price).toFixed(effectivePrecision)}
              </text>
              <text x={maxX + 4} y={maxY + 4} fill={strokeColor} fontSize={10} fontFamily="var(--font-ui)">
                {Math.min(drawing.points[0].price, pt1.price).toFixed(effectivePrecision)}
              </text>
            </>
          )}
          {renderBox8Handles()}
        </g>
      );
    }

    if (drawing.tool === 'measure') {
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      const rectW = Math.max(4, maxX - minX);
      const rectH = Math.max(4, maxY - minY);
      const midX = minX + rectW / 2;

      const diff = pt1.price - drawing.points[0].price;
      const pct = drawing.points[0].price !== 0 ? (diff / drawing.points[0].price) * 100 : 0;
      const rangeColor = strokeColor;
      const showMeasureFill = drawing.showFill ?? defaults.showFill;
      const measureFill = showMeasureFill
        ? hexToRgba(drawing.fillColor ?? defaults.fillColor, drawing.fillOpacity ?? defaults.fillOpacity)
        : 'transparent';
      const showStatsFlag = drawing.showStats ?? defaults.showStats;
      const extL = drawing.extendLeft ?? defaults.extendLeft;
      const extR = drawing.extendRight ?? defaults.extendRight;
      const lineStartX = extL ? 0 : minX;
      const lineEndX = extR ? w : maxX;

      // Center vertical arrow pointing from p0.y toward p1.y
      const goingDown = p1.y >= p0.y;
      const tipY = goingDown ? maxY : minY;
      const baseArrowY = goingDown ? tipY - 7 : tipY + 7;
      const arrowHeadPoints = `${midX},${tipY} ${midX - 4.5},${baseArrowY} ${midX + 4.5},${baseArrowY}`;

      // Real bar count, duration, pixel distance, and screen angle
      const minT = Math.min(drawing.points[0].timeSec, pt1.timeSec);
      const maxT = Math.max(drawing.points[0].timeSec, pt1.timeSec);
      const barCount = candles.reduce((acc, c) => {
        const s = Math.floor(c.openTimeMs / 1000);
        return s >= minT && s <= maxT ? acc + 1 : acc;
      }, 0);
      const dtSec = Math.max(0, Math.round(maxT - minT));
      const days = Math.floor(dtSec / 86400);
      const hrs = Math.floor((dtSec % 86400) / 3600);
      const mins = Math.floor((dtSec % 3600) / 60);
      const durationStr =
        days > 0
          ? `${days}d ${hrs}h`
          : hrs > 0
            ? `${hrs}h ${mins}m`
            : `${Math.max(1, Math.round(dtSec / 60))}m`;
      const pxDistance = Math.round(Math.hypot(p1.x - p0.x, p1.y - p0.y));
      const angleDeg = Math.round((Math.atan2(-(p1.y - p0.y), p1.x - p0.x) * 180) / Math.PI);

      const pipInfo = formatPipMovement(
        diff,
        activeInstrument,
        selectedSymbol,
        selectedExchange,
        drawing.instrumentId,
      );
      const pillText = pipInfo.isExness
        ? `${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${pipInfo.pipsStr}) (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`
        : `${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      const pillShowBg = drawing.showTextBg ?? defaults.showTextBg;
      const pillBg = pillShowBg
        ? hexToRgba(drawing.textBgColor ?? defaults.textBgColor, drawing.textBgOpacity ?? defaults.textBgOpacity)
        : 'transparent';
      const pillW = Math.max(118, Math.ceil(pillText.length * 7.2 + 22));
      const pillH = 24;
      const pillX = midX - pillW / 2;
      const pillY = minY - pillH - 6;

      const showEdges = drawing.showPriceLabel ?? false;
      const infoCardY = maxY + 8;
      const timeLineText = `Time: ${barCount} bars (${durationStr}), distance: ${pxDistance}`;
      const priceLineStatsText = `Price: ${pillText}`;
      const infoCardW = Math.max(
        248,
        rectW,
        Math.ceil(timeLineText.length * 6.8 + 22),
        Math.ceil(priceLineStatsText.length * 6.8 + 22),
      );

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Shaded rectangle */}
          <rect
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill={measureFill}
            stroke="none"
          />

          {/* Top & bottom boundary horizontal lines (optionally extended) */}
          <line
            x1={lineStartX}
            y1={minY}
            x2={lineEndX}
            y2={minY}
            stroke={rangeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />
          <line
            x1={lineStartX}
            y1={maxY}
            x2={lineEndX}
            y2={maxY}
            stroke={rangeColor}
            strokeWidth={effectiveStrokeW}
            strokeDasharray={dash}
          />

          {/* Center vertical directional arrow */}
          {rectH > 6 && (
            <>
              <line
                x1={midX}
                y1={goingDown ? minY : maxY}
                x2={midX}
                y2={tipY}
                stroke={rangeColor}
                strokeWidth={Math.max(1.5, effectiveStrokeW)}
              />
              <polygon points={arrowHeadPoints} fill={rangeColor} />
            </>
          )}

          {/* Header Pill Badge */}
          <g>
            <rect
              x={pillX}
              y={pillY}
              width={pillW}
              height={pillH}
              rx={5}
              fill={pillBg}
              stroke={pillShowBg ? 'none' : rangeColor}
              strokeWidth={1}
            />
            <text
              x={midX}
              y={pillY + 16}
              fill={labelColor}
              fontSize={11.5}
              fontWeight={600}
              fontFamily="var(--font-ui)"
              textAnchor="middle"
            >
              {pillText}
            </text>
          </g>

          {/* Information breakdown card */}
          {showStatsFlag && (
            <g data-testid={`measure-info-${drawing.id}`}>
              <rect
                x={minX}
                y={infoCardY}
                width={infoCardW}
                height={52}
                rx={5}
                fill="rgba(22, 27, 38, 0.92)"
                stroke="#343C4E"
                strokeWidth={1}
              />
              <text
                x={minX + 9}
                y={infoCardY + 16}
                fill="#E2E8F0"
                fontSize={11}
                fontFamily="var(--font-ui)"
              >
                {`Price: ${pillText}`}
              </text>
              <text
                x={minX + 9}
                y={infoCardY + 31}
                fill="#CBD5E1"
                fontSize={10.5}
                fontFamily="var(--font-ui)"
              >
                {timeLineText}
              </text>
              <text
                x={minX + 9}
                y={infoCardY + 45}
                fill="#94A3B8"
                fontSize={10.5}
                fontFamily="var(--font-ui)"
              >
                {`Angle: ${angleDeg}°`}
              </text>
            </g>
          )}

          {showEdges && (
            <>
              <text x={minX + 4} y={p0.y - 4} fill={rangeColor} fontSize={10} fontFamily="var(--font-ui)">
                {drawing.points[0].price.toFixed(effectivePrecision)}
              </text>
              <text x={maxX - 4} y={p1.y - 4} fill={rangeColor} fontSize={10} fontFamily="var(--font-ui)" textAnchor="end">
                {pt1.price.toFixed(effectivePrecision)}
              </text>
            </>
          )}

          {drawing.showText && drawing.text?.trim() && renderOptionalLabel(midX, minY + rectH / 2)}
          {renderBox8Handles()}
        </g>
      );
    }

    if (drawing.tool === 'dateRange') {
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      const rectW = Math.max(4, maxX - minX);
      const rectH = Math.max(4, maxY - minY);
      const midX = minX + rectW / 2;
      const midY = minY + rectH / 2;

      const extTop = drawing.extendTop ?? defaults.extendTop ?? false;
      const extBot = drawing.extendBottom ?? defaults.extendBottom ?? false;
      const vTopY = extTop ? 0 : minY;
      const vBotY = extBot ? h : maxY;
      const showDateFill = drawing.showFill ?? defaults.showFill;
      const dateFill = showDateFill
        ? hexToRgba(drawing.fillColor ?? defaults.fillColor, drawing.fillOpacity ?? defaults.fillOpacity)
        : 'transparent';

      const minT = Math.min(drawing.points[0].timeSec, pt1.timeSec);
      const maxT = Math.max(drawing.points[0].timeSec, pt1.timeSec);
      let barCount = 0;
      let volTotal = 0;
      for (const c of candles) {
        const s = Math.floor(c.openTimeMs / 1000);
        if (s >= minT && s <= maxT) {
          barCount += 1;
          if (typeof c.volume === 'number' && Number.isFinite(c.volume)) {
            volTotal += c.volume;
          }
        }
      }
      const dtSec = Math.max(0, Math.round(maxT - minT));
      const days = Math.floor(dtSec / 86400);
      const hrs = Math.floor((dtSec % 86400) / 3600);
      const mins = Math.floor((dtSec % 3600) / 60);
      const durationStr =
        days > 0
          ? `${days}d ${hrs}h`
          : hrs > 0
            ? `${hrs}h ${mins}m`
            : `${Math.max(1, Math.round(dtSec / 60))}m`;
      const pxDistance = Math.round(Math.hypot(p1.x - p0.x, p1.y - p0.y));
      const angleDeg = Math.round((Math.atan2(-(p1.y - p0.y), p1.x - p0.x) * 180) / Math.PI);
      const diff = pt1.price - drawing.points[0].price;
      const pct = drawing.points[0].price !== 0 ? (diff / drawing.points[0].price) * 100 : 0;
      const compactVol =
        volTotal >= 1e6
          ? `${(volTotal / 1e6).toFixed(1)}M`
          : volTotal >= 1e3
            ? `${(volTotal / 1e3).toFixed(1)}K`
            : Math.round(volTotal).toString();
      const pillText = `${barCount} bars (${durationStr}), dist: ${pxDistance}${volTotal > 0 ? `, Vol: ${compactVol}` : ''}`;

      const pillShowBg = drawing.showTextBg ?? defaults.showTextBg;
      const pillBg = pillShowBg
        ? hexToRgba(drawing.textBgColor ?? defaults.textBgColor, drawing.textBgOpacity ?? defaults.textBgOpacity)
        : 'transparent';
      const pillW = Math.max(144, Math.ceil(pillText.length * 6.9 + 20));
      const pillH = 24;
      const pillX = midX - pillW / 2;
      const pillY = minY - pillH - 6;

      // Center horizontal arrow pointing from p0.x to p1.x
      const goingRight = p1.x >= p0.x;
      const arrowTipX = goingRight ? maxX : minX;
      const arrowBaseX = goingRight ? arrowTipX - 7 : arrowTipX + 7;
      const arrowPoly = `${arrowTipX},${midY} ${arrowBaseX},${midY - 4.5} ${arrowBaseX},${midY + 4.5}`;

      const showStatsFlag = drawing.showStats ?? defaults.showStats;
      const showEdges = drawing.showPriceLabel ?? false;
      const infoCardY = maxY + 8;
      const drPipInfo = formatPipMovement(
        diff,
        activeInstrument,
        selectedSymbol,
        selectedExchange,
        drawing.instrumentId,
      );
      const priceLineText = drPipInfo.isExness
        ? `Price: ${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${drPipInfo.pipsStr}) (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`
        : `Price: ${diff >= 0 ? '+' : ''}${diff.toFixed(effectivePrecision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      const timeLineText = `Time: ${barCount} bars (${durationStr}), distance: ${pxDistance}`;
      const infoCardW = Math.max(
        248,
        rectW,
        Math.ceil(timeLineText.length * 6.8 + 22),
        Math.ceil(priceLineText.length * 6.8 + 22),
      );

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          <rect
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill={dateFill}
            stroke="none"
          />
          <line x1={minX} y1={minY} x2={maxX} y2={minY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
          <line x1={minX} y1={maxY} x2={maxX} y2={maxY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
          <line x1={minX} y1={vTopY} x2={minX} y2={vBotY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />
          <line x1={maxX} y1={vTopY} x2={maxX} y2={vBotY} stroke={strokeColor} strokeWidth={effectiveStrokeW} strokeDasharray={dash} />

          {/* Horizontal center direction arrow */}
          <line
            x1={minX}
            y1={midY}
            x2={maxX}
            y2={midY}
            stroke={strokeColor}
            strokeWidth={Math.max(1.5, effectiveStrokeW)}
          />
          <polygon points={arrowPoly} fill={strokeColor} />

          {/* Rounded pill summary badge */}
          <rect
            x={pillX}
            y={pillY}
            width={pillW}
            height={pillH}
            rx={4}
            fill={pillBg}
            stroke={pillShowBg ? 'rgba(255,255,255,0.12)' : 'none'}
            strokeWidth={1}
          />
          <text
            x={midX}
            y={pillY + 15.5}
            fill={drawing.textColor ?? '#FFFFFF'}
            fontSize={labelFontSize > 12 ? 12 : Math.max(10.5, labelFontSize - 1)}
            fontFamily="var(--font-ui)"
            fontWeight={600}
            textAnchor="middle"
          >
            {pillText}
          </text>

          {showStatsFlag && (
            <g data-testid={`daterange-stats-${drawing.id}`}>
              <rect
                x={minX}
                y={infoCardY}
                width={infoCardW}
                height={52}
                rx={5}
                fill="rgba(22, 27, 38, 0.92)"
                stroke="#343C4E"
                strokeWidth={1}
              />
              <text x={minX + 9} y={infoCardY + 16} fill="#E2E8F0" fontSize={11} fontFamily="var(--font-ui)">
                {priceLineText}
              </text>
              <text x={minX + 9} y={infoCardY + 31} fill="#CBD5E1" fontSize={10.5} fontFamily="var(--font-ui)">
                {timeLineText}
              </text>
              <text x={minX + 9} y={infoCardY + 45} fill="#94A3B8" fontSize={10.5} fontFamily="var(--font-ui)">
                {`Angle: ${angleDeg}°`}
              </text>
            </g>
          )}

          {showEdges && Number.isFinite(minT) && Number.isFinite(maxT) && (
            <>
              <text x={minX + 4} y={vBotY - 4} fill={strokeColor} fontSize={10} fontFamily="var(--font-ui)">
                {new Date(minT * 1000).toISOString().slice(5, 16).replace('T', ' ')}
              </text>
              <text x={maxX - 4} y={vBotY - 4} fill={strokeColor} fontSize={10} fontFamily="var(--font-ui)" textAnchor="end">
                {new Date(maxT * 1000).toISOString().slice(5, 16).replace('T', ' ')}
              </text>
            </>
          )}

          {drawing.showText && drawing.text?.trim() && renderOptionalLabel(midX, midY)}
          {renderBox8Handles()}
        </g>
      );
    }

    if ((drawing.tool === 'longPosition' || drawing.tool === 'shortPosition') && drawing.points.length >= 3) {
      const pt0 = drawing.points[0];
      const pt2 = drawing.points[2];
      let p2 = controller.pointToCoordinate(pt2.timeSec, pt2.price);
      if (!p2) {
        const y2 = controller.priceToCoordinate(pt2.price);
        if (y2 !== null && Number.isFinite(y2)) {
          p2 = { x: p0.x, y: y2 };
        }
      }
      if (!p2) return null;

      const isLongPos = drawing.tool === 'longPosition';
      const boxLeft = Math.min(p0.x, p1.x);
      const boxRight = Math.max(p0.x, p1.x);
      const boxW = Math.max(40, boxRight - boxLeft);
      const midX = boxLeft + boxW / 2;

      const entryY = p0.y;
      const targetY = p1.y;
      const stopY = p2.y;

      const tZoneTop = Math.min(entryY, targetY);
      const tZoneH = Math.max(3, Math.abs(targetY - entryY));
      const sZoneTop = Math.min(entryY, stopY);
      const sZoneH = Math.max(3, Math.abs(stopY - entryY));

      const targetBaseColor = drawing.targetFillColor ?? defaults.targetFillColor ?? '#089981';
      const stopBaseColor = drawing.stopFillColor ?? defaults.stopFillColor ?? '#F23645';
      const targetFill = hexToRgba(
        targetBaseColor,
        drawing.targetFillOpacity ?? defaults.targetFillOpacity ?? 0.2,
      );
      const stopFill = hexToRgba(
        stopBaseColor,
        drawing.stopFillOpacity ?? defaults.stopFillOpacity ?? 0.2,
      );

      const accountSize = Math.max(0, drawing.accountSize ?? defaults.accountSize ?? 1000);
      const riskValue = Math.max(0, Math.min(1, drawing.riskValue ?? defaults.riskValue ?? 0.25));
      const feesPct = Math.max(0, Math.min(50, drawing.feesPct ?? defaults.feesPct ?? 0));
      const compress = Boolean(drawing.compress ?? defaults.compress);

      const riskAmount = accountSize * riskValue;
      const targetDiff = Math.abs(pt1.price - pt0.price);
      const targetPct = pt0.price !== 0 ? (targetDiff / pt0.price) * 100 : 0;
      const stopDiff = Math.abs(pt0.price - pt2.price);
      const stopPct = pt0.price !== 0 ? (stopDiff / pt0.price) * 100 : 0;
      const qty = stopDiff > 0 ? riskAmount / stopDiff : 0;
      const feeFactor = Math.max(0, 1 - feesPct / 100);
      const targetAmount = Math.round((accountSize + qty * targetDiff * feeFactor) * 100) / 100;
      const stopAmount = Math.round((accountSize - riskAmount) * 100) / 100;
      const rr = stopDiff > 0 ? targetDiff / stopDiff : 0;

      const latestClose =
        candles.length > 0 && Number.isFinite(candles[candles.length - 1]?.close)
          ? candles[candles.length - 1].close
          : null;
      const openPnl =
        latestClose !== null
          ? isLongPos
            ? latestClose - pt0.price
            : pt0.price - latestClose
          : null;

      const lpPipInfoTarget = formatPipMovement(
        targetDiff,
        activeInstrument,
        selectedSymbol,
        selectedExchange,
        drawing.instrumentId,
      );
      const lpPipInfoStop = formatPipMovement(
        stopDiff,
        activeInstrument,
        selectedSymbol,
        selectedExchange,
        drawing.instrumentId,
      );

      const qtyDisplay = qty >= 100 ? qty.toFixed(0) : qty >= 10 ? qty.toFixed(1) : qty.toFixed(2);
      const targetText = compress
        ? `TP ${targetDiff.toFixed(effectivePrecision)}${lpPipInfoTarget.isExness ? ` (${lpPipInfoTarget.pipsStr})` : ''} (${targetPct.toFixed(2)}%) · ${targetAmount}`
        : `Target: ${targetDiff.toFixed(effectivePrecision)}${lpPipInfoTarget.isExness ? ` (${lpPipInfoTarget.pipsStr})` : ''} (${targetPct.toFixed(2)}%), Amount: ${targetAmount}`;
      const stopText = compress
        ? `SL ${stopDiff.toFixed(effectivePrecision)}${lpPipInfoStop.isExness ? ` (${lpPipInfoStop.pipsStr})` : ''} (${stopPct.toFixed(2)}%) · ${stopAmount}`
        : `Stop: ${stopDiff.toFixed(effectivePrecision)}${lpPipInfoStop.isExness ? ` (${lpPipInfoStop.pipsStr})` : ''} (${stopPct.toFixed(2)}%), Amount: ${stopAmount}`;

      const openPnlText =
        openPnl !== null
          ? `Open PnL: ${openPnl > 0 ? '+' : ''}${openPnl.toFixed(effectivePrecision)}, Qty: ${qtyDisplay}`
          : `Qty: ${qtyDisplay}`;
      const entryLine2Text = `Risk/Return: ${rr.toFixed(2)}`;
      const entryCompactText = compress
        ? `Qty: ${qtyDisplay} · RR: ${rr.toFixed(2)}`
        : `${openPnlText} · ${entryLine2Text}`;

      const fontSizePx = compress ? 10 : 11;
      const charW = compress ? 6.1 : 6.65;
      const pillH = compress ? 20 : 22;
      const targetPillW = Math.max(112, Math.round(targetText.length * charW + 18));
      const stopPillW = Math.max(112, Math.round(stopText.length * charW + 18));

      const useTwoLineEntry = !compress && Math.max(tZoneH, sZoneH) >= 44;
      const entryPillH = useTwoLineEntry ? 34 : pillH;
      const entryPillW = useTwoLineEntry
        ? Math.max(120, Math.round(Math.max(openPnlText.length, entryLine2Text.length) * charW + 20))
        : Math.max(112, Math.round(entryCompactText.length * charW + 18));

      const targetPillOnTop = targetY <= entryY;
      const targetPillY = targetPillOnTop ? tZoneTop - pillH - 4 : tZoneTop + tZoneH + 4;
      const stopPillOnBottom = stopY >= entryY;
      const stopPillY = stopPillOnBottom ? sZoneTop + sZoneH + 4 : sZoneTop - pillH - 4;
      // Place center pill right above entry line inside profit zone (Long) or right below (Short), matching TradingView
      const preferredEntryY = targetPillOnTop ? entryY - entryPillH - 6 : entryY + 6;
      const entryOverlapsTarget =
        preferredEntryY < targetPillY + pillH + 3 && preferredEntryY + entryPillH > targetPillY - 3;
      const entryOverlapsStop =
        preferredEntryY < stopPillY + pillH + 3 && preferredEntryY + entryPillH > stopPillY - 3;
      const entryPillY =
        entryOverlapsTarget || entryOverlapsStop ? entryY - entryPillH / 2 : preferredEntryY;

      const showPositionStats = drawing.showStats ?? defaults.showStats ?? true;
      const alwaysShowPositionStats = Boolean(drawing.alwaysShowStats ?? defaults.alwaysShowStats);
      const isPositionInteractiveVisible = isDraft || isSelected || isHovered || isDraggingThis;
      const shouldRenderPositionPills =
        showPositionStats && (alwaysShowPositionStats || isPositionInteractiveVisible);

      const posInfoOpacity = Math.max(
        0.05,
        Math.min(1, drawing.infoOpacity ?? defaults.infoOpacity ?? 0.92),
      );
      const entryPillBg =
        openPnl !== null && Math.abs(openPnl) > 1e-9
          ? openPnl > 0
            ? targetBaseColor
            : stopBaseColor
          : '#787B86';
      const pillTextColor = drawing.textColor || '#FFFFFF';
      const entryStrokeColor = hexToRgba(
        drawing.color || '#787B86',
        drawing.opacity ?? defaults.opacity ?? 1,
      );

      const renderPositionHandle = (
        cx: number,
        cy: number,
        pointIdx: number,
        keySuffix: string,
        syncWidth = false,
      ) => (
        <circle
          key={`anchor-${drawing.id}-${keySuffix}`}
          data-testid={`drawing-anchor-${drawing.id}-${keySuffix}`}
          cx={cx}
          cy={cy}
          r={isSelected ? 5 : 4.5}
          fill="#FFFFFF"
          stroke="#2962FF"
          strokeWidth={1.8}
          style={{
            pointerEvents: isItemLocked || isDraft ? 'none' : 'all',
            cursor: isItemLocked ? 'default' : syncWidth ? 'ew-resize' : 'grab',
          }}
          onMouseDown={(ev) => {
            if (isItemLocked || isDraft) return;
            ev.stopPropagation();
            setSelectedDrawingId(drawing.id);
            setDragAnchor(
              syncWidth
                ? { drawingId: drawing.id, pointIndex: pointIdx, syncPositionWidth: true }
                : { drawingId: drawing.id, pointIndex: pointIdx },
            );
          }}
        />
      );

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Profit / Target zone (clean borderless TradingView translucent fill) */}
          <rect
            x={boxLeft}
            y={tZoneTop}
            width={boxW}
            height={tZoneH}
            fill={targetFill}
            stroke="none"
          />
          {/* Loss / Stop zone (clean borderless TradingView translucent fill) */}
          <rect
            x={boxLeft}
            y={sZoneTop}
            width={boxW}
            height={sZoneH}
            fill={stopFill}
            stroke="none"
          />
          {/* Entry dividing horizontal line (crisp TradingView grey divider) */}
          <line
            x1={boxLeft}
            y1={entryY}
            x2={boxRight}
            y2={entryY}
            stroke={entryStrokeColor}
            strokeWidth={Math.max(1, strokeWidth)}
            strokeDasharray={dash}
          />

          {/* TradingView-style solid colored SL / TP / Entry pills — shown ONLY on hover/select/drag (or Always Show Stats) */}
          {shouldRenderPositionPills && (
            <>
              {/* Target Pill (solid green background + crisp white text) */}
              <g
                data-testid={`position-target-pill-${drawing.id}`}
                opacity={posInfoOpacity}
                style={{ pointerEvents: 'none' }}
              >
                <rect
                  x={midX - targetPillW / 2}
                  y={targetPillY}
                  width={targetPillW}
                  height={pillH}
                  rx={4}
                  ry={4}
                  fill={targetBaseColor}
                />
                <text
                  x={midX}
                  y={targetPillY + pillH / 2}
                  fill={pillTextColor}
                  fontSize={fontSizePx}
                  fontFamily="var(--font-ui)"
                  fontWeight={600}
                  textAnchor="middle"
                  dominantBaseline="central"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {targetText}
                </text>
              </g>

              {/* Stop Pill (solid red background + crisp white text) */}
              <g
                data-testid={`position-stop-pill-${drawing.id}`}
                opacity={posInfoOpacity}
                style={{ pointerEvents: 'none' }}
              >
                <rect
                  x={midX - stopPillW / 2}
                  y={stopPillY}
                  width={stopPillW}
                  height={pillH}
                  rx={4}
                  ry={4}
                  fill={stopBaseColor}
                />
                <text
                  x={midX}
                  y={stopPillY + pillH / 2}
                  fill={pillTextColor}
                  fontSize={fontSizePx}
                  fontFamily="var(--font-ui)"
                  fontWeight={600}
                  textAnchor="middle"
                  dominantBaseline="central"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {stopText}
                </text>
              </g>

              {/* Entry / Open PnL / Risk-Return Pill (solid dynamic background + crisp white text) */}
              <g
                data-testid={`position-entry-pill-${drawing.id}`}
                opacity={posInfoOpacity}
                style={{ pointerEvents: 'none' }}
              >
                <rect
                  x={midX - entryPillW / 2}
                  y={entryPillY}
                  width={entryPillW}
                  height={entryPillH}
                  rx={4}
                  ry={4}
                  fill={entryPillBg}
                />
                {useTwoLineEntry ? (
                  <>
                    <text
                      x={midX}
                      y={entryPillY + 11.5}
                      fill={pillTextColor}
                      fontSize={fontSizePx}
                      fontFamily="var(--font-ui)"
                      fontWeight={600}
                      textAnchor="middle"
                      dominantBaseline="central"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                    >
                      {openPnlText}
                    </text>
                    <text
                      x={midX}
                      y={entryPillY + 24.5}
                      fill={pillTextColor}
                      fontSize={fontSizePx}
                      fontFamily="var(--font-ui)"
                      fontWeight={600}
                      textAnchor="middle"
                      dominantBaseline="central"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                    >
                      {entryLine2Text}
                    </text>
                  </>
                ) : (
                  <text
                    x={midX}
                    y={entryPillY + entryPillH / 2}
                    fill={pillTextColor}
                    fontSize={fontSizePx}
                    fontFamily="var(--font-ui)"
                    fontWeight={600}
                    textAnchor="middle"
                    dominantBaseline="central"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {entryCompactText}
                  </text>
                )}
              </g>
            </>
          )}

          {drawing.showText && drawing.text?.trim() && renderOptionalLabel(boxLeft + 8, targetY + 18)}

          {/* Resize handles: TradingView white circles with #2962FF blue stroke (only on hover/select/drag) */}
          {showHandles && (
            <>
              {renderPositionHandle(p0.x, entryY, 0, '0')}
              {renderPositionHandle(boxLeft, targetY, 1, '1')}
              {renderPositionHandle(boxLeft, stopY, 2, '2')}
              {renderPositionHandle(boxRight, entryY, 1, 'width', true)}
            </>
          )}
        </g>
      );
    }

    if (drawing.tool === 'fibRetracement') {
      const pt0 = drawing.points[0];
      const levelsRaw =
        drawing.fibLevels && drawing.fibLevels.length > 0
          ? drawing.fibLevels
          : cloneDefaultFibLevels();
      const activeLevels = levelsRaw
        .filter((lvl) => lvl.enabled)
        .slice()
        .sort((a, b) => a.ratio - b.ratio);
      const isRev = Boolean(drawing.fibReverse ?? defaults.fibReverse);
      const extL = Boolean(drawing.extendLeft ?? defaults.extendLeft);
      const extR = Boolean(drawing.extendRight ?? defaults.extendRight);
      const showBg = drawing.showFill ?? defaults.showFill ?? true;
      const bgOpacity = drawing.fillOpacity ?? defaults.fillOpacity ?? 0.16;
      const showLevelsFlag = drawing.fibShowLevels ?? defaults.fibShowLevels ?? true;
      const showPriceFlag = drawing.fibShowPrice ?? defaults.fibShowPrice ?? true;
      const showPercentFlag = drawing.fibShowPercent ?? defaults.fibShowPercent ?? true;
      const textPos = drawing.fibTextPosition ?? defaults.fibTextPosition ?? 'right';
      const unicolorOn = Boolean(drawing.fibUnicolor ?? defaults.fibUnicolor);
      const unicolorHex = drawing.fibUnicolorColor ?? defaults.fibUnicolorColor ?? '#2962FF';

      const xLeft = Math.min(p0.x, p1.x);
      const xRight = Math.max(p0.x, p1.x);
      const lineStartX = extL ? 0 : xLeft;
      const lineEndX = extR ? w : xRight;
      const bandWidth = Math.max(8, lineEndX - lineStartX);

      const levelItems = activeLevels
        .map((lvl) => {
          const price = isRev
            ? pt0.price + (pt1.price - pt0.price) * lvl.ratio
            : pt1.price + (pt0.price - pt1.price) * lvl.ratio;
          if (!Number.isFinite(price)) return null;
          const y = controller.priceToCoordinate(price);
          if (y === null || !Number.isFinite(y)) return null;
          const lvlColor = unicolorOn ? unicolorHex : lvl.color;
          return { lvl, price, y, color: lvlColor };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      const labelX =
        textPos === 'left'
          ? lineStartX + 4
          : textPos === 'center'
            ? (lineStartX + lineEndX) / 2
            : extR
              ? w - 8
              : lineEndX + 6;
      const labelAnchor =
        textPos === 'left' ? 'start' : textPos === 'center' ? 'middle' : extR ? 'end' : 'start';

      const diffPrice = pt1.price - pt0.price;
      const pctDelta = pt0.price !== 0 ? (diffPrice / pt0.price) * 100 : 0;

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Shaded bands between adjacent enabled Fibonacci levels */}
          {showBg &&
            levelItems.map((curr, idx) => {
              if (idx === 0) return null;
              const prev = levelItems[idx - 1];
              const bandTop = Math.min(prev.y, curr.y);
              const bandH = Math.abs(curr.y - prev.y);
              if (bandH <= 0.2) return null;
              return (
                <rect
                  key={`fib-band-${drawing.id}-${curr.lvl.id}`}
                  data-testid={`fib-band-${drawing.id}-${curr.lvl.id}`}
                  x={lineStartX}
                  y={bandTop}
                  width={bandWidth}
                  height={bandH}
                  fill={hexToRgba(curr.color, bgOpacity)}
                  stroke="none"
                />
              );
            })}

          {/* Diagonal anchor connector */}
          <line
            x1={p0.x}
            y1={p0.y}
            x2={p1.x}
            y2={p1.y}
            stroke={hexToRgba(unicolorOn ? unicolorHex : drawing.color, 0.75)}
            strokeWidth={1.25}
            strokeDasharray="4 4"
          />

          {/* Horizontal Fibonacci lines & labels */}
          {levelItems.map(({ lvl, price, y, color }) => {
            const lvlDash = isDraft
              ? '4 4'
              : computeStrokeDashArray(lvl.lineStyle, lvl.lineWidth);
            const ratioText = showPercentFlag
              ? `${(lvl.ratio * 100).toFixed(3)}%`
              : String(lvl.ratio);
            const priceText = `(${price.toFixed(effectivePrecision)})`;
            const lbl =
              showLevelsFlag && showPriceFlag
                ? `${ratioText} ${priceText}`
                : showLevelsFlag
                  ? ratioText
                  : showPriceFlag
                    ? priceText
                    : '';
            return (
              <g key={`fib-lvl-${drawing.id}-${lvl.id}`} data-testid={`fib-level-${drawing.id}-${lvl.id}`}>
                <line x1={lineStartX} y1={y} x2={lineEndX} y2={y} stroke="transparent" strokeWidth={10} />
                <line
                  x1={lineStartX}
                  y1={y}
                  x2={lineEndX}
                  y2={y}
                  stroke={color}
                  strokeWidth={isSelected ? Math.min(5, lvl.lineWidth + 0.6) : lvl.lineWidth}
                  strokeDasharray={lvlDash}
                />
                {lbl && (
                  <text
                    x={labelX}
                    y={y - 3}
                    data-custom-drawing-font="true"
                    fill={
                      drawing.textColor && drawing.textColor !== defaults.textColor
                        ? drawing.textColor
                        : color
                    }
                    fontSize={labelFontSize}
                    fontFamily={labelFamily}
                    fontWeight={labelWeight}
                    fontStyle={labelStyle}
                    textAnchor={labelAnchor}
                  >
                    {lbl}
                  </text>
                )}
              </g>
            );
          })}

          {drawing.showPriceLabel && (
            <>
              <text x={p0.x + 6} y={p0.y - 6} fill="#F59E0B" fontSize={10} fontFamily="var(--font-ui)">
                {pt0.price.toFixed(effectivePrecision)}
              </text>
              <text x={p1.x + 6} y={p1.y + 12} fill="#10B981" fontSize={10} fontFamily="var(--font-ui)">
                {pt1.price.toFixed(effectivePrecision)}
              </text>
            </>
          )}

          {drawing.showStats && (
            <g data-testid={`fib-stats-${drawing.id}`}>
              <rect
                x={Math.min(p0.x, p1.x)}
                y={Math.max(p0.y, p1.y) + 8}
                width={220}
                height={34}
                rx={4}
                fill="rgba(22, 27, 38, 0.92)"
                stroke="#343C4E"
                strokeWidth={1}
              />
              <text
                x={Math.min(p0.x, p1.x) + 8}
                y={Math.max(p0.y, p1.y) + 23}
                fill="#E2E8F0"
                fontSize={10.5}
                fontFamily="var(--font-ui)"
              >
                {`Range: ${diffPrice >= 0 ? '+' : ''}${diffPrice.toFixed(effectivePrecision)} (${pctDelta >= 0 ? '+' : ''}${pctDelta.toFixed(2)}%)`}
              </text>
              <text
                x={Math.min(p0.x, p1.x) + 8}
                y={Math.max(p0.y, p1.y) + 37}
                fill="#94A3B8"
                fontSize={10}
                fontFamily="var(--font-ui)"
              >
                {`${levelItems.length} active Fib levels`}
              </text>
            </g>
          )}

          {renderBox8Handles()}
        </g>
      );
    }


  return null;
}
