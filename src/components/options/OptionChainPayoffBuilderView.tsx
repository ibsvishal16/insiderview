import React, { useEffect, useMemo, useState } from 'react';
import { Layers, Play, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  analyzeStrategyPayoff,
  buildStrategyTemplateLegs,
  type StrategyLeg,
  type StrategyTemplateId,
} from '../scanner/payoff-engine';
import { resolveOptionLotMeta } from '../../services/trading/ExchangeSpecEngine';
import { parseOptionExpiryTimestampMs } from '../../services/trading/OptionPricingEngine';
import { useAppStore } from '../../store/useAppStore';
import type { OptionChainSnapshot } from '../../types/market';

const PAYOFF_TEMPLATES: ReadonlyArray<{ id: StrategyTemplateId; label: string }> = [
  { id: 'IRON_CONDOR', label: 'Iron Condor' },
  { id: 'SHORT_STRANGLE', label: 'Short Strangle' },
  { id: 'SHORT_STRADDLE', label: 'Short Straddle' },
  { id: 'IRON_FLY', label: 'Iron Fly' },
  { id: 'BULL_PUT_SPREAD', label: 'Bull Put' },
  { id: 'BEAR_CALL_SPREAD', label: 'Bear Call' },
  { id: 'BULL_CALL_DEBIT', label: 'Bull Call' },
  { id: 'BEAR_PUT_DEBIT', label: 'Bear Put' },
];

interface OptionChainPayoffBuilderViewProps {
  data: OptionChainSnapshot | null;
  underlying: string;
  currencySymbol: string;
  isDark: boolean;
}

function fmtMoney(val: number | null, currency: string, signed = false): string {
  if (val === null) return 'Unlimited';
  if (!Number.isFinite(val)) return '--';
  const sign = signed ? (val > 0 ? '+' : val < 0 ? '-' : '') : val < 0 ? '-' : '';
  return `${sign}${currency}${Math.abs(val).toLocaleString('en-US', {
    maximumFractionDigits: Math.abs(val) >= 100 ? 0 : 2,
  })}`;
}

