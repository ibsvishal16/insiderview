import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  attachHtfCountdowns,
  buildHtfCandleGroups,
  formatPriceLevel,
  resolveEffectiveHtfTimeframes,
  resolveEffectiveThemeCandleColors,
  type CandlestickChartController,
  type HtfCandleTimeframe,
  type HtfResampledCandle,
  type PeriodMarketContext,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import type { AppThemeId, CanonicalCandle, ChartSettings } from '../../types/market';
import { useControllerViewportSync } from './workspace/useControllerViewportSync';
import type { PlotBounds } from './workspace/drawingRenderTypes';

export interface HtfCandlesOverlayProps {
  candles: readonly CanonicalCandle[];
  activeTimeframe: string;
  chartSettings: ChartSettings;
  effectiveInstrumentId?: string;
  selectedSymbol: string;
  marketContext: PeriodMarketContext;
  connectionState: string;
  providerConfigVersion: number;
  isReplayActive: boolean;
  effectivePrecision: number;
  appTheme: AppThemeId;
  plotBounds: PlotBounds;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  svgTick: number;
  onOpenSettings?: () => void;
}

interface HoveredHtfInfo {
  label: string;
  candle: HtfResampledCandle;
  anchorX: number;
  anchorY: number;
}

const HTF_FETCH_COOLDOWN_MS = 60_000;
const MAX_HTF_CACHE_ENTRIES = 40;

function trimMapOldest<K, V>(map: Map<K, V>, maxEntries: number): void {
  while (map.size > maxEntries) {
    const firstKey = map.keys().next().value;
    if (firstKey === undefined) break;
    map.delete(firstKey);
  }
}

