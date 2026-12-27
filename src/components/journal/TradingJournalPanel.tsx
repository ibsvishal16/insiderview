import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  CalendarDays,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Image as ImageIcon,
  Import,
  ListChecks,
  Maximize2,
  NotebookPen,
  Plus,
  Search,
  Star,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  buildJournalImportDedupeIndex,
  inferJournalCurrency,
  isLiveOrderInJournalIndex,
  isPaperTradeInJournalIndex,
} from '../../store/tradingHelpers';
import { captureActiveChartDataUrl } from '../../utils/chart-screenshot';
import type { JournalTradeEntry } from '../../types/market';

const NUMERIC_LITERAL_RE = /^-?\d+(?:\.\d+)?$/;
const CSV_FORMULA_PREFIX_RE = /^[\t\r\n ]*[=+\-@\t\r]/;

/**
 * RFC-4180 CSV cell encoder with OWASP spreadsheet formula-injection neutralization.
 * Prefixes dangerous leading formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`) with `'`
 * while preserving clean signed decimal numbers (`-125.50`).
 */
export function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const isSafeNumber = typeof value === 'number' && Number.isFinite(value);
  const isPlainNumericString = NUMERIC_LITERAL_RE.test(raw.trim());
  const neutralized =
    !isSafeNumber && !isPlainNumericString && CSV_FORMULA_PREFIX_RE.test(raw)
      ? `'${raw}`
      : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

