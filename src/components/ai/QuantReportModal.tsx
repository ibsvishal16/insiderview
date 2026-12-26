import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  Check,
  CheckCircle2,
  FlaskConical,
  Send,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import type { QuantCandidateResult } from '../../services/quant-agent-engine';
import {
  evaluatePropFirmChallenges,
  runMonteCarloStressTest,
  type MonteCarloStressResult,
  type PropFirmChallengeRule,
  type PropFirmEvaluationResult,
} from '../../services/quant-prop-montecarlo';
import { useAppStore } from '../../store/useAppStore';
import type { AlertSourceKind, PriceAlertCondition, PythonBacktestTrade } from '../../types/market';
import { QuantScoreRing } from './QuantGauntletCanvas';

const EMPTY_TRADES: readonly PythonBacktestTrade[] = [];

type ReportTab = 'performance' | 'analysis' | 'trades' | 'prop_firms';

function formatDateTimeShort(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return '—';
  return new Date(sec * 1000).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

const FullEquityAndDrawdownSvg: React.FC<{
  candidate: QuantCandidateResult;
  isLight: boolean;
}> = ({ candidate, isLight }) => {
  const curve = candidate.runResult.backtest?.equityCurve || [];
  if (curve.length < 2) return null;

  const width = 760;
  const height = 180;
  const eqH = 122;
  const ddTop = 132;
  const ddH = 40;
  const padX = 12;
  const innerW = width - padX * 2;

  const maxPts = 180;
  const count = Math.min(curve.length, maxPts);
  const step = (curve.length - 1) / Math.max(1, count - 1);
  const sampled = Array.from({ length: count }, (_, i) => curve[Math.min(curve.length - 1, Math.round(i * step))]);

  let minEq = Infinity;
  let maxEq = -Infinity;
  let maxDd = 1;
  for (const pt of sampled) {
    if (pt.equity < minEq) minEq = pt.equity;
    if (pt.equity > maxEq) maxEq = pt.equity;
    if (pt.drawdownPct > maxDd) maxDd = pt.drawdownPct;
  }
  const span = Math.max(1e-6, maxEq - minEq);
  const isUp = sampled[sampled.length - 1].equity >= sampled[0].equity;
  const lineCol = isUp ? '#10B981' : '#F43F5E';

  const pts = sampled.map((pt, i) => ({
    x: padX + (i / Math.max(1, count - 1)) * innerW,
    y: 12 + (eqH - 18) - ((pt.equity - minEq) / span) * (eqH - 18),
    dd: pt.drawdownPct,
  }));
  const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${eqH} L${pts[0].x.toFixed(1)},${eqH} Z`;
  const splitX = candidate.split.enabled ? padX + innerW * ((100 - candidate.split.unseenPct) / 100) : null;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 180, display: 'block' }}>
      <defs>
        <linearGradient id="qrep-eq-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={lineCol} stopOpacity="0.28" />
          <stop offset="100%" stopColor={lineCol} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {splitX !== null && (
        <rect
          x={splitX}
          y={0}
          width={width - splitX - padX}
          height={eqH}
          fill="rgba(56, 189, 248, 0.08)"
        />
      )}
      <path d={areaD} fill="url(#qrep-eq-fill)" />
      <path d={lineD} fill="none" stroke={lineCol} strokeWidth="2" strokeLinejoin="round" />
      {splitX !== null && (
        <>
          <line
            x1={splitX}
            y1={4}
            x2={splitX}
            y2={height - 4}
            stroke="#38BDF8"
            strokeWidth="1.2"
            strokeDasharray="4 3"
          />
          <text x={splitX + 6} y={16} fontSize="10" fontWeight="700" fill="#38BDF8">
            Unseen {candidate.split.unseenPct}% OOS
          </text>
        </>
      )}
      {/* Underwater Drawdown Bars */}
      <line
        x1={padX}
        y1={ddTop}
        x2={width - padX}
        y2={ddTop}
        stroke={isLight ? '#CBD5E1' : '#1E293B'}
        strokeWidth="1"
      />
      {pts.map((p, i) => {
        const barH = Math.max(0, (p.dd / maxDd) * ddH);
        const barW = Math.max(1.5, innerW / count - 0.6);
        return (
          <rect
            key={i}
            x={p.x - barW / 2}
            y={ddTop}
            width={barW}
            height={barH}
            fill="rgba(244, 63, 94, 0.55)"
          />
        );
      })}
    </svg>
  );
};

const MiniPropCurveSvg: React.FC<{ item: PropFirmEvaluationResult }> = ({ item }) => {
  const eq = item.equityPctSeries;
  const dd = item.drawdownPctSeries;
  if (eq.length < 2) return null;
  const width = 260;
  const height = 56;
  const midY = 30;
  const scale = 22 / Math.max(item.rule.profitTargetPct, item.rule.maxDrawdownPct, 6);
  // Downsample to <= 64 points so high-frequency strategies don't mount thousands of SVG rects across 9 cards
  const maxPts = 64;
  const count = Math.min(eq.length, maxPts);
  const step = (eq.length - 1) / Math.max(1, count - 1);
  const pts: Array<{ x: number; y: number; dVal: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const srcIdx = Math.min(eq.length - 1, Math.round(i * step));
    pts.push({
      x: 4 + (i / Math.max(1, count - 1)) * (width - 8),
      y: Math.max(4, Math.min(height - 4, midY - eq[srcIdx] * scale)),
      dVal: dd[srcIdx] ?? 0,
    });
  }
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const targetY = Math.max(4, midY - item.rule.profitTargetPct * scale);
  const limitY = Math.min(height - 4, midY + item.rule.maxDrawdownPct * scale);

  return (
    <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 56, display: 'block' }}>
      <line x1="4" y1={targetY} x2={width - 4} y2={targetY} stroke="rgba(16,185,129,0.45)" strokeDasharray="3 3" />
      <line x1="4" y1={limitY} x2={width - 4} y2={limitY} stroke="rgba(244,63,94,0.45)" strokeDasharray="3 3" />
      <line x1="4" y1={midY} x2={width - 4} y2={midY} stroke="rgba(148,163,184,0.2)" />
      {pts.map((p, idx) => {
        const h = Math.min(18, Math.abs(p.dVal) * scale);
        return (
          <rect
            key={idx}
            x={p.x}
            y={midY}
            width={Math.max(1.5, (width - 8) / pts.length - 0.5)}
            height={h}
            fill="rgba(244,63,94,0.4)"
          />
        );
      })}
      <path d={d} fill="none" stroke={item.status === 'PASS' ? '#10B981' : '#38BDF8'} strokeWidth="1.6" />
    </svg>
  );
};

/**
 * Quant 2.0 Monte Carlo 2,000-Run Stress-Test Sub-Modal (Fan Chart + 0.25x..2x Size Sweep + Failure Reasons)
 */
const MonteCarloStressView: React.FC<{
  stress: MonteCarloStressResult;
  onClose: () => void;
  isLight: boolean;
}> = ({ stress, onClose, isLight }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const width = 560;
  const height = 165;
  const padX = 12;
  const padY = 14;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const maxY = stress.rule.profitTargetPct * 1.18;
  const minY = -stress.rule.maxDrawdownPct * 1.18;
  const toY = (val: number) => padY + innerH - ((val - minY) / Math.max(1e-6, maxY - minY)) * innerH;

  const verdictStyle =
    stress.verdict === 'Robust'
      ? { bg: 'rgba(16,185,129,0.16)', border: 'rgba(16,185,129,0.45)', color: '#34D399' }
      : stress.verdict === 'Moderate'
        ? { bg: 'rgba(245,158,11,0.16)', border: 'rgba(245,158,11,0.45)', color: '#FBBF24' }
        : { bg: 'rgba(244,63,94,0.16)', border: 'rgba(244,63,94,0.45)', color: '#FB7185' };

  const panelBg = isLight ? '#FFFFFF' : '#090C12';
  const cardBg = isLight ? '#F8FAFC' : '#0E121B';
  const border = isLight ? '#CBD5E1' : '#181D29';
  const text = isLight ? '#0F172A' : '#F8FAFC';
  const sub = isLight ? '#475569' : '#94A3B8';

  const passedFanCount = stress.samplePaths.filter((p) => p.passed).length;
  const failedFanCount = stress.samplePaths.length - passedFanCount;

  return (
    <div
      data-testid="quant-montecarlo-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Monte Carlo Stress Test for ${stress.rule.firm}`}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1550,
        backgroundColor: 'rgba(2, 6, 23, 0.78)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: 'min(640px, 95vw)',
          maxHeight: '90vh',
          overflowY: 'auto',
          borderRadius: 14,
          backgroundColor: panelBg,
          border: `1px solid ${border}`,
          padding: 18,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          boxShadow: '0 24px 64px rgba(0,0,0,0.55)',
          color: text,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
              <FlaskConical size={15} color="#38BDF8" />
              <span>Stress test · {stress.rule.firm}</span>
            </div>
            <div style={{ fontSize: 11.5, color: sub, marginTop: 2 }}>{stress.rule.planName}</div>
          </div>
          <button
            type="button"
            data-testid="quant-montecarlo-close-btn"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: sub,
              cursor: 'pointer',
              padding: 4,
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Hero Pass Rate & Verdict */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
              <span data-testid="quant-mc-passrate" style={{ fontSize: 34, fontWeight: 900, lineHeight: 1 }}>
                {stress.passRatePct}%
              </span>
              <span style={{ fontSize: 12, color: sub }}>
                of {stress.iterations.toLocaleString()} simulated attempts pass (95% range {stress.ci95LowPct}%–{stress.ci95HighPct}%)
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: sub, marginTop: 4 }}>
              {stress.verdict === 'Robust'
                ? 'Most reshuffled trade sequences still pass the prop challenge rules.'
                : stress.verdict === 'Moderate'
                  ? 'Passes under favorable sequences; consider tuning risk size below.'
                  : 'Sensitive to trade ordering — reduce position risk multiplier or refine drawdown.'}
            </div>
          </div>
          <span
            style={{
              padding: '4px 10px',
              borderRadius: 999,
              fontSize: 11.5,
              fontWeight: 700,
              backgroundColor: verdictStyle.bg,
              border: `1px solid ${verdictStyle.border}`,
              color: verdictStyle.color,
              flexShrink: 0,
            }}
          >
            {stress.verdict}
          </span>
        </div>

        {/* 40-Path Monte Carlo Fan Chart */}
        <div
          style={{
            borderRadius: 10,
            backgroundColor: isLight ? '#F1F5F9' : '#060A12',
            border: `1px solid ${border}`,
            padding: '8px 8px 6px',
          }}
        >
          <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 165, display: 'block' }}>
            {/* Target & Drawdown Limit Lines */}
            <line
              x1={padX}
              y1={toY(stress.rule.profitTargetPct)}
              x2={width - padX}
              y2={toY(stress.rule.profitTargetPct)}
              stroke="#10B981"
              strokeWidth="1"
              strokeDasharray="4 3"
              opacity="0.7"
            />
            <text x={width - padX} y={toY(stress.rule.profitTargetPct) - 3} textAnchor="end" fontSize="9.5" fill="#10B981" fontWeight="700">
              +{stress.rule.profitTargetPct}% target
            </text>

            <line
              x1={padX}
              y1={toY(0)}
              x2={width - padX}
              y2={toY(0)}
              stroke="rgba(148,163,184,0.28)"
              strokeWidth="1"
            />

            <line
              x1={padX}
              y1={toY(-stress.rule.maxDrawdownPct)}
              x2={width - padX}
              y2={toY(-stress.rule.maxDrawdownPct)}
              stroke="#F43F5E"
              strokeWidth="1"
              strokeDasharray="4 3"
              opacity="0.7"
            />
            <text x={width - padX} y={toY(-stress.rule.maxDrawdownPct) - 3} textAnchor="end" fontSize="9.5" fill="#FB7185" fontWeight="700">
              -{stress.rule.maxDrawdownPct}% limit
            </text>

            {/* Sampled Paths */}
            {stress.samplePaths.map((sp, idx) => {
              const d = sp.points
                .map((val, i) => {
                  const x = padX + (i / Math.max(1, sp.points.length - 1)) * innerW;
                  const y = Math.max(padY, Math.min(height - padY, toY(val)));
                  return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
                })
                .join(' ');
              return (
                <path
                  key={idx}
                  d={d}
                  fill="none"
                  stroke={sp.passed ? '#10B981' : '#F43F5E'}
                  strokeWidth="1"
                  opacity={sp.passed ? 0.36 : 0.28}
                />
              );
            })}

            {/* Bold White Median Path */}
            {stress.medianPath.length >= 2 && (
              <path
                d={stress.medianPath
                  .map((val, i) => {
                    const x = padX + (i / Math.max(1, stress.medianPath.length - 1)) * innerW;
                    const y = Math.max(padY, Math.min(height - padY, toY(val)));
                    return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
                  })
                  .join(' ')}
                fill="none"
                stroke={isLight ? '#0F172A' : '#FFFFFF'}
                strokeWidth="2.2"
              />
            )}
          </svg>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: sub, padding: '2px 4px 0' }}>
            <span>Sample of {stress.samplePaths.length} simulated attempts</span>
            <span>
              <span style={{ color: '#10B981', fontWeight: 700 }}>— Passed ({passedFanCount})</span>
              {' · '}
              <span style={{ color: '#F43F5E', fontWeight: 700 }}>— Failed ({failedFanCount})</span>
              {' · '}
              <span style={{ color: text, fontWeight: 700 }}>— Median</span>
            </span>
          </div>
        </div>

        {/* 4 Economics KPI Cards */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
          {[
            {
              label: 'DAYS TO FUNDED',
              value: stress.medianDaysToPass !== null ? `${stress.medianDaysToPass} days` : '—',
              sub: 'Median pass time',
            },
            {
              label: 'FEES TO FUNDED',
              value: stress.avgAttemptsToPass > 0 ? `$${stress.estFeeToFundedUsd.toLocaleString()}` : '—',
              sub: stress.avgAttemptsToPass > 0 ? `~${stress.avgAttemptsToPass} avg attempts` : 'Unlikely at 1x size',
            },
            {
              label: 'PAYOUT ODDS',
              value: `${stress.payoutOddsPct}%`,
              sub: `${stress.rule.profitSplitPct}% profit split`,
            },
            {
              label: 'EXPECTED VALUE',
              value: `${stress.expectedValueUsd >= 0 ? '+' : ''}$${stress.expectedValueUsd.toLocaleString()}`,
              sub: 'Est. payouts minus fees',
              color: stress.expectedValueUsd >= 0 ? '#10B981' : '#FB7185',
            },
          ].map((k) => (
            <div
              key={k.label}
              style={{
                padding: '9px 10px',
                borderRadius: 9,
                backgroundColor: cardBg,
                border: `1px solid ${border}`,
              }}
            >
              <div style={{ fontSize: 9.5, fontWeight: 700, color: sub }}>{k.label}</div>
              <div style={{ fontSize: 15, fontWeight: 800, color: k.color || text, marginTop: 3 }}>{k.value}</div>
              <div style={{ fontSize: 10, color: sub, marginTop: 2 }}>{k.sub}</div>
            </div>
          ))}
        </div>

        {/* Position Size Multiplier Sweep (0.25x .. 2x) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
            <span style={{ fontWeight: 700 }}>Position Size Optimizer</span>
            <span style={{ color: sub }}>Pass rate at each multiple of backtest size (Best: <strong style={{ color: '#10B981' }}>{stress.optimalMultiplier}x</strong>)</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, minmax(0, 1fr))', gap: 6, alignItems: 'end', height: 86 }}>
            {stress.positionSizeSweep.map((pt) => {
              const isBest = pt.multiplier === stress.optimalMultiplier;
              const barH = Math.max(10, Math.round((pt.passRatePct / 100) * 56));
              return (
                <div
                  key={pt.label}
                  style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}
                >
                  <span style={{ fontSize: 10, fontWeight: 700, color: isBest ? '#10B981' : sub }}>
                    {pt.passRatePct}%
                  </span>
                  <div
                    style={{
                      width: '100%',
                      height: barH,
                      borderRadius: 5,
                      backgroundColor: isBest
                        ? '#10B981'
                        : pt.multiplier === 1
                          ? '#38BDF8'
                          : isLight
                            ? '#CBD5E1'
                            : '#1F2937',
                    }}
                  />
                  <span style={{ fontSize: 10, color: pt.multiplier === 1 ? text : sub, fontWeight: pt.multiplier === 1 ? 700 : 500 }}>
                    {pt.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Why Attempts Fail Bar */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ fontSize: 11.5, fontWeight: 700 }}>Why attempts fail</div>
          <div style={{ display: 'flex', height: 7, borderRadius: 99, overflow: 'hidden', backgroundColor: cardBg }}>
            <div style={{ width: `${stress.failureBreakdown.maxDrawdownPct}%`, backgroundColor: '#F43F5E' }} />
            <div style={{ width: `${stress.failureBreakdown.dailyLossPct}%`, backgroundColor: '#F59E0B' }} />
            <div style={{ width: `${stress.failureBreakdown.tooSlowPct}%`, backgroundColor: '#475569' }} />
          </div>
          <div style={{ display: 'flex', gap: 14, fontSize: 10.5, color: sub }}>
            <span><strong style={{ color: '#FB7185' }}>●</strong> Max drawdown {stress.failureBreakdown.maxDrawdownPct}%</span>
            <span><strong style={{ color: '#FBBF24' }}>●</strong> Daily loss {stress.failureBreakdown.dailyLossPct}%</span>
            <span><strong style={{ color: '#94A3B8' }}>●</strong> Too slow {stress.failureBreakdown.tooSlowPct}%</span>
          </div>
        </div>
      </div>
    </div>
  );
};

