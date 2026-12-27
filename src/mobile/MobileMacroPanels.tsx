import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  Clock,
  Globe2,
  Landmark,
  TrendingUp,
} from 'lucide-react';
import { DEFAULT_CLOUD_SYNC_URL } from '../services/cloudSyncClient';
import {
  buildOfficialMacroSchedule,
  compareEconomicActualVsForecast,
  findNextUpcomingEconomicEvent,
  getEconomicCurrencyBadge,
  getEconomicImpactColor,
  mergeEconomicNewsEvents,
  type EconomicNewsEvent,
  type EconomicNewsImpact,
} from '../chart-engine/economic-news';
import {
  computeCotMarketSummary,
  computeCotPairBiasMatrix,
  formatCotAlignmentLabel,
  formatCotBiasLabel,
  formatCotContracts,
  formatCotFlowLabel,
  formatCotPlaybookLabel,
  getCotSeriesMeta,
  type CotMarketCategory,
  type CotMarketData,
  type CotMarketSummary,
  type CotPairBiasItem,
  type CotReportFeedResponse,
  type CotReportMode,
} from '../chart-engine/cot-report';
import type { MobileSymbolEntry } from './mobileMarketFeed';
import type { MobilePalette } from './MobileScreens';

export type MobileMacroPanelKind = 'calendar' | 'cot';

interface CachedValue<T> {
  data: T;
  fetchedAtMs: number;
  baseUrl: string;
}

const NEWS_CACHE_TTL_MS = 180_000;
const COT_CACHE_TTL_MS = 600_000;
let cachedMobileCalendar: CachedValue<{ items: EconomicNewsEvent[]; source: 'LIVE_FEED' | 'UNAVAILABLE' }> | null = null;
let cachedMobileCot: CachedValue<CotReportFeedResponse> | null = null;

export function clearMobileMacroCaches(): void {
  cachedMobileCalendar = null;
  cachedMobileCot = null;
}

function resolveWorkerBase(serverUrl?: string): string {
  const raw = (serverUrl || DEFAULT_CLOUD_SYNC_URL || '').trim().replace(/\/+$/, '');
  return raw || DEFAULT_CLOUD_SYNC_URL.replace(/\/+$/, '');
}

function isLightPalette(P: MobilePalette): boolean {
  const bg = (P.bg || '').trim().toUpperCase();
  return bg === '#FFFFFF' || bg === '#FFF' || bg === '#F8FAFC';
}

function formatDayGroupHeader(tsMs: number, nowMs: number): string {
  const d = new Date(tsMs);
  const now = new Date(nowMs);
  const startOf = (dt: Date) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((startOf(d) - startOf(now)) / 86_400_000);
  const weekday = d.toLocaleDateString(undefined, { weekday: 'short' });
  const datePart = d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
  if (diffDays === 0) return `Today · ${weekday}, ${datePart}`;
  if (diffDays === 1) return `Tomorrow · ${weekday}, ${datePart}`;
  if (diffDays === -1) return `Yesterday · ${weekday}, ${datePart}`;
  return `${weekday}, ${datePart}`;
}

function formatLocalEventTime(ev: EconomicNewsEvent): string {
  if (ev.isAllDay) return 'All Day';
  const d = new Date(ev.timeMs);
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

function impactBadgeLabel(impact: EconomicNewsImpact): string {
  if (impact === 'high') return 'HIGH';
  if (impact === 'medium') return 'MED';
  if (impact === 'low') return 'LOW';
  return 'HOL';
}

function resolveMobileChartInstrument(
  rawSymbol: string,
  symbols: readonly MobileSymbolEntry[],
): string {
  const target = rawSymbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!target) return rawSymbol;

  // Direct symbol match (preferring EXNESS/BINANCE_SPOT)
  const exact = symbols.find((s) => s.symbol.toUpperCase() === target);
  if (exact) return exact.id;

  // BTC <-> BTCUSDT / BTCUSD mapping
  if (target === 'BTCUSDT' || target === 'BTCUSD' || target === 'BTC') {
    const hit =
      symbols.find((s) => s.id === 'BINANCE_SPOT:BTCUSDT') ||
      symbols.find((s) => s.symbol.toUpperCase() === 'BTCUSDT') ||
      symbols.find((s) => s.symbol.toUpperCase() === 'BTCUSD');
    if (hit) return hit.id;
    return 'BINANCE_SPOT:BTCUSDT';
  }
  if (target === 'ETHUSDT' || target === 'ETHUSD' || target === 'ETH') {
    const hit =
      symbols.find((s) => s.id === 'BINANCE_SPOT:ETHUSDT') ||
      symbols.find((s) => s.symbol.toUpperCase() === 'ETHUSDT') ||
      symbols.find((s) => s.symbol.toUpperCase() === 'ETHUSD');
    if (hit) return hit.id;
    return 'BINANCE_SPOT:ETHUSDT';
  }

  // Fallback to EXNESS forex/metals id if not in current catalog subset
  const exnessHit = symbols.find((s) => s.id.toUpperCase() === `EXNESS:FOREX:${target}`);
  if (exnessHit) return exnessHit.id;
  return `EXNESS:FOREX:${target}`;
}

