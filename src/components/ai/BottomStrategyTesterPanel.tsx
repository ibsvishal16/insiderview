/**
 * Docked Bottom Strategy Tester Panel (Vela-style live Equity Curve + 5 KPI Strip + List of Trades).
 *
 * Automatically opens directly underneath the candlestick chart the moment an AI-generated
 * strategy compiles and plots onto the chart — zero extra clicks required!
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Code2, ListFilter, Trash2, TrendingUp, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';

function formatShortDate(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return '';
  return new Date(sec * 1000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

function formatDateRange(startSec?: number, endSec?: number): string {
  if (!startSec || !endSec || !Number.isFinite(startSec) || !Number.isFinite(endSec)) return '';
  const s = new Date(startSec * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const e = new Date(endSec * 1000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return `${s} – ${e}`;
}

function formatDateTimeCell(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return '—';
  return new Date(sec * 1000).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatSignedUsd(v: number): string {
  if (!Number.isFinite(v)) return '0.00 USD';
  const sign = v > 0 ? '+' : v < 0 ? '-' : '';
  return `${sign}${Math.abs(v).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} USD`;
}

export const BottomStrategyTesterPanel: React.FC = () => {
  const session = useAppStore((s) => s.activeStrategyTester);
  const subTab = useAppStore((s) => s.strategyTesterSubTab);
  const setSubTab = useAppStore((s) => s.setStrategyTesterSubTab);
  const clearStrategyTester = useAppStore((s) => s.clearStrategyTester);
  const setPaperBottomPanelOpen = useAppStore((s) => s.setPaperBottomPanelOpen);
  const removeActivePythonOverlay = useAppStore((s) => s.removeActivePythonOverlay);
  const openPythonStudioWithDraft = useAppStore((s) => s.openPythonStudioWithDraft);
  const appTheme = useAppStore((s) => s.appTheme);

  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const svgContainerRef = useRef<HTMLDivElement | null>(null);
  const [svgDims, setSvgDims] = useState<{ w: number; h: number }>({ w: 920, h: 132 });

  useEffect(() => {
    const el = svgContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(240, Math.round(rect.width));
      const h = Math.max(92, Math.round(rect.height));
      setSvgDims((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [subTab, session?.scriptId]);

  const isLight = appTheme === 'light';
  const isMidnight = appTheme === 'midnight';
  const isNebula = appTheme === 'nebula';
  const bg = isLight ? '#FFFFFF' : isNebula ? '#060917' : isMidnight ? '#05070C' : '#090C12';
  const border = isLight ? '#E2E8F0' : isNebula ? '#1B2342' : '#181D29';
  const text = isLight ? '#0F172A' : isNebula ? '#E5ECFF' : '#F4F4F5';
  const sub = isLight ? '#64748B' : isNebula ? '#7C89AC' : '#7D8596';
  const green = isLight ? '#047857' : isNebula ? '#36D6B8' : '#10B981';
  const red = isLight ? '#DC2626' : isNebula ? '#F87185' : '#F43F5E';
  const amber = isLight ? '#B45309' : '#F59E0B';

  const backtest = session?.runResult.backtest ?? null;
  const metrics = backtest?.metrics ?? null;
  const trades = backtest?.trades ?? [];

  const curveData = useMemo(() => {
    const rawAll = backtest?.equityCurve ?? [];
    const raw = rawAll.filter(
      (pt) => pt && Number.isFinite(pt.equity) && Number.isFinite(pt.timeSec),
    );
    if (raw.length < 2 || !metrics) return null;
    const base = Number.isFinite(metrics.initialCapital) && metrics.initialCapital > 0 ? metrics.initialCapital : 100_000;
    // Downsample smoothly to <= 160 SVG points for silky responsiveness
    const maxPts = 160;
    const count = Math.min(raw.length, maxPts);
    const step = (raw.length - 1) / Math.max(1, count - 1);
    const pts: Array<{ timeSec: number; netPnl: number; equity: number }> = [];
    let minVal = 0;
    let maxVal = 0;
    for (let i = 0; i < count; i += 1) {
      const src = raw[Math.min(raw.length - 1, Math.round(i * step))];
      const netPnl = src.equity - base;
      if (netPnl < minVal) minVal = netPnl;
      if (netPnl > maxVal) maxVal = netPnl;
      pts.push({ timeSec: src.timeSec, netPnl, equity: src.equity });
    }
    const padRange = Math.max(Math.abs(maxVal - minVal) * 0.14, 1);
    return {
      pts,
      minY: Math.min(0, minVal) - padRange,
      maxY: Math.max(0, maxVal) + padRange,
      startSec: raw[0].timeSec,
      endSec: raw[raw.length - 1].timeSec,
    };
  }, [backtest?.equityCurve, metrics]);

  if (!session || !backtest || !metrics) {
    return (
      <div
        data-testid="bottom-strategy-tester-empty"
        style={{
          flex: 1,
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: bg,
          color: sub,
          fontSize: 12,
          padding: '0 32px',
          textAlign: 'center',
        }}
      >
        <span>
          No strategy backtest active. Ask Insiderview AI to build a strategy (e.g. &ldquo;create volume profile strategy&rdquo;).
        </span>
        <button
          type="button"
          data-testid="strategy-tester-empty-close-btn"
          onClick={() => setPaperBottomPanelOpen(false)}
          aria-label="Close Strategy Tester"
          style={{
            position: 'absolute',
            top: 8,
            right: 10,
            background: 'transparent',
            border: 'none',
            color: sub,
            cursor: 'pointer',
            padding: 4,
            display: 'inline-flex',
          }}
        >
          <X size={14} />
        </button>
      </div>
    );
  }

  const width = svgDims.w;
  const height = svgDims.h;
  const padL = 10;
  const padR = 54;
  const padT = 10;
  const padB = 22;
  const innerW = Math.max(40, width - padL - padR);
  const innerH = Math.max(40, height - padT - padB);

  const toX = (idx: number, total: number) =>
    padL + (idx / Math.max(1, total - 1)) * innerW;
  const toY = (val: number) => {
    if (!curveData) return padT + innerH / 2;
    const span = Math.max(1e-6, curveData.maxY - curveData.minY);
    return padT + innerH - ((val - curveData.minY) / span) * innerH;
  };
  const zeroY = toY(0);
  const netProfitPositive = metrics.netProfit >= 0;

  let linePath = '';
  let areaPath = '';
  if (curveData && curveData.pts.length >= 2) {
    const coords = curveData.pts.map((p, i) => ({
      x: toX(i, curveData.pts.length),
      y: toY(p.netPnl),
    }));
    linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const lastC = coords[coords.length - 1];
    const firstC = coords[0];
    areaPath = `${linePath} L${lastC.x.toFixed(1)},${zeroY.toFixed(1)} L${firstC.x.toFixed(1)},${zeroY.toFixed(1)} Z`;
  }

  const hoveredPoint =
    hoverIdx !== null && curveData && curveData.pts[hoverIdx] ? curveData.pts[hoverIdx] : null;
  const dateRangeLabel = curveData ? formatDateRange(curveData.startSec, curveData.endSec) : '';

  return (
    <div
      data-testid="bottom-strategy-tester-panel"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: bg,
        color: text,
        overflow: 'hidden',
      }}
    >
      {/* Top Strategy Header Strip */}
      <div
        style={{
          height: 34,
          padding: '0 14px',
          borderBottom: `1px solid ${border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <Activity size={13.5} color={green} style={{ flexShrink: 0 }} />
            <span
              data-testid="strategy-tester-title"
              style={{
                fontSize: 12.5,
                fontWeight: 700,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {session.scriptName}
            </span>
          </div>
          <span style={{ fontSize: 11, color: sub, whiteSpace: 'nowrap' }}>
            {session.symbol} · {session.timeframe}
            {dateRangeLabel ? ` · ${dateRangeLabel}` : ''}
          </span>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              marginLeft: 4,
              padding: 2,
              borderRadius: 6,
              border: `1px solid ${border}`,
            }}
          >
            <button
              type="button"
              data-testid="strategy-tester-tab-overview"
              onClick={() => setSubTab('overview')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 8px',
                borderRadius: 4,
                border: 'none',
                background: subTab === 'overview' ? (isLight ? '#E2E8F0' : '#1B2335') : 'transparent',
                color: subTab === 'overview' ? text : sub,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <TrendingUp size={11} />
              <span>Overview</span>
            </button>
            <button
              type="button"
              data-testid="strategy-tester-tab-trades"
              onClick={() => setSubTab('trades')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 8px',
                borderRadius: 4,
                border: 'none',
                background: subTab === 'trades' ? (isLight ? '#E2E8F0' : '#1B2335') : 'transparent',
                color: subTab === 'trades' ? text : sub,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <ListFilter size={11} />
              <span>Trades ({trades.length})</span>
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            data-testid="strategy-tester-open-code-btn"
            onClick={() =>
              openPythonStudioWithDraft({
                id: session.scriptId,
                name: session.scriptName,
                mode: 'backtest',
                code: session.code,
              })
            }
            title="Inspect & edit script in Custom Script editor"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '3px 8px',
              borderRadius: 6,
              border: `1px solid ${border}`,
              background: 'transparent',
              color: sub,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Code2 size={12} />
            <span>Code</span>
          </button>
          <button
            type="button"
            data-testid="strategy-tester-remove-btn"
            onClick={() => {
              removeActivePythonOverlay(session.scriptId);
              clearStrategyTester();
            }}
            title="Remove strategy from chart and close tester"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '3px 7px',
              borderRadius: 6,
              border: `1px solid ${border}`,
              background: 'transparent',
              color: red,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Trash2 size={11.5} />
            <span>Remove</span>
          </button>
          <button
            type="button"
            data-testid="strategy-tester-close-btn"
            onClick={() => setPaperBottomPanelOpen(false)}
            aria-label="Minimize Strategy Tester"
            style={{
              background: 'transparent',
              border: 'none',
              color: sub,
              cursor: 'pointer',
              padding: 3,
              display: 'inline-flex',
            }}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {subTab === 'overview' ? (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            padding: '10px 16px 8px',
            gap: 8,
            overflowY: 'auto',
            overflowX: 'hidden',
          }}
        >
          {/* 5-Column Institutional KPI Strip (matching Vela video!) */}
          <div
            data-testid="strategy-tester-kpi-strip"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
              gap: 12,
              flexShrink: 0,
            }}
          >
            <div>
              <div style={{ fontSize: 10, fontWeight: 700, color: sub, letterSpacing: '0.04em' }}>
                NET PROFIT
              </div>
              <div
                style={{
                  fontSize: 13.5,
                  fontWeight: 800,
                  marginTop: 2,
                  color: netProfitPositive ? green : red,
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                {formatSignedUsd(metrics.netProfit)}
                <span style={{ fontSize: 11, fontWeight: 600, marginLeft: 5, opacity: 0.85 }}>
                  ({metrics.netProfitPct >= 0 ? '+' : ''}
                  {metrics.netProfitPct.toFixed(2)}%)
                </span>
              </div>
            </div>

            <div>
              <div style={{ fontSize: 10, fontWeight: 700, color: sub, letterSpacing: '0.04em' }}>
                TRADES
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 800, marginTop: 2, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {metrics.totalTrades}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 10, fontWeight: 700, color: sub, letterSpacing: '0.04em' }}>
                WIN RATE
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 800, marginTop: 2, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {metrics.winRatePct.toFixed(2)}%
                <span style={{ fontSize: 10.5, fontWeight: 600, color: sub, marginLeft: 5 }}>
                  {metrics.winningTrades}W / {metrics.losingTrades}L
                </span>
              </div>
            </div>

            <div>
              <div style={{ fontSize: 10, fontWeight: 700, color: sub, letterSpacing: '0.04em' }}>
                MAX DRAWDOWN
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 800, marginTop: 2, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {metrics.maxDrawdown.toLocaleString('en-US', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}{' '}
                USD
                <span style={{ fontSize: 10.5, fontWeight: 600, color: sub, marginLeft: 5 }}>
                  ({metrics.maxDrawdownPct.toFixed(2)}%)
                </span>
              </div>
            </div>

            <div>
              <div style={{ fontSize: 10, fontWeight: 700, color: sub, letterSpacing: '0.04em' }}>
                PROFIT FACTOR
              </div>
              <div
                style={{
                  fontSize: 13.5,
                  fontWeight: 800,
                  marginTop: 2,
                  color:
                    metrics.profitFactor >= 1.2
                      ? green
                      : metrics.profitFactor >= 1.0
                        ? amber
                        : red,
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                {metrics.profitFactor.toFixed(3)}
              </div>
            </div>
          </div>

          {/* Full-Width Green/Red Equity Curve Area Chart */}
          <div ref={svgContainerRef} style={{ flex: 1, minHeight: 92, position: 'relative' }}>
            {hoveredPoint && (
              <div
                style={{
                  position: 'absolute',
                  top: 2,
                  left: 12,
                  zIndex: 4,
                  padding: '3px 8px',
                  borderRadius: 6,
                  backgroundColor: isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13, 17, 25, 0.92)',
                  border: `1px solid ${border}`,
                  fontSize: 11,
                  fontVariantNumeric: 'tabular-nums',
                  pointerEvents: 'none',
                }}
              >
                <span style={{ color: sub }}>{formatDateTimeCell(hoveredPoint.timeSec)} · </span>
                <strong style={{ color: hoveredPoint.netPnl >= 0 ? green : red }}>
                  {formatSignedUsd(hoveredPoint.netPnl)}
                </strong>
              </div>
            )}

            {curveData ? (
            <svg
              data-testid="strategy-tester-equity-svg"
              viewBox={`0 0 ${width} ${height}`}
              style={{ width: '100%', height: '100%', display: 'block' }}
              onMouseMove={(e) => {
                if (!curveData || curveData.pts.length < 2) return;
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width <= 0) return;
                const svgX = ((e.clientX - rect.left) / rect.width) * width;
                const rel = Math.max(0, Math.min(1, (svgX - padL) / innerW));
                setHoverIdx(Math.min(curveData.pts.length - 1, Math.round(rel * (curveData.pts.length - 1))));
              }}
              onMouseLeave={() => setHoverIdx(null)}
            >
              <defs>
                <clipPath id="st-clip-pos">
                  <rect x={padL} y={padT} width={innerW} height={Math.max(0, zeroY - padT)} />
                </clipPath>
                <clipPath id="st-clip-neg">
                  <rect x={padL} y={zeroY} width={innerW} height={Math.max(0, padT + innerH - zeroY)} />
                </clipPath>
                <linearGradient id="st-grad-pos" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={green} stopOpacity="0.34" />
                  <stop offset="100%" stopColor={green} stopOpacity="0.02" />
                </linearGradient>
                <linearGradient id="st-grad-neg" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={red} stopOpacity="0.04" />
                  <stop offset="100%" stopColor={red} stopOpacity="0.34" />
                </linearGradient>
              </defs>

              {/* Baseline (0 Net Profit) */}
              <line
                x1={padL}
                y1={zeroY}
                x2={width - padR}
                y2={zeroY}
                stroke={isLight ? 'rgba(15,23,42,0.22)' : 'rgba(148,163,184,0.25)'}
                strokeDasharray="3 3"
                strokeWidth="1"
              />

              {/* Green Area + Stroke Above 0 */}
              {areaPath && (
                <path d={areaPath} fill="url(#st-grad-pos)" clipPath="url(#st-clip-pos)" />
              )}
              {linePath && (
                <path
                  d={linePath}
                  fill="none"
                  stroke={green}
                  strokeWidth="1.8"
                  clipPath="url(#st-clip-pos)"
                />
              )}

              {/* Red Area + Stroke Below 0 */}
              {areaPath && (
                <path d={areaPath} fill="url(#st-grad-neg)" clipPath="url(#st-clip-neg)" />
              )}
              {linePath && (
                <path
                  d={linePath}
                  fill="none"
                  stroke={red}
                  strokeWidth="1.8"
                  clipPath="url(#st-clip-neg)"
                />
              )}

              {/* Hover Crosshair */}
              {hoverIdx !== null && curveData.pts[hoverIdx] && (
                <>
                  <line
                    x1={toX(hoverIdx, curveData.pts.length)}
                    y1={padT}
                    x2={toX(hoverIdx, curveData.pts.length)}
                    y2={padT + innerH}
                    stroke="rgba(148,163,184,0.45)"
                    strokeDasharray="2 2"
                    strokeWidth="1"
                  />
                  <circle
                    cx={toX(hoverIdx, curveData.pts.length)}
                    cy={toY(curveData.pts[hoverIdx].netPnl)}
                    r="3.5"
                    fill={curveData.pts[hoverIdx].netPnl >= 0 ? green : red}
                  />
                </>
              )}

              {/* Right Y-Axis Ticks (avoid overlapping 0 tick near top/bottom bounds) */}
              <text x={width - 4} y={padT + 8} textAnchor="end" fontSize="9.5" fill={sub}>
                {Math.abs(curveData.maxY) >= 1000
                  ? `${(curveData.maxY / 1000).toFixed(1)}K`
                  : curveData.maxY.toFixed(0)}
              </text>
              {zeroY - padT >= 16 && padT + innerH - zeroY >= 14 && (
                <text x={width - 4} y={zeroY + 3} textAnchor="end" fontSize="9.5" fill={sub}>
                  0
                </text>
              )}
              <text x={width - 4} y={padT + innerH} textAnchor="end" fontSize="9.5" fill={sub}>
                {Math.abs(curveData.minY) >= 1000
                  ? `${(curveData.minY / 1000).toFixed(1)}K`
                  : curveData.minY.toFixed(0)}
              </text>

              {/* Bottom X-Axis Date Labels */}
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const idx = Math.min(
                  curveData.pts.length - 1,
                  Math.round(frac * (curveData.pts.length - 1)),
                );
                const x = toX(idx, curveData.pts.length);
                return (
                  <text
                    key={frac}
                    x={x}
                    y={height - 5}
                    textAnchor={frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle'}
                    fontSize="9.5"
                    fill={sub}
                  >
                    {formatShortDate(curveData.pts[idx].timeSec)}
                  </text>
                );
              })}
            </svg>
            ) : (
              <div
                style={{
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: sub,
                  fontSize: 11.5,
                }}
              >
                Not enough equity points to plot curve yet.
              </div>
            )}
          </div>
        </div>
      ) : (
        <div
          data-testid="strategy-tester-trades-table"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'auto',
            padding: '0 14px 10px',
          }}
        >
          <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 11.5 }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${border}`, color: sub, textAlign: 'left', position: 'sticky', top: 0, backgroundColor: bg }}>
                <th style={{ padding: '6px 6px' }}>#</th>
                <th style={{ padding: '6px 6px' }}>Side</th>
                <th style={{ padding: '6px 6px' }}>Entry Time</th>
                <th style={{ padding: '6px 6px' }}>Exit Time</th>
                <th style={{ padding: '6px 6px' }}>Entry</th>
                <th style={{ padding: '6px 6px' }}>Exit</th>
                <th style={{ padding: '6px 6px' }}>PnL</th>
                <th style={{ padding: '6px 6px' }}>PnL %</th>
                <th style={{ padding: '6px 6px' }}>Reason</th>
              </tr>
            </thead>
            <tbody>
              {trades.slice(0, 200).map((tr) => (
                <tr key={tr.id} style={{ borderBottom: `1px solid ${border}` }}>
                  <td style={{ padding: '5px 6px', color: sub }}>{tr.id}</td>
                  <td style={{ padding: '5px 6px', fontWeight: 700, color: tr.side === 'LONG' ? green : red }}>
                    {tr.side}
                  </td>
                  <td style={{ padding: '5px 6px', color: sub }}>{formatDateTimeCell(tr.entryTimeSec)}</td>
                  <td style={{ padding: '5px 6px', color: sub }}>{formatDateTimeCell(tr.exitTimeSec)}</td>
                  <td style={{ padding: '5px 6px' }}>{tr.entryPrice}</td>
                  <td style={{ padding: '5px 6px' }}>{tr.exitPrice}</td>
                  <td style={{ padding: '5px 6px', fontWeight: 700, color: tr.pnl >= 0 ? green : red }}>
                    {tr.pnl >= 0 ? '+' : ''}
                    {tr.pnl.toFixed(2)}
                  </td>
                  <td style={{ padding: '5px 6px', fontWeight: 700, color: tr.pnlPct >= 0 ? green : red }}>
                    {tr.pnlPct >= 0 ? '+' : ''}
                    {tr.pnlPct.toFixed(2)}%
                  </td>
                  <td style={{ padding: '5px 6px', color: sub }}>{tr.exitReason}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {trades.length > 200 && (
            <div style={{ padding: '6px 0', fontSize: 11, color: sub, textAlign: 'center' }}>
              Showing first 200 of {trades.length} total trades.
            </div>
          )}
        </div>
      )}
      <div
        data-testid="strategy-tester-disclaimer"
        style={{
          padding: '4px 14px',
          borderTop: `1px solid ${border}`,
          fontSize: 10,
          color: sub,
          flexShrink: 0,
        }}
      >
        Simulated historical backtest metrics for research only — not SEBI-registered investment advice or guaranteed future returns.
      </div>
    </div>
  );
};