export const OptionChainPayoffBuilderView: React.FC<OptionChainPayoffBuilderViewProps> = ({
  data,
  underlying,
  currencySymbol,
  isDark,
}) => {
  const placePaperOrder = useAppStore((s) => s.placePaperOrder);
  const [template, setTemplate] = useState<StrategyTemplateId>('IRON_CONDOR');
  const [legs, setLegs] = useState<StrategyLeg[]>(() => buildStrategyTemplateLegs('IRON_CONDOR', data));
  const [daysForward, setDaysForward] = useState<number>(0);
  const [ivShiftPct, setIvShiftPct] = useState<number>(0);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [basketNotice, setBasketNotice] = useState<string | null>(null);

  const marketKey = `${data?.provider ?? ''}:${data?.underlying ?? underlying}`;
  const expiryKey = data?.selectedExpiry ?? '';
  const prevMarketKeyRef = React.useRef<string>(marketKey);
  useEffect(() => {
    if (!data?.strikes?.length) return;
    const marketChanged = prevMarketKeyRef.current !== marketKey;
    prevMarketKeyRef.current = marketKey;
    if (marketChanged) {
      setTemplate('IRON_CONDOR');
      setLegs(buildStrategyTemplateLegs('IRON_CONDOR', data));
      setDaysForward(0);
      setIvShiftPct(0);
      setBasketNotice(null);
      return;
    }
    if (template !== 'CUSTOM') {
      setLegs(buildStrategyTemplateLegs(template, data));
    }
    setDaysForward(0);
    setIvShiftPct(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketKey, expiryKey, Boolean(data?.strikes?.length)]);

  const isNse =
    data?.provider === 'NSE' || data?.provider === 'FYERS' || data?.quoteCurrency === 'INR' || currencySymbol === '₹';
  const lotSize = useMemo(() => {
    return resolveOptionLotMeta({
      underlying: data?.underlying || underlying,
      provider: isNse ? 'NSE' : 'COINDCX',
      backendMultiplier:
        isNse && data?.contractMultiplier && data.contractMultiplier > 1
          ? data.contractMultiplier
          : undefined,
    }).lotSize;
  }, [data?.contractMultiplier, data?.underlying, isNse, underlying]);

  const dteDays = useMemo(() => {
    if (typeof data?.dte === 'number' && Number.isFinite(data.dte) && data.dte >= 0) {
      return Math.max(0.25, data.dte);
    }
    return 7;
  }, [data?.dte]);

  const adjustedLegs = useMemo(
    () =>
      legs.map((l) => ({
        ...l,
        iv: Math.max(2, l.iv + ivShiftPct),
      })),
    [legs, ivShiftPct],
  );

  const metrics = useMemo(
    () =>
      analyzeStrategyPayoff(
        adjustedLegs,
        data?.spotPrice || 0,
        lotSize,
        dteDays,
        daysForward,
        isNse ? 16 : 55,
        isNse ? 0.065 : 0.045,
      ),
    [adjustedLegs, data?.spotPrice, lotSize, dteDays, daysForward, isNse],
  );

  const availableStrikes = useMemo(
    () => (data?.strikes ?? []).map((s) => s.strike).sort((a, b) => a - b),
    [data?.strikes],
  );

  const lookupQuote = (strike: number, side: 'CALL' | 'PUT') => {
    const row = data?.strikes?.find((r) => r.strike === strike);
    if (!row) return null;
    return side === 'CALL' ? row.call : row.put;
  };

  const applyTemplate = (tpl: StrategyTemplateId) => {
    setTemplate(tpl);
    setLegs(buildStrategyTemplateLegs(tpl, data));
    setBasketNotice(null);
  };

  const handleAddLeg = () => {
    const atmRow =
      data?.strikes?.find((s) => s.isAtm) ??
      data?.strikes?.[Math.floor((data?.strikes?.length ?? 0) / 2)];
    const strike = atmRow?.strike ?? Math.round(data?.spotPrice || 100);
    const q = atmRow?.call;
    setTemplate('CUSTOM');
    setLegs((prev) => [
      ...prev,
      {
        id: `leg-custom-${Date.now()}-${prev.length}`,
        action: 'BUY',
        side: 'CALL',
        strike,
        lots: 1,
        premium: Number((q?.ltp && q.ltp > 0 ? q.ltp : 10).toFixed(2)),
        iv: Number((q?.iv && q.iv > 0 ? q.iv : isNse ? 16 : 55).toFixed(2)),
        enabled: true,
      },
    ]);
  };

  const handleUpdateLeg = (id: string, patch: Partial<StrategyLeg>) => {
    setTemplate('CUSTOM');
    setLegs((prev) =>
      prev.map((l) => {
        if (l.id !== id) return l;
        const next = { ...l, ...patch };
        if (patch.strike !== undefined || patch.side !== undefined) {
          const q = lookupQuote(next.strike, next.side);
          if (q && q.ltp > 0) next.premium = Number(q.ltp.toFixed(2));
          if (q && q.iv > 0) next.iv = Number(q.iv.toFixed(2));
        }
        return next;
      }),
    );
  };

  const handleExecuteBasketPaper = () => {
    const active = legs.filter((l) => l.enabled && l.lots > 0 && l.premium > 0);
    if (active.length === 0) {
      setBasketNotice('Add at least one active leg first.');
      return;
    }
    let placed = 0;
    const provider = isNse ? 'FYERS' : 'COINDCX';
    const curr = isNse ? 'INR' : 'USD';
    const expMeta = data?.availableExpiriesMeta?.find((m) => m.code === data.selectedExpiry);
    const expiryMs = parseOptionExpiryTimestampMs(
      expMeta?.formatted || data?.selectedExpiry || '',
      { isIndian: isNse, fallbackDteDays: data?.dte },
    );

    for (const leg of active) {
      const q = lookupQuote(leg.strike, leg.side);
      const contractSym =
        q?.symbol ||
        `${(data?.underlying || underlying).toUpperCase()}-${leg.strike}-${leg.side === 'CALL' ? 'CE' : 'PE'}`;
      const cleanSym = contractSym.replace(/^(?:FYERS:OPTIONS:|COINDCX:OPTIONS:|OPTION:|NSE:|BSE:)/i, '');
      const res = placePaperOrder({
        side: leg.action,
        type: 'MARKET',
        price: leg.premium,
        qty: leg.lots,
        symbol: contractSym,
        instrumentId: `${provider}:OPTIONS:${cleanSym}`,
        currency: curr,
        exchange: isNse ? 'INDIAN_MARKET' : 'COINDCX',
        multiplier: lotSize,
        optionDetails: {
          contractSymbol: contractSym,
          underlyingSymbol: (data?.underlying || underlying).toUpperCase(),
          strike: leg.strike,
          optionType: leg.side,
          expiryMs,
          iv: leg.iv,
          delta: q?.delta ?? 0,
          gamma: q?.gamma ?? 0,
          theta: q?.theta ?? 0,
          vega: q?.vega ?? 0,
          entrySpotPrice: data?.spotPrice || leg.strike,
        },
      });
      if (res.ok) placed += 1;
    }
    setBasketNotice(
      placed > 0
        ? `Executed ${placed}/${active.length} strategy leg${placed > 1 ? 's' : ''} in Paper Trading!`
        : 'Market closed or risk guard active — enable Replay Mode or place Limit orders.',
    );
  };

  const palette = {
    bg: isDark ? '#0B0E14' : '#F8FAFC',
    panel: isDark ? '#131722' : '#FFFFFF',
    border: isDark ? 'rgba(255,255,255,0.09)' : '#E2E8F0',
    text: isDark ? '#E2E8F0' : '#0F172A',
    sub: isDark ? '#94A3B8' : '#64748B',
    grid: isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)',
  };

  // Build SVG Payoff Chart Geometry
  const svgW = 680;
  const svgH = 240;
  const padL = 62;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const innerW = svgW - padL - padR;
  const innerH = svgH - padT - padB;

  const chartGeom = useMemo(() => {
    const pts = metrics.points;
    if (pts.length < 2) return null;
    const minS = pts[0].spot;
    const maxS = pts[pts.length - 1].spot;
    const spanS = Math.max(1e-6, maxS - minS);
    let minY = 0;
    let maxY = 0;
    for (const p of pts) {
      minY = Math.min(minY, p.expiryPnl, p.targetPnl);
      maxY = Math.max(maxY, p.expiryPnl, p.targetPnl);
    }
    const padY = Math.max(10, (maxY - minY) * 0.14);
    minY -= padY;
    maxY += padY;
    const spanY = Math.max(1e-6, maxY - minY);

    const xFor = (s: number) => padL + ((s - minS) / spanS) * innerW;
    const yFor = (v: number) => padT + ((maxY - v) / spanY) * innerH;
    const zeroY = yFor(0);

    const expPts = pts.map((p) => `${xFor(p.spot).toFixed(1)},${yFor(p.expiryPnl).toFixed(1)}`).join(' ');
    const tgtPts = pts.map((p) => `${xFor(p.spot).toFixed(1)},${yFor(p.targetPnl).toFixed(1)}`).join(' ');
    const spotX = xFor(data?.spotPrice || (minS + maxS) / 2);

    return { pts, minS, maxS, minY, maxY, xFor, yFor, zeroY, expPts, tgtPts, spotX };
  }, [metrics.points, data?.spotPrice, innerW, innerH]);

  const hoveredPoint =
    chartGeom && hoverIdx !== null && chartGeom.pts[hoverIdx] ? chartGeom.pts[hoverIdx] : null;

  if (!data || !data.strikes?.length) {
    return (
      <div
        data-testid="option-chain-payoff-view"
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: palette.sub,
          fontSize: 13,
          padding: 24,
        }}
      >
        Load an NSE or CoinDCX Option Chain first to simulate multi-leg payoffs.
      </div>
    );
  }

  return (
    <div
      data-testid="option-chain-payoff-view"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: 12,
        overflowY: 'auto',
        backgroundColor: palette.bg,
        color: palette.text,
      }}
    >
      {/* Template Pills + Basket Execute */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: palette.sub, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Layers size={13} color="#38BDF8" />
            {isNse ? 'NSE' : 'CoinDCX'} Templates:
          </span>
          {PAYOFF_TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              data-testid={`opt-payoff-tpl-${tpl.id.toLowerCase()}`}
              onClick={() => applyTemplate(tpl.id)}
              style={{
                padding: '4px 9px',
                borderRadius: 6,
                border: `1px solid ${template === tpl.id ? '#2962FF' : palette.border}`,
                backgroundColor: template === tpl.id ? 'rgba(41, 98, 255, 0.2)' : palette.panel,
                color: template === tpl.id ? '#60A5FA' : palette.text,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {tpl.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            data-testid="opt-payoff-add-leg-btn"
            onClick={handleAddLeg}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '5px 10px',
              borderRadius: 6,
              border: `1px solid ${palette.border}`,
              backgroundColor: palette.panel,
              color: palette.text,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Plus size={12} />
            Add Leg
          </button>
          <button
            type="button"
            data-testid="opt-payoff-execute-paper-btn"
            onClick={handleExecuteBasketPaper}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 12px',
              borderRadius: 6,
              border: 'none',
              backgroundColor: '#089981',
              color: '#FFFFFF',
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <Play size={12} />
            Execute Basket (Paper)
          </button>
        </div>
      </div>

      {basketNotice && (
        <div
          data-testid="opt-payoff-basket-notice"
          style={{
            padding: '6px 10px',
            borderRadius: 6,
            backgroundColor: 'rgba(16, 185, 129, 0.14)',
            border: '1px solid rgba(16, 185, 129, 0.4)',
            color: '#34D399',
            fontSize: 11.5,
            fontWeight: 600,
          }}
        >
          {basketNotice}
        </div>
      )}

      {/* KPI Summary Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: 8 }}>
        {[
          {
            label: 'Max Profit',
            val: fmtMoney(metrics.maxProfit, currencySymbol, true),
            color: '#10B981',
            testId: 'opt-payoff-max-profit',
          },
          {
            label: 'Max Loss',
            val: fmtMoney(metrics.maxLoss, currencySymbol, true),
            color: '#F43F5E',
            testId: 'opt-payoff-max-loss',
          },
          {
            label: metrics.netPremiumTotal >= 0 ? 'Net Credit' : 'Net Debit',
            val: fmtMoney(metrics.netPremiumTotal, currencySymbol, true),
            color: metrics.netPremiumTotal >= 0 ? '#10B981' : '#38BDF8',
            testId: 'opt-payoff-net-premium',
          },
          {
            label: 'PoP / R:R',
            val: `${metrics.popPct.toFixed(1)}% · ${metrics.riskRewardRatio}`,
            color: '#38BDF8',
            testId: 'opt-payoff-pop',
          },
          {
            label: 'Breakevens',
            val:
              metrics.breakevens.length > 0
                ? metrics.breakevens.map((b) => b.toLocaleString('en-US', { maximumFractionDigits: 1 })).join(' / ')
                : '--',
            color: palette.text,
            testId: 'opt-payoff-breakevens',
          },
          {
            label: 'Portfolio Greeks',
            val: `Δ ${metrics.netDelta.toFixed(2)} · Θ ${fmtMoney(metrics.netThetaPerDay, currencySymbol, true)}/d`,
            color: '#FBBF24',
            testId: 'opt-payoff-greeks',
          },
        ].map((card) => (
          <div
            key={card.label}
            style={{
              padding: '7px 10px',
              borderRadius: 7,
              backgroundColor: palette.panel,
              border: `1px solid ${palette.border}`,
            }}
          >
            <div style={{ fontSize: 10, color: palette.sub, fontWeight: 600, textTransform: 'uppercase' }}>
              {card.label}
            </div>
            <div
              data-testid={card.testId}
              style={{ fontSize: 12.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', fontWeight: 700, color: card.color, marginTop: 2 }}
            >
              {card.val}
            </div>
          </div>
        ))}
      </div>

      {/* Main Split: Payoff Chart + Sliders | Multi-Leg Editor */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(380px, 1.45fr) minmax(300px, 1fr)', gap: 10 }}>
        {/* Left: Interactive Payoff Diagram */}
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            backgroundColor: palette.panel,
            border: `1px solid ${palette.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
            <span style={{ fontWeight: 700 }}>
              {data.underlying} Payoff · Spot {currencySymbol}
              {data.spotPrice.toLocaleString('en-US', { maximumFractionDigits: 2 })} · Lot {lotSize}
            </span>
            <span style={{ color: palette.sub, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>
              {hoveredPoint
                ? `Spot ${hoveredPoint.spot.toFixed(1)} · Exp ${fmtMoney(hoveredPoint.expiryPnl, currencySymbol, true)} · T+${daysForward.toFixed(1)}d ${fmtMoney(hoveredPoint.targetPnl, currencySymbol, true)}`
                : 'Hover chart to inspect P&L'}
            </span>
          </div>

          {chartGeom ? (
            <svg
              data-testid="opt-payoff-svg"
              viewBox={`0 0 ${svgW} ${svgH}`}
              style={{ width: '100%', height: 225, display: 'block', backgroundColor: palette.bg, borderRadius: 6 }}
              onMouseLeave={() => setHoverIdx(null)}
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * svgW - padL;
                const frac = Math.max(0, Math.min(1, relX / innerW));
                const targetSpot = chartGeom.minS + frac * (chartGeom.maxS - chartGeom.minS);
                let bestIdx = 0;
                let bestDist = Infinity;
                for (let idx = 0; idx < chartGeom.pts.length; idx += 1) {
                  const dist = Math.abs(chartGeom.pts[idx].spot - targetSpot);
                  if (dist < bestDist) {
                    bestDist = dist;
                    bestIdx = idx;
                  }
                }
                setHoverIdx(bestIdx);
              }}
            >
              {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                const y = padT + f * innerH;
                const val = chartGeom.maxY - f * (chartGeom.maxY - chartGeom.minY);
                return (
                  <g key={f}>
                    <line x1={padL} y1={y} x2={svgW - padR} y2={y} stroke={palette.grid} strokeWidth={1} />
                    <text x={4} y={y + 3} fill={palette.sub} fontSize={9.5} fontFamily="monospace">
                      {fmtMoney(val, currencySymbol, false)}
                    </text>
                  </g>
                );
              })}

              {/* Zero P&L Line */}
              <line
                x1={padL}
                y1={chartGeom.zeroY}
                x2={svgW - padR}
                y2={chartGeom.zeroY}
                stroke="#64748B"
                strokeDasharray="4 4"
                strokeWidth={1.2}
              />

              {/* Current Spot Line */}
              <line
                x1={chartGeom.spotX}
                y1={padT}
                x2={chartGeom.spotX}
                y2={svgH - padB}
                stroke="#F59E0B"
                strokeDasharray="3 3"
                strokeWidth={1.2}
              />

              {/* Breakeven Dots */}
              {metrics.breakevens.map((be) => (
                <circle
                  key={be}
                  cx={chartGeom.xFor(be)}
                  cy={chartGeom.zeroY}
                  r={4}
                  fill="#FBBF24"
                  stroke={palette.bg}
                  strokeWidth={1.2}
                />
              ))}

              {/* Expiry Payoff Line */}
              <polyline fill="none" stroke="#10B981" strokeWidth={2.2} points={chartGeom.expPts} />

              {/* T+N Curved Black-Scholes Payoff */}
              <polyline
                fill="none"
                stroke="#38BDF8"
                strokeWidth={1.8}
                strokeDasharray="5 3"
                points={chartGeom.tgtPts}
              />

              {hoveredPoint && (
                <>
                  <line
                    x1={chartGeom.xFor(hoveredPoint.spot)}
                    y1={padT}
                    x2={chartGeom.xFor(hoveredPoint.spot)}
                    y2={svgH - padB}
                    stroke="#94A3B8"
                    strokeDasharray="2 2"
                  />
                  <circle
                    cx={chartGeom.xFor(hoveredPoint.spot)}
                    cy={chartGeom.yFor(hoveredPoint.expiryPnl)}
                    r={4}
                    fill={hoveredPoint.expiryPnl >= 0 ? '#10B981' : '#F43F5E'}
                  />
                </>
              )}

              {/* X-Axis Spot Labels */}
              {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                const s = chartGeom.minS + f * (chartGeom.maxS - chartGeom.minS);
                return (
                  <text
                    key={f}
                    x={chartGeom.xFor(s)}
                    y={svgH - 8}
                    textAnchor="middle"
                    fill={palette.sub}
                    fontSize={9.5}
                    fontFamily="monospace"
                  >
                    {s.toFixed(chartGeom.maxS < 1 ? 4 : chartGeom.maxS < 10 ? 2 : 0)}
                  </text>
                );
              })}
            </svg>
          ) : (
            <div style={{ height: 225, display: 'flex', alignItems: 'center', justifyContent: 'center', color: palette.sub, fontSize: 12 }}>
              Enable at least one strategy leg to plot payoff curve.
            </div>
          )}

          {/* Simulation Sliders: Days Forward + IV Shift */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 11 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 160 }}>
              <span style={{ color: palette.sub, whiteSpace: 'nowrap' }}>
                Days Forward: <strong>+{daysForward.toFixed(1)}d</strong> / {dteDays.toFixed(1)}d
              </span>
              <input
                type="range"
                data-testid="opt-payoff-days-slider"
                min={0}
                max={Number(dteDays.toFixed(1))}
                step={dteDays <= 2 ? 0.1 : 0.5}
                value={daysForward}
                onChange={(e) => setDaysForward(Number(e.target.value))}
                style={{ flex: 1 }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 150 }}>
              <span style={{ color: palette.sub, whiteSpace: 'nowrap' }}>
                IV Shift: <strong>{ivShiftPct >= 0 ? `+${ivShiftPct}%` : `${ivShiftPct}%`}</strong>
              </span>
              <input
                type="range"
                data-testid="opt-payoff-iv-slider"
                min={-15}
                max={15}
                step={1}
                value={ivShiftPct}
                onChange={(e) => setIvShiftPct(Number(e.target.value))}
                style={{ flex: 1 }}
              />
            </label>
            <button
              type="button"
              onClick={() => {
                setDaysForward(0);
                setIvShiftPct(0);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '3px 8px',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                backgroundColor: 'transparent',
                color: palette.sub,
                fontSize: 10.5,
                cursor: 'pointer',
              }}
            >
              <RotateCcw size={11} /> Reset
            </button>
          </div>
        </div>

        {/* Right: Multi-Leg Builder Table */}
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            backgroundColor: palette.panel,
            border: `1px solid ${palette.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            maxHeight: 320,
            overflowY: 'auto',
          }}
        >
          <div style={{ fontSize: 11.5, fontWeight: 700 }}>
            Strategy Legs ({legs.filter((l) => l.enabled).length} active)
          </div>

          {legs.length === 0 ? (
            <div style={{ fontSize: 11.5, color: palette.sub, padding: 16, textAlign: 'center' }}>
              Select a template above or click &quot;Add Leg&quot;.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {legs.map((leg) => (
                <div
                  key={leg.id}
                  data-testid={`opt-payoff-leg-${leg.id}`}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '18px 54px 52px 1fr 48px 66px 24px',
                    alignItems: 'center',
                    gap: 4,
                    padding: '5px 6px',
                    borderRadius: 6,
                    backgroundColor: palette.bg,
                    border: `1px solid ${palette.border}`,
                    opacity: leg.enabled ? 1 : 0.45,
                    fontSize: 11,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={leg.enabled}
                    onChange={(e) => handleUpdateLeg(leg.id, { enabled: e.target.checked })}
                  />
                  <button
                    type="button"
                    onClick={() =>
                      handleUpdateLeg(leg.id, { action: leg.action === 'BUY' ? 'SELL' : 'BUY' })
                    }
                    style={{
                      padding: '2px 4px',
                      borderRadius: 4,
                      border: 'none',
                      fontSize: 10,
                      fontWeight: 700,
                      cursor: 'pointer',
                      backgroundColor:
                        leg.action === 'BUY' ? 'rgba(16,185,129,0.2)' : 'rgba(244,63,94,0.2)',
                      color: leg.action === 'BUY' ? '#34D399' : '#FB7185',
                    }}
                  >
                    {leg.action}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleUpdateLeg(leg.id, { side: leg.side === 'CALL' ? 'PUT' : 'CALL' })
                    }
                    style={{
                      padding: '2px 4px',
                      borderRadius: 4,
                      border: `1px solid ${palette.border}`,
                      backgroundColor: palette.panel,
                      color: palette.text,
                      fontSize: 10,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {leg.side === 'CALL' ? 'CE' : 'PE'}
                  </button>
                  <select
                    value={leg.strike}
                    onChange={(e) => handleUpdateLeg(leg.id, { strike: Number(e.target.value) })}
                    style={{
                      padding: '2px 4px',
                      borderRadius: 4,
                      backgroundColor: palette.panel,
                      border: `1px solid ${palette.border}`,
                      color: palette.text,
                      fontSize: 11,
                      fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {availableStrikes.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={leg.lots}
                    onChange={(e) =>
                      handleUpdateLeg(leg.id, { lots: Math.max(1, Number(e.target.value) || 1) })
                    }
                    title="Lots"
                    style={{
                      width: '100%',
                      padding: '2px 4px',
                      borderRadius: 4,
                      backgroundColor: palette.panel,
                      border: `1px solid ${palette.border}`,
                      color: palette.text,
                      fontSize: 11,
                      fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                    }}
                  />
                  <input
                    type="number"
                    step="any"
                    value={leg.premium}
                    onChange={(e) =>
                      handleUpdateLeg(leg.id, { premium: Math.max(0, Number(e.target.value) || 0) })
                    }
                    title="Premium"
                    style={{
                      width: '100%',
                      padding: '2px 4px',
                      borderRadius: 4,
                      backgroundColor: palette.panel,
                      border: `1px solid ${palette.border}`,
                      color: palette.text,
                      fontSize: 11,
                      fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                    }}
                  />
                  <button
                    type="button"
                    title="Remove leg"
                    onClick={() => {
                      setTemplate('CUSTOM');
                      setLegs((prev) => prev.filter((x) => x.id !== leg.id));
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: palette.sub,
                      cursor: 'pointer',
                      padding: 2,
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
