import React from 'react';
import { computeVolumeProfile, type VolumeProfileResult } from '../../../chart-engine/volume-profile';
import type { DrawingRenderInput, DrawingRenderContext, DrawingRenderFrame } from './drawingRenderTypes';

export function renderVolumeProfileDrawing(
  drawing: DrawingRenderInput,
  isDraft: boolean,
  ctx: DrawingRenderContext,
  frame: DrawingRenderFrame,
): React.ReactNode {
  const {
    drawingsLocked,
    appTheme,
    activeInstrument,
    candles,
    effectivePrecision,
    frvpSettings,
    avpSettings,
    avpProfileCacheRef,
    frvpProfileCacheRef,
    footprintCandlesMapRef,
  } = ctx;
  const {
    controller,
    w,
    h,
    p0,
    isSelected,
    showHandles,
    selectHandlers,
    renderHandle,
    groupCursor,
  } = frame;

    if (drawing.tool === 'avp') {
      if (avpSettings.hidden) {
        return null;
      }
      const formatAxisDate = (sec: number) => {
        const d = new Date(sec * 1000);
        const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
        const day = String(d.getUTCDate()).padStart(2, '0');
        const month = d.toLocaleDateString('en-US', { month: 'short' });
        const yr = String(d.getUTCFullYear()).slice(-2);
        return `${dayName} ${day} ${month} '${yr}`;
      };

      const isDark = appTheme !== 'light';
      const t0 = drawing.points[0].timeSec;
      const pr0 = drawing.points[0].price;

      // Always pull active candles from controller if available so live ticks are included
      const chartCandles = controller.getValidCandles();
      const candleList = chartCandles.length > 0 ? chartCandles : candles;

      // Binary-search anchor candle index (O(log N) instead of O(N) findIndex + unconditional slice)
      let anchorIdx = 0;
      if (candleList.length > 0) {
        let lo = 0;
        let hi = candleList.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (Math.floor(candleList[mid].openTimeMs / 1000) < t0) lo = mid + 1;
          else hi = mid;
        }
        anchorIdx = lo >= candleList.length ? candleList.length - 1 : lo;
        if (anchorIdx > 0) {
          const tPrev = Math.floor(candleList[anchorIdx - 1].openTimeMs / 1000);
          const tNext = Math.floor(candleList[anchorIdx].openTimeMs / 1000);
          if (Math.abs(t0 - tPrev) < Math.abs(t0 - tNext)) {
            anchorIdx = anchorIdx - 1;
          }
        }
      }

      const avpCount = Math.max(0, candleList.length - anchorIdx);
      const latestCandle = candleList.length > 0 ? candleList[candleList.length - 1] : undefined;
      const lastCandleX = latestCandle
        ? (controller.timeToCoordinate(Math.floor(latestCandle.openTimeMs / 1000)) ?? w)
        : w;

      const anchorX = controller.timeToCoordinate(t0) ?? p0.x;
      const minX = Math.min(anchorX, lastCandleX);
      const maxX = Math.max(anchorX, lastCandleX);

      // Compute volume profile for this anchored range with deterministic caching
      const avpSmoothing = avpSettings.smoothingStrength ?? 3;
      const avpInstitutional = avpSettings.institutionalMode !== false;
      const avpShowHvnLvn = avpSettings.showHvnLvn !== false;
      const avpHvnZ = avpSettings.hvnZThreshold ?? 0.95;
      const avpLvnZ = avpSettings.lvnZThreshold ?? -0.55;
      const avpFpSize = footprintCandlesMapRef.current.size;
      const avpKey = `${drawing.id}:${activeInstrument?.id ?? ''}:${t0}:${anchorIdx}:${avpCount}:${latestCandle?.openTimeMs}:${latestCandle?.close}:${latestCandle?.volume}:${avpFpSize}:${avpSettings.rowSize}:${avpSettings.rowsLayout}:${avpSettings.valueAreaPercent}:${avpSettings.volumeMode}:${avpSmoothing}:${avpHvnZ}:${avpLvnZ}:${effectivePrecision}:${activeInstrument?.pipSize}`;
      const cached = avpProfileCacheRef.current.get(drawing.id);
      let profileRes: VolumeProfileResult | null = null;
      let pHigh = pr0;
      let pLow = pr0;

      if (cached && cached.key === avpKey) {
        profileRes = cached.result;
        pHigh = cached.pHigh;
        pLow = cached.pLow;
      } else {
        const profileCandles = candleList.slice(anchorIdx);
        if (profileCandles.length > 0) {
          pHigh = profileCandles[0].high;
          pLow = profileCandles[0].low;
          for (let i = 1; i < profileCandles.length; i++) {
            if (profileCandles[i].high > pHigh) pHigh = profileCandles[i].high;
            if (profileCandles[i].low < pLow) pLow = profileCandles[i].low;
          }
        }
        profileRes =
          profileCandles.length > 0
            ? computeVolumeProfile(profileCandles, {
                provider: activeInstrument?.dataProvider,
                productType: activeInstrument?.productType,
                pipSize: activeInstrument?.pipSize,
                pricePrecision: effectivePrecision,
                rowsLayout: avpSettings.rowsLayout,
                rowSize: avpSettings.rowSize,
                volumeMode: avpSettings.volumeMode,
                valueAreaPercent: avpSettings.valueAreaPercent,
                smoothingStrength: avpSmoothing,
                hvnZThreshold: avpHvnZ,
                lvnZThreshold: avpLvnZ,
                footprintCandlesMap: footprintCandlesMapRef.current,
              })
            : null;
        if (profileRes) {
          if (avpProfileCacheRef.current.size >= 16 && !avpProfileCacheRef.current.has(drawing.id)) {
            const oldest = avpProfileCacheRef.current.keys().next().value;
            if (oldest !== undefined) avpProfileCacheRef.current.delete(oldest);
          }
          avpProfileCacheRef.current.set(drawing.id, { key: avpKey, result: profileRes, pHigh, pLow });
        }
      }

      const yHigh = controller.priceToCoordinate(pHigh);
      const yLow = controller.priceToCoordinate(pLow);
      const minY = yHigh !== null && yLow !== null ? Math.min(yHigh, yLow) : Math.min(p0.y - 50, p0.y);
      const maxY = yHigh !== null && yLow !== null ? Math.max(yHigh, yLow) : Math.max(p0.y + 50, p0.y);

      const spanX = Math.max(20, maxX - minX);
      const rectW = avpSettings.extendRight ? Math.max(spanX, w - minX) : spanX;
      const rectH = Math.max(4, maxY - minY);

      // If the anchor candle is offscreen in the future (scrolled back into history), hide profile
      if (minX > w + 40 || (maxX < -20 && !avpSettings.extendRight)) {
        return null;
      }

      const showProfile = avpSettings.showVolumeProfile ?? true;
      const widthPct = Math.max(10, Math.min(100, avpSettings.widthPercent ?? 30));
      const maxBarW = Math.max(4, Math.min(rectW, rectW * (widthPct / 100)));
      const upColor = avpSettings.vaUpColor || avpSettings.upVolumeColor || '#00BCD4';
      const downColor = avpSettings.vaDownColor || avpSettings.downVolumeColor || '#E91E63';
      const outsideUpColor = avpSettings.upVolumeColor || '#00BCD4';
      const outsideDownColor = avpSettings.downVolumeColor || '#E91E63';
      const vaOpacity = avpSettings.valueAreaOpacity ?? 0.85;
      const outsideVaOpacity = avpSettings.outsideValueAreaOpacity ?? 0.45;

      const yPoc = profileRes ? controller.priceToCoordinate(profileRes.pocPrice) : null;
      const yVah = profileRes && avpSettings.showVah ? controller.priceToCoordinate(profileRes.vahPrice) : null;
      const yVal = profileRes && avpSettings.showVal ? controller.priceToCoordinate(profileRes.valPrice) : null;
      const pocEndX = avpSettings.extendRight ? w : (minX + rectW);
      const pocStroke =
        avpSettings.pocColor && avpSettings.pocColor !== '#131722' && avpSettings.pocColor !== '#E0E3EB'
          ? avpSettings.pocColor
          : '#FACC15';

      const showBg = avpSettings.showHistogramBox ?? false;
      const boxFill = showBg ? (avpSettings.histogramBoxColor || 'rgba(41, 98, 255, 0.05)') : 'transparent';
      const showBorder = avpSettings.showBoxBorder ?? false;
      const borderColor = avpSettings.boxBorderColor || '#2962FF';

      const dateLabel0 = formatAxisDate(t0);
      const priceLabel0 = pr0.toFixed(effectivePrecision);
      const isRightPlacement = avpSettings.placement === 'right';

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Clickable hit area over the histogram box so clicks on candles still pan chart */}
          <rect
            data-testid={`avp-hit-area-${drawing.id}`}
            x={isRightPlacement ? (minX + rectW) - maxBarW : minX}
            y={minY}
            width={maxBarW}
            height={rectH}
            fill="rgba(0, 0, 0, 0.001)"
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Anchor Vertical Line Guide & wide selection trigger */}
          <line
            x1={p0.x}
            y1={minY}
            x2={p0.x}
            y2={maxY}
            stroke="transparent"
            strokeWidth={12}
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Shaded bounded box & border */}
          <rect
            data-testid={`avp-box-${drawing.id}`}
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill={boxFill}
            stroke={showBorder ? borderColor : 'none'}
            strokeWidth={showBorder ? (isSelected ? 1.5 : 1) : 0}
            strokeOpacity={showBorder ? (isSelected ? 0.75 : 0.3) : 0}
            strokeDasharray={isSelected ? undefined : '3 3'}
            style={{ pointerEvents: 'none' }}
          />

          {/* Anchor Vertical Line Guide */}
          <line
            x1={anchorX}
            y1={minY}
            x2={anchorX}
            y2={maxY}
            stroke={isSelected ? '#2962FF' : (isDark ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.25)')}
            strokeWidth={1}
            strokeDasharray="2 2"
          />

          {/* Volume Profile histogram bars */}
          {showProfile && profileRes && profileRes.rows.length > 0 && (
            <g data-testid={`avp-bars-${drawing.id}`}>
              {profileRes.rows.map((row, idx) => {
                const yCenter = controller.priceToCoordinate(row.price);
                if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) return null;

                const halfStep = profileRes.priceStep * 0.5;
                const yTop = controller.priceToCoordinate(row.price + halfStep) ?? yCenter - 2;
                const yBot = controller.priceToCoordinate(row.price - halfStep) ?? yCenter + 2;
                const bTop = Math.min(yTop, yBot);
                const bH = Math.max(1, Math.abs(yBot - yTop) - 0.5);

                const useSmoothed = avpInstitutional && avpSmoothing > 0 && profileRes.maxSmoothedVolume > 0;
                const effVol = useSmoothed ? row.smoothedVolume : row.totalVolume;
                const barDenom = useSmoothed ? profileRes.maxSmoothedVolume : profileRes.maxRowVolume;
                const barW = Math.max(1, (effVol / barDenom) * maxBarW);
                const buyFrac = row.totalVolume > 0 ? row.buyVolume / row.totalVolume : 0.5;
                const buyW = barW * buyFrac;
                const sellW = barW - buyW;

                let fillAlpha = row.inValueArea ? vaOpacity : outsideVaOpacity;
                if (avpInstitutional) {
                  if (row.nodeType === 'hvn' || row.isPoc) {
                    fillAlpha = Math.min(0.95, fillAlpha * 1.25);
                  } else if (row.nodeType === 'lvn') {
                    fillAlpha = Math.min(fillAlpha, 0.16);
                  } else if (!row.inValueArea && row.zScore < 0.35) {
                    fillAlpha = Math.min(fillAlpha, 0.12);
                  }
                }
                const rowUpCol = row.inValueArea ? upColor : outsideUpColor;
                const rowDnCol = row.inValueArea ? downColor : outsideDownColor;

                const isRight = avpSettings.placement === 'right';
                const avpVolMode = avpSettings.volumeMode ?? 'up_down';
                if (avpVolMode === 'total') {
                  const startX = isRight ? (minX + rectW) - barW : minX;
                  return (
                    <rect
                      key={`avp-row-${drawing.id}-${idx}`}
                      x={startX}
                      y={bTop}
                      width={barW}
                      height={bH}
                      fill={rowUpCol}
                      fillOpacity={fillAlpha}
                    />
                  );
                }
                if (avpVolMode === 'delta') {
                  const rowDelta = row.buyVolume - row.sellVolume;
                  const deltaW = Math.max(1, (Math.abs(rowDelta) / Math.max(1e-9, profileRes.maxRowVolume)) * maxBarW);
                  const startX = isRight ? (minX + rectW) - deltaW : minX;
                  return (
                    <rect
                      key={`avp-row-${drawing.id}-${idx}`}
                      x={startX}
                      y={bTop}
                      width={deltaW}
                      height={bH}
                      fill={rowDelta >= 0 ? rowUpCol : rowDnCol}
                      fillOpacity={fillAlpha}
                    />
                  );
                }
                const startX = isRight ? (minX + rectW) - barW : minX;
                return (
                  <g key={`avp-row-${drawing.id}-${idx}`}>
                    <rect
                      x={startX}
                      y={bTop}
                      width={buyW}
                      height={bH}
                      fill={rowUpCol}
                      fillOpacity={fillAlpha}
                    />
                    <rect
                      x={startX + buyW}
                      y={bTop}
                      width={sellW}
                      height={bH}
                      fill={rowDnCol}
                      fillOpacity={fillAlpha * 0.95}
                    />
                  </g>
                );
              })}
            </g>
          )}

          {/* Point of Control (POC) Line */}
          {profileRes && (avpSettings.showPoc ?? true) && yPoc !== null && yPoc >= minY - 2 && yPoc <= maxY + 2 && (
            <g data-testid={`avp-poc-${drawing.id}`}>
              <line
                x1={minX}
                y1={yPoc}
                x2={pocEndX}
                y2={yPoc}
                stroke={pocStroke}
                strokeWidth={1.85}
                strokeDasharray={
                  avpSettings.pocLineStyle === 'dashed'
                    ? '4 4'
                    : avpSettings.pocLineStyle === 'dotted'
                      ? '2 2'
                      : undefined
                }
              />
              <line x1={minX} y1={yPoc} x2={pocEndX} y2={yPoc} stroke="transparent" strokeWidth={10} />
            </g>
          )}

          {/* Institutional HVN (Acceptance) & LVN (Rejection) Lines for AVP */}
          {profileRes && avpShowHvnLvn && (
            <g data-testid={`avp-hvn-lvn-${drawing.id}`} style={{ pointerEvents: 'none' }}>
              {profileRes.hvnNodes.map((node, ni) => {
                if (Math.abs(node.price - profileRes.pocPrice) <= profileRes.priceStep * 1.25) return null;
                const yn = controller.priceToCoordinate(node.price);
                if (yn === null || yn < minY || yn > maxY) return null;
                return (
                  <g key={`avp-hvn-${ni}`}>
                    <line x1={minX} y1={yn} x2={pocEndX} y2={yn} stroke="rgba(16, 185, 129, 0.72)" strokeWidth={1.1} strokeDasharray="3 3" />
                    {avpSettings.showLabels && (
                      <text x={minX + 4} y={yn - 3} fill="#10B981" fontSize={9.5} fontWeight={600}>
                        HVN {node.price.toFixed(effectivePrecision)}
                      </text>
                    )}
                  </g>
                );
              })}
              {profileRes.lvnNodes.map((node, ni) => {
                const yn = controller.priceToCoordinate(node.price);
                if (yn === null || yn < minY || yn > maxY) return null;
                const histLeft = isRightPlacement ? (minX + rectW) - maxBarW : minX;
                return (
                  <g key={`avp-lvn-${ni}`}>
                    <line x1={histLeft} y1={yn} x2={histLeft + maxBarW} y2={yn} stroke="rgba(244, 114, 182, 0.65)" strokeWidth={1} strokeDasharray="2 4" />
                    {avpSettings.showLabels && (
                      <text x={histLeft + 4} y={yn - 3} fill="#F472B6" fontSize={9.5} fontWeight={600}>
                        LVN {node.price.toFixed(effectivePrecision)}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* Value Area High (VAH) Line */}
          {profileRes && avpSettings.showVah && yVah !== null && yVah >= minY - 2 && yVah <= maxY + 2 && (
            <line
              data-testid={`avp-vah-${drawing.id}`}
              x1={minX}
              y1={yVah}
              x2={pocEndX}
              y2={yVah}
              stroke={avpSettings.vahColor || '#38BDF8'}
              strokeWidth={1.25}
              strokeDasharray="4 4"
            />
          )}

          {/* Value Area Low (VAL) Line */}
          {profileRes && avpSettings.showVal && yVal !== null && yVal >= minY - 2 && yVal <= maxY + 2 && (
            <line
              data-testid={`avp-val-${drawing.id}`}
              x1={minX}
              y1={yVal}
              x2={pocEndX}
              y2={yVal}
              stroke={avpSettings.valColor || '#38BDF8'}
              strokeWidth={1.25}
              strokeDasharray="4 4"
            />
          )}

          {/* Axis Badges (Time axis & Price axis) when selected */}
          {isSelected && (
            <g data-testid={`avp-axis-badges-${drawing.id}`}>
              {/* Anchor time badge on bottom axis */}
              <rect
                x={p0.x - 48}
                y={h - 22}
                width={96}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={p0.x}
                y={h - 11}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {dateLabel0}
              </text>

              {/* Anchor price badge on right axis */}
              <rect
                x={w - 74}
                y={p0.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={w - 39}
                y={p0.y}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {priceLabel0}
              </text>
            </g>
          )}

          {/* Anchor Handle: 1 point anchor handle matching TradingView */}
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
      if (x1 !== null && Number.isFinite(x1)) {
        p1 = { x: x1, y: y1 ?? 0 };
      }
    }
    if (!p1) return null;

    if (drawing.tool === 'frvp') {
      const formatAxisDate = (sec: number) => {
        const d = new Date(sec * 1000);
        const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
        const day = String(d.getUTCDate()).padStart(2, '0');
        const month = d.toLocaleDateString('en-US', { month: 'short' });
        const yr = String(d.getUTCFullYear()).slice(-2);
        return `${dayName} ${day} ${month} '${yr}`;
      };

      const isDark = appTheme !== 'light';
      const guideLineColor = isDark ? 'rgba(224, 227, 235, 0.65)' : 'rgba(19, 23, 34, 0.65)';
      const cursorBadgeBg = isDark ? '#1E222D' : '#131722';

      if (isDraft) {
        return (
          <g key={drawing.id} data-testid={`frvp-draft-${drawing.id}`}>
            {/* Soft blue highlight span between the two points on the bottom time axis */}
            <rect
              x={Math.min(p0.x, p1.x)}
              y={h - 22}
              width={Math.max(2, Math.abs(p1.x - p0.x))}
              height={20}
              fill="#2962FF"
              fillOpacity={0.2}
            />

            {/* Vertical full-height guide line at Point 1 */}
            <line
              x1={p0.x}
              y1={0}
              x2={p0.x}
              y2={h}
              stroke={guideLineColor}
              strokeWidth={1}
            />

            {/* Vertical full-height guide line at cursor Point 2 */}
            <line
              x1={p1.x}
              y1={0}
              x2={p1.x}
              y2={h}
              stroke={guideLineColor}
              strokeWidth={1}
            />

            {/* Horizontal dashed guide line from Point 1 price across to cursor X */}
            <line
              x1={p0.x}
              y1={p0.y}
              x2={p1.x}
              y2={p0.y}
              stroke={guideLineColor}
              strokeWidth={1}
              strokeDasharray="3 3"
            />

            {/* Connecting line between Point 1 and cursor Point 2 */}
            <line
              x1={p0.x}
              y1={p0.y}
              x2={p1.x}
              y2={p1.y}
              stroke={guideLineColor}
              strokeWidth={1}
              data-testid="frvp-draft-line"
            />

            {/* Point 1 date badge on bottom time axis (Solid blue anchor) */}
            <rect
              x={p0.x - 48}
              y={h - 22}
              width={96}
              height={20}
              rx={3}
              fill="#2962FF"
            />
            <text
              x={p0.x}
              y={h - 11}
              fill="#FFFFFF"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={10.5}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {formatAxisDate(drawing.points[0].timeSec)}
            </text>

            {/* Point 1 price badge on right axis (Solid blue anchor) */}
            <rect
              x={w - 74}
              y={p0.y - 10}
              width={70}
              height={20}
              rx={3}
              fill="#2962FF"
            />
            <text
              x={w - 39}
              y={p0.y}
              fill="#FFFFFF"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={11}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {drawing.points[0].price.toFixed(effectivePrecision)}
            </text>

            {/* Point 2 date badge on bottom time axis (following cursor) */}
            <rect
              x={p1.x - 48}
              y={h - 22}
              width={96}
              height={20}
              rx={3}
              fill={cursorBadgeBg}
            />
            <text
              x={p1.x}
              y={h - 11}
              fill="#FFFFFF"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={10.5}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {formatAxisDate(pt1.timeSec)}
            </text>

            {/* Point 2 price badge on right axis (following cursor) */}
            <rect
              x={w - 74}
              y={p1.y - 10}
              width={70}
              height={20}
              rx={3}
              fill={cursorBadgeBg}
            />
            <text
              x={w - 39}
              y={p1.y}
              fill="#FFFFFF"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={11}
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              {pt1.price.toFixed(effectivePrecision)}
            </text>

            {/* Hollow circular handles at both anchor points with blue border */}
            <circle cx={p0.x} cy={p0.y} r={5.5} fill="#FFFFFF" stroke="#2962FF" strokeWidth={2} />
            <circle cx={p1.x} cy={p1.y} r={5.5} fill="#FFFFFF" stroke="#2962FF" strokeWidth={2} />
          </g>
        );
      }

      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);

      const t0 = drawing.points[0].timeSec;
      const t1 = pt1.timeSec;
      const minT = Math.min(t0, t1);
      const maxT = Math.max(t0, t1);

      const pr0 = drawing.points[0].price;
      const pr1 = pt1.price;

      // Binary-search candles in time range [minT, maxT] (O(log N) instead of O(N) filter every frame)
      let frvpStartIdx = 0;
      let frvpEndIdx = -1;
      if (candles.length > 0) {
        let lo = 0;
        let hi = candles.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (Math.floor(candles[mid].openTimeMs / 1000) < minT) lo = mid + 1;
          else hi = mid;
        }
        frvpStartIdx = lo;
        lo = frvpStartIdx;
        hi = candles.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (Math.floor(candles[mid].openTimeMs / 1000) <= maxT) lo = mid + 1;
          else hi = mid;
        }
        frvpEndIdx = lo - 1;
      }
      const rangeCount = frvpEndIdx >= frvpStartIdx ? frvpEndIdx - frvpStartIdx + 1 : 0;
      const lastRangeCandle = rangeCount > 0 ? candles[frvpEndIdx] : undefined;

      // Compute volume profile for this range with deterministic caching (includes live last bar close/vol)
      const frvpSmoothing = frvpSettings.smoothingStrength ?? 3;
      const frvpInstitutional = frvpSettings.institutionalMode !== false;
      const frvpShowHvnLvn = frvpSettings.showHvnLvn !== false;
      const frvpHvnZ = frvpSettings.hvnZThreshold ?? 0.95;
      const frvpLvnZ = frvpSettings.lvnZThreshold ?? -0.55;
      const frvpFpSize = footprintCandlesMapRef.current.size;
      const frvpKey = `${drawing.id}:${minT}:${maxT}:${rangeCount}:${lastRangeCandle?.openTimeMs}:${lastRangeCandle?.close}:${lastRangeCandle?.volume}:${frvpFpSize}:${frvpSettings.rowSize}:${frvpSettings.rowsLayout}:${frvpSettings.valueAreaPercent}:${frvpSettings.volumeMode}:${frvpSmoothing}:${frvpHvnZ}:${frvpLvnZ}:${effectivePrecision}:${activeInstrument?.pipSize}`;
      const cached = frvpProfileCacheRef.current.get(drawing.id);
      let profileRes: VolumeProfileResult | null = null;
      let pHigh = Math.max(pr0, pr1);
      let pLow = Math.min(pr0, pr1);

      if (cached && cached.key === frvpKey) {
        profileRes = cached.result;
        pHigh = cached.pHigh;
        pLow = cached.pLow;
      } else {
        const rangeCandles = rangeCount > 0 ? candles.slice(frvpStartIdx, frvpEndIdx + 1) : [];
        if (rangeCandles.length > 0) {
          pHigh = Math.max(pHigh, rangeCandles[0].high);
          pLow = Math.min(pLow, rangeCandles[0].low);
          for (let i = 1; i < rangeCandles.length; i++) {
            if (rangeCandles[i].high > pHigh) pHigh = rangeCandles[i].high;
            if (rangeCandles[i].low < pLow) pLow = rangeCandles[i].low;
          }
        }
        profileRes =
          rangeCandles.length > 0
            ? computeVolumeProfile(rangeCandles, {
                provider: activeInstrument?.dataProvider,
                productType: activeInstrument?.productType,
                pipSize: activeInstrument?.pipSize,
                pricePrecision: effectivePrecision,
                rowsLayout: frvpSettings.rowsLayout,
                rowSize: frvpSettings.rowSize,
                volumeMode: frvpSettings.volumeMode,
                valueAreaPercent: frvpSettings.valueAreaPercent,
                smoothingStrength: frvpSmoothing,
                hvnZThreshold: frvpHvnZ,
                lvnZThreshold: frvpLvnZ,
                footprintCandlesMap: footprintCandlesMapRef.current,
              })
            : null;
        if (profileRes) {
          frvpProfileCacheRef.current.set(drawing.id, { key: frvpKey, result: profileRes, pHigh, pLow });
        }
      }

      const yHigh = controller.priceToCoordinate(pHigh);
      const yLow = controller.priceToCoordinate(pLow);
      const boxMinY = yHigh !== null && yLow !== null ? Math.min(yHigh, yLow) : Math.min(p0.y, p1.y);
      const boxMaxY = yHigh !== null && yLow !== null ? Math.max(yHigh, yLow) : Math.max(p0.y, p1.y);
      const minY = boxMinY;
      const maxY = boxMaxY;
      const rectW = Math.max(4, maxX - minX);
      const rectH = Math.max(4, maxY - minY);

      // Check if FRVP POC is an untested Naked POC (nPOC) — no candle strictly after the FRVP range touched or gapped through it
      const frvpShowNakedPoc = frvpSettings.showNakedPoc !== false;
      let frvpIsNakedPoc = false;
      if (frvpShowNakedPoc && profileRes && frvpEndIdx >= 0 && frvpEndIdx < candles.length - 1) {
        const pocP = profileRes.pocPrice;
        let mitigated = false;
        let prevClose = candles[frvpEndIdx].close;
        for (let i = frvpEndIdx + 1; i < candles.length; i++) {
          const c = candles[i];
          const touched = c.low <= pocP && c.high >= pocP;
          const gappedThrough =
            (prevClose < pocP && c.low > pocP) ||
            (prevClose > pocP && c.high < pocP);
          if (touched || gappedThrough) {
            mitigated = true;
            break;
          }
          prevClose = c.close;
        }
        frvpIsNakedPoc = !mitigated;
      }

      // If the fixed range is completely offscreen, hide profile (unless extending right or showing an active nPOC ray)
      if (minX > w + 40 || (maxX < -20 && !frvpSettings.extendRight && !frvpIsNakedPoc)) {
        return null;
      }

      const showProfile = frvpSettings.showVolumeProfile ?? true;
      const widthPct = Math.max(10, Math.min(100, frvpSettings.widthPercent ?? 30));
      const maxBarW = Math.max(4, Math.min(rectW, rectW * (widthPct / 100)));
      const upColor = frvpSettings.vaUpColor || frvpSettings.upVolumeColor || '#00BCD4';
      const downColor = frvpSettings.vaDownColor || frvpSettings.downVolumeColor || '#E91E63';
      const outsideUpColor = frvpSettings.upVolumeColor || '#00BCD4';
      const outsideDownColor = frvpSettings.downVolumeColor || '#E91E63';
      const vaOpacity = frvpSettings.valueAreaOpacity ?? 0.85;
      const outsideVaOpacity = frvpSettings.outsideValueAreaOpacity ?? 0.45;

      const yPoc = profileRes ? controller.priceToCoordinate(profileRes.pocPrice) : null;
      const yVah = profileRes && frvpSettings.showVah ? controller.priceToCoordinate(profileRes.vahPrice) : null;
      const yVal = profileRes && frvpSettings.showVal ? controller.priceToCoordinate(profileRes.valPrice) : null;
      const pocEndX = frvpSettings.extendRight ? w : maxX;
      const pocStroke =
        frvpSettings.pocColor && frvpSettings.pocColor !== '#131722' && frvpSettings.pocColor !== '#E0E3EB'
          ? frvpSettings.pocColor
          : '#FACC15';

      const showBg = frvpSettings.showHistogramBox ?? false;
      const boxFill = showBg ? (frvpSettings.histogramBoxColor || 'rgba(41, 98, 255, 0.05)') : 'transparent';
      const showBorder = frvpSettings.showBoxBorder ?? false;
      const borderColor = frvpSettings.boxBorderColor || '#2962FF';

      const dateLabel0 = formatAxisDate(t0);
      const dateLabel1 = formatAxisDate(t1);
      const priceLabel0 = pr0.toFixed(effectivePrecision);
      const priceLabel1 = pr1.toFixed(effectivePrecision);

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Full transparent hit area over the entire bounded box so clicks ANYWHERE move the profile */}
          <rect
            data-testid={`frvp-hit-area-${drawing.id}`}
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill="rgba(0, 0, 0, 0.001)"
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Shaded bounded box & border */}
          <rect
            data-testid={`frvp-box-${drawing.id}`}
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill={boxFill}
            stroke={showBorder ? borderColor : 'none'}
            strokeWidth={showBorder ? (isSelected ? 1.5 : 1) : 0}
            strokeOpacity={showBorder ? (isSelected ? 0.75 : 0.3) : 0}
            strokeDasharray={isSelected ? undefined : '3 3'}
            style={{ pointerEvents: 'none' }}
          />

          {/* Volume Profile histogram bars */}
          {showProfile && profileRes && profileRes.rows.length > 0 && (
            <g data-testid={`frvp-bars-${drawing.id}`}>
              {profileRes.rows.map((row, idx) => {
                const yCenter = controller.priceToCoordinate(row.price);
                if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) return null;

                const halfStep = profileRes.priceStep * 0.5;
                const yTop = controller.priceToCoordinate(row.price + halfStep) ?? yCenter - 2;
                const yBot = controller.priceToCoordinate(row.price - halfStep) ?? yCenter + 2;
                const bTop = Math.min(yTop, yBot);
                const bH = Math.max(1, Math.abs(yBot - yTop) - 0.5);

                const useSmoothed = frvpInstitutional && frvpSmoothing > 0 && profileRes.maxSmoothedVolume > 0;
                const effVol = useSmoothed ? row.smoothedVolume : row.totalVolume;
                const barDenom = useSmoothed ? profileRes.maxSmoothedVolume : profileRes.maxRowVolume;
                const barW = Math.max(1, (effVol / barDenom) * maxBarW);
                const buyFrac = row.totalVolume > 0 ? row.buyVolume / row.totalVolume : 0.5;
                const buyW = barW * buyFrac;
                const sellW = barW - buyW;

                let fillAlpha = row.inValueArea ? vaOpacity : outsideVaOpacity;
                if (frvpInstitutional) {
                  if (row.nodeType === 'hvn' || row.isPoc) {
                    fillAlpha = Math.min(0.95, fillAlpha * 1.25);
                  } else if (row.nodeType === 'lvn') {
                    fillAlpha = Math.min(fillAlpha, 0.16);
                  } else if (!row.inValueArea && row.zScore < 0.35) {
                    fillAlpha = Math.min(fillAlpha, 0.12);
                  }
                }
                const rowUpCol = row.inValueArea ? upColor : outsideUpColor;
                const rowDnCol = row.inValueArea ? downColor : outsideDownColor;

                const isRight = frvpSettings.placement === 'right';
                const frvpVolMode = frvpSettings.volumeMode ?? 'up_down';
                if (frvpVolMode === 'total') {
                  const startX = isRight ? maxX - barW : minX;
                  return (
                    <rect
                      key={`frvp-row-${drawing.id}-${idx}`}
                      x={startX}
                      y={bTop}
                      width={barW}
                      height={bH}
                      fill={rowUpCol}
                      fillOpacity={fillAlpha}
                    />
                  );
                }
                if (frvpVolMode === 'delta') {
                  const rowDelta = row.buyVolume - row.sellVolume;
                  const deltaW = Math.max(1, (Math.abs(rowDelta) / Math.max(1e-9, profileRes.maxRowVolume)) * maxBarW);
                  const startX = isRight ? maxX - deltaW : minX;
                  return (
                    <rect
                      key={`frvp-row-${drawing.id}-${idx}`}
                      x={startX}
                      y={bTop}
                      width={deltaW}
                      height={bH}
                      fill={rowDelta >= 0 ? rowUpCol : rowDnCol}
                      fillOpacity={fillAlpha}
                    />
                  );
                }
                const startX = isRight ? maxX - barW : minX;
                return (
                  <g key={`frvp-row-${drawing.id}-${idx}`}>
                    <rect
                      x={startX}
                      y={bTop}
                      width={buyW}
                      height={bH}
                      fill={rowUpCol}
                      fillOpacity={fillAlpha}
                    />
                    <rect
                      x={startX + buyW}
                      y={bTop}
                      width={sellW}
                      height={bH}
                      fill={rowDnCol}
                      fillOpacity={fillAlpha * 0.95}
                    />
                  </g>
                );
              })}
            </g>
          )}

          {/* Point of Control (POC) Line */}
          {profileRes && (frvpSettings.showPoc ?? true) && yPoc !== null && yPoc >= minY - 2 && yPoc <= maxY + 2 && (
            <g data-testid={`frvp-poc-${drawing.id}`}>
              <line
                x1={minX}
                y1={yPoc}
                x2={pocEndX}
                y2={yPoc}
                stroke={pocStroke}
                strokeWidth={1.85}
                strokeDasharray={
                  frvpSettings.pocLineStyle === 'dashed'
                    ? '4 4'
                    : frvpSettings.pocLineStyle === 'dotted'
                      ? '2 2'
                      : undefined
                }
              />
              <line x1={minX} y1={yPoc} x2={pocEndX} y2={yPoc} stroke="transparent" strokeWidth={10} />
            </g>
          )}

          {/* Naked POC (nPOC) Untested Ray for FRVP — extends right until price touches/mitigates it */}
          {profileRes && frvpIsNakedPoc && yPoc !== null && yPoc >= 4 && yPoc <= h - 4 && (
            <g data-testid={`frvp-npoc-${drawing.id}`} style={{ pointerEvents: 'none' }}>
              {Math.max(0, pocEndX) < w && (
                <line
                  x1={Math.max(0, pocEndX)}
                  y1={yPoc}
                  x2={w}
                  y2={yPoc}
                  stroke={pocStroke || '#FACC15'}
                  strokeOpacity={0.78}
                  strokeWidth={1.3}
                  strokeDasharray="5 4"
                />
              )}
              <text
                x={w - 6}
                y={yPoc - 4}
                fill={pocStroke || '#FACC15'}
                fontSize={9.5}
                fontWeight={700}
                textAnchor="end"
              >
                nPOC {profileRes.pocPrice.toFixed(effectivePrecision)}
              </text>
            </g>
          )}

          {/* Institutional HVN (Acceptance) & LVN (Rejection) Lines for FRVP */}
          {profileRes && frvpShowHvnLvn && (
            <g data-testid={`frvp-hvn-lvn-${drawing.id}`} style={{ pointerEvents: 'none' }}>
              {profileRes.hvnNodes.map((node, ni) => {
                if (Math.abs(node.price - profileRes.pocPrice) <= profileRes.priceStep * 1.25) return null;
                const yn = controller.priceToCoordinate(node.price);
                if (yn === null || yn < minY || yn > maxY) return null;
                return (
                  <g key={`frvp-hvn-${ni}`}>
                    <line x1={minX} y1={yn} x2={pocEndX} y2={yn} stroke="rgba(16, 185, 129, 0.72)" strokeWidth={1.1} strokeDasharray="3 3" />
                    {frvpSettings.showLabels && (
                      <text x={minX + 4} y={yn - 3} fill="#10B981" fontSize={9.5} fontWeight={600}>
                        HVN {node.price.toFixed(effectivePrecision)}
                      </text>
                    )}
                  </g>
                );
              })}
              {profileRes.lvnNodes.map((node, ni) => {
                const yn = controller.priceToCoordinate(node.price);
                if (yn === null || yn < minY || yn > maxY) return null;
                return (
                  <g key={`frvp-lvn-${ni}`}>
                    <line x1={minX} y1={yn} x2={minX + maxBarW} y2={yn} stroke="rgba(244, 114, 182, 0.65)" strokeWidth={1} strokeDasharray="2 4" />
                    {frvpSettings.showLabels && (
                      <text x={minX + 4} y={yn - 3} fill="#F472B6" fontSize={9.5} fontWeight={600}>
                        LVN {node.price.toFixed(effectivePrecision)}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* Value Area High (VAH) Line */}
          {profileRes && frvpSettings.showVah && yVah !== null && yVah >= minY - 2 && yVah <= maxY + 2 && (
            <line
              data-testid={`frvp-vah-${drawing.id}`}
              x1={minX}
              y1={yVah}
              x2={pocEndX}
              y2={yVah}
              stroke={frvpSettings.vahColor || '#38BDF8'}
              strokeWidth={1.25}
              strokeDasharray="4 4"
            />
          )}

          {/* Value Area Low (VAL) Line */}
          {profileRes && frvpSettings.showVal && yVal !== null && yVal >= minY - 2 && yVal <= maxY + 2 && (
            <line
              data-testid={`frvp-val-${drawing.id}`}
              x1={minX}
              y1={yVal}
              x2={pocEndX}
              y2={yVal}
              stroke={frvpSettings.valColor || '#38BDF8'}
              strokeWidth={1.25}
              strokeDasharray="4 4"
            />
          )}

          {/* Axis Badges (Time axis & Price axis) when selected */}
          {isSelected && (
            <g data-testid={`frvp-axis-badges-${drawing.id}`}>
              {/* Highlight span between the two date badges on bottom time axis */}
              <rect
                x={minX}
                y={h - 22}
                width={rectW}
                height={20}
                fill="#2962FF"
                fillOpacity={0.2}
              />

              {/* Anchor 0 time badge on bottom axis */}
              <rect
                x={p0.x - 48}
                y={h - 22}
                width={96}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={p0.x}
                y={h - 11}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {dateLabel0}
              </text>

              {/* Anchor 1 time badge on bottom axis */}
              <rect
                x={p1.x - 48}
                y={h - 22}
                width={96}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={p1.x}
                y={h - 11}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10.5}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {dateLabel1}
              </text>

              {/* Anchor 0 price badge on right axis */}
              <rect
                x={w - 74}
                y={p0.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={w - 39}
                y={p0.y}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {priceLabel0}
              </text>

              {/* Anchor 1 price badge on right axis */}
              <rect
                x={w - 74}
                y={p1.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#2962FF"
              />
              <text
                x={w - 39}
                y={p1.y}
                fill="#FFFFFF"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontWeight={600}
                fontFamily="var(--font-ui)"
              >
                {priceLabel1}
              </text>
            </g>
          )}

          {/* Anchor Handles: Clean 2-point corner handles matching TradingView */}
          {showHandles && (
            <>
              {renderHandle(p0, 0)}
              {renderHandle(p1, 1)}
            </>
          )}
        </g>
      );
    }


  return null;
}