const SETUP_TAGS = [
  'Breakout',
  'Pullback',
  'Reversal',
  'Scalp',
  'Swing',
  'VWAP Bounce',
  'Orderflow',
  'Options',
  'Live Execution',
  'Other',
];
const EMOTION_TAGS = ['Calm', 'Confident', 'Neutral', 'FOMO', 'Fear', 'Revenge'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

type PeriodScope = 'all' | 'year' | 'month' | 'week' | 'today';
type JournalSubTab = 'overview' | 'calendar' | 'trades';
type BarGranularity = 'weekly' | 'monthly' | 'daily';

interface JournalPalette {
  bg: string;
  panel: string;
  panelAlt: string;
  card: string;
  border: string;
  borderStrong: string;
  text: string;
  textSub: string;
  textMuted: string;
  gridLine: string;
  accent: string;
  green: string;
  red: string;
  amber: string;
}

function getJournalPalette(appTheme: string): JournalPalette {
  const isLight = appTheme === 'light';
  const isMidnight = appTheme === 'midnight';
  const isNebula = appTheme === 'nebula';
  return {
    bg: isLight ? '#F8FAFC' : isNebula ? '#060917' : isMidnight ? '#060A12' : '#090D16',
    panel: isLight ? '#FFFFFF' : isNebula ? '#090D1F' : isMidnight ? '#0B111E' : '#0D1322',
    panelAlt: isLight ? '#F1F5F9' : isNebula ? '#0C1229' : '#0B101D',
    card: isLight ? '#FFFFFF' : isNebula ? '#10162E' : isMidnight ? '#0D1424' : '#0F1627',
    border: isLight ? '#CBD5E1' : isNebula ? '#1B2342' : '#1E293B',
    borderStrong: isLight ? '#94A3B8' : isNebula ? '#28335C' : '#334155',
    text: isLight ? '#0F172A' : isNebula ? '#D9E2F5' : '#E2E8F0',
    textSub: isLight ? '#475569' : isNebula ? '#8B98BD' : '#94A3B8',
    textMuted: isLight ? '#64748B' : isNebula ? '#5D6A8F' : '#64748B',
    gridLine: isLight ? '#E2E8F0' : isNebula ? '#151C36' : '#172033',
    accent: isNebula ? '#7C5CFF' : '#0284C7',
    green: isNebula ? '#36D6B8' : '#10B981',
    red: isNebula ? '#F87185' : '#F43F5E',
    amber: '#FBBF24',
  };
}

function safeFinite(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function safeIsoFromSec(sec: unknown): string {
  const n = safeFinite(sec, 0);
  if (n <= 0) return '';
  const d = new Date(n * 1000);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

function formatDateTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  const d = new Date(sec * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function toDatetimeLocalValue(sec: number): string {
  const d = new Date((Number.isFinite(sec) ? sec : Math.floor(Date.now() / 1000)) * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatPriceCompact(p: number): string {
  if (!Number.isFinite(p)) return '0';
  if (p >= 1000) return p.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(2);
  return p.toFixed(4);
}

function resolveEntryCurrencyCode(entry?: { currency?: string; symbol?: string } | null): 'INR' | 'USD' {
  return inferJournalCurrency(entry?.symbol ?? '', entry?.currency);
}

function currencySymbolOf(code: string | undefined | null): '₹' | '$' {
  return String(code || '').toUpperCase() === 'INR' || code === '₹' ? '₹' : '$';
}

function formatSignedMoney(val: number, sym: '₹' | '$', digits = 2): string {
  const raw = Number.isFinite(val) ? val : 0;
  const safe = Math.abs(raw) < 1e-9 ? 0 : raw;
  const sign = safe < 0 ? '-' : '+';
  return `${sign}${sym}${Math.abs(safe).toFixed(digits)}`;
}

function formatPlainMoney(val: number, sym: '₹' | '$', digits = 0): string {
  const raw = Number.isFinite(val) ? val : 0;
  const safe = Math.abs(raw) < 1e-9 ? 0 : raw;
  return safe >= 0 ? `${sym}${safe.toFixed(digits)}` : `-${sym}${Math.abs(safe).toFixed(digits)}`;
}

function formatPnlShort(val: number, sym: '₹' | '$' = '$'): string {
  const raw = Number.isFinite(val) ? val : 0;
  const safe = Math.abs(raw) < 1e-9 ? 0 : raw;
  const abs = Math.abs(safe);
  const sign = safe < 0 ? '-' : '+';
  if (abs >= 1000) return `${sign}${sym}${(abs / 1000).toFixed(1)}K`;
  return `${sign}${sym}${abs.toFixed(0)}`;
}

function formatRMultiple(r: number | null | undefined): string {
  if (typeof r !== 'number' || !Number.isFinite(r)) return '—';
  return `${r >= 0 ? '+' : ''}${r.toFixed(2)}R`;
}

function getMondayKey(date: Date): { key: string; label: string } {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const label = d.toLocaleDateString('en-US', { month: 'short', day: '2-digit' });
  return { key, label };
}

const EquityCurveGraph: React.FC<{
  entries: JournalTradeEntry[];
  palette: JournalPalette;
  currencySym: '₹' | '$';
}> = ({ entries, palette, currencySym }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const series = useMemo(() => {
    const chrono = [...entries].sort((a, b) => safeFinite(a.exitTime) - safeFinite(b.exitTime));
    let cum = 0;
    let peak = 0;
    return chrono.map((t, idx) => {
      cum += safeFinite(t.netPnl);
      if (cum > peak) peak = cum;
      const dd = cum - peak;
      return { idx: idx + 1, trade: t, cum, dd };
    });
  }, [entries]);

  useEffect(() => {
    setHoverIdx(null);
  }, [series.length]);

  if (series.length === 0) {
    return (
      <div
        style={{
          height: 215,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 12,
          color: palette.textMuted,
          backgroundColor: palette.bg,
          borderRadius: 8,
          border: `1px solid ${palette.border}`,
        }}
      >
        Trades add karein (Manual, Paper, ya Live Import) — cumulative P&amp;L curve yahan plot hoga.
      </div>
    );
  }

  const W = 620;
  const H = 215;
  const padL = 58;
  const padR = 16;
  const padT = 18;
  const padB = 24;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  let minY = 0;
  let maxY = 0;
  for (let i = 0; i < series.length; i += 1) {
    const v = series[i].cum;
    if (v < minY) minY = v;
    if (v > maxY) maxY = v;
  }
  const span = Math.max(10, maxY - minY);
  minY -= span * 0.08;
  maxY += span * 0.08;
  const totalSpan = maxY - minY;

  const xFor = (i: number) =>
    series.length === 1 ? padL + innerW / 2 : padL + (i / (series.length - 1)) * innerW;
  const yFor = (v: number) => padT + ((maxY - v) / totalSpan) * innerH;
  const zeroY = yFor(0);

  const pts = series.map((s, i) => `${xFor(i).toFixed(1)},${yFor(s.cum).toFixed(1)}`).join(' ');
  const lastCum = series[series.length - 1].cum;
  const lineColor = lastCum >= 0 ? palette.green : palette.red;
  const fillColor = lastCum >= 0 ? 'rgba(16, 185, 129, 0.14)' : 'rgba(244, 63, 94, 0.14)';
  const areaPath =
    series.length > 1
      ? `M ${xFor(0).toFixed(1)},${zeroY.toFixed(1)} L ${pts} L ${xFor(series.length - 1).toFixed(1)},${zeroY.toFixed(1)} Z`
      : '';

  const hovered = hoverIdx !== null ? series[hoverIdx] : null;

  return (
    <div style={{ position: 'relative' }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{
          width: '100%',
          height: 215,
          backgroundColor: palette.bg,
          borderRadius: 8,
          border: `1px solid ${palette.border}`,
          display: 'block',
        }}
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0) return;
          const relX = ((e.clientX - rect.left) / rect.width) * W - padL;
          const idx =
            series.length === 1
              ? 0
              : Math.min(series.length - 1, Math.max(0, Math.round((relX / innerW) * (series.length - 1))));
          setHoverIdx(idx);
        }}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const val = maxY - frac * totalSpan;
          const y = padT + frac * innerH;
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke={palette.gridLine} strokeWidth={1} />
              <text x={8} y={y + 3} fill={palette.textMuted} fontSize={9.5} fontFamily="monospace">
                {formatPlainMoney(val, currencySym, 0)}
              </text>
            </g>
          );
        })}

        <line x1={padL} y1={zeroY} x2={W - padR} y2={zeroY} stroke="#475569" strokeDasharray="4 4" />
        {areaPath && <path d={areaPath} fill={fillColor} />}
        {series.length > 1 && <polyline fill="none" stroke={lineColor} strokeWidth={2.2} points={pts} />}

        {series.map((s, i) => (
          <circle
            key={s.trade.id}
            cx={xFor(i)}
            cy={yFor(s.cum)}
            r={hoverIdx === i ? 4.5 : series.length <= 35 ? 2.6 : 0}
            fill={s.trade.netPnl >= 0 ? '#34D399' : '#FB7185'}
            stroke={palette.bg}
            strokeWidth={1}
          />
        ))}

        {hovered && (
          <line
            x1={xFor(hovered.idx - 1)}
            y1={padT}
            x2={xFor(hovered.idx - 1)}
            y2={H - padB}
            stroke="#38BDF8"
            strokeDasharray="3 3"
            strokeWidth={1}
          />
        )}
      </svg>

      {hovered && (
        <div
          style={{
            pointerEvents: 'none',
            position: 'absolute',
            top: 8,
            right: 12,
            padding: '4px 10px',
            borderRadius: 6,
            backgroundColor: palette.panel,
            border: `1px solid ${palette.borderStrong}`,
            fontSize: 11,
            fontFamily: 'var(--font-ui)',
            fontVariantNumeric: 'tabular-nums',
            color: palette.text,
            boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <span style={{ color: palette.textSub }}>
            #{hovered.idx} {hovered.trade.symbol}
          </span>
          <span style={{ color: hovered.trade.netPnl >= 0 ? palette.green : palette.red }}>
            Trade: {formatSignedMoney(hovered.trade.netPnl, currencySymbolOf(resolveEntryCurrencyCode(hovered.trade)), 2)}
          </span>
          <span style={{ fontWeight: 700 }}>
            Equity: {formatSignedMoney(hovered.cum, currencySym, 2)}
          </span>
        </div>
      )}
    </div>
  );
};

const PeriodBarGraph: React.FC<{
  entries: JournalTradeEntry[];
  granularity: BarGranularity;
  palette: JournalPalette;
  currencySym: '₹' | '$';
}> = ({ entries, granularity, palette, currencySym }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const buckets = useMemo(() => {
    const map = new Map<string, { label: string; sortKey: string; pnl: number; count: number; wins: number }>();
    for (const t of entries) {
      const d = new Date(t.exitTime * 1000);
      let sortKey = '';
      let label = '';
      if (granularity === 'monthly') {
        sortKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        label = d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
      } else if (granularity === 'weekly') {
        const wk = getMondayKey(d);
        sortKey = wk.key;
        label = `Wk ${wk.label}`;
      } else {
        sortKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        label = d.toLocaleDateString('en-US', { month: 'short', day: '2-digit' });
      }
      const pnl = safeFinite(t.netPnl);
      const prev = map.get(sortKey) ?? { label, sortKey, pnl: 0, count: 0, wins: 0 };
      prev.pnl += pnl;
      prev.count += 1;
      if (pnl > 0) prev.wins += 1;
      map.set(sortKey, prev);
    }
    return Array.from(map.values())
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
      .slice(-18);
  }, [entries, granularity]);

  useEffect(() => {
    setHoverIdx(null);
  }, [buckets.length, granularity]);

  if (buckets.length === 0) {
    return (
      <div
        style={{
          height: 215,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 12,
          color: palette.textMuted,
          backgroundColor: palette.bg,
          borderRadius: 8,
          border: `1px solid ${palette.border}`,
        }}
      >
        No period buckets yet.
      </div>
    );
  }

  const W = 540;
  const H = 215;
  const padL = 52;
  const padR = 14;
  const padT = 18;
  const padB = 34;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const maxAbs = Math.max(10, ...buckets.map((b) => Math.abs(b.pnl))) * 1.15;
  const hasNeg = buckets.some((b) => b.pnl < 0);
  const hasPos = buckets.some((b) => b.pnl > 0);
  const minY = hasNeg ? -maxAbs : 0;
  const maxY = hasPos ? maxAbs : 0;
  const spanY = Math.max(10, maxY - minY);
  const yFor = (v: number) => padT + ((maxY - v) / spanY) * innerH;
  const zeroY = yFor(0);
  const barW = Math.max(10, Math.min(34, (innerW / buckets.length) * 0.62));
  const hov = hoverIdx !== null ? buckets[hoverIdx] : null;

  return (
    <div style={{ position: 'relative' }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{
          width: '100%',
          height: 215,
          backgroundColor: palette.bg,
          borderRadius: 8,
          border: `1px solid ${palette.border}`,
          display: 'block',
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <line x1={padL} y1={zeroY} x2={W - padR} y2={zeroY} stroke="#475569" strokeWidth={1} />
        {[minY, (minY + maxY) / 2, maxY].map((tick, idx) => (
          <text key={idx} x={6} y={yFor(tick) + 3} fill={palette.textMuted} fontSize={9} fontFamily="monospace">
            {formatPlainMoney(tick, currencySym, 0)}
          </text>
        ))}

        {buckets.map((b, i) => {
          const cx = padL + ((i + 0.5) / buckets.length) * innerW;
          const topY = b.pnl >= 0 ? yFor(b.pnl) : zeroY;
          const barH = Math.max(2, Math.abs(yFor(b.pnl) - zeroY));
          const color = b.pnl >= 0 ? palette.green : palette.red;
          const showLbl = buckets.length <= 10 || i % Math.ceil(buckets.length / 8) === 0;
          return (
            <g key={b.sortKey} onMouseEnter={() => setHoverIdx(i)} style={{ cursor: 'pointer' }}>
              <rect
                x={cx - barW / 2}
                y={topY}
                width={barW}
                height={barH}
                fill={color}
                opacity={hoverIdx === null || hoverIdx === i ? 0.92 : 0.45}
                rx={2.5}
              />
              {showLbl && (
                <text x={cx} y={H - 10} textAnchor="middle" fill={palette.textSub} fontSize={9} fontFamily="monospace">
                  {b.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {hov && (
        <div
          style={{
            pointerEvents: 'none',
            position: 'absolute',
            top: 8,
            right: 12,
            padding: '4px 10px',
            borderRadius: 6,
            backgroundColor: palette.panel,
            border: `1px solid ${palette.borderStrong}`,
            fontSize: 11,
            fontFamily: 'var(--font-ui)',
            fontVariantNumeric: 'tabular-nums',
            color: palette.text,
            boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
            display: 'flex',
            gap: 10,
          }}
        >
          <span style={{ color: palette.textSub }}>{hov.label}</span>
          <span style={{ color: hov.pnl >= 0 ? palette.green : palette.red, fontWeight: 700 }}>
            {formatSignedMoney(hov.pnl, currencySym, 2)}
          </span>
          <span style={{ color: palette.textSub }}>
            {hov.count}T · {((hov.wins / hov.count) * 100).toFixed(0)}% Win
          </span>
        </div>
      )}
    </div>
  );
};

const MonthlyCalendarView: React.FC<{
  entries: JournalTradeEntry[];
  onSelectDayTrades: (dayKey: string) => void;
  palette: JournalPalette;
  currencySym: '₹' | '$';
}> = ({ entries, onSelectDayTrades, palette, currencySym }) => {
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const monthLabel = cursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  const dailyMap = useMemo(() => {
    const map = new Map<string, { pnl: number; count: number; wins: number }>();
    for (const t of entries) {
      const exitSec = safeFinite(t.exitTime);
      if (exitSec <= 0) continue;
      const d = new Date(exitSec * 1000);
      if (Number.isNaN(d.getTime())) continue;
      const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const pnl = safeFinite(t.netPnl);
      const cur = map.get(k) ?? { pnl: 0, count: 0, wins: 0 };
      cur.pnl += pnl;
      cur.count += 1;
      if (pnl > 0) cur.wins += 1;
      map.set(k, cur);
    }
    return map;
  }, [entries]);

  const calendarWeeks = useMemo(() => {
    const firstDay = new Date(year, month, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const cells: Array<{ day: number | null; key: string; stats: { pnl: number; count: number; wins: number } | null }> = [];
    for (let i = 0; i < startOffset; i++) {
      cells.push({ day: null, key: `empty_start_${i}`, stats: null });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ day: d, key, stats: dailyMap.get(key) ?? null });
    }
    while (cells.length % 7 !== 0) {
      cells.push({ day: null, key: `empty_end_${cells.length}`, stats: null });
    }

    const weeks: Array<{
      weekNum: number;
      days: typeof cells;
      weekPnl: number;
      weekTrades: number;
    }> = [];
    for (let i = 0; i < cells.length; i += 7) {
      const slice = cells.slice(i, i + 7);
      let weekPnl = 0;
      let weekTrades = 0;
      for (const c of slice) {
        if (c.stats) {
          weekPnl += c.stats.pnl;
          weekTrades += c.stats.count;
        }
      }
      weeks.push({ weekNum: i / 7 + 1, days: slice, weekPnl, weekTrades });
    }
    return weeks;
  }, [year, month, dailyMap]);

  const monthSummary = useMemo(() => {
    let pnl = 0;
    let trades = 0;
    let greenDays = 0;
    let redDays = 0;
    for (const w of calendarWeeks) {
      pnl += w.weekPnl;
      trades += w.weekTrades;
      for (const d of w.days) {
        if (d.stats && d.stats.count > 0) {
          if (d.stats.pnl >= 0) greenDays++;
          else redDays++;
        }
      }
    }
    return { pnl, trades, greenDays, redDays };
  }, [calendarWeeks]);

  return (
    <div style={{ padding: 16, overflowY: 'auto', flex: 1, backgroundColor: palette.bg }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          marginBottom: 14,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            onClick={() => setCursor(new Date(year, month - 1, 1))}
            style={{
              padding: 6,
              borderRadius: 6,
              backgroundColor: palette.card,
              border: `1px solid ${palette.border}`,
              color: palette.textSub,
              cursor: 'pointer',
              display: 'inline-flex',
            }}
          >
            <ChevronLeft size={15} />
          </button>
          <span style={{ fontSize: 14, fontWeight: 700, minWidth: 150, textAlign: 'center', color: palette.text }}>
            {monthLabel}
          </span>
          <button
            type="button"
            onClick={() => setCursor(new Date(year, month + 1, 1))}
            style={{
              padding: 6,
              borderRadius: 6,
              backgroundColor: palette.card,
              border: `1px solid ${palette.border}`,
              color: palette.textSub,
              cursor: 'pointer',
              display: 'inline-flex',
            }}
          >
            <ChevronRight size={15} />
          </button>
          <button
            type="button"
            onClick={() => {
              const n = new Date();
              setCursor(new Date(n.getFullYear(), n.getMonth(), 1));
            }}
            style={{
              padding: '5px 10px',
              borderRadius: 6,
              backgroundColor: palette.card,
              border: `1px solid ${palette.border}`,
              color: '#38BDF8',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Current Month
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 16, fontSize: 12, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>
          <span>
            <span style={{ color: palette.textMuted, fontFamily: 'inherit', marginRight: 6 }}>Month P&amp;L:</span>
            <strong style={{ color: monthSummary.pnl >= 0 ? palette.green : palette.red }}>
              {formatSignedMoney(monthSummary.pnl, currencySym, 2)}
            </strong>
          </span>
          <span style={{ color: palette.textSub }}>
            {monthSummary.trades} Trades ·{' '}
            <span style={{ color: palette.green }}>{monthSummary.greenDays} Green</span> /{' '}
            <span style={{ color: palette.red }}>{monthSummary.redDays} Red</span> Days
          </span>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, minmax(0, 1fr))', gap: 6 }}>
        {WEEKDAYS.map((wd) => (
          <div
            key={wd}
            style={{
              textAlign: 'center',
              padding: '4px 0',
              fontSize: 10.5,
              fontWeight: 600,
              textTransform: 'uppercase',
              color: palette.textMuted,
            }}
          >
            {wd}
          </div>
        ))}
        <div
          style={{
            textAlign: 'center',
            padding: '4px 0',
            fontSize: 10.5,
            fontWeight: 600,
            textTransform: 'uppercase',
            color: '#38BDF8',
          }}
        >
          Week Total
        </div>

        {calendarWeeks.map((wk) => (
          <React.Fragment key={wk.weekNum}>
            {wk.days.map((c) => {
              if (c.day === null) {
                return (
                  <div
                    key={c.key}
                    style={{
                      height: 78,
                      borderRadius: 8,
                      backgroundColor: palette.panelAlt,
                      border: `1px solid ${palette.border}`,
                      opacity: 0.45,
                    }}
                  />
                );
              }
              const has = Boolean(c.stats && c.stats.count > 0);
              const win = (c.stats?.pnl ?? 0) >= 0;
              return (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => has && onSelectDayTrades(c.key)}
                  style={{
                    height: 78,
                    padding: 8,
                    borderRadius: 8,
                    border: `1px solid ${
                      has
                        ? win
                          ? 'rgba(16, 185, 129, 0.5)'
                          : 'rgba(244, 63, 94, 0.5)'
                        : palette.border
                    }`,
                    backgroundColor: has
                      ? win
                        ? 'rgba(16, 185, 129, 0.13)'
                        : 'rgba(244, 63, 94, 0.13)'
                      : palette.card,
                    textAlign: 'left',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    cursor: has ? 'pointer' : 'default',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                    <span style={{ fontSize: 11, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', fontWeight: 600, color: palette.textSub }}>
                      {c.day}
                    </span>
                    {has && (
                      <span style={{ fontSize: 10, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: palette.textSub }}>
                        {c.stats!.count}T
                      </span>
                    )}
                  </div>
                  {has ? (
                    <div>
                      <div
                        style={{
                          fontSize: 12.5,
                          fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                          fontWeight: 700,
                          color: win ? '#34D399' : '#FB7185',
                        }}
                      >
                        {formatPnlShort(c.stats!.pnl, currencySym)}
                      </div>
                      <div style={{ fontSize: 9.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: palette.textSub }}>
                        {((c.stats!.wins / c.stats!.count) * 100).toFixed(0)}% Win
                      </div>
                    </div>
                  ) : (
                    <span style={{ fontSize: 10, color: palette.textMuted }}>—</span>
                  )}
                </button>
              );
            })}

            <div
              style={{
                height: 78,
                padding: 8,
                borderRadius: 8,
                border: `1px solid ${
                  wk.weekTrades > 0
                    ? wk.weekPnl >= 0
                      ? 'rgba(16, 185, 129, 0.5)'
                      : 'rgba(244, 63, 94, 0.5)'
                    : palette.border
                }`,
                backgroundColor:
                  wk.weekTrades > 0
                    ? wk.weekPnl >= 0
                      ? 'rgba(16, 185, 129, 0.18)'
                      : 'rgba(244, 63, 94, 0.18)'
                    : palette.panelAlt,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
              }}
            >
              <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: palette.textMuted }}>
                Week {wk.weekNum}
              </span>
              {wk.weekTrades > 0 ? (
                <div>
                  <div
                    style={{
                      fontSize: 13,
                      fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                      fontWeight: 700,
                      color: wk.weekPnl >= 0 ? '#34D399' : '#FB7185',
                    }}
                  >
                    {formatSignedMoney(wk.weekPnl, currencySym, 0)}
                  </div>
                  <div style={{ fontSize: 10, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: palette.textSub }}>
                    {wk.weekTrades} trades
                  </div>
                </div>
              ) : (
                <span style={{ fontSize: 10, color: palette.textMuted }}>No trades</span>
              )}
            </div>
          </React.Fragment>
        ))}
      </div>
    </div>
  );
};

export const TradingJournalPanel: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const paperTradeHistory = useAppStore((s) => s.paperTradeHistory);
  const liveOrders = useAppStore((s) => s.liveOrders);
  const journalEntries = useAppStore((s) => s.journalEntries);
  const journalAutoLog = useAppStore((s) => s.journalAutoLog);
  const setJournalAutoLog = useAppStore((s) => s.setJournalAutoLog);
  const setActiveWorkspace = useAppStore((s) => s.setActiveWorkspace);
  const setPaperBottomPanelOpen = useAppStore((s) => s.setPaperBottomPanelOpen);
  const addJournalEntry = useAppStore((s) => s.addJournalEntry);
  const updateJournalEntry = useAppStore((s) => s.updateJournalEntry);
  const deleteJournalEntry = useAppStore((s) => s.deleteJournalEntry);
  const clearJournalEntries = useAppStore((s) => s.clearJournalEntries);
  const importPaperTradesToJournal = useAppStore((s) => s.importPaperTradesToJournal);

  const palette = useMemo(() => getJournalPalette(appTheme), [appTheme]);

  const [subTab, setSubTab] = useState<JournalSubTab>('overview');
  const [period, setPeriod] = useState<PeriodScope>('all');
  const [currencyFilter, setCurrencyFilter] = useState<'ALL' | 'USD' | 'INR'>('ALL');
  const [barGranularity, setBarGranularity] = useState<BarGranularity>('weekly');

  const [selectedId, setSelectedId] = useState<string | null>(() => journalEntries[0]?.id ?? null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sideFilter, setSideFilter] = useState<'ALL' | 'LONG' | 'SHORT'>('ALL');
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | 'WIN' | 'LOSS'>('ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'paper' | 'live' | 'manual'>('ALL');
  const [dayFilter, setDayFilter] = useState<string>('');
  const [visibleRowLimit, setVisibleRowLimit] = useState<number>(150);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [capturingSnapshot, setCapturingSnapshot] = useState(false);
  const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(null);

  // Manual trade modal state
  const [showAddForm, setShowAddForm] = useState(false);
  const [formSymbol, setFormSymbol] = useState(selectedSymbol || 'BTCUSDT');
  const [formSide, setFormSide] = useState<'LONG' | 'SHORT'>('LONG');
  const [formCurrency, setFormCurrency] = useState<'AUTO' | 'USD' | 'INR'>('AUTO');
  const [formQty, setFormQty] = useState('0.1');
  const [formEntryPx, setFormEntryPx] = useState('');
  const [formExitPx, setFormExitPx] = useState('');
  const [formStopLossPx, setFormStopLossPx] = useState('');
  const [formFees, setFormFees] = useState('0');
  const [formSnapshotUrl, setFormSnapshotUrl] = useState<string | null>(null);
  const [formEntryTime, setFormEntryTime] = useState(() =>
    toDatetimeLocalValue(Math.floor(Date.now() / 1000) - 3600),
  );
  const [formExitTime, setFormExitTime] = useState(() =>
    toDatetimeLocalValue(Math.floor(Date.now() / 1000)),
  );
  const [formSetup, setFormSetup] = useState('Breakout');
  const [formEmotion, setFormEmotion] = useState('Calm');
  const [formRating, setFormRating] = useState<1 | 2 | 3 | 4 | 5>(4);
  const [formNotes, setFormNotes] = useState('');

  const unimportedCount = useMemo(() => {
    const dedupeIndex = buildJournalImportDedupeIndex(journalEntries);
    let count = 0;
    for (const pt of paperTradeHistory) {
      if (!isPaperTradeInJournalIndex(pt, dedupeIndex)) {
        count += 1;
      }
    }
    for (const lo of liveOrders) {
      if (lo.status !== 'CLOSED' || typeof lo.exitPrice !== 'number') continue;
      if (!isLiveOrderInJournalIndex(lo, dedupeIndex)) {
        count += 1;
      }
    }
    return count;
  }, [paperTradeHistory, liveOrders, journalEntries]);

  const periodEntries = useMemo(() => {
    const byCurrency =
      currencyFilter === 'ALL'
        ? journalEntries
        : journalEntries.filter((e) => resolveEntryCurrencyCode(e) === currencyFilter);
    if (period === 'all') return byCurrency;
    const now = new Date();
    let cutoffSec = 0;
    if (period === 'today') {
      cutoffSec = Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
    } else if (period === 'week') {
      const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const diff = monday.getDay() === 0 ? -6 : 1 - monday.getDay();
      monday.setDate(monday.getDate() + diff);
      cutoffSec = Math.floor(monday.getTime() / 1000);
    } else if (period === 'month') {
      cutoffSec = Math.floor(new Date(now.getFullYear(), now.getMonth(), 1).getTime() / 1000);
    } else if (period === 'year') {
      cutoffSec = Math.floor(new Date(now.getFullYear(), 0, 1).getTime() / 1000);
    }
    return byCurrency.filter((e) => safeFinite(e.exitTime) >= cutoffSec);
  }, [journalEntries, period, currencyFilter]);

  const currencyBreakdown = useMemo(() => {
    let usdCount = 0;
    let inrCount = 0;
    let usdPnl = 0;
    let inrPnl = 0;
    for (const e of periodEntries) {
      const code = resolveEntryCurrencyCode(e);
      const pnl = safeFinite(e.netPnl);
      if (code === 'INR') {
        inrCount += 1;
        inrPnl += pnl;
      } else {
        usdCount += 1;
        usdPnl += pnl;
      }
    }
    return {
      usdCount,
      inrCount,
      usdPnl,
      inrPnl,
      isMixed: currencyFilter === 'ALL' && usdCount > 0 && inrCount > 0,
    };
  }, [currencyFilter, periodEntries]);

  const summaryCurrencySym: '₹' | '$' = useMemo(() => {
    if (currencyFilter === 'INR') return '₹';
    if (currencyFilter === 'USD') return '$';
    if (periodEntries.length === 0) return '$';
    return currencyBreakdown.inrCount > 0 && currencyBreakdown.usdCount === 0 ? '₹' : '$';
  }, [currencyFilter, periodEntries.length, currencyBreakdown.inrCount, currencyBreakdown.usdCount]);

  useEffect(() => {
    setVisibleRowLimit(150);
  }, [period, currencyFilter, searchQuery, sideFilter, outcomeFilter, sourceFilter, dayFilter]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return periodEntries.filter((e) => {
      const pnl = safeFinite(e.netPnl);
      if (sideFilter !== 'ALL' && e.side !== sideFilter) return false;
      if (sourceFilter !== 'ALL' && e.source !== sourceFilter) return false;
      if (outcomeFilter === 'WIN' && pnl <= 0) return false;
      if (outcomeFilter === 'LOSS' && pnl >= 0) return false;
      if (dayFilter) {
        const d = new Date(safeFinite(e.exitTime) * 1000);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        if (key !== dayFilter) return false;
      }
      if (
        q &&
        !String(e.symbol || '').toLowerCase().includes(q) &&
        !String(e.setup || '').toLowerCase().includes(q) &&
        !String(e.emotion || '').toLowerCase().includes(q) &&
        !String(e.notes || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [periodEntries, searchQuery, sideFilter, sourceFilter, outcomeFilter, dayFilter]);

  const stats = useMemo(() => {
    const chrono = [...periodEntries].sort((a, b) => safeFinite(a.exitTime) - safeFinite(b.exitTime));
    let totalPnl = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let wins = 0;
    let losses = 0;
    let breakevens = 0;
    let bestTrade: number | null = null;
    let worstTrade: number | null = null;
    let cum = 0;
    let peak = 0;
    let maxDd = 0;
    let curWinStreak = 0;
    let maxWinStreak = 0;
    let ratingSum = 0;
    let totalR = 0;
    let rCount = 0;

    for (const e of chrono) {
      const pnl = safeFinite(e.netPnl);
      const rating = Math.min(5, Math.max(1, safeFinite(e.rating, 3)));
      totalPnl += pnl;
      ratingSum += rating;
      if (typeof e.rMultiple === 'number' && Number.isFinite(e.rMultiple)) {
        totalR += e.rMultiple;
        rCount += 1;
      }
      if (bestTrade === null || pnl > bestTrade) bestTrade = pnl;
      if (worstTrade === null || pnl < worstTrade) worstTrade = pnl;
      if (pnl > 0) {
        wins++;
        grossWin += pnl;
        curWinStreak++;
        if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
      } else if (pnl < 0) {
        losses++;
        grossLoss += Math.abs(pnl);
        curWinStreak = 0;
      } else {
        breakevens++;
      }
      cum += pnl;
      if (cum > peak) peak = cum;
      const dd = peak - cum;
      if (dd > maxDd) maxDd = dd;
    }

    const total = chrono.length;
    const winRate = total > 0 ? (wins / total) * 100 : 0;
    const pf: number | null = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0;
    const expectancy = total > 0 ? totalPnl / total : 0;
    const avgWin = wins > 0 ? grossWin / wins : 0;
    const avgLoss = losses > 0 ? grossLoss / losses : 0;
    const avgRating = total > 0 ? ratingSum / total : 0;
    const avgR = rCount > 0 ? totalR / rCount : null;

    return {
      totalPnl,
      grossWin,
      grossLoss,
      wins,
      losses,
      breakevens,
      total,
      winRate,
      pf,
      expectancy,
      avgWin,
      avgLoss,
      bestTrade,
      worstTrade,
      maxDd,
      maxWinStreak,
      curWinStreak,
      avgRating,
      avgR,
      totalR,
      rCount,
    };
  }, [periodEntries]);

  const setupStats = useMemo(() => {
    const map = new Map<string, { setup: string; pnl: number; count: number; wins: number }>();
    for (const e of periodEntries) {
      const pnl = safeFinite(e.netPnl);
      const k = e.setup || 'Other';
      const cur = map.get(k) ?? { setup: k, pnl: 0, count: 0, wins: 0 };
      cur.pnl += pnl;
      cur.count += 1;
      if (pnl > 0) cur.wins += 1;
      map.set(k, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.pnl - a.pnl);
  }, [periodEntries]);

  const emotionStats = useMemo(() => {
    const map = new Map<string, { emotion: string; pnl: number; count: number; wins: number }>();
    for (const e of periodEntries) {
      const pnl = safeFinite(e.netPnl);
      const k = e.emotion || 'Neutral';
      const cur = map.get(k) ?? { emotion: k, pnl: 0, count: 0, wins: 0 };
      cur.pnl += pnl;
      cur.count += 1;
      if (pnl > 0) cur.wins += 1;
      map.set(k, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.pnl - a.pnl);
  }, [periodEntries]);

  const weekdayStats = useMemo(() => {
    const arr = WEEKDAYS.map((name) => ({ name, pnl: 0, count: 0 }));
    for (const e of periodEntries) {
      const exitSec = safeFinite(e.exitTime);
      if (exitSec <= 0) continue;
      const d = new Date(exitSec * 1000);
      if (Number.isNaN(d.getTime())) continue;
      const idx = (d.getDay() + 6) % 7;
      arr[idx].pnl += safeFinite(e.netPnl);
      arr[idx].count += 1;
    }
    return arr;
  }, [periodEntries]);

  const selectedEntry: JournalTradeEntry | null = useMemo(() => {
    if (filteredEntries.length === 0) return null;
    return filteredEntries.find((e) => e.id === selectedId) ?? filteredEntries[0];
  }, [filteredEntries, selectedId]);

  const previewNumbers = useMemo(() => {
    const qty = Number(formQty);
    const en = Number(formEntryPx);
    const ex = Number(formExitPx);
    const sl = Number(formStopLossPx);
    const rawFee = Number(formFees);
    const fee = Number.isFinite(rawFee) && rawFee >= 0 ? rawFee : 0;
    const valid =
      Number.isFinite(qty) && qty > 0 && Number.isFinite(en) && en > 0 && Number.isFinite(ex) && ex > 0;
    const gross = valid ? (formSide === 'LONG' ? (ex - en) * qty : (en - ex) * qty) : 0;
    const net = gross - fee;
    const notional = valid ? en * qty : 0;
    const pct = notional > 0 ? (net / notional) * 100 : 0;
    const plannedRisk =
      valid && Number.isFinite(sl) && sl > 0 && Math.abs(en - sl) > 1e-9 ? Math.abs(en - sl) * qty : null;
    const rMultiple = plannedRisk && plannedRisk > 0 ? Number((net / plannedRisk).toFixed(2)) : null;
    const resolvedCurrency: 'INR' | 'USD' =
      formCurrency === 'AUTO'
        ? resolveEntryCurrencyCode({ symbol: formSymbol || selectedSymbol || 'BTCUSDT' })
        : formCurrency;
    return { net, pct, plannedRisk, rMultiple, resolvedCurrency, valid };
  }, [formSide, formQty, formEntryPx, formExitPx, formStopLossPx, formFees, formCurrency, formSymbol, selectedSymbol]);

  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  const showToast = (msg: string) => {
    setNotice(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setNotice((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  const handleImportTrades = () => {
    const { imported, skipped } = importPaperTradesToJournal();
    if (imported > 0) {
      showToast(`Imported ${imported} trade${imported > 1 ? 's' : ''} into Trading Journal!`);
    } else if (paperTradeHistory.length === 0 && liveOrders.every((o) => o.status !== 'CLOSED')) {
      showToast('Abhi koi closed Paper ya Live trade nahi hai.');
    } else {
      showToast(`Sabhi ${skipped} trades already journal mein imported hain.`);
    }
  };

  const handleOpenManualForm = () => {
    setFormSymbol(selectedSymbol || 'BTCUSDT');
    const stCandles = useAppStore.getState().candles;
    const curClose = stCandles.length > 0 ? stCandles[stCandles.length - 1].close : 0;
    if (Number.isFinite(curClose) && curClose > 0) {
      const pxStr = curClose >= 100 ? curClose.toFixed(2) : curClose.toFixed(4);
      setFormEntryPx(pxStr);
      setFormExitPx(pxStr);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    setFormEntryTime(toDatetimeLocalValue(nowSec - 1800));
    setFormExitTime(toDatetimeLocalValue(nowSec));
    setFormStopLossPx('');
    setFormCurrency('AUTO');
    setFormSnapshotUrl(null);
    setFormNotes('');
    setShowAddForm(true);
  };

  const handleCaptureSnapshotForSelected = async () => {
    if (!selectedEntry || capturingSnapshot) return;
    setCapturingSnapshot(true);
    try {
      const snap = await captureActiveChartDataUrl({
        symbol: selectedEntry.symbol,
        timeframe: activeTimeframe,
        maxWidth: 960,
        quality: 0.76,
      });
      if (snap?.dataUrl) {
        updateJournalEntry(selectedEntry.id, { screenshotDataUrl: snap.dataUrl });
        showToast('Chart snapshot attached to trade!');
      } else {
        showToast('Chart canvas capture unavailable right now.');
      }
    } finally {
      setCapturingSnapshot(false);
    }
  };

  const handleCaptureSnapshotForForm = async () => {
    if (capturingSnapshot) return;
    setCapturingSnapshot(true);
    try {
      const snap = await captureActiveChartDataUrl({
        symbol: (formSymbol.trim() || selectedSymbol || 'BTCUSDT').toUpperCase(),
        timeframe: activeTimeframe,
        maxWidth: 960,
        quality: 0.76,
      });
      if (snap?.dataUrl) {
        setFormSnapshotUrl(snap.dataUrl);
        showToast('Chart snapshot attached to manual trade.');
      } else {
        showToast('Chart canvas capture unavailable right now.');
      }
    } finally {
      setCapturingSnapshot(false);
    }
  };

  const handleSaveManualTrade = (e: React.FormEvent) => {
    e.preventDefault();
    if (!previewNumbers.valid) {
      showToast('Valid Qty, Entry Price aur Exit Price enter karein.');
      return;
    }
    const entrySec =
      Math.floor(new Date(formEntryTime).getTime() / 1000) || Math.floor(Date.now() / 1000);
    const exitSec =
      Math.floor(new Date(formExitTime).getTime() / 1000) || Math.floor(Date.now() / 1000);
    const slNum = Number(formStopLossPx);
    const newId = addJournalEntry({
      source: 'manual',
      symbol: (formSymbol.trim() || selectedSymbol || 'BTCUSDT').toUpperCase(),
      side: formSide,
      qty: Number(formQty),
      entryPrice: Number(formEntryPx),
      exitPrice: Number(formExitPx),
      entryTime: entrySec,
      exitTime: Math.max(entrySec, exitSec),
      fees: Math.max(0, Number(formFees) || 0),
      netPnl: previewNumbers.net,
      pnlPct: previewNumbers.pct,
      currency: previewNumbers.resolvedCurrency,
      stopLossPrice: Number.isFinite(slNum) && slNum > 0 ? slNum : null,
      plannedRisk: previewNumbers.plannedRisk,
      rMultiple: previewNumbers.rMultiple,
      screenshotDataUrl: formSnapshotUrl,
      setup: formSetup,
      emotion: formEmotion,
      rating: formRating,
      notes: formNotes.trim(),
    });
    setSelectedId(newId);
    setShowAddForm(false);
    showToast('Manual trade added to Journal!');
  };

  const handleExportCsv = () => {
    if (filteredEntries.length === 0) return;
    const headers = [
      'ID',
      'Source',
      'Symbol',
      'Currency',
      'Side',
      'Qty',
      'EntryPrice',
      'ExitPrice',
      'EntryTime',
      'ExitTime',
      'Fees',
      'NetPnl',
      'PnlPct',
      'PlannedRisk',
      'RMultiple',
      'Setup',
      'Emotion',
      'Rating',
      'Notes',
    ];
    const rows = filteredEntries.map((e) =>
      [
        e.id,
        e.source,
        e.symbol,
        resolveEntryCurrencyCode(e),
        e.side,
        safeFinite(e.qty),
        safeFinite(e.entryPrice),
        safeFinite(e.exitPrice),
        safeIsoFromSec(e.entryTime),
        safeIsoFromSec(e.exitTime),
        safeFinite(e.fees),
        safeFinite(e.netPnl).toFixed(2),
        safeFinite(e.pnlPct).toFixed(2),
        typeof e.plannedRisk === 'number' && Number.isFinite(e.plannedRisk) ? e.plannedRisk.toFixed(2) : '',
        typeof e.rMultiple === 'number' && Number.isFinite(e.rMultiple) ? e.rMultiple.toFixed(2) : '',
        e.setup,
        e.emotion,
        safeFinite(e.rating, 3),
        e.notes,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    const blob = new Blob([`\uFEFF${[headers.join(','), ...rows].join('\n')}`], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `insiderview-trading-journal-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const maxWeekdayAbs = Math.max(10, ...weekdayStats.map((w) => Math.abs(w.pnl)));

  return (
    <div
      data-testid="trading-journal-panel"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        backgroundColor: palette.bg,
        color: palette.text,
        userSelect: 'none',
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* Row 1: Header */}
      <div
        style={{
          minHeight: 46,
          padding: '6px 14px',
          backgroundColor: palette.panel,
          borderBottom: `1px solid ${palette.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {embedded ? (
            <button
              type="button"
              data-testid="journal-fullscreen-btn"
              title="Open Trading Journal in Full Workspace"
              onClick={() => {
                setPaperBottomPanelOpen(false);
                setActiveWorkspace('journal');
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 10px',
                borderRadius: 6,
                backgroundColor: palette.panelAlt,
                border: `1px solid ${palette.border}`,
                color: palette.text,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Maximize2 size={13} color="#38BDF8" />
              <span>Full Screen</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="journal-back-to-chart-btn"
              onClick={() => setActiveWorkspace('chart')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 10px',
                borderRadius: 6,
                backgroundColor: palette.panelAlt,
                border: `1px solid ${palette.border}`,
                color: palette.text,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <ArrowLeft size={14} color="#34D399" />
              <span>Chart</span>
            </button>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <NotebookPen size={16} color={appTheme === 'light' ? '#059669' : '#34D399'} />
            <span style={{ fontSize: 13.5, fontWeight: 700 }}>Trading Journal &amp; Analytics</span>
            <span
              data-testid="journal-trade-count-badge"
              style={{
                padding: '2px 7px',
                borderRadius: 5,
                backgroundColor: appTheme === 'light' ? '#ECFDF5' : 'rgba(16, 185, 129, 0.16)',
                border: appTheme === 'light' ? '1px solid #6EE7B7' : '1px solid rgba(16, 185, 129, 0.4)',
                color: appTheme === 'light' ? '#047857' : '#34D399',
                fontSize: 10,
                fontWeight: 700,
              }}
            >
              {periodEntries.length} TRADES
            </span>
          </div>

          <div
            style={{
              display: 'inline-flex',
              gap: 2,
              backgroundColor: palette.bg,
              padding: 3,
              borderRadius: 8,
              border: `1px solid ${palette.border}`,
            }}
          >
            {(
              [
                { id: 'all', label: 'All Time' },
                { id: 'year', label: 'This Year' },
                { id: 'month', label: 'This Month' },
                { id: 'week', label: 'This Week' },
                { id: 'today', label: 'Today' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPeriod(p.id)}
                style={{
                  padding: '4px 10px',
                  borderRadius: 6,
                  border: 'none',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  backgroundColor: period === p.id ? '#089981' : 'transparent',
                  color: period === p.id ? '#FFFFFF' : palette.textSub,
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div
            style={{
              display: 'inline-flex',
              gap: 2,
              backgroundColor: palette.bg,
              padding: 3,
              borderRadius: 8,
              border: `1px solid ${palette.border}`,
            }}
          >
            {(
              [
                { id: 'ALL', label: 'All' },
                { id: 'USD', label: '$ USD' },
                { id: 'INR', label: '₹ INR' },
              ] as const
            ).map((cur) => (
              <button
                key={cur.id}
                type="button"
                data-testid={`journal-currency-filter-${cur.id.toLowerCase()}`}
                onClick={() => setCurrencyFilter(cur.id)}
                style={{
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: 'none',
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  backgroundColor: currencyFilter === cur.id ? '#0284C7' : 'transparent',
                  color: currencyFilter === cur.id ? '#FFFFFF' : palette.textSub,
                }}
              >
                {cur.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {notice && (
            <span
              data-testid="journal-toast-notice"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '4px 10px',
                borderRadius: 6,
                backgroundColor: 'rgba(16, 185, 129, 0.18)',
                border: '1px solid rgba(16, 185, 129, 0.45)',
                color: '#34D399',
                fontSize: 11,
                fontWeight: 500,
              }}
            >
              <CheckCircle2 size={13} />
              {notice}
            </span>
          )}

          <button
            type="button"
            data-testid="journal-autolog-toggle-btn"
            title="Automatically log closed Paper and Live trades into Trading Journal"
            onClick={() => {
              const nextVal = !journalAutoLog;
              setJournalAutoLog(nextVal);
              showToast(nextVal ? 'Auto-Log enabled for closed trades.' : 'Auto-Log paused.');
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 9px',
              borderRadius: 6,
              backgroundColor: journalAutoLog ? 'rgba(16, 185, 129, 0.14)' : palette.bg,
              border: `1px solid ${journalAutoLog ? 'rgba(16, 185, 129, 0.45)' : palette.border}`,
              color: journalAutoLog ? '#34D399' : palette.textSub,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <span>Auto-Log: {journalAutoLog ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            data-testid="journal-import-trades-btn"
            onClick={handleImportTrades}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 11px',
              borderRadius: 6,
              backgroundColor: appTheme === 'light' ? '#ECFDF5' : 'rgba(16, 185, 129, 0.16)',
              border: appTheme === 'light' ? '1px solid #6EE7B7' : '1px solid rgba(16, 185, 129, 0.55)',
              color: appTheme === 'light' ? '#047857' : '#34D399',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Import size={13} />
            <span>Import Paper / Live</span>
            {unimportedCount > 0 && (
              <span
                style={{
                  padding: '1px 6px',
                  borderRadius: 4,
                  backgroundColor: '#10B981',
                  color: '#02140D',
                  fontSize: 10,
                  fontWeight: 700,
                }}
              >
                +{unimportedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="journal-add-manual-btn"
            onClick={handleOpenManualForm}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '6px 12px',
              borderRadius: 6,
              border: 'none',
              backgroundColor: '#0284C7',
              color: '#FFFFFF',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Plus size={14} />
            <span>Log Manual Trade</span>
          </button>

          <button
            type="button"
            disabled={filteredEntries.length === 0}
            onClick={handleExportCsv}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '6px 10px',
              borderRadius: 6,
              backgroundColor: palette.bg,
              border: `1px solid ${palette.border}`,
              color: palette.text,
              opacity: filteredEntries.length === 0 ? 0.45 : 1,
              fontSize: 11.5,
              cursor: filteredEntries.length === 0 ? 'not-allowed' : 'pointer',
            }}
          >
            <Download size={13} />
            <span>CSV</span>
          </button>

          <button
            type="button"
            data-testid="journal-close-btn"
            aria-label="Close Trading Journal"
            title={embedded ? 'Close Trading Journal' : 'Close & Return to Chart'}
            onClick={() => {
              if (embedded) {
                setPaperBottomPanelOpen(false);
              } else {
                setActiveWorkspace('chart');
              }
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              borderRadius: 6,
              backgroundColor: palette.panelAlt,
              border: `1px solid ${palette.border}`,
              color: palette.textSub,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Row 2: Sub-Navigation Tabs */}
      <div
        style={{
          padding: '6px 14px',
          backgroundColor: palette.panelAlt,
          borderBottom: `1px solid ${palette.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            gap: 4,
            backgroundColor: palette.bg,
            padding: 3,
            borderRadius: 8,
            border: `1px solid ${palette.border}`,
          }}
        >
          <button
            type="button"
            data-testid="journal-tab-overview"
            onClick={() => setSubTab('overview')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 12px',
              borderRadius: 6,
              border: 'none',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
              backgroundColor: subTab === 'overview' ? '#0284C7' : 'transparent',
              color: subTab === 'overview' ? '#FFFFFF' : palette.textSub,
            }}
          >
            <TrendingUp size={13} />
            <span>Overview &amp; Graphs</span>
          </button>
          <button
            type="button"
            data-testid="journal-tab-calendar"
            onClick={() => setSubTab('calendar')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 12px',
              borderRadius: 6,
              border: 'none',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
              backgroundColor: subTab === 'calendar' ? '#0284C7' : 'transparent',
              color: subTab === 'calendar' ? '#FFFFFF' : palette.textSub,
            }}
          >
            <CalendarDays size={13} />
            <span>Calendar (Month / Week)</span>
          </button>
          <button
            type="button"
            data-testid="journal-tab-trades"
            onClick={() => setSubTab('trades')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 12px',
              borderRadius: 6,
              border: 'none',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
              backgroundColor: subTab === 'trades' ? '#0284C7' : 'transparent',
              color: subTab === 'trades' ? '#FFFFFF' : palette.textSub,
            }}
          >
            <ListChecks size={13} />
            <span>Trade Log &amp; Notes ({filteredEntries.length})</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11 }}>
          {dayFilter && (
            <button
              type="button"
              onClick={() => setDayFilter('')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '3px 8px',
                borderRadius: 5,
                backgroundColor: 'rgba(2, 132, 199, 0.2)',
                border: '1px solid rgba(2, 132, 199, 0.5)',
                color: '#38BDF8',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              <span>Day: {dayFilter}</span>
              <X size={12} />
            </button>
          )}
          {journalEntries.length > 0 &&
            (confirmClear ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: palette.red, fontSize: 11 }}>Clear all?</span>
                <button
                  type="button"
                  onClick={() => {
                    clearJournalEntries();
                    setConfirmClear(false);
                  }}
                  style={{
                    padding: '2px 8px',
                    borderRadius: 4,
                    border: 'none',
                    backgroundColor: palette.red,
                    color: '#FFFFFF',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Yes
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  style={{
                    padding: '2px 8px',
                    borderRadius: 4,
                    border: `1px solid ${palette.border}`,
                    backgroundColor: palette.card,
                    color: palette.textSub,
                    fontSize: 10.5,
                    cursor: 'pointer',
                  }}
                >
                  No
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: palette.textMuted,
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                Clear Journal
              </button>
            ))}
        </div>
      </div>

      {/* Main Content */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        {currencyBreakdown.isMixed && (
          <div
            data-testid="journal-mixed-currency-banner"
            style={{
              padding: '6px 14px',
              backgroundColor: 'rgba(245, 158, 11, 0.12)',
              borderBottom: '1px solid rgba(245, 158, 11, 0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              fontSize: 11,
              color: palette.text,
              flexShrink: 0,
            }}
          >
            <span>
              Mixed USD ({currencyBreakdown.usdCount}T: {formatSignedMoney(currencyBreakdown.usdPnl, '$', 2)}) &amp; INR (
              {currencyBreakdown.inrCount}T: {formatSignedMoney(currencyBreakdown.inrPnl, '₹', 2)}). Select one currency for exact curve &amp; KPI math:
            </span>
            <div style={{ display: 'inline-flex', gap: 6 }}>
              <button
                type="button"
                onClick={() => setCurrencyFilter('USD')}
                style={{
                  padding: '2px 8px',
                  borderRadius: 4,
                  border: '1px solid rgba(56, 189, 248, 0.5)',
                  backgroundColor: 'rgba(2, 132, 199, 0.18)',
                  color: '#38BDF8',
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Isolate $ USD
              </button>
              <button
                type="button"
                onClick={() => setCurrencyFilter('INR')}
                style={{
                  padding: '2px 8px',
                  borderRadius: 4,
                  border: '1px solid rgba(52, 211, 153, 0.5)',
                  backgroundColor: 'rgba(16, 185, 129, 0.18)',
                  color: '#34D399',
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Isolate ₹ INR
              </button>
            </div>
          </div>
        )}
        {subTab === 'overview' && (
          <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* 6 Institutional KPI Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 10 }}>
              <div style={{ padding: 12, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 10.5, color: palette.textMuted, fontWeight: 600, textTransform: 'uppercase' }}>
                  Net P&amp;L
                </div>
                <div
                  data-testid="journal-kpi-net-pnl"
                  style={{
                    fontSize: currencyBreakdown.isMixed ? 14 : 20,
                    fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                    fontWeight: 700,
                    marginTop: 4,
                    color: currencyBreakdown.isMixed
                      ? palette.text
                      : stats.totalPnl >= 0
                        ? palette.green
                        : palette.red,
                  }}
                >
                  {currencyBreakdown.isMixed
                    ? `${formatSignedMoney(currencyBreakdown.usdPnl, '$', 2)} · ${formatSignedMoney(currencyBreakdown.inrPnl, '₹', 2)}`
                    : formatSignedMoney(stats.totalPnl, summaryCurrencySym, 2)}
                </div>
                <div style={{ fontSize: 10.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: palette.textSub, marginTop: 4 }}>
                  W: +{summaryCurrencySym}{stats.grossWin.toFixed(0)} · L: -{summaryCurrencySym}{stats.grossLoss.toFixed(0)}
                </div>
              </div>

              <div style={{ padding: 12, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 10.5, color: palette.textMuted, fontWeight: 600, textTransform: 'uppercase' }}>
                  Win Rate
                </div>
                <div style={{ fontSize: 20, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', fontWeight: 700, marginTop: 4 }}>
                  {stats.winRate.toFixed(1)}%
                </div>
                <div style={{ width: '100%', height: 6, backgroundColor: palette.border, borderRadius: 99, overflow: 'hidden', marginTop: 6 }}>
                  <div style={{ height: '100%', backgroundColor: palette.green, width: `${stats.winRate}%` }} />
                </div>
                <div style={{ fontSize: 10.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: palette.textSub, marginTop: 4 }}>
                  {stats.wins} Wins · {stats.losses} Losses{stats.breakevens > 0 ? ` · ${stats.breakevens} BE` : ''}
                </div>
              </div>

              <div style={{ padding: 12, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 10.5, color: palette.textMuted, fontWeight: 600, textTransform: 'uppercase' }}>
                  Profit Factor &amp; R
                </div>
                <div
                  data-testid="journal-kpi-profit-factor"
                  style={{ fontSize: 20, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', fontWeight: 700, marginTop: 4, color: '#38BDF8' }}
                >
                  {stats.pf === Infinity ? '∞' : (stats.pf ?? 0).toFixed(2)}
                </div>
                <div
                  data-testid="journal-kpi-avg-r"
                  style={{ fontSize: 10.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: palette.textSub, marginTop: 4 }}
                >
                  {stats.rCount > 0
                    ? `Avg R: ${formatRMultiple(stats.avgR)} · Net ${formatRMultiple(stats.totalR)}`
                    : `Exp: ${formatSignedMoney(stats.expectancy, summaryCurrencySym, 2)}/trade`}
                </div>
              </div>

              <div style={{ padding: 12, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 10.5, color: palette.textMuted, fontWeight: 600, textTransform: 'uppercase' }}>
                  Max Drawdown
                </div>
                <div style={{ fontSize: 20, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', fontWeight: 700, marginTop: 4, color: '#FB7185' }}>
                  -{summaryCurrencySym}{stats.maxDd.toFixed(2)}
                </div>
                <div style={{ fontSize: 10.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: palette.textSub, marginTop: 4 }}>
                  Avg W: +{summaryCurrencySym}{stats.avgWin.toFixed(0)} / L: -{summaryCurrencySym}{stats.avgLoss.toFixed(0)}
                </div>
              </div>

              <div style={{ padding: 12, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 10.5, color: palette.textMuted, fontWeight: 600, textTransform: 'uppercase' }}>
                  Best / Worst Trade
                </div>
                <div
                  data-testid="journal-kpi-best-trade"
                  style={{
                    fontSize: 14,
                    fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                    fontWeight: 700,
                    marginTop: 5,
                    color: stats.bestTrade === null ? palette.textMuted : stats.bestTrade >= 0 ? palette.green : palette.red,
                  }}
                >
                  {stats.bestTrade === null ? '—' : formatSignedMoney(stats.bestTrade, summaryCurrencySym, 2)}
                </div>
                <div
                  data-testid="journal-kpi-worst-trade"
                  style={{
                    fontSize: 14,
                    fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                    fontWeight: 700,
                    marginTop: 2,
                    color: stats.worstTrade === null ? palette.textMuted : stats.worstTrade >= 0 ? palette.green : palette.red,
                  }}
                >
                  {stats.worstTrade === null ? '—' : formatSignedMoney(stats.worstTrade, summaryCurrencySym, 2)}
                </div>
              </div>

              <div style={{ padding: 12, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 10.5, color: palette.textMuted, fontWeight: 600, textTransform: 'uppercase' }}>
                  Streaks &amp; Grade
                </div>
                <div style={{ fontSize: 20, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', fontWeight: 700, marginTop: 4, color: palette.amber }}>
                  {stats.avgRating.toFixed(1)} ★
                </div>
                <div style={{ fontSize: 10.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: palette.textSub, marginTop: 4 }}>
                  Max Streak: {stats.maxWinStreak} · Cur: {stats.curWinStreak}
                </div>
              </div>
            </div>

            {/* Row 2 Graphs */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 14 }}>
              <div style={{ padding: 14, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <TrendingUp size={15} color={palette.green} />
                    <span>Cumulative P&amp;L Equity Curve</span>
                  </div>
                  <div style={{ fontSize: 11, color: palette.textMuted, marginTop: 2 }}>
                    Realized growth across {stats.total} chronological trades
                  </div>
                </div>
                <EquityCurveGraph entries={periodEntries} palette={palette} currencySym={summaryCurrencySym} />
              </div>

              <div style={{ padding: 14, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <BarChart3 size={15} color="#38BDF8" />
                      <span>Periodic P&amp;L Breakdown</span>
                    </div>
                    <div style={{ fontSize: 11, color: palette.textMuted, marginTop: 2 }}>
                      Track performance by Week, Month, or Day
                    </div>
                  </div>
                  <div
                    style={{
                      display: 'inline-flex',
                      gap: 2,
                      backgroundColor: palette.bg,
                      padding: 2,
                      borderRadius: 6,
                      border: `1px solid ${palette.border}`,
                    }}
                  >
                    {(['weekly', 'monthly', 'daily'] as const).map((g) => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => setBarGranularity(g)}
                        style={{
                          padding: '3px 8px',
                          borderRadius: 4,
                          border: 'none',
                          fontSize: 10.5,
                          fontWeight: 600,
                          textTransform: 'capitalize',
                          cursor: 'pointer',
                          backgroundColor: barGranularity === g ? '#0284C7' : 'transparent',
                          color: barGranularity === g ? '#FFFFFF' : palette.textSub,
                        }}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                </div>
                <PeriodBarGraph
                  entries={periodEntries}
                  granularity={barGranularity}
                  palette={palette}
                  currencySym={summaryCurrencySym}
                />
              </div>
            </div>

            {/* Row 3 Breakdowns: Day of Week + Setup + Emotion */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
              <div style={{ padding: 14, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 10 }}>Performance by Day of Week</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {weekdayStats.map((w) => {
                    const pct = Math.min(100, (Math.abs(w.pnl) / maxWeekdayAbs) * 100);
                    return (
                      <div
                        key={w.name}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '40px 1fr 105px',
                          alignItems: 'center',
                          gap: 8,
                          fontSize: 11.5,
                        }}
                      >
                        <span style={{ color: palette.textSub, fontWeight: 500 }}>{w.name}</span>
                        <div style={{ height: 11, backgroundColor: palette.bg, borderRadius: 4, overflow: 'hidden' }}>
                          <div
                            style={{
                              height: '100%',
                              borderRadius: 4,
                              backgroundColor: w.pnl >= 0 ? palette.green : palette.red,
                              width: `${w.count > 0 ? Math.max(4, pct) : 0}%`,
                            }}
                          />
                        </div>
                        <span
                          style={{
                            textAlign: 'right',
                            fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                            fontSize: 11,
                            color: w.count === 0 ? palette.textMuted : w.pnl >= 0 ? '#34D399' : '#FB7185',
                          }}
                        >
                          {w.count > 0 ? `${formatSignedMoney(w.pnl, summaryCurrencySym, 0)} (${w.count}T)` : '—'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div style={{ padding: 14, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 10 }}>Setup Performance Breakdown</div>
                {setupStats.length === 0 ? (
                  <div style={{ fontSize: 12, color: palette.textMuted, padding: '24px 0', textAlign: 'center' }}>
                    No setups recorded in this period.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 195, overflowY: 'auto' }}>
                    {setupStats.map((s) => (
                      <div
                        key={s.setup}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px 10px',
                          borderRadius: 7,
                          backgroundColor: palette.bg,
                          border: `1px solid ${palette.border}`,
                          fontSize: 11.5,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontWeight: 600 }}>{s.setup}</span>
                          <span style={{ fontSize: 10.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: palette.textMuted }}>
                            {s.count}T · {((s.wins / s.count) * 100).toFixed(0)}% Win
                          </span>
                        </div>
                        <span style={{ fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', fontWeight: 700, color: s.pnl >= 0 ? palette.green : palette.red }}>
                          {formatSignedMoney(s.pnl, summaryCurrencySym, 2)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ padding: 14, borderRadius: 10, backgroundColor: palette.card, border: `1px solid ${palette.border}` }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 10 }}>Psychology / Emotion Breakdown</div>
                {emotionStats.length === 0 ? (
                  <div style={{ fontSize: 12, color: palette.textMuted, padding: '24px 0', textAlign: 'center' }}>
                    No emotions logged in this period.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 195, overflowY: 'auto' }}>
                    {emotionStats.map((em) => (
                      <div
                        key={em.emotion}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px 10px',
                          borderRadius: 7,
                          backgroundColor: palette.bg,
                          border: `1px solid ${palette.border}`,
                          fontSize: 11.5,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontWeight: 600 }}>{em.emotion}</span>
                          <span style={{ fontSize: 10.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', color: palette.textMuted }}>
                            {em.count}T · {((em.wins / em.count) * 100).toFixed(0)}% Win
                          </span>
                        </div>
                        <span style={{ fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums', fontWeight: 700, color: em.pnl >= 0 ? palette.green : palette.red }}>
                          {formatSignedMoney(em.pnl, summaryCurrencySym, 2)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {subTab === 'calendar' && (
          <MonthlyCalendarView
            entries={periodEntries}
            palette={palette}
            currencySym={summaryCurrencySym}
            onSelectDayTrades={(dayKey) => {
              setDayFilter(dayKey);
              setSubTab('trades');
            }}
          />
        )}

        {subTab === 'trades' && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
            {/* Search & Filters Strip */}
            <div
              style={{
                padding: '6px 14px',
                backgroundColor: palette.panelAlt,
                borderBottom: `1px solid ${palette.border}`,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
                flexShrink: 0,
              }}
            >
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <Search size={13} color={palette.textMuted} style={{ position: 'absolute', left: 8, pointerEvents: 'none' }} />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search symbol, setup, notes..."
                  style={{
                    width: 210,
                    backgroundColor: palette.bg,
                    border: `1px solid ${palette.border}`,
                    borderRadius: 6,
                    padding: '4px 8px 4px 26px',
                    fontSize: 11.5,
                    color: palette.text,
                    outline: 'none',
                  }}
                />
              </div>

              <div style={{ display: 'inline-flex', backgroundColor: palette.bg, borderRadius: 6, border: `1px solid ${palette.border}`, padding: 2, gap: 2 }}>
                {(['ALL', 'LONG', 'SHORT'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSideFilter(s)}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 4,
                      border: 'none',
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      backgroundColor: sideFilter === s ? '#0284C7' : 'transparent',
                      color: sideFilter === s ? '#FFFFFF' : palette.textSub,
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>

              <div style={{ display: 'inline-flex', backgroundColor: palette.bg, borderRadius: 6, border: `1px solid ${palette.border}`, padding: 2, gap: 2 }}>
                {(['ALL', 'WIN', 'LOSS'] as const).map((o) => (
                  <button
                    key={o}
                    type="button"
                    onClick={() => setOutcomeFilter(o)}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 4,
                      border: 'none',
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      backgroundColor: outcomeFilter === o ? '#0284C7' : 'transparent',
                      color: outcomeFilter === o ? '#FFFFFF' : palette.textSub,
                    }}
                  >
                    {o === 'ALL' ? 'All P&L' : o === 'WIN' ? 'Wins' : 'Losses'}
                  </button>
                ))}
              </div>

              <div style={{ display: 'inline-flex', backgroundColor: palette.bg, borderRadius: 6, border: `1px solid ${palette.border}`, padding: 2, gap: 2 }}>
                {(['ALL', 'paper', 'live', 'manual'] as const).map((src) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setSourceFilter(src)}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 4,
                      border: 'none',
                      fontSize: 10.5,
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      cursor: 'pointer',
                      backgroundColor: sourceFilter === src ? '#0284C7' : 'transparent',
                      color: sourceFilter === src ? '#FFFFFF' : palette.textSub,
                    }}
                  >
                    {src}
                  </button>
                ))}
              </div>
            </div>

            {/* Table + Post-Trade Review Inspector */}
            <div style={{ flex: 1, display: 'flex', minHeight: 0, overflow: 'hidden' }}>
              <div style={{ flex: 1, overflow: 'auto', minWidth: 0 }}>
                {filteredEntries.length === 0 ? (
                  <div
                    style={{
                      height: '100%',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      textAlign: 'center',
                      padding: 24,
                      gap: 8,
                    }}
                  >
                    <NotebookPen size={28} color={palette.textMuted} />
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      {journalEntries.length === 0
                        ? 'Aapka Trading Journal abhi khali hai'
                        : 'Is filter/period mein koi trade nahi mila'}
                    </div>
                    <div style={{ fontSize: 11.5, color: palette.textSub, maxWidth: 420 }}>
                      Upar <strong>+ Log Manual Trade</strong> se entry karein ya{' '}
                      <strong style={{ color: '#34D399' }}>Import Paper / Live</strong> se closed trades 1 click mein laayein.
                    </div>
                  </div>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>
                    <thead
                      style={{
                        position: 'sticky',
                        top: 0,
                        backgroundColor: palette.panel,
                        borderBottom: `1px solid ${palette.border}`,
                        fontSize: 10,
                        fontFamily: 'inherit',
                        color: palette.textMuted,
                        textTransform: 'uppercase',
                      }}
                    >
                      <tr>
                        <th style={{ padding: '8px 12px', textAlign: 'left' }}>Exit Time</th>
                        <th style={{ padding: '8px 8px', textAlign: 'left' }}>Source</th>
                        <th style={{ padding: '8px 8px', textAlign: 'left' }}>Symbol</th>
                        <th style={{ padding: '8px 8px', textAlign: 'center' }}>Side</th>
                        <th style={{ padding: '8px 8px', textAlign: 'right' }}>Qty</th>
                        <th style={{ padding: '8px 8px', textAlign: 'right' }}>Entry → Exit</th>
                        <th style={{ padding: '8px 8px', textAlign: 'right' }}>Net P&amp;L</th>
                        <th style={{ padding: '8px 8px', textAlign: 'left' }}>Setup</th>
                        <th style={{ padding: '8px 8px', textAlign: 'left' }}>Emotion</th>
                        <th style={{ padding: '8px 8px', textAlign: 'left' }}>Rating</th>
                        <th style={{ padding: '8px 8px', textAlign: 'center' }}>Del</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredEntries.slice(0, visibleRowLimit).map((entry) => {
                        const active = selectedEntry?.id === entry.id;
                        const netPnl = safeFinite(entry.netPnl);
                        const pnlPct = safeFinite(entry.pnlPct);
                        const win = netPnl >= 0;
                        return (
                          <tr
                            key={entry.id}
                            onClick={() => setSelectedId(entry.id)}
                            style={{
                              borderBottom: `1px solid ${palette.border}`,
                              cursor: 'pointer',
                              backgroundColor: active ? 'rgba(2, 132, 199, 0.14)' : 'transparent',
                            }}
                          >
                            <td style={{ padding: '8px 12px', color: palette.textSub, fontSize: 11 }}>
                              {formatDateTime(entry.exitTime)}
                            </td>
                            <td style={{ padding: '8px 8px' }}>
                              <span
                                style={{
                                  padding: '2px 6px',
                                  borderRadius: 4,
                                  fontSize: 9.5,
                                  fontWeight: 700,
                                  textTransform: 'uppercase',
                                  backgroundColor:
                                    entry.source === 'paper'
                                      ? 'rgba(16, 185, 129, 0.18)'
                                      : entry.source === 'live'
                                        ? 'rgba(245, 158, 11, 0.2)'
                                        : 'rgba(2, 132, 199, 0.2)',
                                  color:
                                    entry.source === 'paper'
                                      ? '#34D399'
                                      : entry.source === 'live'
                                        ? '#FBBF24'
                                        : '#38BDF8',
                                }}
                              >
                                {entry.source}
                              </span>
                            </td>
                            <td style={{ padding: '8px 8px', fontWeight: 700 }}>{entry.symbol}</td>
                            <td style={{ padding: '8px 8px', textAlign: 'center' }}>
                              <span
                                style={{
                                  padding: '2px 6px',
                                  borderRadius: 4,
                                  fontSize: 9.5,
                                  fontWeight: 700,
                                  backgroundColor:
                                    entry.side === 'LONG' ? 'rgba(16, 185, 129, 0.18)' : 'rgba(244, 63, 94, 0.18)',
                                  color: entry.side === 'LONG' ? '#34D399' : '#FB7185',
                                }}
                              >
                                {entry.side}
                              </span>
                            </td>
                            <td style={{ padding: '8px 8px', textAlign: 'right' }}>{entry.qty}</td>
                            <td style={{ padding: '8px 8px', textAlign: 'right', color: palette.textSub }}>
                              {formatPriceCompact(entry.entryPrice)} → {formatPriceCompact(entry.exitPrice)}
                            </td>
                            <td
                              style={{
                                padding: '8px 8px',
                                textAlign: 'right',
                                fontWeight: 700,
                                color: win ? palette.green : palette.red,
                              }}
                            >
                              {formatSignedMoney(netPnl, currencySymbolOf(resolveEntryCurrencyCode(entry)), 2)}{' '}
                              <span style={{ fontSize: 10, opacity: 0.8 }}>
                                ({pnlPct >= 0 ? '+' : ''}{pnlPct.toFixed(1)}%)
                              </span>
                              {typeof entry.rMultiple === 'number' && Number.isFinite(entry.rMultiple) && (
                                <span
                                  style={{
                                    marginLeft: 5,
                                    padding: '1px 4px',
                                    borderRadius: 4,
                                    fontSize: 9.5,
                                    backgroundColor:
                                      entry.rMultiple >= 0 ? 'rgba(16,185,129,0.16)' : 'rgba(244,63,94,0.16)',
                                    color: entry.rMultiple >= 0 ? '#34D399' : '#FB7185',
                                  }}
                                >
                                  {formatRMultiple(entry.rMultiple)}
                                </span>
                              )}
                            </td>
                            <td style={{ padding: '8px 8px', fontFamily: 'inherit' }}>{entry.setup}</td>
                            <td style={{ padding: '8px 8px', fontFamily: 'inherit', color: palette.textSub }}>
                              {entry.emotion}
                            </td>
                            <td style={{ padding: '8px 8px', color: palette.amber }}>{'★'.repeat(Math.min(5, Math.max(1, Math.round(safeFinite(entry.rating, 3)))))}</td>
                            <td style={{ padding: '8px 8px', textAlign: 'center' }}>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  deleteJournalEntry(entry.id);
                                }}
                                style={{
                                  background: 'transparent',
                                  border: 'none',
                                  color: palette.textMuted,
                                  cursor: 'pointer',
                                  padding: 4,
                                }}
                                title="Delete Trade"
                              >
                                <Trash2 size={14} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                      {filteredEntries.length > visibleRowLimit && (
                        <tr>
                          <td colSpan={11} style={{ padding: '10px 12px', textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => setVisibleRowLimit((n) => n + 150)}
                              style={{
                                padding: '5px 12px',
                                borderRadius: 6,
                                border: `1px solid ${palette.border}`,
                                backgroundColor: palette.panel,
                                color: '#38BDF8',
                                fontSize: 11,
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              Load more ({filteredEntries.length - visibleRowLimit} remaining)
                            </button>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                )}
              </div>

              {/* Right Post-Trade Review & Notes Inspector */}
              <aside
                style={{
                  width: 310,
                  backgroundColor: palette.panel,
                  borderLeft: `1px solid ${palette.border}`,
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  overflowY: 'auto',
                  flexShrink: 0,
                }}
              >
                {selectedEntry ? (
                  <>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        borderBottom: `1px solid ${palette.border}`,
                        paddingBottom: 10,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 13.5, fontWeight: 700, fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums' }}>
                          {selectedEntry.symbol} · {selectedEntry.side}
                        </div>
                        <div style={{ fontSize: 11, color: palette.textMuted, marginTop: 2 }}>
                          {selectedEntry.source.toUpperCase()} · Fees:{' '}
                          {currencySymbolOf(resolveEntryCurrencyCode(selectedEntry))}
                          {selectedEntry.fees.toFixed(2)}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div
                          style={{
                            fontSize: 14,
                            fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                            fontWeight: 700,
                            color: selectedEntry.netPnl >= 0 ? palette.green : palette.red,
                          }}
                        >
                          {formatSignedMoney(
                            selectedEntry.netPnl,
                            currencySymbolOf(resolveEntryCurrencyCode(selectedEntry)),
                            2,
                          )}
                        </div>
                        {typeof selectedEntry.rMultiple === 'number' && Number.isFinite(selectedEntry.rMultiple) && (
                          <div
                            data-testid="journal-inspector-r-badge"
                            style={{
                              fontSize: 11,
                              fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                              fontWeight: 700,
                              color: selectedEntry.rMultiple >= 0 ? '#34D399' : '#FB7185',
                            }}
                          >
                            {formatRMultiple(selectedEntry.rMultiple)}
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                        <span style={{ color: palette.textMuted, fontWeight: 600 }}>
                          Planned Risk ({currencySymbolOf(resolveEntryCurrencyCode(selectedEntry))}) → R-Multiple
                        </span>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          data-testid="journal-inspector-planned-risk"
                          placeholder="e.g. 200"
                          value={
                            typeof selectedEntry.plannedRisk === 'number' && selectedEntry.plannedRisk > 0
                              ? String(selectedEntry.plannedRisk)
                              : ''
                          }
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            updateJournalEntry(selectedEntry.id, {
                              plannedRisk: Number.isFinite(val) && val > 0 ? val : null,
                            });
                          }}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 6,
                            backgroundColor: palette.bg,
                            border: `1px solid ${palette.border}`,
                            color: palette.text,
                            fontSize: 12,
                          }}
                        />
                      </label>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <span style={{ color: palette.textMuted, fontWeight: 600 }}>Chart Snapshot</span>
                          <button
                            type="button"
                            data-testid="journal-capture-snapshot-btn"
                            disabled={capturingSnapshot}
                            onClick={handleCaptureSnapshotForSelected}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '3px 8px',
                              borderRadius: 5,
                              backgroundColor: 'rgba(2, 132, 199, 0.16)',
                              border: '1px solid rgba(56, 189, 248, 0.45)',
                              color: '#38BDF8',
                              fontSize: 10.5,
                              fontWeight: 600,
                              cursor: capturingSnapshot ? 'wait' : 'pointer',
                            }}
                          >
                            <Camera size={12} />
                            <span>{capturingSnapshot ? 'Capturing...' : 'Capture Chart'}</span>
                          </button>
                        </div>
                        {selectedEntry.screenshotDataUrl ? (
                          <div style={{ position: 'relative' }}>
                            <img
                              data-testid="journal-snapshot-thumb"
                              src={selectedEntry.screenshotDataUrl}
                              alt={`${selectedEntry.symbol} chart snapshot`}
                              onClick={() => setLightboxImageUrl(selectedEntry.screenshotDataUrl || null)}
                              style={{
                                width: '100%',
                                height: 118,
                                objectFit: 'cover',
                                borderRadius: 7,
                                border: `1px solid ${palette.borderStrong}`,
                                cursor: 'zoom-in',
                                display: 'block',
                              }}
                            />
                            <button
                              type="button"
                              title="Remove snapshot"
                              onClick={() => updateJournalEntry(selectedEntry.id, { screenshotDataUrl: null })}
                              style={{
                                position: 'absolute',
                                top: 6,
                                right: 6,
                                width: 22,
                                height: 22,
                                borderRadius: 99,
                                border: 'none',
                                backgroundColor: 'rgba(2, 6, 15, 0.78)',
                                color: '#E2E8F0',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                              }}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        ) : (
                          <div
                            style={{
                              padding: '10px 8px',
                              borderRadius: 6,
                              border: `1px dashed ${palette.border}`,
                              color: palette.textMuted,
                              fontSize: 10.5,
                              textAlign: 'center',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 6,
                            }}
                          >
                            <ImageIcon size={13} />
                            <span>Click &quot;Capture Chart&quot; to save setup image</span>
                          </div>
                        )}
                      </div>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                        <span style={{ color: palette.textMuted, fontWeight: 600 }}>Setup Tag</span>
                        <select
                          value={selectedEntry.setup}
                          onChange={(e) => updateJournalEntry(selectedEntry.id, { setup: e.target.value })}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 6,
                            backgroundColor: palette.bg,
                            border: `1px solid ${palette.border}`,
                            color: palette.text,
                            fontSize: 12,
                          }}
                        >
                          {SETUP_TAGS.map((tag) => (
                            <option key={tag} value={tag}>
                              {tag}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                        <span style={{ color: palette.textMuted, fontWeight: 600 }}>Emotion / State</span>
                        <select
                          value={selectedEntry.emotion}
                          onChange={(e) => updateJournalEntry(selectedEntry.id, { emotion: e.target.value })}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 6,
                            backgroundColor: palette.bg,
                            border: `1px solid ${palette.border}`,
                            color: palette.text,
                            fontSize: 12,
                          }}
                        >
                          {EMOTION_TAGS.map((em) => (
                            <option key={em} value={em}>
                              {em}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                        <span style={{ color: palette.textMuted, fontWeight: 600 }}>Execution Rating</span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {([1, 2, 3, 4, 5] as const).map((star) => (
                            <button
                              key={star}
                              type="button"
                              onClick={() => updateJournalEntry(selectedEntry.id, { rating: star })}
                              style={{
                                background: 'transparent',
                                border: 'none',
                                cursor: 'pointer',
                                padding: 2,
                                color: star <= selectedEntry.rating ? palette.amber : palette.textMuted,
                              }}
                            >
                              <Star size={16} fill={star <= selectedEntry.rating ? palette.amber : 'none'} />
                            </button>
                          ))}
                        </div>
                      </div>

                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                        <span style={{ color: palette.textMuted, fontWeight: 600 }}>Post-Trade Review &amp; Lessons</span>
                        <textarea
                          rows={7}
                          value={selectedEntry.notes}
                          onChange={(e) => updateJournalEntry(selectedEntry.id, { notes: e.target.value })}
                          placeholder="Entry reason, confluence, mistakes, aur next improvement..."
                          style={{
                            padding: 8,
                            borderRadius: 6,
                            backgroundColor: palette.bg,
                            border: `1px solid ${palette.border}`,
                            color: palette.text,
                            fontSize: 12,
                            resize: 'vertical',
                            lineHeight: 1.5,
                          }}
                        />
                      </label>
                    </div>
                  </>
                ) : (
                  <div style={{ fontSize: 12, color: palette.textMuted, textAlign: 'center', marginTop: 32 }}>
                    Kisi bhi trade par click karein review &amp; notes edit karne ke liye.
                  </div>
                )}
              </aside>
            </div>
          </div>
        )}
      </div>

      {/* Log Manual Trade Modal */}
      {showAddForm && (
        <div
          data-testid="journal-manual-modal"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1350,
            backgroundColor: 'rgba(2, 6, 15, 0.72)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddForm(false);
          }}
        >
          <form
            onSubmit={handleSaveManualTrade}
            style={{
              width: 'min(520px, 95vw)',
              backgroundColor: palette.panel,
              border: `1px solid ${palette.borderStrong}`,
              borderRadius: 12,
              padding: 18,
              color: palette.text,
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.55)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                <NotebookPen size={16} color="#38BDF8" />
                <span>Log Manual Trade</span>
              </div>
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                style={{ background: 'transparent', border: 'none', color: palette.textSub, cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Symbol</span>
                <input
                  type="text"
                  data-testid="journal-form-symbol"
                  value={formSymbol}
                  onChange={(e) => setFormSymbol(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Side</span>
                <select
                  data-testid="journal-form-side"
                  value={formSide}
                  onChange={(e) => setFormSide(e.target.value as 'LONG' | 'SHORT')}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                >
                  <option value="LONG">LONG</option>
                  <option value="SHORT">SHORT</option>
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Qty / Lots</span>
                <input
                  type="number"
                  step="any"
                  data-testid="journal-form-qty"
                  value={formQty}
                  onChange={(e) => setFormQty(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                />
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Entry Price</span>
                <input
                  type="number"
                  step="any"
                  data-testid="journal-form-entry"
                  value={formEntryPx}
                  onChange={(e) => setFormEntryPx(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Exit Price</span>
                <input
                  type="number"
                  step="any"
                  data-testid="journal-form-exit"
                  value={formExitPx}
                  onChange={(e) => setFormExitPx(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Stop Loss (for R)</span>
                <input
                  type="number"
                  step="any"
                  data-testid="journal-form-sl"
                  placeholder="Optional"
                  value={formStopLossPx}
                  onChange={(e) => setFormStopLossPx(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Currency / Fees</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <select
                    data-testid="journal-form-currency"
                    value={formCurrency}
                    onChange={(e) => setFormCurrency(e.target.value as 'AUTO' | 'USD' | 'INR')}
                    style={{ width: 64, padding: '6px 4px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text, fontSize: 11 }}
                  >
                    <option value="AUTO">Auto</option>
                    <option value="USD">$ USD</option>
                    <option value="INR">₹ INR</option>
                  </select>
                  <input
                    type="number"
                    step="any"
                    value={formFees}
                    onChange={(e) => setFormFees(e.target.value)}
                    style={{ flex: 1, minWidth: 0, padding: '6px 6px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                  />
                </div>
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Entry Time</span>
                <input
                  type="datetime-local"
                  value={formEntryTime}
                  onChange={(e) => setFormEntryTime(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Exit Time</span>
                <input
                  type="datetime-local"
                  value={formExitTime}
                  onChange={(e) => setFormExitTime(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                />
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Setup</span>
                <select
                  value={formSetup}
                  onChange={(e) => setFormSetup(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                >
                  {SETUP_TAGS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Emotion</span>
                <select
                  value={formEmotion}
                  onChange={(e) => setFormEmotion(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                >
                  {EMOTION_TAGS.map((em) => (
                    <option key={em} value={em}>
                      {em}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span style={{ color: palette.textMuted }}>Rating</span>
                <select
                  value={formRating}
                  onChange={(e) => setFormRating(Number(e.target.value) as 1 | 2 | 3 | 4 | 5)}
                  style={{ padding: '6px 8px', borderRadius: 6, backgroundColor: palette.bg, border: `1px solid ${palette.border}`, color: palette.text }}
                >
                  {[5, 4, 3, 2, 1].map((r) => (
                    <option key={r} value={r}>
                      {'★'.repeat(r)} ({r})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              <span style={{ color: palette.textMuted }}>Notes / Setup Reason</span>
              <textarea
                rows={3}
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                placeholder="Trade thesis, SL/TP rationale, ya execution feedback..."
                style={{
                  padding: 8,
                  borderRadius: 6,
                  backgroundColor: palette.bg,
                  border: `1px solid ${palette.border}`,
                  color: palette.text,
                  fontSize: 12,
                  resize: 'none',
                }}
              />
            </label>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <button
                type="button"
                data-testid="journal-form-capture-btn"
                disabled={capturingSnapshot}
                onClick={handleCaptureSnapshotForForm}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 10px',
                  borderRadius: 6,
                  backgroundColor: 'rgba(2, 132, 199, 0.14)',
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                  color: '#38BDF8',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: capturingSnapshot ? 'wait' : 'pointer',
                }}
              >
                <Camera size={13} />
                <span>{formSnapshotUrl ? 'Chart Snapshot Attached ✓' : 'Attach Current Chart Snapshot'}</span>
              </button>
              {formSnapshotUrl && (
                <button
                  type="button"
                  onClick={() => setFormSnapshotUrl(null)}
                  style={{ background: 'transparent', border: 'none', color: palette.textMuted, fontSize: 11, cursor: 'pointer' }}
                >
                  Remove
                </button>
              )}
            </div>

            {/* Live P&L & R-Multiple Preview */}
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                backgroundColor: palette.bg,
                border: `1px solid ${palette.border}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 12,
                fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span style={{ color: palette.textMuted, fontFamily: 'inherit' }}>Estimated Net P&amp;L</span>
              <strong style={{ color: previewNumbers.net >= 0 ? palette.green : palette.red }}>
                {formatSignedMoney(previewNumbers.net, currencySymbolOf(previewNumbers.resolvedCurrency), 2)} (
                {previewNumbers.pct >= 0 ? '+' : ''}{previewNumbers.pct.toFixed(2)}%)
                {previewNumbers.rMultiple !== null ? ` · ${formatRMultiple(previewNumbers.rMultiple)}` : ''}
              </strong>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                style={{
                  padding: '7px 14px',
                  borderRadius: 6,
                  border: `1px solid ${palette.border}`,
                  backgroundColor: 'transparent',
                  color: palette.textSub,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="journal-form-submit"
                style={{
                  padding: '7px 16px',
                  borderRadius: 6,
                  border: 'none',
                  backgroundColor: '#0284C7',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Save to Journal
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Snapshot Lightbox Preview */}
      {lightboxImageUrl && (
        <div
          data-testid="journal-snapshot-lightbox"
          onClick={() => setLightboxImageUrl(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1450,
            backgroundColor: 'rgba(2, 6, 15, 0.86)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            cursor: 'zoom-out',
          }}
        >
          <img
            src={lightboxImageUrl}
            alt="Trade chart snapshot"
            style={{
              maxWidth: '92vw',
              maxHeight: '88vh',
              borderRadius: 10,
              border: `1px solid ${palette.borderStrong}`,
              boxShadow: '0 24px 72px rgba(0,0,0,0.65)',
            }}
          />
        </div>
      )}
    </div>
  );
};
