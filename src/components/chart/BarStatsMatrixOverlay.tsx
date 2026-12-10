import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { computeBarCotHighLow } from '../../chart-engine/footprint';
import { useAppStore } from '../../store/useAppStore';
import type { AppThemeId, CanonicalCandle, FootprintCandle } from '../../types/market';

const BAR_STATS_ROW_HEIGHT_STORAGE_KEY = 'insiderview_bar_stats_row_height';

const SIZE_PRESETS: ReadonlyArray<{ id: 'S' | 'M' | 'L' | 'XL'; rowHeight: number; title: string }> = [
  { id: 'S', rowHeight: 18, title: 'Compact height (18px/row)' },
  { id: 'M', rowHeight: 24, title: 'Medium height (24px/row)' },
  { id: 'L', rowHeight: 32, title: 'Large height (32px/row)' },
  { id: 'XL', rowHeight: 40, title: 'Extra large height (40px/row)' },
];

function loadInitialRowHeight(): number {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = Number(window.localStorage.getItem(BAR_STATS_ROW_HEIGHT_STORAGE_KEY));
      if (Number.isFinite(raw) && raw >= 16 && raw <= 48) {
        return Math.round(raw);
      }
    }
  } catch {}
  return 18;
}

interface BarStatsMatrixOverlayProps {
  active: boolean;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  candles: CanonicalCandle[];
  footprintCandlesMapRef: React.MutableRefObject<Map<number, FootprintCandle>>;
  hoveredTimeMs: number | null;
  plotLeft: number;
  plotWidth: number;
  svgTick: number;
  appTheme: AppThemeId;
  onClose: () => void;
}

interface PrecomputedBarStat {
  timeMs: number;
  timeSec: number;
  delta: number;
  deltaPct: number;
  maxDelta: number;
  minDelta: number;
  cotHigh: number;
  cotLow: number;
  cumDelta: number;
  volume: number;
  trades: number;
  pace: number;
  hasRealFootprint: boolean;
}

interface BarStatColumn extends PrecomputedBarStat {
  x: number;
}

function compactNum(val: number, signed = false): string {
  if (!Number.isFinite(val)) return '--';
  const sign = signed ? (val > 0 ? '+' : val < 0 ? '-' : '') : val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  if (abs >= 100) return `${sign}${Math.round(abs)}`;
  if (abs >= 1) return `${sign}${abs.toFixed(1)}`;
  return `${sign}${abs.toFixed(2)}`;
}

/**
 * ATAS-style Bar Statistics Matrix docked beneath the chart plot,
 * aligned horizontally to visible candle timestamps.
 */
