import React from 'react';
import type { ChartDrawingObject } from '../../../chart-engine';
import { resolveExchangeIanaTimezone } from '../../../utils/timezones';
import { formatVerticalLineBadgeText, getContrastTextColor } from './chartWorkspaceHelpers';
import type { DrawingOverlayContext } from './drawingRenderTypes';

export function renderDrawingScaleBadges(ctx: DrawingOverlayContext): React.ReactNode {
  const {
    controllerRef,
    wrapperRef,
    plotBounds,
    svgTick,
    chartSettings,
    activeDrawingTool,
    visibleDrawings,
    draftPoints,
    hoverPoint,
    selectedDrawingId,
    hoveredDrawingId,
    drawingsLocked,
    effectivePrecision,
    openChartContextMenu,
    setSelectedDrawingId,
    setEditingDrawingId,
    setHoveredDrawingId,
  } = ctx;
    const controller = controllerRef.current;
    const wrapper = wrapperRef.current;
    if (!controller || !wrapper) return null;
    if (chartSettings.priceScalePosition === 'none') return null;

    void svgTick;
    const width = plotBounds.width > 0 ? plotBounds.width : wrapper.clientWidth || 800;
    const isLeftOnly = chartSettings.priceScalePosition === 'left';
    const totalW = wrapper.clientWidth || 0;
    const rightScaleW =
      totalW > 0 && plotBounds.width > 0
        ? Math.max(54, Math.min(96, totalW - (plotBounds.left + plotBounds.width)))
        : 65;
    const leftScaleW = plotBounds.left > 0 ? Math.max(54, Math.min(96, plotBounds.left)) : 65;

    const badgeW = isLeftOnly ? Math.max(52, leftScaleW - 8) : Math.max(60, rightScaleW - 8);
    const badgeH = 20;

    const drawingsWithBadges: Array<
      Pick<ChartDrawingObject, 'id' | 'tool' | 'points' | 'color'> &
        Partial<ChartDrawingObject>
    > = [];

    for (const d of visibleDrawings) {
      if (d.tool === 'hline' || d.tool === 'hray') {
        if (d.showPriceLabel !== false && d.points && d.points.length > 0) {
          drawingsWithBadges.push(d);
        }
      }
    }

    if (
      (activeDrawingTool === 'hline' || activeDrawingTool === 'hray') &&
      (hoverPoint || draftPoints[0])
    ) {
      const activePt = hoverPoint || draftPoints[0];
      drawingsWithBadges.push({
        id: 'draft-scale-badge',
        tool: activeDrawingTool,
        points: [activePt],
        color: '#2962FF',
        showPriceLabel: true,
        extendRight: true,
      });
    }

    const boundsH = plotBounds.height > 0 ? plotBounds.height : wrapper.clientHeight || 500;

    const lineBadges = drawingsWithBadges.map((drawing) => {
      const price = drawing.points[0]?.price;
      if (price === undefined || !Number.isFinite(price)) return null;

      const y = controller.priceToCoordinate(price);
      if (y === null || !Number.isFinite(y)) return null;
      if (y < -10 || y > boundsH + 10) return null;

      const badgeY = Math.round(y - badgeH / 2);
      const strokeColor = drawing.color || '#2962FF';
      const textColor = getContrastTextColor(strokeColor);
      const formattedPrice = price.toLocaleString('en-US', {
        minimumFractionDigits: effectivePrecision,
        maximumFractionDigits: effectivePrecision,
      });
      const isSelected = selectedDrawingId === drawing.id;
      const isHovered = hoveredDrawingId === drawing.id;

      return (
        <g
          key={`drawing-scale-badge-${drawing.id}`}
          className="chart-drawing-price-scale-badge"
          data-testid={`chart-drawing-price-scale-badge-${drawing.id}`}
          transform={
            isLeftOnly
              ? `translate(${-leftScaleW}, ${badgeY})`
              : `translate(${width - 2}, ${badgeY})`
          }
          style={{
            pointerEvents: drawingsLocked ? 'none' : 'all',
            cursor: drawing.locked ? 'default' : 'pointer',
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-scale-badge') {
              setSelectedDrawingId(drawing.id);
            }
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-scale-badge') {
              setSelectedDrawingId(drawing.id);
              setEditingDrawingId(drawing.id);
            }
          }}
          onContextMenu={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-scale-badge') {
              openChartContextMenu(e, drawing.id);
            }
          }}
          onMouseEnter={() => {
            if (drawing.id !== 'draft-scale-badge') {
              setHoveredDrawingId(drawing.id);
            }
          }}
          onMouseLeave={() => {
            if (drawing.id !== 'draft-scale-badge') {
              setHoveredDrawingId((curr) => (curr === drawing.id ? null : curr));
            }
          }}
        >
          <title>{`${drawing.tool === 'hray' ? 'Horizontal Ray' : 'Horizontal Line'}: ${formattedPrice}`}</title>
          {isLeftOnly ? (
            <>
              <rect
                x={0}
                y={0}
                width={badgeW}
                height={badgeH}
                rx={2}
                fill={strokeColor}
                stroke={isSelected ? '#FFFFFF' : isHovered ? 'rgba(255, 255, 255, 0.8)' : 'rgba(255, 255, 255, 0.22)'}
                strokeWidth={isSelected ? 1.5 : 1}
              />
              <polygon
                points={`${badgeW},4 ${badgeW + 6},10 ${badgeW},16`}
                fill={strokeColor}
              />
              <text
                x={badgeW / 2}
                y={14}
                textAnchor="middle"
                fill={textColor}
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
                style={{ fontVariantNumeric: 'tabular-nums' }}
                letterSpacing="-0.02em"
              >
                {formattedPrice}
              </text>
            </>
          ) : (
            <>
              <polygon points="0,10 6,4 6,16" fill={strokeColor} />
              <rect
                x={6}
                y={0}
                width={badgeW}
                height={badgeH}
                rx={2}
                fill={strokeColor}
                stroke={isSelected ? '#FFFFFF' : isHovered ? 'rgba(255, 255, 255, 0.8)' : 'rgba(255, 255, 255, 0.22)'}
                strokeWidth={isSelected ? 1.5 : 1}
              />
              <text
                x={6 + badgeW / 2}
                y={14}
                textAnchor="middle"
                fill={textColor}
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
                style={{ fontVariantNumeric: 'tabular-nums' }}
                letterSpacing="-0.02em"
              >
                {formattedPrice}
              </text>
            </>
          )}
        </g>
      );
    });

    // TradingView-style price-axis badges + selection highlight strip for Long & Short Position tools
    const positionBadges = visibleDrawings.map((drawing) => {
      if (
        (drawing.tool !== 'longPosition' && drawing.tool !== 'shortPosition') ||
        !drawing.points ||
        drawing.points.length < 3 ||
        drawing.showPriceLabel === false
      ) {
        return null;
      }
      const entryPrice = drawing.points[0]?.price;
      const targetPrice = drawing.points[1]?.price;
      const stopPrice = drawing.points[2]?.price;
      if (
        !Number.isFinite(entryPrice) ||
        !Number.isFinite(targetPrice) ||
        !Number.isFinite(stopPrice)
      ) {
        return null;
      }
      const entryY = controller.priceToCoordinate(entryPrice);
      const targetY = controller.priceToCoordinate(targetPrice);
      const stopY = controller.priceToCoordinate(stopPrice);
      if (entryY === null || targetY === null || stopY === null) return null;

      const isSelected = selectedDrawingId === drawing.id;
      const isHovered = hoveredDrawingId === drawing.id;
      const isActive = isSelected || isHovered;
      const scaleX = isLeftOnly ? -leftScaleW : width;
      const scaleW = isLeftOnly ? leftScaleW : rightScaleW;

      const bandTop = Math.max(0, Math.min(targetY, stopY, entryY));
      const bandBottom = Math.min(boundsH, Math.max(targetY, stopY, entryY));
      const bandH = Math.max(0, bandBottom - bandTop);

      const levels = [
        {
          key: 'target',
          label: 'Target',
          price: targetPrice,
          y: targetY,
          color: drawing.targetFillColor || '#089981',
        },
        {
          key: 'entry',
          label: 'Entry',
          price: entryPrice,
          y: entryY,
          color: drawing.color || '#787B86',
        },
        {
          key: 'stop',
          label: 'Stop',
          price: stopPrice,
          y: stopY,
          color: drawing.stopFillColor || '#F23645',
        },
      ];

      return (
        <g key={`pos-scale-group-${drawing.id}`} data-testid={`position-scale-badges-${drawing.id}`}>
          {isActive && bandH > 1 && (
            <rect
              x={scaleX}
              y={bandTop}
              width={scaleW}
              height={bandH}
              fill="rgba(41, 98, 255, 0.16)"
              style={{ pointerEvents: 'none' }}
            />
          )}
          {levels.map((lvl) => {
            if (lvl.y < -10 || lvl.y > boundsH + 10) return null;
            const badgeY = Math.round(lvl.y - badgeH / 2);
            const formattedPrice = lvl.price.toLocaleString('en-US', {
              minimumFractionDigits: effectivePrecision,
              maximumFractionDigits: effectivePrecision,
            });
            const textColor = getContrastTextColor(lvl.color);
            return (
              <g
                key={`pos-scale-${drawing.id}-${lvl.key}`}
                data-testid={`position-scale-badge-${drawing.id}-${lvl.key}`}
                transform={
                  isLeftOnly
                    ? `translate(${-leftScaleW + 2}, ${badgeY})`
                    : `translate(${width + 2}, ${badgeY})`
                }
                style={{
                  pointerEvents: drawingsLocked ? 'none' : 'all',
                  cursor: drawing.locked ? 'default' : 'pointer',
                }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  setSelectedDrawingId(drawing.id);
                }}
                onMouseEnter={() => setHoveredDrawingId(drawing.id)}
                onMouseLeave={() =>
                  setHoveredDrawingId((curr) => (curr === drawing.id ? null : curr))
                }
              >
                <title>{`${lvl.label}: ${formattedPrice}`}</title>
                <rect
                  x={0}
                  y={0}
                  width={badgeW}
                  height={badgeH}
                  rx={2}
                  fill={lvl.color}
                />
                <text
                  x={badgeW / 2}
                  y={badgeH / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={textColor}
                  fontSize={11}
                  fontWeight={600}
                  fontFamily="var(--font-ui)"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                  letterSpacing="-0.02em"
                >
                  {formattedPrice}
                </text>
              </g>
            );
          })}
        </g>
      );
    });

    return (
      <>
        {lineBadges}
        {positionBadges}
      </>
    );
}

