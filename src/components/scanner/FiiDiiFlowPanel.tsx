import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, RefreshCw, TrendingDown, TrendingUp } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  FiiDiiChartMode,
  FiiDiiFlowResponse,
  FiiDiiHistoryPoint,
} from '../../types/market';

interface SeriesConfig {
  key: string;
  label: string;
  color: string;
  getValue: (pt: FiiDiiHistoryPoint) => number | null;
}

const CHART_MODE_OPTIONS: ReadonlyArray<{
  id: FiiDiiChartMode;
  label: string;
  unit: 'CONTRACTS' | 'PERCENT' | 'CRORE';
  referenceLine?: number;
}> = [
  { id: 'FNO_IDX_NET', label: 'FII & DII Idx Fut Net', unit: 'CONTRACTS', referenceLine: 0 },
  { id: 'FNO_IDX_LONG_PCT', label: 'FII Idx Long %', unit: 'PERCENT', referenceLine: 50 },
  { id: 'FNO_OPT_NET', label: 'FII Idx Options Net', unit: 'CONTRACTS', referenceLine: 0 },
  { id: 'CASH_NET', label: 'Cash Net (₹ Cr)', unit: 'CRORE', referenceLine: 0 },
];

const LOOKBACK_OPTIONS: readonly (10 | 15 | 30)[] = [10, 15, 30];

function getSeriesForMode(mode: FiiDiiChartMode): SeriesConfig[] {
  switch (mode) {
    case 'FNO_IDX_NET':
      return [
        {
          key: 'fiiFutIdxNet',
          label: 'FII Idx Fut Net',
          color: '#2962FF',
          getValue: (pt) => (pt.fno ? pt.fno.fiiFutIdxNet : null),
        },
        {
          key: 'diiFutIdxNet',
          label: 'DII Idx Fut Net',
          color: '#089981',
          getValue: (pt) => (pt.fno ? pt.fno.diiFutIdxNet : null),
        },
        {
          key: 'clientFutIdxNet',
          label: 'Client Idx Fut Net',
          color: '#F59E0B',
          getValue: (pt) => (pt.fno ? pt.fno.clientFutIdxNet : null),
        },
      ];
    case 'FNO_IDX_LONG_PCT':
      return [
        {
          key: 'fiiFutIdxLongPct',
          label: 'FII Long %',
          color: '#2962FF',
          getValue: (pt) => (pt.fno ? pt.fno.fiiFutIdxLongPct : null),
        },
        {
          key: 'clientFutIdxLongPct',
          label: 'Client Long %',
          color: '#F59E0B',
          getValue: (pt) => (pt.fno ? pt.fno.clientFutIdxLongPct : null),
        },
      ];
    case 'FNO_OPT_NET':
      return [
        {
          key: 'fiiOptCallNet',
          label: 'FII Idx Call Net',
          color: '#089981',
          getValue: (pt) => (pt.fno ? pt.fno.fiiOptCallNet : null),
        },
        {
          key: 'fiiOptPutNet',
          label: 'FII Idx Put Net',
          color: '#F23645',
          getValue: (pt) => (pt.fno ? pt.fno.fiiOptPutNet : null),
        },
      ];
    case 'CASH_NET':
      return [
        {
          key: 'fiiNetCr',
          label: 'FII Cash Net',
          color: '#2962FF',
          getValue: (pt) => (pt.cash ? pt.cash.fiiNetCr : null),
        },
        {
          key: 'diiNetCr',
          label: 'DII Cash Net',
          color: '#089981',
          getValue: (pt) => (pt.cash ? pt.cash.diiNetCr : null),
        },
        {
          key: 'combinedNetCr',
          label: 'Combined Net',
          color: '#A855F7',
          getValue: (pt) => (pt.cash ? pt.cash.combinedNetCr : null),
        },
      ];
    default:
      return [
        {
          key: 'fiiFutIdxNet',
          label: 'FII Idx Fut Net',
          color: '#2962FF',
          getValue: (pt) => (pt.fno ? pt.fno.fiiFutIdxNet : null),
        },
      ];
  }
}

