import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clock,
  Eye,
  EyeOff,
  Filter,
  RefreshCw,
  Search,
  Settings,
  X,
} from 'lucide-react';
import {
  abbreviateEconomicEventTitle,
  buildOfficialMacroSchedule,
  classifyEconomicEventCategory,
  compareEconomicActualVsForecast,
  findNextUpcomingEconomicEvent,
  formatEconomicCountdown,
  formatEconomicCountdownHms,
  getEconomicImpactColor,
  mergeEconomicNewsEvents,
  parseEconomicNumericValue,
  type EconomicEventCategory,
  type EconomicNewsEvent,
  type EconomicNewsImpact,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import { alertAudioManager } from '../../utils/alert-audio';
import { resolveEffectiveIanaTimezone, resolveExchangeIanaTimezone } from '../../utils/timezones';

const EconomicNewsSettingsModal = lazy(() =>
  import('../settings/EconomicNewsSettingsModal').then((m) => ({
    default: m.EconomicNewsSettingsModal,
  })),
);

const ALL_CURRENCIES = ['AUD', 'CAD', 'CHF', 'CNY', 'EUR', 'GBP', 'INR', 'JPY', 'NZD', 'USD'] as const;

const LEFT_EVENT_TYPES: ReadonlyArray<{ id: EconomicEventCategory; label: string }> = [
  { id: 'growth', label: 'Growth' },
  { id: 'inflation', label: 'Inflation' },
  { id: 'employment', label: 'Employment' },
  { id: 'central_bank', label: 'Central Bank' },
  { id: 'bonds', label: 'Bonds' },
];

const RIGHT_EVENT_TYPES: ReadonlyArray<{ id: EconomicEventCategory; label: string }> = [
  { id: 'housing', label: 'Housing' },
  { id: 'consumer_surveys', label: 'Consumer Surveys' },
  { id: 'business_surveys', label: 'Business Surveys' },
  { id: 'speeches', label: 'Speeches' },
  { id: 'misc', label: 'Misc' },
];

const ALL_EVENT_TYPES: ReadonlyArray<EconomicEventCategory> = [
  ...LEFT_EVENT_TYPES.map((x) => x.id),
  ...RIGHT_EVENT_TYPES.map((x) => x.id),
];

const DAY_MS = 86_400_000;
const SAVED_NEWS_ALERTS_KEY = 'iv_ecal_armed_alerts_v1';
const SAVED_CALENDAR_FILTER_KEY = 'iv_ecal_filter_v1';

// Module-level shared 1-second clock so ONLY tiny countdown badges & header clock re-render each second
// (eliminates 1Hz full-table reconciliation across 100+ rows).
const secondClockListeners = new Set<() => void>();
let secondClockTimer: number | null = null;
let sharedSecondNowMs = Date.now();

function subscribeSecondClock(cb: () => void): () => void {
  secondClockListeners.add(cb);
  if (secondClockTimer === null && typeof window !== 'undefined') {
    sharedSecondNowMs = Date.now();
    secondClockTimer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      sharedSecondNowMs = Date.now();
      for (const listener of secondClockListeners) listener();
    }, 1_000);
  }
  return () => {
    secondClockListeners.delete(cb);
    if (secondClockListeners.size === 0 && secondClockTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(secondClockTimer);
      secondClockTimer = null;
    }
  };
}

function useLiveSecondNow(): number {
  const [tickNow, setTickNow] = useState<number>(() => Date.now());
  useEffect(() => {
    setTickNow(Date.now());
    return subscribeSecondClock(() => setTickNow(sharedSecondNowMs));
  }, []);
  return tickNow;
}

const TIME12H_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const DAYKEY_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getTime12hFormatter(ianaZone: string): Intl.DateTimeFormat {
  let fmt = TIME12H_FORMATTERS.get(ianaZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: ianaZone,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
    TIME12H_FORMATTERS.set(ianaZone, fmt);
  }
  return fmt;
}

function getDayKeyFormatter(ianaZone: string): Intl.DateTimeFormat {
  let fmt = DAYKEY_FORMATTERS.get(ianaZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: ianaZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    DAYKEY_FORMATTERS.set(ianaZone, fmt);
  }
  return fmt;
}

let memoryFilterFallback: FilterState | null = null;
let memoryAlertsFallback: Record<string, boolean> | null = null;

/** Resets in-memory session fallbacks (used in tests or workspace reset). */
export function resetEconomicCalendarSessionState(): void {
  memoryFilterFallback = null;
  memoryAlertsFallback = null;
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.removeItem === 'function') {
      window.localStorage.removeItem(SAVED_CALENDAR_FILTER_KEY);
      window.localStorage.removeItem(SAVED_NEWS_ALERTS_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function loadSavedFilterState(): FilterState {
  const def = createDefaultFilterState();
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      const raw = window.localStorage.getItem(SAVED_CALENDAR_FILTER_KEY);
      if (!raw) return def;
      const parsed = JSON.parse(raw) as Partial<FilterState> | null;
      if (!parsed || typeof parsed !== 'object') return def;
      const impacts = {
        high: typeof parsed.impacts?.high === 'boolean' ? parsed.impacts.high : def.impacts.high,
        medium: typeof parsed.impacts?.medium === 'boolean' ? parsed.impacts.medium : def.impacts.medium,
        low: typeof parsed.impacts?.low === 'boolean' ? parsed.impacts.low : def.impacts.low,
        holiday: typeof parsed.impacts?.holiday === 'boolean' ? parsed.impacts.holiday : def.impacts.holiday,
      };
      const eventTypes = { ...def.eventTypes };
      if (parsed.eventTypes && typeof parsed.eventTypes === 'object') {
        for (const id of ALL_EVENT_TYPES) {
          if (typeof parsed.eventTypes[id] === 'boolean') eventTypes[id] = parsed.eventTypes[id];
        }
      }
      const currencies = { ...def.currencies };
      if (parsed.currencies && typeof parsed.currencies === 'object') {
        for (const c of ALL_CURRENCIES) {
          if (typeof parsed.currencies[c] === 'boolean') currencies[c] = parsed.currencies[c];
        }
      }
      return { impacts, eventTypes, currencies };
    }
  } catch {
    // Fall back to in-memory session state when localStorage is blocked/unavailable
  }
  return memoryFilterFallback ? cloneFilterState(memoryFilterFallback) : def;
}

function saveFilterState(state: FilterState): void {
  memoryFilterFallback = cloneFilterState(state);
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(SAVED_CALENDAR_FILTER_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore storage quota errors — memoryFilterFallback preserves state across tab switches
  }
}

function loadSavedArmedAlerts(): Record<string, boolean> {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      const raw = window.localStorage.getItem(SAVED_NEWS_ALERTS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
    }
  } catch {
    // Fall back to in-memory session state
  }
  return memoryAlertsFallback ? { ...memoryAlertsFallback } : {};
}

function saveArmedAlerts(next: Record<string, boolean>): void {
  memoryAlertsFallback = { ...next };
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(SAVED_NEWS_ALERTS_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage errors
  }
}

interface DateRangeSelection {
  startMs: number;
  endMs: number;
}

interface FilterState {
  impacts: Record<EconomicNewsImpact, boolean>;
  eventTypes: Record<EconomicEventCategory, boolean>;
  currencies: Record<string, boolean>;
}

function makeAllEventTypes(val: boolean): Record<EconomicEventCategory, boolean> {
  const out = {} as Record<EconomicEventCategory, boolean>;
  for (const id of ALL_EVENT_TYPES) out[id] = val;
  return out;
}

function makeAllCurrencies(val: boolean): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const c of ALL_CURRENCIES) out[c] = val;
  return out;
}

function createDefaultFilterState(): FilterState {
  return {
    impacts: { high: true, medium: true, low: false, holiday: true },
    eventTypes: makeAllEventTypes(true),
    currencies: makeAllCurrencies(true),
  };
}

function cloneFilterState(src: FilterState): FilterState {
  return {
    impacts: { ...src.impacts },
    eventTypes: { ...src.eventTypes },
    currencies: { ...src.currencies },
  };
}