export function renderDrawingTimeScaleBadges(ctx: DrawingOverlayContext): React.ReactNode {
  const {
    controllerRef,
    wrapperRef,
    plotBounds,
    svgTick,
    chartSettings,
    activeInstrument,
    activeTimeframe,
    activeDrawingTool,
    visibleDrawings,
    draftPoints,
    hoverPoint,
    selectedDrawingId,
    hoveredDrawingId,
    drawingsLocked,
    openChartContextMenu,
    setSelectedDrawingId,
    setEditingDrawingId,
    setHoveredDrawingId,
  } = ctx;
    const controller = controllerRef.current;
    const wrapper = wrapperRef.current;
    if (!controller || !wrapper) return null;

    void svgTick;
    const width = plotBounds.width > 0 ? plotBounds.width : wrapper.clientWidth || 800;
    const height = plotBounds.height > 0 ? plotBounds.height : wrapper.clientHeight || 500;

    const drawingsWithTimeBadges: Array<
      Pick<ChartDrawingObject, 'id' | 'tool' | 'points' | 'color' | 'locked' | 'showPriceLabel'> &
        Partial<ChartDrawingObject>
    > = [];

    for (const d of visibleDrawings) {
      if (d.tool === 'vline' && d.points && d.points.length > 0) {
        if (d.showPriceLabel !== false) {
          drawingsWithTimeBadges.push(d);
        }
      }
    }

    if (activeDrawingTool === 'vline' && (hoverPoint || draftPoints[0])) {
      const activePt = hoverPoint || draftPoints[0];
      drawingsWithTimeBadges.push({
        id: 'draft-time-badge',
        tool: 'vline',
        points: [activePt],
        color: '#2962FF',
        showPriceLabel: true,
      });
    }

    const vlineBadges = drawingsWithTimeBadges.map((drawing) => {
      const timeSec = drawing.points[0]?.timeSec;
      if (timeSec === undefined || !Number.isFinite(timeSec)) return null;

      const x = controller.timeToCoordinate(timeSec);
      if (x === null || !Number.isFinite(x)) return null;
      if (x < -100 || x > width + 100) return null;

      const { fullText } = formatVerticalLineBadgeText(
        timeSec,
        activeTimeframe,
        chartSettings.timezone,
        resolveExchangeIanaTimezone(activeInstrument),
      );
      if (!fullText) return null;

      const charW = 6.8;
      const badgeW = Math.max(120, Math.round(fullText.length * charW + 16));
      const badgeH = 20;
      const rawX = Math.round(x - badgeW / 2);
      const badgeX = Math.max(2, Math.min(width - badgeW - 2, rawX));
      const isTimeScaleVisible = chartSettings.timeScaleVisible !== false;
      const badgeY = isTimeScaleVisible ? height + 1 : height - badgeH - 3;
      const arrowX = Math.max(6, Math.min(badgeW - 6, Math.round(x - badgeX)));

      const strokeColor = drawing.color || '#2962FF';
      const textColor = getContrastTextColor(strokeColor);
      const isSelected = selectedDrawingId === drawing.id;
      const isHovered = hoveredDrawingId === drawing.id;

      return (
        <g
          key={`drawing-time-scale-badge-${drawing.id}`}
          className="chart-drawing-time-scale-badge"
          data-testid={`chart-drawing-time-scale-badge-${drawing.id}`}
          transform={`translate(${badgeX}, ${badgeY})`}
          style={{
            pointerEvents: drawingsLocked ? 'none' : 'all',
            cursor: drawing.locked ? 'default' : 'pointer',
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-time-badge') {
              setSelectedDrawingId(drawing.id);
            }
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-time-badge') {
              setSelectedDrawingId(drawing.id);
              setEditingDrawingId(drawing.id);
            }
          }}
          onContextMenu={(e) => {
            e.stopPropagation();
            if (drawing.id !== 'draft-time-badge') {
              openChartContextMenu(e, drawing.id);
            }
          }}
          onMouseEnter={() => {
            if (drawing.id !== 'draft-time-badge') {
              setHoveredDrawingId(drawing.id);
            }
          }}
          onMouseLeave={() => {
            if (drawing.id !== 'draft-time-badge') {
              setHoveredDrawingId((curr) => (curr === drawing.id ? null : curr));
            }
          }}
        >
          <title>{`Vertical Line: ${fullText}`}</title>
          {isTimeScaleVisible && (
            <polygon
              points={`${arrowX - 4},0 ${arrowX},-4 ${arrowX + 4},0`}
              fill={strokeColor}
            />
          )}
          <rect
            x={0}
            y={0}
            width={badgeW}
            height={badgeH}
            rx={3}
            fill={strokeColor}
            stroke={isSelected ? '#FFFFFF' : isHovered ? 'rgba(255, 255, 255, 0.8)' : 'rgba(0, 0, 0, 0.25)'}
            strokeWidth={isSelected ? 1.5 : 1}
          />
          <text
            x={Math.round(badgeW / 2)}
            y={Math.round(badgeH / 2) + 1}
            textAnchor="middle"
            dominantBaseline="central"
            fill={textColor}
            fontSize={10.5}
            fontWeight={600}
            fontFamily="var(--font-ui)"
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {fullText}
          </text>
        </g>
      );
    });

    // TradingView-style blue time-axis selection band + start/end date pills when a Long/Short Position is hovered or selected
    const isTimeScaleVisible = chartSettings.timeScaleVisible !== false;
    const positionTimeHighlights = isTimeScaleVisible
      ? visibleDrawings.map((drawing) => {
          if (
            (drawing.tool !== 'longPosition' && drawing.tool !== 'shortPosition') ||
            !drawing.points ||
            drawing.points.length < 2
          ) {
            return null;
          }
          const isActive = selectedDrawingId === drawing.id || hoveredDrawingId === drawing.id;
          if (!isActive) return null;
          const tStart = drawing.points[0]?.timeSec;
          const tEnd = drawing.points[1]?.timeSec;
          if (!Number.isFinite(tStart) || !Number.isFinite(tEnd)) return null;
          const xStart = controller.timeToCoordinate(tStart);
          const xEnd = controller.timeToCoordinate(tEnd);
          if (xStart === null || xEnd === null) return null;

          const leftX = Math.min(xStart, xEnd);
          const rightX = Math.max(xStart, xEnd);
          const leftTime = xStart <= xEnd ? tStart : tEnd;
          const rightTime = xStart <= xEnd ? tEnd : tStart;

          const tz = resolveExchangeIanaTimezone(activeInstrument);
          const leftLabel = formatVerticalLineBadgeText(
            leftTime,
            activeTimeframe,
            chartSettings.timezone,
            tz,
          ).fullText;
          const rightLabel = formatVerticalLineBadgeText(
            rightTime,
            activeTimeframe,
            chartSettings.timezone,
            tz,
          ).fullText;

          const badgeH = 20;
          const badgeY = height + 1;
          const charW = 6.4;
          const leftW = Math.max(106, Math.round(leftLabel.length * charW + 14));
          const rightW = Math.max(106, Math.round(rightLabel.length * charW + 14));
          let leftBadgeX = Math.max(2, Math.min(width - leftW - 2, Math.round(leftX - leftW / 2)));
          let rightBadgeX = Math.max(2, Math.min(width - rightW - 2, Math.round(rightX - rightW / 2)));
          if (rightBadgeX < leftBadgeX + leftW + 4) {
            // Keep pills separated cleanly when box is narrow
            const mid = (leftX + rightX) / 2;
            leftBadgeX = Math.max(2, Math.round(mid - leftW - 2));
            rightBadgeX = Math.min(width - rightW - 2, leftBadgeX + leftW + 4);
          }

          const clampedBandLeft = Math.max(0, leftX);
          const clampedBandRight = Math.min(width, rightX);
          const bandW = Math.max(0, clampedBandRight - clampedBandLeft);

          return (
            <g
              key={`pos-time-highlight-${drawing.id}`}
              data-testid={`position-time-badges-${drawing.id}`}
              style={{ pointerEvents: 'none' }}
            >
              {bandW > 1 && (
                <rect
                  x={clampedBandLeft}
                  y={height}
                  width={bandW}
                  height={24}
                  fill="rgba(41, 98, 255, 0.16)"
                />
              )}
              {leftLabel && leftX >= -60 && leftX <= width + 60 && (
                <g transform={`translate(${leftBadgeX}, ${badgeY})`}>
                  <rect x={0} y={0} width={leftW} height={badgeH} rx={2} fill="#2962FF" />
                  <text
                    x={leftW / 2}
                    y={badgeH / 2}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="#FFFFFF"
                    fontSize={10.5}
                    fontWeight={600}
                    fontFamily="var(--font-ui)"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {leftLabel}
                  </text>
                </g>
              )}
              {rightLabel && rightX >= -60 && rightX <= width + 60 && (
                <g transform={`translate(${rightBadgeX}, ${badgeY})`}>
                  <rect x={0} y={0} width={rightW} height={badgeH} rx={2} fill="#2962FF" />
                  <text
                    x={rightW / 2}
                    y={badgeH / 2}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="#FFFFFF"
                    fontSize={10.5}
                    fontWeight={600}
                    fontFamily="var(--font-ui)"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {rightLabel}
                  </text>
                </g>
              )}
            </g>
          );
        })
      : null;

    return (
      <>
        {vlineBadges}
        {positionTimeHighlights}
      </>
    );
}

