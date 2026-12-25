import React, { useCallback, useMemo, useRef } from 'react';
import {
  formatGateHeadline,
  type QuantCriterionGate,
  type QuantGauntletAttempt,
} from '../../services/quant-agent-engine';
import type { CanonicalCandle } from '../../types/market';

function formatShortMonthYear(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: '2-digit',
  });
}

function formatDurationCompact(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `00m ${String(sec).padStart(2, '0')}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(min).padStart(2, '0')}m ${String(rem).padStart(2, '0')}s`;
}

/**
 * Quant 2.0 Circular Progress Score Ring (0..100) — e.g. emerald "100" ring next to "Held up out of sample"
 */
export const QuantScoreRing: React.FC<{
  score: number;
  size?: number;
}> = ({ score, size = 44 }) => {
  const safeScore = Number.isFinite(score) ? score : 0;
  const clamped = Math.max(0, Math.min(100, Math.round(safeScore)));
  const stroke = 3.6;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - clamped / 100);
  const color = clamped >= 75 ? '#10B981' : clamped >= 50 ? '#38BDF8' : '#F59E0B';

  return (
    <div
      data-testid="quant-score-ring"
      style={{
        position: 'relative',
        width: size,
        height: size,
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="rgba(148, 163, 184, 0.18)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: 'stroke-dashoffset 220ms ease-out' }}
        />
      </svg>
      <span
        style={{
          position: 'absolute',
          fontSize: size >= 42 ? 12.5 : 10.5,
          fontWeight: 800,
          color,
          letterSpacing: '-0.02em',
        }}
      >
        {clamped}
      </span>
    </div>
  );
};

/**
 * Quant 2.0 Step 2 Interactive Drag-Split Price Chart:
 * "How much data should it never see?" — Draggable cyan vertical divider (70% Backtested | 30% Never seen)
 */
export const UnseenDataSplitSlider: React.FC<{
  candles: readonly CanonicalCandle[];
  unseenPct: number;
  onChangeUnseenPct: (nextPct: number) => void;
  isLight: boolean;
}> = ({ candles, unseenPct, onChangeUnseenPct, isLight }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const width = 340;
  const height = 104;
  const padX = 6;
  const padY = 10;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  // Memoize expensive candle downsampling independent of `unseenPct` so dragging runs in O(1)
  const sampled = useMemo(() => {
    const valid = candles.filter((c) => Number.isFinite(c.close) && c.close > 0);
    if (valid.length < 2) {
      const now = Date.now();
      return {
        pts: [
          { x: padX, y: height * 0.6 },
          { x: width - padX, y: height * 0.4 },
        ],
        timesMs: [now - 86_400_000 * 30, now],
      };
    }
    const maxPts = 110;
    const count = Math.min(valid.length, maxPts);
    const step = (valid.length - 1) / Math.max(1, count - 1);
    const closes: number[] = [];
    const timesMs: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const bar = valid[Math.min(valid.length - 1, Math.round(i * step))];
      closes.push(bar.close);
      timesMs.push(bar.openTimeMs);
    }
    let minC = Infinity;
    let maxC = -Infinity;
    for (const v of closes) {
      if (v < minC) minC = v;
      if (v > maxC) maxC = v;
    }
    const span = Math.max(1e-6, maxC - minC);
    const pts = closes.map((v, i) => ({
      x: padX + (i / Math.max(1, count - 1)) * innerW,
      y: padY + innerH - ((v - minC) / span) * innerH,
    }));
    return { pts, timesMs };
  }, [candles]);

  const startMs = sampled.timesMs[0] ?? Date.now();
  const endMs = sampled.timesMs[sampled.timesMs.length - 1] ?? startMs;
  const splitTimeIdx = Math.min(
    sampled.timesMs.length - 1,
    Math.max(0, Math.floor(sampled.timesMs.length * ((100 - unseenPct) / 100))),
  );
  const splitMs = sampled.timesMs[splitTimeIdx] ?? endMs;

  const trainPct = 100 - unseenPct;
  const splitFrac = trainPct / 100;
  const splitX = padX + innerW * splitFrac;

  // Interpolate exact vertex at splitX so Train and Unseen curves join seamlessly without any gap
  const { trainPts, unseenPts } = useMemo(() => {
    const pts = sampled.pts;
    if (pts.length < 2) return { trainPts: pts, unseenPts: [] as Array<{ x: number; y: number }> };
    const left: Array<{ x: number; y: number }> = [];
    const right: Array<{ x: number; y: number }> = [];
    let splitPoint: { x: number; y: number } | null = null;
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      if (p.x <= splitX) {
        left.push(p);
      } else {
        if (!splitPoint && left.length > 0) {
          const prev = left[left.length - 1];
          const t = p.x > prev.x ? (splitX - prev.x) / (p.x - prev.x) : 0;
          splitPoint = { x: splitX, y: prev.y + t * (p.y - prev.y) };
          left.push(splitPoint);
          right.push(splitPoint);
        }
        right.push(p);
      }
    }
    return { trainPts: left, unseenPts: right };
  }, [sampled.pts, splitX]);

  const toPath = (arr: Array<{ x: number; y: number }>) =>
    arr.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const rel = Math.max(0.5, Math.min(1, (clientX - rect.left) / rect.width));
      const nextUnseen = Math.round((1 - rel) * 100);
      onChangeUnseenPct(Math.max(0, Math.min(50, nextUnseen)));
    },
    [onChangeUnseenPct],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Synthetic or detached pointer events may reject setPointerCapture
    }
    updateFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateFromClientX(e.clientX);
  };

  const handlePointerUp = () => {
    draggingRef.current = false;
  };

  return (
    <div data-testid="quant-unseen-slider" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {/* Big Bold 70% Backtested | 30% Never seen Header */}
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 8 }}>
        <div>
          <div style={{ fontSize: 20, fontWeight: 800, color: isLight ? '#0F172A' : '#F8FAFC', lineHeight: 1.05 }}>
            {trainPct}%
          </div>
          <div style={{ fontSize: 10.5, color: isLight ? '#475569' : '#94A3B8', marginTop: 2 }}>
            Backtested (Train)
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#38BDF8', lineHeight: 1.05 }}>
            {unseenPct}%
          </div>
          <div style={{ fontSize: 10.5, color: '#38BDF8', fontWeight: 600, marginTop: 2 }}>
            Never seen (OOS)
          </div>
        </div>
      </div>

      {/* Split Ratio Bar */}
      <div style={{ display: 'flex', height: 3, borderRadius: 99, overflow: 'hidden', gap: 2 }}>
        <div style={{ width: `${trainPct}%`, background: isLight ? '#0F172A' : '#E2E8F0' }} />
        {unseenPct > 0 && <div style={{ width: `${unseenPct}%`, background: '#38BDF8' }} />}
      </div>

      {/* Interactive Draggable Price Curve */}
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{
          position: 'relative',
          borderRadius: 8,
          backgroundColor: isLight ? '#F1F5F9' : '#0A0F1B',
          border: `1px solid ${isLight ? '#CBD5E1' : '#1E293B'}`,
          cursor: 'ew-resize',
          userSelect: 'none',
          touchAction: 'none',
          overflow: 'hidden',
        }}
      >
        <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 104, display: 'block' }}>
          {unseenPct > 0 && (
            <rect
              x={splitX}
              y={0}
              width={width - splitX}
              height={height}
              fill="rgba(56, 189, 248, 0.12)"
            />
          )}
          {trainPts.length >= 2 && (
            <path
              d={toPath(trainPts)}
              fill="none"
              stroke={isLight ? '#0F172A' : '#F1F5F9'}
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          )}
          {unseenPct > 0 && unseenPts.length >= 2 && (
            <path
              d={toPath(unseenPts)}
              fill="none"
              stroke="#38BDF8"
              strokeWidth="1.8"
              strokeDasharray="4 3"
              strokeLinejoin="round"
            />
          )}
          {/* Glowing Vertical Split Laser */}
          <line
            x1={splitX}
            y1={0}
            x2={splitX}
            y2={height}
            stroke="#38BDF8"
            strokeWidth="2"
            opacity="0.92"
          />
          <circle
            cx={splitX}
            cy={height / 2}
            r="9"
            fill="#0F172A"
            stroke="#38BDF8"
            strokeWidth="2"
          />
          <text
            x={splitX}
            y={height / 2 + 3.5}
            textAnchor="middle"
            fill="#E0F2FE"
            fontSize="9"
            fontWeight="700"
          >
            ↔
          </text>
        </svg>
      </div>

      {/* Date Axis + Accessible Range Input */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 10,
          color: isLight ? '#64748B' : '#94A3B8',
        }}
      >
        <span>{formatShortMonthYear(startMs)}</span>
        {unseenPct > 0 && (
          <span style={{ color: '#38BDF8', fontWeight: 600 }}>
            Split: {formatShortMonthYear(splitMs)}
          </span>
        )}
        <span>{formatShortMonthYear(endMs)}</span>
      </div>

      <input
        type="range"
        data-testid="quant-unseen-range-input"
        aria-label="Unseen out-of-sample percentage"
        min={0}
        max={50}
        step={1}
        value={unseenPct}
        onChange={(e) => onChangeUnseenPct(Number(e.target.value))}
        style={{ width: '100%', accentColor: '#38BDF8', cursor: 'pointer' }}
      />
    </div>
  );
};

