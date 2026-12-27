import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Compass,
  Crosshair,
  RefreshCw,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  SectorRotationFilter,
  SectorRotationItem,
  SectorRotationQuadrant,
  SectorRotationResponse,
  SectorRotationTimeframe,
} from '../../types/market';
import type { StrikePickerBias } from './smart-strike-engine';
import { openNseSpotChart } from './nse-chart-helper';

export interface SectorRotationPanelProps {
  onPickStrikesForSymbol?: (symbol: string, bias: StrikePickerBias) => void;
}

const TIMEFRAME_OPTIONS: readonly SectorRotationTimeframe[] = ['1D', '1W', '1M'];

const FLOW_FILTER_OPTIONS: ReadonlyArray<{ id: SectorRotationFilter; label: string }> = [
  { id: 'ALL', label: 'All Sectors' },
  { id: 'INFLOW', label: 'Money Inflow ↑' },
  { id: 'OUTFLOW', label: 'Money Outflow ↓' },
];

function getQuadrantMeta(quadrant: SectorRotationQuadrant): {
  label: string;
  shortLabel: string;
  color: string;
} {
  switch (quadrant) {
    case 'INFLOW_LEADING':
      return { label: 'Leading (Inflow)', shortLabel: 'Leading', color: '#089981' };
    case 'IMPROVING_INFLOW':
      return { label: 'Improving (Fresh Inflow)', shortLabel: 'Improving', color: '#2962FF' };
    case 'WEAKENING_OUTFLOW':
      return { label: 'Weakening (Rotating Out)', shortLabel: 'Weakening', color: '#F59E0B' };
    case 'OUTFLOW_LAGGING':
      return { label: 'Lagging (Outflow)', shortLabel: 'Lagging', color: '#F23645' };
    default:
      return { label: 'Neutral', shortLabel: 'Neutral', color: '#848E9C' };
  }
}