export function renderVolumeProfileCursorGuideline(ctx: DrawingOverlayContext): React.ReactNode {
  const {
    controllerRef,
    plotBounds,
    appTheme,
    activeDrawingTool,
    draftPoints,
    hoverPoint,
    effectivePrecision,
  } = ctx;
    const isVp = activeDrawingTool === 'frvp' || activeDrawingTool === 'avp';
    const isDp = activeDrawingTool === 'frdp' || activeDrawingTool === 'adp';
    const isVdt = activeDrawingTool === 'frvdt';
    const isAvwap = activeDrawingTool === 'avwap';
    if (!isVp && !isDp && !isVdt && !isAvwap) return null;
    if ((activeDrawingTool === 'frvp' || activeDrawingTool === 'frdp' || activeDrawingTool === 'frvdt') && draftPoints.length > 0) return null;
    if (!hoverPoint) return null;

    const controller = controllerRef.current;
    if (!controller) return null;

    const rawX = controller.timeToCoordinate(hoverPoint.timeSec);
    const cursorX = rawX !== null && Number.isFinite(rawX) ? rawX : (plotBounds.width > 0 ? plotBounds.width * 0.5 : 100);

    const cursorY = controller.priceToCoordinate(hoverPoint.price);
    const w = plotBounds.width || 800;
    const h = plotBounds.height || 600;
    const isDark = appTheme !== 'light';
    const safeY = cursorY !== null && Number.isFinite(cursorY) ? cursorY : h / 2;

    const formatAxisDate = (sec: number) => {
      const d = new Date(sec * 1000);
      const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
      const day = String(d.getUTCDate()).padStart(2, '0');
      const month = d.toLocaleDateString('en-US', { month: 'short' });
      const yr = String(d.getUTCFullYear()).slice(-2);
      return `${dayName} ${day} ${month} '${yr}`;
    };

    const dateLabel = formatAxisDate(hoverPoint.timeSec);
    const priceLabel = hoverPoint.price.toFixed(effectivePrecision);
    const isAnchorTool = activeDrawingTool === 'avp' || activeDrawingTool === 'adp' || activeDrawingTool === 'avwap';
    const themeColor = isVdt ? '#22D3EE' : isDp ? '#22C55E' : '#2962FF';
    const toolTitle = activeDrawingTool === 'adp'
      ? 'Anchored Delta Profile'
      : activeDrawingTool === 'frdp'
        ? 'Fixed Range Delta Profile (Start)'
        : activeDrawingTool === 'frvdt'
          ? 'Fixed Range V·D·T (Drag)'
          : activeDrawingTool === 'avp'
            ? 'Anchored Volume Profile'
            : activeDrawingTool === 'avwap'
              ? 'Anchored VWAP (±σ Bands)'
              : 'Fixed Range Volume Profile (Start)';

    return (
      <g
        data-testid="vp-cursor-guideline-layer"
        style={{ pointerEvents: 'none', userSelect: 'none' }}
      >
        {/* Full-height vertical guideline at mouse cursor bar */}
        <line
          data-testid="vp-cursor-guideline"
          x1={cursorX}
          y1={0}
          x2={cursorX}
          y2={h}
          stroke={themeColor}
          strokeWidth={1.5}
          strokeDasharray="4 4"
          opacity={0.9}
        />

        {/* Anchor circle/pin at cursor point */}
        <circle
          cx={cursorX}
          cy={safeY}
          r={5.5}
          fill="#FFFFFF"
          stroke={themeColor}
          strokeWidth={2}
        />
        <circle
          cx={cursorX}
          cy={safeY}
          r={2}
          fill={themeColor}
        />

        {/* Floating tooltip tag near cursor */}
        <g transform={`translate(${Math.min(cursorX + 12, Math.max(10, w - 210))}, ${Math.max(14, Math.min(safeY - 14, h - 30))})`}>
          <rect
            x={0}
            y={0}
            width={isAnchorTool ? 160 : 204}
            height={22}
            rx={4}
            fill={isDark ? '#1E222D' : '#FFFFFF'}
            stroke={themeColor}
            strokeWidth={1}
            filter="drop-shadow(0 2px 6px rgba(0,0,0,0.35))"
          />
          <text
            x={8}
            y={15}
            fill={isDark ? '#E0E3EB' : '#131722'}
            fontSize={11}
            fontWeight={600}
            fontFamily="var(--font-ui)"
          >
            {toolTitle}
          </text>
        </g>

        {/* Bottom Time Axis badge */}
        <rect
          x={cursorX - 44}
          y={h - 22}
          width={88}
          height={20}
          rx={3}
          fill={themeColor}
        />
        <text
          x={cursorX}
          y={h - 11}
          fill="#FFFFFF"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={10.5}
          fontWeight={600}
          fontFamily="var(--font-ui)"
        >
          {dateLabel}
        </text>

        {/* Right Price Axis badge */}
        {cursorY !== null && Number.isFinite(cursorY) && (
          <g>
            <rect
              x={w - 74}
              y={cursorY - 10}
              width={70}
              height={20}
              rx={3}
              fill={themeColor}
            />
            <text
              x={w - 39}
              y={cursorY}
              fill="#FFFFFF"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={11}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {priceLabel}
            </text>
          </g>
        )}
      </g>
    );
}