/**
 * Quant 2.0 Iconic 4-Pillar Glowing Pass-Gate Gauntlet Visualizer:
 * Displays real strategy equity trajectories shooting left-to-right across 4 glowing laser pillars
 * (Runs | Gate 2 e.g. PF >= 1.5 | Gate 3 e.g. DD <= 20% | Never seen Unseen OOS %).
 */
export const QuantGauntletVisualizer: React.FC<{
  attempts: readonly QuantGauntletAttempt[];
  latestAttempt: QuantGauntletAttempt | null;
  testedCount: number;
  totalPlanned: number;
  passedCount: number;
  failedCount: number;
  elapsedMs: number;
  unseenPct: number;
  gates: [QuantCriterionGate, QuantCriterionGate];
  isRunning: boolean;
  aborted?: boolean;
}> = ({
  attempts,
  latestAttempt,
  testedCount,
  totalPlanned,
  passedCount,
  failedCount,
  elapsedMs,
  unseenPct,
  gates,
  isRunning,
  aborted = false,
}) => {
  const width = 370;
  const height = 186;
  const originX = 16;
  const originY = 112;
  const pillarXs = [92, 174, 256, 338];
  const pillarTop = 44;
  const pillarBot = 172;
  const bandH = pillarBot - pillarTop - 16;

  // Determine which pillar just flashed red (failed) or emerald (passed)
  const activeFailGate = latestAttempt?.failedAtGate ?? null;
  const activePassedAll = Boolean(latestAttempt?.passedAll);

  const visibleAttempts = attempts.slice(-18);
  const progressPct = totalPlanned > 0 ? Math.min(100, Math.round((testedCount / totalPlanned) * 100)) : 0;

  return (
    <div
      data-testid="quant-gauntlet-visualizer"
      style={{
        borderRadius: 12,
        background: 'radial-gradient(ellipse at 50% 0%, #101624 0%, #090C12 68%, #07090E 100%)',
        border: '1px solid #1C2333',
        padding: '10px 10px 8px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        overflow: 'hidden',
      }}
    >
      {/* Top HUD: Attempts | Time + Cyan Progress | Failed | Passed */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '64px 1fr 56px 56px',
          alignItems: 'center',
          gap: 6,
          padding: '0 2px',
        }}
      >
        <div>
          <div style={{ fontSize: 9, color: '#64748B', fontWeight: 600 }}>Attempts</div>
          <div data-testid="quant-hud-attempts" style={{ fontSize: 16, fontWeight: 800, color: '#F8FAFC', lineHeight: 1.1 }}>
            {testedCount}
          </div>
        </div>

        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: 9, color: '#64748B', fontWeight: 600 }}>
            {isRunning ? 'Loop Running' : 'Loop Time'}
          </div>
          <div style={{ fontSize: 13.5, fontWeight: 800, color: '#E2E8F0', lineHeight: 1.15 }}>
            {formatDurationCompact(elapsedMs)}
          </div>
          <div
            style={{
              marginTop: 3,
              height: 3,
              borderRadius: 99,
              backgroundColor: 'rgba(148, 163, 184, 0.16)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${isRunning ? Math.max(6, progressPct) : aborted ? Math.max(4, progressPct) : 100}%`,
                background: aborted
                  ? 'linear-gradient(90deg, #F59E0B, #FB7185)'
                  : 'linear-gradient(90deg, #38BDF8, #10B981)',
                boxShadow: '0 0 8px rgba(56, 189, 248, 0.8)',
                transition: 'width 120ms linear',
              }}
            />
          </div>
        </div>

        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 9, color: '#64748B', fontWeight: 600 }}>Failed</div>
          <div data-testid="quant-hud-failed" style={{ fontSize: 16, fontWeight: 800, color: '#F43F5E', lineHeight: 1.1 }}>
            {failedCount}
          </div>
        </div>

        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 9, color: '#64748B', fontWeight: 600 }}>Passed</div>
          <div data-testid="quant-hud-passed" style={{ fontSize: 16, fontWeight: 800, color: '#10B981', lineHeight: 1.1 }}>
            {passedCount}
          </div>
        </div>
      </div>

      {/* 4-Pillar Luminous Gauntlet SVG */}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 186, display: 'block' }}
      >
        <defs>
          <filter id="qg-glow-red" x="-60%" y="-20%" width="220%" height="140%">
            <feGaussianBlur stdDeviation="5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <filter id="qg-glow-cyan" x="-60%" y="-20%" width="220%" height="140%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Subtle floor horizon line */}
        <line
          x1="8"
          y1={pillarBot}
          x2={width - 8}
          y2={pillarBot}
          stroke="rgba(148, 163, 184, 0.12)"
          strokeWidth="1"
        />

        {/* Gate Labels above the 4 Pillars */}
        {[
          { x: pillarXs[0], title: 'Runs', sub: 'Backtests run', cyan: false },
          { x: pillarXs[1], title: formatGateHeadline(gates[0]), sub: gates[0].sublabel, cyan: false },
          { x: pillarXs[2], title: formatGateHeadline(gates[1]), sub: gates[1].sublabel, cyan: false },
          {
            x: pillarXs[3],
            title: 'Never seen',
            sub: unseenPct > 0 ? `Unseen ${unseenPct}%` : 'Full check',
            cyan: true,
          },
        ].map((g, idx) => (
          <g key={idx}>
            <text
              x={g.x}
              y="18"
              textAnchor="middle"
              fill={g.cyan ? '#38BDF8' : '#F1F5F9'}
              fontSize="10.5"
              fontWeight="800"
            >
              {g.title}
            </text>
            <text
              x={g.x}
              y="30"
              textAnchor="middle"
              fill={g.cyan ? '#7DD3FC' : '#64748B'}
              fontSize="8"
              fontWeight="600"
            >
              {g.sub}
            </text>
          </g>
        ))}

        {/* The 4 Vertical Laser Pillars */}
        {pillarXs.map((px, idx) => {
          const gateNum = (idx + 1) as 1 | 2 | 3 | 4;
          const isRedFlash = activeFailGate === gateNum;
          const isGreenFlash = activePassedAll && gateNum === 4;
          const isCyanPillar = gateNum === 4;
          const strokeCol = isRedFlash
            ? '#FB7185'
            : isGreenFlash
              ? '#34D399'
              : isCyanPillar
                ? '#38BDF8'
                : '#CBD5E1';
          const haloCol = isRedFlash
            ? 'rgba(244, 63, 94, 0.32)'
            : isGreenFlash
              ? 'rgba(16, 185, 129, 0.34)'
              : isCyanPillar
                ? 'rgba(56, 189, 248, 0.22)'
                : 'rgba(226, 232, 240, 0.14)';

          return (
            <g key={px}>
              <rect
                x={px - 6}
                y={pillarTop}
                width={12}
                height={pillarBot - pillarTop}
                rx={6}
                fill={haloCol}
                filter={isRedFlash ? 'url(#qg-glow-red)' : 'url(#qg-glow-cyan)'}
              />
              <line
                x1={px}
                y1={pillarTop}
                x2={px}
                y2={pillarBot}
                stroke={strokeCol}
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <line x1={px - 5} y1={pillarTop} x2={px + 5} y2={pillarTop} stroke={strokeCol} strokeWidth="1.6" />
              <line x1={px - 5} y1={pillarBot} x2={px + 5} y2={pillarBot} stroke={strokeCol} strokeWidth="1.6" />
            </g>
          );
        })}

        {/* Strategy Equity Streams Shooting Left -> Right Across Pillars */}
        {visibleAttempts.map((att, idx) => {
          const isLatest = idx === visibleAttempts.length - 1;
          const stopX = att.passedAll
            ? width - 10
            : pillarXs[Math.max(0, Math.min(3, (att.failedAtGate ?? 1) - 1))];
          const pathVals = att.normalizedPath.length >= 2 ? att.normalizedPath : [0.5, 0.45];
          const pts = pathVals.map((normY, pIdx) => {
            const frac = pIdx / Math.max(1, pathVals.length - 1);
            const x = originX + frac * (stopX - originX);
            const y =
              pIdx === 0
                ? originY
                : pillarTop + 8 + (1 - normY) * bandH;
            return { x, y };
          });
          const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
          const endPt = pts[pts.length - 1];
          const ageFade = 0.24 + ((idx + 1) / visibleAttempts.length) * 0.72;
          const strokeColor = att.passedAll
            ? '#10B981'
            : isLatest
              ? '#FB7185'
              : '#E11D48';

          return (
            <g key={`${att.attemptNumber}-${att.id}`} opacity={att.passedAll ? 0.95 : ageFade}>
              <path
                d={d}
                fill="none"
                stroke={strokeColor}
                strokeWidth={att.passedAll || isLatest ? 1.85 : 1.05}
                strokeLinejoin="round"
              />
              {(isLatest || att.passedAll) && (
                <circle
                  cx={endPt.x}
                  cy={endPt.y}
                  r={att.passedAll ? 3.5 : 3}
                  fill={att.passedAll ? '#34D399' : '#FDA4AF'}
                />
              )}
              {/* Callout badge on latest failed stream (clamped cleanly inside left/right bounds) */}
              {isLatest && !att.passedAll && att.failTag && (
                <g transform={`translate(${Math.max(72, Math.min(width - 4, stopX - 4))}, ${Math.max(pillarTop + 12, Math.min(pillarBot - 14, endPt.y - 6))})`}>
                  <rect
                    x={-68}
                    y={-9}
                    width={66}
                    height={15}
                    rx={4}
                    fill="rgba(127, 29, 29, 0.9)"
                    stroke="rgba(251, 113, 133, 0.55)"
                    strokeWidth="0.8"
                  />
                  <text
                    x={-35}
                    y={1.5}
                    textAnchor="middle"
                    fill="#FFE4E6"
                    fontSize="7.8"
                    fontWeight="700"
                  >
                    {att.failTag.slice(0, 14)}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {/* Emitter Origin Pulse */}
        <circle cx={originX} cy={originY} r="5.5" fill="rgba(226, 232, 240, 0.25)" />
        <circle cx={originX} cy={originY} r="2.8" fill="#F8FAFC" />
      </svg>
    </div>
  );
};

/**
 * Quant 2.0 "Score by attempt" scatter visualization (from the Strategies | Score by attempt toggle)
 */
export const ScoreByAttemptChart: React.FC<{
  attempts: readonly QuantGauntletAttempt[];
  isLight: boolean;
}> = ({ attempts, isLight }) => {
  if (attempts.length === 0) return null;
  const width = 340;
  const height = 112;
  const padL = 24;
  const padR = 10;
  const padT = 10;
  const padB = 18;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  return (
    <div
      data-testid="quant-score-by-attempt"
      style={{
        borderRadius: 10,
        border: `1px solid ${isLight ? '#CBD5E1' : '#181D29'}`,
        backgroundColor: isLight ? '#F8FAFC' : '#090C12',
        padding: '8px 8px 6px',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 10.5,
          color: isLight ? '#475569' : '#94A3B8',
          marginBottom: 4,
          padding: '0 2px',
        }}
      >
        <span style={{ fontWeight: 700, color: isLight ? '#0F172A' : '#E2E8F0' }}>
          Score by Attempt (0–100)
        </span>
        <span>
          <span style={{ color: '#10B981', fontWeight: 700 }}>● Passed</span>{' '}
          <span style={{ color: '#F43F5E', fontWeight: 700 }}>● Failed</span>
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 112, display: 'block' }}>
        {[0, 50, 75, 100].map((v) => {
          const y = padT + innerH - (v / 100) * innerH;
          return (
            <g key={v}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke={v === 75 ? 'rgba(16, 185, 129, 0.35)' : 'rgba(148, 163, 184, 0.12)'}
                strokeDasharray={v === 75 ? '3 3' : undefined}
              />
              <text x={padL - 4} y={y + 3} textAnchor="end" fontSize="8" fill="#64748B">
                {v}
              </text>
            </g>
          );
        })}

        {attempts.map((a, idx) => {
          const x = padL + (idx / Math.max(1, attempts.length - 1)) * innerW;
          const y = padT + innerH - (Math.max(0, Math.min(100, a.score0to100)) / 100) * innerH;
          return (
            <circle
              key={`${a.attemptNumber}-${a.id}`}
              cx={x}
              cy={y}
              r={a.passedAll ? 4 : 2.6}
              fill={a.passedAll ? '#10B981' : '#F43F5E'}
              opacity={a.passedAll ? 0.95 : 0.6}
            >
              <title>
                {`#${a.attemptNumber} ${a.name}: Score ${a.score0to100} (${a.passedAll ? 'Passed' : a.failTag || 'Failed'})`}
              </title>
            </circle>
          );
        })}

        <text x={padL} y={height - 3} fontSize="8" fill="#64748B">
          #1
        </text>
        <text x={width - padR} y={height - 3} textAnchor="end" fontSize="8" fill="#64748B">
          #{attempts.length}
        </text>
      </svg>
    </div>
  );
};
