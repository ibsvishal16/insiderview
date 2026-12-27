import React from 'react';
import { getNominalTimeframeDurationSec } from '../../../utils/timeframe';
import {
  computeDeltaProfileFromFootprintCandles,
  formatDeltaProfileVolume,
  type DeltaProfileResult,
} from '../../../chart-engine/delta-profile';
import type { DrawingRenderInput, DrawingRenderContext, DrawingRenderFrame } from './drawingRenderTypes';

export function renderDeltaProfileDrawing(
  drawing: DrawingRenderInput,
  isDraft: boolean,
  ctx: DrawingRenderContext,
  frame: DrawingRenderFrame,
): React.ReactNode {
  const {
    drawingsLocked,
    activeTimeframe,
    appTheme,
    activeInstrument,
    candles,
    effectivePrecision,
    adpSettings,
    frdpSettings,
    adpProfileCacheRef,
    frdpProfileCacheRef,
    intrabar1mCacheRef,
    footprintCandlesSortedRef,
    footprintCandlesMapRef,
    openDeltaProfileSettingsModal,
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

    if (drawing.tool === 'adp') {
      if (adpSettings.hidden) {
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

      const chartCandles = controller.getValidCandles();
      const candleList = chartCandles.length > 0 ? chartCandles : candles;
      const candleCount = candleList.length;
      const latestCandle = candleCount > 0 ? candleList[candleCount - 1] : null;
      const latestCandleTime = latestCandle ? latestCandle.openTimeMs : 0;
      const fpCount = footprintCandlesMapRef.current.size;
      const instId = activeInstrument?.id ?? '';
      const pip = activeInstrument?.pipSize ?? 0.01;
      const adpCalcMode = adpSettings.calculationMode || 'auto';
      const adpRowLayout = adpSettings.rowLayout ?? 'auto_rows';
      const adpRowsCount = adpSettings.rowsCount ?? 48;
      const adpVaPct = adpSettings.valueAreaPercent ?? 70;
      const adpImbRatio = adpSettings.imbalanceRatio ?? 3.0;
      const adpZThresh = adpSettings.zScoreThreshold ?? 2.0;

      const cached1m = activeInstrument
        ? intrabar1mCacheRef.current.get(`${activeInstrument.id}:1m`)
        : undefined;
      const cached1mLen = cached1m?.length ?? 0;
      const liveFpCandle = latestCandleTime > 0 ? footprintCandlesMapRef.current.get(latestCandleTime) : undefined;
      const liveBarSig = `${latestCandle?.close ?? 0}:${latestCandle?.volume ?? 0}:${liveFpCandle?.totalVolume ?? 0}:${liveFpCandle?.levels?.length ?? 0}`;

      const adpKey = `${drawing.id}:${t0}:${adpSettings.ticksPerRow}:${adpRowLayout}:${adpRowsCount}:${adpVaPct}:${adpImbRatio}:${adpZThresh}:${adpCalcMode}:${instId}:${pip}:${effectivePrecision}:${candleCount}:${latestCandleTime}:${fpCount}:${cached1mLen}:${liveBarSig}`;
      const cached = adpProfileCacheRef.current.get(drawing.id);
      let deltaRes: DeltaProfileResult;
      let pHigh = pr0;
      let pLow = pr0;

      if (cached && cached.key === adpKey) {
        deltaRes = cached.result;
        pHigh = cached.pHigh;
        pLow = cached.pLow;
      } else {
        const sortedFp = footprintCandlesSortedRef.current;
        const canReuseSorted =
          sortedFp.length === fpCount &&
          (!liveFpCandle || sortedFp[sortedFp.length - 1] === liveFpCandle);
        const fpCandleList = canReuseSorted
          ? sortedFp
          : Array.from(footprintCandlesMapRef.current.values()).sort(
              (a, b) => a.candleOpenMs - b.candleOpenMs,
            );
        footprintCandlesSortedRef.current = fpCandleList;
        const lastVisibleCandle = candleList.length > 0 ? candleList[candleList.length - 1] : null;
        const maxAllowedFpOpenMs = lastVisibleCandle
          ? lastVisibleCandle.isComplete === false
            ? lastVisibleCandle.openTimeMs - 1
            : lastVisibleCandle.openTimeMs
          : Infinity;
        const maxAllowed1mOpenMs = lastVisibleCandle
          ? lastVisibleCandle.openTimeMs + Math.max(60, getNominalTimeframeDurationSec(activeTimeframe) ?? 60) * 1000 - 1
          : Infinity;
        const profileCandles = fpCandleList.filter(
          (c) => Math.floor(c.candleOpenMs / 1000) >= t0 && c.candleOpenMs <= maxAllowedFpOpenMs,
        );

        const isForexInst = activeInstrument?.productType === 'FOREX' || activeInstrument?.dataProvider === 'EXNESS_API';
        const prefer1m = adpCalcMode === 'intrabar_1m' || (adpCalcMode === 'auto' && isForexInst);
        const intrabarSlice =
          prefer1m && cached1m && cached1m.length > 0
            ? cached1m.filter(
                (c) => Math.floor(c.openTimeMs / 1000) >= t0 && c.openTimeMs <= maxAllowed1mOpenMs,
              )
            : [];
        const relevantOhlc =
          intrabarSlice.length > 0
            ? intrabarSlice
            : candleList.filter((c) => Math.floor(c.openTimeMs / 1000) >= t0);

        if (relevantOhlc.length > 0) {
          pHigh = relevantOhlc[0].high;
          pLow = relevantOhlc[0].low;
          for (let i = 1; i < relevantOhlc.length; i++) {
            if (relevantOhlc[i].high > pHigh) pHigh = relevantOhlc[i].high;
            if (relevantOhlc[i].low < pLow) pLow = relevantOhlc[i].low;
          }
        }

        deltaRes = computeDeltaProfileFromFootprintCandles(profileCandles, {
          ticksPerRow: adpSettings.ticksPerRow,
          rowLayout: adpRowLayout,
          rowsCount: adpRowsCount,
          valueAreaPercent: adpVaPct,
          imbalanceRatio: adpImbRatio,
          zScoreThreshold: adpZThresh,
          pricePrecision: effectivePrecision,
          tickSize: pip,
          provider: activeInstrument?.dataProvider,
          productType: activeInstrument?.productType,
          rangeCandles: relevantOhlc,
          calculationMode: adpCalcMode,
        });

        if (adpProfileCacheRef.current.size >= 16 && !adpProfileCacheRef.current.has(drawing.id)) {
          const oldest = adpProfileCacheRef.current.keys().next().value;
          if (oldest !== undefined) adpProfileCacheRef.current.delete(oldest);
        }
        adpProfileCacheRef.current.set(drawing.id, {
          key: adpKey,
          result: deltaRes,
          pHigh,
          pLow,
        });
      }

      const lastCandleX = latestCandle
        ? (controller.timeToCoordinate(Math.floor(latestCandle.openTimeMs / 1000)) ?? w)
        : w;

      const anchorX = controller.timeToCoordinate(t0) ?? p0.x;
      const minX = Math.min(anchorX, lastCandleX);
      const maxX = Math.max(anchorX, lastCandleX);

      const yHigh = controller.priceToCoordinate(pHigh);
      const yLow = controller.priceToCoordinate(pLow);
      const minY = yHigh !== null && yLow !== null ? Math.min(yHigh, yLow) : Math.min(p0.y - 50, p0.y);
      const maxY = yHigh !== null && yLow !== null ? Math.max(yHigh, yLow) : Math.max(p0.y + 50, p0.y);

      const rectH = Math.max(10, maxY - minY);
      const spanX = Math.max(40, maxX - minX);

      const widthPct = Math.max(10, Math.min(100, adpSettings.widthPercent ?? 30));
      const profileW = Math.max(50, Math.min(w * 0.45, w * (widthPct / 100)));

      // If the anchor candle is offscreen in the future (scrolled back into history), hide profile
      if (minX > w + 40 || (maxX < -profileW - 40 && !adpSettings.extendRight)) {
        return null;
      }

      const isLeftPlaced = adpSettings.placement === 'left';
      const profileLeftX = isLeftPlaced
        ? Math.min(minX, Math.max(8, w - 8 - profileW))
        : (adpSettings.extendRight ? w - 8 : spanX >= profileW ? maxX : minX + profileW) - profileW;
      const profileRightX = profileLeftX + profileW;
      const centerZeroX = profileLeftX + profileW / 2;
      const halfBarMaxW = Math.max(4, (profileW / 2) - 10);

      const posColor = adpSettings.positiveColor || '#22C55E';
      const negColor = adpSettings.negativeColor || '#EF4444';
      const profileOpacity = adpSettings.opacity ?? 0.85;

      const yPoc = deltaRes.statistics.deltaPocPrice > 0 ? controller.priceToCoordinate(deltaRes.statistics.deltaPocPrice) : null;
      const pocLineColor = adpSettings.pocColor || '#FACC15';
      const pocEndX = adpSettings.extendRight ? w : profileRightX;

      const dateLabel0 = formatAxisDate(t0);
      const priceLabel0 = pr0.toFixed(effectivePrecision);

      return (
        <g
          key={drawing.id}
          data-testid={`drawing-shape-${drawing.id}`}
          data-selected={isSelected ? 'true' : 'false'}
          {...selectHandlers}
          style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
        >
          {/* Clickable hit area over profile histogram (leaves chart candles free to pan) */}
          <rect
            data-testid={`adp-hit-area-${drawing.id}`}
            x={profileLeftX}
            y={minY}
            width={profileW}
            height={rectH}
            fill="rgba(0, 0, 0, 0.001)"
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Anchor Vertical Line Guide & wide click trigger */}
          <line
            x1={p0.x}
            y1={minY}
            x2={p0.x}
            y2={maxY}
            stroke="transparent"
            strokeWidth={12}
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />
          <line
            x1={p0.x}
            y1={minY}
            x2={p0.x}
            y2={maxY}
            stroke={isSelected ? '#22C55E' : (isDark ? 'rgba(34, 197, 94, 0.4)' : 'rgba(34, 197, 94, 0.5)')}
            strokeWidth={1.5}
            strokeDasharray="3 3"
          />

          {/* Standalone Delta Profile Background Box */}
          <rect
            data-testid={`adp-profile-bg-${drawing.id}`}
            x={profileLeftX}
            y={minY}
            width={profileW}
            height={rectH}
            fill={isDark ? 'rgba(15, 23, 42, 0.45)' : 'rgba(248, 250, 252, 0.65)'}
            stroke={isSelected ? '#22C55E' : (isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)')}
            strokeWidth={1}
            rx={4}
          />

          {/* Center Zero Axis Line: Negative to Left, Positive to Right */}
          <line
            data-testid={`adp-zero-axis-${drawing.id}`}
            x1={centerZeroX}
            y1={minY}
            x2={centerZeroX}
            y2={maxY}
            stroke={isDark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.35)'}
            strokeWidth={1}
            strokeDasharray="2 2"
          />

          {/* Header Axis Indicators (- Bid / + Ask) */}
          <text
            x={centerZeroX - 6}
            y={Math.max(12, minY - 6)}
            fill={negColor}
            fontSize={9.5}
            fontWeight={600}
            textAnchor="end"
            fontFamily="var(--font-ui)"
          >
            - Bid (Sells)
          </text>
          <text
            x={centerZeroX + 6}
            y={Math.max(12, minY - 6)}
            fill={posColor}
            fontSize={9.5}
            fontWeight={600}
            textAnchor="start"
            fontFamily="var(--font-ui)"
          >
            + Ask (Buys)
          </text>

          {/* Institutional Anchored Delta Profile Histogram + Δ-VA + Stacked Imbalances + Climax + Absorption + Centroids */}
          {deltaRes.hasData && deltaRes.rows.length > 0 && (() => {
            const tickStep = deltaRes.priceStep && deltaRes.priceStep > 0
              ? deltaRes.priceStep
              : (activeInstrument?.pipSize ?? 0.01) * adpSettings.ticksPerRow;
            const yRef1 = controller.priceToCoordinate(deltaRes.minPrice);
            const yRef2 = controller.priceToCoordinate(deltaRes.minPrice + tickStep);
            const rowH = (yRef1 !== null && yRef2 !== null) ? Math.max(1, Math.abs(yRef1 - yRef2)) : 2;
            const halfRowH = rowH * 0.5;
            const bH = Math.max(1, rowH - 0.5);

            const stats = deltaRes.statistics;
            const vaColor = adpSettings.vaColor || '#38BDF8';
            const showVa = adpSettings.showValueArea !== false;
            const showImb = adpSettings.showImbalances !== false;
            const showAbs = adpSettings.showAbsorption !== false;
            const showCentroids = adpSettings.showCentroids !== false;

            const yVah = showVa && stats.deltaVahPrice ? controller.priceToCoordinate(stats.deltaVahPrice) : null;
            const yVal = showVa && stats.deltaValPrice ? controller.priceToCoordinate(stats.deltaValPrice) : null;
            const yBuyCentroid = showCentroids && stats.buyingCentroidPrice ? controller.priceToCoordinate(stats.buyingCentroidPrice) : null;
            const ySellCentroid = showCentroids && stats.sellingCentroidPrice ? controller.priceToCoordinate(stats.sellingCentroidPrice) : null;

            let posPath = '';
            let negPath = '';
            let climaxPosPath = '';
            let climaxNegPath = '';
            const textLabels: React.ReactNode[] = [];
            const absorptionMarkers: React.ReactNode[] = [];

            for (let i = 0; i < deltaRes.rows.length; i++) {
              const row = deltaRes.rows[i];
              const yCenter = controller.priceToCoordinate(row.price);
              if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) {
                continue;
              }

              const bTop = yCenter - halfRowH;
              const barLen = deltaRes.maxAbsoluteDelta > 0
                ? (Math.abs(row.delta) / deltaRes.maxAbsoluteDelta) * halfBarMaxW
                : 0;
              if (barLen < 0.5) continue;

              const isPos = row.delta > 0;
              const startX = isPos ? centerZeroX : centerZeroX - barLen;

              const barD = `M${startX.toFixed(1)},${bTop.toFixed(1)}h${barLen.toFixed(1)}v${bH.toFixed(1)}h-${barLen.toFixed(1)}Z `;
              if (row.isInstitutionalAnomaly) {
                if (isPos) climaxPosPath += barD;
                else climaxNegPath += barD;
              } else if (isPos) {
                posPath += barD;
              } else {
                negPath += barD;
              }

              if (showAbs && row.absorptionType && absorptionMarkers.length < 10) {
                const absColor = row.absorptionType === 'SUPPORT' ? '#38BDF8' : '#F59E0B';
                const absOffset = adpSettings.showDeltaValues && bH >= 11 ? 38 : 4;
                absorptionMarkers.push(
                  <g key={`adp-abs-${drawing.id}-${i}`}>
                    <circle cx={isPos ? startX + barLen + absOffset : startX - absOffset} cy={yCenter} r={2.5} fill={absColor} />
                    {bH >= 8 && (
                      <text
                        x={isPos ? startX + barLen + absOffset + 5 : startX - absOffset - 5}
                        y={yCenter}
                        fill={absColor}
                        fontSize={8}
                        fontWeight={700}
                        dominantBaseline="central"
                        textAnchor={isPos ? 'start' : 'end'}
                        fontFamily="var(--font-ui)"
                      >
                        ABS
                      </text>
                    )}
                  </g>,
                );
              }

              if (adpSettings.showDeltaValues && bH >= 11 && textLabels.length < 60) {
                textLabels.push(
                  <text
                    key={`adp-lbl-${drawing.id}-${i}`}
                    x={isPos ? startX + barLen + 3 : startX - 3}
                    y={yCenter}
                    fill={row.isInstitutionalAnomaly ? '#FACC15' : isPos ? posColor : negColor}
                    fontSize={8.5}
                    fontWeight={row.isInstitutionalAnomaly ? 700 : 600}
                    dominantBaseline="central"
                    textAnchor={isPos ? 'start' : 'end'}
                    fontFamily="var(--font-ui)"
                  >
                    {formatDeltaProfileVolume(row.delta, true)}
                  </text>,
                );
              }
            }

            const stackedZones = showImb ? (stats.stackedImbalanceZones ?? []) : [];

            return (
              <g data-testid={`adp-bars-${drawing.id}`}>
                {/* Institutional Δ-Value Area Band (70% Δ-VAH / Δ-VAL) */}
                {yVah !== null && yVal !== null && (
                  <g data-testid={`adp-va-${drawing.id}`}>
                    <rect
                      x={profileLeftX}
                      y={Math.min(yVah, yVal)}
                      width={profileW}
                      height={Math.max(2, Math.abs(yVal - yVah))}
                      fill={vaColor}
                      fillOpacity={0.08}
                    />
                    <line
                      x1={profileLeftX}
                      y1={yVah}
                      x2={pocEndX}
                      y2={yVah}
                      stroke={vaColor}
                      strokeWidth={1}
                      strokeDasharray="3 3"
                      strokeOpacity={0.75}
                    />
                    <line
                      x1={profileLeftX}
                      y1={yVal}
                      x2={pocEndX}
                      y2={yVal}
                      stroke={vaColor}
                      strokeWidth={1}
                      strokeDasharray="3 3"
                      strokeOpacity={0.75}
                    />
                    <text x={profileRightX - 3} y={yVah - 3} fill={vaColor} fontSize={8} fontWeight={600} textAnchor="end" fontFamily="var(--font-ui)">
                      Δ-VAH
                    </text>
                    <text x={profileRightX - 3} y={yVal + 9} fill={vaColor} fontSize={8} fontWeight={600} textAnchor="end" fontFamily="var(--font-ui)">
                      Δ-VAL
                    </text>
                  </g>
                )}

                {/* Institutional Stacked Diagonal Imbalance S/R Zones */}
                {stackedZones.map((z, zIdx) => {
                  const yTop = controller.priceToCoordinate(z.highPrice);
                  const yBot = controller.priceToCoordinate(z.lowPrice);
                  if (yTop === null || yBot === null) return null;
                  const zColor = z.side === 'ASK' ? posColor : negColor;
                  return (
                    <rect
                      key={`adp-stack-${drawing.id}-${zIdx}`}
                      x={profileLeftX}
                      y={Math.min(yTop, yBot)}
                      width={Math.max(profileW, pocEndX - profileLeftX)}
                      height={Math.max(4, Math.abs(yBot - yTop))}
                      fill={zColor}
                      fillOpacity={0.14}
                      stroke={zColor}
                      strokeOpacity={0.55}
                      strokeWidth={0.8}
                    />
                  );
                })}

                {posPath && <path d={posPath} fill={posColor} fillOpacity={profileOpacity} />}
                {negPath && <path d={negPath} fill={negColor} fillOpacity={profileOpacity} />}
                {climaxPosPath && <path d={climaxPosPath} fill="#34D399" stroke="#FACC15" strokeWidth={0.75} fillOpacity={0.95} />}
                {climaxNegPath && <path d={climaxNegPath} fill="#FB7185" stroke="#FACC15" strokeWidth={0.75} fillOpacity={0.95} />}

                {/* VW-Δ Buying (μ+) & Selling (μ-) Centroids */}
                {yBuyCentroid !== null && (
                  <g data-testid={`adp-centroid-buy-${drawing.id}`}>
                    <polygon
                      points={`${centerZeroX},${yBuyCentroid - 4} ${centerZeroX + 4},${yBuyCentroid} ${centerZeroX},${yBuyCentroid + 4} ${centerZeroX - 4},${yBuyCentroid}`}
                      fill="#22C55E"
                      stroke="#0F172A"
                      strokeWidth={0.8}
                    />
                    <text x={centerZeroX + 7} y={yBuyCentroid} fill="#22C55E" fontSize={8} fontWeight={700} dominantBaseline="central" fontFamily="var(--font-ui)">
                      μ+
                    </text>
                  </g>
                )}
                {ySellCentroid !== null && (
                  <g data-testid={`adp-centroid-sell-${drawing.id}`}>
                    <polygon
                      points={`${centerZeroX},${ySellCentroid - 4} ${centerZeroX + 4},${ySellCentroid} ${centerZeroX},${ySellCentroid + 4} ${centerZeroX - 4},${ySellCentroid}`}
                      fill="#EF4444"
                      stroke="#0F172A"
                      strokeWidth={0.8}
                    />
                    <text x={centerZeroX - 7} y={ySellCentroid} fill="#EF4444" fontSize={8} fontWeight={700} dominantBaseline="central" textAnchor="end" fontFamily="var(--font-ui)">
                      μ-
                    </text>
                  </g>
                )}

                {absorptionMarkers}
                {textLabels}
              </g>
            );
          })()}

          {/* Delta Point of Control (Δ-POC) */}
          {adpSettings.showDeltaPoc && yPoc !== null && yPoc >= minY - 2 && yPoc <= maxY + 2 && (() => {
            const pocText = `Δ-POC ${Number.isFinite(deltaRes.statistics.deltaPocPrice) ? deltaRes.statistics.deltaPocPrice.toFixed(effectivePrecision) : '--'}`;
            const pocPillW = Math.max(86, Math.ceil(pocText.length * 6.2 + 12));
            const pocPillX = Math.max(4, Math.min(profileLeftX + 4, w - pocPillW - 6));
            return (
              <g data-testid={`adp-poc-${drawing.id}`}>
                <line
                  x1={profileLeftX}
                  y1={yPoc}
                  x2={pocEndX}
                  y2={yPoc}
                  stroke={pocLineColor}
                  strokeWidth={1.75}
                  strokeDasharray={adpSettings.pocLineStyle === 'dashed' ? '4 4' : undefined}
                />
                <rect
                  x={pocPillX}
                  y={yPoc - 9}
                  width={pocPillW}
                  height={18}
                  rx={3}
                  fill={pocLineColor}
                />
                <text
                  x={pocPillX + pocPillW / 2}
                  y={yPoc}
                  fill="#000000"
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={9.5}
                  fontWeight={600}
                  fontFamily="var(--font-ui)"
                >
                  {pocText}
                </text>
              </g>
            );
          })()}

          {/* Floating Institutional Quant Profile Statistics Box */}
          {adpSettings.showStats && deltaRes.hasData && (() => {
            const statsW = Math.max(profileW, 216);
            const statsX = Math.max(8, Math.min(profileLeftX, w - statsW - 8));
            const statsY = minY >= 98 ? minY - 94 : Math.min(Math.max(16, h - 82), maxY + 10);
            const regime = deltaRes.statistics.trappedTradersRegime ?? 'BALANCED';
            const regimeColor =
              regime === 'TRAPPED_BUYERS' || regime === 'BEARISH_INITIATION'
                ? '#EF4444'
                : regime === 'TRAPPED_SELLERS' || regime === 'BULLISH_INITIATION'
                  ? '#22C55E'
                  : '#94A3B8';
            return (
              <g
                data-testid={`adp-stats-${drawing.id}`}
                transform={`translate(${statsX}, ${statsY})`}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  openDeltaProfileSettingsModal('adp', drawing.id);
                }}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  width={statsW}
                  height={76}
                  rx={4}
                  fill={isDark ? 'rgba(11, 14, 20, 0.94)' : 'rgba(255, 255, 255, 0.94)'}
                  stroke={isDark ? '#2A2E39' : '#D1D4DC'}
                  strokeWidth={1}
                />
                <text x={8} y={14} fill={isDark ? '#FFFFFF' : '#131722'} fontSize={10} fontWeight={700}>
                  Anchored Δ Profile
                </text>
                <text x={statsW - 8} y={14} fill={regimeColor} fontSize={8.5} fontWeight={700} textAnchor="end">
                  {regime.replace(/_/g, ' ')}
                </text>
                <text x={8} y={29} fill={posColor} fontSize={9} fontFamily="var(--font-ui)">
                  Ask: {formatDeltaProfileVolume(deltaRes.statistics.totalAskVolume)}
                </text>
                <text x={statsW / 2} y={29} fill={negColor} fontSize={9} fontFamily="var(--font-ui)">
                  Bid: {formatDeltaProfileVolume(deltaRes.statistics.totalBidVolume)}
                </text>
                <text
                  x={8}
                  y={44}
                  fill={deltaRes.statistics.netDelta >= 0 ? posColor : negColor}
                  fontSize={9.5}
                  fontWeight={700}
                  fontFamily="var(--font-ui)"
                >
                  Net Δ: {formatDeltaProfileVolume(deltaRes.statistics.netDelta, true)} ({deltaRes.statistics.deltaPercentage.toFixed(1)}%)
                </text>
                <text x={statsW / 2} y={44} fill={pocLineColor} fontSize={9} fontWeight={600} fontFamily="var(--font-ui)">
                  Δ-POC: {Number.isFinite(deltaRes.statistics.deltaPocPrice) ? deltaRes.statistics.deltaPocPrice.toFixed(effectivePrecision) : '--'}
                </text>
                <text x={8} y={59} fill={isDark ? '#94A3B8' : '#475569'} fontSize={8.5} fontFamily="var(--font-ui)">
                  Max |Z|: {(deltaRes.statistics.maxAbsZScore ?? 0).toFixed(1)}σ · Imb ↑{deltaRes.statistics.askImbalanceCount ?? 0} ↓{deltaRes.statistics.bidImbalanceCount ?? 0}
                </text>
                <text x={statsW - 8} y={59} fill="#38BDF8" fontSize={8.5} fontWeight={600} textAnchor="end" fontFamily="var(--font-ui)">
                  {deltaRes.statistics.stackedImbalanceZones?.length ?? 0} Stacks · H {(deltaRes.statistics.shannonEntropy ?? 0).toFixed(2)}
                </text>
              </g>
            );
          })()}

          {/* Honest Limitation / Empty Badge if no trade data */}
          {!deltaRes.hasData && (() => {
            const limW = Math.max(profileW - 20, 200);
            const limX = Math.max(8, Math.min(profileLeftX + 10, w - limW - 8));
            return (
              <g transform={`translate(${limX}, ${minY + rectH / 2 - 14})`}>
                <rect
                  width={limW}
                  height={28}
                  rx={4}
                  fill={isDark ? 'rgba(30, 41, 59, 0.9)' : 'rgba(241, 245, 249, 0.9)'}
                  stroke={isDark ? '#475569' : '#CBD5E1'}
                />
                <text
                  x={limW / 2}
                  y={14}
                  fill={isDark ? '#94A3B8' : '#64748B'}
                  fontSize={10}
                  fontWeight={600}
                  textAnchor="middle"
                  dominantBaseline="central"
                >
                  {deltaRes.limitation
                    ? deltaRes.limitation.length > 40
                      ? 'Real trades unavailable (Switch to 1m Intrabar)'
                      : deltaRes.limitation
                    : 'Waiting for executed trade data...'}
                </text>
              </g>
            );
          })()}

          {/* Time & Price badges at Anchor point */}
          {isSelected && (
            <g data-testid={`adp-axis-badges-${drawing.id}`}>
              <rect
                x={p0.x - 38}
                y={h - 22}
                width={76}
                height={20}
                rx={3}
                fill="#22C55E"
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
              <rect
                x={w - 74}
                y={p0.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#22C55E"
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

          {/* Anchor circular handle */}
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

    if (drawing.tool === 'frdp') {
      const formatAxisDate = (sec: number) => {
        const d = new Date(sec * 1000);
        const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });
        const day = String(d.getUTCDate()).padStart(2, '0');
        const month = d.toLocaleDateString('en-US', { month: 'short' });
        const yr = String(d.getUTCFullYear()).slice(-2);
        return `${dayName} ${day} ${month} '${yr}`;
      };

      const isDark = appTheme !== 'light';
      const guideLineColor = isDark ? 'rgba(34, 197, 94, 0.55)' : 'rgba(34, 197, 94, 0.65)';

      if (isDraft) {
        return (
          <g key={drawing.id} data-testid={`frdp-draft-${drawing.id}`}>
            <rect
              x={Math.min(p0.x, p1.x)}
              y={h - 22}
              width={Math.max(2, Math.abs(p1.x - p0.x))}
              height={20}
              fill="#22C55E"
              fillOpacity={0.2}
            />
            <line x1={p0.x} y1={0} x2={p0.x} y2={h} stroke={guideLineColor} strokeWidth={1.5} strokeDasharray="4 4" />
            <line x1={p1.x} y1={0} x2={p1.x} y2={h} stroke={guideLineColor} strokeWidth={1.5} strokeDasharray="4 4" />
            <line x1={0} y1={p0.y} x2={w} y2={p0.y} stroke={guideLineColor} strokeWidth={1.5} strokeDasharray="4 4" />
            <line x1={0} y1={p1.y} x2={w} y2={p1.y} stroke={guideLineColor} strokeWidth={1.5} strokeDasharray="4 4" />
            <circle cx={p0.x} cy={p0.y} r={5.5} fill="#FFFFFF" stroke="#22C55E" strokeWidth={2} />
            <circle cx={p1.x} cy={p1.y} r={5.5} fill="#FFFFFF" stroke="#22C55E" strokeWidth={2} />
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

      const chartCandles = controller.getValidCandles();
      const candleList = chartCandles.length > 0 ? chartCandles : candles;
      const candleCount = candleList.length;
      const latestCandle = candleCount > 0 ? candleList[candleCount - 1] : null;
      const latestCandleTime = latestCandle ? latestCandle.openTimeMs : 0;
      const fpCount = footprintCandlesMapRef.current.size;
      const instId = activeInstrument?.id ?? '';
      const pip = activeInstrument?.pipSize ?? 0.01;
      if (frdpSettings.hidden) {
        return null;
      }
      const frdpCalcMode = frdpSettings.calculationMode || 'auto';
      const frdpRowLayout = frdpSettings.rowLayout ?? 'auto_rows';
      const frdpRowsCount = frdpSettings.rowsCount ?? 48;
      const frdpVaPct = frdpSettings.valueAreaPercent ?? 70;
      const frdpImbRatio = frdpSettings.imbalanceRatio ?? 3.0;
      const frdpZThresh = frdpSettings.zScoreThreshold ?? 2.0;

      const cached1m = activeInstrument
        ? intrabar1mCacheRef.current.get(`${activeInstrument.id}:1m`)
        : undefined;
      const cached1mLen = cached1m?.length ?? 0;
      const latestCandleTimeSec = latestCandleTime > 0 ? Math.floor(latestCandleTime / 1000) : 0;
      const coversLiveBar = latestCandleTimeSec > 0 && maxT >= latestCandleTimeSec;
      const liveFpCandle = coversLiveBar ? footprintCandlesMapRef.current.get(latestCandleTime) : undefined;
      const liveBarSig = coversLiveBar
        ? `${latestCandle?.close ?? 0}:${latestCandle?.volume ?? 0}:${liveFpCandle?.totalVolume ?? 0}:${liveFpCandle?.levels?.length ?? 0}`
        : 'hist';

      const frdpKey = `${drawing.id}:${minT}:${maxT}:${frdpSettings.ticksPerRow}:${frdpRowLayout}:${frdpRowsCount}:${frdpVaPct}:${frdpImbRatio}:${frdpZThresh}:${frdpCalcMode}:${instId}:${pip}:${effectivePrecision}:${candleCount}:${latestCandleTime}:${fpCount}:${cached1mLen}:${liveBarSig}`;
      const cached = frdpProfileCacheRef.current.get(drawing.id);
      let deltaRes: DeltaProfileResult;
      let pHigh = Math.max(pr0, pr1);
      let pLow = Math.min(pr0, pr1);

      if (cached && cached.key === frdpKey) {
        deltaRes = cached.result;
        pHigh = cached.pHigh;
        pLow = cached.pLow;
      } else {
        const sortedFp = footprintCandlesSortedRef.current;
        const canReuseSorted =
          sortedFp.length === fpCount &&
          (!liveFpCandle || sortedFp[sortedFp.length - 1] === liveFpCandle);
        const fpCandleList = canReuseSorted
          ? sortedFp
          : Array.from(footprintCandlesMapRef.current.values()).sort(
              (a, b) => a.candleOpenMs - b.candleOpenMs,
            );
        footprintCandlesSortedRef.current = fpCandleList;
        const lastVisibleCandle = candleList.length > 0 ? candleList[candleList.length - 1] : null;
        const maxAllowedFpOpenMs = lastVisibleCandle
          ? lastVisibleCandle.isComplete === false
            ? lastVisibleCandle.openTimeMs - 1
            : lastVisibleCandle.openTimeMs
          : Infinity;
        const profileCandles = fpCandleList.filter((c) => {
          const s = Math.floor(c.candleOpenMs / 1000);
          return s >= minT && s <= maxT && c.candleOpenMs <= maxAllowedFpOpenMs;
        });

        const isForexInst = activeInstrument?.productType === 'FOREX' || activeInstrument?.dataProvider === 'EXNESS_API';
        const prefer1m = frdpCalcMode === 'intrabar_1m' || (frdpCalcMode === 'auto' && isForexInst);
        const tfSec = Math.max(60, getNominalTimeframeDurationSec(activeTimeframe) ?? 60);
        const lastVisibleEndExclusiveSec = lastVisibleCandle
          ? Math.floor(lastVisibleCandle.openTimeMs / 1000) + tfSec
          : Infinity;
        const endExclusiveSec = Math.min(maxT + tfSec, lastVisibleEndExclusiveSec);
        const intrabarSlice =
          prefer1m && cached1m && cached1m.length > 0
            ? cached1m.filter((c) => {
                const s = Math.floor(c.openTimeMs / 1000);
                return s >= minT && s < endExclusiveSec;
              })
            : [];
        const inRangeCandles =
          intrabarSlice.length > 0
            ? intrabarSlice
            : candleList.filter((c) => {
                const s = Math.floor(c.openTimeMs / 1000);
                return s >= minT && s <= maxT;
              });

        if (inRangeCandles.length > 0) {
          pHigh = inRangeCandles[0].high;
          pLow = inRangeCandles[0].low;
          for (let i = 1; i < inRangeCandles.length; i++) {
            if (inRangeCandles[i].high > pHigh) pHigh = inRangeCandles[i].high;
            if (inRangeCandles[i].low < pLow) pLow = inRangeCandles[i].low;
          }
        }

        deltaRes = computeDeltaProfileFromFootprintCandles(profileCandles, {
          ticksPerRow: frdpSettings.ticksPerRow,
          rowLayout: frdpRowLayout,
          rowsCount: frdpRowsCount,
          valueAreaPercent: frdpVaPct,
          imbalanceRatio: frdpImbRatio,
          zScoreThreshold: frdpZThresh,
          pricePrecision: effectivePrecision,
          tickSize: pip,
          provider: activeInstrument?.dataProvider,
          productType: activeInstrument?.productType,
          rangeCandles: inRangeCandles,
          calculationMode: frdpCalcMode,
        });

        if (frdpProfileCacheRef.current.size >= 16 && !frdpProfileCacheRef.current.has(drawing.id)) {
          const oldest = frdpProfileCacheRef.current.keys().next().value;
          if (oldest !== undefined) frdpProfileCacheRef.current.delete(oldest);
        }
        frdpProfileCacheRef.current.set(drawing.id, {
          key: frdpKey,
          result: deltaRes,
          pHigh,
          pLow,
        });
      }

      const yHigh = controller.priceToCoordinate(pHigh);
      const yLow = controller.priceToCoordinate(pLow);
      const boxMinY = yHigh !== null && yLow !== null ? Math.min(yHigh, yLow) : Math.min(p0.y, p1.y);
      const boxMaxY = yHigh !== null && yLow !== null ? Math.max(yHigh, yLow) : Math.max(p0.y, p1.y);
      const minY = boxMinY;
      const maxY = boxMaxY;
      const rectW = Math.max(4, maxX - minX);
      const rectH = Math.max(10, maxY - minY);

      const widthPct = Math.max(10, Math.min(100, frdpSettings.widthPercent ?? 30));
      const profileW = Math.max(Math.min(50, rectW), Math.min(rectW, rectW * (widthPct / 100)));

      // If the fixed range is completely offscreen, hide profile
      if (minX > w + 40 || (maxX < -profileW - 40 && !frdpSettings.extendRight)) {
        return null;
      }

      const isLeftPlaced = frdpSettings.placement === 'left' && !frdpSettings.extendRight;
      const profileLeftX = isLeftPlaced ? minX : (frdpSettings.extendRight ? w - 8 : maxX) - profileW;
      const profileRightX = profileLeftX + profileW;
      const centerZeroX = profileLeftX + profileW / 2;
      const halfBarMaxW = Math.max(4, (profileW / 2) - 10);

      const posColor = frdpSettings.positiveColor || '#22C55E';
      const negColor = frdpSettings.negativeColor || '#EF4444';
      const profileOpacity = frdpSettings.opacity ?? 0.85;

      const yPoc = deltaRes.statistics.deltaPocPrice > 0 ? controller.priceToCoordinate(deltaRes.statistics.deltaPocPrice) : null;
      const pocLineColor = frdpSettings.pocColor || '#FACC15';
      const pocEndX = frdpSettings.extendRight ? w : profileRightX;

      const showBg = frdpSettings.showBox ?? true;
      const boxFill = showBg ? (frdpSettings.boxColor || 'rgba(34, 197, 94, 0.05)') : 'transparent';
      const showBorder = frdpSettings.showBorder ?? true;
      const borderColor = frdpSettings.borderColor || '#22C55E';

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
          {/* Full transparent hit area over the entire bounded box */}
          <rect
            data-testid={`frdp-hit-area-${drawing.id}`}
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill="rgba(0, 0, 0, 0.001)"
            style={{ pointerEvents: drawingsLocked ? 'none' : 'all', cursor: groupCursor }}
          />

          {/* Shaded bounded range box & border */}
          <rect
            data-testid={`frdp-box-${drawing.id}`}
            x={minX}
            y={minY}
            width={rectW}
            height={rectH}
            fill={boxFill}
            stroke={showBorder ? borderColor : 'none'}
            strokeWidth={showBorder ? (isSelected ? 1.5 : 1) : 0}
            strokeOpacity={showBorder ? (isSelected ? 0.8 : 0.35) : 0}
            strokeDasharray={isSelected ? undefined : '3 3'}
            style={{ pointerEvents: 'none' }}
          />

          {/* Standalone Delta Profile Background & Zero Axis */}
          <rect
            data-testid={`frdp-profile-bg-${drawing.id}`}
            x={profileLeftX}
            y={minY}
            width={profileW}
            height={rectH}
            fill={isDark ? 'rgba(15, 23, 42, 0.45)' : 'rgba(248, 250, 252, 0.65)'}
            stroke={isSelected ? '#22C55E' : (isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)')}
            strokeWidth={1}
            rx={4}
          />

          {/* Center Zero Axis Line */}
          <line
            data-testid={`frdp-zero-axis-${drawing.id}`}
            x1={centerZeroX}
            y1={minY}
            x2={centerZeroX}
            y2={maxY}
            stroke={isDark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.35)'}
            strokeWidth={1}
            strokeDasharray="2 2"
          />

          {/* Header Axis Indicators (- Bid / + Ask) */}
          <text
            x={centerZeroX - 6}
            y={Math.max(12, minY - 6)}
            fill={negColor}
            fontSize={9.5}
            fontWeight={600}
            textAnchor="end"
            fontFamily="var(--font-ui)"
          >
            - Bid (Sells)
          </text>
          <text
            x={centerZeroX + 6}
            y={Math.max(12, minY - 6)}
            fill={posColor}
            fontSize={9.5}
            fontWeight={600}
            textAnchor="start"
            fontFamily="var(--font-ui)"
          >
            + Ask (Buys)
          </text>

          {/* Center-Based Institutional Delta Profile Histogram + Imbalances + Climax + Absorption */}
          {deltaRes.hasData && deltaRes.rows.length > 0 && (() => {
            const tickStep = deltaRes.priceStep && deltaRes.priceStep > 0
              ? deltaRes.priceStep
              : (activeInstrument?.pipSize ?? 0.01) * frdpSettings.ticksPerRow;
            const yRef1 = controller.priceToCoordinate(deltaRes.minPrice);
            const yRef2 = controller.priceToCoordinate(deltaRes.minPrice + tickStep);
            const rowH = (yRef1 !== null && yRef2 !== null) ? Math.max(1, Math.abs(yRef1 - yRef2)) : 2;
            const halfRowH = rowH * 0.5;
            const bH = Math.max(1, rowH - 0.5);

            const stats = deltaRes.statistics;
            const vaColor = frdpSettings.vaColor || '#38BDF8';
            const showVa = frdpSettings.showValueArea !== false;
            const showImb = frdpSettings.showImbalances !== false;
            const showAbs = frdpSettings.showAbsorption !== false;
            const showCentroids = frdpSettings.showCentroids !== false;

            const yVah = showVa && stats.deltaVahPrice ? controller.priceToCoordinate(stats.deltaVahPrice) : null;
            const yVal = showVa && stats.deltaValPrice ? controller.priceToCoordinate(stats.deltaValPrice) : null;
            const yBuyCentroid = showCentroids && stats.buyingCentroidPrice ? controller.priceToCoordinate(stats.buyingCentroidPrice) : null;
            const ySellCentroid = showCentroids && stats.sellingCentroidPrice ? controller.priceToCoordinate(stats.sellingCentroidPrice) : null;

            let posPath = '';
            let negPath = '';
            let climaxPosPath = '';
            let climaxNegPath = '';
            const textLabels: React.ReactNode[] = [];
            const absorptionMarkers: React.ReactNode[] = [];

            for (let i = 0; i < deltaRes.rows.length; i++) {
              const row = deltaRes.rows[i];
              const yCenter = controller.priceToCoordinate(row.price);
              if (yCenter === null || !Number.isFinite(yCenter) || yCenter < -20 || yCenter > h + 20) {
                continue;
              }

              const bTop = yCenter - halfRowH;
              const barLen = deltaRes.maxAbsoluteDelta > 0
                ? (Math.abs(row.delta) / deltaRes.maxAbsoluteDelta) * halfBarMaxW
                : 0;
              if (barLen < 0.5) continue;

              const isPos = row.delta > 0;
              const startX = isPos ? centerZeroX : centerZeroX - barLen;

              const barD = `M${startX.toFixed(1)},${bTop.toFixed(1)}h${barLen.toFixed(1)}v${bH.toFixed(1)}h-${barLen.toFixed(1)}Z `;
              if (row.isInstitutionalAnomaly) {
                if (isPos) climaxPosPath += barD;
                else climaxNegPath += barD;
              } else if (isPos) {
                posPath += barD;
              } else {
                negPath += barD;
              }

              if (showAbs && row.absorptionType && absorptionMarkers.length < 10) {
                const absColor = row.absorptionType === 'SUPPORT' ? '#38BDF8' : '#F59E0B';
                const absOffset = frdpSettings.showDeltaValues && bH >= 11 ? 38 : 4;
                absorptionMarkers.push(
                  <g key={`frdp-abs-${drawing.id}-${i}`}>
                    <circle cx={isPos ? startX + barLen + absOffset : startX - absOffset} cy={yCenter} r={2.5} fill={absColor} />
                    {bH >= 8 && (
                      <text
                        x={isPos ? startX + barLen + absOffset + 5 : startX - absOffset - 5}
                        y={yCenter}
                        fill={absColor}
                        fontSize={8}
                        fontWeight={700}
                        dominantBaseline="central"
                        textAnchor={isPos ? 'start' : 'end'}
                        fontFamily="var(--font-ui)"
                      >
                        ABS
                      </text>
                    )}
                  </g>,
                );
              }

              if (frdpSettings.showDeltaValues && bH >= 11 && textLabels.length < 60) {
                textLabels.push(
                  <text
                    key={`frdp-lbl-${drawing.id}-${i}`}
                    x={isPos ? startX + barLen + 3 : startX - 3}
                    y={yCenter}
                    fill={row.isInstitutionalAnomaly ? '#FACC15' : isPos ? posColor : negColor}
                    fontSize={8.5}
                    fontWeight={row.isInstitutionalAnomaly ? 700 : 600}
                    dominantBaseline="central"
                    textAnchor={isPos ? 'start' : 'end'}
                    fontFamily="var(--font-ui)"
                  >
                    {formatDeltaProfileVolume(row.delta, true)}
                  </text>,
                );
              }
            }

            const stackedZones = showImb ? (stats.stackedImbalanceZones ?? []) : [];

            return (
              <g data-testid={`frdp-bars-${drawing.id}`}>
                {/* Institutional Δ-Value Area Band (70% Δ-VAH / Δ-VAL) */}
                {yVah !== null && yVal !== null && (
                  <g data-testid={`frdp-va-${drawing.id}`}>
                    <rect
                      x={profileLeftX}
                      y={Math.min(yVah, yVal)}
                      width={profileW}
                      height={Math.max(2, Math.abs(yVal - yVah))}
                      fill={vaColor}
                      fillOpacity={0.08}
                    />
                    <line
                      x1={profileLeftX}
                      y1={yVah}
                      x2={pocEndX}
                      y2={yVah}
                      stroke={vaColor}
                      strokeWidth={1}
                      strokeDasharray="3 3"
                      strokeOpacity={0.75}
                    />
                    <line
                      x1={profileLeftX}
                      y1={yVal}
                      x2={pocEndX}
                      y2={yVal}
                      stroke={vaColor}
                      strokeWidth={1}
                      strokeDasharray="3 3"
                      strokeOpacity={0.75}
                    />
                    <text x={profileRightX - 3} y={yVah - 3} fill={vaColor} fontSize={8} fontWeight={600} textAnchor="end" fontFamily="var(--font-ui)">
                      Δ-VAH
                    </text>
                    <text x={profileRightX - 3} y={yVal + 9} fill={vaColor} fontSize={8} fontWeight={600} textAnchor="end" fontFamily="var(--font-ui)">
                      Δ-VAL
                    </text>
                  </g>
                )}

                {/* Institutional Stacked Diagonal Imbalance S/R Zones */}
                {stackedZones.map((z, zIdx) => {
                  const yTop = controller.priceToCoordinate(z.highPrice);
                  const yBot = controller.priceToCoordinate(z.lowPrice);
                  if (yTop === null || yBot === null) return null;
                  const zColor = z.side === 'ASK' ? posColor : negColor;
                  return (
                    <rect
                      key={`frdp-stack-${drawing.id}-${zIdx}`}
                      x={profileLeftX}
                      y={Math.min(yTop, yBot)}
                      width={Math.max(profileW, pocEndX - profileLeftX)}
                      height={Math.max(4, Math.abs(yBot - yTop))}
                      fill={zColor}
                      fillOpacity={0.14}
                      stroke={zColor}
                      strokeOpacity={0.55}
                      strokeWidth={0.8}
                    />
                  );
                })}

                {posPath && <path d={posPath} fill={posColor} fillOpacity={profileOpacity} />}
                {negPath && <path d={negPath} fill={negColor} fillOpacity={profileOpacity} />}
                {climaxPosPath && <path d={climaxPosPath} fill="#34D399" stroke="#FACC15" strokeWidth={0.75} fillOpacity={0.95} />}
                {climaxNegPath && <path d={climaxNegPath} fill="#FB7185" stroke="#FACC15" strokeWidth={0.75} fillOpacity={0.95} />}

                {/* VW-Δ Buying (μ+) & Selling (μ-) Centroids */}
                {yBuyCentroid !== null && (
                  <g data-testid={`frdp-centroid-buy-${drawing.id}`}>
                    <polygon
                      points={`${centerZeroX},${yBuyCentroid - 4} ${centerZeroX + 4},${yBuyCentroid} ${centerZeroX},${yBuyCentroid + 4} ${centerZeroX - 4},${yBuyCentroid}`}
                      fill="#22C55E"
                      stroke="#0F172A"
                      strokeWidth={0.8}
                    />
                    <text x={centerZeroX + 7} y={yBuyCentroid} fill="#22C55E" fontSize={8} fontWeight={700} dominantBaseline="central" fontFamily="var(--font-ui)">
                      μ+
                    </text>
                  </g>
                )}
                {ySellCentroid !== null && (
                  <g data-testid={`frdp-centroid-sell-${drawing.id}`}>
                    <polygon
                      points={`${centerZeroX},${ySellCentroid - 4} ${centerZeroX + 4},${ySellCentroid} ${centerZeroX},${ySellCentroid + 4} ${centerZeroX - 4},${ySellCentroid}`}
                      fill="#EF4444"
                      stroke="#0F172A"
                      strokeWidth={0.8}
                    />
                    <text x={centerZeroX - 7} y={ySellCentroid} fill="#EF4444" fontSize={8} fontWeight={700} dominantBaseline="central" textAnchor="end" fontFamily="var(--font-ui)">
                      μ-
                    </text>
                  </g>
                )}

                {absorptionMarkers}
                {textLabels}
              </g>
            );
          })()}

          {/* Delta Point of Control (Δ-POC) */}
          {frdpSettings.showDeltaPoc && yPoc !== null && yPoc >= minY - 2 && yPoc <= maxY + 2 && (() => {
            const pocText = `Δ-POC ${Number.isFinite(deltaRes.statistics.deltaPocPrice) ? deltaRes.statistics.deltaPocPrice.toFixed(effectivePrecision) : '--'}`;
            const pocPillW = Math.max(86, Math.ceil(pocText.length * 6.2 + 12));
            const pocPillX = Math.max(4, Math.min(profileLeftX + 4, w - pocPillW - 6));
            return (
              <g data-testid={`frdp-poc-${drawing.id}`}>
                <line
                  x1={profileLeftX}
                  y1={yPoc}
                  x2={pocEndX}
                  y2={yPoc}
                  stroke={pocLineColor}
                  strokeWidth={1.75}
                  strokeDasharray={frdpSettings.pocLineStyle === 'dashed' ? '4 4' : undefined}
                />
                <rect
                  x={pocPillX}
                  y={yPoc - 9}
                  width={pocPillW}
                  height={18}
                  rx={3}
                  fill={pocLineColor}
                />
                <text
                  x={pocPillX + pocPillW / 2}
                  y={yPoc}
                  fill="#000000"
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={9.5}
                  fontWeight={600}
                  fontFamily="var(--font-ui)"
                >
                  {pocText}
                </text>
              </g>
            );
          })()}

          {/* Floating Institutional Quant Profile Statistics Box */}
          {frdpSettings.showStats && deltaRes.hasData && (() => {
            const statsW = Math.max(profileW, 216);
            const statsX = Math.max(8, Math.min(profileLeftX, w - statsW - 8));
            const statsY = minY >= 98 ? minY - 94 : Math.min(Math.max(16, h - 82), maxY + 10);
            const regime = deltaRes.statistics.trappedTradersRegime ?? 'BALANCED';
            const regimeColor =
              regime === 'TRAPPED_BUYERS' || regime === 'BEARISH_INITIATION'
                ? '#EF4444'
                : regime === 'TRAPPED_SELLERS' || regime === 'BULLISH_INITIATION'
                  ? '#22C55E'
                  : '#94A3B8';
            return (
              <g
                data-testid={`frdp-stats-${drawing.id}`}
                transform={`translate(${statsX}, ${statsY})`}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  openDeltaProfileSettingsModal('frdp', drawing.id);
                }}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  width={statsW}
                  height={76}
                  rx={4}
                  fill={isDark ? 'rgba(11, 14, 20, 0.94)' : 'rgba(255, 255, 255, 0.94)'}
                  stroke={isDark ? '#2A2E39' : '#D1D4DC'}
                  strokeWidth={1}
                />
                <text x={8} y={14} fill={isDark ? '#FFFFFF' : '#131722'} fontSize={10} fontWeight={700}>
                  Fixed Range Δ Profile
                </text>
                <text x={statsW - 8} y={14} fill={regimeColor} fontSize={8.5} fontWeight={700} textAnchor="end">
                  {regime.replace(/_/g, ' ')}
                </text>
                <text x={8} y={29} fill={posColor} fontSize={9} fontFamily="var(--font-ui)">
                  Ask: {formatDeltaProfileVolume(deltaRes.statistics.totalAskVolume)}
                </text>
                <text x={statsW / 2} y={29} fill={negColor} fontSize={9} fontFamily="var(--font-ui)">
                  Bid: {formatDeltaProfileVolume(deltaRes.statistics.totalBidVolume)}
                </text>
                <text
                  x={8}
                  y={44}
                  fill={deltaRes.statistics.netDelta >= 0 ? posColor : negColor}
                  fontSize={9.5}
                  fontWeight={700}
                  fontFamily="var(--font-ui)"
                >
                  Net Δ: {formatDeltaProfileVolume(deltaRes.statistics.netDelta, true)} ({deltaRes.statistics.deltaPercentage.toFixed(1)}%)
                </text>
                <text x={statsW / 2} y={44} fill={pocLineColor} fontSize={9} fontWeight={600} fontFamily="var(--font-ui)">
                  Δ-POC: {Number.isFinite(deltaRes.statistics.deltaPocPrice) ? deltaRes.statistics.deltaPocPrice.toFixed(effectivePrecision) : '--'}
                </text>
                <text x={8} y={59} fill={isDark ? '#94A3B8' : '#475569'} fontSize={8.5} fontFamily="var(--font-ui)">
                  Max |Z|: {(deltaRes.statistics.maxAbsZScore ?? 0).toFixed(1)}σ · Imb ↑{deltaRes.statistics.askImbalanceCount ?? 0} ↓{deltaRes.statistics.bidImbalanceCount ?? 0}
                </text>
                <text x={statsW - 8} y={59} fill="#38BDF8" fontSize={8.5} fontWeight={600} textAnchor="end" fontFamily="var(--font-ui)">
                  {deltaRes.statistics.stackedImbalanceZones?.length ?? 0} Stacks · H {(deltaRes.statistics.shannonEntropy ?? 0).toFixed(2)}
                </text>
              </g>
            );
          })()}

          {/* Honest Limitation / Empty Badge if no trade data */}
          {!deltaRes.hasData && (() => {
            const limW = Math.max(profileW - 20, 200);
            const limX = Math.max(8, Math.min(profileLeftX + 10, w - limW - 8));
            return (
              <g transform={`translate(${limX}, ${minY + rectH / 2 - 14})`}>
                <rect
                  width={limW}
                  height={28}
                  rx={4}
                  fill={isDark ? 'rgba(30, 41, 59, 0.9)' : 'rgba(241, 245, 249, 0.9)'}
                  stroke={isDark ? '#475569' : '#CBD5E1'}
                />
                <text
                  x={limW / 2}
                  y={14}
                  fill={isDark ? '#94A3B8' : '#64748B'}
                  fontSize={10}
                  fontWeight={600}
                  textAnchor="middle"
                  dominantBaseline="central"
                >
                  {deltaRes.limitation
                    ? deltaRes.limitation.length > 40
                      ? 'Real trades unavailable (Switch to 1m Intrabar)'
                      : deltaRes.limitation
                    : 'Waiting for executed trade data...'}
                </text>
              </g>
            );
          })()}

          {/* Time & Price badges on Axis when selected */}
          {isSelected && (
            <g data-testid={`frdp-axis-badges-${drawing.id}`}>
              <rect
                x={p0.x - 48}
                y={h - 22}
                width={96}
                height={20}
                rx={3}
                fill="#22C55E"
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
              <rect
                x={p1.x - 48}
                y={h - 22}
                width={96}
                height={20}
                rx={3}
                fill="#22C55E"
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
              <rect
                x={w - 74}
                y={p0.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#22C55E"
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
              <rect
                x={w - 74}
                y={p1.y - 10}
                width={70}
                height={20}
                rx={3}
                fill="#22C55E"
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

          {/* Anchor Handles: 2-point handles */}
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