function formatSignedPct(val: number | undefined | null): string {
  if (val === undefined || val === null || !Number.isFinite(val)) return '--';
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}%`;
}

export const SectorRotationPanel: React.FC<SectorRotationPanelProps> = React.memo(({
  onPickStrikesForSymbol,
}) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const { timeframe, flowFilter } = useAppStore((s) => s.scannerPreferences.sectorRotation);
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [data, setData] = useState<SectorRotationResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<string | null>(null);
  const [hoveredSector, setHoveredSector] = useState<SectorRotationItem | null>(null);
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
      grid: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.09)',
    }),
    [isDark],
  );

  const loadRotation = useCallback(
    async (tf: SectorRotationTimeframe, forceRefresh = false) => {
      const reqId = ++reqIdRef.current;
      setIsLoading(true);
      setFetchError(null);
      try {
        const res = await backendClient.fetchSectorRotation({
          timeframe: tf,
          refresh: forceRefresh,
        });
        if (!isMountedRef.current || reqId !== reqIdRef.current) return;
        const nextSectors = Array.isArray(res?.sectors) ? res.sectors : [];
        setData(res);
        setHoveredSector(null);
        setSelectedIndex((prev) => {
          if (prev && nextSectors.some((s) => s.index === prev)) return prev;
          return nextSectors[0]?.index ?? null;
        });
      } catch (err) {
        if (!isMountedRef.current || reqId !== reqIdRef.current) return;
        setFetchError(err instanceof Error ? err.message : 'Unable to load sector rotation.');
      } finally {
        if (isMountedRef.current && reqId === reqIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadRotation(timeframe, false);
  }, [timeframe, loadRotation]);

  useEffect(() => {
    setHoveredSector(null);
  }, [flowFilter, timeframe]);

  const sectors = useMemo(() => data?.sectors ?? [], [data?.sectors]);

  const filteredSectors = useMemo(() => {
    if (flowFilter === 'INFLOW') return sectors.filter((s) => s.flowDirection === 'INFLOW');
    if (flowFilter === 'OUTFLOW') return sectors.filter((s) => s.flowDirection === 'OUTFLOW');
    return sectors;
  }, [sectors, flowFilter]);

  const topInflowSectors = useMemo(
    () =>
      [...sectors]
        .filter((s) => s.flowDirection === 'INFLOW')
        .sort((a, b) => b.flowScore - a.flowScore || b.activeRs - a.activeRs)
        .slice(0, 3),
    [sectors],
  );
  const topOutflowSectors = useMemo(
    () =>
      [...sectors]
        .filter((s) => s.flowDirection === 'OUTFLOW')
        .sort((a, b) => a.flowScore - b.flowScore || a.activeRs - b.activeRs)
        .slice(0, 3),
    [sectors],
  );

  const activeSector = useMemo(
    () =>
      filteredSectors.find((s) => s.index === selectedIndex) ??
      filteredSectors[0] ??
      sectors.find((s) => s.index === selectedIndex) ??
      sectors[0] ??
      null,
    [filteredSectors, sectors, selectedIndex],
  );

  const rrgPlot = useMemo(() => {
    const W = 460;
    const H = 280;
    const padL = 44;
    const padR = 20;
    const padT = 22;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    let maxAbsX = 2.5;
    let maxAbsY = 2.0;
    for (const s of filteredSectors) {
      if (Number.isFinite(s.trendRs)) {
        maxAbsX = Math.max(maxAbsX, Math.abs(s.trendRs) * 1.18);
      }
      if (Number.isFinite(s.momentumRs)) {
        maxAbsY = Math.max(maxAbsY, Math.abs(s.momentumRs) * 1.22);
      }
    }

    const toX = (val: number) => {
      const safeVal = Number.isFinite(val) ? val : 0;
      return padL + ((safeVal + maxAbsX) / (2 * maxAbsX)) * plotW;
    };
    const toY = (val: number) => {
      const safeVal = Number.isFinite(val) ? val : 0;
      return padT + (1 - (safeVal + maxAbsY) / (2 * maxAbsY)) * plotH;
    };

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      midX: toX(0),
      midY: toY(0),
      toX,
      toY,
    };
  }, [filteredSectors]);

  const maxAbsActiveRs = useMemo(() => {
    let m = 1.0;
    for (const s of filteredSectors) {
      if (Number.isFinite(s.activeRs)) {
        m = Math.max(m, Math.abs(s.activeRs));
      }
    }
    return m;
  }, [filteredSectors]);

  const openStockChart = useCallback((sym: string) => {
    openNseSpotChart(sym, { timeframe: '5m' });
  }, []);

  const benchPct =
    timeframe === '1D'
      ? data?.benchmark?.pct1d
      : timeframe === '1W'
        ? data?.benchmark?.pct1w
        : data?.benchmark?.pct1m;

  return (
    <div
      data-testid="sector-rotation-panel"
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
      {/* Header & Controls */}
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
          <Compass size={16} color="#2962FF" />
          <span style={{ fontSize: 13.5, fontWeight: 700, color: colors.text }}>
            NSE Sector Rotation &amp; Money Flow
          </span>
          {data?.benchmark && data.benchmark.last > 0 && (
            <span
              data-testid="sector-rotation-benchmark"
              style={{
                padding: '3px 8px',
                borderRadius: 5,
                background: colors.cardBg,
                border: `1px solid ${colors.border}`,
                fontSize: 11,
                fontWeight: 600,
                color: colors.text,
              }}
            >
              NIFTY 50: {data.benchmark.last.toLocaleString('en-IN')}{' '}
              <span
                style={{
                  color: (benchPct ?? 0) >= 0 ? '#089981' : '#F23645',
                  fontWeight: 700,
                }}
              >
                ({formatSignedPct(benchPct)})
              </span>
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {/* Timeframe Switcher */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {TIMEFRAME_OPTIONS.map((tf) => {
              const active = timeframe === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  data-testid={`sr-tf-${tf}`}
                  onClick={() => updateScannerPreferences({ sectorRotation: { timeframe: tf } })}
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
                  {tf}
                </button>
              );
            })}
          </div>

          {/* Flow Direction Filter */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {FLOW_FILTER_OPTIONS.map((opt) => {
              const active = flowFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`sr-filter-${opt.id}`}
                  onClick={() => updateScannerPreferences({ sectorRotation: { flowFilter: opt.id } })}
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
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            data-testid="sr-refresh-btn"
            onClick={() => void loadRotation(timeframe, true)}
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
            <span>{isLoading ? 'Scanning...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Main Content */}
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
            data-testid="sr-status-banner"
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              border: `1px solid ${isDark ? 'rgba(245, 158, 11, 0.35)' : '#FCD34D'}`,
              background: isDark ? 'rgba(245, 158, 11, 0.08)' : '#FFFBEB',
              color: isDark ? '#FBBF24' : '#B45309',
              fontSize: 11.5,
            }}
          >
            {fetchError || data?.statusReason}
          </div>
        )}

        {/* Top 2 Summary Cards: Inflow vs Outflow */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
            gap: 12,
          }}
        >
          {/* Money Flowing In */}
          <div
            data-testid="sr-inflow-summary-card"
            style={{
              padding: '11px 14px',
              borderRadius: 10,
              border: `1px solid ${isDark ? 'rgba(8, 153, 129, 0.32)' : '#A7F3D0'}`,
              background: isDark ? 'rgba(8, 153, 129, 0.07)' : '#ECFDF5',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: '#089981',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <TrendingUp size={14} />
                MONEY FLOWING IN (Top Sectors)
              </span>
              <span style={{ fontSize: 10.5, color: colors.subText }}>
                {data?.summary?.inflowCount ?? 0} Sectors Inflow
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {topInflowSectors.length === 0 ? (
                <span style={{ fontSize: 11, color: colors.subText }}>
                  No strong inflow sectors in this window.
                </span>
              ) : (
                topInflowSectors.map((sec) => (
                  <button
                    key={sec.index}
                    type="button"
                    onClick={() => setSelectedIndex(sec.index)}
                    style={{
                      padding: '5px 9px',
                      borderRadius: 6,
                      border: `1px solid ${
                        selectedIndex === sec.index ? '#089981' : 'rgba(8, 153, 129, 0.3)'
                      }`,
                      background: colors.cardBg,
                      color: colors.text,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {sec.shortName}{' '}
                    <span style={{ color: '#089981' }}>
                      {formatSignedPct(sec.activePct)} (RS {formatSignedPct(sec.activeRs)})
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Money Flowing Out */}
          <div
            data-testid="sr-outflow-summary-card"
            style={{
              padding: '11px 14px',
              borderRadius: 10,
              border: `1px solid ${isDark ? 'rgba(242, 54, 69, 0.32)' : '#FECACA'}`,
              background: isDark ? 'rgba(242, 54, 69, 0.07)' : '#FEF2F2',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: '#F23645',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <TrendingDown size={14} />
                MONEY FLOWING OUT (Exit Sectors)
              </span>
              <span style={{ fontSize: 10.5, color: colors.subText }}>
                {data?.summary?.outflowCount ?? 0} Sectors Outflow
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {topOutflowSectors.length === 0 ? (
                <span style={{ fontSize: 11, color: colors.subText }}>
                  No outflow sectors in this window.
                </span>
              ) : (
                topOutflowSectors.map((sec) => (
                  <button
                    key={sec.index}
                    type="button"
                    onClick={() => setSelectedIndex(sec.index)}
                    style={{
                      padding: '5px 9px',
                      borderRadius: 6,
                      border: `1px solid ${
                        selectedIndex === sec.index ? '#F23645' : 'rgba(242, 54, 69, 0.3)'
                      }`,
                      background: colors.cardBg,
                      color: colors.text,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {sec.shortName}{' '}
                    <span style={{ color: '#F23645' }}>
                      {formatSignedPct(sec.activePct)} (RS {formatSignedPct(sec.activeRs)})
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Visual Section: 4-Quadrant RRG Map + Bidirectional RS Flow Bars */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
            gap: 12,
          }}
        >
          {/* Left: 4-Quadrant Rotation Chart */}
          <section
            style={{
              borderRadius: 10,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              padding: 12,
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: colors.text }}>
                4-Quadrant Rotation Map (vs NIFTY 50)
              </span>
              <span style={{ fontSize: 10.5, color: colors.subText }}>
                X: Trend RS · Y: Momentum RS
              </span>
            </div>

            <svg
              data-testid="sector-rotation-quadrant-chart"
              viewBox={`0 0 ${rrgPlot.W} ${rrgPlot.H}`}
              style={{ width: '100%', height: 270, display: 'block', userSelect: 'none' }}
              onMouseLeave={() => setHoveredSector(null)}
            >
              {/* Quadrant tinted backgrounds */}
              {/* Top-Right: Leading */}
              <rect
                x={rrgPlot.midX}
                y={rrgPlot.padT}
                width={rrgPlot.W - rrgPlot.padR - rrgPlot.midX}
                height={rrgPlot.midY - rrgPlot.padT}
                fill="rgba(8, 153, 129, 0.08)"
              />
              {/* Top-Left: Improving */}
              <rect
                x={rrgPlot.padL}
                y={rrgPlot.padT}
                width={rrgPlot.midX - rrgPlot.padL}
                height={rrgPlot.midY - rrgPlot.padT}
                fill="rgba(41, 98, 255, 0.08)"
              />
              {/* Bottom-Right: Weakening */}
              <rect
                x={rrgPlot.midX}
                y={rrgPlot.midY}
                width={rrgPlot.W - rrgPlot.padR - rrgPlot.midX}
                height={rrgPlot.H - rrgPlot.padB - rrgPlot.midY}
                fill="rgba(245, 158, 11, 0.08)"
              />
              {/* Bottom-Left: Lagging */}
              <rect
                x={rrgPlot.padL}
                y={rrgPlot.midY}
                width={rrgPlot.midX - rrgPlot.padL}
                height={rrgPlot.H - rrgPlot.padB - rrgPlot.midY}
                fill="rgba(242, 54, 69, 0.08)"
              />

              {/* Axes */}
              <line
                x1={rrgPlot.padL}
                x2={rrgPlot.W - rrgPlot.padR}
                y1={rrgPlot.midY}
                y2={rrgPlot.midY}
                stroke={colors.grid}
                strokeDasharray="4 4"
              />
              <line
                x1={rrgPlot.midX}
                x2={rrgPlot.midX}
                y1={rrgPlot.padT}
                y2={rrgPlot.H - rrgPlot.padB}
                stroke={colors.grid}
                strokeDasharray="4 4"
              />

              {/* Quadrant Corner Labels */}
              <text x={rrgPlot.padL + 6} y={rrgPlot.padT + 13} fontSize={9.5} fontWeight={700} fill="#2962FF">
                IMPROVING (Fresh Inflow)
              </text>
              <text
                x={rrgPlot.W - rrgPlot.padR - 6}
                y={rrgPlot.padT + 13}
                textAnchor="end"
                fontSize={9.5}
                fontWeight={700}
                fill="#089981"
              >
                LEADING (Strong Inflow)
              </text>
              <text
                x={rrgPlot.padL + 6}
                y={rrgPlot.H - rrgPlot.padB - 6}
                fontSize={9.5}
                fontWeight={700}
                fill="#F23645"
              >
                LAGGING (Heavy Outflow)
              </text>
              <text
                x={rrgPlot.W - rrgPlot.padR - 6}
                y={rrgPlot.H - rrgPlot.padB - 6}
                textAnchor="end"
                fontSize={9.5}
                fontWeight={700}
                fill="#F59E0B"
              >
                WEAKENING (Rotating Out)
              </text>

              {/* Sector Dots */}
              {filteredSectors.map((sec) => {
                const cx = rrgPlot.toX(sec.trendRs);
                const cy = rrgPlot.toY(sec.momentumRs);
                const qMeta = getQuadrantMeta(sec.quadrant);
                const isSelected = activeSector?.index === sec.index;
                return (
                  <g
                    key={sec.index}
                    data-testid={`sr-dot-${sec.shortName}`}
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setHoveredSector(sec)}
                    onClick={() => setSelectedIndex(sec.index)}
                  >
                    <circle
                      cx={cx}
                      cy={cy}
                      r={isSelected ? 7.5 : 5.5}
                      fill={qMeta.color}
                      stroke={isSelected ? '#FFFFFF' : colors.cardBg}
                      strokeWidth={isSelected ? 2 : 1.3}
                    />
                    <text
                      x={cx > rrgPlot.W - 85 ? cx - 8 : cx + 8}
                      y={cy + 3}
                      textAnchor={cx > rrgPlot.W - 85 ? 'end' : 'start'}
                      fontSize={9.5}
                      fontWeight={isSelected ? 700 : 600}
                      fill={colors.text}
                    >
                      {sec.shortName}
                    </text>
                  </g>
                );
              })}
            </svg>

            {hoveredSector && (
              <div
                style={{
                  position: 'absolute',
                  top: 38,
                  right: 14,
                  padding: '7px 10px',
                  borderRadius: 7,
                  border: `1px solid ${colors.border}`,
                  background: isDark ? 'rgba(15, 19, 29, 0.94)' : 'rgba(255, 255, 255, 0.96)',
                  fontSize: 11,
                  pointerEvents: 'none',
                  boxShadow: '0 4px 14px rgba(0,0,0,0.22)',
                }}
              >
                <div style={{ fontWeight: 700, color: colors.text }}>{hoveredSector.index}</div>
                <div style={{ color: colors.subText }}>
                  {timeframe} Chg:{' '}
                  <strong style={{ color: colors.text }}>{formatSignedPct(hoveredSector.activePct)}</strong> ·
                  RS: <strong style={{ color: colors.text }}>{formatSignedPct(hoveredSector.activeRs)}</strong>
                </div>
                <div style={{ color: colors.subText }}>
                  Breadth:{' '}
                  <strong style={{ color: colors.text }}>
                    {Number.isFinite(hoveredSector.breadthPct) ? `${hoveredSector.breadthPct.toFixed(0)}%` : '--'}
                  </strong>{' '}
                  ({hoveredSector.advances}↑ / {hoveredSector.declines}↓)
                </div>
              </div>
            )}
          </section>

          {/* Right: Relative Strength Bar Ranking */}
          <section
            data-testid="sr-rs-bars"
            style={{
              borderRadius: 10,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: colors.text }}>
                Relative Strength ({timeframe}) vs NIFTY 50
              </span>
              <span style={{ fontSize: 10.5, color: colors.subText }}>Inflow ↑ / Outflow ↓</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 270, overflowY: 'auto' }}>
              {filteredSectors.map((sec) => {
                const safeRs = Number.isFinite(sec.activeRs) ? sec.activeRs : 0;
                const isPos = safeRs >= 0;
                const widthPct = Math.min(100, (Math.abs(safeRs) / maxAbsActiveRs) * 100);
                const qMeta = getQuadrantMeta(sec.quadrant);
                const isSelected = activeSector?.index === sec.index;
                return (
                  <button
                    key={sec.index}
                    type="button"
                    onClick={() => setSelectedIndex(sec.index)}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '92px 1fr 64px',
                      alignItems: 'center',
                      gap: 8,
                      padding: '4px 6px',
                      borderRadius: 6,
                      border: `1px solid ${isSelected ? qMeta.color : 'transparent'}`,
                      background: isSelected ? `${qMeta.color}14` : 'transparent',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ fontSize: 11, fontWeight: 700, color: colors.text }}>
                      {sec.shortName}
                    </span>
                    <div
                      style={{
                        height: 8,
                        borderRadius: 4,
                        background: colors.headerBg,
                        overflow: 'hidden',
                        display: 'grid',
                        gridTemplateColumns: '1fr 1px 1fr',
                        alignItems: 'center',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'flex-end', height: '100%' }}>
                        {!isPos && (
                          <div
                            style={{
                              width: `${Math.max(8, widthPct)}%`,
                              height: '100%',
                              borderRadius: '4px 0 0 4px',
                              background: '#F23645',
                            }}
                          />
                        )}
                      </div>
                      <div style={{ height: '100%', background: colors.border }} />
                      <div style={{ display: 'flex', justifyContent: 'flex-start', height: '100%' }}>
                        {isPos && (
                          <div
                            style={{
                              width: `${Math.max(8, widthPct)}%`,
                              height: '100%',
                              borderRadius: '0 4px 4px 0',
                              background: '#089981',
                            }}
                          />
                        )}
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        textAlign: 'right',
                        fontVariantNumeric: 'tabular-nums',
                        color: isPos ? '#089981' : '#F23645',
                      }}
                    >
                      {formatSignedPct(sec.activeRs)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* Selected Sector Key F&O Constituents Strip */}
        {activeSector && (
          <section
            data-testid="sr-constituents-strip"
            style={{
              padding: '10px 14px',
              borderRadius: 10,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: colors.text }}>
                {activeSector.index} — Key F&amp;O Leaders:
              </span>
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  padding: '2px 7px',
                  borderRadius: 5,
                  background: `${getQuadrantMeta(activeSector.quadrant).color}22`,
                  color: getQuadrantMeta(activeSector.quadrant).color,
                }}
              >
                {getQuadrantMeta(activeSector.quadrant).label}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {(activeSector.keyStocks ?? []).map((sym) => (
                <div
                  key={sym}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '3px 6px',
                    borderRadius: 6,
                    border: `1px solid ${colors.border}`,
                    background: colors.inputBg,
                  }}
                >
                  <button
                    type="button"
                    data-testid={`sr-stock-chart-${sym}`}
                    onClick={() => openStockChart(sym)}
                    title={`Open ${sym} Chart`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      border: 'none',
                      background: 'transparent',
                      color: colors.text,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    <span>{sym}</span>
                    <ArrowUpRight size={11} color={colors.subText} />
                  </button>
                  {onPickStrikesForSymbol && (
                    <button
                      type="button"
                      data-testid={`sr-stock-strikes-${sym}`}
                      onClick={() =>
                        onPickStrikesForSymbol(
                          sym,
                          activeSector.flowDirection === 'INFLOW' ? 'BULLISH_BUY' : 'BEARISH_BUY',
                        )
                      }
                      title={`Pick Smart Strikes for ${sym}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 2,
                        padding: '2px 5px',
                        borderRadius: 4,
                        border: 'none',
                        background:
                          activeSector.flowDirection === 'INFLOW'
                            ? 'rgba(8, 153, 129, 0.16)'
                            : 'rgba(242, 54, 69, 0.16)',
                        color:
                          activeSector.flowDirection === 'INFLOW' ? '#089981' : '#F23645',
                        fontSize: 10,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      <Crosshair size={10} />
                      <span>Strikes</span>
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Full Sector Rotation Matrix Table */}
        <section
          data-testid="sector-rotation-table"
          style={{
            borderRadius: 10,
            border: `1px solid ${colors.border}`,
            background: colors.cardBg,
            overflow: 'hidden',
          }}
        >
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr
                  style={{
                    color: colors.subText,
                    textAlign: 'right',
                    borderBottom: `1px solid ${colors.border}`,
                    background: colors.headerBg,
                    fontSize: 10.5,
                  }}
                >
                  <th style={{ padding: '8px 12px', textAlign: 'left' }}>Sector</th>
                  <th style={{ padding: '8px 8px' }}>Spot</th>
                  <th style={{ padding: '8px 8px' }}>1D %</th>
                  <th style={{ padding: '8px 8px' }}>1W %</th>
                  <th style={{ padding: '8px 8px' }}>1M %</th>
                  <th style={{ padding: '8px 8px' }}>RS vs NIFTY</th>
                  <th style={{ padding: '8px 8px' }}>Breadth</th>
                  <th style={{ padding: '8px 12px', textAlign: 'left' }}>Rotation Status</th>
                </tr>
              </thead>
              <tbody>
                {filteredSectors.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ padding: 18, textAlign: 'center', color: colors.subText }}>
                      {isLoading ? 'Scanning NSE Sectoral Indices...' : 'No sectors match this filter.'}
                    </td>
                  </tr>
                ) : (
                  filteredSectors.map((sec) => {
                    const qMeta = getQuadrantMeta(sec.quadrant);
                    const isSelected = activeSector?.index === sec.index;
                    return (
                      <tr
                        key={sec.index}
                        data-testid={`sr-row-${sec.shortName}`}
                        onClick={() => setSelectedIndex(sec.index)}
                        style={{
                          borderBottom: `1px solid ${colors.border}`,
                          textAlign: 'right',
                          cursor: 'pointer',
                          background: isSelected
                            ? isDark
                              ? 'rgba(41, 98, 255, 0.10)'
                              : 'rgba(41, 98, 255, 0.06)'
                            : 'transparent',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <td
                          style={{
                            padding: '9px 12px',
                            textAlign: 'left',
                            fontWeight: 700,
                            color: colors.text,
                          }}
                        >
                          {sec.index}
                        </td>
                        <td style={{ padding: '9px 8px', color: colors.text }}>
                          {Number.isFinite(sec.last) ? sec.last.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '--'}
                        </td>
                        <td
                          style={{
                            padding: '9px 8px',
                            fontWeight: 700,
                            color: sec.pct1d >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {formatSignedPct(sec.pct1d)}
                        </td>
                        <td
                          style={{
                            padding: '9px 8px',
                            color: sec.pct1w >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {formatSignedPct(sec.pct1w)}
                        </td>
                        <td
                          style={{
                            padding: '9px 8px',
                            color: sec.pct1m >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {formatSignedPct(sec.pct1m)}
                        </td>
                        <td
                          style={{
                            padding: '9px 8px',
                            fontWeight: 700,
                            color: sec.activeRs >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {formatSignedPct(sec.activeRs)}
                        </td>
                        <td style={{ padding: '9px 8px', color: colors.text }}>
                          {sec.advances}↑ / {sec.declines}↓ ({Number.isFinite(sec.breadthPct) ? `${sec.breadthPct.toFixed(0)}%` : '--'})
                        </td>
                        <td style={{ padding: '9px 12px', textAlign: 'left' }}>
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 5,
                              background: `${qMeta.color}20`,
                              color: qMeta.color,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {qMeta.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
        </div>
      </div>
    </div>
  );
});
