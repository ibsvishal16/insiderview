import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BarChart3,
  Eye,
  EyeOff,
  ExternalLink,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  computeCotMarketSummary,
  computeCotPairBiasMatrix,
  formatCotAlignmentLabel,
  formatCotBiasLabel,
  formatCotContracts,
  formatCotFlowLabel,
  formatCotPlaybookLabel,
  getCotSeriesMeta,
  resolveCotMarketForSymbol,
  type CotComputedPoint,
  type CotDisplayMetric,
  type CotLookbackWeeks,
  type CotMarketCategory,
  type CotMarketData,
  type CotMarketSummary,
  type CotPairBiasItem,
  type CotPlaybookAction,
  type CotReportMode,
  type CotSentimentBias,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';

type CategoryFilter = 'ALL' | CotMarketCategory;
type SortColumn = 'market' | 'primaryNet' | 'wowDelta' | 'openInterest' | 'cotIndex';
type DashboardViewMode = 'bias_matrix' | 'contracts';

function getPlaybookStyle(
  playbook: CotPlaybookAction,
  isLight: boolean,
): { fg: string; bg: string; border: string } {
  switch (playbook) {
    case 'BUY_DIPS':
      return {
        fg: isLight ? '#047857' : '#34D399',
        bg: isLight ? 'rgba(16, 185, 129, 0.14)' : 'rgba(16, 185, 129, 0.18)',
        border: isLight ? 'rgba(5, 150, 105, 0.36)' : 'rgba(52, 211, 153, 0.40)',
      };
    case 'BUY_PULLBACK_CROWDED':
      return {
        fg: isLight ? '#B45309' : '#FBBF24',
        bg: isLight ? 'rgba(245, 158, 11, 0.14)' : 'rgba(245, 158, 11, 0.18)',
        border: isLight ? 'rgba(217, 119, 6, 0.36)' : 'rgba(251, 191, 36, 0.42)',
      };
    case 'SELL_RALLIES':
      return {
        fg: isLight ? '#B91C1C' : '#FB7185',
        bg: isLight ? 'rgba(242, 54, 69, 0.14)' : 'rgba(242, 54, 69, 0.18)',
        border: isLight ? 'rgba(220, 38, 38, 0.36)' : 'rgba(251, 113, 133, 0.42)',
      };
    case 'SELL_RALLY_CROWDED':
      return {
        fg: isLight ? '#C2410C' : '#FB923C',
        bg: isLight ? 'rgba(249, 115, 22, 0.14)' : 'rgba(249, 115, 22, 0.18)',
        border: isLight ? 'rgba(234, 88, 12, 0.36)' : 'rgba(251, 146, 60, 0.42)',
      };
    default:
      return {
        fg: isLight ? '#475569' : '#94A3B8',
        bg: isLight ? 'rgba(100, 116, 139, 0.10)' : 'rgba(148, 163, 184, 0.12)',
        border: isLight ? 'rgba(100, 116, 139, 0.24)' : 'rgba(148, 163, 184, 0.24)',
      };
  }
}

const CATEGORY_TABS: ReadonlyArray<{ id: CategoryFilter; label: string }> = [
  { id: 'ALL', label: 'All Markets' },
  { id: 'COMMODITIES', label: 'Commodities' },
  { id: 'FOREX', label: 'Forex' },
  { id: 'CRYPTO', label: 'Crypto' },
  { id: 'INDICES', label: 'Indices' },
];

const LOOKBACK_OPTIONS: ReadonlyArray<{ weeks: CotLookbackWeeks; label: string }> = [
  { weeks: 26, label: '26W' },
  { weeks: 52, label: '52W' },
  { weeks: 156, label: '3Y' },
];

function getBiasColors(bias: CotSentimentBias, isLight: boolean): { fg: string; bg: string; border: string } {
  switch (bias) {
    case 'EXTREME_BULLISH':
      return {
        fg: isLight ? '#047857' : '#34D399',
        bg: isLight ? 'rgba(16, 185, 129, 0.14)' : 'rgba(16, 185, 129, 0.18)',
        border: isLight ? 'rgba(5, 150, 105, 0.35)' : 'rgba(52, 211, 153, 0.42)',
      };
    case 'BULLISH':
      return {
        fg: isLight ? '#089981' : '#10B981',
        bg: isLight ? 'rgba(8, 153, 129, 0.10)' : 'rgba(16, 185, 129, 0.12)',
        border: isLight ? 'rgba(8, 153, 129, 0.25)' : 'rgba(16, 185, 129, 0.28)',
      };
    case 'EXTREME_BEARISH':
      return {
        fg: isLight ? '#B91C1C' : '#FB7185',
        bg: isLight ? 'rgba(242, 54, 69, 0.14)' : 'rgba(242, 54, 69, 0.18)',
        border: isLight ? 'rgba(220, 38, 38, 0.35)' : 'rgba(251, 113, 133, 0.42)',
      };
    case 'BEARISH':
      return {
        fg: isLight ? '#DC2626' : '#F23645',
        bg: isLight ? 'rgba(242, 54, 69, 0.10)' : 'rgba(242, 54, 69, 0.12)',
        border: isLight ? 'rgba(242, 54, 69, 0.25)' : 'rgba(242, 54, 69, 0.28)',
      };
    default:
      return {
        fg: isLight ? '#475569' : '#94A3B8',
        bg: isLight ? 'rgba(100, 116, 139, 0.10)' : 'rgba(148, 163, 184, 0.12)',
        border: isLight ? 'rgba(100, 116, 139, 0.22)' : 'rgba(148, 163, 184, 0.24)',
      };
  }
}

interface CotHistoryChartProps {
  summary: CotMarketSummary;
  mode: CotReportMode;
  metric: CotDisplayMetric;
  isLight: boolean;
  borderCol: string;
  textCol: string;
  mutedCol: string;
  cardBg: string;
}

