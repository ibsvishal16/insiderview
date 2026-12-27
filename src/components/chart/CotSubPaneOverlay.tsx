import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, ExternalLink } from 'lucide-react';
import { SolidTrashIcon } from '../icons/SolidTrashIcon';
import {
  COT_MARKETS_CATALOG,
  computeCotMarketSummary,
  formatCotContracts,
  formatCotFlowLabel,
  formatCotPlaybookLabel,
  getCotSeriesMeta,
  resolveCotMarketForSymbol,
  resolveCotPairBiasForSymbol,
  snapCotTimeToCandleSec,
  type CandlestickChartController,
  type CotComputedPoint,
  type CotDisplayMetric,
  type CotLookbackWeeks,
  type CotMarketData,
  type CotMarketSummary,
  type CotReportMode,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type { AppThemeId, CanonicalCandle, ChartSettings } from '../../types/market';
import { useControllerViewportSync } from './workspace/useControllerViewportSync';
import type { PlotBounds } from './workspace/drawingRenderTypes';

export interface CotSubPaneOverlayProps {
  candles?: readonly CanonicalCandle[];
  isReplayActive?: boolean;
  chartSettings: ChartSettings;
  updateChartSettings: (partial: Partial<ChartSettings>) => void;
  effectiveInstrumentId?: string;
  selectedSymbol: string;
  appTheme: AppThemeId;
  plotBounds: PlotBounds;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  svgTick: number;
  maxHeightPx?: number;
  onOpenFullCotTab?: () => void;
}

export const CotSubPaneOverlay: React.FC<CotSubPaneOverlayProps> = React.memo(
  ({
    candles,
    isReplayActive = false,
    chartSettings,
    updateChartSettings,
    effectiveInstrumentId,
    selectedSymbol,
    appTheme,
    plotBounds,
    controllerRef,
    svgTick,
    maxHeightPx,
    onOpenFullCotTab,
  }) => {
    const enabled = Boolean(chartSettings.showCotSubPane && !chartSettings.cotSubPaneHidden);
    const selectedIndicatorId = useAppStore((s) => s.selectedIndicatorId);
    const setSelectedIndicatorId = useAppStore((s) => s.setSelectedIndicatorId);
    const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);
    const setSelectedVolumeProfileId = useAppStore((s) => s.setSelectedVolumeProfileId);
    const isCotSelected = selectedIndicatorId === '__overlay:cot';
    const reportMode: CotReportMode = chartSettings.cotReportMode || 'legacy';
    const metric: CotDisplayMetric = chartSettings.cotDisplayMetric || 'net';
    const lookbackWeeks: CotLookbackWeeks = chartSettings.cotLookbackWeeks || 52;
    const savedPaneHeight = Math.max(108, Math.min(280, chartSettings.cotSubPaneHeight || 156));

    const [markets, setMarkets] = useState<CotMarketData[]>([]);
    const [loading, setLoading] = useState(false);
    const [manualMarketId, setManualMarketId] = useState<string | null>(null);
    const [hoveredPt, setHoveredPt] = useState<{ pt: CotComputedPoint; x: number } | null>(null);
    const [dragHeight, setDragHeight] = useState<number | null>(null);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const resizeCleanupRef = useRef<(() => void) | null>(null);

    const rawPaneHeight = dragHeight ?? savedPaneHeight;
    const paneHeight =
      typeof maxHeightPx === 'number' && maxHeightPx > 0
        ? Math.max(76, Math.min(rawPaneHeight, maxHeightPx))
        : rawPaneHeight;

    useEffect(() => {
      return () => {
        resizeCleanupRef.current?.();
        resizeCleanupRef.current = null;
      };
    }, []);

    const autoResolved = useMemo(
      () => resolveCotMarketForSymbol(selectedSymbol, effectiveInstrumentId),
      [selectedSymbol, effectiveInstrumentId],
    );

    // Reset manual market override & stale hover when user switches symbol
    useEffect(() => {
      setHoveredPt(null);
      if (autoResolved) setManualMarketId(null);
    }, [autoResolved?.marketId, selectedSymbol]);

    // Fetch live CFTC dataset once (30m cached in backendClient)
    useEffect(() => {
      if (!enabled) return;
      let cancelled = false;
      setLoading(true);
      void backendClient
        .fetchCotReport()
        .then((res) => {
          if (cancelled) return;
          if (res && Array.isArray(res.markets)) {
            setMarkets(res.markets);
          }
          setLoading(false);
        })
        .catch(() => {
          if (!cancelled) setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }, [enabled]);

    const activeMarketId = manualMarketId || autoResolved?.marketId || 'GOLD';
    const replayCutoffMs =
      isReplayActive && candles && candles.length > 0
        ? candles[candles.length - 1].openTimeMs
        : null;

    // Identify ONLY the 1–3 relevant market legs (base, quote, USD) to avoid recomputing all 15 markets!
    const relevantMarketIds = useMemo(() => {
      const ids = new Set<string>([activeMarketId, 'USD']);
      const raw = String(selectedSymbol || effectiveInstrumentId || '').trim().toUpperCase();
      const bare = raw.includes(':') ? raw.split(':').pop() || raw : raw;
      const alpha = bare.replace(/[^A-Z]/g, '');
      if (alpha.length === 6) {
        ids.add(alpha.slice(0, 3));
        ids.add(alpha.slice(3, 6));
      }
      return ids;
    }, [activeMarketId, selectedSymbol, effectiveInstrumentId]);

    // Compute summaries ONLY for relevant legs, strictly clamped to replayCutoffMs during Bar Replay (zero look-ahead!)
    const relevantSummaries = useMemo(() => {
      const out: CotMarketSummary[] = [];
      for (const m of markets) {
        if (!relevantMarketIds.has(m.market.id)) continue;
        const effectiveData: CotMarketData =
          replayCutoffMs !== null
            ? {
                market: m.market,
                weeks: m.weeks.filter((w) => w.timeMs <= replayCutoffMs),
              }
            : m;
        const s = computeCotMarketSummary(effectiveData, reportMode, lookbackWeeks);
        if (s) out.push(s);
      }
      return out;
    }, [markets, relevantMarketIds, replayCutoffMs, reportMode, lookbackWeeks]);

    const activeSummary = useMemo(
      () =>
        relevantSummaries.find((s) => s.market.id === activeMarketId) ??
        relevantSummaries[0] ??
        null,
      [relevantSummaries, activeMarketId],
    );

    const activePairBias = useMemo(() => {
      if (manualMarketId) {
        const manualSummary = relevantSummaries.find((s) => s.market.id === manualMarketId);
        return manualSummary
          ? resolveCotPairBiasForSymbol(manualSummary.market.defaultChartSymbol, relevantSummaries)
          : null;
      }
      return resolveCotPairBiasForSymbol(selectedSymbol, relevantSummaries, effectiveInstrumentId);
    }, [manualMarketId, relevantSummaries, selectedSymbol, effectiveInstrumentId]);

    // When viewing USD-base pairs (USDJPY, USDCAD, USDCHF) without manual contract override,
    // invert plotted curve so institutional direction moves IN SYNC with pair price!
    const invertPlotCurve = Boolean(!manualMarketId && activePairBias?.inverted);

    const computedSeries = useMemo(() => {
      const rawSeries = activeSummary?.series ?? [];
      if (!invertPlotCurve || rawSeries.length === 0) return rawSeries;
      return rawSeries.map((pt) => ({
        ...pt,
        primaryNet: -pt.primaryNet,
        secondaryNet: -pt.secondaryNet,
        tertiaryNet: -pt.tertiaryNet,
        primaryIndex: Math.round((100 - pt.primaryIndex) * 10) / 10,
        secondaryIndex: Math.round((100 - pt.secondaryIndex) * 10) / 10,
      }));
    }, [activeSummary, invertPlotCurve]);

    const meta = useMemo(
      () => getCotSeriesMeta(reportMode, activeSummary?.market.instModel || 'tff'),
      [reportMode, activeSummary?.market.instModel],
    );

    // Drag-to-resize top border handle (local state while dragging, single store commit on mouseup, unmount-safe!)
    const handleResizeMouseDown = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();
        resizeCleanupRef.current?.();
        const startY = e.clientY;
        const startH = paneHeight;
        let latestH = startH;

        const onMove = (mv: MouseEvent) => {
          latestH = Math.max(108, Math.min(280, Math.round(startH - (mv.clientY - startY))));
          setDragHeight(latestH);
        };
        const cleanup = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          resizeCleanupRef.current = null;
        };
        const onUp = () => {
          cleanup();
          setDragHeight(null);
          if (latestH !== savedPaneHeight) {
            updateChartSettings({ cotSubPaneHeight: latestH });
            void backendClient.saveChartSettings();
          }
        };
        resizeCleanupRef.current = cleanup;
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      },
      [paneHeight, savedPaneHeight, updateChartSettings],
    );

    const plotW = Math.max(120, plotBounds.width || 600);
    const plotLeft = Math.max(0, plotBounds.left || 0);
    const headerH = 26;
    const svgH = Math.max(76, paneHeight - headerH);
    const padT = 8;
    const padB = 8;
    const drawH = Math.max(40, svgH - padT - padB);

    const viewportSyncTick = useControllerViewportSync(controllerRef, enabled, selectedSymbol);

    // Synchronize weekly COT step-line points onto exact chart X coordinates via candle-snapped timeToCoordinate
    const projected = useMemo(() => {
      void svgTick;
      void viewportSyncTick;
      if (!enabled || computedSeries.length === 0) return null;
      const ctrl = controllerRef.current;

      const visiblePts: Array<{ x: number; pt: CotComputedPoint }> = [];
      const hasCandles = Boolean(candles && candles.length > 0);

      if (ctrl) {
        for (const pt of computedSeries) {
          // Snap Tuesday CFTC cutoff to nearest actual candle openTimeMs so 1W (Monday bars) & 1D Forex (21:00/22:00Z bars)
          // ALWAYS resolve exact pixel X coordinates instead of returning null!
          const lookupSec = hasCandles
            ? snapCotTimeToCandleSec(pt.timeMs, candles!)
            : Math.floor(pt.timeMs / 1000);
          if (lookupSec === null) continue;
          const rawX = ctrl.timeToCoordinate(lookupSec);
          if (rawX !== null && Number.isFinite(rawX)) {
            // `timeToCoordinate` is already plot-relative [0..plotW] (SVG is positioned at `left: plotLeft`)
            visiblePts.push({ x: rawX, pt });
          }
        }
      }

      // If current chart timeframe is very zoomed-in (e.g. 5m / 15m showing only 2 days, so <2 weekly timestamps fall on screen),
      // show the recent 26W–52W COT trend proportionally across the pane with an indicator note so the pane is NEVER blank!
      let syncMode: 'ALIGNED' | 'CONTEXT_52W' = 'ALIGNED';
      let pts = visiblePts.filter((p) => p.x >= -140 && p.x <= plotW + 140);
      if (pts.length < 2) {
        syncMode = 'CONTEXT_52W';
        const tail = computedSeries.slice(-52);
        pts = tail.map((pt, idx) => ({
          x: tail.length <= 1 ? plotW / 2 : (idx / (tail.length - 1)) * plotW,
          pt,
        }));
      }

      if (pts.length === 0) return null;

      let minY = 0;
      let maxY = 100;
      if (metric === 'net') {
        minY = Infinity;
        maxY = -Infinity;
        for (const item of pts) {
          const p = item.pt;
          if (p.primaryNet < minY) minY = p.primaryNet;
          if (p.primaryNet > maxY) maxY = p.primaryNet;
          if (p.secondaryNet < minY) minY = p.secondaryNet;
          if (p.secondaryNet > maxY) maxY = p.secondaryNet;
          if (p.tertiaryNet < minY) minY = p.tertiaryNet;
          if (p.tertiaryNet > maxY) maxY = p.tertiaryNet;
        }
        minY = Math.min(minY, 0);
        maxY = Math.max(maxY, 0);
        const span = Math.max(100, maxY - minY);
        minY -= span * 0.1;
        maxY += span * 0.1;
      }

      const yOf = (val: number) => {
        const span = Math.max(1e-6, maxY - minY);
        return padT + drawH - ((val - minY) / span) * drawH;
      };

      // Step-after path matches official weekly Tuesday-to-Tuesday CFTC positioning on price charts!
      const buildStepPath = (getter: (p: CotComputedPoint) => number) => {
        const segs: string[] = [];
        for (let i = 0; i < pts.length; i++) {
          const x = pts[i].x;
          const y = yOf(getter(pts[i].pt));
          if (i === 0) {
            segs.push(`M${x.toFixed(1)},${y.toFixed(1)}`);
          } else {
            const prevY = yOf(getter(pts[i - 1].pt));
            segs.push(`L${x.toFixed(1)},${prevY.toFixed(1)} L${x.toFixed(1)},${y.toFixed(1)}`);
          }
        }
        // Extend the latest weekly reading cleanly to the right edge in aligned mode
        const last = pts[pts.length - 1];
        if (syncMode === 'ALIGNED' && last.x < plotW) {
          const lastY = yOf(getter(last.pt));
          segs.push(`L${plotW.toFixed(1)},${lastY.toFixed(1)}`);
        }
        return segs.join(' ');
      };

      const primaryPath = buildStepPath((p) => (metric === 'net' ? p.primaryNet : p.primaryIndex));
      const secondaryPath = buildStepPath((p) => (metric === 'net' ? p.secondaryNet : p.secondaryIndex));
      const tertiaryPath = metric === 'net' ? buildStepPath((p) => p.tertiaryNet) : '';
      const zeroY = yOf(metric === 'net' ? 0 : 50);

      const ticks =
        metric === 'net'
          ? [maxY, 0, minY]
          : [85, 50, 15];

      return { pts, syncMode, minY, maxY, yOf, zeroY, primaryPath, secondaryPath, tertiaryPath, ticks };
    }, [enabled, computedSeries, candles, controllerRef, svgTick, viewportSyncTick, plotLeft, plotW, drawH, metric]);

    if (!enabled) return null;

    const isLight = appTheme === 'light';
    const isMidnight = appTheme === 'midnight';
    const isNebula = appTheme === 'nebula';
    const paneBg = isLight ? '#FFFFFF' : isNebula ? '#060917' : isMidnight ? '#090D16' : '#131722';
    const borderCol = isLight ? '#E0E3EB' : isNebula ? '#1B2342' : isMidnight ? '#1C263B' : '#262C3C';
    const textCol = isLight ? '#131722' : '#D1D4DC';
    const mutedCol = isLight ? '#6A6D78' : '#787B86';
    const gridCol = isLight ? 'rgba(19, 23, 34, 0.08)' : 'rgba(148, 163, 184, 0.11)';

    const displayPt =
      hoveredPt?.pt ??
      (computedSeries.length > 0 ? computedSeries[computedSeries.length - 1] : null);

    // O(log N) binary search hover lookup across sorted projected X coordinates
    const handleSvgMove = (e: React.MouseEvent<SVGSVGElement>) => {
      if (!projected || projected.pts.length === 0) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const arr = projected.pts;
      let lo = 0;
      let hi = arr.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (arr[mid].x < mx) lo = mid + 1;
        else hi = mid;
      }
      const candA = arr[lo];
      const candB = lo > 0 ? arr[lo - 1] : null;
      const nearest =
        candB && Math.abs(candB.x - mx) <= Math.abs(candA.x - mx) ? candB : candA;
      setHoveredPt({ pt: nearest.pt, x: nearest.x });
    };

    const setAndSave = (partial: Partial<ChartSettings>) => {
      updateChartSettings(partial);
      void backendClient.saveChartSettings();
    };

    return (
      <div
        ref={containerRef}
        data-testid="cot-subpane-overlay"
        aria-selected={isCotSelected}
        onMouseDown={(e) => {
          e.stopPropagation();
          setSelectedIndicatorId('__overlay:cot');
          setSelectedDrawingId(null);
          setSelectedVolumeProfileId(null);
        }}
        style={{
          position: 'relative',
          width: '100%',
          height: `${paneHeight}px`,
          flexShrink: 0,
          backgroundColor: paneBg,
          borderTop: isCotSelected ? '2px solid #2962FF' : `1px solid ${borderCol}`,
          boxShadow: isCotSelected ? 'inset 0 0 0 1px rgba(41, 98, 255, 0.35)' : undefined,
          display: 'flex',
          flexDirection: 'column',
          userSelect: 'none',
          fontFamily: 'var(--font-ui)',
          overflow: 'hidden',
        }}
      >
        {/* Top Drag-to-Resize Handle */}
        <div
          title="Drag to resize COT pane"
          onMouseDown={handleResizeMouseDown}
          style={{
            position: 'absolute',
            top: -2,
            left: 0,
            right: 0,
            height: 6,
            cursor: 'ns-resize',
            zIndex: 12,
          }}
        />

        {/* Compact TradingView-Style Sub-Pane Header */}
        <div
          style={{
            height: headerH,
            padding: '0 10px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            borderBottom: `1px solid ${borderCol}`,
            fontSize: 11,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, overflow: 'hidden' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 700, color: textCol, flexShrink: 0 }}>
              <BarChart3 size={12} color="#2962FF" />
              <span>COT</span>
            </span>

            {/* Market Selector (auto-matched to active symbol, overrideable anytime) */}
            <select
              aria-label="COT Market"
              data-testid="cot-subpane-market-select"
              value={activeMarketId}
              onChange={(e) => setManualMarketId(e.target.value)}
              style={{
                backgroundColor: isLight ? '#F1F5F9' : isNebula ? '#10162E' : '#1B2232',
                color: textCol,
                border: `1px solid ${borderCol}`,
                borderRadius: 4,
                fontSize: 10.5,
                fontWeight: 700,
                padding: '1px 4px',
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              {COT_MARKETS_CATALOG.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.shortLabel} ({m.exchange})
                </option>
              ))}
            </select>

            {activePairBias && (() => {
              const isBull = activePairBias.direction === 'BULLISH';
              const isBear = activePairBias.direction === 'BEARISH';
              const isWarn =
                activePairBias.playbook === 'BUY_PULLBACK_CROWDED' ||
                activePairBias.playbook === 'SELL_RALLY_CROWDED';
              const fg = isWarn
                ? '#F59E0B'
                : isBull
                  ? '#089981'
                  : isBear
                    ? '#F23645'
                    : mutedCol;
              const bg = isWarn
                ? 'rgba(245, 158, 11, 0.14)'
                : isBull
                  ? 'rgba(8, 153, 129, 0.14)'
                  : isBear
                    ? 'rgba(242, 54, 69, 0.14)'
                    : 'rgba(148, 163, 184, 0.12)';
              return (
                <span
                  data-testid="cot-subpane-bias-pill"
                  title={`${activePairBias.pair} Institutional Bias: ${activePairBias.rationale}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 10,
                    fontWeight: 700,
                    padding: '1px 6px',
                    borderRadius: 999,
                    backgroundColor: bg,
                    color: fg,
                    border: `1px solid ${fg}44`,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  <span>
                    {activePairBias.pair} {activePairBias.direction} ({activePairBias.score > 0 ? `+${activePairBias.score}` : activePairBias.score})
                  </span>
                  <span style={{ opacity: 0.75 }}>·</span>
                  <span>{formatCotPlaybookLabel(activePairBias.playbook)}</span>
                  <span style={{ opacity: 0.65 }}>· {formatCotFlowLabel(activePairBias.flowRegime)}</span>
                </span>
              );
            })()}

              {invertPlotCurve && (
                <span
                  data-testid="cot-subpane-inverted-badge"
                  title="Plotted curve is inverted to match pair price direction"
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    padding: '1px 5px',
                    borderRadius: 3,
                    backgroundColor: 'rgba(41, 98, 255, 0.12)',
                    color: '#2962FF',
                    flexShrink: 0,
                  }}
                >
                  Pair-Aligned
                </span>
              )}

            {projected?.syncMode === 'CONTEXT_52W' && (
              <span
                title="Active intraday chart covers less than 2 weekly CFTC reports — displaying trailing 52W COT trend"
                style={{
                  fontSize: 9.5,
                  fontWeight: 600,
                  padding: '1px 5px',
                  borderRadius: 3,
                  backgroundColor: 'rgba(41, 98, 255, 0.12)',
                  color: '#2962FF',
                  flexShrink: 0,
                }}
              >
                52W Context
              </span>
            )}

            {/* Live Series Legend Readout */}
            {displayPt && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, overflow: 'hidden', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                <span style={{ color: mutedCol, fontSize: 10 }}>{displayPt.date}</span>
                <span>
                  <span style={{ color: mutedCol }}>{meta.primaryShort} </span>
                  <strong style={{ color: meta.primaryColor }}>
                    {metric === 'net'
                      ? formatCotContracts(displayPt.primaryNet, true)
                      : `${displayPt.primaryIndex.toFixed(1)}%`}
                  </strong>
                </span>
                <span>
                  <span style={{ color: mutedCol }}>{meta.secondaryShort} </span>
                  <strong style={{ color: meta.secondaryColor }}>
                    {metric === 'net'
                      ? formatCotContracts(displayPt.secondaryNet, true)
                      : `${displayPt.secondaryIndex.toFixed(1)}%`}
                  </strong>
                </span>
                {metric === 'net' && (
                  <span>
                    <span style={{ color: mutedCol }}>{meta.tertiaryShort} </span>
                    <strong style={{ color: meta.tertiaryColor }}>
                      {formatCotContracts(displayPt.tertiaryNet, true)}
                    </strong>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Right Quick Mode & Metric Controls */}
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              data-testid="cot-subpane-mode-btn"
              title="Switch between Legacy (Specs/Comm) and TFF/Disaggregated (Hedge Funds)"
              onClick={() =>
                setAndSave({
                  cotReportMode: reportMode === 'legacy' ? 'institutional' : 'legacy',
                })
              }
              style={{
                padding: '1px 6px',
                borderRadius: 3,
                border: `1px solid ${borderCol}`,
                backgroundColor: isLight ? '#F8FAFC' : '#1B2232',
                color: textCol,
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {reportMode === 'legacy' ? 'Legacy' : 'TFF/Disagg'}
            </button>

            <button
              type="button"
              data-testid="cot-subpane-metric-btn"
              title="Toggle between Net Contracts and COT Index (0-100%)"
              onClick={() =>
                setAndSave({
                  cotDisplayMetric: metric === 'net' ? 'cot_index' : 'net',
                })
              }
              style={{
                padding: '1px 6px',
                borderRadius: 3,
                border: `1px solid ${borderCol}`,
                backgroundColor: metric === 'cot_index' ? 'rgba(41,98,255,0.16)' : isLight ? '#F8FAFC' : '#1B2232',
                color: metric === 'cot_index' ? '#2962FF' : textCol,
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {metric === 'net' ? 'Net Pos' : `COT Idx ${lookbackWeeks}W`}
            </button>

            {onOpenFullCotTab && (
              <button
                type="button"
                data-testid="cot-subpane-open-tab"
                title="Open Full COT Report Dashboard Tab"
                onClick={onOpenFullCotTab}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '1px 6px',
                  borderRadius: 3,
                  border: `1px solid ${borderCol}`,
                  backgroundColor: 'transparent',
                  color: mutedCol,
                  fontSize: 10,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <ExternalLink size={10} />
              </button>
            )}

            <button
              type="button"
              data-testid="cot-subpane-close-btn"
              title="Close COT Sub-Pane"
              onClick={() => setAndSave({ showCotSubPane: false })}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 20,
                height: 20,
                borderRadius: 3,
                border: 'none',
                backgroundColor: 'transparent',
                color: mutedCol,
                cursor: 'pointer',
              }}
            >
              <SolidTrashIcon size={12} />
            </button>
          </div>
        </div>

        {/* Plot Canvas + Right Price-Scale Gutter */}
        <div style={{ position: 'relative', flex: 1, minHeight: 0, width: '100%' }}>
          {loading && !projected ? (
            <div
              style={{
                height: '100%',
                display: 'grid',
                placeItems: 'center',
                color: mutedCol,
                fontSize: 11.5,
              }}
            >
              Syncing CFTC COT weekly positioning…
            </div>
          ) : !projected ? (
            <div
              style={{
                height: '100%',
                display: 'grid',
                placeItems: 'center',
                color: mutedCol,
                fontSize: 11.5,
              }}
            >
              COT data unavailable right now — open COT tab to retry.
            </div>
          ) : (
            <>
              <svg
                data-testid="cot-subpane-svg"
                width={plotW}
                height={svgH}
                onMouseMove={handleSvgMove}
                onMouseLeave={() => setHoveredPt(null)}
                style={{
                  position: 'absolute',
                  left: `${plotLeft}px`,
                  top: 0,
                  width: `${plotW}px`,
                  height: `${svgH}px`,
                  display: 'block',
                  cursor: 'crosshair',
                }}
              >
                {/* Extreme zones in COT Index mode */}
                {metric === 'cot_index' && (
                  <>
                    <rect
                      x={0}
                      y={projected.yOf(100)}
                      width={plotW}
                      height={Math.max(0, projected.yOf(85) - projected.yOf(100))}
                      fill="rgba(16, 185, 129, 0.11)"
                    />
                    <rect
                      x={0}
                      y={projected.yOf(15)}
                      width={plotW}
                      height={Math.max(0, projected.yOf(0) - projected.yOf(15))}
                      fill="rgba(242, 54, 69, 0.11)"
                    />
                  </>
                )}

                {/* Grid Lines */}
                {projected.ticks.map((val, idx) => {
                  const y = projected.yOf(val);
                  const isRef = metric === 'net' ? Math.abs(val) < 1e-3 : val === 50;
                  return (
                    <line
                      key={`g-${idx}`}
                      x1={0}
                      y1={y}
                      x2={plotW}
                      y2={y}
                      stroke={isRef ? (isLight ? 'rgba(19,23,34,0.28)' : 'rgba(148,163,184,0.34)') : gridCol}
                      strokeDasharray={isRef ? '4 3' : undefined}
                      strokeWidth={1}
                    />
                  );
                })}

                {/* Step Lines */}
                {projected.tertiaryPath && (
                  <path
                    d={projected.tertiaryPath}
                    fill="none"
                    stroke={meta.tertiaryColor}
                    strokeWidth={1.2}
                    strokeOpacity={0.82}
                  />
                )}
                <path
                  d={projected.secondaryPath}
                  fill="none"
                  stroke={meta.secondaryColor}
                  strokeWidth={1.6}
                  strokeOpacity={0.92}
                />
                <path
                  d={projected.primaryPath}
                  fill="none"
                  stroke={meta.primaryColor}
                  strokeWidth={2}
                />

                {/* Hover Crosshair */}
                {hoveredPt && (
                  <line
                    x1={hoveredPt.x}
                    y1={0}
                    x2={hoveredPt.x}
                    y2={svgH}
                    stroke={mutedCol}
                    strokeDasharray="3 3"
                    strokeWidth={1}
                  />
                )}
              </svg>

              {/* Right Axis Gutter aligned with Main Chart Price Axis */}
              <div
                style={{
                  position: 'absolute',
                  left: `${plotLeft + plotW}px`,
                  right: 0,
                  top: 0,
                  bottom: 0,
                  borderLeft: `1px solid ${borderCol}`,
                  pointerEvents: 'none',
                  overflow: 'hidden',
                }}
              >
                {projected.ticks.map((val, idx) => {
                  const y = projected.yOf(val);
                  return (
                    <span
                      key={`lbl-${idx}`}
                      style={{
                        position: 'absolute',
                        left: 6,
                        top: Math.max(2, Math.min(svgH - 14, y - 6)),
                        fontSize: 9.5,
                        color: mutedCol,
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {metric === 'net' ? formatCotContracts(val, true) : `${Math.round(val)}%`}
                    </span>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    );
  },
);
CotSubPaneOverlay.displayName = 'CotSubPaneOverlay';