function formatCrore(val: number | null | undefined, signed = true): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--';
  const sign = signed ? (val > 0 ? '+' : val < 0 ? '-' : '') : '';
  return `${sign}₹${Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} Cr`;
}

function formatContracts(val: number | null | undefined, signed = true): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--';
  const sign = signed ? (val > 0 ? '+' : val < 0 ? '-' : '') : '';
  return `${sign}${Math.abs(Math.round(val)).toLocaleString('en-US')}`;
}

function formatAxisTick(val: number, unit: 'CONTRACTS' | 'PERCENT' | 'CRORE'): string {
  if (unit === 'PERCENT') return `${val.toFixed(0)}%`;
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (unit === 'CRORE') {
    if (abs >= 1000) return `${sign}₹${(abs / 1000).toFixed(1)}K`;
    return `${sign}₹${abs.toFixed(0)}`;
  }
  if (abs >= 100000) return `${sign}${(abs / 1000).toFixed(0)}K`;
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(1)}K`;
  return `${sign}${abs.toFixed(0)}`;
}

function formatSeriesValue(val: number | null, unit: 'CONTRACTS' | 'PERCENT' | 'CRORE'): string {
  if (val === null || !Number.isFinite(val)) return '--';
  if (unit === 'PERCENT') return `${val.toFixed(2)}%`;
  if (unit === 'CRORE') return formatCrore(val, true);
  return formatContracts(val, true);
}

export const FiiDiiFlowPanel: React.FC = () => {
  const appTheme = useAppStore((s) => s.appTheme);
  const { days, chartMode } = useAppStore((s) => s.scannerPreferences.fiiDii);
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [data, setData] = useState<FiiDiiFlowResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [hiddenSeries, setHiddenSeries] = useState<Record<string, boolean>>({});
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const reqIdRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const colors = useMemo(
    () => ({
      bg: isDark ? '#0F131D' : '#FFFFFF',
      cardBg: isDark ? '#151A28' : '#F8FAFC',
      headerBg: isDark ? 'rgba(0, 0, 0, 0.18)' : '#F1F5F9',
      border: isDark ? 'rgba(255, 255, 255, 0.09)' : '#E2E8F0',
      text: isDark ? '#E1E3E6' : '#0F172A',
      subText: isDark ? '#848E9C' : '#64748B',
      inputBg: isDark ? '#0B0E14' : '#FFFFFF',
      grid: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.08)',
    }),
    [isDark],
  );

  const loadData = useCallback(async (targetDays: number, forceRefresh = false) => {
    const reqId = ++reqIdRef.current;
    setIsLoading(true);
    setFetchError(null);
    try {
      const resp = await backendClient.fetchFiiDiiFlow({
        days: targetDays,
        refresh: forceRefresh,
      });
      if (!isMountedRef.current || reqId !== reqIdRef.current) return;
      setData(resp);
    } catch (err) {
      if (!isMountedRef.current || reqId !== reqIdRef.current) return;
      setFetchError(err instanceof Error ? err.message : 'Unable to load FII/DII money flow.');
    } finally {
      if (isMountedRef.current && reqId === reqIdRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadData(days, false);
  }, [days, loadData]);

  // Reset hovered point when chart mode/lookback/data changes
  useEffect(() => {
    setHoverIdx(null);
  }, [chartMode, days, data]);

  const activeModeMeta = useMemo(
    () => CHART_MODE_OPTIONS.find((m) => m.id === chartMode) || CHART_MODE_OPTIONS[0],
    [chartMode],
  );

  const allSeries = useMemo(() => getSeriesForMode(chartMode), [chartMode]);
  const visibleSeries = useMemo(
    () => allSeries.filter((s) => !hiddenSeries[s.key]),
    [allSeries, hiddenSeries],
  );

  // Filter history rows that have at least one valid value in any series for the active chart mode
  const chartPoints = useMemo(() => {
    const raw = data?.history ?? [];
    return raw.filter((pt) => allSeries.some((s) => s.getValue(pt) !== null));
  }, [data?.history, allSeries]);

  const chartGeometry = useMemo(() => {
    const W = 820;
    const H = 250;
    const padL = 64;
    const padR = 20;
    const padT = 18;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const vals: number[] = [];
    for (const pt of chartPoints) {
      for (const s of visibleSeries) {
        const v = s.getValue(pt);
        if (v !== null && Number.isFinite(v)) vals.push(v);
      }
    }
    if (activeModeMeta.referenceLine !== undefined) {
      vals.push(activeModeMeta.referenceLine);
    }

    let minVal = vals.length > 0 ? Math.min(...vals) : 0;
    let maxVal = vals.length > 0 ? Math.max(...vals) : 100;
    if (activeModeMeta.unit === 'PERCENT') {
      minVal = Math.max(0, Math.min(minVal, 15));
      maxVal = Math.min(100, Math.max(maxVal, 85));
    }
    if (Math.abs(maxVal - minVal) < 1e-6) {
      minVal -= 10;
      maxVal += 10;
    } else {
      const span = maxVal - minVal;
      minVal -= span * 0.1;
      maxVal += span * 0.1;
    }

    const toX = (idx: number) => {
      if (chartPoints.length <= 1) return padL + plotW / 2;
      return padL + (idx / (chartPoints.length - 1)) * plotW;
    };
    const toY = (val: number) => {
      const ratio = (val - minVal) / (maxVal - minVal);
      return padT + (1 - ratio) * plotH;
    };

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const v = minVal + t * (maxVal - minVal);
      return { val: v, y: toY(v) };
    });

    const paths = visibleSeries.map((s) => {
      const coords: { idx: number; x: number; y: number; val: number }[] = [];
      chartPoints.forEach((pt, idx) => {
        const v = s.getValue(pt);
        if (v !== null && Number.isFinite(v)) {
          coords.push({ idx, x: toX(idx), y: toY(v), val: v });
        }
      });
      const d = coords
        .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
        .join(' ');
      return { series: s, coords, d };
    });

    const refY =
      activeModeMeta.referenceLine !== undefined ? toY(activeModeMeta.referenceLine) : null;

    return { W, H, padL, padR, padT, padB, plotW, plotH, toX, toY, yTicks, paths, refY };
  }, [chartPoints, visibleSeries, activeModeMeta]);

  const reversedHistory = useMemo(() => [...(data?.history ?? [])].reverse(), [data?.history]);

  const handleSvgMouseMove = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      if (chartPoints.length === 0) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (!rect.width) return;
      const svgX = ((e.clientX - rect.left) / rect.width) * chartGeometry.W;
      const relX = svgX - chartGeometry.padL;
      if (relX < -10 || relX > chartGeometry.plotW + 10) {
        setHoverIdx((prev) => (prev === null ? prev : null));
        return;
      }
      if (chartPoints.length === 1) {
        setHoverIdx((prev) => (prev === 0 ? prev : 0));
        return;
      }
      const clamped = Math.max(0, Math.min(1, relX / chartGeometry.plotW));
      const idx = Math.round(clamped * (chartPoints.length - 1));
      setHoverIdx((prev) => (prev === idx ? prev : idx));
    },
    [chartPoints.length, chartGeometry.W, chartGeometry.padL, chartGeometry.plotW],
  );

  const latestCash = data?.latestCash ?? null;
  const summary = data?.summary;
  const hoveredPoint = hoverIdx !== null ? chartPoints[hoverIdx] ?? null : null;

  const toggleSeriesVisibility = (key: string) => {
    setHiddenSeries((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const biasColor =
    summary?.fiiIdxFutBias === 'BULLISH'
      ? '#089981'
      : summary?.fiiIdxFutBias === 'BEARISH'
        ? '#F23645'
        : '#F59E0B';

  return (
    <div
      data-testid="fii-dii-flow-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        background: colors.bg,
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          padding: '12px 16px',
          borderBottom: `1px solid ${colors.border}`,
          background: colors.headerBg,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Activity size={16} color="#2962FF" />
          <span style={{ fontSize: 13.5, fontWeight: 700, color: colors.text }}>
            FII / DII Money Flow & F&O Positioning
          </span>
          <span style={{ fontSize: 11, color: colors.subText }}>
            NSE Daily Cash Flow + Participant-Wise Derivatives OI Trend
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {LOOKBACK_OPTIONS.map((d) => {
              const active = days === d;
              return (
                <button
                  key={d}
                  type="button"
                  data-testid={`fii-dii-days-${d}`}
                  onClick={() => updateScannerPreferences({ fiiDii: { days: d } })}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 5,
                    border: `1px solid ${active ? '#2962FF' : colors.border}`,
                    background: active ? '#2962FF' : colors.inputBg,
                    color: active ? '#FFFFFF' : colors.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {d}D
                </button>
              );
            })}
          </div>

          <button
            type="button"
            data-testid="fii-dii-refresh-btn"
            onClick={() => void loadData(days, true)}
            disabled={isLoading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 11px',
              borderRadius: 6,
              border: 'none',
              background: '#2962FF',
              color: '#FFFFFF',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: isLoading ? 'wait' : 'pointer',
              opacity: isLoading ? 0.7 : 1,
            }}
          >
            <RefreshCw size={12} />
            <span>{isLoading ? 'Loading...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '14px 14px 22px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
        {(fetchError || data?.statusReason) && (
          <div
            data-testid="fii-dii-status-banner"
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              border: `1px solid ${isDark ? 'rgba(245, 158, 11, 0.35)' : '#FCD34D'}`,
              background: isDark ? 'rgba(245, 158, 11, 0.08)' : '#FFFBEB',
              color: isDark ? '#FBBF24' : '#B45309',
              fontSize: 11.5,
              fontWeight: 500,
            }}
          >
            {fetchError || data?.statusReason}
          </div>
        )}

        {/* Top 4 KPI Cards */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
            gap: 10,
          }}
        >
          {/* Card 1: FII Cash */}
          <div
            data-testid="fii-dii-card-fii-cash"
            style={{
              padding: '11px 13px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: colors.subText }}>
                FII / FPI CASH NET
              </span>
              <span style={{ fontSize: 10, color: colors.subText }}>
                {latestCash?.label || '--'}
              </span>
            </div>
            <div
              style={{
                fontSize: 18,
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
                color:
                  (latestCash?.fiiNetCr ?? 0) >= 0 ? '#089981' : '#F23645',
              }}
            >
              {latestCash ? formatCrore(latestCash.fiiNetCr) : '--'}
            </div>
            <div style={{ fontSize: 10.5, color: colors.subText, display: 'flex', gap: 10 }}>
              <span>Buy: {latestCash ? formatCrore(latestCash.fiiBuyCr, false) : '--'}</span>
              <span>Sell: {latestCash ? formatCrore(latestCash.fiiSellCr, false) : '--'}</span>
            </div>
          </div>

          {/* Card 2: DII Cash */}
          <div
            data-testid="fii-dii-card-dii-cash"
            style={{
              padding: '11px 13px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: colors.subText }}>
                DII CASH NET
              </span>
              <span style={{ fontSize: 10, color: colors.subText }}>
                {latestCash?.label || '--'}
              </span>
            </div>
            <div
              style={{
                fontSize: 18,
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
                color:
                  (latestCash?.diiNetCr ?? 0) >= 0 ? '#089981' : '#F23645',
              }}
            >
              {latestCash ? formatCrore(latestCash.diiNetCr) : '--'}
            </div>
            <div style={{ fontSize: 10.5, color: colors.subText, display: 'flex', gap: 10 }}>
              <span>Buy: {latestCash ? formatCrore(latestCash.diiBuyCr, false) : '--'}</span>
              <span>Sell: {latestCash ? formatCrore(latestCash.diiSellCr, false) : '--'}</span>
            </div>
          </div>

          {/* Card 3: Combined Flow */}
          <div
            data-testid="fii-dii-card-combined"
            style={{
              padding: '11px 13px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: colors.subText }}>
                COMBINED NET FLOW
              </span>
              <span style={{ fontSize: 10, color: colors.subText }}>
                {summary ? `${summary.cashSessionCount}d Cash DB` : '--'}
              </span>
            </div>
            <div
              style={{
                fontSize: 18,
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
                color:
                  (latestCash?.combinedNetCr ?? 0) >= 0 ? '#089981' : '#F23645',
              }}
            >
              {latestCash ? formatCrore(latestCash.combinedNetCr) : '--'}
            </div>
            <div style={{ fontSize: 10.5, color: colors.subText }}>
              FII 5D: {summary ? formatCrore(summary.fii5dCashNetCr) : '--'} · DII 5D:{' '}
              {summary ? formatCrore(summary.dii5dCashNetCr) : '--'}
            </div>
          </div>

          {/* Card 4: FII F&O Positioning (Optional Derivatives Flow) */}
          <div
            data-testid="fii-dii-card-fno-bias"
            style={{
              padding: '11px 13px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: colors.subText }}>
                FII INDEX FUT LONG %
              </span>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '1px 6px',
                  borderRadius: 4,
                  background: `${biasColor}22`,
                  color: biasColor,
                }}
              >
                {summary?.fiiIdxFutBias || 'NEUTRAL'}
              </span>
            </div>
            <div
              style={{
                fontSize: 18,
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
                color: biasColor,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <span>
                {summary && (summary.fnoSessionCount ?? 0) > 0 && Number.isFinite(summary.fiiIdxFutLongPct)
                  ? `${summary.fiiIdxFutLongPct.toFixed(2)}%`
                  : '--'}
              </span>
              {summary && (summary.fnoSessionCount ?? 0) > 0 && summary.fiiIdxFutBias === 'BULLISH' && <TrendingUp size={15} />}
              {summary && (summary.fnoSessionCount ?? 0) > 0 && summary.fiiIdxFutBias === 'BEARISH' && <TrendingDown size={15} />}
            </div>
            <div style={{ fontSize: 10.5, color: colors.subText }}>
              Net:{' '}
              {summary && (summary.fnoSessionCount ?? 0) > 0
                ? formatContracts(summary.fiiIdxFutNet)
                : '--'}{' '}
              (Δ{' '}
              {summary && (summary.fnoSessionCount ?? 0) > 0
                ? formatContracts(summary.fiiIdxFutNetChange)
                : '--'}
              )
            </div>
          </div>
        </div>

        {/* Multi-Line Chart Card */}
        <section
          data-testid="fii-dii-chart-section"
          style={{
            borderRadius: 10,
            border: `1px solid ${colors.border}`,
            background: colors.cardBg,
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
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
            {/* Metric Mode Switcher */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {CHART_MODE_OPTIONS.map((m) => {
                const active = chartMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-testid={`fii-dii-mode-${m.id}`}
                    onClick={() => updateScannerPreferences({ fiiDii: { chartMode: m.id } })}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 6,
                      border: `1px solid ${active ? '#2962FF' : colors.border}`,
                      background: active ? '#2962FF' : colors.inputBg,
                      color: active ? '#FFFFFF' : colors.text,
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            {/* Interactive Series Toggles */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {allSeries.map((s) => {
                const hidden = Boolean(hiddenSeries[s.key]);
                return (
                  <button
                    key={s.key}
                    type="button"
                    data-testid={`fii-dii-legend-${s.key}`}
                    onClick={() => toggleSeriesVisibility(s.key)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '3px 8px',
                      borderRadius: 5,
                      border: `1px solid ${hidden ? colors.border : `${s.color}55`}`,
                      background: hidden ? 'transparent' : `${s.color}18`,
                      color: hidden ? colors.subText : colors.text,
                      fontSize: 11,
                      fontWeight: 600,
                      opacity: hidden ? 0.5 : 1,
                      cursor: 'pointer',
                    }}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: s.color,
                        display: 'inline-block',
                      }}
                    />
                    <span>{s.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {chartMode === 'CASH_NET' && chartPoints.length < 2 && (
            <div
              data-testid="fii-dii-cash-single-note"
              style={{
                fontSize: 11,
                color: colors.subText,
                padding: '5px 10px',
                borderRadius: 6,
                background: colors.headerBg,
                border: `1px solid ${colors.border}`,
              }}
            >
              Daily Cash FII/DII history accumulates automatically in SQLite ({chartPoints.length}{' '}
              session stored so far). Use F&amp;O tabs for immediate {data?.summary?.fnoSessionCount ?? days}
              -session trend lines.
            </div>
          )}

          {/* SVG Line Chart */}
          <div style={{ position: 'relative', width: '100%', minHeight: 240 }}>
            {chartPoints.length === 0 ? (
              <div
                style={{
                  height: 230,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: colors.subText,
                  fontSize: 12,
                }}
              >
                {isLoading ? 'Loading NSE FII / DII series...' : 'No chart data points available.'}
              </div>
            ) : (
              <svg
                data-testid="fii-dii-line-chart"
                viewBox={`0 0 ${chartGeometry.W} ${chartGeometry.H}`}
                style={{ width: '100%', height: 250, display: 'block', userSelect: 'none' }}
                onMouseMove={handleSvgMouseMove}
                onMouseLeave={() => setHoverIdx(null)}
              >
                {/* Horizontal gridlines + Y labels */}
                {chartGeometry.yTicks.map((tick, i) => (
                  <g key={i}>
                    <line
                      x1={chartGeometry.padL}
                      x2={chartGeometry.W - chartGeometry.padR}
                      y1={tick.y}
                      y2={tick.y}
                      stroke={colors.grid}
                      strokeWidth={1}
                    />
                    <text
                      x={chartGeometry.padL - 8}
                      y={tick.y + 3.5}
                      textAnchor="end"
                      fontSize={10}
                      fill={colors.subText}
                    >
                      {formatAxisTick(tick.val, activeModeMeta.unit)}
                    </text>
                  </g>
                ))}

                {/* Reference baseline (0 or 50%) */}
                {chartGeometry.refY !== null && (
                  <line
                    x1={chartGeometry.padL}
                    x2={chartGeometry.W - chartGeometry.padR}
                    y1={chartGeometry.refY}
                    y2={chartGeometry.refY}
                    stroke={isDark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.25)'}
                    strokeDasharray="4 4"
                    strokeWidth={1}
                  />
                )}

                {/* X-axis date labels */}
                {chartPoints.map((pt, idx) => {
                  const lastIdx = chartPoints.length - 1;
                  const step = Math.max(1, Math.ceil(chartPoints.length / 8));
                  const isEdge = idx === 0 || idx === lastIdx;
                  if (!isEdge && (idx % step !== 0 || lastIdx - idx < Math.max(1, Math.floor(step / 2)))) {
                    return null;
                  }
                  const x = chartGeometry.toX(idx);
                  return (
                    <text
                      key={pt.date}
                      x={x}
                      y={chartGeometry.H - 7}
                      textAnchor={idx === 0 ? 'start' : idx === lastIdx ? 'end' : 'middle'}
                      fontSize={10}
                      fill={colors.subText}
                    >
                      {pt.label}
                    </text>
                  );
                })}

                {/* Hover vertical crosshair */}
                {hoverIdx !== null && hoveredPoint !== null && (
                  <line
                    x1={chartGeometry.toX(hoverIdx)}
                    x2={chartGeometry.toX(hoverIdx)}
                    y1={chartGeometry.padT}
                    y2={chartGeometry.H - chartGeometry.padB}
                    stroke={isDark ? 'rgba(255,255,255,0.25)' : 'rgba(15,23,42,0.25)'}
                    strokeDasharray="3 3"
                    strokeWidth={1}
                  />
                )}

                {/* Line Paths & Point Markers */}
                {chartGeometry.paths.map(({ series, coords, d }) => (
                  <g key={series.key} data-testid={`fii-dii-series-${series.key}`}>
                    {coords.length >= 2 && (
                      <path
                        d={d}
                        fill="none"
                        stroke={series.color}
                        strokeWidth={2.2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}
                    {coords.map((c) => {
                      const isHovered = hoverIdx === c.idx;
                      return (
                        <circle
                          key={`${series.key}-${c.idx}`}
                          cx={c.x}
                          cy={c.y}
                          r={isHovered ? 5 : coords.length <= 3 ? 4 : 2.6}
                          fill={series.color}
                          stroke={colors.cardBg}
                          strokeWidth={1.3}
                        />
                      );
                    })}
                  </g>
                ))}
              </svg>
            )}

            {/* Floating Hover Tooltip */}
            {hoveredPoint && (
              <div
                data-testid="fii-dii-chart-tooltip"
                style={{
                  position: 'absolute',
                  top: 8,
                  ...(hoverIdx !== null && hoverIdx > chartPoints.length * 0.6 ? { left: 72 } : { right: 14 }),
                  padding: '8px 10px',
                  borderRadius: 7,
                  border: `1px solid ${colors.border}`,
                  background: isDark ? 'rgba(15, 19, 29, 0.94)' : 'rgba(255, 255, 255, 0.96)',
                  boxShadow: '0 6px 18px rgba(0, 0, 0, 0.22)',
                  fontSize: 11,
                  pointerEvents: 'none',
                  minWidth: 168,
                }}
              >
                <div style={{ fontWeight: 700, color: colors.text, marginBottom: 4 }}>
                  {hoveredPoint.date}
                </div>
                {visibleSeries.map((s) => (
                  <div
                    key={s.key}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 12,
                      color: colors.subText,
                    }}
                  >
                    <span style={{ color: s.color, fontWeight: 600 }}>{s.label}:</span>
                    <span style={{ color: colors.text, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                      {formatSeriesValue(s.getValue(hoveredPoint), activeModeMeta.unit)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Bottom 2 Tables: Participant-Wise F&O Matrix + Daily History */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))',
            gap: 12,
          }}
        >
          {/* Participant-Wise F&O Open Interest Breakdown */}
          <section
            data-testid="fii-dii-participants-table"
            style={{
              borderRadius: 10,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                padding: '9px 13px',
                borderBottom: `1px solid ${colors.border}`,
                background: colors.headerBg,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span style={{ fontSize: 12.5, fontWeight: 700, color: colors.text }}>
                Participant-Wise F&amp;O OI ({data?.latestFnoDate || '--'})
              </span>
              <span style={{ fontSize: 10.5, color: colors.subText }}>Contracts</span>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                <thead>
                  <tr
                    style={{
                      color: colors.subText,
                      textAlign: 'right',
                      borderBottom: `1px solid ${colors.border}`,
                      fontSize: 10.5,
                    }}
                  >
                    <th style={{ padding: '7px 10px', textAlign: 'left' }}>Participant</th>
                    <th style={{ padding: '7px 8px' }}>Idx Fut Net</th>
                    <th style={{ padding: '7px 8px' }}>Long %</th>
                    <th style={{ padding: '7px 8px' }}>Stk Fut Net</th>
                    <th style={{ padding: '7px 8px' }}>Idx Call Net</th>
                    <th style={{ padding: '7px 10px' }}>Idx Put Net</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.latestParticipants ?? []).length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        style={{ padding: 14, textAlign: 'center', color: colors.subText }}
                      >
                        No participant derivatives OI rows loaded.
                      </td>
                    </tr>
                  ) : (
                    data!.latestParticipants.map((row) => (
                      <tr
                        key={row.participant}
                        data-testid={`fii-dii-participant-${row.participant}`}
                        style={{
                          borderBottom: `1px solid ${colors.border}`,
                          textAlign: 'right',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <td
                          style={{
                            padding: '8px 10px',
                            textAlign: 'left',
                            fontWeight: 700,
                            color: colors.text,
                          }}
                        >
                          {row.participant}
                        </td>
                        <td
                          style={{
                            padding: '8px 8px',
                            fontWeight: 700,
                            color: row.futIdxNet >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {formatContracts(row.futIdxNet)}
                        </td>
                        <td style={{ padding: '8px 8px', color: colors.text, fontWeight: 600 }}>
                          {Number.isFinite(row.futIdxLongPct) ? `${row.futIdxLongPct.toFixed(1)}%` : '--'}
                        </td>
                        <td
                          style={{
                            padding: '8px 8px',
                            color: row.futStkNet >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {formatContracts(row.futStkNet)}
                        </td>
                        <td
                          style={{
                            padding: '8px 8px',
                            color: row.optIdxCallNet >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {formatContracts(row.optIdxCallNet)}
                        </td>
                        <td
                          style={{
                            padding: '8px 10px',
                            color: row.optIdxPutNet >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {formatContracts(row.optIdxPutNet)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Daily Flow Session Log */}
          <section
            data-testid="fii-dii-history-table"
            style={{
              borderRadius: 10,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                padding: '9px 13px',
                borderBottom: `1px solid ${colors.border}`,
                background: colors.headerBg,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span style={{ fontSize: 12.5, fontWeight: 700, color: colors.text }}>
                Daily Institutional Session Log
              </span>
              <span style={{ fontSize: 10.5, color: colors.subText }}>
                Latest {data?.history?.length ?? 0} Sessions
              </span>
            </div>
            <div style={{ overflowX: 'auto', maxHeight: 230, overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                <thead>
                  <tr
                    style={{
                      color: colors.subText,
                      textAlign: 'right',
                      borderBottom: `1px solid ${colors.border}`,
                      fontSize: 10.5,
                    }}
                  >
                    <th style={{ padding: '7px 10px', textAlign: 'left' }}>Date</th>
                    <th style={{ padding: '7px 8px' }}>FII Cash</th>
                    <th style={{ padding: '7px 8px' }}>DII Cash</th>
                    <th style={{ padding: '7px 8px' }}>FII Idx %</th>
                    <th style={{ padding: '7px 10px' }}>FII Fut Net</th>
                  </tr>
                </thead>
                <tbody>
                  {reversedHistory.map((row) => (
                    <tr
                      key={row.date}
                      style={{
                        borderBottom: `1px solid ${colors.border}`,
                        textAlign: 'right',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      <td
                        style={{
                          padding: '7px 10px',
                          textAlign: 'left',
                          fontWeight: 600,
                          color: colors.text,
                        }}
                      >
                        {row.label}
                      </td>
                      <td
                        style={{
                          padding: '7px 8px',
                          color: row.cash
                            ? row.cash.fiiNetCr >= 0
                              ? '#089981'
                              : '#F23645'
                            : colors.subText,
                          fontWeight: 600,
                        }}
                      >
                        {row.cash ? formatCrore(row.cash.fiiNetCr) : '--'}
                      </td>
                      <td
                        style={{
                          padding: '7px 8px',
                          color: row.cash
                            ? row.cash.diiNetCr >= 0
                              ? '#089981'
                              : '#F23645'
                            : colors.subText,
                          fontWeight: 600,
                        }}
                      >
                        {row.cash ? formatCrore(row.cash.diiNetCr) : '--'}
                      </td>
                      <td style={{ padding: '7px 8px', color: colors.text }}>
                        {row.fno && Number.isFinite(row.fno.fiiFutIdxLongPct)
                          ? `${row.fno.fiiFutIdxLongPct.toFixed(1)}%`
                          : '--'}
                      </td>
                      <td
                        style={{
                          padding: '7px 10px',
                          color: row.fno
                            ? row.fno.fiiFutIdxNet >= 0
                              ? '#089981'
                              : '#F23645'
                            : colors.subText,
                          fontWeight: 600,
                        }}
                      >
                        {row.fno ? formatContracts(row.fno.fiiFutIdxNet) : '--'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
        </div>
      </div>
    </div>
  );
};