const CotHistoryChart: React.FC<CotHistoryChartProps> = React.memo(
  ({ summary, mode, metric, isLight, borderCol, textCol, mutedCol, cardBg }) => {
    const [hoverIdx, setHoverIdx] = useState<number | null>(null);
    const [chartW, setChartW] = useState<number>(920);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const svgRef = useRef<SVGSVGElement | null>(null);
    const meta = useMemo(
      () => getCotSeriesMeta(mode, summary.market.instModel),
      [mode, summary.market.instModel],
    );

    // Track real pixel container width so SVG text & markers render razor-sharp 1:1 (never stretched!)
    useEffect(() => {
      const el = wrapRef.current;
      if (!el) return;
      const updateW = () => {
        const w = Math.round(el.clientWidth);
        if (w >= 260) setChartW(w);
      };
      updateW();
      if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(updateW);
        ro.observe(el);
        return () => ro.disconnect();
      }
      return undefined;
    }, []);

    const points = summary.series;
    const width = chartW;
    const height = 210;
    const padL = 12;
    const padR = 64;
    const padT = 14;
    const padB = 26;
    const plotW = Math.max(120, width - padL - padR);
    const plotH = height - padT - padB;

    const layout = useMemo(() => {
      if (points.length === 0) return null;
      const n = points.length;
      const xOf = (i: number) =>
        n <= 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW;

      let minY = 0;
      let maxY = 100;
      if (metric === 'net') {
        minY = Infinity;
        maxY = -Infinity;
        for (const pt of points) {
          if (pt.primaryNet < minY) minY = pt.primaryNet;
          if (pt.primaryNet > maxY) maxY = pt.primaryNet;
          if (pt.secondaryNet < minY) minY = pt.secondaryNet;
          if (pt.secondaryNet > maxY) maxY = pt.secondaryNet;
          if (pt.tertiaryNet < minY) minY = pt.tertiaryNet;
          if (pt.tertiaryNet > maxY) maxY = pt.tertiaryNet;
        }
        minY = Math.min(minY, 0);
        maxY = Math.max(maxY, 0);
        const span = Math.max(100, maxY - minY);
        minY -= span * 0.08;
        maxY += span * 0.08;
      }

      const yOf = (val: number) => {
        const span = Math.max(1e-6, maxY - minY);
        return padT + plotH - ((val - minY) / span) * plotH;
      };

      const buildLine = (getter: (pt: CotComputedPoint) => number) =>
        points
          .map((pt, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(getter(pt)).toFixed(1)}`)
          .join(' ');

      const primaryPath = buildLine((p) => (metric === 'net' ? p.primaryNet : p.primaryIndex));
      const secondaryPath = buildLine((p) => (metric === 'net' ? p.secondaryNet : p.secondaryIndex));
      const tertiaryPath = metric === 'net' ? buildLine((p) => p.tertiaryNet) : '';

      const zeroY = yOf(metric === 'net' ? 0 : 50);
      const areaPath =
        points.length >= 2
          ? `${primaryPath} L${xOf(points.length - 1).toFixed(1)},${zeroY.toFixed(1)} L${xOf(0).toFixed(1)},${zeroY.toFixed(1)} Z`
          : '';

      const yTicks =
        metric === 'net'
          ? [maxY, maxY * 0.5, 0, minY * 0.5, minY].filter(
              (v, idx, arr) => idx === 0 || Math.abs(v - arr[idx - 1]) > (maxY - minY) * 0.12,
            )
          : [100, 85, 50, 15, 0];

      const xTickCount = Math.min(6, n);
      const xTicks: Array<{ idx: number; x: number; label: string }> = [];
      for (let t = 0; t < xTickCount; t++) {
        const idx = xTickCount === 1 ? 0 : Math.round((t / (xTickCount - 1)) * (n - 1));
        xTicks.push({ idx, x: xOf(idx), label: points[idx].date.slice(0, 7) });
      }

      return { xOf, yOf, primaryPath, secondaryPath, tertiaryPath, areaPath, zeroY, yTicks, xTicks };
    }, [points, metric, plotW, plotH]);

    const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
      if (!svgRef.current || points.length === 0) return;
      const rect = svgRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const relX = ((e.clientX - rect.left) / rect.width) * width;
      const clamped = Math.max(padL, Math.min(padL + plotW, relX));
      const ratio = plotW > 0 ? (clamped - padL) / plotW : 0;
      const idx = Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1))));
      setHoverIdx(idx);
    };

    if (!layout || points.length === 0) {
      return (
        <div style={{ padding: 28, textAlign: 'center', color: mutedCol, fontSize: 12 }}>
          No historical COT data available for this market.
        </div>
      );
    }

    const activePt = hoverIdx !== null ? points[hoverIdx] : points[points.length - 1];
    const activeIdx = hoverIdx !== null ? hoverIdx : points.length - 1;
    const gridStroke = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.10)';

    return (
      <div ref={wrapRef} style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
        {/* Legend + Hover Readout Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            fontSize: 11.5,
            padding: '2px 2px 0',
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700, color: textCol, fontVariantNumeric: 'tabular-nums' }}>
              {activePt.date}
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span style={{ width: 9, height: 3, borderRadius: 2, backgroundColor: meta.primaryColor }} />
              <span style={{ color: mutedCol }}>{meta.primaryShort}:</span>
              <strong style={{ color: meta.primaryColor, fontVariantNumeric: 'tabular-nums' }}>
                {metric === 'net'
                  ? formatCotContracts(activePt.primaryNet, true)
                  : `${activePt.primaryIndex.toFixed(1)}%`}
              </strong>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span style={{ width: 9, height: 3, borderRadius: 2, backgroundColor: meta.secondaryColor }} />
              <span style={{ color: mutedCol }}>{meta.secondaryShort}:</span>
              <strong style={{ color: meta.secondaryColor, fontVariantNumeric: 'tabular-nums' }}>
                {metric === 'net'
                  ? formatCotContracts(activePt.secondaryNet, true)
                  : `${activePt.secondaryIndex.toFixed(1)}%`}
              </strong>
            </span>
            {metric === 'net' && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 9, height: 3, borderRadius: 2, backgroundColor: meta.tertiaryColor }} />
                <span style={{ color: mutedCol }}>{meta.tertiaryShort}:</span>
                <strong style={{ color: meta.tertiaryColor, fontVariantNumeric: 'tabular-nums' }}>
                  {formatCotContracts(activePt.tertiaryNet, true)}
                </strong>
              </span>
            )}
          </div>
          <span style={{ color: mutedCol, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
            OI: <strong style={{ color: textCol }}>{formatCotContracts(activePt.openInterest)}</strong> · L:{' '}
            <strong style={{ color: '#089981' }}>{formatCotContracts(activePt.primaryLong)}</strong> / S:{' '}
            <strong style={{ color: '#F23645' }}>{formatCotContracts(activePt.primaryShort)}</strong>
          </span>
        </div>

        <svg
          ref={svgRef}
          data-testid="cot-history-svg"
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
          style={{
            width: '100%',
            height: `${height}px`,
            display: 'block',
            borderRadius: 6,
            backgroundColor: cardBg,
            border: `1px solid ${borderCol}`,
            cursor: 'crosshair',
          }}
        >
          {/* Extreme Bands for COT Index */}
          {metric === 'cot_index' && (
            <>
              <rect
                x={padL}
                y={layout.yOf(100)}
                width={plotW}
                height={Math.max(0, layout.yOf(85) - layout.yOf(100))}
                fill={isLight ? 'rgba(16, 185, 129, 0.10)' : 'rgba(16, 185, 129, 0.12)'}
              />
              <rect
                x={padL}
                y={layout.yOf(15)}
                width={plotW}
                height={Math.max(0, layout.yOf(0) - layout.yOf(15))}
                fill={isLight ? 'rgba(242, 54, 69, 0.10)' : 'rgba(242, 54, 69, 0.12)'}
              />
            </>
          )}

          {/* Horizontal Grid + Right Price Scale */}
          {layout.yTicks.map((val, idx) => {
            const y = layout.yOf(val);
            const isZero = metric === 'net' ? Math.abs(val) < 1e-3 : val === 50;
            return (
              <g key={`yt-${idx}`}>
                <line
                  x1={padL}
                  y1={y}
                  x2={padL + plotW}
                  y2={y}
                  stroke={isZero ? (isLight ? 'rgba(15,23,42,0.28)' : 'rgba(148,163,184,0.34)') : gridStroke}
                  strokeDasharray={isZero ? '4 3' : undefined}
                  strokeWidth={isZero ? 1.1 : 1}
                />
                <text
                  x={padL + plotW + 6}
                  y={y + 3.5}
                  fill={mutedCol}
                  fontSize={10}
                  fontFamily="var(--font-ui)"
                >
                  {metric === 'net' ? formatCotContracts(val, true) : `${Math.round(val)}%`}
                </text>
              </g>
            );
          })}

          {/* Primary Net Subtle Fill */}
          {layout.areaPath && (
            <path d={layout.areaPath} fill={meta.primaryColor} fillOpacity={isLight ? 0.08 : 0.12} />
          )}

          {/* Series Polylines */}
          {layout.tertiaryPath && (
            <path
              d={layout.tertiaryPath}
              fill="none"
              stroke={meta.tertiaryColor}
              strokeWidth={1.35}
              strokeOpacity={0.85}
            />
          )}
          <path
            d={layout.secondaryPath}
            fill="none"
            stroke={meta.secondaryColor}
            strokeWidth={1.8}
            strokeOpacity={0.92}
          />
          <path
            d={layout.primaryPath}
            fill="none"
            stroke={meta.primaryColor}
            strokeWidth={2.2}
          />

          {/* Hover Vertical Crosshair + Active Markers */}
          {hoverIdx !== null && (
            <g>
              <line
                x1={layout.xOf(activeIdx)}
                y1={padT}
                x2={layout.xOf(activeIdx)}
                y2={padT + plotH}
                stroke={mutedCol}
                strokeDasharray="3 3"
                strokeWidth={1}
              />
              <circle
                cx={layout.xOf(activeIdx)}
                cy={layout.yOf(metric === 'net' ? activePt.primaryNet : activePt.primaryIndex)}
                r={4}
                fill={meta.primaryColor}
                stroke={cardBg}
                strokeWidth={1.5}
              />
              <circle
                cx={layout.xOf(activeIdx)}
                cy={layout.yOf(metric === 'net' ? activePt.secondaryNet : activePt.secondaryIndex)}
                r={3.5}
                fill={meta.secondaryColor}
                stroke={cardBg}
                strokeWidth={1.5}
              />
            </g>
          )}

          {/* X-Axis Dates */}
          {layout.xTicks.map((t) => (
            <text
              key={`xt-${t.idx}`}
              x={t.x}
              y={height - 7}
              textAnchor="middle"
              fill={mutedCol}
              fontSize={10}
              fontFamily="var(--font-ui)"
            >
              {t.label}
            </text>
          ))}
        </svg>
      </div>
    );
  },
);
CotHistoryChart.displayName = 'CotHistoryChart';

export const CotReportPanel: React.FC = () => {
  const appTheme = useAppStore((s) => s.appTheme);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const instruments = useAppStore((s) => s.instruments);
  const setSelectedInstrument = useAppStore((s) => s.setSelectedInstrument);
  const setSelectedSymbol = useAppStore((s) => s.setSelectedSymbol);
  const setActiveWorkspace = useAppStore((s) => s.setActiveWorkspace);

  const isLight = appTheme === 'light';
  const isMidnight = appTheme === 'midnight';
  const isNebula = appTheme === 'nebula';

  const [marketsData, setMarketsData] = useState<CotMarketData[]>([]);
  const [latestDate, setLatestDate] = useState<string | null>(null);
  const [feedSource, setFeedSource] = useState<'CFTC_LIVE' | 'UNAVAILABLE'>('UNAVAILABLE');
  const [loading, setLoading] = useState(false);

  const [reportMode, setReportMode] = useState<CotReportMode>(
    () => chartSettings.cotReportMode || 'legacy',
  );
  const [lookbackWeeks, setLookbackWeeks] = useState<CotLookbackWeeks>(
    () => chartSettings.cotLookbackWeeks || 52,
  );
  const [chartMetric, setChartMetric] = useState<CotDisplayMetric>(
    () => chartSettings.cotDisplayMetric || 'net',
  );
  const [viewMode, setViewMode] = useState<DashboardViewMode>('bias_matrix');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortCol, setSortCol] = useState<SortColumn>('cotIndex');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [selectedMarketId, setSelectedMarketId] = useState<string>(() => {
    const resolved = resolveCotMarketForSymbol(selectedSymbol, selectedInstrumentId ?? undefined);
    return resolved?.marketId || 'GOLD';
  });
  const [selectedPairCode, setSelectedPairCode] = useState<string | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadCot = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      const res = await backendClient.fetchCotReport({ refresh });
      if (!mountedRef.current) return;
      if (res && Array.isArray(res.markets) && res.markets.length > 0) {
        setMarketsData(res.markets);
        setLatestDate(res.latestReportDate);
        setFeedSource('CFTC_LIVE');
      } else {
        setFeedSource('UNAVAILABLE');
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCot(false);
  }, [loadCot]);

  const summaries = useMemo(() => {
    const out: CotMarketSummary[] = [];
    for (const m of marketsData) {
      const s = computeCotMarketSummary(m, reportMode, lookbackWeeks);
      if (s) out.push(s);
    }
    return out;
  }, [marketsData, reportMode, lookbackWeeks]);

  const pairBiasMatrix = useMemo(
    () => computeCotPairBiasMatrix(summaries),
    [summaries],
  );

  const topBullishPairs = useMemo(
    () =>
      pairBiasMatrix
        .filter((p) => p.direction === 'BULLISH')
        .sort((a, b) => b.score - a.score)
        .slice(0, 3),
    [pairBiasMatrix],
  );

  const topBearishPairs = useMemo(
    () =>
      pairBiasMatrix
        .filter((p) => p.direction === 'BEARISH')
        .sort((a, b) => a.score - b.score)
        .slice(0, 3),
    [pairBiasMatrix],
  );

  const filteredPairMatrix = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return pairBiasMatrix.filter((p) => {
      if (categoryFilter !== 'ALL' && p.category !== categoryFilter) return false;
      if (q) {
        const hay = `${p.pair} ${p.label} ${p.legSummary} ${formatCotPlaybookLabel(p.playbook)} ${formatCotFlowLabel(p.flowRegime)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [pairBiasMatrix, categoryFilter, searchQuery]);

  const filteredSummaries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = summaries.filter((s) => {
      if (categoryFilter !== 'ALL' && s.market.category !== categoryFilter) return false;
      if (q) {
        const hay = `${s.market.id} ${s.market.name} ${s.market.shortLabel} ${s.market.defaultChartSymbol}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const mult = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (sortCol) {
        case 'market':
          return a.market.name.localeCompare(b.market.name) * mult;
        case 'primaryNet':
          return (a.primaryNet - b.primaryNet) * mult;
        case 'wowDelta':
          return (a.primaryWowDelta - b.primaryWowDelta) * mult;
        case 'openInterest':
          return (a.openInterest - b.openInterest) * mult;
        case 'cotIndex':
        default:
          return (a.cotIndex - b.cotIndex) * mult;
      }
    });
  }, [summaries, categoryFilter, searchQuery, sortCol, sortDir]);

  const activeSummary = useMemo(() => {
    return (
      summaries.find((s) => s.market.id === selectedMarketId) ??
      filteredSummaries[0] ??
      summaries[0] ??
      null
    );
  }, [summaries, filteredSummaries, selectedMarketId]);

  const activeMeta = useMemo(
    () =>
      activeSummary
        ? getCotSeriesMeta(reportMode, activeSummary.market.instModel)
        : getCotSeriesMeta(reportMode, 'tff'),
    [activeSummary, reportMode],
  );

  const handleSort = (col: SortColumn) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortCol(col);
      setSortDir('desc');
    }
  };

  const handleModeChange = (nextMode: CotReportMode) => {
    setReportMode(nextMode);
    updateChartSettings({ cotReportMode: nextMode });
    void backendClient.saveChartSettings();
  };

  const handleLookbackChange = (weeks: CotLookbackWeeks) => {
    setLookbackWeeks(weeks);
    updateChartSettings({ cotLookbackWeeks: weeks });
    void backendClient.saveChartSettings();
  };

  const handleMetricChange = (nextMetric: CotDisplayMetric) => {
    setChartMetric(nextMetric);
    updateChartSettings({ cotDisplayMetric: nextMetric });
    void backendClient.saveChartSettings();
  };

  const cotPaneEnabled = Boolean(chartSettings.showCotSubPane && !chartSettings.cotSubPaneHidden);

  const handleToggleChartPane = () => {
    const nextOn = !cotPaneEnabled;
    updateChartSettings({
      showCotSubPane: nextOn,
      cotSubPaneHidden: false,
      cotReportMode: reportMode,
      cotDisplayMetric: chartMetric,
      cotLookbackWeeks: lookbackWeeks,
    });
    void backendClient.saveChartSettings();
  };

  const handleOpenSymbolOnChart = (symbolCode: string) => {
    const targetSym = symbolCode.trim().toUpperCase();
    if (!targetSym) return;
    const aliasMap: Record<string, string[]> = {
      XAUUSD: ['XAUUSD', 'GOLD'],
      XAGUSD: ['XAGUSD', 'SILVER'],
      USOIL: ['USOIL', 'WTI', 'WTICOUSD', 'USOILUSD'],
      BTCUSDT: ['BTCUSDT', 'BTCUSD'],
      ETHUSDT: ['ETHUSDT', 'ETHUSD'],
      US500: ['US500', 'SPX500', 'SP500', 'SPX'],
      USTEC: ['USTEC', 'NAS100', 'NDX', 'US100'],
      DXY: ['DXY', 'USDX'],
    };
    const candidates = new Set(aliasMap[targetSym] ?? [targetSym]);
    const liveStore = useAppStore.getState();
    const liveInstruments = liveStore.instruments.length > 0 ? liveStore.instruments : instruments;

    const matchesExact = (i: (typeof liveInstruments)[number]) => {
      const rawSym = i.symbol.toUpperCase();
      const alnumSym = rawSym.replace(/[^A-Z0-9]/g, '');
      return rawSym === targetSym || alnumSym === targetSym;
    };
    const matchesAlias = (i: (typeof liveInstruments)[number]) => {
      const rawSym = i.symbol.toUpperCase();
      const alnumSym = rawSym.replace(/[^A-Z0-9]/g, '');
      return candidates.has(rawSym) || candidates.has(alnumSym);
    };
    const isSpotOrForex = (i: (typeof liveInstruments)[number]) =>
      i.productType !== 'FUTURES' && i.productType !== 'OPTIONS';

    const matched =
      liveInstruments.find((i) => i.isActive !== false && isSpotOrForex(i) && matchesExact(i)) ??
      liveInstruments.find((i) => matchesExact(i)) ??
      liveInstruments.find((i) => i.isActive !== false && isSpotOrForex(i) && matchesAlias(i)) ??
      liveInstruments.find((i) => matchesAlias(i));

    updateChartSettings({
      showCotSubPane: true,
      cotSubPaneHidden: false,
      cotReportMode: reportMode,
      cotDisplayMetric: chartMetric,
      cotLookbackWeeks: lookbackWeeks,
    });
    void backendClient.saveChartSettings();

    const resolvedSym = (matched?.symbol ?? targetSym).toUpperCase();
    const resolvedId = (matched?.id ?? '').toUpperCase();
    const existingSameSymbolTab = liveStore.chartTabs.find(
      (t) =>
        t.tabType !== 'cot' &&
        t.tabType !== 'calendar' &&
        t.tabType !== 'journal' &&
        t.tabType !== 'scanner' &&
        t.tabType !== 'option-chain' &&
        ((resolvedId && (t.instrumentId || '').toUpperCase() === resolvedId) ||
          (t.symbol || '').toUpperCase() === resolvedSym),
    );

    if (existingSameSymbolTab) {
      liveStore.setActiveChartTab(existingSameSymbolTab.id);
      return;
    }

    // Switch to a regular chart tab FIRST so the COT tab is never mutated
    // and the restored chart tab does not overwrite our chosen symbol.
    setActiveWorkspace('chart');
    if (matched) {
      setSelectedInstrument(matched);
    } else {
      setSelectedSymbol(targetSym);
    }
  };

  const handleOpenMarketOnChart = (summary: CotMarketSummary) => {
    handleOpenSymbolOnChart(summary.market.defaultChartSymbol);
  };

  const palette = isLight
    ? {
        bg: '#F1F5F9',
        surface: '#FFFFFF',
        surfaceAlt: '#F8FAFC',
        border: '#DCE3EC',
        text: '#0F172A',
        muted: '#64748B',
        rowHover: '#EFF6FF',
        rowSelected: 'rgba(41, 98, 255, 0.08)',
        headerBg: '#F8FAFC',
      }
    : {
        bg: isNebula ? '#060917' : isMidnight ? '#060910' : '#0E121B',
        surface: isNebula ? '#090D1F' : isMidnight ? '#0B101D' : '#131722',
        surfaceAlt: isNebula ? '#10162E' : isMidnight ? '#0F1627' : '#181E2D',
        border: isNebula ? '#1B2342' : isMidnight ? '#1D2940' : '#252D3F',
        text: isNebula ? '#D9E2F5' : '#E2E8F0',
        muted: isNebula ? '#7C89AC' : '#8B95A8',
        rowHover: isNebula ? '#161E3D' : isMidnight ? '#131D33' : '#1C2436',
        rowSelected: isNebula ? 'rgba(124, 92, 255, 0.2)' : 'rgba(41, 98, 255, 0.16)',
        headerBg: isNebula ? '#0D132B' : isMidnight ? '#0D1424' : '#161C2B',
      };

  const renderSortIcon = (col: SortColumn) => {
    if (sortCol !== col) return null;
    return sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />;
  };

  const recentWeeks = useMemo(() => {
    if (!activeSummary) return [];
    return activeSummary.series.slice(-10).reverse();
  }, [activeSummary]);

  return (
    <div
      data-testid="cot-report-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        width: '100%',
        height: '100%',
        minHeight: 0,
        backgroundColor: palette.bg,
        color: palette.text,
        fontFamily: 'var(--font-ui)',
        padding: '12px 16px',
        gap: 10,
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      {/* Top Institutional Control Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          padding: '10px 14px',
          borderRadius: 8,
          backgroundColor: palette.surface,
          border: `1px solid ${palette.border}`,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="cot-back-to-chart-btn"
            onClick={() => setActiveWorkspace('chart')}
            title="Return to Candlestick Chart Workspace"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '4px 9px',
              borderRadius: 6,
              border: `1px solid ${palette.border}`,
              backgroundColor: palette.surfaceAlt,
              color: palette.text,
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <ArrowLeft size={13} color="#2962FF" />
            <span>Chart</span>
          </button>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <BarChart3 size={17} color="#2962FF" />
            <span style={{ fontWeight: 800, fontSize: 14, letterSpacing: '-0.01em' }}>
              CFTC Commitments of Traders (COT)
            </span>
          </div>
          <span
            data-testid="cot-source-badge"
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: 999,
              backgroundColor:
                feedSource === 'CFTC_LIVE'
                  ? 'rgba(8, 153, 129, 0.14)'
                  : 'rgba(245, 158, 11, 0.14)',
              color: feedSource === 'CFTC_LIVE' ? '#089981' : '#F59E0B',
            }}
          >
            ● {feedSource === 'CFTC_LIVE' ? `CFTC Official${latestDate ? ` · As of ${latestDate}` : ''}` : loading ? 'Syncing CFTC…' : 'Offline / Retry'}
          </span>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {/* Legacy vs TFF/Disaggregated Toggle */}
          <div
            style={{
              display: 'inline-flex',
              padding: 2,
              borderRadius: 6,
              backgroundColor: palette.surfaceAlt,
              border: `1px solid ${palette.border}`,
            }}
          >
            <button
              type="button"
              data-testid="cot-mode-legacy"
              onClick={() => handleModeChange('legacy')}
              style={{
                padding: '4px 10px',
                borderRadius: 4,
                border: 'none',
                backgroundColor: reportMode === 'legacy' ? '#2962FF' : 'transparent',
                color: reportMode === 'legacy' ? '#FFFFFF' : palette.muted,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Legacy (Specs / Comm)
            </button>
            <button
              type="button"
              data-testid="cot-mode-institutional"
              onClick={() => handleModeChange('institutional')}
              style={{
                padding: '4px 10px',
                borderRadius: 4,
                border: 'none',
                backgroundColor: reportMode === 'institutional' ? '#2962FF' : 'transparent',
                color: reportMode === 'institutional' ? '#FFFFFF' : palette.muted,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              TFF / Disagg (Funds)
            </button>
          </div>

          {/* COT Index Lookback */}
          <div
            style={{
              display: 'inline-flex',
              padding: 2,
              borderRadius: 6,
              backgroundColor: palette.surfaceAlt,
              border: `1px solid ${palette.border}`,
            }}
          >
            {LOOKBACK_OPTIONS.map((opt) => (
              <button
                key={opt.weeks}
                type="button"
                data-testid={`cot-lookback-${opt.weeks}`}
                onClick={() => handleLookbackChange(opt.weeks)}
                style={{
                  padding: '4px 8px',
                  borderRadius: 4,
                  border: 'none',
                  backgroundColor: lookbackWeeks === opt.weeks ? 'rgba(41,98,255,0.18)' : 'transparent',
                  color: lookbackWeeks === opt.weeks ? '#2962FF' : palette.muted,
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Chart Indicator Sub-Pane Master Toggle */}
          <button
            type="button"
            data-testid="cot-chart-pane-toggle"
            title="Toggle synchronized COT indicator sub-pane at the bottom of your candlestick charts"
            onClick={handleToggleChartPane}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 10px',
              borderRadius: 6,
              border: `1px solid ${cotPaneEnabled ? '#2962FF' : palette.border}`,
              backgroundColor: cotPaneEnabled ? 'rgba(41, 98, 255, 0.14)' : 'transparent',
              color: cotPaneEnabled ? '#2962FF' : palette.muted,
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {cotPaneEnabled ? <Eye size={13} /> : <EyeOff size={13} />}
            <span>Chart Pane {cotPaneEnabled ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            data-testid="cot-refresh-btn"
            disabled={loading}
            onClick={() => void loadCot(true)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 10px',
              borderRadius: 6,
              border: `1px solid ${palette.border}`,
              backgroundColor: 'transparent',
              color: palette.muted,
              fontSize: 11.5,
              fontWeight: 600,
              cursor: loading ? 'wait' : 'pointer',
            }}
          >
            <RefreshCw size={12} />
            <span>{loading ? 'Syncing…' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* View Switcher + Category Filter + Search Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {/* Pair Bias Matrix vs Raw CFTC Contracts Switcher */}
          <div
            style={{
              display: 'inline-flex',
              padding: 2,
              borderRadius: 6,
              backgroundColor: palette.surface,
              border: `1px solid ${palette.border}`,
            }}
          >
            <button
              type="button"
              data-testid="cot-view-bias-matrix"
              onClick={() => setViewMode('bias_matrix')}
              style={{
                padding: '4px 10px',
                borderRadius: 4,
                border: 'none',
                backgroundColor: viewMode === 'bias_matrix' ? '#2962FF' : 'transparent',
                color: viewMode === 'bias_matrix' ? '#FFFFFF' : palette.muted,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Institutional Bias Matrix
            </button>
            <button
              type="button"
              data-testid="cot-view-contracts"
              onClick={() => setViewMode('contracts')}
              style={{
                padding: '4px 10px',
                borderRadius: 4,
                border: 'none',
                backgroundColor: viewMode === 'contracts' ? '#2962FF' : 'transparent',
                color: viewMode === 'contracts' ? '#FFFFFF' : palette.muted,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Raw CFTC Contracts ({summaries.length})
            </button>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            {CATEGORY_TABS.map((cat) => {
              const active = categoryFilter === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  data-testid={`cot-cat-${cat.id.toLowerCase()}`}
                  onClick={() => setCategoryFilter(cat.id)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 999,
                    border: `1px solid ${active ? '#2962FF' : palette.border}`,
                    backgroundColor: active ? 'rgba(41,98,255,0.16)' : palette.surface,
                    color: active ? '#2962FF' : palette.text,
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        </div>

        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 6,
            backgroundColor: palette.surface,
            border: `1px solid ${palette.border}`,
            width: 240,
          }}
        >
          <Search size={13} color={palette.muted} />
          <input
            type="text"
            data-testid="cot-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search XAUUSD, USDJPY, EURJPY..."
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: palette.text,
              fontSize: 12,
            }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              style={{ background: 'none', border: 'none', color: palette.muted, cursor: 'pointer', display: 'flex' }}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Main Scrollable Content: Top Institutional Setups + Matrix/Contracts + Deep-Dive */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {/* 0. Top Institutional Trade Setups (Ranked Highest-Conviction Bullish vs Bearish Pairs) */}
        {(topBullishPairs.length > 0 || topBearishPairs.length > 0) && (
          <div
            data-testid="cot-top-setups-strip"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
              gap: 10,
              flexShrink: 0,
            }}
          >
            {/* Top Bullish Setups */}
            <div
              style={{
                backgroundColor: palette.surface,
                border: `1px solid ${isLight ? 'rgba(8,153,129,0.28)' : 'rgba(16,185,129,0.28)'}`,
                borderRadius: 8,
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, color: '#089981' }}>
                  <TrendingUp size={14} />
                  <span>Top Bullish Institutional Bias</span>
                </span>
                <span style={{ fontSize: 10.5, color: palette.muted }}>Look for Longs on Pullbacks</span>
              </div>
              {topBullishPairs.length === 0 ? (
                <span style={{ fontSize: 11.5, color: palette.muted }}>No strong bullish pairs in current filter.</span>
              ) : (
                topBullishPairs.map((p) => {
                  const pbStyle = getPlaybookStyle(p.playbook, isLight);
                  return (
                    <div
                      key={p.pair}
                      onClick={() => {
                        setSelectedMarketId(p.primaryMarketId);
                        setSelectedPairCode(p.pair);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '5px 8px',
                        borderRadius: 5,
                        backgroundColor: palette.surfaceAlt,
                        border: `1px solid ${palette.border}`,
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        <strong style={{ fontSize: 12.5 }}>{p.pair}</strong>
                        <span style={{ fontSize: 11, fontWeight: 800, color: '#089981', fontVariantNumeric: 'tabular-nums' }}>
                          +{p.score}
                        </span>
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 700,
                            padding: '1px 6px',
                            borderRadius: 999,
                            backgroundColor: pbStyle.bg,
                            color: pbStyle.fg,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formatCotPlaybookLabel(p.playbook)}
                        </span>
                      </div>
                      <button
                        type="button"
                        data-testid={`cot-top-open-chart-${p.pair}`}
                        title={`Open ${p.pair} chart with COT Institutional Bias`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenSymbolOnChart(p.pair);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          padding: '2px 7px',
                          borderRadius: 4,
                          border: `1px solid ${palette.border}`,
                          backgroundColor: palette.surface,
                          color: palette.text,
                          fontSize: 10.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        <span>Chart</span>
                        <ExternalLink size={10} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Top Bearish Setups */}
            <div
              style={{
                backgroundColor: palette.surface,
                border: `1px solid ${isLight ? 'rgba(242,54,69,0.28)' : 'rgba(242,54,69,0.28)'}`,
                borderRadius: 8,
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, color: '#F23645' }}>
                  <TrendingDown size={14} />
                  <span>Top Bearish Institutional Bias</span>
                </span>
                <span style={{ fontSize: 10.5, color: palette.muted }}>Look for Shorts on Rallies</span>
              </div>
              {topBearishPairs.length === 0 ? (
                <span style={{ fontSize: 11.5, color: palette.muted }}>No strong bearish pairs in current filter.</span>
              ) : (
                topBearishPairs.map((p) => {
                  const pbStyle = getPlaybookStyle(p.playbook, isLight);
                  return (
                    <div
                      key={p.pair}
                      onClick={() => {
                        setSelectedMarketId(p.primaryMarketId);
                        setSelectedPairCode(p.pair);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '5px 8px',
                        borderRadius: 5,
                        backgroundColor: palette.surfaceAlt,
                        border: `1px solid ${palette.border}`,
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        <strong style={{ fontSize: 12.5 }}>{p.pair}</strong>
                        <span style={{ fontSize: 11, fontWeight: 800, color: '#F23645', fontVariantNumeric: 'tabular-nums' }}>
                          {p.score}
                        </span>
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 700,
                            padding: '1px 6px',
                            borderRadius: 999,
                            backgroundColor: pbStyle.bg,
                            color: pbStyle.fg,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formatCotPlaybookLabel(p.playbook)}
                        </span>
                      </div>
                      <button
                        type="button"
                        data-testid={`cot-top-open-chart-${p.pair}`}
                        title={`Open ${p.pair} chart with COT Institutional Bias`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenSymbolOnChart(p.pair);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          padding: '2px 7px',
                          borderRadius: 4,
                          border: `1px solid ${palette.border}`,
                          backgroundColor: palette.surface,
                          color: palette.text,
                          fontSize: 10.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        <span>Chart</span>
                        <ExternalLink size={10} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* 1A. Pair-Level Institutional Bias Matrix (Auto-Inverted USD Pairs + FX Crosses + Metals/Crypto) */}
        {viewMode === 'bias_matrix' && (
          <div
            style={{
              backgroundColor: palette.surface,
              border: `1px solid ${palette.border}`,
              borderRadius: 8,
              overflow: 'hidden',
              flexShrink: 0,
            }}
          >
            <div style={{ overflowX: 'auto' }}>
              <table
                data-testid="cot-bias-matrix-table"
                style={{
                  width: '100%',
                  minWidth: 880,
                  borderCollapse: 'collapse',
                  fontSize: 12,
                }}
              >
                <thead>
                  <tr
                    style={{
                      backgroundColor: palette.headerBg,
                      color: palette.muted,
                      borderBottom: `1px solid ${palette.border}`,
                      height: 32,
                      fontSize: 11,
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.03em',
                    }}
                  >
                    <th style={{ textAlign: 'left', padding: '0 12px' }}>Trade Pair</th>
                    <th style={{ textAlign: 'center', padding: '0 10px', width: 155 }}>Bias Score (-100..+100)</th>
                    <th style={{ textAlign: 'center', padding: '0 10px' }}>Trade Playbook</th>
                    <th style={{ textAlign: 'left', padding: '0 10px' }}>Weekly Flow</th>
                    <th style={{ textAlign: 'left', padding: '0 10px' }}>Base vs Quote Legs</th>
                    <th style={{ textAlign: 'left', padding: '0 10px' }}>Smart Money</th>
                    <th style={{ textAlign: 'center', padding: '0 10px', width: 72 }}>Chart</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPairMatrix.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        data-testid="cot-matrix-empty"
                        style={{ padding: '26px 16px', textAlign: 'center', color: palette.muted }}
                      >
                        {loading
                          ? 'Computing Pair-Level Institutional Bias Matrix…'
                          : 'No matching pairs found.'}
                      </td>
                    </tr>
                  ) : (
                    filteredPairMatrix.map((item: CotPairBiasItem) => {
                      const isSel = selectedPairCode
                        ? selectedPairCode === item.pair
                        : activeSummary?.market.id === item.primaryMarketId;
                      const pbStyle = getPlaybookStyle(item.playbook, isLight);
                      const dirCol =
                        item.direction === 'BULLISH'
                          ? '#089981'
                          : item.direction === 'BEARISH'
                            ? '#F23645'
                            : palette.muted;
                      const barPct = Math.min(50, Math.abs(item.score) / 2);

                      return (
                        <tr
                          key={item.pair}
                          data-testid={`cot-pair-row-${item.pair}`}
                          onClick={() => {
                            setSelectedPairCode(item.pair);
                            setSelectedMarketId(item.primaryMarketId);
                          }}
                          style={{
                            height: 40,
                            backgroundColor: isSel ? palette.rowSelected : 'transparent',
                            borderBottom: `1px solid ${palette.border}`,
                            cursor: 'pointer',
                          }}
                        >
                          <td style={{ padding: '0 12px', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <strong style={{ fontWeight: 800, color: palette.text }}>{item.pair}</strong>
                              <span style={{ fontSize: 11, color: palette.muted }}>{item.label}</span>
                              {item.inverted && (
                                <span
                                  title="Automatically inverted from CFTC currency futures so direction matches pair price"
                                  style={{
                                    fontSize: 9.5,
                                    fontWeight: 700,
                                    padding: '1px 5px',
                                    borderRadius: 3,
                                    backgroundColor: 'rgba(41,98,255,0.12)',
                                    color: '#2962FF',
                                  }}
                                >
                                  Auto-Inv
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Center-zero Institutional Conviction Meter */}
                          <td style={{ padding: '0 10px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                              <div
                                style={{
                                  position: 'relative',
                                  flex: 1,
                                  height: 7,
                                  borderRadius: 999,
                                  backgroundColor: isLight ? '#E2E8F0' : '#242D40',
                                  overflow: 'hidden',
                                }}
                              >
                                <div
                                  style={{
                                    position: 'absolute',
                                    left: '50%',
                                    top: 0,
                                    bottom: 0,
                                    width: 1,
                                    backgroundColor: palette.muted,
                                    opacity: 0.45,
                                  }}
                                />
                                <div
                                  style={{
                                    position: 'absolute',
                                    top: 0,
                                    bottom: 0,
                                    left: item.score >= 0 ? '50%' : `${50 - barPct}%`,
                                    width: `${barPct}%`,
                                    backgroundColor: dirCol,
                                  }}
                                />
                              </div>
                              <span
                                style={{
                                  minWidth: 34,
                                  textAlign: 'right',
                                  fontWeight: 800,
                                  fontSize: 11.5,
                                  color: dirCol,
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                {item.score > 0 ? `+${item.score}` : item.score}
                              </span>
                            </div>
                          </td>

                          <td style={{ textAlign: 'center', padding: '0 10px' }}>
                            <span
                              style={{
                                display: 'inline-block',
                                fontSize: 10.5,
                                fontWeight: 700,
                                padding: '2px 8px',
                                borderRadius: 999,
                                backgroundColor: pbStyle.bg,
                                color: pbStyle.fg,
                                border: `1px solid ${pbStyle.border}`,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {formatCotPlaybookLabel(item.playbook)}
                            </span>
                          </td>

                          <td style={{ padding: '0 10px', whiteSpace: 'nowrap' }}>
                            <span
                              style={{
                                fontSize: 11.5,
                                fontWeight: 600,
                                color:
                                  item.flowRegime === 'FRESH_ACCUMULATION'
                                    ? '#089981'
                                    : item.flowRegime === 'FRESH_DISTRIBUTION'
                                      ? '#F23645'
                                      : palette.muted,
                              }}
                            >
                              {formatCotFlowLabel(item.flowRegime)}
                            </span>
                          </td>

                          <td
                            style={{
                              padding: '0 10px',
                              fontSize: 11,
                              color: palette.muted,
                              fontVariantNumeric: 'tabular-nums',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {item.legSummary}
                          </td>

                          <td style={{ padding: '0 10px', fontSize: 11, whiteSpace: 'nowrap' }}>
                            <span
                              style={{
                                fontWeight: 600,
                                color:
                                  item.alignment === 'DIVERGENT'
                                    ? '#F59E0B'
                                    : item.alignment === 'ALIGNED_BULLISH' || item.alignment === 'SMART_MONEY_FLOOR'
                                      ? '#089981'
                                      : item.alignment === 'ALIGNED_BEARISH' || item.alignment === 'SMART_MONEY_CEILING'
                                        ? '#F23645'
                                        : palette.muted,
                              }}
                            >
                              {formatCotAlignmentLabel(item.alignment)}
                            </span>
                          </td>

                          <td style={{ textAlign: 'center', padding: '0 10px' }}>
                            <button
                              type="button"
                              data-testid={`cot-pair-open-chart-${item.pair}`}
                              title={`Open ${item.pair} chart with COT Institutional Bias`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenSymbolOnChart(item.pair);
                              }}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                padding: '3px 7px',
                                borderRadius: 4,
                                border: `1px solid ${palette.border}`,
                                backgroundColor: palette.surfaceAlt,
                                color: palette.text,
                                fontSize: 10.5,
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              <span>Plot</span>
                              <ExternalLink size={10} />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 1B. Raw 15-Contract CFTC Institutional Screener Table */}
        {viewMode === 'contracts' && (
        <div
          style={{
            backgroundColor: palette.surface,
            border: `1px solid ${palette.border}`,
            borderRadius: 8,
            overflow: 'hidden',
            flexShrink: 0,
          }}
        >
          <div style={{ overflowX: 'auto' }}>
            <table
              data-testid="cot-screener-table"
              style={{
                width: '100%',
                minWidth: 860,
                borderCollapse: 'collapse',
                fontSize: 12,
              }}
            >
              <thead>
                <tr
                  style={{
                    backgroundColor: palette.headerBg,
                    color: palette.muted,
                    borderBottom: `1px solid ${palette.border}`,
                    height: 32,
                    fontSize: 11,
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.03em',
                  }}
                >
                  <th
                    onClick={() => handleSort('market')}
                    style={{ textAlign: 'left', padding: '0 12px', cursor: 'pointer' }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      Market {renderSortIcon('market')}
                    </span>
                  </th>
                  <th
                    onClick={() => handleSort('primaryNet')}
                    style={{ textAlign: 'right', padding: '0 10px', cursor: 'pointer' }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {reportMode === 'legacy' ? 'Large Specs Net' : 'Funds Net'} {renderSortIcon('primaryNet')}
                    </span>
                  </th>
                  <th
                    onClick={() => handleSort('wowDelta')}
                    style={{ textAlign: 'right', padding: '0 10px', cursor: 'pointer' }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      WoW Δ {renderSortIcon('wowDelta')}
                    </span>
                  </th>
                  <th style={{ textAlign: 'center', padding: '0 10px', width: 145 }}>Long / Short %</th>
                  <th style={{ textAlign: 'right', padding: '0 10px' }}>
                    {reportMode === 'legacy' ? 'Commercials Net' : 'Asset Mgr / Prod'}
                  </th>
                  <th
                    onClick={() => handleSort('openInterest')}
                    style={{ textAlign: 'right', padding: '0 10px', cursor: 'pointer' }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      Open Interest {renderSortIcon('openInterest')}
                    </span>
                  </th>
                  <th
                    onClick={() => handleSort('cotIndex')}
                    style={{ textAlign: 'center', padding: '0 10px', cursor: 'pointer' }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      COT Idx ({lookbackWeeks}W) {renderSortIcon('cotIndex')}
                    </span>
                  </th>
                  <th style={{ textAlign: 'center', padding: '0 10px' }}>Institutional Bias</th>
                  <th style={{ textAlign: 'center', padding: '0 10px', width: 72 }}>Chart</th>
                </tr>
              </thead>
              <tbody>
                {filteredSummaries.length === 0 ? (
                  <tr>
                    <td
                      colSpan={9}
                      data-testid="cot-empty-state"
                      style={{ padding: '28px 16px', textAlign: 'center', color: palette.muted }}
                    >
                      {loading
                        ? 'Loading official CFTC Commitments of Traders data…'
                        : 'No COT markets loaded yet. Click Refresh to sync CFTC.gov.'}
                    </td>
                  </tr>
                ) : (
                  filteredSummaries.map((s) => {
                    const isSelected = activeSummary?.market.id === s.market.id;
                    const biasCol = getBiasColors(s.bias, isLight);
                    const netCol = s.primaryNet >= 0 ? '#089981' : '#F23645';
                    const wowCol = s.primaryWowDelta >= 0 ? '#089981' : '#F23645';
                    const secCol = s.secondaryNet >= 0 ? '#089981' : '#F23645';
                    return (
                      <tr
                        key={s.market.id}
                        data-testid={`cot-row-${s.market.id}`}
                        onClick={() => {
                          setSelectedPairCode(null);
                          setSelectedMarketId(s.market.id);
                        }}
                        style={{
                          height: 38,
                          backgroundColor: isSelected ? palette.rowSelected : 'transparent',
                          borderBottom: `1px solid ${palette.border}`,
                          cursor: 'pointer',
                        }}
                      >
                        <td style={{ padding: '0 12px', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                            <strong style={{ fontWeight: 700, color: palette.text }}>
                              {s.market.shortLabel}
                            </strong>
                            <span style={{ fontSize: 11, color: palette.muted }}>{s.market.name}</span>
                          </div>
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            padding: '0 10px',
                            fontWeight: 700,
                            color: netCol,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {formatCotContracts(s.primaryNet, true)}
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            padding: '0 10px',
                            fontWeight: 600,
                            color: wowCol,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {formatCotContracts(s.primaryWowDelta, true)}
                        </td>
                        <td style={{ padding: '0 10px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                            <div
                              style={{
                                display: 'flex',
                                height: 6,
                                borderRadius: 999,
                                overflow: 'hidden',
                                backgroundColor: '#F23645',
                              }}
                            >
                              <div
                                style={{
                                  width: `${Math.max(0, Math.min(100, s.primaryLongPct))}%`,
                                  backgroundColor: '#089981',
                                }}
                              />
                            </div>
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                fontSize: 10,
                                color: palette.muted,
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              <span style={{ color: '#089981', fontWeight: 600 }}>{s.primaryLongPct.toFixed(0)}% L</span>
                              <span style={{ color: '#F23645', fontWeight: 600 }}>{(100 - s.primaryLongPct).toFixed(0)}% S</span>
                            </div>
                          </div>
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            padding: '0 10px',
                            fontWeight: 600,
                            color: secCol,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {formatCotContracts(s.secondaryNet, true)}
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            padding: '0 10px',
                            fontVariantNumeric: 'tabular-nums',
                            color: palette.text,
                          }}
                        >
                          <div>{formatCotContracts(s.openInterest)}</div>
                        </td>
                        <td style={{ textAlign: 'center', padding: '0 10px' }}>
                          <span
                            style={{
                              display: 'inline-block',
                              minWidth: 46,
                              padding: '2px 7px',
                              borderRadius: 4,
                              fontWeight: 800,
                              fontSize: 11.5,
                              fontVariantNumeric: 'tabular-nums',
                              backgroundColor: biasCol.bg,
                              color: biasCol.fg,
                              border: `1px solid ${biasCol.border}`,
                            }}
                          >
                            {s.cotIndex.toFixed(1)}%
                          </span>
                        </td>
                        <td style={{ textAlign: 'center', padding: '0 10px' }}>
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 999,
                              backgroundColor: biasCol.bg,
                              color: biasCol.fg,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {formatCotBiasLabel(s.bias)}
                          </span>
                        </td>
                        <td style={{ textAlign: 'center', padding: '0 10px' }}>
                          <button
                            type="button"
                            data-testid={`cot-open-chart-${s.market.id}`}
                            title={`Open ${s.market.defaultChartSymbol} chart with COT indicator`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenMarketOnChart(s);
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              padding: '3px 7px',
                              borderRadius: 4,
                              border: `1px solid ${palette.border}`,
                              backgroundColor: palette.surfaceAlt,
                              color: palette.text,
                              fontSize: 10.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            <span>Plot</span>
                            <ExternalLink size={10} />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
        )}

        {/* 2. Selected Market Deep-Dive + Interactive Multi-Year SVG Chart + 10W Breakdown */}
        {activeSummary && (
          <div
            data-testid="cot-detail-panel"
            style={{
              backgroundColor: palette.surface,
              border: `1px solid ${palette.border}`,
              borderRadius: 8,
              padding: '14px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 15, fontWeight: 800 }}>
                  {activeSummary.market.name}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: 4,
                    backgroundColor: palette.surfaceAlt,
                    border: `1px solid ${palette.border}`,
                    color: palette.muted,
                  }}
                >
                  CFTC #{activeSummary.market.cftcCode} · {activeSummary.market.exchange}
                </span>
                <span style={{ fontSize: 11.5, color: palette.muted }}>
                  {reportMode === 'legacy'
                    ? 'Legacy Futures Only'
                    : activeSummary.market.instModel === 'disaggregated'
                      ? 'Disaggregated Commodities'
                      : 'Traders in Financial Futures (TFF)'}
                </span>
              </div>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  data-testid="cot-detail-open-chart-btn"
                  title={`Open ${selectedPairCode || activeSummary.market.defaultChartSymbol} chart with COT indicator`}
                  onClick={() =>
                    handleOpenSymbolOnChart(selectedPairCode || activeSummary.market.defaultChartSymbol)
                  }
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '4px 10px',
                    borderRadius: 6,
                    border: '1px solid rgba(41,98,255,0.45)',
                    backgroundColor: 'rgba(41,98,255,0.14)',
                    color: '#2962FF',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <span>Open {selectedPairCode || activeSummary.market.defaultChartSymbol} Chart</span>
                  <ExternalLink size={11} />
                </button>
                <div
                  style={{
                    display: 'inline-flex',
                    padding: 2,
                    borderRadius: 6,
                    backgroundColor: palette.surfaceAlt,
                    border: `1px solid ${palette.border}`,
                  }}
                >
                  <button
                    type="button"
                    data-testid="cot-metric-net"
                    onClick={() => handleMetricChange('net')}
                    style={{
                      padding: '3px 9px',
                      borderRadius: 4,
                      border: 'none',
                      backgroundColor: chartMetric === 'net' ? '#2962FF' : 'transparent',
                      color: chartMetric === 'net' ? '#FFFFFF' : palette.muted,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Net Positions
                  </button>
                  <button
                    type="button"
                    data-testid="cot-metric-index"
                    onClick={() => handleMetricChange('cot_index')}
                    style={{
                      padding: '3px 9px',
                      borderRadius: 4,
                      border: 'none',
                      backgroundColor: chartMetric === 'cot_index' ? '#2962FF' : 'transparent',
                      color: chartMetric === 'cot_index' ? '#FFFFFF' : palette.muted,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    COT Index (0–100%)
                  </button>
                </div>
              </div>
            </div>

            {/* 5 KPI Summary Cards */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                gap: 8,
              }}
            >
              <div
                style={{
                  padding: '9px 11px',
                  borderRadius: 6,
                  backgroundColor: palette.surfaceAlt,
                  border: `1px solid ${palette.border}`,
                }}
              >
                <div style={{ fontSize: 10.5, color: palette.muted, fontWeight: 600 }}>
                  {activeMeta.primaryLabel}
                </div>
                <div
                  style={{
                    fontSize: 16,
                    fontWeight: 800,
                    color: activeSummary.primaryNet >= 0 ? '#089981' : '#F23645',
                    fontVariantNumeric: 'tabular-nums',
                    marginTop: 2,
                  }}
                >
                  {formatCotContracts(activeSummary.primaryNet, true)}
                </div>
                <div style={{ fontSize: 10.5, color: palette.muted, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                  WoW:{' '}
                  <strong style={{ color: activeSummary.primaryWowDelta >= 0 ? '#089981' : '#F23645' }}>
                    {formatCotContracts(activeSummary.primaryWowDelta, true)}
                  </strong>
                </div>
              </div>

              <div
                style={{
                  padding: '9px 11px',
                  borderRadius: 6,
                  backgroundColor: palette.surfaceAlt,
                  border: `1px solid ${palette.border}`,
                }}
              >
                <div style={{ fontSize: 10.5, color: palette.muted, fontWeight: 600 }}>
                  {activeMeta.secondaryLabel}
                </div>
                <div
                  style={{
                    fontSize: 16,
                    fontWeight: 800,
                    color: activeSummary.secondaryNet >= 0 ? '#089981' : '#F23645',
                    fontVariantNumeric: 'tabular-nums',
                    marginTop: 2,
                  }}
                >
                  {formatCotContracts(activeSummary.secondaryNet, true)}
                </div>
                <div style={{ fontSize: 10.5, color: palette.muted, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                  WoW:{' '}
                  <strong style={{ color: activeSummary.secondaryWowDelta >= 0 ? '#089981' : '#F23645' }}>
                    {formatCotContracts(activeSummary.secondaryWowDelta, true)}
                  </strong>
                </div>
              </div>

              <div
                style={{
                  padding: '9px 11px',
                  borderRadius: 6,
                  backgroundColor: palette.surfaceAlt,
                  border: `1px solid ${palette.border}`,
                }}
              >
                <div style={{ fontSize: 10.5, color: palette.muted, fontWeight: 600 }}>
                  {activeMeta.tertiaryLabel}
                </div>
                <div
                  style={{
                    fontSize: 16,
                    fontWeight: 800,
                    color: activeSummary.tertiaryNet >= 0 ? '#089981' : '#F23645',
                    fontVariantNumeric: 'tabular-nums',
                    marginTop: 2,
                  }}
                >
                  {formatCotContracts(activeSummary.tertiaryNet, true)}
                </div>
                <div style={{ fontSize: 10.5, color: palette.muted, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                  Long Δ: {formatCotContracts(activeSummary.primaryLongDelta, true)} · Short Δ:{' '}
                  {formatCotContracts(activeSummary.primaryShortDelta, true)}
                </div>
              </div>

              <div
                style={{
                  padding: '9px 11px',
                  borderRadius: 6,
                  backgroundColor: palette.surfaceAlt,
                  border: `1px solid ${palette.border}`,
                }}
              >
                <div style={{ fontSize: 10.5, color: palette.muted, fontWeight: 600 }}>
                  Open Interest
                </div>
                <div
                  style={{
                    fontSize: 16,
                    fontWeight: 800,
                    color: palette.text,
                    fontVariantNumeric: 'tabular-nums',
                    marginTop: 2,
                  }}
                >
                  {formatCotContracts(activeSummary.openInterest)}
                </div>
                <div style={{ fontSize: 10.5, color: palette.muted, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                  OI Δ: {formatCotContracts(activeSummary.oiWowDelta, true)} · Net/OI:{' '}
                  <strong>{activeSummary.netPctOfOi.toFixed(1)}%</strong>
                </div>
              </div>

              <div
                style={{
                  padding: '9px 11px',
                  borderRadius: 6,
                  backgroundColor: palette.surfaceAlt,
                  border: `1px solid ${palette.border}`,
                }}
              >
                <div style={{ fontSize: 10.5, color: palette.muted, fontWeight: 600 }}>
                  COT Index ({lookbackWeeks}W)
                </div>
                <div
                  style={{
                    fontSize: 16,
                    fontWeight: 800,
                    color: getBiasColors(activeSummary.bias, isLight).fg,
                    fontVariantNumeric: 'tabular-nums',
                    marginTop: 2,
                  }}
                >
                  {activeSummary.cotIndex.toFixed(1)}%
                </div>
                <div style={{ fontSize: 10.5, color: getBiasColors(activeSummary.bias, isLight).fg, fontWeight: 700, marginTop: 2 }}>
                  {formatCotBiasLabel(activeSummary.bias)}
                </div>
              </div>
            </div>

            {/* Multi-Year Interactive Weekly Positioning Chart */}
            <CotHistoryChart
              summary={activeSummary}
              mode={reportMode}
              metric={chartMetric}
              isLight={isLight}
              borderCol={palette.border}
              textCol={palette.text}
              mutedCol={palette.muted}
              cardBg={palette.surfaceAlt}
            />

            {/* Recent 10-Week Tabular History */}
            <div style={{ overflowX: 'auto' }}>
              <table
                style={{
                  width: '100%',
                  minWidth: 680,
                  borderCollapse: 'collapse',
                  fontSize: 11.5,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <thead>
                  <tr
                    style={{
                      color: palette.muted,
                      borderBottom: `1px solid ${palette.border}`,
                      height: 26,
                      fontSize: 10.5,
                      textTransform: 'uppercase',
                    }}
                  >
                    <th style={{ textAlign: 'left', padding: '0 8px' }}>Report Date</th>
                    <th style={{ textAlign: 'right', padding: '0 8px' }}>{activeMeta.primaryShort} Long</th>
                    <th style={{ textAlign: 'right', padding: '0 8px' }}>{activeMeta.primaryShort} Short</th>
                    <th style={{ textAlign: 'right', padding: '0 8px' }}>{activeMeta.primaryShort} Net</th>
                    <th style={{ textAlign: 'right', padding: '0 8px' }}>WoW Δ</th>
                    <th style={{ textAlign: 'right', padding: '0 8px' }}>{activeMeta.secondaryShort} Net</th>
                    <th style={{ textAlign: 'right', padding: '0 8px' }}>Open Interest</th>
                    <th style={{ textAlign: 'right', padding: '0 8px' }}>COT Index</th>
                  </tr>
                </thead>
                <tbody>
                  {recentWeeks.map((pt, idx) => {
                    const prevPt = recentWeeks[idx + 1];
                    const wow = prevPt ? pt.primaryNet - prevPt.primaryNet : 0;
                    return (
                      <tr
                        key={pt.date}
                        style={{
                          height: 28,
                          borderBottom: `1px solid ${palette.border}`,
                        }}
                      >
                        <td style={{ padding: '0 8px', fontWeight: idx === 0 ? 700 : 500 }}>{pt.date}</td>
                        <td style={{ textAlign: 'right', padding: '0 8px', color: '#089981' }}>
                          {formatCotContracts(pt.primaryLong)}
                        </td>
                        <td style={{ textAlign: 'right', padding: '0 8px', color: '#F23645' }}>
                          {formatCotContracts(pt.primaryShort)}
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            padding: '0 8px',
                            fontWeight: 700,
                            color: pt.primaryNet >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {formatCotContracts(pt.primaryNet, true)}
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            padding: '0 8px',
                            color: wow >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {prevPt ? formatCotContracts(wow, true) : '--'}
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            padding: '0 8px',
                            color: pt.secondaryNet >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {formatCotContracts(pt.secondaryNet, true)}
                        </td>
                        <td style={{ textAlign: 'right', padding: '0 8px' }}>
                          {formatCotContracts(pt.openInterest)}
                        </td>
                        <td style={{ textAlign: 'right', padding: '0 8px', fontWeight: 700 }}>
                          {pt.primaryIndex.toFixed(1)}%
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

CotReportPanel.displayName = 'CotReportPanel';