function startOfLocalDayMs(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function endOfLocalDayMs(ts: number): number {
  const d = new Date(ts);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

function getThisWeekRange(nowMs: number): DateRangeSelection {
  const todayStart = startOfLocalDayMs(nowMs);
  const dow = new Date(todayStart).getDay(); // 0=Sun..6=Sat
  const startMs = todayStart - dow * DAY_MS;
  return { startMs, endMs: endOfLocalDayMs(startMs + 6 * DAY_MS) };
}

function getMonthRange(year: number, month0: number): DateRangeSelection {
  const startMs = new Date(year, month0, 1, 0, 0, 0, 0).getTime();
  const endMs = new Date(year, month0 + 1, 0, 23, 59, 59, 999).getTime();
  return { startMs, endMs };
}

function getLocalDayKey(ts: number, ianaZone?: string): string {
  if (ianaZone) {
    try {
      return getDayKeyFormatter(ianaZone).format(new Date(ts));
    } catch {
      // Fall back to browser local
    }
  }
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDayKeyWeekday(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return '';
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).toLocaleDateString('en-US', {
    weekday: 'short',
    timeZone: 'UTC',
  });
}

function formatDayKeyMonthDay(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return dayKey;
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatFfMonthDay(ts: number): string {
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatFfFullDate(ts: number): string {
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatFfMonthYear(year: number, month0: number): string {
  return new Date(year, month0, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

/** Authentic Forex Factory 12-hour lowercase clock (e.g. `11:47am`, `7:00pm`) honoring chart timezone */
function formatFfTime12h(ts: number, ianaZone?: string): string {
  if (ianaZone) {
    try {
      return getTime12hFormatter(ianaZone)
        .format(new Date(ts))
        .replace(/\s+/g, '')
        .toLowerCase();
    } catch {
      // Fall back to browser local
    }
  }
  const d = new Date(ts);
  const h24 = d.getHours();
  const mins = String(d.getMinutes()).padStart(2, '0');
  const suffix = h24 >= 12 ? 'pm' : 'am';
  const h12 = h24 % 12 || 12;
  return `${h12}:${mins}${suffix}`;
}

function formatRangeHeaderLabel(range: DateRangeSelection, nowMs: number): string {
  const thisWk = getThisWeekRange(nowMs);
  const lastWkStart = thisWk.startMs - 7 * DAY_MS;
  const nextWkStart = thisWk.startMs + 7 * DAY_MS;
  const sKey = getLocalDayKey(range.startMs);
  const eKey = getLocalDayKey(range.endMs);
  const span = `${formatFfMonthDay(range.startMs)} - ${formatFfMonthDay(range.endMs)}`;

  if (sKey === getLocalDayKey(thisWk.startMs) && eKey === getLocalDayKey(thisWk.endMs)) {
    return `This Week: ${span}`;
  }
  if (sKey === getLocalDayKey(lastWkStart) && eKey === getLocalDayKey(lastWkStart + 6 * DAY_MS)) {
    return `Last Week: ${span}`;
  }
  if (sKey === getLocalDayKey(nextWkStart) && eKey === getLocalDayKey(nextWkStart + 6 * DAY_MS)) {
    return `Next Week: ${span}`;
  }
  if (sKey === eKey) {
    return formatFfFullDate(range.startMs);
  }
  return span;
}

/** Isolated 1s live ticking components so the full table never re-renders at 1Hz */
const LiveHeaderClock: React.FC<{ ianaZone: string }> = React.memo(({ ianaZone }) => {
  const secNow = useLiveSecondNow();
  return <>{formatFfTime12h(secNow, ianaZone)}</>;
});
LiveHeaderClock.displayName = 'LiveHeaderClock';

const LiveNextUpCountdown: React.FC<{
  targetMs: number;
  highCol: string;
  textCol: string;
  isLight: boolean;
}> = React.memo(({ targetMs, highCol, textCol, isLight }) => {
  const secNow = useLiveSecondNow();
  const remainMs = Math.max(0, targetMs - secNow);
  const isImminent = remainMs <= 30 * 60_000;
  return (
    <span
      data-testid="ecal-live-countdown"
      style={{
        fontFamily: 'var(--font-mono, var(--font-ui))',
        fontVariantNumeric: 'tabular-nums',
        fontWeight: 800,
        fontSize: 12,
        padding: '1px 7px',
        borderRadius: 3,
        backgroundColor: isImminent
          ? 'rgba(242, 54, 69, 0.16)'
          : isLight
            ? 'rgba(15, 23, 42, 0.07)'
            : 'rgba(255, 255, 255, 0.08)',
        color: isImminent ? highCol : textCol,
      }}
    >
      {remainMs === 0 ? 'LIVE' : formatEconomicCountdownHms(remainMs)}
    </span>
  );
});
LiveNextUpCountdown.displayName = 'LiveNextUpCountdown';

const LiveRowCountdown: React.FC<{
  eventId: string;
  targetMs: number;
  isNextUp: boolean;
  highCol: string;
  upNextGreen: string;
  textMuted: string;
  isLight: boolean;
}> = React.memo(({ eventId, targetMs, isNextUp, highCol, upNextGreen, textMuted, isLight }) => {
  const secNow = useLiveSecondNow();
  const deltaMs = targetMs - secNow;
  if (deltaMs < -60_000) return null;
  const isLiveNow = deltaMs <= 0;
  const isImminent = deltaMs > 0 && deltaMs <= 30 * 60_000;
  return (
    <span
      data-testid={`ecal-row-timer-${eventId}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        flexShrink: 0,
        fontFamily: 'var(--font-mono, var(--font-ui))',
        fontVariantNumeric: 'tabular-nums',
        fontSize: 10.5,
        fontWeight: 700,
        padding: '1px 6px',
        borderRadius: 3,
        backgroundColor:
          isLiveNow || isImminent
            ? 'rgba(242, 54, 69, 0.16)'
            : isNextUp
              ? 'rgba(34, 168, 85, 0.15)'
              : isLight
                ? 'rgba(15, 23, 42, 0.06)'
                : 'rgba(255, 255, 255, 0.07)',
        color: isLiveNow || isImminent ? highCol : isNextUp ? upNextGreen : textMuted,
      }}
    >
      <Clock size={10} />
      {isLiveNow ? 'LIVE' : formatEconomicCountdownHms(deltaMs)}
    </span>
  );
});
LiveRowCountdown.displayName = 'LiveRowCountdown';

const LiveDetailCountdown: React.FC<{
  targetMs: number;
  isHoliday: boolean;
  upNextGreen: string;
  textMuted: string;
}> = React.memo(({ targetMs, isHoliday, upNextGreen, textMuted }) => {
  const secNow = useLiveSecondNow();
  const deltaMs = targetMs - secNow;
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 700,
        color: deltaMs > 0 && !isHoliday ? upNextGreen : textMuted,
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      {isHoliday
        ? 'Market Holiday (All Day)'
        : deltaMs > 0
          ? `Releases in ${formatEconomicCountdownHms(deltaMs)}`
          : deltaMs >= -60_000
            ? 'Releasing LIVE'
            : 'Released'}
    </span>
  );
});
LiveDetailCountdown.displayName = 'LiveDetailCountdown';

/** Authentic Forex Factory Impact Folder SVG (red/orange/yellow/gray folder silhouette) */
const FfImpactFolderIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 16 }) => (
  <svg
    width={size}
    height={Math.round(size * 0.82)}
    viewBox="0 0 18 14"
    fill="none"
    aria-hidden="true"
    style={{ display: 'block', flexShrink: 0 }}
  >
    <path
      d="M1 2.5C1 1.67 1.67 1 2.5 1H6.8L8.2 2.8H15.5C16.33 2.8 17 3.47 17 4.3V11.6C17 12.43 16.33 13.1 15.5 13.1H2.5C1.67 13.1 1 12.43 1 11.6V2.5Z"
      fill={color}
    />
    <path d="M1.8 4.4H16.2" stroke="rgba(255,255,255,0.34)" strokeWidth="1" />
  </svg>
);

/** Classic Forex Factory Yellow Detail Folder Icon */
const FfDetailFolderIcon: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg width="16" height="13" viewBox="0 0 18 14" fill="none" aria-hidden="true" style={{ display: 'block' }}>
    <path
      d="M1.2 2.6C1.2 1.85 1.85 1.2 2.6 1.2H6.6L7.9 2.9H15.4C16.15 2.9 16.8 3.55 16.8 4.3V11.4C16.8 12.15 16.15 12.8 15.4 12.8H2.6C1.85 12.8 1.2 12.15 1.2 11.4V2.6Z"
      fill={active ? '#F59E0B' : '#F4D576'}
      stroke={active ? '#B45309' : '#B7953A'}
      strokeWidth="1.05"
    />
    <rect x="4.2" y="5.6" width="9.4" height="1.2" rx="0.4" fill="#FFFDF5" fillOpacity="0.9" />
    <rect x="4.2" y="8.1" width="6.5" height="1.2" rx="0.4" fill="#FFFDF5" fillOpacity="0.78" />
  </svg>
);

/** Classic Forex Factory Mini Red+Blue Multi-Bar Graph Icon */
const FfGraphIcon: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg width="16" height="13" viewBox="0 0 16 13" fill="none" aria-hidden="true" style={{ display: 'block' }}>
    <rect
      x="0.5"
      y="0.5"
      width="15"
      height="12"
      rx="1.5"
      fill={active ? 'rgba(41,98,255,0.16)' : 'transparent'}
      stroke={active ? '#2962FF' : 'rgba(148,163,184,0.45)'}
      strokeWidth="0.9"
    />
    <rect x="2.5" y="7" width="2.4" height="4.2" fill="#D62828" />
    <rect x="5.6" y="4.5" width="2.4" height="6.7" fill="#2F6FB3" />
    <rect x="8.7" y="2.4" width="2.4" height="8.8" fill="#D62828" />
    <rect x="11.8" y="5.3" width="2.2" height="5.9" fill="#2F6FB3" />
  </svg>
);

interface MiniMonthGridProps {
  year: number;
  month0: number;
  draftStartMs: number;
  draftEndMs: number;
  todayKey: string;
  onDayClick: (dayMs: number) => void;
  isLight: boolean;
  textColor: string;
  mutedColor: string;
  borderColor: string;
}

const MiniMonthGrid: React.FC<MiniMonthGridProps> = ({
  year,
  month0,
  draftStartMs,
  draftEndMs,
  todayKey,
  onDayClick,
  isLight,
  textColor,
  mutedColor,
  borderColor,
}) => {
  const firstDow = new Date(year, month0, 1).getDay();
  const daysInMonth = new Date(year, month0 + 1, 0).getDate();
  const cells: Array<number | null> = [];
  for (let i = 0; i < firstDow; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) {
    cells.push(new Date(year, month0, d, 0, 0, 0, 0).getTime());
  }

  const startKey = getLocalDayKey(Math.min(draftStartMs, draftEndMs));
  const endKey = getLocalDayKey(Math.max(draftStartMs, draftEndMs));
  const loDay = startOfLocalDayMs(Math.min(draftStartMs, draftEndMs));
  const hiDay = startOfLocalDayMs(Math.max(draftStartMs, draftEndMs));

  return (
    <div style={{ width: 214 }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(7, 1fr)',
          gap: 1,
          marginBottom: 4,
          textAlign: 'center',
          fontSize: 10.5,
          color: mutedColor,
          fontWeight: 500,
        }}
      >
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(7, 1fr)',
          gap: 2,
        }}
      >
        {cells.map((dayMs, idx) => {
          if (dayMs === null) {
            return <span key={`blank-${idx}`} style={{ height: 24 }} />;
          }
          const k = getLocalDayKey(dayMs);
          const isEndpoint = k === startKey || k === endKey;
          const isInRange = dayMs > loDay && dayMs < hiDay;
          const isToday = k === todayKey;
          const dayNum = new Date(dayMs).getDate();
          return (
            <button
              key={k}
              type="button"
              data-testid={`ecal-cal-day-${k}`}
              onClick={() => onDayClick(dayMs)}
              style={{
                height: 24,
                borderRadius: 2,
                border: isToday
                  ? `1px solid ${isLight ? '#3E556E' : '#94A3B8'}`
                  : `1px solid ${isEndpoint ? '#64BA64' : borderColor}`,
                backgroundColor: isEndpoint
                  ? '#72C472'
                  : isInRange
                    ? isLight
                      ? '#DFF3DF'
                      : 'rgba(114, 196, 114, 0.22)'
                    : 'transparent',
                color: isEndpoint ? '#FFFFFF' : textColor,
                fontSize: 11,
                fontWeight: isEndpoint || isToday ? 700 : 500,
                cursor: 'pointer',
                padding: 0,
              }}
            >
              {dayNum}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export interface EconomicCalendarPanelProps {
  onOpenSettings?: () => void;
}

export const EconomicCalendarPanel: React.FC<EconomicCalendarPanelProps> = ({
  onOpenSettings,
}) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const instruments = useAppStore((s) => s.instruments);

  const isLight = appTheme === 'light';
  const isMidnight = appTheme === 'midnight';
  const isNebula = appTheme === 'nebula';

  const activeInstrument = useMemo(
    () =>
      instruments.find((i) => i.id === selectedInstrumentId) ||
      instruments.find((i) => i.symbol === selectedSymbol) ||
      null,
    [instruments, selectedInstrumentId, selectedSymbol],
  );

  const effectiveIanaTz = useMemo(
    () =>
      resolveEffectiveIanaTimezone(
        chartSettings.timezone,
        resolveExchangeIanaTimezone(activeInstrument),
      ),
    [chartSettings.timezone, activeInstrument],
  );

  const [liveEvents, setLiveEvents] = useState<EconomicNewsEvent[]>([]);
  const [feedSource, setFeedSource] = useState<'LIVE_FEED' | 'SCHEDULED'>('SCHEDULED');
  const [loading, setLoading] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [localSettingsOpen, setLocalSettingsOpen] = useState(false);
  const [triggeredAlertBanner, setTriggeredAlertBanner] = useState<EconomicNewsEvent | null>(null);

  // Applied Date Range + Forex Factory Date Range Picker draft state
  const [appliedRange, setAppliedRange] = useState<DateRangeSelection>(() =>
    getThisWeekRange(Date.now()),
  );
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [draftRange, setDraftRange] = useState<DateRangeSelection>(() =>
    getThisWeekRange(Date.now()),
  );
  const [rangePickStep, setRangePickStep] = useState<'start' | 'end'>('start');
  const [calMonthView, setCalMonthView] = useState<{ year: number; month0: number }>(() => {
    const d = new Date();
    return { year: d.getFullYear(), month0: d.getMonth() };
  });

  // Applied Forex Factory Filter (persisted across tab switches!) + Draft Filter state
  const [appliedFilter, setAppliedFilter] = useState<FilterState>(() => loadSavedFilterState());
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [draftFilter, setDraftFilter] = useState<FilterState>(() => loadSavedFilterState());

  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [expandedDetail, setExpandedDetail] = useState<{ id: string; tab: 'detail' | 'graph' } | null>(null);
  const [armedAlerts, setArmedAlerts] = useState<Record<string, boolean>>(() =>
    loadSavedArmedAlerts(),
  );

  const mountedRef = useRef(true);
  const jumpTimerRef = useRef<number | null>(null);
  const firedAlertIdsRef = useRef<Set<string>>(new Set());
  const upNextRowRef = useRef<HTMLTableRowElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (jumpTimerRef.current !== null) {
        window.clearTimeout(jumpTimerRef.current);
        jumpTimerRef.current = null;
      }
    };
  }, []);

  // Persist Forex Factory filter selection cleanly across workspace/tab switches
  useEffect(() => {
    saveFilterState(appliedFilter);
  }, [appliedFilter]);

  const loadFeed = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      const res = await backendClient.fetchEconomicNews({ refresh });
      if (!mountedRef.current) return;
      if (res && Array.isArray(res.items) && res.items.length > 0) {
        setLiveEvents(
          res.items.map((ev) => ({
            ...ev,
            shortTitle: abbreviateEconomicEventTitle(ev.title, ev.currency),
          })),
        );
        setFeedSource('LIVE_FEED');
      } else {
        setFeedSource('SCHEDULED');
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadFeed(false);
    const poll = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadFeed(false);
    }, 120_000);
    return () => window.clearInterval(poll);
  }, [loadFeed]);

  // Low-frequency panel ticker (15s) to roll over `Up Next` & evaluate armed alerts without 1Hz table re-renders
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setNowMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  // Span schedule across appliedRange with wide safety margin
  const allMergedEvents = useMemo(() => {
    const minFrom = Math.min(appliedRange.startMs, nowMs) - 14 * DAY_MS;
    const maxTo = Math.max(appliedRange.endMs, nowMs) + 45 * DAY_MS;
    const scheduled = buildOfficialMacroSchedule(minFrom, maxTo);
    return mergeEconomicNewsEvents(liveEvents, scheduled);
  }, [liveEvents, appliedRange.startMs, appliedRange.endMs, Math.floor(nowMs / 3_600_000)]);

  // Precompute event categories once per feed/range change (zero repeated string classification)
  const classifiedEvents = useMemo(
    () =>
      allMergedEvents.map((ev) => ({
        ev,
        category: classifyEconomicEventCategory(ev.title),
      })),
    [allMergedEvents],
  );

  // Trigger live chime & banner for armed bell alerts when release enters <= 60s window; prune stale alerts (>24h old)
  useEffect(() => {
    const armedKeys = Object.keys(armedAlerts);
    if (armedKeys.length === 0 || allMergedEvents.length === 0) return;

    const byId = new Map(allMergedEvents.map((e) => [e.id, e]));
    let needsPrune = false;
    const pruned: Record<string, boolean> = {};

    for (const id of armedKeys) {
      if (!armedAlerts[id]) continue;
      const ev = byId.get(id);
      if (ev && ev.timeMs < nowMs - DAY_MS) {
        needsPrune = true;
        continue;
      }
      pruned[id] = true;
      if (ev && !firedAlertIdsRef.current.has(ev.id)) {
        const delta = ev.timeMs - nowMs;
        if (delta <= 60_000 && delta >= -60_000) {
          firedAlertIdsRef.current.add(ev.id);
          setTriggeredAlertBanner(ev);
          try {
            alertAudioManager.playChime('bell');
          } catch {
            // Audio context optional in headless/browser environments
          }
        }
      }
    }

    if (needsPrune) {
      setArmedAlerts(pruned);
      saveArmedAlerts(pruned);
    }
  }, [armedAlerts, allMergedEvents, nowMs]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const out: EconomicNewsEvent[] = [];
    for (const item of classifiedEvents) {
      const { ev, category } = item;
      if (ev.timeMs < appliedRange.startMs || ev.timeMs > appliedRange.endMs) continue;
      if (!appliedFilter.impacts[ev.impact]) continue;
      if (appliedFilter.currencies[ev.currency] === false) continue;
      if (!appliedFilter.eventTypes[category]) continue;
      if (q && !ev.title.toLowerCase().includes(q) && !ev.currency.toLowerCase().includes(q)) {
        continue;
      }
      out.push(ev);
    }
    return out;
  }, [classifiedEvents, appliedRange, appliedFilter, searchQuery]);

  const upcomingEligiblePool = useMemo(() => {
    const out: EconomicNewsEvent[] = [];
    for (const item of classifiedEvents) {
      const { ev, category } = item;
      if (ev.impact === 'holiday') continue;
      if (!appliedFilter.impacts[ev.impact]) continue;
      if (appliedFilter.currencies[ev.currency] === false) continue;
      if (!appliedFilter.eventTypes[category]) continue;
      out.push(ev);
    }
    return out;
  }, [classifiedEvents, appliedFilter]);

  const nextUpcoming = useMemo(
    () => findNextUpcomingEconomicEvent(upcomingEligiblePool, nowMs, 30 * DAY_MS),
    [upcomingEligiblePool, nowMs],
  );

  // Build Forex Factory day slots covering appliedRange (up to 35 days show quiet empty days just like FF)
  const calendarDays = useMemo(() => {
    const byKey = new Map<string, { dayKey: string; dayMs: number; events: EconomicNewsEvent[] }>();
    const startDay = startOfLocalDayMs(appliedRange.startMs);
    const endDay = startOfLocalDayMs(appliedRange.endMs);
    const spanDays = Math.round((endDay - startDay) / DAY_MS) + 1;

    if (!searchQuery.trim() && spanDays >= 1 && spanDays <= 35) {
      for (let i = 0; i < spanDays; i += 1) {
        const noonMs = startDay + i * DAY_MS + 12 * 3_600_000;
        const key = getLocalDayKey(noonMs, effectiveIanaTz);
        if (!byKey.has(key)) {
          byKey.set(key, { dayKey: key, dayMs: noonMs, events: [] });
        }
      }
    }

    for (const ev of filteredEvents) {
      const key = getLocalDayKey(ev.timeMs, effectiveIanaTz);
      let g = byKey.get(key);
      if (!g) {
        g = { dayKey: key, dayMs: ev.timeMs, events: [] };
        byKey.set(key, g);
      }
      g.events.push(ev);
    }

    return Array.from(byKey.values()).sort((a, b) => a.dayKey.localeCompare(b.dayKey));
  }, [filteredEvents, appliedRange.startMs, appliedRange.endMs, searchQuery, effectiveIanaTz]);

  const firstUpcomingId = useMemo(() => {
    const found = filteredEvents.find((ev) => ev.impact !== 'holiday' && ev.timeMs >= nowMs);
    return found?.id ?? null;
  }, [filteredEvents, nowMs]);

  const openDatePicker = () => {
    if (datePickerOpen) {
      setDatePickerOpen(false);
      return;
    }
    setFilterDrawerOpen(false);
    setDraftRange({ ...appliedRange });
    setRangePickStep('start');
    const d = new Date(appliedRange.startMs);
    setCalMonthView({ year: d.getFullYear(), month0: d.getMonth() });
    setDatePickerOpen(true);
  };

  const openFilterPanel = () => {
    if (filterDrawerOpen) {
      setFilterDrawerOpen(false);
      return;
    }
    setDatePickerOpen(false);
    setDraftFilter(cloneFilterState(appliedFilter));
    setFilterDrawerOpen(true);
  };

  const handleDaySelect = (dayMs: number) => {
    if (rangePickStep === 'start') {
      setDraftRange({ startMs: dayMs, endMs: endOfLocalDayMs(dayMs) });
      setRangePickStep('end');
    } else {
      const lo = Math.min(draftRange.startMs, dayMs);
      const hi = Math.max(draftRange.startMs, dayMs);
      setDraftRange({ startMs: startOfLocalDayMs(lo), endMs: endOfLocalDayMs(hi) });
      setRangePickStep('start');
    }
  };

  const shiftAppliedRangeByWeek = (dir: -1 | 1) => {
    const spanMs = Math.max(6 * DAY_MS, startOfLocalDayMs(appliedRange.endMs) - startOfLocalDayMs(appliedRange.startMs));
    const stepDays = spanMs <= 7 * DAY_MS ? 7 : Math.round(spanMs / DAY_MS) + 1;
    const nextStart = startOfLocalDayMs(appliedRange.startMs) + dir * stepDays * DAY_MS;
    const nextEnd = endOfLocalDayMs(startOfLocalDayMs(appliedRange.endMs) + dir * stepDays * DAY_MS);
    setAppliedRange({ startMs: nextStart, endMs: nextEnd });
  };

  const shiftCalMonth = (monthDelta: number) => {
    setCalMonthView((prev) => {
      const dt = new Date(prev.year, prev.month0 + monthDelta, 1);
      return { year: dt.getFullYear(), month0: dt.getMonth() };
    });
  };

  const toggleEventAlert = (id: string) => {
    setArmedAlerts((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id];
      else next[id] = true;
      saveArmedAlerts(next);
      return next;
    });
  };

  const jumpToUpNext = () => {
    const thisWk = getThisWeekRange(nowMs);
    if (nowMs < appliedRange.startMs || nowMs > appliedRange.endMs) {
      setAppliedRange(thisWk);
    }
    if (jumpTimerRef.current !== null) {
      window.clearTimeout(jumpTimerRef.current);
    }
    jumpTimerRef.current = window.setTimeout(() => {
      jumpTimerRef.current = null;
      upNextRowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 40);
  };

  const chartIconsEnabled = Boolean(chartSettings.eventsShowEconomic && !chartSettings.economicNewsHidden);

  const handleToggleChartIcons = () => {
    const nextOn = !chartIconsEnabled;
    updateChartSettings(
      nextOn
        ? {
            eventsShowEconomic: true,
            economicNewsHidden: false,
            eventsMarkersVisible: true,
            economicNewsShowVerticalLines: false,
          }
        : {
            eventsShowEconomic: false,
          },
    );
    void backendClient.saveChartSettings();
  };

  // Authentic Forex Factory Color Palette
  const palette = isLight
    ? {
        outerBg: '#E4E8EE',
        topBarBg: 'linear-gradient(180deg, #527CA7 0%, #3E6691 100%)',
        topBarText: '#FFFFFF',
        colHeadBg: '#6A7B8F',
        colHeadText: '#FFFFFF',
        tableBg: '#FFFFFF',
        panelBg: '#FFFFFF',
        panelBackdrop: '#CBD3DD',
        dateCellBg: '#F4F5F7',
        rowEvenBg: '#FFFFFF',
        rowOddBg: '#F5F6F8',
        emptyDayBg: '#F9FAFB',
        upNextRowBg: '#F3FAF5',
        border: '#E1E5EC',
        dayDivider: '#CFD6E0',
        text: '#1D232E',
        textMuted: '#657080',
        linkBlue: '#2B5E94',
        detailDrawerBg: '#F3F6FA',
        timerBarBg: '#F2F5F9',
        ffGreen: '#72C472',
        ffGreenDark: '#59A659',
        upNextGreen: '#22A855',
        betterCol: '#008A4B',
        worseCol: '#D62828',
        bellMuted: '#C5CCD6',
        classicBtnBg: 'linear-gradient(180deg, #FFFFFF 0%, #ECEFF3 100%)',
        classicBtnBorder: '#A9B3C0',
      }
    : {
        outerBg: isNebula ? '#060917' : isMidnight ? '#060910' : '#0E121B',
        topBarBg: isNebula
          ? 'linear-gradient(180deg, #182046 0%, #0F1533 100%)'
          : isMidnight
            ? 'linear-gradient(180deg, #1E324D 0%, #15243A 100%)'
            : 'linear-gradient(180deg, #273F5E 0%, #1C304A 100%)',
        topBarText: '#F1F5F9',
        colHeadBg: isNebula ? '#111834' : isMidnight ? '#152033' : '#1F2C40',
        colHeadText: '#DDE5F0',
        tableBg: isNebula ? '#090D1F' : isMidnight ? '#0A0E18' : '#131722',
        panelBg: isNebula ? '#10162E' : isMidnight ? '#0F1524' : '#181E2D',
        panelBackdrop: isNebula ? '#060917' : isMidnight ? '#090D16' : '#101521',
        dateCellBg: isNebula ? '#0C1229' : isMidnight ? '#0E1422' : '#171C29',
        rowEvenBg: isNebula ? '#090D1F' : isMidnight ? '#0B0F1A' : '#131722',
        rowOddBg: isNebula ? '#0E142B' : isMidnight ? '#0F1523' : '#171D2B',
        emptyDayBg: isNebula ? '#0A0F24' : isMidnight ? '#0C111D' : '#151A27',
        upNextRowBg: isNebula ? 'rgba(54, 214, 184, 0.10)' : 'rgba(16, 185, 129, 0.08)',
        border: isNebula ? '#1B2342' : isMidnight ? '#1A2336' : '#232B3E',
        dayDivider: isNebula ? '#28335C' : isMidnight ? '#26334C' : '#313B54',
        text: isNebula ? '#D9E2F5' : '#E3E6EE',
        textMuted: isNebula ? '#7C89AC' : '#8B94A7',
        linkBlue: isNebula ? '#A78BFA' : '#60A5FA',
        detailDrawerBg: isNebula ? '#0E142E' : isMidnight ? '#0F1727' : '#1A2133',
        timerBarBg: isNebula ? '#0B1026' : isMidnight ? '#0D1422' : '#171E2E',
        ffGreen: isNebula ? '#36D6B8' : '#59A959',
        ffGreenDark: isNebula ? '#25B89D' : '#448B44',
        upNextGreen: isNebula ? '#36D6B8' : '#22C55E',
        betterCol: isNebula ? '#36D6B8' : '#10B981',
        worseCol: isNebula ? '#F87185' : '#F23645',
        bellMuted: '#47526B',
        classicBtnBg: isNebula ? '#141B38' : isMidnight ? '#162033' : '#1F273B',
        classicBtnBorder: isNebula ? '#28335C' : '#35415C',
      };

  const highCol = getEconomicImpactColor('high', isLight);
  const medCol = getEconomicImpactColor('medium', isLight);
  const lowCol = getEconomicImpactColor('low', isLight);
  const holCol = getEconomicImpactColor('holiday', isLight);
  const impactCol = (imp: EconomicNewsImpact) =>
    imp === 'high' ? highCol : imp === 'medium' ? medCol : imp === 'low' ? lowCol : holCol;

  const todayKey = getLocalDayKey(nowMs, effectiveIanaTz);
  const nextMonthDate = new Date(calMonthView.year, calMonthView.month0 + 1, 1);

  return (
    <div
      data-testid="economic-calendar-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        width: '100%',
        height: '100%',
        minHeight: 0,
        backgroundColor: palette.outerBg,
        color: palette.text,
        fontFamily: 'var(--font-ui)',
        padding: '12px 16px',
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      {/* Centered Authentic Forex Factory Calendar Shell */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          width: '100%',
          maxWidth: 1180,
          margin: '0 auto',
          minHeight: 0,
          backgroundColor: palette.tableBg,
          border: `1px solid ${palette.dayDivider}`,
          borderRadius: 4,
          boxShadow: isLight
            ? '0 4px 18px rgba(15, 23, 42, 0.08)'
            : '0 8px 28px rgba(0, 0, 0, 0.45)',
          overflow: 'hidden',
        }}
      >
        {/* 1. Authentic Forex Factory Steel-Blue Top Header Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            height: 36,
            padding: '0 6px 0 6px',
            background: palette.topBarBg,
            color: palette.topBarText,
            flexShrink: 0,
            userSelect: 'none',
          }}
        >
          {/* Left: ◀ [This Week: Dec 20 - Dec 26] ▶ (turns Forex Factory Green when Date Picker is open!) */}
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, height: '100%' }}>
            <button
              type="button"
              data-testid="ecal-prev-week-btn"
              aria-label="Previous week"
              onClick={() => shiftAppliedRangeByWeek(-1)}
              style={{
                background: 'transparent',
                border: 'none',
                color: palette.topBarText,
                cursor: 'pointer',
                padding: '0 6px',
                height: '100%',
                display: 'inline-flex',
                alignItems: 'center',
                opacity: 0.92,
              }}
            >
              <ChevronLeft size={14} />
            </button>

            <button
              type="button"
              data-testid="ecal-week-title"
              onClick={openDatePicker}
              style={{
                background: datePickerOpen ? palette.ffGreen : 'transparent',
                border: 'none',
                color: '#FFFFFF',
                fontSize: 13,
                fontWeight: 700,
                letterSpacing: '0.01em',
                cursor: 'pointer',
                padding: '0 10px',
                height: '100%',
                whiteSpace: 'nowrap',
              }}
            >
              {formatRangeHeaderLabel(appliedRange, nowMs)}
            </button>

            <button
              type="button"
              data-testid="ecal-next-week-btn"
              aria-label="Next week"
              onClick={() => shiftAppliedRangeByWeek(1)}
              style={{
                background: 'transparent',
                border: 'none',
                color: palette.topBarText,
                cursor: 'pointer',
                padding: '0 6px',
                height: '100%',
                display: 'inline-flex',
                alignItems: 'center',
                opacity: 0.92,
              }}
            >
              <ChevronRight size={14} />
            </button>
          </div>

          {/* Right: ▶ Up Next · 🔍 Search Events · Green Filter Funnel */}
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, height: '100%', flexShrink: 0 }}>
            <button
              type="button"
              data-testid="ecal-jump-upnext"
              onClick={jumpToUpNext}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                background: 'transparent',
                border: 'none',
                color: palette.topBarText,
                fontSize: 12,
                fontWeight: 600,
                padding: '4px 6px',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ color: '#4ADE80', fontSize: 10 }}>▶</span>
              <span>Up Next</span>
            </button>

            <button
              type="button"
              data-testid="ecal-search-toggle"
              onClick={() => setSearchOpen((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                background: searchOpen ? 'rgba(255,255,255,0.18)' : 'transparent',
                border: 'none',
                borderRadius: 3,
                color: palette.topBarText,
                fontSize: 12,
                fontWeight: 600,
                padding: '4px 7px',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              <Search size={13} />
              <span>Search Events</span>
            </button>

            {/* Exact Forex Factory Green Filter Square */}
            <button
              type="button"
              data-testid="ecal-filter-funnel-btn"
              title="Filter Expected Impact, Event Types & Currencies"
              onClick={openFilterPanel}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 32,
                height: '100%',
                border: 'none',
                backgroundColor: filterDrawerOpen ? palette.ffGreen : palette.ffGreenDark,
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              <Filter size={13} />
            </button>
          </div>
        </div>

        {/* 1B. Exact Forex Factory Green-Bordered Date Range Dual-Calendar Panel (Image 1) */}
        {datePickerOpen && (
          <div
            data-testid="ecal-date-picker-panel"
            style={{
              backgroundColor: palette.panelBackdrop,
              borderBottom: `1px solid ${palette.dayDivider}`,
              padding: '0',
              flexShrink: 0,
            }}
          >
            <div
              style={{
                width: 'fit-content',
                maxWidth: '100%',
                backgroundColor: palette.panelBg,
                border: `3px solid ${palette.ffGreen}`,
                padding: '12px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span style={{ fontSize: 12.5, fontWeight: 700, color: palette.text }}>Date Range</span>
                <input
                  type="text"
                  readOnly
                  data-testid="ecal-date-range-input"
                  value={`${formatFfFullDate(Math.min(draftRange.startMs, draftRange.endMs))} – ${formatFfFullDate(Math.max(draftRange.startMs, draftRange.endMs))}`}
                  style={{
                    width: 224,
                    padding: '5px 8px',
                    borderRadius: 2,
                    border: `1px solid ${palette.dayDivider}`,
                    backgroundColor: palette.tableBg,
                    color: palette.text,
                    fontSize: 12.5,
                    fontWeight: 500,
                  }}
                />
              </div>

              {/* Dual Side-by-Side Month Calendars */}
              <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap' }}>
                {/* Left Month */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                      <button
                        type="button"
                        aria-label="Previous year"
                        onClick={() => shiftCalMonth(-12)}
                        style={{ background: 'transparent', border: 'none', color: palette.linkBlue, cursor: 'pointer', padding: 2, display: 'inline-flex' }}
                      >
                        <ChevronsLeft size={14} />
                      </button>
                      <button
                        type="button"
                        aria-label="Previous month"
                        onClick={() => shiftCalMonth(-1)}
                        style={{ background: 'transparent', border: 'none', color: palette.linkBlue, cursor: 'pointer', padding: 2, display: 'inline-flex' }}
                      >
                        <ChevronLeft size={14} />
                      </button>
                    </div>
                    <strong style={{ fontSize: 12.5, color: palette.text }}>
                      {formatFfMonthYear(calMonthView.year, calMonthView.month0)}
                    </strong>
                    <span style={{ width: 32 }} />
                  </div>
                  <MiniMonthGrid
                    year={calMonthView.year}
                    month0={calMonthView.month0}
                    draftStartMs={draftRange.startMs}
                    draftEndMs={draftRange.endMs}
                    todayKey={todayKey}
                    onDayClick={handleDaySelect}
                    isLight={isLight}
                    textColor={palette.text}
                    mutedColor={palette.textMuted}
                    borderColor={palette.border}
                  />
                </div>

                {/* Right Month */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ width: 32 }} />
                    <strong style={{ fontSize: 12.5, color: palette.text }}>
                      {formatFfMonthYear(nextMonthDate.getFullYear(), nextMonthDate.getMonth())}
                    </strong>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                      <button
                        type="button"
                        aria-label="Next month"
                        onClick={() => shiftCalMonth(1)}
                        style={{ background: 'transparent', border: 'none', color: palette.linkBlue, cursor: 'pointer', padding: 2, display: 'inline-flex' }}
                      >
                        <ChevronRight size={14} />
                      </button>
                      <button
                        type="button"
                        aria-label="Next year"
                        onClick={() => shiftCalMonth(12)}
                        style={{ background: 'transparent', border: 'none', color: palette.linkBlue, cursor: 'pointer', padding: 2, display: 'inline-flex' }}
                      >
                        <ChevronsRight size={14} />
                      </button>
                    </div>
                  </div>
                  <MiniMonthGrid
                    year={nextMonthDate.getFullYear()}
                    month0={nextMonthDate.getMonth()}
                    draftStartMs={draftRange.startMs}
                    draftEndMs={draftRange.endMs}
                    todayKey={todayKey}
                    onDayClick={handleDaySelect}
                    isLight={isLight}
                    textColor={palette.text}
                    mutedColor={palette.textMuted}
                    borderColor={palette.border}
                  />
                </div>
              </div>

              {/* Exact Forex Factory Quick Range Links */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingTop: 2 }}>
                {(
                  [
                    {
                      id: 'this_week',
                      label: 'This Week',
                      getRange: () => getThisWeekRange(nowMs),
                    },
                    {
                      id: 'next_week',
                      label: 'Next Week',
                      getRange: () => {
                        const tw = getThisWeekRange(nowMs);
                        return { startMs: tw.startMs + 7 * DAY_MS, endMs: endOfLocalDayMs(tw.startMs + 13 * DAY_MS) };
                      },
                    },
                    {
                      id: 'this_month',
                      label: 'This Month',
                      getRange: () => {
                        const d = new Date(nowMs);
                        return getMonthRange(d.getFullYear(), d.getMonth());
                      },
                    },
                    {
                      id: 'next_month',
                      label: 'Next Month',
                      getRange: () => {
                        const d = new Date(nowMs);
                        return getMonthRange(d.getFullYear(), d.getMonth() + 1);
                      },
                    },
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`ecal-date-preset-${preset.id}`}
                    onClick={() => {
                      const nextR = preset.getRange();
                      setDraftRange(nextR);
                      setRangePickStep('start');
                      const dt = new Date(nextR.startMs);
                      setCalMonthView({ year: dt.getFullYear(), month0: dt.getMonth() });
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      color: palette.linkBlue,
                      fontSize: 12,
                      textDecoration: 'underline',
                      cursor: 'pointer',
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {/* Apply Settings / Cancel Row */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  paddingTop: 8,
                  borderTop: `1px solid ${palette.border}`,
                }}
              >
                <button
                  type="button"
                  data-testid="ecal-apply-date-btn"
                  onClick={() => {
                    const lo = startOfLocalDayMs(Math.min(draftRange.startMs, draftRange.endMs));
                    const hi = endOfLocalDayMs(Math.max(draftRange.startMs, draftRange.endMs));
                    setAppliedRange({ startMs: lo, endMs: hi });
                    setDatePickerOpen(false);
                  }}
                  style={{
                    background: palette.classicBtnBg,
                    border: `1px solid ${palette.classicBtnBorder}`,
                    borderRadius: 2,
                    padding: '4px 12px',
                    color: palette.text,
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  Apply Settings
                </button>
                <button
                  type="button"
                  data-testid="ecal-cancel-date-btn"
                  onClick={() => setDatePickerOpen(false)}
                  style={{
                    background: palette.classicBtnBg,
                    border: `1px solid ${palette.classicBtnBorder}`,
                    borderRadius: 2,
                    padding: '4px 12px',
                    color: palette.text,
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 1C. Exact Forex Factory Green-Bordered Filter Panel (Image 2: Expected Impact + Event Types + Currencies) */}
        {filterDrawerOpen && (
          <div
            data-testid="ecal-filter-drawer"
            style={{
              backgroundColor: palette.panelBackdrop,
              borderBottom: `1px solid ${palette.dayDivider}`,
              display: 'flex',
              justifyContent: 'flex-end',
              flexShrink: 0,
            }}
          >
            <div
              style={{
                width: '100%',
                maxWidth: 500,
                backgroundColor: palette.panelBg,
                border: `3px solid ${palette.ffGreen}`,
                padding: '12px 14px 10px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 14 }}>
                {/* Left Column: Expected Impact + Event Types */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {/* Expected Impact (all, none) */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingBottom: 10, borderBottom: `1px solid ${palette.border}` }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: palette.text }}>
                      Expected Impact{' '}
                      <span style={{ fontWeight: 400, fontSize: 11.5, color: palette.textMuted }}>
                        (
                        <button
                          type="button"
                          data-testid="ecal-impact-all-link"
                          onClick={() =>
                            setDraftFilter((p) => ({
                              ...p,
                              impacts: { high: true, medium: true, low: true, holiday: true },
                            }))
                          }
                          style={{ background: 'none', border: 'none', padding: 0, color: palette.linkBlue, textDecoration: 'underline', cursor: 'pointer', fontSize: 11.5 }}
                        >
                          all
                        </button>
                        ,{' '}
                        <button
                          type="button"
                          data-testid="ecal-impact-none-link"
                          onClick={() =>
                            setDraftFilter((p) => ({
                              ...p,
                              impacts: { high: false, medium: false, low: false, holiday: false },
                            }))
                          }
                          style={{ background: 'none', border: 'none', padding: 0, color: palette.linkBlue, textDecoration: 'underline', cursor: 'pointer', fontSize: 11.5 }}
                        >
                          none
                        </button>
                        )
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
                      {(
                        [
                          { id: 'high', label: 'High', color: highCol },
                          { id: 'medium', label: 'Medium', color: medCol },
                          { id: 'low', label: 'Low', color: lowCol },
                          { id: 'holiday', label: 'Non-Economic', color: holCol },
                        ] as const
                      ).map((tier) => (
                        <label
                          key={tier.id}
                          title={tier.label}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}
                        >
                          <input
                            type="checkbox"
                            data-testid={`ecal-drawer-impact-${tier.id}`}
                            checked={draftFilter.impacts[tier.id]}
                            onChange={(e) =>
                              setDraftFilter((p) => ({
                                ...p,
                                impacts: { ...p.impacts, [tier.id]: e.target.checked },
                              }))
                            }
                            style={{ accentColor: '#2962FF', width: 14, height: 14, cursor: 'pointer' }}
                          />
                          <FfImpactFolderIcon color={tier.color} size={16} />
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Event Types (all, none) */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: palette.text }}>
                      Event Types{' '}
                      <span style={{ fontWeight: 400, fontSize: 11.5, color: palette.textMuted }}>
                        (
                        <button
                          type="button"
                          data-testid="ecal-types-all-link"
                          onClick={() =>
                            setDraftFilter((p) => ({ ...p, eventTypes: makeAllEventTypes(true) }))
                          }
                          style={{ background: 'none', border: 'none', padding: 0, color: palette.linkBlue, textDecoration: 'underline', cursor: 'pointer', fontSize: 11.5 }}
                        >
                          all
                        </button>
                        ,{' '}
                        <button
                          type="button"
                          data-testid="ecal-types-none-link"
                          onClick={() =>
                            setDraftFilter((p) => ({ ...p, eventTypes: makeAllEventTypes(false) }))
                          }
                          style={{ background: 'none', border: 'none', padding: 0, color: palette.linkBlue, textDecoration: 'underline', cursor: 'pointer', fontSize: 11.5 }}
                        >
                          none
                        </button>
                        )
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 12px' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {LEFT_EVENT_TYPES.map((et) => (
                          <label
                            key={et.id}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}
                          >
                            <input
                              type="checkbox"
                              data-testid={`ecal-type-${et.id}`}
                              checked={draftFilter.eventTypes[et.id]}
                              onChange={(e) =>
                                setDraftFilter((p) => ({
                                  ...p,
                                  eventTypes: { ...p.eventTypes, [et.id]: e.target.checked },
                                }))
                              }
                              style={{ accentColor: '#2962FF', width: 13.5, height: 13.5, cursor: 'pointer' }}
                            />
                            <span>{et.label}</span>
                          </label>
                        ))}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {RIGHT_EVENT_TYPES.map((et) => (
                          <label
                            key={et.id}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}
                          >
                            <input
                              type="checkbox"
                              data-testid={`ecal-type-${et.id}`}
                              checked={draftFilter.eventTypes[et.id]}
                              onChange={(e) =>
                                setDraftFilter((p) => ({
                                  ...p,
                                  eventTypes: { ...p.eventTypes, [et.id]: e.target.checked },
                                }))
                              }
                              style={{ accentColor: '#2962FF', width: 13.5, height: 13.5, cursor: 'pointer' }}
                            />
                            <span>{et.label}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Right Column: Currencies (all, none) */}
                <div
                  style={{
                    borderLeft: `1px solid ${palette.border}`,
                    paddingLeft: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: palette.text, marginBottom: 2 }}>
                    Currencies{' '}
                    <span style={{ fontWeight: 400, fontSize: 11.5, color: palette.textMuted }}>
                      (
                      <button
                        type="button"
                        data-testid="ecal-ccy-all-link"
                        onClick={() =>
                          setDraftFilter((p) => ({ ...p, currencies: makeAllCurrencies(true) }))
                        }
                        style={{ background: 'none', border: 'none', padding: 0, color: palette.linkBlue, textDecoration: 'underline', cursor: 'pointer', fontSize: 11.5 }}
                      >
                        all
                      </button>
                      ,{' '}
                      <button
                        type="button"
                        data-testid="ecal-ccy-none-link"
                        onClick={() =>
                          setDraftFilter((p) => ({ ...p, currencies: makeAllCurrencies(false) }))
                        }
                        style={{ background: 'none', border: 'none', padding: 0, color: palette.linkBlue, textDecoration: 'underline', cursor: 'pointer', fontSize: 11.5 }}
                      >
                        none
                      </button>
                      )
                    </span>
                  </div>
                  {ALL_CURRENCIES.map((ccy) => (
                    <label
                      key={ccy}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}
                    >
                      <input
                        type="checkbox"
                        data-testid={`ecal-ccy-${ccy}`}
                        checked={Boolean(draftFilter.currencies[ccy])}
                        onChange={(e) =>
                          setDraftFilter((p) => ({
                            ...p,
                            currencies: { ...p.currencies, [ccy]: e.target.checked },
                          }))
                        }
                        style={{ accentColor: '#2962FF', width: 13.5, height: 13.5, cursor: 'pointer' }}
                      />
                      <span>{ccy}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Bottom Action Bar: Apply Filter | Cancel | ▬ Remove Filter */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingTop: 8,
                  borderTop: `1px solid ${palette.border}`,
                }}
              >
                <span style={{ width: 90 }} />
                <div style={{ display: 'inline-flex', gap: 6 }}>
                  <button
                    type="button"
                    data-testid="ecal-apply-filter-btn"
                    onClick={() => {
                      setAppliedFilter(cloneFilterState(draftFilter));
                      setFilterDrawerOpen(false);
                    }}
                    style={{
                      background: palette.classicBtnBg,
                      border: `1px solid ${palette.classicBtnBorder}`,
                      borderRadius: 2,
                      padding: '4px 12px',
                      color: palette.text,
                      fontSize: 12,
                      fontWeight: 500,
                      cursor: 'pointer',
                    }}
                  >
                    Apply Filter
                  </button>
                  <button
                    type="button"
                    data-testid="ecal-cancel-filter-btn"
                    onClick={() => setFilterDrawerOpen(false)}
                    style={{
                      background: palette.classicBtnBg,
                      border: `1px solid ${palette.classicBtnBorder}`,
                      borderRadius: 2,
                      padding: '4px 12px',
                      color: palette.text,
                      fontSize: 12,
                      fontWeight: 500,
                      cursor: 'pointer',
                    }}
                  >
                    Cancel
                  </button>
                </div>
                <button
                  type="button"
                  data-testid="ecal-remove-filter-btn"
                  onClick={() => {
                    const resetAll: FilterState = {
                      impacts: { high: true, medium: true, low: true, holiday: true },
                      eventTypes: makeAllEventTypes(true),
                      currencies: makeAllCurrencies(true),
                    };
                    setDraftFilter(cloneFilterState(resetAll));
                    setAppliedFilter(resetAll);
                    setFilterDrawerOpen(false);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    background: 'transparent',
                    border: 'none',
                    color: palette.linkBlue,
                    fontSize: 12,
                    fontWeight: 600,
                    textDecoration: 'underline',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  <span style={{ display: 'inline-block', width: 9, height: 3, backgroundColor: palette.linkBlue }} />
                  <span>Remove Filter</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Armed Event Release Alert Banner */}
        {triggeredAlertBanner && (
          <div
            data-testid="ecal-triggered-alert-banner"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '6px 12px',
              backgroundColor: isLight ? '#FEF2F2' : 'rgba(242, 54, 69, 0.16)',
              borderBottom: `1px solid ${highCol}`,
              color: palette.text,
              fontSize: 12,
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <BellRing size={14} color={highCol} />
              <span style={{ color: highCol, fontWeight: 700 }}>{triggeredAlertBanner.currency}</span>
              <span>{triggeredAlertBanner.title} — Event Releasing Now!</span>
            </div>
            <button
              type="button"
              aria-label="Dismiss event alert"
              onClick={() => setTriggeredAlertBanner(null)}
              style={{
                background: 'transparent',
                border: 'none',
                color: palette.textMuted,
                cursor: 'pointer',
                display: 'inline-flex',
              }}
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* 2. Slim Live Countdown Bar + Instant 1-Click Impact Folder Toggles */}
        <div
          data-testid="ecal-next-timer-card"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '5px 12px',
            backgroundColor: palette.timerBarBg,
            borderBottom: `1px solid ${palette.border}`,
            flexShrink: 0,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            {nextUpcoming ? (
              <>
                <span style={{ color: palette.upNextGreen, fontSize: 11, fontWeight: 700 }}>▶ Up Next</span>
                <FfImpactFolderIcon color={impactCol(nextUpcoming.event.impact)} size={14} />
                <span style={{ fontWeight: 700, fontSize: 12, color: impactCol(nextUpcoming.event.impact) }}>
                  {nextUpcoming.event.currency}
                </span>
                <span style={{ fontWeight: 600, fontSize: 12, color: palette.text }}>
                  {nextUpcoming.event.title}
                </span>
                <LiveNextUpCountdown
                  targetMs={nextUpcoming.event.timeMs}
                  highCol={highCol}
                  textCol={palette.text}
                  isLight={isLight}
                />
              </>
            ) : (
              <span style={{ fontSize: 11.5, color: palette.textMuted }}>
                No upcoming releases match active filters
              </span>
            )}
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
            {(
              [
                { id: 'high', label: 'High', color: highCol },
                { id: 'medium', label: 'Medium', color: medCol },
                { id: 'low', label: 'Low', color: lowCol },
                { id: 'holiday', label: 'Holiday', color: holCol },
              ] as const
            ).map((tier) => {
              const active = appliedFilter.impacts[tier.id];
              return (
                <button
                  key={tier.id}
                  type="button"
                  data-testid={`ecal-filter-${tier.id}`}
                  aria-pressed={active}
                  onClick={() =>
                    setAppliedFilter((prev) => ({
                      ...prev,
                      impacts: { ...prev.impacts, [tier.id]: !prev.impacts[tier.id] },
                    }))
                  }
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    height: 22,
                    padding: '0 7px',
                    borderRadius: 3,
                    border: `1px solid ${active ? tier.color : palette.border}`,
                    backgroundColor: active
                      ? isLight
                        ? `${tier.color}16`
                        : `${tier.color}24`
                      : 'transparent',
                    color: active ? palette.text : palette.textMuted,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    opacity: active ? 1 : 0.62,
                  }}
                >
                  <FfImpactFolderIcon color={active ? tier.color : palette.textMuted} size={13} />
                  <span>{tier.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Inline Search Events Bar */}
        {searchOpen && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '7px 12px',
              backgroundColor: palette.detailDrawerBg,
              borderBottom: `1px solid ${palette.border}`,
              flexShrink: 0,
            }}
          >
            <Search size={13} color={palette.textMuted} />
            <input
              type="text"
              autoFocus
              data-testid="ecal-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Events (Core PCE, Final GDP, NFP, CPI, FOMC, USD, EUR...)"
              style={{
                flex: 1,
                background: 'transparent',
                border: 'none',
                outline: 'none',
                color: palette.text,
                fontSize: 12,
              }}
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery('')}
                style={{ background: 'transparent', border: 'none', color: palette.textMuted, cursor: 'pointer', display: 'flex' }}
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}

        {/* 3. Exact Forex Factory Calendar Table (with Live Timer Next to Each Upcoming News Event!) */}
        <div
          data-testid="ecal-events-list"
          style={{
            flex: 1,
            overflowY: 'auto',
            overflowX: 'auto',
          }}
        >
          <table
            data-testid="ecal-ff-table"
            style={{
              width: '100%',
              minWidth: 780,
              borderCollapse: 'collapse',
              tableLayout: 'fixed',
              fontSize: 12.5,
            }}
          >
            <thead>
              <tr
                style={{
                  position: 'sticky',
                  top: 0,
                  zIndex: 3,
                  backgroundColor: palette.colHeadBg,
                  color: palette.colHeadText,
                  height: 28,
                  fontSize: 11.5,
                  fontWeight: 600,
                }}
              >
                <th style={{ width: 76, textAlign: 'center', padding: '0 6px', borderBottom: `1px solid ${palette.dayDivider}` }}>
                  Date
                </th>
                <th
                  data-testid="ecal-header-clock"
                  title={`Current Time (${effectiveIanaTz})`}
                  style={{
                    width: 86,
                    textAlign: 'center',
                    padding: '0 6px',
                    borderBottom: `1px solid ${palette.dayDivider}`,
                    textDecoration: 'underline',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <LiveHeaderClock ianaZone={effectiveIanaTz} />
                </th>
                <th style={{ width: 74, textAlign: 'center', padding: '0 6px', borderBottom: `1px solid ${palette.dayDivider}` }}>
                  Currency
                </th>
                <th style={{ width: 58, textAlign: 'center', padding: '0 4px', borderBottom: `1px solid ${palette.dayDivider}` }}>
                  Impact
                </th>
                <th
                  aria-label="Event"
                  style={{ textAlign: 'left', padding: '0 10px', borderBottom: `1px solid ${palette.dayDivider}` }}
                />
                <th style={{ width: 56, textAlign: 'center', padding: '0 4px', borderBottom: `1px solid ${palette.dayDivider}` }}>
                  Alerts
                </th>
                <th style={{ width: 56, textAlign: 'center', padding: '0 4px', borderBottom: `1px solid ${palette.dayDivider}` }}>
                  Detail
                </th>
                <th style={{ width: 78, textAlign: 'right', padding: '0 8px', borderBottom: `1px solid ${palette.dayDivider}` }}>
                  Actual
                </th>
                <th style={{ width: 78, textAlign: 'right', padding: '0 8px', borderBottom: `1px solid ${palette.dayDivider}` }}>
                  Forecast
                </th>
                <th style={{ width: 78, textAlign: 'right', padding: '0 8px', borderBottom: `1px solid ${palette.dayDivider}` }}>
                  Previous
                </th>
                <th style={{ width: 56, textAlign: 'center', padding: '0 6px', borderBottom: `1px solid ${palette.dayDivider}` }}>
                  Graph
                </th>
              </tr>
            </thead>

            <tbody>
              {calendarDays.length === 0 ? (
                <tr>
                  <td
                    colSpan={11}
                    data-testid="ecal-empty-state"
                    style={{
                      padding: '42px 20px',
                      textAlign: 'center',
                      color: palette.textMuted,
                      fontSize: 13,
                    }}
                  >
                    No economic events match your active filters. Click the green filter icon or{' '}
                    <strong>↓ More</strong>.
                  </td>
                </tr>
              ) : (
                calendarDays.map((day) => {
                  const isToday = day.dayKey === todayKey;
                  const weekday = formatDayKeyWeekday(day.dayKey);
                  const monthDay = formatDayKeyMonthDay(day.dayKey);

                  if (day.events.length === 0) {
                    return (
                      <tr
                        key={day.dayKey}
                        style={{
                          backgroundColor: palette.emptyDayBg,
                          borderBottom: `1px solid ${palette.dayDivider}`,
                          height: 44,
                        }}
                      >
                        <td
                          style={{
                            textAlign: 'center',
                            verticalAlign: 'middle',
                            padding: '6px 4px',
                            backgroundColor: palette.dateCellBg,
                            borderRight: `1px solid ${palette.border}`,
                            lineHeight: 1.35,
                          }}
                        >
                          <div style={{ fontSize: 12, fontWeight: isToday ? 700 : 500, color: isToday ? '#2962FF' : palette.text }}>
                            {weekday}
                          </div>
                          <div style={{ fontSize: 12, color: palette.text }}>{monthDay}</div>
                        </td>
                        <td colSpan={10} />
                      </tr>
                    );
                  }

                  const expandedInDay = day.events.some((ev) => expandedDetail?.id === ev.id);
                  const dayRowSpan = day.events.length + (expandedInDay ? 1 : 0);

                  return day.events.map((ev, idx) => {
                    const isFirstOfDay = idx === 0;
                    const isLastOfDay = idx === day.events.length - 1;
                    const prevEv = idx > 0 ? day.events[idx - 1] : null;
                    const isHoliday = ev.impact === 'holiday' || Boolean(ev.isAllDay);
                    const timeLabel = isHoliday ? 'All Day' : formatFfTime12h(ev.timeMs, effectiveIanaTz);
                    const prevLabel = prevEv
                      ? prevEv.impact === 'holiday' || Boolean(prevEv.isAllDay)
                        ? 'All Day'
                        : formatFfTime12h(prevEv.timeMs, effectiveIanaTz)
                      : null;
                    const sameTimeAsPrev = !isHoliday && prevLabel === timeLabel;
                    const isNextUp = ev.id === firstUpcomingId;
                    const isExpanded = expandedDetail?.id === ev.id;
                    const isAlertArmed = Boolean(armedAlerts[ev.id]);
                    const deltaMs = ev.timeMs - nowMs;
                    const isPast = deltaMs < -60_000;
                    const verdict = compareEconomicActualVsForecast(ev.actual, ev.forecast, ev.title);
                    const actualColor =
                      verdict === 'better'
                        ? palette.betterCol
                        : verdict === 'worse'
                          ? palette.worseCol
                          : palette.text;

                    const hasGraphData =
                      parseEconomicNumericValue(ev.actual) !== null ||
                      parseEconomicNumericValue(ev.forecast) !== null ||
                      parseEconomicNumericValue(ev.previous) !== null;

                    const rowBg = isNextUp
                      ? palette.upNextRowBg
                      : idx % 2 === 0
                        ? palette.rowEvenBg
                        : palette.rowOddBg;

                    return (
                      <React.Fragment key={ev.id}>
                        <tr
                          ref={isNextUp ? upNextRowRef : undefined}
                          data-testid={`ecal-event-row-${ev.impact}`}
                          style={{
                            backgroundColor: rowBg,
                            borderBottom:
                              isLastOfDay && !isExpanded
                                ? `1px solid ${palette.dayDivider}`
                                : `1px solid ${palette.border}`,
                            height: 33,
                            opacity: isPast && !ev.actual && !isHoliday ? 0.8 : 1,
                          }}
                        >
                          {/* Date Column */}
                          {isFirstOfDay && (
                            <td
                              rowSpan={dayRowSpan}
                              style={{
                                textAlign: 'center',
                                verticalAlign: 'top',
                                padding: '8px 4px',
                                backgroundColor: palette.dateCellBg,
                                borderRight: `1px solid ${palette.border}`,
                                borderBottom: `1px solid ${palette.dayDivider}`,
                                lineHeight: 1.35,
                              }}
                            >
                              <div
                                style={{
                                  fontSize: 12,
                                  fontWeight: isToday ? 700 : 500,
                                  color: isToday ? '#2962FF' : palette.text,
                                }}
                              >
                                {weekday}
                              </div>
                              <div style={{ fontSize: 12, color: palette.text }}>{monthDay}</div>
                            </td>
                          )}

                          {/* Time Column with Iconic Green ▶ Up Next Triangle */}
                          <td
                            style={{
                              textAlign: 'center',
                              padding: '0 6px',
                              whiteSpace: 'nowrap',
                              fontVariantNumeric: 'tabular-nums',
                              fontSize: 12,
                              color: isNextUp ? palette.text : isPast && !isHoliday ? palette.textMuted : palette.text,
                              fontWeight: isNextUp ? 600 : 400,
                            }}
                          >
                            {isNextUp && (
                              <span
                                data-testid="ecal-up-next-arrow"
                                title={`Up Next in ${formatEconomicCountdown(Math.max(0, deltaMs))}`}
                                style={{ color: palette.upNextGreen, marginRight: 3, fontSize: 10 }}
                              >
                                ▶
                              </span>
                            )}
                            {!sameTimeAsPrev || isNextUp ? timeLabel : ''}
                          </td>

                          {/* Currency Column */}
                          <td
                            style={{
                              textAlign: 'center',
                              padding: '0 6px',
                              fontWeight: 500,
                              fontSize: 12.5,
                              color: palette.text,
                            }}
                          >
                            {ev.currency}
                          </td>

                          {/* Impact Folder Column */}
                          <td style={{ padding: '0 4px' }}>
                            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                              <FfImpactFolderIcon color={impactCol(ev.impact)} size={16} />
                            </div>
                          </td>

                          {/* Event Title + Live Ticking Countdown Timer right next to each upcoming news item! */}
                          <td
                            title={ev.title}
                            onClick={() =>
                              setExpandedDetail((prev) =>
                                prev?.id === ev.id && prev.tab === 'detail'
                                  ? null
                                  : { id: ev.id, tab: 'detail' },
                              )
                            }
                            style={{
                              padding: '0 10px',
                              color: palette.text,
                              cursor: 'pointer',
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                minWidth: 0,
                              }}
                            >
                              <span
                                style={{
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  fontWeight: isNextUp ? 600 : 400,
                                }}
                              >
                                {ev.title}
                              </span>
                              {!isHoliday && deltaMs >= -60_000 && (
                                <LiveRowCountdown
                                  eventId={ev.id}
                                  targetMs={ev.timeMs}
                                  isNextUp={isNextUp}
                                  highCol={highCol}
                                  upNextGreen={palette.upNextGreen}
                                  textMuted={palette.textMuted}
                                  isLight={isLight}
                                />
                              )}
                            </div>
                          </td>

                          {/* Alerts Column (Bell Icon) */}
                          <td style={{ textAlign: 'center', padding: '0 4px' }}>
                            {!isHoliday && (
                              <button
                                type="button"
                                data-testid={`ecal-alert-btn-${ev.id}`}
                                title={isAlertArmed ? 'Remove event reminder' : 'Set reminder for this event'}
                                onClick={() => toggleEventAlert(ev.id)}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  background: 'transparent',
                                  border: 'none',
                                  color: isAlertArmed ? '#2962FF' : palette.bellMuted,
                                  cursor: 'pointer',
                                  padding: 3,
                                }}
                              >
                                {isAlertArmed ? <BellRing size={13} /> : <Bell size={13} />}
                              </button>
                            )}
                          </td>

                          {/* Detail Column (Yellow Folder Icon) */}
                          <td style={{ textAlign: 'center', padding: '0 4px' }}>
                            <button
                              type="button"
                              data-testid={`ecal-detail-btn-${ev.id}`}
                              title="Open event details"
                              onClick={() =>
                                setExpandedDetail((prev) =>
                                  prev?.id === ev.id && prev.tab === 'detail'
                                    ? null
                                    : { id: ev.id, tab: 'detail' },
                                )
                              }
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                background: 'transparent',
                                border: 'none',
                                cursor: 'pointer',
                                padding: 3,
                              }}
                            >
                              <FfDetailFolderIcon active={isExpanded && expandedDetail?.tab === 'detail'} />
                            </button>
                          </td>

                          {/* Actual */}
                          <td
                            style={{
                              textAlign: 'right',
                              padding: '0 8px',
                              fontVariantNumeric: 'tabular-nums',
                              fontWeight: ev.actual ? 700 : 400,
                              color: actualColor,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {ev.actual || ''}
                          </td>

                          {/* Forecast */}
                          <td
                            style={{
                              textAlign: 'right',
                              padding: '0 8px',
                              fontVariantNumeric: 'tabular-nums',
                              color: palette.text,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {ev.forecast || ''}
                          </td>

                          {/* Previous */}
                          <td
                            style={{
                              textAlign: 'right',
                              padding: '0 8px',
                              fontVariantNumeric: 'tabular-nums',
                              color: palette.text,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {ev.previous || ''}
                          </td>

                          {/* Graph */}
                          <td style={{ textAlign: 'center', padding: '0 6px' }}>
                            {hasGraphData && (
                              <button
                                type="button"
                                data-testid={`ecal-graph-btn-${ev.id}`}
                                title="View Actual vs Forecast vs Previous chart"
                                onClick={() =>
                                  setExpandedDetail((prev) =>
                                    prev?.id === ev.id && prev.tab === 'graph'
                                      ? null
                                      : { id: ev.id, tab: 'graph' },
                                  )
                                }
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  background: 'transparent',
                                  border: 'none',
                                  cursor: 'pointer',
                                  padding: 3,
                                }}
                              >
                                <FfGraphIcon active={isExpanded && expandedDetail?.tab === 'graph'} />
                              </button>
                            )}
                          </td>
                        </tr>

                        {/* Expanded Detail / Graph Drawer */}
                        {isExpanded && (
                          <tr
                            data-testid="ecal-event-detail-row"
                            style={{
                              backgroundColor: palette.detailDrawerBg,
                              borderBottom: isLastOfDay
                                ? `1px solid ${palette.dayDivider}`
                                : `1px solid ${palette.border}`,
                            }}
                          >
                            <td colSpan={10} style={{ padding: '10px 14px' }}>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                    <FfImpactFolderIcon color={impactCol(ev.impact)} size={15} />
                                    <span style={{ fontWeight: 700, fontSize: 13, color: palette.text }}>
                                      {ev.currency} — {ev.title}
                                    </span>
                                  </div>
                                  <LiveDetailCountdown
                                    targetMs={ev.timeMs}
                                    isHoliday={isHoliday}
                                    upNextGreen={palette.upNextGreen}
                                    textMuted={palette.textMuted}
                                  />
                                </div>

                                {expandedDetail?.tab === 'graph' && hasGraphData ? (() => {
                                  const pts = [
                                    { label: 'Previous', raw: ev.previous, val: parseEconomicNumericValue(ev.previous), color: '#64748B' },
                                    { label: 'Forecast', raw: ev.forecast, val: parseEconomicNumericValue(ev.forecast), color: '#2F6FB3' },
                                    { label: 'Actual', raw: ev.actual, val: parseEconomicNumericValue(ev.actual), color: actualColor },
                                  ].filter((p) => p.val !== null);
                                  const maxAbs = Math.max(0.0001, ...pts.map((p) => Math.abs(p.val!)));
                                  return (
                                    <div
                                      data-testid="ecal-inline-graph"
                                      style={{
                                        display: 'flex',
                                        alignItems: 'flex-end',
                                        gap: 24,
                                        height: 82,
                                        padding: '8px 14px',
                                        borderRadius: 4,
                                        backgroundColor: palette.tableBg,
                                        border: `1px solid ${palette.border}`,
                                      }}
                                    >
                                      {pts.map((p) => {
                                        const barH = Math.max(10, Math.round((Math.abs(p.val!) / maxAbs) * 44));
                                        return (
                                          <div
                                            key={p.label}
                                            style={{
                                              display: 'flex',
                                              flexDirection: 'column',
                                              alignItems: 'center',
                                              gap: 3,
                                              minWidth: 64,
                                            }}
                                          >
                                            <span style={{ fontSize: 11, fontWeight: 700, color: p.color, fontVariantNumeric: 'tabular-nums' }}>
                                              {p.raw}
                                            </span>
                                            <div
                                              style={{
                                                width: 28,
                                                height: barH,
                                                borderRadius: '2px 2px 0 0',
                                                backgroundColor: p.color,
                                              }}
                                            />
                                            <span style={{ fontSize: 10, color: palette.textMuted }}>{p.label}</span>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  );
                                })() : (
                                  <div
                                    style={{
                                      display: 'grid',
                                      gridTemplateColumns: 'repeat(4, minmax(90px, 1fr))',
                                      gap: 12,
                                      padding: '8px 12px',
                                      borderRadius: 4,
                                      backgroundColor: palette.tableBg,
                                      border: `1px solid ${palette.border}`,
                                      fontSize: 11.5,
                                    }}
                                  >
                                    <div>
                                      <div style={{ fontSize: 10, color: palette.textMuted }}>Expected Impact</div>
                                      <strong style={{ color: impactCol(ev.impact), textTransform: 'capitalize' }}>
                                        {ev.impact === 'holiday' ? 'Non-Economic' : `${ev.impact} Impact`}
                                      </strong>
                                    </div>
                                    <div>
                                      <div style={{ fontSize: 10, color: palette.textMuted }}>Actual</div>
                                      <strong style={{ color: actualColor }}>{ev.actual || '--'}</strong>
                                    </div>
                                    <div>
                                      <div style={{ fontSize: 10, color: palette.textMuted }}>Forecast</div>
                                      <strong style={{ color: palette.text }}>{ev.forecast || '--'}</strong>
                                    </div>
                                    <div>
                                      <div style={{ fontSize: 10, color: palette.textMuted }}>Previous</div>
                                      <strong style={{ color: palette.text }}>{ev.previous || '--'}</strong>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  });
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 4. Exact Forex Factory Bottom Bar (`↓ More` + Source + Chart Icons Toggle + Refresh + Settings) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '7px 12px',
            backgroundColor: palette.dateCellBg,
            borderTop: `1px solid ${palette.dayDivider}`,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
            <button
              type="button"
              data-testid="ecal-more-btn"
              onClick={() =>
                setAppliedRange((cur) => ({
                  startMs: cur.startMs,
                  endMs: endOfLocalDayMs(startOfLocalDayMs(cur.endMs) + 7 * DAY_MS),
                }))
              }
              style={{
                background: 'transparent',
                border: 'none',
                color: palette.linkBlue,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                padding: 0,
              }}
            >
              ↓ More
            </button>

            <span
              data-testid="ecal-source-badge"
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: feedSource === 'LIVE_FEED' ? palette.betterCol : medCol,
              }}
            >
              ● {feedSource === 'LIVE_FEED' ? 'ForexFactory Live' : 'Official Schedule'}
            </span>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              data-testid="ecal-chart-icons-toggle"
              title={chartIconsEnabled ? 'Hide bottom news icons on chart' : 'Show bottom news icons on chart'}
              onClick={handleToggleChartIcons}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 9px',
                borderRadius: 3,
                border: `1px solid ${chartIconsEnabled ? '#2962FF' : palette.border}`,
                backgroundColor: chartIconsEnabled ? 'rgba(41, 98, 255, 0.14)' : 'transparent',
                color: chartIconsEnabled ? '#2962FF' : palette.textMuted,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {chartIconsEnabled ? <Eye size={12} /> : <EyeOff size={12} />}
              <span>Chart Icons {chartIconsEnabled ? 'ON' : 'OFF'}</span>
            </button>

            <button
              type="button"
              data-testid="ecal-refresh-btn"
              title="Refresh live ForexFactory feed"
              onClick={() => void loadFeed(true)}
              disabled={loading}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 8px',
                borderRadius: 3,
                border: `1px solid ${palette.border}`,
                background: 'transparent',
                color: palette.textMuted,
                fontSize: 11,
                fontWeight: 600,
                cursor: loading ? 'wait' : 'pointer',
              }}
            >
              <RefreshCw size={11} />
              <span>{loading ? 'Syncing…' : 'Refresh'}</span>
            </button>

            <button
              type="button"
              data-testid="ecal-settings-btn"
              title="Economic News Chart Settings"
              onClick={() => {
                if (onOpenSettings) {
                  onOpenSettings();
                } else {
                  setLocalSettingsOpen(true);
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 26,
                height: 25,
                borderRadius: 3,
                border: `1px solid ${palette.border}`,
                background: 'transparent',
                color: palette.textMuted,
                cursor: 'pointer',
              }}
            >
              <Settings size={12} />
            </button>
          </div>
        </div>
      </div>

      {localSettingsOpen && (
        <Suspense fallback={null}>
          <EconomicNewsSettingsModal
            isOpen={localSettingsOpen}
            onClose={() => setLocalSettingsOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
};

EconomicCalendarPanel.displayName = 'EconomicCalendarPanel';
