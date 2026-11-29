import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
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

interface BarStatColumn {
  timeMs: number;
  x: number;
  delta: number;
  deltaPct: number;
  maxDelta: number;
  minDelta: number;
  cumDelta: number;
  volume: number;
  trades: number;
  pace: number;
  hasRealFootprint: boolean;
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
  const [rowHeight, setRowHeight] = useState<number>(loadInitialRowHeight);
  const dragResizeRef = useRef<{ startY: number; startRowHeight: number } | null>(null);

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
      // Distribute vertical drag delta evenly across the 5 metric rows
      applyRowHeight(dragResizeRef.current.startRowHeight + dy / 5);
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

  const columns = useMemo<BarStatColumn[]>(() => {
    void svgTick;
    const ctrl = controllerRef.current;
    if (!active || !ctrl || candles.length === 0 || plotWidth <= 0) return [];

    // Estimate rolling median volume for Pace multiplier
    const recentVols = candles
      .slice(-40)
      .map((c) => Math.max(0, c.volume || 0))
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const medianVol = recentVols.length > 0 ? recentVols[Math.floor(recentVols.length / 2)] : 1;

    const raw: BarStatColumn[] = [];
    let cumDelta = 0;

    for (const c of candles) {
      const timeSec = Math.floor(c.openTimeMs / 1000);
      const x = ctrl.timeToCoordinate(timeSec as any);
      const fp = footprintCandlesMapRef.current.get(c.openTimeMs);
      const vol = fp ? fp.totalVolume : Math.max(0, c.volume || 0);

      let delta = 0;
      let maxDelta = 0;
      let minDelta = 0;
      let trades = (c as CanonicalCandle & { tradeCount?: number }).tradeCount ?? 0;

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
        trades = fp.tradeCount || trades;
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
      }

      cumDelta += delta;
      if (x === null || !Number.isFinite(x) || x < plotLeft - 24 || x > plotLeft + plotWidth + 24) {
        continue;
      }

      const deltaPct = vol > 0 ? (delta / vol) * 100 : 0;
      const pace = medianVol > 0 ? vol / medianVol : 0;
      raw.push({
        timeMs: c.openTimeMs,
        x,
        delta,
        deltaPct,
        maxDelta,
        minDelta,
        cumDelta,
        volume: vol,
        trades,
        pace,
        hasRealFootprint: Boolean(fp),
      });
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
  }, [active, candles, controllerRef, footprintCandlesMapRef, labelWidth, plotLeft, plotWidth, rowHeight, svgTick]);

  if (!active) return null;

  const bg = isDark ? '#0B0E14' : '#F8FAFC';
  const border = isDark ? 'rgba(255,255,255,0.1)' : '#E2E8F0';
  const text = isDark ? '#E1E3E6' : '#0F172A';
  const subText = isDark ? '#848E9C' : '#64748B';

  const maxAbsDelta = columns.reduce((m, c) => Math.max(m, Math.abs(c.delta)), 1);

  const rows: Array<{
    key: string;
    label: string;
    render: (col: BarStatColumn) => { text: string; color: string; bg?: string };
  }> = [
    {
      key: 'delta',
      label: 'Delta',
      render: (c) => {
        const intensity = Math.min(0.32, (Math.abs(c.delta) / maxAbsDelta) * 0.3);
        return {
          text: compactNum(c.delta, true),
          color: c.delta >= 0 ? '#089981' : '#F23645',
          bg: c.delta >= 0 ? `rgba(8, 153, 129, ${intensity.toFixed(2)})` : `rgba(242, 54, 69, ${intensity.toFixed(2)})`,
        };
      },
    },
    {
      key: 'deltaPct',
      label: 'Delta %',
      render: (c) => ({
        text: `${c.deltaPct >= 0 ? '+' : ''}${c.deltaPct.toFixed(0)}%`,
        color: c.deltaPct >= 0 ? '#10B981' : '#FB7185',
      }),
    },
    {
      key: 'maxMin',
      label: 'Max / Min Δ',
      render: (c) => ({
        text: `${compactNum(c.maxDelta, true)}/${compactNum(c.minDelta, true)}`,
        color: text,
      }),
    },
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
      render: (c) => ({
        text: `${compactNum(c.volume)} · ${c.pace.toFixed(1)}x`,
        color: c.pace >= 2 ? '#FACC15' : subText,
      }),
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
          dragResizeRef.current = { startY: e.clientY, startRowHeight: rowHeight };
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
        <span>BAR STATISTICS MATRIX (Δ / Δ% / MAX-MIN / CVD / PACE)</span>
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