export const BarStatsMatrixOverlay: React.FC<BarStatsMatrixOverlayProps> = ({
  active,
  controllerRef,
  candles,
  footprintCandlesMapRef,
  hoveredTimeMs,
  plotLeft,
  plotWidth,
  svgTick,
  appTheme,
  onClose,
}) => {
  const isDark = appTheme !== 'light';
  const showBarCotHighLow = useAppStore((s) => s.footprintSettings.showBarCotHighLow !== false);
  const [rowHeight, setRowHeight] = useState<number>(loadInitialRowHeight);
  const dragResizeRef = useRef<{ startY: number; startRowHeight: number; rowCount: number } | null>(null);

  const applyRowHeight = (nextHeight: number) => {
    const clamped = Math.max(16, Math.min(48, Math.round(nextHeight)));
    setRowHeight(clamped);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(BAR_STATS_ROW_HEIGHT_STORAGE_KEY, String(clamped));
      }
    } catch {}
  };

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!dragResizeRef.current) return;
      const dy = dragResizeRef.current.startY - e.clientY;
      // Distribute vertical drag delta evenly across the active visible metric rows
      applyRowHeight(dragResizeRef.current.startRowHeight + dy / Math.max(1, dragResizeRef.current.rowCount));
    };
    const handleMouseUp = () => {
      dragResizeRef.current = null;
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const labelWidth = rowHeight >= 30 ? 92 : 76;
  const cellFontSize = Math.min(13, Math.max(9, Math.round(rowHeight * 0.44)));
  const labelFontSize = Math.min(11.5, Math.max(9.5, Math.round(rowHeight * 0.4)));

  // Precompute bar statistics once when candles/footprint change (0ms on pan/zoom frames!)
  const precomputedStats = useMemo<PrecomputedBarStat[]>(() => {
    if (!active || candles.length === 0) return [];

    const n = candles.length;
    const out: PrecomputedBarStat[] = new Array(n);
    const sortedWindow: number[] = [];
    const binaryInsert = (val: number) => {
      let lo = 0;
      let hi = sortedWindow.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sortedWindow[mid] < val) lo = mid + 1;
        else hi = mid;
      }
      sortedWindow.splice(lo, 0, val);
    };
    const binaryRemove = (val: number) => {
      let lo = 0;
      let hi = sortedWindow.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (sortedWindow[mid] < val) lo = mid + 1;
        else if (sortedWindow[mid] > val) hi = mid - 1;
        else {
          sortedWindow.splice(mid, 1);
          return;
        }
      }
    };

    const PACE_LOOKBACK = 20;
    let cumDelta = 0;

    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const timeSec = Math.floor(c.openTimeMs / 1000);
      const fp = footprintCandlesMapRef.current.get(c.openTimeMs);
      const vol = fp ? fp.totalVolume : Math.max(0, Number.isFinite(c.volume) ? c.volume : 0);

      if (vol > 0) binaryInsert(vol);
      if (i > PACE_LOOKBACK) {
        const oldFp = footprintCandlesMapRef.current.get(candles[i - PACE_LOOKBACK - 1].openTimeMs);
        const oldVol = oldFp
          ? oldFp.totalVolume
          : Math.max(0, Number.isFinite(candles[i - PACE_LOOKBACK - 1].volume) ? candles[i - PACE_LOOKBACK - 1].volume : 0);
        if (oldVol > 0) binaryRemove(oldVol);
      }
      const wLen = sortedWindow.length;
      const medianVol =
        wLen === 0
          ? 1
          : wLen % 2 === 1
            ? sortedWindow[wLen >>> 1]
            : (sortedWindow[(wLen >>> 1) - 1] + sortedWindow[wLen >>> 1]) * 0.5;

      let delta = 0;
      let maxDelta = 0;
      let minDelta = 0;
      let cotHigh = 0;
      let cotLow = 0;
      let trades = (c as CanonicalCandle & { tradeCount?: number }).tradeCount ?? 0;
      const cBuy = typeof c.buyVolume === 'number' && Number.isFinite(c.buyVolume) ? c.buyVolume : 0;
      const cSell = typeof c.sellVolume === 'number' && Number.isFinite(c.sellVolume) ? c.sellVolume : 0;
      const hasCandleSplit = cBuy + cSell > 0;

      if (fp) {
        delta = fp.candleDelta;
        let run = 0;
        for (const cl of fp.levels) {
          run += cl.askVolume - cl.bidVolume;
          if (run > maxDelta) maxDelta = run;
          if (run < minDelta) minDelta = run;
        }
        maxDelta = Math.max(maxDelta, delta, 0);
        minDelta = Math.min(minDelta, delta, 0);
        const cot = computeBarCotHighLow(fp.levels, c.high, c.low);
        cotHigh = cot.cotHigh;
        cotLow = cot.cotLow;
        trades = fp.tradeCount || trades;
      } else if (hasCandleSplit) {
        delta = cBuy - cSell;
        const range = c.high - c.low;
        const upWickFrac = range > 1e-12 ? Math.max(0, c.high - Math.max(c.open, c.close)) / range : 0;
        const dnWickFrac = range > 1e-12 ? Math.max(0, Math.min(c.open, c.close) - c.low) / range : 0;
        maxDelta = Math.max(0, delta, delta + vol * upWickFrac * 0.35);
        minDelta = Math.min(0, delta, delta - vol * dnWickFrac * 0.35);
        cotHigh = delta * 0.55;
        cotLow = delta - cotHigh;
      } else {
        const range = c.high - c.low;
        const factor =
          range > 1e-12
            ? Math.max(-1, Math.min(1, ((c.close - c.open) / range) * 0.8 + ((2 * c.close - c.high - c.low) / range) * 0.2))
            : c.close >= c.open
              ? 0.4
              : -0.4;
        delta = vol * factor;
        maxDelta = Math.max(0, delta, (c.high - c.open) > 0 && range > 0 ? vol * 0.45 : 0);
        minDelta = Math.min(0, delta, (c.open - c.low) > 0 && range > 0 ? -vol * 0.45 : 0);
        cotHigh = delta * 0.55;
        cotLow = delta - cotHigh;
      }

      cumDelta += delta;
      const deltaPct = vol > 0 ? (delta / vol) * 100 : 0;
      const pace = medianVol > 0 ? vol / medianVol : 0;

      out[i] = {
        timeMs: c.openTimeMs,
        timeSec,
        delta,
        deltaPct,
        maxDelta,
        minDelta,
        cotHigh,
        cotLow,
        cumDelta,
        volume: vol,
        trades,
        pace,
        hasRealFootprint: Boolean(fp) || hasCandleSplit,
      };
    }
    return out;
  }, [active, candles, footprintCandlesMapRef]);

  const columns = useMemo<BarStatColumn[]>(() => {
    void svgTick;
    const ctrl = controllerRef.current;
    if (!active || !ctrl || precomputedStats.length === 0 || plotWidth <= 0) return [];

    // Viewport culling: only call timeToCoordinate on visible logical bars (~30-120 bars instead of 43,200)
    const visRange =
      typeof ctrl.getVisibleLogicalRange === 'function' ? ctrl.getVisibleLogicalRange() : null;
    let startIdx = 0;
    let endIdx = precomputedStats.length - 1;
    if (visRange && Number.isFinite(visRange.from) && Number.isFinite(visRange.to)) {
      startIdx = Math.max(0, Math.floor(visRange.from) - 4);
      endIdx = Math.min(precomputedStats.length - 1, Math.ceil(visRange.to) + 4);
    }

    const raw: BarStatColumn[] = [];
    for (let i = startIdx; i <= endIdx; i++) {
      const st = precomputedStats[i];
      const rawX = ctrl.timeToCoordinate(st.timeSec as any);
      if (rawX === null || !Number.isFinite(rawX)) {
        continue;
      }
      const x = plotLeft + rawX;
      if (x < plotLeft - 24 || x > plotLeft + plotWidth + 24) {
        continue;
      }
      raw.push({ ...st, x });
    }

    // Thin dense columns so wide labels (+577/-74, 1.2K · 1.5x) never overlap (~64px spacing)
    const minLeftX = Math.max(plotLeft, labelWidth + 2) + 29;
    const maxRightX = plotLeft + plotWidth - 29;
    if (raw.length <= 1) return raw.filter((c) => c.x >= minLeftX && c.x <= maxRightX);
    const minSpacing = rowHeight >= 30 ? 70 : 64;
    const spaced: BarStatColumn[] = [];
    let lastX = -Infinity;
    for (const col of raw) {
      if (col.x < minLeftX || col.x > maxRightX) continue;
      if (col.x - lastX >= minSpacing) {
        spaced.push(col);
        lastX = col.x;
      }
    }
    return spaced;
  }, [active, precomputedStats, controllerRef, labelWidth, plotLeft, plotWidth, rowHeight, svgTick]);

  if (!active) return null;

  const bg = isDark ? '#131722' : '#F8FAFC';
  const border = isDark ? 'rgba(255,255,255,0.08)' : '#E2E8F0';
  const text = isDark ? '#D1D4DC' : '#0F172A';
  const subText = isDark ? '#8C92A4' : '#64748B';

  const maxAbsDelta = columns.reduce((m, c) => Math.max(m, Math.abs(c.delta)), 1);
  const maxVol = columns.reduce((m, c) => Math.max(m, c.volume), 1);

  const rows: Array<{
    key: string;
    label: string;
    render: (col: BarStatColumn) => { text: string; color: string; bg?: string };
  }> = [
    {
      key: 'delta',
      label: 'Delta',
      render: (c) => {
        const dNorm = Math.min(1, Math.abs(c.delta) / maxAbsDelta);
        let deltaBg = isDark ? '#242936' : '#e2e8f0';
        let deltaFg = isDark ? '#b8c0cc' : '#334155';
        if (dNorm >= 0.16) {
          if (c.delta >= 0) {
            if (dNorm >= 0.52) {
              deltaBg = isDark ? '#2aa3ff' : '#0ea5e9';
              deltaFg = isDark ? '#090d16' : '#ffffff';
            } else {
              deltaBg = isDark ? '#1b4970' : '#bae6fd';
              deltaFg = isDark ? '#cfe8ff' : '#0c4a6e';
            }
          } else if (dNorm >= 0.52) {
            deltaBg = '#e11d48';
            deltaFg = isDark ? '#0b0e14' : '#ffffff';
          } else {
            deltaBg = isDark ? '#7f1d32' : '#fecdd3';
            deltaFg = isDark ? '#fecdd3' : '#881337';
          }
        }
        return {
          text: compactNum(c.delta, true),
          color: deltaFg,
          bg: deltaBg,
        };
      },
    },
    {
      key: 'deltaPct',
      label: 'Delta %',
      render: (c) => {
        const pct = Number.isFinite(c.deltaPct) ? c.deltaPct : 0;
        return {
          text: `${pct >= 0 ? '+' : ''}${pct.toFixed(0)}%`,
          color: pct >= 0 ? '#089981' : '#F23645',
          bg: pct >= 0 ? 'rgba(8, 153, 129, 0.14)' : 'rgba(242, 54, 69, 0.14)',
        };
      },
    },
    {
      key: 'maxMin',
      label: 'Max / Min Δ',
      render: (c) => ({
        text: `${compactNum(c.maxDelta, true)}/${compactNum(c.minDelta, true)}`,
        color: text,
        bg: isDark ? '#1c212e' : '#f1f5f9',
      }),
    },
    ...(showBarCotHighLow
      ? [
          {
            key: 'cot',
            label: 'COT Hi/Lo',
            render: (c: BarStatColumn) => ({
              text: `${compactNum(c.cotHigh, true)}/${compactNum(c.cotLow, true)}`,
              color: c.cotHigh >= 0 && c.cotLow >= 0 ? '#089981' : c.cotHigh < 0 && c.cotLow < 0 ? '#F23645' : text,
              bg: isDark ? 'rgba(99, 102, 241, 0.10)' : 'rgba(99, 102, 241, 0.08)',
            }),
          },
        ]
      : []),
    {
      key: 'cvd',
      label: 'Cum Δ',
      render: (c) => ({
        text: compactNum(c.cumDelta, true),
        color: c.cumDelta >= 0 ? '#38BDF8' : '#F59E0B',
      }),
    },
    {
      key: 'volume',
      label: 'Vol · Pace',
      render: (c) => {
        const pace = Number.isFinite(c.pace) ? c.pace : 0;
        const vNorm = Math.min(1, c.volume / maxVol);
        const lum = isDark ? Math.round(32 + vNorm * 210) : Math.round(248 - vNorm * 190);
        const volBg = isDark
          ? `rgb(${lum}, ${lum}, ${Math.min(255, lum + 2)})`
          : `rgb(${lum}, ${Math.round(lum + 3)}, ${Math.round(lum + 10)})`;
        const volFg = isDark ? (lum > 138 ? '#090d16' : '#aeb6c4') : lum < 140 ? '#ffffff' : '#1e293b';
        return {
          text: `${compactNum(c.volume)} · ${pace.toFixed(1)}x`,
          color: volFg,
          bg: volBg,
        };
      },
    },
  ];

  return (
    <div
      data-testid="bar-stats-matrix-overlay"
      style={{
        position: 'relative',
        width: '100%',
        borderTop: `1px solid ${border}`,
        borderBottom: `1px solid ${border}`,
        background: bg,
        overflow: 'hidden',
        userSelect: 'none',
        flexShrink: 0,
      }}
    >
      {/* Top vertical drag-resize handle */}
      <div
        data-testid="bar-stats-resize-handle"
        title="Drag up or down to resize Bar Statistics height"
        onMouseDown={(e) => {
          e.preventDefault();
          dragResizeRef.current = { startY: e.clientY, startRowHeight: rowHeight, rowCount: rows.length };
        }}
        style={{
          height: 5,
          width: '100%',
          cursor: 'ns-resize',
          background: 'transparent',
        }}
      />

      {/* Left Header + Vertical Size Controls + Close */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '2px 8px 4px',
          borderBottom: `1px solid ${border}`,
          fontSize: 10,
          fontWeight: 700,
          color: subText,
          gap: 8,
        }}
      >
        <span>BAR STATISTICS MATRIX (Δ / Δ% / MAX-MIN / COT / CVD / PACE)</span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span style={{ fontSize: 9.5, opacity: 0.75, marginRight: 2 }}>Height:</span>
          {SIZE_PRESETS.map((preset) => {
            const isActive = Math.abs(rowHeight - preset.rowHeight) <= 2;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`bar-stats-size-${preset.id}`}
                title={preset.title}
                onClick={() => applyRowHeight(preset.rowHeight)}
                style={{
                  border: `1px solid ${isActive ? '#2962FF' : border}`,
                  background: isActive ? '#2962FF' : 'transparent',
                  color: isActive ? '#FFFFFF' : subText,
                  borderRadius: 3,
                  padding: '1px 5px',
                  fontSize: 9.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  lineHeight: '13px',
                }}
              >
                {preset.id}
              </button>
            );
          })}
          <button
            type="button"
            data-testid="bar-stats-height-dec"
            title="Decrease vertical height"
            onClick={() => applyRowHeight(rowHeight - 4)}
            style={{
              border: `1px solid ${border}`,
              background: 'transparent',
              color: subText,
              borderRadius: 3,
              padding: '0px 5px',
              fontSize: 10,
              fontWeight: 700,
              cursor: 'pointer',
              lineHeight: '14px',
            }}
          >
            −
          </button>
          <button
            type="button"
            data-testid="bar-stats-height-inc"
            title="Increase vertical height"
            onClick={() => applyRowHeight(rowHeight + 4)}
            style={{
              border: `1px solid ${border}`,
              background: 'transparent',
              color: subText,
              borderRadius: 3,
              padding: '0px 5px',
              fontSize: 10,
              fontWeight: 700,
              cursor: 'pointer',
              lineHeight: '14px',
            }}
          >
            +
          </button>
          <button
            type="button"
            data-testid="bar-stats-close-btn"
            aria-label="Close Bar Statistics Matrix"
            onClick={onClose}
            style={{
              border: 'none',
              background: 'transparent',
              color: subText,
              cursor: 'pointer',
              padding: 1,
              marginLeft: 4,
              display: 'inline-flex',
            }}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {rows.map((r) => (
        <div
          key={r.key}
          data-testid={`bar-stats-row-${r.key}`}
          style={{
            position: 'relative',
            height: rowHeight,
            borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.05)'}`,
            fontSize: labelFontSize,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <span
            style={{
              position: 'sticky',
              left: 0,
              zIndex: 3,
              display: 'inline-flex',
              alignItems: 'center',
              height: '100%',
              padding: '0 6px',
              background: isDark ? 'rgba(11, 14, 20, 0.92)' : 'rgba(248, 250, 252, 0.94)',
              color: subText,
              fontWeight: 600,
              minWidth: labelWidth,
              borderRight: `1px solid ${border}`,
            }}
          >
            {r.label}
          </span>

          {columns.map((col) => {
            const cell = r.render(col);
            const isHovered = hoveredTimeMs === col.timeMs;
            return (
              <span
                key={`${r.key}-${col.timeMs}`}
                style={{
                  position: 'absolute',
                  left: col.x - 29,
                  top: 0,
                  width: 58,
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: cell.color,
                  background: isHovered ? 'rgba(41, 98, 255, 0.22)' : cell.bg || 'transparent',
                  fontWeight: 600,
                  fontSize: cellFontSize,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                }}
                title={`${r.label}: ${cell.text} (${col.hasRealFootprint ? 'Footprint' : 'OHLCV Est.'})`}
              >
                {cell.text}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
};