/**
 * Quant 2.0 Full 4-Tab Institutional Report Modal (Performance | Trades Analysis | Trades Log | Prop Firms)
 */
export const QuantReportModal: React.FC<{
  candidate: QuantCandidateResult;
  symbol: string;
  timeframe: string;
  isLight: boolean;
  onClose: () => void;
  onAddToChart: (candidate: QuantCandidateResult) => void;
  onOpenAutoAlert: (candidate: QuantCandidateResult) => void;
}> = ({ candidate, symbol, timeframe, isLight, onClose, onAddToChart, onOpenAutoAlert }) => {
  const [tab, setTab] = useState<ReportTab>('performance');
  const [propFilter, setPropFilter] = useState<'all' | 'PASS' | 'ALMOST'>('all');
  const [activeStressRule, setActiveStressRule] = useState<PropFirmChallengeRule | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !activeStressRule) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeStressRule, onClose]);

  const trades = candidate.runResult.backtest?.trades ?? EMPTY_TRADES;
  const propSummary = useMemo(() => evaluatePropFirmChallenges(trades), [trades]);
  const stressResult = useMemo(
    () => (activeStressRule ? runMonteCarloStressTest(trades, activeStressRule, { iterations: 2000 }) : null),
    [activeStressRule, trades],
  );

  const tradeAnalysis = useMemo(() => {
    const longs = trades.filter((t) => t.side === 'LONG');
    const shorts = trades.filter((t) => t.side === 'SHORT');
    const winLong = longs.filter((t) => t.pnl > 0).length;
    const winShort = shorts.filter((t) => t.pnl > 0).length;
    let maxWinStreak = 0;
    let maxLossStreak = 0;
    let curW = 0;
    let curL = 0;
    const reasonMap = new Map<string, number>();
    for (const t of trades) {
      if (t.pnl > 0) {
        curW += 1;
        curL = 0;
        if (curW > maxWinStreak) maxWinStreak = curW;
      } else if (t.pnl < 0) {
        curL += 1;
        curW = 0;
        if (curL > maxLossStreak) maxLossStreak = curL;
      }
      const key = t.exitReason || 'Signal';
      reasonMap.set(key, (reasonMap.get(key) || 0) + 1);
    }
    return {
      longCount: longs.length,
      longWinPct: longs.length > 0 ? (winLong / longs.length) * 100 : 0,
      longPnl: longs.reduce((s, t) => s + t.pnl, 0),
      shortCount: shorts.length,
      shortWinPct: shorts.length > 0 ? (winShort / shorts.length) * 100 : 0,
      shortPnl: shorts.reduce((s, t) => s + t.pnl, 0),
      maxWinStreak,
      maxLossStreak,
      exitReasons: Array.from(reasonMap.entries()).sort((a, b) => b[1] - a[1]),
    };
  }, [trades]);

  const panelBg = isLight ? '#FFFFFF' : '#090C12';
  const cardBg = isLight ? '#F8FAFC' : '#0E121B';
  const border = isLight ? '#CBD5E1' : '#181D29';
  const text = isLight ? '#0F172A' : '#F8FAFC';
  const sub = isLight ? '#475569' : '#94A3B8';

  const filteredPropResults = propSummary.results.filter((r) =>
    propFilter === 'all' ? true : r.status === propFilter,
  );

  return (
    <div
      data-testid="quant-report-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Quant Report for ${candidate.name}`}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1450,
        backgroundColor: 'rgba(2, 6, 23, 0.76)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: 'min(920px, 96vw)',
          maxHeight: '90vh',
          borderRadius: 14,
          backgroundColor: panelBg,
          border: `1px solid ${border}`,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: text,
          boxShadow: '0 24px 70px rgba(0,0,0,0.55)',
        }}
      >
        {/* Top Modal Header */}
        <div
          style={{
            padding: '12px 16px',
            borderBottom: `1px solid ${border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <QuantScoreRing score={candidate.score0to100} size={38} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span>{candidate.name}</span>
                <span style={{ fontSize: 11, fontWeight: 600, color: '#38BDF8' }}>
                  {symbol} · {timeframe}
                </span>
              </div>
              <div style={{ fontSize: 11, color: sub }}>{candidate.plainEnglishSummary}</div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              data-testid="quant-report-alert-btn"
              onClick={() => onOpenAutoAlert(candidate)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 10px',
                borderRadius: 7,
                border: `1px solid ${border}`,
                backgroundColor: cardBg,
                color: text,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Bell size={12} color="#38BDF8" />
              <span>Auto-Alert</span>
            </button>
            <button
              type="button"
              data-testid="quant-report-add-chart-btn"
              onClick={() => onAddToChart(candidate)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 12px',
                borderRadius: 7,
                border: 'none',
                backgroundColor: isLight ? '#0F172A' : '#F8FAFC',
                color: isLight ? '#FFFFFF' : '#0F172A',
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <TrendingUp size={12} />
              <span>Add to chart</span>
            </button>
            <button
              type="button"
              data-testid="quant-report-close-btn"
              onClick={onClose}
              style={{
                background: 'transparent',
                border: 'none',
                color: sub,
                cursor: 'pointer',
                padding: 4,
              }}
            >
              <X size={17} />
            </button>
          </div>
        </div>

        {/* 4 Tabs Strip (Performance | Trades Analysis | Trades Log | Prop Firms) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '0 16px',
            borderBottom: `1px solid ${border}`,
            flexShrink: 0,
          }}
        >
          {(
            [
              { id: 'performance', label: 'Performance' },
              { id: 'analysis', label: 'Trades Analysis' },
              { id: 'trades', label: `Trades Log (${trades.length})` },
              { id: 'prop_firms', label: `Prop Firms (${propSummary.passedCount}/${propSummary.totalChallenges})` },
            ] as Array<{ id: ReportTab; label: string }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`quant-report-tab-${t.id}`}
              onClick={() => setTab(t.id)}
              style={{
                padding: '10px 12px',
                border: 'none',
                borderBottom: `2px solid ${tab === t.id ? '#38BDF8' : 'transparent'}`,
                background: 'transparent',
                color: tab === t.id ? text : sub,
                fontSize: 12,
                fontWeight: tab === t.id ? 700 : 500,
                cursor: 'pointer',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Tab Body */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16 }}>
          {tab === 'performance' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
                  gap: 8,
                }}
              >
                {[
                  {
                    label: 'NET PROFIT',
                    val: `${candidate.metrics.netProfitPct >= 0 ? '+' : ''}${candidate.metrics.netProfitPct.toFixed(2)}%`,
                    sub: `$${candidate.metrics.netProfit.toLocaleString()}`,
                    color: candidate.metrics.netProfitPct >= 0 ? '#10B981' : '#FB7185',
                  },
                  {
                    label: 'PROFIT FACTOR',
                    val: candidate.metrics.profitFactor.toFixed(2),
                    sub: `OOS: ${candidate.split.outOfSampleMetrics ? candidate.split.outOfSampleMetrics.profitFactor.toFixed(2) : 'N/A'}`,
                    color: candidate.metrics.profitFactor >= 1.4 ? '#10B981' : text,
                  },
                  {
                    label: 'MAX DRAWDOWN',
                    val: `${candidate.metrics.maxDrawdownPct.toFixed(2)}%`,
                    sub: `$${candidate.metrics.maxDrawdown.toLocaleString()}`,
                    color: candidate.metrics.maxDrawdownPct <= 15 ? '#10B981' : '#F59E0B',
                  },
                  {
                    label: 'WIN RATE',
                    val: `${candidate.metrics.winRatePct.toFixed(1)}%`,
                    sub: `${candidate.metrics.winningTrades}W / ${candidate.metrics.losingTrades}L`,
                  },
                  {
                    label: 'SHARPE / SORTINO',
                    val: `${candidate.metrics.sharpeRatio.toFixed(2)}`,
                    sub: `Sortino ${candidate.sortinoRatio.toFixed(2)}`,
                  },
                  {
                    label: 'RECOVERY',
                    val: `${candidate.recoveryFactor.toFixed(2)}`,
                    sub: `${candidate.metrics.totalTrades} trades`,
                  },
                ].map((k) => (
                  <div
                    key={k.label}
                    style={{
                      padding: '9px 10px',
                      borderRadius: 9,
                      backgroundColor: cardBg,
                      border: `1px solid ${border}`,
                    }}
                  >
                    <div style={{ fontSize: 9.5, fontWeight: 700, color: sub }}>{k.label}</div>
                    <div style={{ fontSize: 15, fontWeight: 800, color: k.color || text, marginTop: 2 }}>{k.val}</div>
                    <div style={{ fontSize: 10, color: sub, marginTop: 2 }}>{k.sub}</div>
                  </div>
                ))}
              </div>

              {/* Equity + Drawdown Chart */}
              <div
                style={{
                  borderRadius: 10,
                  backgroundColor: isLight ? '#F8FAFC' : '#060A12',
                  border: `1px solid ${border}`,
                  padding: '10px 8px 6px',
                }}
              >
                <FullEquityAndDrawdownSvg candidate={candidate} isLight={isLight} />
              </div>

              {/* In-Sample vs Never Seen OOS Comparison Table */}
              {candidate.split.enabled && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 10,
                  }}
                >
                  {[
                    {
                      title: `Backtested In-Sample (${100 - candidate.split.unseenPct}% · ${candidate.split.inSampleBars} bars)`,
                      m: candidate.split.inSampleMetrics,
                      accent: text,
                    },
                    {
                      title: `Never Seen Out-of-Sample (${candidate.split.unseenPct}% · ${candidate.split.outOfSampleBars} bars)`,
                      m: candidate.split.outOfSampleMetrics,
                      accent: '#38BDF8',
                    },
                  ].map((box) => (
                    <div
                      key={box.title}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        backgroundColor: cardBg,
                        border: `1px solid ${border}`,
                      }}
                    >
                      <div style={{ fontSize: 11.5, fontWeight: 700, color: box.accent, marginBottom: 8 }}>
                        {box.title}
                      </div>
                      {box.m ? (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, fontSize: 11 }}>
                          <div>
                            <div style={{ color: sub, fontSize: 10 }}>Return</div>
                            <div style={{ fontWeight: 700, color: box.m.netProfitPct >= 0 ? '#10B981' : '#FB7185' }}>
                              {box.m.netProfitPct >= 0 ? '+' : ''}
                              {box.m.netProfitPct.toFixed(2)}%
                            </div>
                          </div>
                          <div>
                            <div style={{ color: sub, fontSize: 10 }}>PF</div>
                            <div style={{ fontWeight: 700 }}>{box.m.profitFactor.toFixed(2)}</div>
                          </div>
                          <div>
                            <div style={{ color: sub, fontSize: 10 }}>Win %</div>
                            <div style={{ fontWeight: 700 }}>{box.m.winRatePct.toFixed(1)}%</div>
                          </div>
                          <div>
                            <div style={{ color: sub, fontSize: 10 }}>Max DD</div>
                            <div style={{ fontWeight: 700 }}>{box.m.maxDrawdownPct.toFixed(1)}%</div>
                          </div>
                        </div>
                      ) : (
                        <div style={{ fontSize: 11, color: sub }}>No trades executed in this window.</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'analysis' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                {[
                  {
                    label: 'LONG TRADES',
                    value: `${tradeAnalysis.longCount} (${tradeAnalysis.longWinPct.toFixed(1)}% win)`,
                    sub: `Net $${tradeAnalysis.longPnl.toFixed(2)}`,
                    color: '#10B981',
                  },
                  {
                    label: 'SHORT TRADES',
                    value: `${tradeAnalysis.shortCount} (${tradeAnalysis.shortWinPct.toFixed(1)}% win)`,
                    sub: `Net $${tradeAnalysis.shortPnl.toFixed(2)}`,
                    color: '#38BDF8',
                  },
                  {
                    label: 'AVG WIN / AVG LOSS',
                    value: `$${candidate.metrics.avgWin.toFixed(0)} / $${Math.abs(candidate.metrics.avgLoss).toFixed(0)}`,
                    sub: `Expectancy $${candidate.metrics.expectancy.toFixed(2)}`,
                  },
                  {
                    label: 'MAX STREAKS',
                    value: `${tradeAnalysis.maxWinStreak}W / ${tradeAnalysis.maxLossStreak}L`,
                    sub: `Avg hold ${candidate.metrics.avgHoldBars.toFixed(1)} bars`,
                  },
                ].map((c) => (
                  <div
                    key={c.label}
                    style={{
                      padding: 10,
                      borderRadius: 9,
                      backgroundColor: cardBg,
                      border: `1px solid ${border}`,
                    }}
                  >
                    <div style={{ fontSize: 9.5, fontWeight: 700, color: sub }}>{c.label}</div>
                    <div style={{ fontSize: 13.5, fontWeight: 800, color: c.color || text, marginTop: 3 }}>{c.value}</div>
                    <div style={{ fontSize: 10.5, color: sub, marginTop: 2 }}>{c.sub}</div>
                  </div>
                ))}
              </div>

              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  backgroundColor: cardBg,
                  border: `1px solid ${border}`,
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8 }}>Exit Reason Breakdown</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {tradeAnalysis.exitReasons.map(([reason, cnt]) => {
                    const pct = trades.length > 0 ? Math.round((cnt / trades.length) * 100) : 0;
                    return (
                      <div key={reason} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5 }}>
                        <span style={{ width: 120, color: sub }}>{reason}</span>
                        <div style={{ flex: 1, height: 7, borderRadius: 99, backgroundColor: isLight ? '#E2E8F0' : '#1E293B', overflow: 'hidden' }}>
                          <div style={{ width: `${pct}%`, height: '100%', backgroundColor: '#38BDF8' }} />
                        </div>
                        <span style={{ width: 70, textAlign: 'right', fontWeight: 700 }}>
                          {cnt} ({pct}%)
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {tab === 'trades' && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${border}`, color: sub, textAlign: 'left' }}>
                    <th style={{ padding: '6px 8px' }}>#</th>
                    <th style={{ padding: '6px 8px' }}>Side</th>
                    <th style={{ padding: '6px 8px' }}>Entry Time</th>
                    <th style={{ padding: '6px 8px' }}>Exit Time</th>
                    <th style={{ padding: '6px 8px' }}>Entry</th>
                    <th style={{ padding: '6px 8px' }}>Exit</th>
                    <th style={{ padding: '6px 8px' }}>PnL</th>
                    <th style={{ padding: '6px 8px' }}>PnL %</th>
                    <th style={{ padding: '6px 8px' }}>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {trades.slice(0, 200).map((tr) => (
                    <tr key={tr.id} style={{ borderBottom: `1px solid ${border}` }}>
                      <td style={{ padding: '6px 8px', color: sub }}>{tr.id}</td>
                      <td style={{ padding: '6px 8px', fontWeight: 700, color: tr.side === 'LONG' ? '#10B981' : '#FB7185' }}>
                        {tr.side}
                      </td>
                      <td style={{ padding: '6px 8px', color: sub }}>{formatDateTimeShort(tr.entryTimeSec)}</td>
                      <td style={{ padding: '6px 8px', color: sub }}>{formatDateTimeShort(tr.exitTimeSec)}</td>
                      <td style={{ padding: '6px 8px' }}>{tr.entryPrice}</td>
                      <td style={{ padding: '6px 8px' }}>{tr.exitPrice}</td>
                      <td style={{ padding: '6px 8px', fontWeight: 700, color: tr.pnl >= 0 ? '#10B981' : '#FB7185' }}>
                        {tr.pnl >= 0 ? '+' : ''}
                        {tr.pnl.toFixed(2)}
                      </td>
                      <td style={{ padding: '6px 8px', fontWeight: 700, color: tr.pnlPct >= 0 ? '#10B981' : '#FB7185' }}>
                        {tr.pnlPct >= 0 ? '+' : ''}
                        {tr.pnlPct.toFixed(2)}%
                      </td>
                      <td style={{ padding: '6px 8px', color: sub }}>{tr.exitReason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {trades.length > 200 && (
                <div style={{ padding: '8px 6px 2px', fontSize: 11, color: sub, textAlign: 'center' }}>
                  Showing first 200 of {trades.length} total backtested trades.
                </div>
              )}
            </div>
          )}

          {tab === 'prop_firms' && (
            <div data-testid="quant-prop-firms-view" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Top Summary Banner (matching Quant 2.0 "Passes X Challenges at Y firms") */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '12px 14px',
                  borderRadius: 11,
                  backgroundColor: cardBg,
                  border: `1px solid ${border}`,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <QuantScoreRing
                    score={Math.round((propSummary.passedCount / Math.max(1, propSummary.totalChallenges)) * 100)}
                    size={48}
                  />
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 800 }}>
                      Passes {propSummary.passedCount} of {propSummary.totalChallenges} Challenges across {propSummary.passedFirmsCount} Firms
                    </div>
                    <div style={{ fontSize: 11.5, color: sub, marginTop: 2 }}>
                      {trades.length} real backtest trades evaluated ·{' '}
                      <strong style={{ color: '#10B981' }}>● Pass {propSummary.passedCount}</strong> ·{' '}
                      <strong style={{ color: '#F59E0B' }}>● Almost {propSummary.almostCount}</strong> ·{' '}
                      <strong style={{ color: '#64748B' }}>● No fit {propSummary.noFitCount}</strong>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 5 }}>
                  {(
                    [
                      { id: 'all', label: `All (${propSummary.totalChallenges})` },
                      { id: 'PASS', label: `Passed (${propSummary.passedCount})` },
                      { id: 'ALMOST', label: `Almost (${propSummary.almostCount})` },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setPropFilter(f.id)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 999,
                        border: `1px solid ${propFilter === f.id ? '#38BDF8' : border}`,
                        backgroundColor: propFilter === f.id ? 'rgba(56,189,248,0.14)' : 'transparent',
                        color: propFilter === f.id ? '#38BDF8' : sub,
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Prop Firm Challenge Cards Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
                {filteredPropResults.map((item) => (
                  <div
                    key={item.rule.id}
                    data-testid={`quant-prop-card-${item.rule.id}`}
                    style={{
                      padding: 12,
                      borderRadius: 11,
                      backgroundColor: cardBg,
                      border: `1px solid ${item.status === 'PASS' ? 'rgba(16,185,129,0.4)' : border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: 99,
                              backgroundColor: item.rule.badgeColor,
                              display: 'inline-block',
                            }}
                          />
                          <span>{item.rule.firm}</span>
                          <span
                            style={{
                              fontSize: 9.5,
                              fontWeight: 700,
                              padding: '1px 6px',
                              borderRadius: 4,
                              backgroundColor:
                                item.status === 'PASS'
                                  ? 'rgba(16,185,129,0.16)'
                                  : item.status === 'ALMOST'
                                    ? 'rgba(245,158,11,0.16)'
                                    : 'rgba(148,163,184,0.14)',
                              color:
                                item.status === 'PASS'
                                  ? '#34D399'
                                  : item.status === 'ALMOST'
                                    ? '#FBBF24'
                                    : sub,
                            }}
                          >
                            {item.status === 'PASS' ? 'PASS' : item.status === 'ALMOST' ? 'ALMOST' : 'NO FIT'}
                          </span>
                        </div>
                        <div style={{ fontSize: 10.5, color: sub, marginTop: 2 }}>{item.rule.planName}</div>
                      </div>
                      <span style={{ fontSize: 11.5, fontWeight: 700, color: text }}>{item.rule.feeLabel}</span>
                    </div>

                    <MiniPropCurveSvg item={item} />

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, fontSize: 10.5 }}>
                      <div>
                        <div style={{ color: sub, fontSize: 9.5 }}>PASSED IN</div>
                        <div style={{ fontWeight: 700 }}>
                          {item.passedInDays !== null ? `${item.passedInDays} days` : '—'}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: sub, fontSize: 9.5 }}>CLOSEST CALL</div>
                        <div style={{ fontWeight: 700, color: item.closestCallRoomPct >= 40 ? '#10B981' : '#F59E0B' }}>
                          {item.closestCallRoomPct}% room
                        </div>
                      </div>
                      <div>
                        <div style={{ color: sub, fontSize: 9.5 }}>START DATES</div>
                        <div style={{ fontWeight: 700 }}>
                          {item.startDatesPassed} of {item.startDatesTotal}
                        </div>
                      </div>
                    </div>

                    {item.failReason && (
                      <div style={{ fontSize: 10, color: '#F59E0B' }}>{item.failReason}</div>
                    )}

                    <button
                      type="button"
                      data-testid={`quant-stress-test-btn-${item.rule.id}`}
                      onClick={() => setActiveStressRule(item.rule)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                        padding: '6px 10px',
                        borderRadius: 7,
                        border: `1px solid ${border}`,
                        backgroundColor: isLight ? '#FFFFFF' : '#0B111E',
                        color: text,
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      <FlaskConical size={12} color="#38BDF8" />
                      <span>Stress-test (2,000 runs)</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Regulatory & Hypothetical Backtest Risk Disclaimer */}
          <div
            data-testid="quant-report-disclaimer"
            style={{
              marginTop: 12,
              padding: '8px 10px',
              borderRadius: 8,
              border: `1px solid ${border}`,
              backgroundColor: cardBg,
              fontSize: 10.5,
              lineHeight: 1.45,
              color: sub,
            }}
          >
            <strong style={{ color: text }}>Hypothetical Performance &amp; Non-SEBI Disclaimer:</strong> Backtested equity curves,
            Expected Value, and Monte Carlo Prop Firm payout probabilities are simulated mathematical models for educational analysis only.
            Insiderview is not a SEBI-registered investment advisor or broker; past or simulated results do not guarantee future returns.
          </div>
        </div>
      </div>

      {/* Nested 2,000-Run Monte Carlo Stress-Test Modal */}
      {stressResult && (
        <MonteCarloStressView
          stress={stressResult}
          isLight={isLight}
          onClose={() => setActiveStressRule(null)}
        />
      )}
    </div>
  );
};

/**
 * Quant 2.0 "Auto-create Alert with Quant" Modal — wired directly into Insiderview's real PriceAlert store!
 */
export const QuantAutoAlertModal: React.FC<{
  candidate: QuantCandidateResult;
  symbol: string;
  instrumentId: string;
  timeframe: string;
  lastPrice: number;
  isLight: boolean;
  onClose: () => void;
  onCreated: (msg: string) => void;
}> = ({ candidate, symbol, instrumentId, timeframe, lastPrice, isLight, onClose, onCreated }) => {
  const addPriceAlert = useAppStore((s) => s.addPriceAlert);
  const [sendInApp, setSendInApp] = useState(true);
  const [sendTelegram, setSendTelegram] = useState(true);
  const [playSound, setPlaySound] = useState(true);
  const [createdDone, setCreatedDone] = useState(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [onClose]);

  // Map winning strategy family + parsed parameters -> live Insiderview AlertSourceKind
  const alertPlan = useMemo(() => {
    const markers = candidate.runResult.markers || [];
    const recent = markers.slice(-3).map((m) => formatDateTimeShort(m.timeSec));
    let sourceKind: AlertSourceKind = 'indicator_ema';
    let condition: PriceAlertCondition = 'crossing';
    let indicatorPeriod = 21;
    let indicatorThreshold: number | undefined;
    let watchLabel = 'EMA Crossover';
    let isProxyAlert = false;

    if (candidate.family === 'supertrend') {
      const m = /Supertrend\((\d+),\s*([\d.]+)\)/i.exec(candidate.name);
      sourceKind = 'indicator_supertrend';
      indicatorPeriod = m ? Number(m[1]) || 10 : 10;
      indicatorThreshold = m ? Number(m[2]) || 3 : 3;
      watchLabel = `Supertrend(${indicatorPeriod}, ${indicatorThreshold}) Polarity Flip`;
    } else if (candidate.family === 'rsi_pullback') {
      const m = /RSI\((\d+)\)/i.exec(candidate.name);
      sourceKind = 'indicator_rsi';
      indicatorPeriod = m ? Number(m[1]) || 14 : 14;
      indicatorThreshold = 35;
      watchLabel = `RSI(${indicatorPeriod}) Pullback Signal`;
    } else if (candidate.family === 'vwap_reversion') {
      sourceKind = 'indicator_vwap';
      watchLabel = 'Session VWAP Cross';
    } else if (candidate.family === 'macd_momentum') {
      sourceKind = 'indicator_macd';
      watchLabel = 'MACD Signal Cross';
    } else if (candidate.family === 'ema_cross') {
      const m = /EMA\((\d+)\/(\d+)\)/i.exec(candidate.name);
      sourceKind = 'indicator_ema';
      indicatorPeriod = m ? Number(m[2]) || 21 : 21;
      watchLabel = `EMA(${indicatorPeriod}) Trend Cross`;
    } else {
      sourceKind = 'indicator_ema';
      indicatorPeriod = 21;
      isProxyAlert = true;
      watchLabel = `EMA(21) Price-Cross Proxy · ${candidate.name}`;
    }

    return {
      sourceKind,
      condition,
      indicatorPeriod,
      indicatorThreshold,
      watchLabel,
      isProxyAlert,
      fireCount: markers.length,
      latestDates: recent.join(' · '),
    };
  }, [candidate]);

  const handleCreate = () => {
    if (createdDone) return;
    addPriceAlert({
      instrumentId: instrumentId || symbol,
      symbol,
      displayName: `${symbol} · ${candidate.name}`,
      targetPrice: lastPrice > 0 ? lastPrice : 1,
      condition: alertPlan.condition,
      triggerMode: 'every_time',
      sourceKind: alertPlan.sourceKind,
      indicatorPeriod: alertPlan.indicatorPeriod,
      indicatorThreshold: alertPlan.indicatorThreshold,
      message: `[Quant 2.0] ${candidate.name} (${timeframe}) signal on ${symbol}`,
      sendTelegram,
      sendDesktopNotification: sendInApp,
      playSound,
      showToast: sendInApp,
      status: 'ACTIVE',
    });
    setCreatedDone(true);
    onCreated(`Live Quant alert created for ${candidate.name} on ${symbol}`);
    if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, 500);
  };

  const panelBg = isLight ? '#FFFFFF' : '#090C12';
  const cardBg = isLight ? '#F8FAFC' : '#0E121B';
  const border = isLight ? '#CBD5E1' : '#181D29';
  const text = isLight ? '#0F172A' : '#F8FAFC';
  const sub = isLight ? '#475569' : '#94A3B8';

  return (
    <div
      data-testid="quant-auto-alert-modal"
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1500,
        backgroundColor: 'rgba(2, 6, 23, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: 'min(420px, 94vw)',
          borderRadius: 14,
          backgroundColor: panelBg,
          border: `1px solid ${border}`,
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          color: text,
          boxShadow: '0 22px 60px rgba(0,0,0,0.55)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Sparkles size={14} color="#38BDF8" />
              <span>Auto-create Alert with Quant</span>
            </div>
            <div style={{ fontSize: 11, color: sub }}>
              {symbol} · {timeframe}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: sub, cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Quant Historical Verification Box */}
        <div
          style={{
            padding: 11,
            borderRadius: 10,
            backgroundColor: 'rgba(56, 189, 248, 0.09)',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={13} color="#38BDF8" />
            <span>{alertPlan.watchLabel} (Entries &amp; Exits)</span>
          </div>
          <div style={{ fontSize: 11, color: sub }}>
            {alertPlan.isProxyAlert
              ? <>Monitors live EMA(21) price crosses as a proxy for this strategy ({alertPlan.fireCount} historical strategy markers).</>
              : <>Would have fired <strong style={{ color: text }}>{alertPlan.fireCount} times</strong> across the tested chart history.</>}
          </div>
          {alertPlan.latestDates && (
            <div style={{ fontSize: 10, color: '#7DD3FC' }}>Latest: {alertPlan.latestDates}</div>
          )}
        </div>

        {/* Delivery Channels */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: sub }}>Send to</div>
          {[
            { label: 'In-app & Desktop Toast', checked: sendInApp, onChange: setSendInApp, icon: Bell },
            { label: 'Telegram Bot (configured in Alerts)', checked: sendTelegram, onChange: setSendTelegram, icon: Send },
            { label: 'Audio Chime on Trigger', checked: playSound, onChange: setPlaySound, icon: Activity },
          ].map((ch) => {
            const Icon = ch.icon;
            return (
              <label
                key={ch.label}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 8,
                  backgroundColor: cardBg,
                  border: `1px solid ${border}`,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={ch.checked}
                  onChange={(e) => ch.onChange(e.target.checked)}
                  style={{ accentColor: '#38BDF8' }}
                />
                <Icon size={13} color="#38BDF8" />
                <span>{ch.label}</span>
              </label>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="quant-confirm-create-alert-btn"
          disabled={createdDone}
          onClick={handleCreate}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '9px 14px',
            borderRadius: 9,
            border: 'none',
            backgroundColor: createdDone ? '#10B981' : isLight ? '#0F172A' : '#F8FAFC',
            color: createdDone ? '#FFFFFF' : isLight ? '#FFFFFF' : '#0F172A',
            fontSize: 12.5,
            fontWeight: 800,
            cursor: createdDone ? 'default' : 'pointer',
          }}
        >
          {createdDone ? <Check size={14} /> : <CheckCircle2 size={14} />}
          <span>{createdDone ? 'Alert Created!' : 'Create alert'}</span>
        </button>
      </div>
    </div>
  );
};
