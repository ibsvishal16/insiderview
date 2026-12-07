import React, { useMemo, useState } from 'react';
import { TrendingUp } from 'lucide-react';
import type { OptionChainSnapshot, OptionStrikeRow } from '../../types/market';

interface OptionPcrChartViewProps {
  data: OptionChainSnapshot | null;
  strikes: OptionStrikeRow[];
  strikeRange: '10' | '20' | '50' | 'all';
  onChangeStrikeRange: (range: '10' | '20' | '50' | 'all') => void;
  underlying: string;
  currencySymbol: string;
  isDark: boolean;
  onSelectStrike: (row: OptionStrikeRow) => void;
}

const formatStrikeLabel = (strike: number): string => {
  if (strike >= 100) return strike.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  if (strike >= 1) return strike.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  return strike.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 5 });
};

/**
 * Computes strike-level Call/Put Ratio (PCR) and renders an interactive SVG
 * Put/Call Ratio curve with 1.00 neutral threshold, ATM & Max Pain markers,
 * Call vs Put bias bars, and support/resistance top-strike chips.
 */
export const OptionPcrChartView: React.FC<OptionPcrChartViewProps> = React.memo(({
  data,
  strikes,
  strikeRange,
  onChangeStrikeRange,
  underlying,
  currencySymbol,
  isDark,
  onSelectStrike,
}) => {
  const [pcrBasis, setPcrBasis] = useState<'oi' | 'volume'>('oi');
  const [hoveredStrike, setHoveredStrike] = useState<number | null>(null);

  const theme = useMemo(
    () => ({
      bg: isDark ? '#131722' : '#ffffff',
      cardBg: isDark ? '#151924' : '#ffffff',
      toolbarBg: isDark ? '#151924' : '#f8fafc',
      border: isDark ? '#2a2e39' : '#e2e8f0',
      title: isDark ? '#ffffff' : '#0f172a',
      subtext: isDark ? '#787b86' : '#64748b',
      inputBg: isDark ? '#1e222d' : '#ffffff',
      inputText: isDark ? '#ffffff' : '#0f172a',
    }),
    [isDark]
  );

  const summary = useMemo(() => {
    let totalCallOi = 0;
    let totalPutOi = 0;
    let totalCallVol = 0;
    let totalPutVol = 0;
    let belowCallOi = 0;
    let belowPutOi = 0;
    let aboveCallOi = 0;
    let abovePutOi = 0;
    const spot = data?.spotPrice || 0;

    const atmRow = strikes.find((s) => s.isAtm);
    const effectiveSpot = spot > 0 ? spot : atmRow?.strike || 0;
    for (const s of strikes) {
      const cOi = Number.isFinite(s.call.oi) ? s.call.oi : 0;
      const pOi = Number.isFinite(s.put.oi) ? s.put.oi : 0;
      totalCallOi += cOi;
      totalPutOi += pOi;
      totalCallVol += Number.isFinite(s.call.volume) ? s.call.volume : 0;
      totalPutVol += Number.isFinite(s.put.volume) ? s.put.volume : 0;
      if (effectiveSpot > 0 && s.strike <= effectiveSpot) {
        belowCallOi += cOi;
        belowPutOi += pOi;
      } else if (effectiveSpot > 0) {
        aboveCallOi += cOi;
        abovePutOi += pOi;
      }
    }

    const overallOiPcr =
      data?.totalCallOi && data.totalCallOi > 0
        ? (data.totalPutOi ?? 0) / data.totalCallOi
        : totalCallOi > 0
        ? totalPutOi / totalCallOi
        : data?.pcrRatio ?? 1.0;

    const overallVolPcr = totalCallVol > 0 ? totalPutVol / totalCallVol : 0;
    const supportPcr = belowCallOi > 0 ? belowPutOi / belowCallOi : 0;
    const resistancePcr = aboveCallOi > 0 ? abovePutOi / aboveCallOi : 0;
    const atmCallOi = atmRow && Number.isFinite(atmRow.call.oi) ? atmRow.call.oi : 0;
    const atmPutOi = atmRow && Number.isFinite(atmRow.put.oi) ? atmRow.put.oi : 0;
    const atmPcr = atmCallOi > 0 ? atmPutOi / atmCallOi : overallOiPcr;

    const sentiment =
      overallOiPcr >= 1.2
        ? { label: 'BULLISH (Put Support)', color: '#089981', bg: 'rgba(8, 153, 129, 0.16)' }
        : overallOiPcr >= 0.85
        ? { label: 'MODERATELY BULLISH', color: '#00e5ff', bg: 'rgba(0, 229, 255, 0.16)' }
        : overallOiPcr >= 0.7
        ? { label: 'NEUTRAL', color: '#ffd166', bg: 'rgba(255, 209, 102, 0.16)' }
        : { label: 'BEARISH (Call Heavy)', color: '#f23645', bg: 'rgba(242, 54, 69, 0.16)' };

    return {
      overallOiPcr,
      overallVolPcr,
      supportPcr,
      resistancePcr,
      atmPcr,
      sentiment,
    };
  }, [data, strikes]);

  const points = useMemo(() => {
    return strikes.map((row) => {
      const cVal = pcrBasis === 'oi' ? row.call.oi || 0 : row.call.volume || 0;
      const pVal = pcrBasis === 'oi' ? row.put.oi || 0 : row.put.volume || 0;
      const rawRatio = cVal > 0 ? pVal / cVal : pVal > 0 ? 5.0 : 0;
      const ratio = Math.min(5.0, Math.max(0, rawRatio));
      const putShare = cVal + pVal > 0 ? (pVal / (cVal + pVal)) * 100 : 50;
      return {
        row,
        cVal,
        pVal,
        rawRatio,
        ratio,
        putShare,
        callShare: 100 - putShare,
      };
    });
  }, [strikes, pcrBasis]);

  const maxRatio = useMemo(() => {
    const highest = Math.max(2.0, ...points.map((p) => p.ratio));
    return Math.min(5.0, Math.ceil(highest * 2) / 2);
  }, [points]);

  const topSupportAndResistance = useMemo(() => {
    const active = points.filter((p) => p.cVal + p.pVal > 0);
    const supportStrikes = [...active]
      .filter((p) => p.rawRatio >= 1.0)
      .sort((a, b) => b.pVal - a.pVal)
      .slice(0, 3);
    const resistanceStrikes = [...active]
      .filter((p) => p.rawRatio < 1.0)
      .sort((a, b) => b.cVal - a.cVal)
      .slice(0, 3);
    return { supportStrikes, resistanceStrikes };
  }, [points]);

  const N = points.length;
  const svgWidth = Math.max(760, N * 48);
  const svgHeight = 310;
  const margin = { top: 28, right: 28, bottom: 44, left: 56 };
  const plotW = svgWidth - margin.left - margin.right;
  const plotH = svgHeight - margin.top - margin.bottom;
  const slotW = plotW / Math.max(1, N);
  const barW = Math.max(8, Math.min(20, slotW * 0.44));

  const yForRatio = (r: number) => {
    const clamped = Math.min(maxRatio, Math.max(0, r));
    return margin.top + plotH - (clamped / maxRatio) * plotH;
  };

  const neutralY = yForRatio(1.0);
  const atmIdx = useMemo(() => points.findIndex((p) => p.row.isAtm), [points]);
  const maxPainIdx = useMemo(
    () => points.findIndex((p) => p.row.strike === data?.maxPainStrike),
    [points, data?.maxPainStrike],
  );
  const hoveredPoint = hoveredStrike !== null ? points.find((p) => p.row.strike === hoveredStrike) : null;

  const linePath = useMemo(() => {
    if (points.length === 0) return '';
    return points
      .map((pt, idx) => {
        const x = margin.left + (idx + 0.5) * slotW;
        const y = yForRatio(pt.ratio);
        return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');
  }, [points, slotW, maxRatio]);

  return (
    <div
      className="option-chain-pcr-container"
      data-testid="option-chain-pcr-container"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        overflowY: 'auto',
        backgroundColor: theme.bg,
        padding: '10px 14px',
        gap: '10px',
      }}
    >
      {/* Controls & KPI Ribbon */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '10px',
          padding: '8px 12px',
          backgroundColor: theme.toolbarBg,
          borderRadius: '8px',
          border: `1px solid ${theme.border}`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              backgroundColor: isDark ? '#1e2433' : '#e2e8f0',
              borderRadius: '6px',
              padding: '2px',
              gap: '2px',
            }}
          >
            <button
              type="button"
              data-testid="opt-pcr-basis-oi"
              onClick={() => setPcrBasis('oi')}
              style={{
                padding: '4px 10px',
                fontSize: '11px',
                fontWeight: 600,
                borderRadius: '4px',
                border: 'none',
                cursor: 'pointer',
                backgroundColor: pcrBasis === 'oi' ? '#2962ff' : 'transparent',
                color: pcrBasis === 'oi' ? '#ffffff' : theme.subtext,
              }}
            >
              OI PCR (Put / Call)
            </button>
            <button
              type="button"
              data-testid="opt-pcr-basis-vol"
              onClick={() => setPcrBasis('volume')}
              style={{
                padding: '4px 10px',
                fontSize: '11px',
                fontWeight: 600,
                borderRadius: '4px',
                border: 'none',
                cursor: 'pointer',
                backgroundColor: pcrBasis === 'volume' ? '#2962ff' : 'transparent',
                color: pcrBasis === 'volume' ? '#ffffff' : theme.subtext,
              }}
            >
              Volume PCR
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: theme.subtext }}>
            <span>Strikes:</span>
            <select
              data-testid="opt-pcr-strikes-select"
              value={strikeRange}
              onChange={(e) => onChangeStrikeRange(e.target.value as '10' | '20' | '50' | 'all')}
              style={{
                backgroundColor: theme.inputBg,
                border: `1px solid ${theme.border}`,
                borderRadius: '4px',
                color: theme.inputText,
                fontSize: '11px',
                padding: '2px 6px',
                outline: 'none',
              }}
            >
              <option value="10">10 Strikes</option>
              <option value="20">20 Strikes</option>
              <option value="50">50 Strikes</option>
              <option value="all">{data?.strikes?.length ? `All Strikes (${data.strikes.length})` : 'All Strikes'}</option>
            </select>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '11px', fontFamily: 'var(--font-ui)', flexWrap: 'wrap' }}>
          <span>
            <span style={{ color: theme.subtext }}>OI PCR: </span>
            <strong data-testid="opt-pcr-overall-val" style={{ color: '#ffd166' }}>{summary.overallOiPcr.toFixed(2)}</strong>
          </span>
          <span>
            <span style={{ color: theme.subtext }}>Vol PCR: </span>
            <strong style={{ color: '#38bdf8' }}>{summary.overallVolPcr.toFixed(2)}</strong>
          </span>
          <span>
            <span style={{ color: theme.subtext }}>ATM PCR: </span>
            <strong style={{ color: '#00e5ff' }}>{summary.atmPcr.toFixed(2)}</strong>
          </span>
          <span
            style={{
              fontSize: '10px',
              fontWeight: 600,
              padding: '2px 7px',
              borderRadius: '4px',
              backgroundColor: summary.sentiment.bg,
              color: summary.sentiment.color,
            }}
          >
            {summary.sentiment.label}
          </span>
        </div>
      </div>

      {/* Main Call / Put Ratio SVG Chart Card */}
      <div
        style={{
          backgroundColor: theme.cardBg,
          borderRadius: '8px',
          border: `1px solid ${theme.border}`,
          padding: '10px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        {/* Hover Inspector Strip */}
        <div
          style={{
            minHeight: '22px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '11px',
            fontFamily: 'var(--font-ui)',
            color: theme.subtext,
            borderBottom: `1px solid ${theme.border}`,
            paddingBottom: '6px',
            flexWrap: 'wrap',
            gap: '8px',
          }}
        >
          {hoveredPoint ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 600, color: hoveredPoint.row.isAtm ? '#00e5ff' : theme.title }}>
                Strike: {currencySymbol}{formatStrikeLabel(hoveredPoint.row.strike)} {hoveredPoint.row.isAtm ? '(ATM)' : ''}
              </span>
              <span style={{ fontWeight: 600, color: hoveredPoint.rawRatio >= 1 ? '#089981' : '#f23645' }}>
                {pcrBasis === 'oi' ? 'OI PCR' : 'Vol PCR'}: {hoveredPoint.rawRatio.toFixed(2)}
              </span>
              <span style={{ color: '#089981' }}>
                Call {pcrBasis === 'oi' ? 'OI' : 'Vol'}: {hoveredPoint.cVal.toLocaleString()} ({hoveredPoint.callShare.toFixed(0)}%)
              </span>
              <span style={{ color: '#f23645' }}>
                Put {pcrBasis === 'oi' ? 'OI' : 'Vol'}: {hoveredPoint.pVal.toLocaleString()} ({hoveredPoint.putShare.toFixed(0)}%)
              </span>
            </div>
          ) : (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <TrendingUp size={13} color="#2962ff" />
              <span>
                Strike-wise Call/Put Ratio ({pcrBasis === 'oi' ? 'Put OI / Call OI' : 'Put Vol / Call Vol'}) — Above 1.00 = Put Heavy Support · Below 1.00 = Call Heavy Resistance
              </span>
            </span>
          )}
          <span style={{ fontSize: '10px', color: theme.subtext }}>
            {underlying} · Click any bar to select strike
          </span>
        </div>

        {/* Scrollable SVG Canvas */}
        <div style={{ overflowX: 'auto', width: '100%' }}>
          <svg
            data-testid="opt-pcr-chart-svg"
            width={svgWidth}
            height={svgHeight}
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            style={{ display: 'block' }}
          >
            {/* Horizontal Y-Axis Gridlines */}
            {[0, 0.5, 1.0, 1.5, 2.0, ...(maxRatio > 2.5 ? [maxRatio] : [])]
              .filter((v) => v <= maxRatio)
              .map((tick) => {
                const y = yForRatio(tick);
                const isNeutral = tick === 1.0;
                return (
                  <g key={tick}>
                    <line
                      x1={margin.left}
                      y1={y}
                      x2={svgWidth - margin.right}
                      y2={y}
                      stroke={isNeutral ? '#ffd166' : theme.border}
                      strokeWidth={isNeutral ? 1.5 : 1}
                      strokeDasharray={isNeutral ? '5 4' : '3 3'}
                    />
                    <text
                      x={margin.left - 8}
                      y={y + 4}
                      textAnchor="end"
                      fill={isNeutral ? '#ffd166' : theme.subtext}
                      fontSize="10"
                      fontWeight={isNeutral ? '800' : '500'}
                      fontFamily="var(--font-ui)"
                    >
                      {tick.toFixed(2)}
                    </text>
                  </g>
                );
              })}

            {/* Neutral 1.00 Tag */}
            <text
              x={svgWidth - margin.right - 4}
              y={neutralY - 5}
              textAnchor="end"
              fill="#ffd166"
              fontSize="9"
              fontWeight={600}
              fontFamily="var(--font-ui)"
            >
              1.00 NEUTRAL
            </text>

            {/* ATM Vertical Reference Line */}
            {atmIdx !== -1 && (
              <g>
                <line
                  x1={margin.left + (atmIdx + 0.5) * slotW}
                  y1={margin.top}
                  x2={margin.left + (atmIdx + 0.5) * slotW}
                  y2={margin.top + plotH}
                  stroke="#00e5ff"
                  strokeWidth="1.5"
                  strokeDasharray="4 3"
                />
                <text
                  x={margin.left + (atmIdx + 0.5) * slotW}
                  y={margin.top - 8}
                  textAnchor="middle"
                  fill="#00e5ff"
                  fontSize="9.5"
                  fontWeight={600}
                  fontFamily="var(--font-ui)"
                >
                  ATM
                </text>
              </g>
            )}

            {/* Max Pain Vertical Reference Line */}
            {maxPainIdx !== -1 && maxPainIdx !== atmIdx && (
              <g>
                <line
                  x1={margin.left + (maxPainIdx + 0.5) * slotW}
                  y1={margin.top}
                  x2={margin.left + (maxPainIdx + 0.5) * slotW}
                  y2={margin.top + plotH}
                  stroke="#8b5cf6"
                  strokeWidth="1.25"
                  strokeDasharray="3 3"
                />
                <text
                  x={margin.left + (maxPainIdx + 0.5) * slotW}
                  y={margin.top - 8}
                  textAnchor="middle"
                  fill="#8b5cf6"
                  fontSize="9"
                  fontWeight={600}
                  fontFamily="var(--font-ui)"
                >
                  MAX PAIN
                </text>
              </g>
            )}

            {/* Strike PCR Bars */}
            {points.map((pt, idx) => {
              const xCenter = margin.left + (idx + 0.5) * slotW;
              const barY = yForRatio(pt.ratio);
              const barH = Math.max(2, margin.top + plotH - barY);
              const isBullZone = pt.ratio >= 1.0;
              const isHov = hoveredStrike === pt.row.strike;
              const fill = isBullZone
                ? isHov
                  ? 'rgba(8, 153, 129, 0.72)'
                  : 'rgba(8, 153, 129, 0.42)'
                : isHov
                ? 'rgba(242, 54, 69, 0.72)'
                : 'rgba(242, 54, 69, 0.42)';

              return (
                <g
                  key={pt.row.strike}
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={() => setHoveredStrike(pt.row.strike)}
                  onMouseLeave={() => setHoveredStrike(null)}
                  onClick={() => onSelectStrike(pt.row)}
                >
                  <rect
                    x={xCenter - slotW / 2}
                    y={margin.top}
                    width={slotW}
                    height={plotH}
                    fill="transparent"
                  />
                  <rect
                    x={xCenter - barW / 2}
                    y={barY}
                    width={barW}
                    height={barH}
                    rx="2"
                    fill={fill}
                    stroke={isBullZone ? '#089981' : '#f23645'}
                    strokeWidth={isHov ? 1.5 : 0.8}
                  />
                  <text
                    x={xCenter}
                    y={margin.top + plotH + 17}
                    textAnchor="middle"
                    fill={pt.row.isAtm ? '#00e5ff' : isHov ? theme.title : theme.subtext}
                    fontSize="10"
                    fontWeight={pt.row.isAtm ? '800' : '500'}
                    fontFamily="var(--font-ui)"
                  >
                    {formatStrikeLabel(pt.row.strike)}
                  </text>
                </g>
              );
            })}

            {/* PCR Trend Polyline */}
            {linePath && (
              <path
                d={linePath}
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                pointerEvents="none"
              />
            )}

            {/* Data Dots on Polyline */}
            {points.map((pt, idx) => {
              const xCenter = margin.left + (idx + 0.5) * slotW;
              const yPos = yForRatio(pt.ratio);
              const isHov = hoveredStrike === pt.row.strike;
              return (
                <circle
                  key={`dot-${pt.row.strike}`}
                  cx={xCenter}
                  cy={yPos}
                  r={isHov ? 4.5 : 3}
                  fill={pt.ratio >= 1.0 ? '#089981' : '#f23645'}
                  stroke="#ffffff"
                  strokeWidth="1"
                  pointerEvents="none"
                />
              );
            })}
          </svg>
        </div>
      </div>

      {/* Bottom Summary Cards: Zone PCR & Strongest Support / Resistance PCR Strikes */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' }}>
        <div
          style={{
            backgroundColor: theme.cardBg,
            borderRadius: '8px',
            border: `1px solid ${theme.border}`,
            padding: '10px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            fontFamily: 'var(--font-ui)',
            fontSize: '11px',
          }}
        >
          <span style={{ fontWeight: 600, color: theme.title }}>Zone Call / Put Balance</span>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: theme.subtext }}>Support Zone (≤ Spot PCR):</span>
            <strong style={{ color: '#089981' }}>{summary.supportPcr.toFixed(2)}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: theme.subtext }}>Resistance Zone (&gt; Spot PCR):</span>
            <strong style={{ color: '#f23645' }}>{summary.resistancePcr.toFixed(2)}</strong>
          </div>
        </div>

        <div
          style={{
            backgroundColor: theme.cardBg,
            borderRadius: '8px',
            border: `1px solid ${theme.border}`,
            padding: '10px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            fontSize: '11px',
          }}
        >
          <span style={{ fontWeight: 600, color: '#089981' }}>Top Put-Heavy Support Strikes (PCR ≥ 1.0)</span>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {topSupportAndResistance.supportStrikes.length > 0 ? (
              topSupportAndResistance.supportStrikes.map((pt) => (
                <button
                  key={pt.row.strike}
                  type="button"
                  onClick={() => onSelectStrike(pt.row)}
                  style={{
                    padding: '3px 7px',
                    fontSize: '10.5px',
                    fontWeight: 600,
                    fontFamily: 'var(--font-ui)',
                    borderRadius: '4px',
                    border: '1px solid rgba(8, 153, 129, 0.4)',
                    backgroundColor: 'rgba(8, 153, 129, 0.14)',
                    color: '#089981',
                    cursor: 'pointer',
                  }}
                >
                  {currencySymbol}{formatStrikeLabel(pt.row.strike)} · PCR {pt.rawRatio.toFixed(2)}
                </button>
              ))
            ) : (
              <span style={{ color: theme.subtext }}>No strikes with PCR ≥ 1.00</span>
            )}
          </div>
        </div>

        <div
          style={{
            backgroundColor: theme.cardBg,
            borderRadius: '8px',
            border: `1px solid ${theme.border}`,
            padding: '10px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            fontSize: '11px',
          }}
        >
          <span style={{ fontWeight: 600, color: '#f23645' }}>Top Call-Heavy Resistance Strikes (PCR &lt; 1.0)</span>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {topSupportAndResistance.resistanceStrikes.length > 0 ? (
              topSupportAndResistance.resistanceStrikes.map((pt) => (
                <button
                  key={pt.row.strike}
                  type="button"
                  onClick={() => onSelectStrike(pt.row)}
                  style={{
                    padding: '3px 7px',
                    fontSize: '10.5px',
                    fontWeight: 600,
                    fontFamily: 'var(--font-ui)',
                    borderRadius: '4px',
                    border: '1px solid rgba(242, 54, 69, 0.4)',
                    backgroundColor: 'rgba(242, 54, 69, 0.14)',
                    color: '#f23645',
                    cursor: 'pointer',
                  }}
                >
                  {currencySymbol}{formatStrikeLabel(pt.row.strike)} · PCR {pt.rawRatio.toFixed(2)}
                </button>
              ))
            ) : (
              <span style={{ color: theme.subtext }}>No strikes with PCR &lt; 1.00</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