const CALENDAR_CURRENCIES = ['ALL', 'USD', 'EUR', 'GBP', 'JPY', 'INR', 'AUD', 'CAD', 'CHF', 'CNY'] as const;

type CalendarRangeFilter = 'today' | 'tomorrow' | 'week' | 'all';
type CalendarImpactFilter = 'high' | 'high_medium' | 'all';

const MobileEconomicCalendarPanel: React.FC<{
  palette: MobilePalette;
  serverUrl?: string;
  refreshSignal?: number;
}> = memo(({ palette: P, serverUrl, refreshSignal = 0 }) => {
  const isLight = isLightPalette(P);
  const baseUrl = useMemo(() => resolveWorkerBase(serverUrl), [serverUrl]);
  const [rangeFilter, setRangeFilter] = useState<CalendarRangeFilter>('week');
  const [impactFilter, setImpactFilter] = useState<CalendarImpactFilter>('high_medium');
  const [currencyFilter, setCurrencyFilter] = useState<string>('ALL');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [liveItems, setLiveItems] = useState<EconomicNewsEvent[]>(
    () =>
      cachedMobileCalendar &&
      cachedMobileCalendar.baseUrl === baseUrl &&
      Date.now() - cachedMobileCalendar.fetchedAtMs < NEWS_CACHE_TTL_MS
        ? cachedMobileCalendar.data.items
        : [],
  );
  const [feedSource, setFeedSource] = useState<'LIVE_FEED' | 'SCHEDULED'>(() =>
    cachedMobileCalendar && cachedMobileCalendar.data.items.length > 0 ? 'LIVE_FEED' : 'SCHEDULED',
  );
  const [loading, setLoading] = useState<boolean>(
    () =>
      !(
        cachedMobileCalendar &&
        cachedMobileCalendar.baseUrl === baseUrl &&
        Date.now() - cachedMobileCalendar.fetchedAtMs < NEWS_CACHE_TTL_MS
      ),
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
    };
  }, []);

  const fetchCalendar = useCallback(
    async (forceRefresh = false) => {
      if (
        !forceRefresh &&
        cachedMobileCalendar &&
        cachedMobileCalendar.baseUrl === baseUrl &&
        Date.now() - cachedMobileCalendar.fetchedAtMs < NEWS_CACHE_TTL_MS
      ) {
        setLiveItems(cachedMobileCalendar.data.items);
        setFeedSource(cachedMobileCalendar.data.items.length > 0 ? 'LIVE_FEED' : 'SCHEDULED');
        setLoading(false);
        return;
      }

      const seq = ++reqSeqRef.current;
      activeAbortRef.current?.abort();
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      activeAbortRef.current = controller;

      setLoading(true);
      setErrorMsg(null);
      const timer = controller ? window.setTimeout(() => controller.abort(), 9_000) : null;
      try {
        const qs = forceRefresh ? '?refresh=true' : '';
        const res = await fetch(`${baseUrl}/api/scanner/economic-news${qs}`, {
          headers: { Accept: 'application/json' },
          signal: controller?.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as {
          ok?: boolean;
          items?: EconomicNewsEvent[];
          source?: 'LIVE_FEED' | 'UNAVAILABLE';
        };
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        const items = Array.isArray(json?.items) ? json.items : [];
        cachedMobileCalendar = {
          baseUrl,
          fetchedAtMs: Date.now(),
          data: { items, source: items.length > 0 ? 'LIVE_FEED' : 'UNAVAILABLE' },
        };
        setLiveItems(items);
        setFeedSource(items.length > 0 ? 'LIVE_FEED' : 'SCHEDULED');
      } catch {
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        setErrorMsg('Live calendar temporarily offline — showing official central-bank macro schedule.');
        setFeedSource('SCHEDULED');
      } finally {
        if (timer !== null) window.clearTimeout(timer);
        if (activeAbortRef.current === controller) activeAbortRef.current = null;
        if (mountedRef.current && reqSeqRef.current === seq) setLoading(false);
      }
    },
    [baseUrl],
  );

  useEffect(() => {
    void fetchCalendar(refreshSignal > 0);
  }, [fetchCalendar, refreshSignal]);

  const scheduleDayKey = Math.floor(nowMs / 86_400_000);
  const allMergedEvents = useMemo(() => {
    const dayAnchorMs = scheduleDayKey * 86_400_000;
    const schedule = buildOfficialMacroSchedule(dayAnchorMs - 2 * 86_400_000, dayAnchorMs + 17 * 86_400_000);
    return mergeEconomicNewsEvents(liveItems, schedule);
  }, [liveItems, scheduleDayKey]);

  const nextHighUpcoming = useMemo(() => {
    const highOnly = allMergedEvents.filter((e) => e.impact === 'high');
    return findNextUpcomingEconomicEvent(highOnly, nowMs);
  }, [allMergedEvents, nowMs]);

  const isSubHourCountdown = Boolean(nextHighUpcoming && nextHighUpcoming.remainMs <= 3_600_000);
  useEffect(() => {
    const intervalMs = isSubHourCountdown ? 1_000 : 30_000;
    const id = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [isSubHourCountdown]);

  const filteredEvents = useMemo(() => {
    const todayStart = new Date(nowMs);
    todayStart.setHours(0, 0, 0, 0);
    const todayStartMs = todayStart.getTime();
    const tomorrowStartMs = todayStartMs + 86_400_000;
    const tomorrowEndMs = tomorrowStartMs + 86_400_000;
    const weekEndMs = todayStartMs + 7 * 86_400_000;
    const allEndMs = todayStartMs + 15 * 86_400_000;

    return allMergedEvents.filter((ev) => {
      if (rangeFilter === 'today') {
        if (ev.timeMs < todayStartMs || ev.timeMs >= tomorrowStartMs) return false;
      } else if (rangeFilter === 'tomorrow') {
        if (ev.timeMs < tomorrowStartMs || ev.timeMs >= tomorrowEndMs) return false;
      } else if (rangeFilter === 'week') {
        if (ev.timeMs < todayStartMs - 12 * 3_600_000 || ev.timeMs >= weekEndMs) return false;
      } else {
        if (ev.timeMs < todayStartMs - 86_400_000 || ev.timeMs >= allEndMs) return false;
      }

      if (impactFilter === 'high' && ev.impact !== 'high') return false;
      if (impactFilter === 'high_medium' && ev.impact !== 'high' && ev.impact !== 'medium') return false;

      if (currencyFilter !== 'ALL' && ev.currency.toUpperCase() !== currencyFilter) return false;
      return true;
    });
  }, [allMergedEvents, rangeFilter, impactFilter, currencyFilter, nowMs]);

  const groupedByDay = useMemo(() => {
    const map = new Map<string, { label: string; dayKey: string; events: EconomicNewsEvent[] }>();
    for (const ev of filteredEvents) {
      const d = new Date(ev.timeMs);
      const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      let group = map.get(dayKey);
      if (!group) {
        group = { dayKey, label: formatDayGroupHeader(ev.timeMs, nowMs), events: [] };
        map.set(dayKey, group);
      }
      group.events.push(ev);
    }
    return Array.from(map.values());
  }, [filteredEvents, nowMs]);

  return (
    <div
      data-testid="mobile-economic-calendar-panel"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        backgroundColor: P.bg,
      }}
    >
      {/* Compact Sticky Filter Strip */}
      <div
        style={{
          padding: '8px 12px',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          flexShrink: 0,
        }}
      >
        {/* Row 1: Date Range + Impact Toggle */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ display: 'flex', gap: 4, overflowX: 'auto' }}>
            {(
              [
                { id: 'today', label: 'Today' },
                { id: 'tomorrow', label: 'Tomorrow' },
                { id: 'week', label: '7D' },
                { id: 'all', label: '14D' },
              ] as const
            ).map((r) => {
              const active = rangeFilter === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  data-testid={`mobile-cal-range-${r.id}`}
                  onClick={() => setRangeFilter(r.id)}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 7,
                    border: `1px solid ${active ? P.accent : P.border}`,
                    backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                    color: active ? P.accentText : P.text,
                    fontSize: 11,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                  }}
                >
                  {r.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
            {(
              [
                { id: 'high', label: 'High' },
                { id: 'high_medium', label: 'H+M' },
                { id: 'all', label: 'All' },
              ] as const
            ).map((im) => {
              const active = impactFilter === im.id;
              return (
                <button
                  key={im.id}
                  type="button"
                  data-testid={`mobile-cal-impact-${im.id}`}
                  onClick={() => setImpactFilter(im.id)}
                  style={{
                    padding: '4px 7px',
                    borderRadius: 7,
                    border: `1px solid ${active ? '#F23645' : P.border}`,
                    backgroundColor: active ? 'rgba(242, 54, 69, 0.14)' : P.surfaceAlt,
                    color: active ? '#F23645' : P.muted,
                    fontSize: 10.5,
                    fontWeight: 800,
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                  }}
                >
                  {im.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Row 2: Currency Chips */}
        <div style={{ display: 'flex', gap: 5, overflowX: 'auto', paddingBottom: 1 }}>
          {CALENDAR_CURRENCIES.map((ccy) => {
            const active = currencyFilter === ccy;
            const badge = ccy === 'ALL' ? null : getEconomicCurrencyBadge(ccy);
            return (
              <button
                key={ccy}
                type="button"
                data-testid={`mobile-cal-ccy-${ccy}`}
                onClick={() => setCurrencyFilter(ccy)}
                style={{
                  padding: '3px 8px',
                  borderRadius: 999,
                  border: `1px solid ${active ? (badge?.color || P.accent) : P.border}`,
                  backgroundColor: active
                    ? badge
                      ? `${badge.color}24`
                      : P.accentSoft
                    : P.inputBg,
                  color: active ? (badge?.color || P.accentText) : P.muted,
                  fontSize: 10.5,
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                {ccy}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Calendar Feed */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          padding: '10px 12px 24px',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        {/* Next High-Impact Countdown Banner */}
        {nextHighUpcoming && (
          <div
            data-testid="mobile-cal-next-banner"
            style={{
              padding: '10px 12px',
              borderRadius: 12,
              backgroundColor: nextHighUpcoming.isImminent
                ? 'rgba(242, 54, 69, 0.14)'
                : P.surface,
              border: `1px solid ${nextHighUpcoming.isImminent ? '#F23645' : P.borderStrong}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Clock size={13} color={nextHighUpcoming.isImminent ? '#F23645' : '#F59E0B'} />
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 800,
                    letterSpacing: '0.04em',
                    textTransform: 'uppercase',
                    color: nextHighUpcoming.isImminent ? '#F23645' : '#F59E0B',
                  }}
                >
                  Next High-Impact
                </span>
              </div>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 800,
                  fontVariantNumeric: 'tabular-nums',
                  color: P.textStrong,
                  padding: '2px 7px',
                  borderRadius: 6,
                  backgroundColor: P.surfaceAlt,
                  border: `1px solid ${P.border}`,
                }}
              >
                in {nextHighUpcoming.countdownText}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  padding: '2px 6px',
                  borderRadius: 5,
                  backgroundColor: `${getEconomicCurrencyBadge(nextHighUpcoming.event.currency).color}22`,
                  color: getEconomicCurrencyBadge(nextHighUpcoming.event.currency).color,
                }}
              >
                {nextHighUpcoming.event.currency}
              </span>
              <span
                style={{
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: P.textStrong,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {nextHighUpcoming.event.title}
              </span>
            </div>
            {(nextHighUpcoming.event.forecast || nextHighUpcoming.event.previous) && (
              <div style={{ display: 'flex', gap: 12, fontSize: 11, color: P.muted }}>
                {nextHighUpcoming.event.forecast && (
                  <span>
                    Fcst: <strong style={{ color: P.text }}>{nextHighUpcoming.event.forecast}</strong>
                  </span>
                )}
                {nextHighUpcoming.event.previous && (
                  <span>
                    Prev: <strong style={{ color: P.text }}>{nextHighUpcoming.event.previous}</strong>
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Source Provenance Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 10.5,
            color: P.muted,
            padding: '0 2px',
          }}
        >
          <span>
            {filteredEvents.length} {filteredEvents.length === 1 ? 'event' : 'events'} ·{' '}
            {feedSource === 'LIVE_FEED' ? 'Live Macro Feed' : 'Official Macro Schedule'}
          </span>
          <span>Local Time</span>
        </div>

        {errorMsg && (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 10,
              backgroundColor: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              color: P.warningText,
              fontSize: 11,
              fontWeight: 600,
            }}
          >
            {errorMsg}
          </div>
        )}

        {loading && liveItems.length === 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[0, 1, 2, 3].map((k) => (
              <div
                key={k}
                style={{
                  height: 70,
                  borderRadius: 12,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.border}`,
                  opacity: 0.6,
                }}
              />
            ))}
          </div>
        ) : groupedByDay.length === 0 ? (
          <div
            data-testid="mobile-cal-empty"
            style={{
              padding: '28px 16px',
              borderRadius: 14,
              backgroundColor: P.surface,
              border: `1px solid ${P.border}`,
              textAlign: 'center',
              color: P.muted,
              fontSize: 12.5,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <CalendarDays size={24} color={P.muted} />
            <div>No macro events match the selected filters.</div>
            <button
              type="button"
              onClick={() => {
                setRangeFilter('all');
                setImpactFilter('all');
                setCurrencyFilter('ALL');
              }}
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                border: `1px solid ${P.accent}`,
                backgroundColor: P.accentSoft,
                color: P.accentText,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Show All 14D Events
            </button>
          </div>
        ) : (
          groupedByDay.map((group) => (
            <div key={group.dayKey} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 800,
                  color: P.muted,
                  letterSpacing: '0.03em',
                  textTransform: 'uppercase',
                  padding: '2px 2px 0',
                }}
              >
                {group.label}
              </div>
              {group.events.map((ev) => {
                const impColor = getEconomicImpactColor(ev.impact, isLight);
                const ccyBadge = getEconomicCurrencyBadge(ev.currency);
                const isPast = ev.timeMs < nowMs - 15 * 60_000;
                const verdict = compareEconomicActualVsForecast(ev.actual, ev.forecast, ev.title);
                const actualColor =
                  verdict === 'better'
                    ? P.green
                    : verdict === 'worse'
                      ? P.red
                      : P.textStrong;
                return (
                  <div
                    key={ev.id}
                    data-testid="mobile-cal-event-card"
                    style={{
                      padding: '10px 11px',
                      borderRadius: 12,
                      backgroundColor: P.surface,
                      border: `1px solid ${P.border}`,
                      borderLeft: `3px solid ${impColor}`,
                      opacity: isPast && !ev.actual ? 0.72 : 1,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 800,
                            fontVariantNumeric: 'tabular-nums',
                            color: P.textStrong,
                            minWidth: 38,
                          }}
                        >
                          {formatLocalEventTime(ev)}
                        </span>
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 800,
                            padding: '2px 6px',
                            borderRadius: 5,
                            backgroundColor: `${ccyBadge.color}20`,
                            color: ccyBadge.color,
                          }}
                        >
                          {ev.currency}
                        </span>
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 800,
                            padding: '2px 5px',
                            borderRadius: 5,
                            backgroundColor: `${impColor}20`,
                            color: impColor,
                          }}
                        >
                          {impactBadgeLabel(ev.impact)}
                        </span>
                      </div>
                      {ev.source === 'SCHEDULED' && (
                        <span style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>SCHED</span>
                      )}
                    </div>

                    <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong, lineHeight: 1.3 }}>
                      {ev.title}
                    </div>

                    {(ev.actual || ev.forecast || ev.previous) && (
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                          gap: 6,
                          padding: '6px 8px',
                          borderRadius: 8,
                          backgroundColor: P.inputBg,
                          border: `1px solid ${P.border}`,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>ACTUAL</div>
                          <div style={{ fontSize: 12, fontWeight: 800, color: ev.actual ? actualColor : P.muted }}>
                            {ev.actual || '—'}
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>FORECAST</div>
                          <div style={{ fontSize: 12, fontWeight: 700, color: P.text }}>
                            {ev.forecast || '—'}
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>PREVIOUS</div>
                          <div style={{ fontSize: 12, fontWeight: 700, color: P.muted }}>
                            {ev.previous || '—'}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );
});

const COT_CATEGORIES: ReadonlyArray<{ id: 'ALL' | CotMarketCategory; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'COMMODITIES', label: 'Metals & Oil' },
  { id: 'FOREX', label: 'Forex' },
  { id: 'CRYPTO', label: 'Crypto' },
  { id: 'INDICES', label: 'Indices' },
];

const MobileCotReportPanel: React.FC<{
  palette: MobilePalette;
  serverUrl?: string;
  symbols: readonly MobileSymbolEntry[];
  onSelectSymbol: (instrumentId: string) => void;
  refreshSignal?: number;
}> = memo(({ palette: P, serverUrl, symbols, onSelectSymbol, refreshSignal = 0 }) => {
  const baseUrl = useMemo(() => resolveWorkerBase(serverUrl), [serverUrl]);
  const [cotMode, setCotMode] = useState<CotReportMode>('institutional');
  const [viewMode, setViewMode] = useState<'markets' | 'pairs'>('markets');
  const [category, setCategory] = useState<'ALL' | CotMarketCategory>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [feed, setFeed] = useState<CotReportFeedResponse | null>(() =>
    cachedMobileCot &&
    cachedMobileCot.baseUrl === baseUrl &&
    Date.now() - cachedMobileCot.fetchedAtMs < COT_CACHE_TTL_MS
      ? cachedMobileCot.data
      : null,
  );
  const [loading, setLoading] = useState<boolean>(
    () =>
      !(
        cachedMobileCot &&
        cachedMobileCot.baseUrl === baseUrl &&
        Date.now() - cachedMobileCot.fetchedAtMs < COT_CACHE_TTL_MS
      ),
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
    };
  }, []);

  const fetchCot = useCallback(
    async (forceRefresh = false) => {
      if (
        !forceRefresh &&
        cachedMobileCot &&
        cachedMobileCot.baseUrl === baseUrl &&
        Date.now() - cachedMobileCot.fetchedAtMs < COT_CACHE_TTL_MS
      ) {
        setFeed(cachedMobileCot.data);
        setLoading(false);
        return;
      }

      const seq = ++reqSeqRef.current;
      activeAbortRef.current?.abort();
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      activeAbortRef.current = controller;

      setLoading(true);
      setErrorMsg(null);
      const timer = controller ? window.setTimeout(() => controller.abort(), 11_000) : null;
      try {
        const qs = forceRefresh ? '?refresh=true' : '';
        const res = await fetch(`${baseUrl}/api/scanner/cot-report${qs}`, {
          headers: { Accept: 'application/json' },
          signal: controller?.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as CotReportFeedResponse & { ok?: boolean };
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        const normalized: CotReportFeedResponse = {
          markets: Array.isArray(json?.markets) ? json.markets : [],
          latestReportDate: json?.latestReportDate ?? null,
          source: json?.source === 'CFTC_LIVE' ? 'CFTC_LIVE' : 'UNAVAILABLE',
          updatedAtMs: json?.updatedAtMs ?? Date.now(),
        };
        if (normalized.markets.length > 0) {
          cachedMobileCot = { baseUrl, fetchedAtMs: Date.now(), data: normalized };
        }
        setFeed(normalized);
        if (normalized.markets.length === 0) {
          setErrorMsg('Official CFTC COT dataset is temporarily unavailable. Tap refresh to retry.');
        }
      } catch {
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        setErrorMsg('Unable to reach CFTC COT Edge proxy. Check your connection and retry.');
      } finally {
        if (timer !== null) window.clearTimeout(timer);
        if (activeAbortRef.current === controller) activeAbortRef.current = null;
        if (mountedRef.current && reqSeqRef.current === seq) setLoading(false);
      }
    },
    [baseUrl],
  );

  useEffect(() => {
    void fetchCot(refreshSignal > 0);
  }, [fetchCot, refreshSignal]);

  const summaries = useMemo<CotMarketSummary[]>(() => {
    const markets: readonly CotMarketData[] = feed?.markets ?? [];
    const out: CotMarketSummary[] = [];
    for (const m of markets) {
      const s = computeCotMarketSummary(m, cotMode, 52);
      if (s) out.push(s);
    }
    return out;
  }, [feed, cotMode]);

  const filteredSummaries = useMemo(
    () =>
      category === 'ALL'
        ? summaries
        : summaries.filter((s) => s.market.category === category),
    [summaries, category],
  );

  const pairBiasList = useMemo<CotPairBiasItem[]>(() => {
    const allPairs = computeCotPairBiasMatrix(summaries);
    return category === 'ALL'
      ? allPairs
      : allPairs.filter((p) => p.category === category);
  }, [summaries, category]);

  const openChartFor = useCallback(
    (rawSym: string) => {
      const targetId = resolveMobileChartInstrument(rawSym, symbols);
      onSelectSymbol(targetId);
    },
    [symbols, onSelectSymbol],
  );

  const biasColors = (bias: CotMarketSummary['bias'] | CotPairBiasItem['direction']) => {
    if (bias === 'EXTREME_BULLISH' || bias === 'BULLISH') {
      return { fg: P.green, bg: 'rgba(16, 176, 147, 0.15)' };
    }
    if (bias === 'EXTREME_BEARISH' || bias === 'BEARISH') {
      return { fg: P.red, bg: 'rgba(236, 72, 84, 0.15)' };
    }
    return { fg: P.muted, bg: P.surfaceAlt };
  };

  return (
    <div
      data-testid="mobile-cot-report-panel"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        backgroundColor: P.bg,
      }}
    >
      {/* Compact Sticky Controls */}
      <div
        style={{
          padding: '8px 12px',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          {/* View Toggle: Contracts vs Pair Bias */}
          <div style={{ display: 'flex', gap: 4 }}>
            {(
              [
                { id: 'markets', label: 'Markets' },
                { id: 'pairs', label: 'Pair Bias' },
              ] as const
            ).map((v) => {
              const active = viewMode === v.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  data-testid={`mobile-cot-view-${v.id}`}
                  onClick={() => setViewMode(v.id)}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 7,
                    border: `1px solid ${active ? P.accent : P.border}`,
                    backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                    color: active ? P.accentText : P.text,
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  {v.label}
                </button>
              );
            })}
          </div>

          {/* Model Toggle: Institutional vs Legacy */}
          <div style={{ display: 'flex', gap: 4 }}>
            {(
              [
                { id: 'institutional', label: 'TFF / Disagg' },
                { id: 'legacy', label: 'Legacy' },
              ] as const
            ).map((m) => {
              const active = cotMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`mobile-cot-mode-${m.id}`}
                  onClick={() => setCotMode(m.id)}
                  style={{
                    padding: '4px 8px',
                    borderRadius: 7,
                    border: `1px solid ${active ? P.accent : P.border}`,
                    backgroundColor: active ? P.accentSoft : P.inputBg,
                    color: active ? P.accentText : P.muted,
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Category Pills */}
        <div style={{ display: 'flex', gap: 5, overflowX: 'auto', paddingBottom: 1 }}>
          {COT_CATEGORIES.map((c) => {
            const active = category === c.id;
            return (
              <button
                key={c.id}
                type="button"
                data-testid={`mobile-cot-cat-${c.id}`}
                onClick={() => setCategory(c.id)}
                style={{
                  padding: '3px 9px',
                  borderRadius: 999,
                  border: `1px solid ${active ? P.accent : P.border}`,
                  backgroundColor: active ? P.accentSoft : P.inputBg,
                  color: active ? P.accentText : P.muted,
                  fontSize: 10.5,
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                {c.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable COT Feed */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          padding: '10px 12px 24px',
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
        }}
      >
        {/* Official CFTC Provenance Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 10.5,
            color: P.muted,
            padding: '0 2px',
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Landmark size={12} color={P.accentText} />
            Official CFTC Weekly Positioning
          </span>
          <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }}>
            {feed?.latestReportDate ? `Report: ${feed.latestReportDate}` : loading ? 'Loading…' : '—'}
          </span>
        </div>

        {errorMsg && (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              backgroundColor: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              color: P.warningText,
              fontSize: 11.5,
              fontWeight: 600,
            }}
          >
            {errorMsg}
          </div>
        )}

        {loading && summaries.length === 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[0, 1, 2, 3].map((k) => (
              <div
                key={k}
                style={{
                  height: 112,
                  borderRadius: 12,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.border}`,
                  opacity: 0.6,
                }}
              />
            ))}
          </div>
        ) : viewMode === 'pairs' ? (
          pairBiasList.length === 0 ? (
            <div
              style={{
                padding: '28px 16px',
                borderRadius: 14,
                backgroundColor: P.surface,
                border: `1px solid ${P.border}`,
                textAlign: 'center',
                color: P.muted,
                fontSize: 12.5,
              }}
            >
              No institutional pair signals available for this category.
            </div>
          ) : (
            pairBiasList.map((item) => {
              const col = biasColors(item.direction);
              const wowUp = item.wowDelta >= 0;
              return (
                <div
                  key={item.pair}
                  data-testid={`mobile-cot-pair-${item.pair}`}
                  style={{
                    padding: '11px 12px',
                    borderRadius: 12,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong }}>
                          {item.pair}
                        </span>
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 800,
                            padding: '2px 6px',
                            borderRadius: 5,
                            backgroundColor: col.bg,
                            color: col.fg,
                          }}
                        >
                          {formatCotPlaybookLabel(item.playbook)}
                        </span>
                      </div>
                      <div style={{ fontSize: 10.5, color: P.muted }}>{item.label}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => openChartFor(item.pair)}
                      style={{
                        padding: '5px 9px',
                        borderRadius: 8,
                        border: `1px solid ${P.accent}`,
                        backgroundColor: P.accentSoft,
                        color: P.accentText,
                        fontSize: 11,
                        fontWeight: 800,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 3,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <TrendingUp size={12} />
                      Chart
                    </button>
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                      gap: 6,
                      padding: '6px 8px',
                      borderRadius: 8,
                      backgroundColor: P.inputBg,
                      border: `1px solid ${P.border}`,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>CONVICTION</div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: col.fg }}>
                        {item.score > 0 ? `+${item.score}` : item.score}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>COT INDEX</div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: P.textStrong }}>
                        {Math.round(item.effectiveCotIndex)}%
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>WoW FLOW</div>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 800,
                          color: wowUp ? P.green : P.red,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 2,
                        }}
                      >
                        {wowUp ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
                        {formatCotContracts(item.wowDelta, true)}
                      </div>
                    </div>
                  </div>

                  <div style={{ fontSize: 11, color: P.muted, lineHeight: 1.35 }}>
                    <strong style={{ color: P.text }}>{formatCotFlowLabel(item.flowRegime)}</strong>
                    {' · '}
                    {item.rationale}
                  </div>
                </div>
              );
            })
          )
        ) : filteredSummaries.length === 0 ? (
          <div
            style={{
              padding: '28px 16px',
              borderRadius: 14,
              backgroundColor: P.surface,
              border: `1px solid ${P.border}`,
              textAlign: 'center',
              color: P.muted,
              fontSize: 12.5,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Globe2 size={24} color={P.muted} />
            <div>No CFTC COT markets available in this category.</div>
          </div>
        ) : (
          filteredSummaries.map((s) => {
            const meta = getCotSeriesMeta(cotMode, s.market.instModel);
            const col = biasColors(s.bias);
            const wowUp = s.primaryWowDelta >= 0;
            const expanded = expandedId === s.market.id;
            const longPct = Math.max(0, Math.min(100, s.primaryLongPct));
            const shortPct = Math.round((100 - longPct) * 10) / 10;

            return (
              <div
                key={s.market.id}
                data-testid={`mobile-cot-card-${s.market.id}`}
                style={{
                  padding: '11px 12px',
                  borderRadius: 12,
                  backgroundColor: P.surface,
                  border: `1px solid ${expanded ? P.accent : P.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                {/* Card Header */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong }}>
                        {s.market.shortLabel}
                      </span>
                      <span
                        style={{
                          fontSize: 9.5,
                          fontWeight: 800,
                          padding: '2px 6px',
                          borderRadius: 5,
                          backgroundColor: col.bg,
                          color: col.fg,
                        }}
                      >
                        {formatCotBiasLabel(s.bias)}
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 10.5,
                        color: P.muted,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {s.market.name} · {s.market.exchange}
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid={`mobile-cot-chart-${s.market.id}`}
                    onClick={() => openChartFor(s.market.defaultChartSymbol)}
                    style={{
                      padding: '5px 9px',
                      borderRadius: 8,
                      border: `1px solid ${P.accent}`,
                      backgroundColor: P.accentSoft,
                      color: P.accentText,
                      fontSize: 11,
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 3,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    <TrendingUp size={12} />
                    Chart
                  </button>
                </div>

                {/* Long / Short Positioning Skew Bar */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 10.5,
                      fontWeight: 700,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <span style={{ color: P.green }}>
                      {meta.primaryShort} Long {longPct.toFixed(1)}%
                    </span>
                    <span style={{ color: P.red }}>Short {shortPct.toFixed(1)}%</span>
                  </div>
                  <div
                    style={{
                      height: 6,
                      borderRadius: 999,
                      backgroundColor: 'rgba(236, 72, 84, 0.42)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${longPct}%`,
                        height: '100%',
                        backgroundColor: P.green,
                      }}
                    />
                  </div>
                </div>

                {/* 3-Column Metrics Strip */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                    gap: 6,
                    padding: '7px 8px',
                    borderRadius: 8,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.border}`,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>
                      {meta.primaryShort.toUpperCase()} NET
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: s.primaryNet >= 0 ? P.green : P.red }}>
                      {formatCotContracts(s.primaryNet, true)}
                    </div>
                    <div style={{ fontSize: 10, fontWeight: 700, color: wowUp ? P.green : P.red }}>
                      {wowUp ? '▲' : '▼'} {formatCotContracts(s.primaryWowDelta, true)}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>52W COT IDX</div>
                    <div
                      style={{
                        fontSize: 12,
                        fontWeight: 800,
                        color: s.cotIndex >= 80 ? P.green : s.cotIndex <= 20 ? P.red : P.textStrong,
                      }}
                    >
                      {Math.round(s.cotIndex)}%
                    </div>
                    <div style={{ fontSize: 10, color: P.muted, fontWeight: 600 }}>
                      OI {s.netPctOfOi > 0 ? `+${s.netPctOfOi}%` : `${s.netPctOfOi}%`}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>
                      {meta.secondaryShort.toUpperCase()}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: s.secondaryNet >= 0 ? P.green : P.red }}>
                      {formatCotContracts(s.secondaryNet, true)}
                    </div>
                    <div style={{ fontSize: 10, color: P.muted, fontWeight: 600 }}>
                      {formatCotFlowLabel(s.flowRegime)}
                    </div>
                  </div>
                </div>

                {/* Expandable Full Institutional Breakdown */}
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : s.market.id)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    padding: '2px 0',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    color: P.muted,
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <span>
                    {formatCotAlignmentLabel(s.alignment)} · OI {formatCotContracts(s.openInterest)}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 3, color: P.accentText }}>
                    {expanded ? 'Hide details' : 'Details'}
                    {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </span>
                </button>

                {expanded && (
                  <div
                    style={{
                      padding: '8px 9px',
                      borderRadius: 8,
                      backgroundColor: P.surfaceAlt,
                      border: `1px solid ${P.border}`,
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                      gap: 7,
                      fontSize: 11,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <div>
                      <span style={{ color: P.muted }}>Longs: </span>
                      <strong style={{ color: P.green }}>{formatCotContracts(s.primaryLong)}</strong>
                    </div>
                    <div>
                      <span style={{ color: P.muted }}>Shorts: </span>
                      <strong style={{ color: P.red }}>{formatCotContracts(s.primaryShort)}</strong>
                    </div>
                    <div>
                      <span style={{ color: P.muted }}>4W Flow: </span>
                      <strong style={{ color: s.fourWeekDelta >= 0 ? P.green : P.red }}>
                        {formatCotContracts(s.fourWeekDelta, true)}
                      </strong>
                    </div>
                    <div>
                      <span style={{ color: P.muted }}>OI WoW: </span>
                      <strong style={{ color: s.oiWowDelta >= 0 ? P.green : P.red }}>
                        {formatCotContracts(s.oiWowDelta, true)}
                      </strong>
                    </div>
                    <div>
                      <span style={{ color: P.muted }}>{meta.tertiaryShort}: </span>
                      <strong style={{ color: P.text }}>{formatCotContracts(s.tertiaryNet, true)}</strong>
                    </div>
                    <div>
                      <span style={{ color: P.muted }}>Score: </span>
                      <strong style={{ color: col.fg }}>
                        {s.institutionalScore > 0 ? `+${s.institutionalScore}` : s.institutionalScore}/100
                      </strong>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
});

export const MobileMacroPanels: React.FC<{
  mode: MobileMacroPanelKind;
  palette: MobilePalette;
  serverUrl?: string;
  symbols: readonly MobileSymbolEntry[];
  onSelectSymbol: (instrumentId: string) => void;
  refreshSignal?: number;
}> = memo(({ mode, palette, serverUrl, symbols, onSelectSymbol, refreshSignal = 0 }) => {
  if (mode === 'calendar') {
    return (
      <MobileEconomicCalendarPanel
        palette={palette}
        serverUrl={serverUrl}
        refreshSignal={refreshSignal}
      />
    );
  }
  return (
    <MobileCotReportPanel
      palette={palette}
      serverUrl={serverUrl}
      symbols={symbols}
      onSelectSymbol={onSelectSymbol}
      refreshSignal={refreshSignal}
    />
  );
});

export default MobileMacroPanels;