export const HtfCandlesOverlay: React.FC<HtfCandlesOverlayProps> = React.memo(
  ({
    candles,
    activeTimeframe,
    chartSettings,
    effectiveInstrumentId,
    selectedSymbol,
    marketContext,
    connectionState,
    providerConfigVersion,
    isReplayActive,
    effectivePrecision,
    appTheme,
    plotBounds,
    controllerRef,
    svgTick,
    onOpenSettings,
  }) => {
    const enabled = Boolean(chartSettings.showHtfCandles && !chartSettings.htfCandlesHidden);
    const mode = chartSettings.htfCandlesMode || 'single';
    const customCsv = chartSettings.htfCandlesCustomTimeframes || '4h';
    const count = chartSettings.htfCandlesCount ?? 2;
    const showTimer = chartSettings.htfCandlesShowTimer ?? true;
    const showLevelsOnHover = chartSettings.htfCandlesShowLevelsOnHover ?? true;
    const showOpenLine = chartSettings.htfCandlesShowOpenLine ?? false;
    const opacity = chartSettings.htfCandlesOpacity ?? 0.9;
    const rightOffset = chartSettings.htfCandlesRightOffset ?? 18;

    const targetTfs = useMemo(
      () => (enabled ? resolveEffectiveHtfTimeframes(activeTimeframe, mode, customCsv) : []),
      [enabled, activeTimeframe, mode, customCsv],
    );

    const ownerKey = `${(effectiveInstrumentId || selectedSymbol).trim().toUpperCase()}::v${providerConfigVersion}`;
    const cacheRef = useRef<Map<string, CanonicalCandle[]>>(new Map());
    const lastAttemptRef = useRef<Map<string, number>>(new Map());
    const [backendByTf, setBackendByTf] = useState<{
      ownerKey: string;
      map: Partial<Record<HtfCandleTimeframe, CanonicalCandle[]>>;
    }>({ ownerKey: '', map: {} });
    const clipPathId = `htf-candles-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const [nowMs, setNowMs] = useState<number>(() => Date.now());
    const [hovered, setHovered] = useState<HoveredHtfInfo | null>(null);
    const viewportSyncTick = useControllerViewportSync(controllerRef, enabled, ownerKey);

    // Clear stale hover inspector on symbol / timeframe / visibility change
    useEffect(() => {
      setHovered(null);
    }, [ownerKey, activeTimeframe, enabled]);

    // 1s local countdown tick ONLY when HTF overlay + timer are active and tab is visible
    useEffect(() => {
      if (!enabled || !showTimer || isReplayActive || targetTfs.length === 0) return;
      setNowMs(Date.now());
      const timer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        setNowMs(Date.now());
      }, 1000);
      return () => window.clearInterval(timer);
    }, [enabled, showTimer, isReplayActive, targetTfs.length]);

    // Lightweight one-shot backend HTF candle hydration (limit: 5, never polled on live ticks)
    const targetTfsKey = targetTfs.join(',');
    useEffect(() => {
      if (!enabled || isReplayActive || targetTfs.length === 0) return;
      if (!window.insiderview?.candles || connectionState !== 'CONNECTED') return;

      let cancelled = false;
      const immediateMap: Partial<Record<HtfCandleTimeframe, CanonicalCandle[]>> = {};
      const toFetch: HtfCandleTimeframe[] = [];
      const now = Date.now();

      for (const tf of targetTfs) {
        const reqKey = `${ownerKey}::${tf}`;
        const cached = cacheRef.current.get(reqKey);
        if (cached && cached.length > 0) {
          immediateMap[tf] = cached;
          const lastTry = lastAttemptRef.current.get(reqKey) ?? 0;
          if (now - lastTry < HTF_FETCH_COOLDOWN_MS) continue;
        }
        const lastTry = lastAttemptRef.current.get(reqKey) ?? 0;
        if (now - lastTry < HTF_FETCH_COOLDOWN_MS) continue;
        lastAttemptRef.current.set(reqKey, now);
        trimMapOldest(lastAttemptRef.current, MAX_HTF_CACHE_ENTRIES);
        toFetch.push(tf);
      }

      if (Object.keys(immediateMap).length > 0) {
        setBackendByTf((prev) => ({
          ownerKey,
          map: prev.ownerKey === ownerKey ? { ...prev.map, ...immediateMap } : immediateMap,
        }));
      }

      if (toFetch.length === 0) return;

      for (const tf of toFetch) {
        void backendClient
          .fetchCandles({
            ...(effectiveInstrumentId ? { instrumentId: effectiveInstrumentId } : {}),
            symbol: selectedSymbol,
            timeframe: tf,
            limit: 6,
            autoBackfill: true,
            staleWhileRevalidate: true,
            priority: 'low',
          })
          .then((res) => {
            if (cancelled || !res?.candles || res.candles.length === 0) return;
            const reqKey = `${ownerKey}::${tf}`;
            cacheRef.current.set(reqKey, res.candles);
            trimMapOldest(cacheRef.current, MAX_HTF_CACHE_ENTRIES);
            setBackendByTf((prev) => ({
              ownerKey,
              map:
                prev.ownerKey === ownerKey
                  ? { ...prev.map, [tf]: res.candles }
                  : { [tf]: res.candles },
            }));
          })
          .catch(() => {
            // Safe fallback: local resampling remains active
          });
      }

      return () => {
        cancelled = true;
      };
    }, [
      enabled,
      isReplayActive,
      targetTfsKey,
      ownerKey,
      effectiveInstrumentId,
      selectedSymbol,
      connectionState,
    ]);

    const activeBackendMap =
      !isReplayActive && backendByTf.ownerKey === ownerKey ? backendByTf.map : undefined;

    // Separate candle OHLC resampling from 1-second countdown string updates (zero per-second resampling!)
    const baseGroups = useMemo(
      () =>
        enabled
          ? buildHtfCandleGroups({
              activeCandles: candles,
              chartTimeframe: activeTimeframe,
              mode,
              customTimeframesCsv: customCsv,
              count,
              backendCandlesByTf: activeBackendMap,
              marketContext,
              showTimer: false,
              isReplayActive,
            })
          : [],
      [
        enabled,
        candles,
        activeTimeframe,
        mode,
        customCsv,
        count,
        activeBackendMap,
        marketContext,
        isReplayActive,
      ],
    );

    const groups = useMemo(
      () =>
        attachHtfCountdowns(baseGroups, {
          marketContext,
          showTimer,
          isReplayActive,
          nowMs,
        }),
      [baseGroups, marketContext, showTimer, isReplayActive, nowMs],
    );

    if (!enabled || groups.length === 0 || plotBounds.width <= 120 || plotBounds.height <= 80) {
      return null;
    }

    const ctrl = controllerRef.current;
    if (!ctrl) return null;

    // Keep svgTick & viewportSyncTick referenced so pan/zoom/scale redraws update Y coordinates synchronously
    void svgTick;
    void viewportSyncTick;

    const effW = plotBounds.width;
    const effH = plotBounds.height;
    const isLight = appTheme === 'light';
    const themeCols = resolveEffectiveThemeCandleColors(chartSettings, appTheme);
    const bullFill = themeCols.bullishColor;
    const bearFill = themeCols.bearishColor;
    const bullBorder = themeCols.bullishBorderColor;
    const bearBorder = themeCols.bearishBorderColor;
    const bullWick = themeCols.bullishWickColor;
    const bearWick = themeCols.bearishWickColor;

    // Layout geometry (anchored from right edge leftward so higher TFs sit cleanly on the right)
    const liveCandleW = 13;
    const prevCandleW = 9;
    const candleGap = 5;
    const groupInnerPadX = 8;
    const groupGap = 10;

    interface LaidOutCandle {
      candle: HtfResampledCandle;
      cx: number;
      width: number;
      yOpen: number;
      yClose: number;
      yHigh: number;
      yLow: number;
      clampedHigh: number;
      clampedLow: number;
      clampedTop: number;
      clampedBottom: number;
      outOfViewTop: boolean;
      outOfViewBottom: boolean;
    }

    interface LaidOutGroup {
      timeframe: HtfCandleTimeframe;
      label: string;
      countdownText: string | null;
      leftX: number;
      rightX: number;
      centerX: number;
      width: number;
      topY: number;
      candles: LaidOutCandle[];
    }

    const groupWidths = groups.map((g) => {
      const candlesW = g.candles.reduce(
        (acc, c, idx) => acc + (c.isCurrent ? liveCandleW : prevCandleW) + (idx > 0 ? candleGap : 0),
        0,
      );
      const minHeaderW = g.countdownText ? 54 : 36;
      return Math.max(minHeaderW, candlesW + groupInnerPadX * 2);
    });

    const totalStripWidth =
      groupWidths.reduce((a, b) => a + b, 0) + Math.max(0, groups.length - 1) * groupGap;
    const stripStartX = Math.max(12, effW - rightOffset - totalStripWidth);

    const laidOutGroups: LaidOutGroup[] = [];
    let cursorX = stripStartX;

    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const gw = groupWidths[gi];
      const candlesTotalW = g.candles.reduce(
        (acc, c, idx) => acc + (c.isCurrent ? liveCandleW : prevCandleW) + (idx > 0 ? candleGap : 0),
        0,
      );
      let cX = cursorX + (gw - candlesTotalW) / 2;

      const laidCandles: LaidOutCandle[] = [];
      let minClampedY = effH;

      for (const c of g.candles) {
        const w = c.isCurrent ? liveCandleW : prevCandleW;
        const rawO = ctrl.priceToCoordinate(c.open);
        const rawC = ctrl.priceToCoordinate(c.close);
        const rawH = ctrl.priceToCoordinate(c.high);
        const rawL = ctrl.priceToCoordinate(c.low);
        if (
          rawO === null ||
          rawC === null ||
          rawH === null ||
          rawL === null ||
          !Number.isFinite(rawO) ||
          !Number.isFinite(rawC) ||
          !Number.isFinite(rawH) ||
          !Number.isFinite(rawL)
        ) {
          cX += w + candleGap;
          continue;
        }

        const safeTop = 34;
        const safeBot = effH - 12;
        // Normalize wick top/bottom so inverted price scales NEVER produce negative SVG rect heights
        const wickTopRaw = Math.min(rawH, rawL);
        const wickBotRaw = Math.max(rawH, rawL);
        if (wickBotRaw < safeTop || wickTopRaw > safeBot) {
          cX += w + candleGap;
          continue;
        }
        const clampedHigh = Math.max(safeTop, Math.min(safeBot, wickTopRaw));
        const clampedLow = Math.max(safeTop, Math.min(safeBot, wickBotRaw));
        const bodyTopRaw = Math.min(rawO, rawC);
        const bodyBotRaw = Math.max(rawO, rawC);
        const clampedTop = Math.max(safeTop, Math.min(safeBot, bodyTopRaw));
        const clampedBottom = Math.max(safeTop, Math.min(safeBot, bodyBotRaw));

        if (clampedHigh < minClampedY) minClampedY = clampedHigh;

        laidCandles.push({
          candle: c,
          cx: Math.round(cX + w / 2) + 0.5,
          width: w,
          yOpen: rawO,
          yClose: rawC,
          yHigh: wickTopRaw,
          yLow: wickBotRaw,
          clampedHigh,
          clampedLow,
          clampedTop,
          clampedBottom,
          outOfViewTop: wickTopRaw < safeTop,
          outOfViewBottom: wickBotRaw > safeBot,
        });
        cX += w + candleGap;
      }

      if (laidCandles.length === 0) {
        cursorX += gw + groupGap;
        continue;
      }

      const headerY = Math.max(20, Math.min(effH - 42, minClampedY - (g.countdownText ? 26 : 14)));
      laidOutGroups.push({
        timeframe: g.timeframe,
        label: g.label,
        countdownText: g.countdownText,
        leftX: cursorX,
        rightX: cursorX + gw,
        centerX: cursorX + gw / 2,
        width: gw,
        topY: headerY,
        candles: laidCandles,
      });
      cursorX += gw + groupGap;
    }

    const dividerStroke = isLight ? 'rgba(15, 23, 42, 0.28)' : 'rgba(148, 163, 184, 0.16)';
    const labelText = isLight ? '#0F172A' : '#D1D4DC';
    const timerText = isLight ? '#334155' : '#868993';
    const pillBg = isLight ? '#EEF2FF' : 'rgba(19, 23, 34, 0.88)';
    const pillBorder = isLight ? '#6366F1' : 'rgba(255, 255, 255, 0.12)';
    const tooltipBg = isLight ? '#F8FAFC' : 'rgba(19, 23, 34, 0.92)';
    const hoverGuideOpenCol = isLight ? '#1D4ED8' : '#94A3B8';

    const hoveredCoords =
      hovered && showLevelsOnHover
        ? {
            hY: ctrl.priceToCoordinate(hovered.candle.high),
            oY: ctrl.priceToCoordinate(hovered.candle.open),
            lY: ctrl.priceToCoordinate(hovered.candle.low),
          }
        : null;

    return (
      <svg
        className="chart-htf-candles-svg"
        data-testid="htf-candles-overlay"
        style={{
          position: 'absolute',
          left: `${plotBounds.left}px`,
          top: `${plotBounds.top}px`,
          width: `${effW}px`,
          height: `${effH}px`,
          zIndex: 7,
          overflow: 'visible',
          pointerEvents: 'none',
        }}
      >
        <defs>
          <clipPath id={clipPathId}>
            <rect x={0} y={0} width={effW} height={effH} />
          </clipPath>
        </defs>

        <g clipPath={`url(#${clipPathId})`}>
          {/* Hover H / O / L Projection Guides across chart */}
          {hovered && showLevelsOnHover && hoveredCoords && (() => {
            const accent = hovered.candle.isBullish ? bullFill : bearFill;
            const lines: Array<{ tag: string; y: number | null; price: number; color: string }> = [
              { tag: `${hovered.label} H`, y: hoveredCoords.hY, price: hovered.candle.high, color: accent },
              { tag: `${hovered.label} O`, y: hoveredCoords.oY, price: hovered.candle.open, color: hoverGuideOpenCol },
              { tag: `${hovered.label} L`, y: hoveredCoords.lY, price: hovered.candle.low, color: accent },
            ];
            return (
              <g data-testid="htf-hover-guides">
                {lines.map((ln) => {
                  if (ln.y === null || !Number.isFinite(ln.y) || ln.y < 0 || ln.y > effH) return null;
                  const ySnap = Math.round(ln.y) + 0.5;
                  const txt = `${ln.tag} ${formatPriceLevel(ln.price, effectivePrecision)}`;
                  const tagW = Math.max(76, txt.length * 6.2 + 12);
                  return (
                    <g key={ln.tag}>
                      <line
                        x1={0}
                        y1={ySnap}
                        x2={hovered.anchorX}
                        y2={ySnap}
                        stroke={ln.color}
                        strokeWidth={isLight ? 1.2 : 1}
                        strokeDasharray="3,3"
                        strokeOpacity={isLight ? 0.9 : 0.72}
                      />
                      <rect
                        x={Math.max(8, stripStartX - tagW - 10)}
                        y={ySnap - 8.5}
                        width={tagW}
                        height={17}
                        rx={3.5}
                        fill={tooltipBg}
                        stroke={ln.color}
                        strokeWidth={isLight ? 1.2 : 0.9}
                        strokeOpacity={isLight ? 0.95 : 0.8}
                      />
                      <text
                        x={Math.max(8, stripStartX - tagW - 10) + tagW / 2}
                        y={ySnap}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill={ln.color}
                        fontSize={9.5}
                        fontWeight={600}
                        fontFamily="var(--font-mono, var(--font-ui))"
                      >
                        {txt}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })()}

          {/* Subtle left boundary rail separating main chart from HTF right strip */}
          <line
            x1={Math.round(stripStartX - 6) + 0.5}
            y1={14}
            x2={Math.round(stripStartX - 6) + 0.5}
            y2={effH - 12}
            stroke={dividerStroke}
            strokeWidth={1}
            strokeDasharray="2,4"
          />

          {/* HTF Timeframe Groups */}
          {laidOutGroups.map((grp, gi) => {
            const latestCandle = grp.candles[grp.candles.length - 1]?.candle;
            const latestColor = latestCandle?.isBullish ? bullFill : bearFill;
            const headerH = grp.countdownText ? 24 : 15;
            const headerW = Math.max(grp.width - 2, grp.countdownText ? 52 : 32);

            return (
              <g key={grp.timeframe} data-testid={`htf-group-${grp.timeframe}`}>
                {/* Divider between HTF groups */}
                {gi > 0 && (
                  <line
                    x1={Math.round(grp.leftX - groupGap / 2) + 0.5}
                    y1={Math.max(16, grp.topY - 2)}
                    x2={Math.round(grp.leftX - groupGap / 2) + 0.5}
                    y2={effH - 14}
                    stroke={dividerStroke}
                    strokeWidth={1}
                  />
                )}

                {/* Group Header Badge (TF + Countdown) */}
                <g
                  style={{ pointerEvents: 'auto', cursor: onOpenSettings ? 'pointer' : 'default' }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onOpenSettings?.();
                  }}
                >
                  <rect
                    x={Math.round(grp.centerX - headerW / 2)}
                    y={Math.round(grp.topY - 4)}
                    width={headerW}
                    height={headerH}
                    rx={4}
                    fill={pillBg}
                    stroke={pillBorder}
                    strokeWidth={0.9}
                  />
                  <text
                    x={grp.centerX}
                    y={grp.topY + 4}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={latestCandle ? latestColor : labelText}
                    fontSize={10}
                    fontWeight={700}
                    fontFamily="var(--font-ui)"
                  >
                    {grp.label}
                  </text>
                  {grp.countdownText && (
                    <text
                      x={grp.centerX}
                      y={grp.topY + 14.5}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={timerText}
                      fontSize={8.5}
                      fontWeight={500}
                      fontFamily="var(--font-mono, var(--font-ui))"
                    >
                      {grp.countdownText}
                    </text>
                  )}
                </g>

                {/* Candles inside this HTF group */}
                {grp.candles.map((item) => {
                  const c = item.candle;
                  const fillCol = c.isBullish ? bullFill : bearFill;
                  const borderCol = c.isBullish ? bullBorder : bearBorder;
                  const wickCol = c.isBullish ? bullWick : bearWick;
                  const bodyH = Math.max(2, item.clampedBottom - item.clampedTop);
                  const isHovered =
                    hovered?.candle.bucketKey === c.bucketKey &&
                    hovered?.candle.timeframe === c.timeframe;
                  const bodyOpacity = c.isCurrent
                    ? Math.max(isLight ? 0.88 : 0.3, opacity)
                    : Math.max(isLight ? 0.58 : 0.25, opacity * (isLight ? 0.68 : 0.42));
                  const wickOpacity = c.isCurrent
                    ? Math.max(isLight ? 0.92 : 0.3, opacity)
                    : Math.max(isLight ? 0.68 : 0.3, opacity * (isLight ? 0.78 : 0.55));

                  return (
                    <g
                      key={c.bucketKey}
                      data-testid={`htf-candle-${grp.timeframe}-${c.isCurrent ? 'live' : 'prev'}`}
                      style={{ pointerEvents: 'auto', cursor: 'crosshair' }}
                      onMouseEnter={() =>
                        setHovered({
                          label: grp.label,
                          candle: c,
                          anchorX: item.cx,
                          anchorY: item.clampedTop,
                        })
                      }
                      onMouseLeave={() =>
                        setHovered((prev) =>
                          prev &&
                          prev.candle.bucketKey === c.bucketKey &&
                          prev.candle.timeframe === c.timeframe
                            ? null
                            : prev,
                        )
                      }
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        onOpenSettings?.();
                      }}
                    >
                      {/* Invisible generous hover hit area (guaranteed positive height on normal & inverted scales) */}
                      <rect
                        x={item.cx - item.width / 2 - 3}
                        y={Math.min(item.clampedHigh, item.clampedTop) - 4}
                        width={item.width + 6}
                        height={Math.max(
                          4,
                          Math.max(item.clampedLow, item.clampedBottom) -
                            Math.min(item.clampedHigh, item.clampedTop) +
                            8,
                        )}
                        fill="transparent"
                      />

                      {/* Wick */}
                      <line
                        x1={item.cx}
                        y1={item.clampedHigh}
                        x2={item.cx}
                        y2={item.clampedLow}
                        stroke={wickCol}
                        strokeWidth={c.isCurrent ? 1.4 : 1.1}
                        strokeOpacity={isHovered ? 1 : wickOpacity}
                      />

                      {/* Body */}
                      <rect
                        x={Math.round(item.cx - item.width / 2) + 0.5}
                        y={Math.round(item.clampedTop) + 0.5}
                        width={Math.max(4, item.width - 1)}
                        height={Math.max(2, Math.round(bodyH))}
                        rx={1.2}
                        fill={fillCol}
                        fillOpacity={isHovered ? Math.min(1, opacity + 0.1) : bodyOpacity}
                        stroke={isHovered ? (isLight ? '#0F172A' : '#FFFFFF') : borderCol}
                        strokeWidth={isHovered ? 1.5 : isLight ? 1.25 : 1}
                        strokeOpacity={
                          isHovered
                            ? 0.98
                            : c.isCurrent
                              ? Math.max(isLight ? 0.95 : 0.3, opacity)
                              : Math.max(isLight ? 0.78 : 0.45, opacity * 0.78)
                        }
                      />

                      {/* Optional subtle Open mark on live forming candle */}
                      {showOpenLine && c.isCurrent && item.yOpen >= 34 && item.yOpen <= effH - 12 && (
                        <line
                          x1={item.cx - item.width / 2 - 4}
                          y1={Math.round(item.yOpen) + 0.5}
                          x2={item.cx + item.width / 2 + 4}
                          y2={Math.round(item.yOpen) + 0.5}
                          stroke={isLight ? '#0F172A' : '#E2E8F0'}
                          strokeWidth={1}
                          strokeDasharray="2,2"
                          strokeOpacity={0.75}
                        />
                      )}

                      {/* Off-viewport wick continuation arrows */}
                      {item.outOfViewTop && (
                        <polygon
                          points={`${item.cx},${item.clampedHigh - 4} ${item.cx - 3},${item.clampedHigh + 1} ${item.cx + 3},${item.clampedHigh + 1}`}
                          fill={wickCol}
                          opacity={0.85}
                        />
                      )}
                      {item.outOfViewBottom && (
                        <polygon
                          points={`${item.cx},${item.clampedLow + 4} ${item.cx - 3},${item.clampedLow - 1} ${item.cx + 3},${item.clampedLow - 1}`}
                          fill={wickCol}
                          opacity={0.85}
                        />
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}

          {/* Compact OHLC Inspector Pill on Hover */}
          {hovered && (() => {
            const c = hovered.candle;
            const accent = c.isBullish ? bullFill : bearFill;
            const sign = c.changePct >= 0 ? '+' : '';
            const tag = `${hovered.label} ${c.isCurrent ? 'LIVE' : 'PREV'}`;
            const line1 = `${tag}   ${sign}${c.changePct.toFixed(2)}%`;
            const line2 = `O ${formatPriceLevel(c.open, effectivePrecision)}  H ${formatPriceLevel(c.high, effectivePrecision)}  L ${formatPriceLevel(c.low, effectivePrecision)}  C ${formatPriceLevel(c.close, effectivePrecision)}`;
            const boxW = Math.max(210, Math.round(line2.length * 5.8 + 18));
            const boxH = 38;
            const boxX = Math.max(12, Math.min(effW - boxW - 12, stripStartX - boxW - 14));
            const boxY = Math.max(14, Math.min(effH - boxH - 14, hovered.anchorY - 12));
            return (
              <g data-testid="htf-hover-tooltip">
                <rect
                  x={boxX}
                  y={boxY}
                  width={boxW}
                  height={boxH}
                  rx={6}
                  fill={tooltipBg}
                  stroke={accent}
                  strokeWidth={isLight ? 1.25 : 1}
                  strokeOpacity={isLight ? 0.92 : 0.75}
                />
                <text
                  x={boxX + 9}
                  y={boxY + 13}
                  fill={accent}
                  fontSize={10}
                  fontWeight={700}
                  fontFamily="var(--font-ui)"
                >
                  {line1}
                </text>
                <text
                  x={boxX + 9}
                  y={boxY + 28}
                  fill={labelText}
                  fontSize={9.5}
                  fontWeight={500}
                  fontFamily="var(--font-mono, var(--font-ui))"
                >
                  {line2}
                </text>
              </g>
            );
          })()}
        </g>
      </svg>
    );
  },
);

HtfCandlesOverlay.displayName = 'HtfCandlesOverlay';