export function renderReplayCutGuideline(ctx: DrawingOverlayContext): React.ReactNode {
  const {
    controllerRef,
    plotBounds,
    hoverPoint,
    isReplaySelecting,
  } = ctx;
    if (!isReplaySelecting || !hoverPoint) return null;
    const controller = controllerRef.current;
    if (!controller) return null;

    const rawX = controller.timeToCoordinate(hoverPoint.timeSec);
    const cursorX =
      rawX !== null && Number.isFinite(rawX) ? rawX : plotBounds.width > 0 ? plotBounds.width * 0.5 : 100;
    const h = plotBounds.height || 600;

    const d = new Date(hoverPoint.timeSec * 1000);
    const dateLabel = `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })}`;
    const badgeText = `✂️ Click to replay from: ${dateLabel}`;
    const badgeW = 230;
    const badgeH = 26;
    const badgeX = Math.max(10, Math.min((plotBounds.width || 800) - badgeW - 10, cursorX - badgeW / 2));
    const badgeY = 42;

    return (
      <g data-testid="replay-cut-guideline-layer" style={{ pointerEvents: 'none', userSelect: 'none' }}>
        <line
          data-testid="replay-cut-guideline"
          x1={cursorX}
          y1={0}
          x2={cursorX}
          y2={h}
          stroke="#2962ff"
          strokeWidth={1.5}
          strokeDasharray="4 3"
        />
        <rect
          x={badgeX}
          y={badgeY}
          width={badgeW}
          height={badgeH}
          rx={4}
          fill="#1e222d"
          stroke="#2962ff"
          strokeWidth={1.5}
        />
        <text
          x={badgeX + badgeW / 2}
          y={badgeY + 17}
          fill="#ffffff"
          fontSize={11}
          fontWeight={600}
          textAnchor="middle"
        >
          {badgeText}
        </text>
      </g>
    );
}
