import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CalendarClock,
  Crosshair,
  RefreshCw,
  Search,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  CorporateEventItem,
  CorporateEventsResponse,
  EventCalendarCategory,
  EventCalendarUniverse,
  EventCalendarWindow,
} from '../../types/market';
import type { StrikePickerBias } from './smart-strike-engine';
import { openNseSpotChart } from './nse-chart-helper';

export interface EventCalendarPanelProps {
  onPickStrikesForSymbol?: (symbol: string, bias: StrikePickerBias) => void;
}

const WINDOW_OPTIONS: readonly EventCalendarWindow[] = [7, 15, 30];
const UNIVERSE_OPTIONS: ReadonlyArray<{ id: EventCalendarUniverse; label: string }> = [
  { id: 'ALL', label: 'All NSE' },
  { id: 'FO', label: 'F&O Stocks' },
];
const CATEGORY_OPTIONS: ReadonlyArray<{ id: EventCalendarCategory; label: string }> = [
  { id: 'ALL', label: 'All Events' },
  { id: 'RESULTS', label: 'Results' },
  { id: 'BONUS_SPLIT', label: 'Bonus / Split / Rights' },
  { id: 'DIVIDEND', label: 'Dividend' },
  { id: 'BOARD_MEETING', label: 'Board Meetings' },
];

function getCategoryMeta(cat: CorporateEventItem['category']): { label: string; color: string } {
  switch (cat) {
    case 'RESULTS':
      return { label: 'Results', color: '#F59E0B' };
    case 'BONUS_SPLIT':
      return { label: 'Bonus / Split', color: '#A855F7' };
    case 'DIVIDEND':
      return { label: 'Dividend', color: '#089981' };
    default:
      return { label: 'Board Meeting', color: '#2962FF' };
  }
}

function formatCountdown(days: number): { label: string; color: string } {
  if (!Number.isFinite(days)) return { label: '--', color: '#848E9C' };
  if (days < 0) return { label: 'Passed', color: '#848E9C' };
  if (days === 0) return { label: 'Today', color: '#F23645' };
  if (days === 1) return { label: 'Tomorrow', color: '#F23645' };
  if (days <= 7) return { label: `In ${Math.round(days)}d`, color: '#F59E0B' };
  return { label: `In ${Math.round(days)}d`, color: '#848E9C' };
}

export const EventCalendarPanel: React.FC<EventCalendarPanelProps> = React.memo(({
  onPickStrikesForSymbol,
}) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const { windowDays, universe, categoryFilter } = useAppStore(
    (s) => s.scannerPreferences.eventCalendar,
  );
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [data, setData] = useState<CorporateEventsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const reqIdRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const colors = useMemo(
    () => ({
      bg: isDark ? '#0F131D' : '#FFFFFF',
      cardBg: isDark ? '#151A28' : '#F8FAFC',
      headerBg: isDark ? 'rgba(0, 0, 0, 0.18)' : '#F1F5F9',
      border: isDark ? 'rgba(255, 255, 255, 0.09)' : '#E2E8F0',
      text: isDark ? '#E1E3E6' : '#0F172A',
      subText: isDark ? '#848E9C' : '#64748B',
      inputBg: isDark ? '#0B0E14' : '#FFFFFF',
    }),
    [isDark],
  );

  const loadEvents = useCallback(
    async (
      win: EventCalendarWindow,
      univ: EventCalendarUniverse,
      cat: EventCalendarCategory,
      forceRefresh = false,
    ) => {
      const reqId = ++reqIdRef.current;
      setIsLoading(true);
      setFetchError(null);
      try {
        const res = await backendClient.fetchEventCalendar({
          windowDays: win,
          universe: univ,
          categoryFilter: cat,
          refresh: forceRefresh,
        });
        if (!isMountedRef.current || reqId !== reqIdRef.current) return;
        setData(res);
      } catch (err) {
        if (!isMountedRef.current || reqId !== reqIdRef.current) return;
        setFetchError(err instanceof Error ? err.message : 'Unable to load corporate events.');
      } finally {
        if (isMountedRef.current && reqId === reqIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadEvents(windowDays, universe, categoryFilter, false);
  }, [windowDays, universe, categoryFilter, loadEvents]);

  const filteredItems = useMemo(() => {
    const items = data?.items ?? [];
    const q = searchQuery.trim().toUpperCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        (it.symbol || '').toUpperCase().includes(q) ||
        (it.company || '').toUpperCase().includes(q) ||
        (it.title || '').toUpperCase().includes(q),
    );
  }, [data?.items, searchQuery]);

  const openStockChart = useCallback((item: CorporateEventItem) => {
    openNseSpotChart(item.symbol, { timeframe: '1D' });
  }, []);

  const summary = data?.summary;

  return (
    <div
      data-testid="event-calendar-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        background: colors.bg,
        overflow: 'hidden',
      }}
    >
      {/* Header & Controls */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: '12px 16px',
          borderBottom: `1px solid ${colors.border}`,
          background: colors.headerBg,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <CalendarClock size={16} color="#F59E0B" />
            <span style={{ fontSize: 13.5, fontWeight: 700, color: colors.text }}>
              Corporate Results, Dividends &amp; Bonus / Split Calendar
            </span>
            <span style={{ fontSize: 11, color: colors.subText }}>
              Event-risk guard for positional trades
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {WINDOW_OPTIONS.map((w) => {
              const active = windowDays === w;
              return (
                <button
                  key={w}
                  type="button"
                  data-testid={`ec-window-${w}`}
                  onClick={() => updateScannerPreferences({ eventCalendar: { windowDays: w } })}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 5,
                    border: `1px solid ${active ? '#2962FF' : colors.border}`,
                    background: active ? '#2962FF' : colors.inputBg,
                    color: active ? '#FFFFFF' : colors.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Next {w}D
                </button>
              );
            })}

            <button
              type="button"
              data-testid="ec-refresh-btn"
              onClick={() => void loadEvents(windowDays, universe, categoryFilter, true)}
              disabled={isLoading}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 11px',
                borderRadius: 6,
                border: 'none',
                background: '#2962FF',
                color: '#FFFFFF',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: isLoading ? 'wait' : 'pointer',
                opacity: isLoading ? 0.7 : 1,
              }}
            >
              <RefreshCw size={12} />
              <span>{isLoading ? 'Loading...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Filters Row */}
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {UNIVERSE_OPTIONS.map((u) => {
              const active = universe === u.id;
              return (
                <button
                  key={u.id}
                  type="button"
                  data-testid={`ec-universe-${u.id}`}
                  onClick={() => updateScannerPreferences({ eventCalendar: { universe: u.id } })}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 5,
                    border: `1px solid ${active ? '#089981' : colors.border}`,
                    background: active ? '#089981' : colors.inputBg,
                    color: active ? '#FFFFFF' : colors.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {u.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {CATEGORY_OPTIONS.map((cat) => {
              const active = categoryFilter === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  data-testid={`ec-cat-${cat.id}`}
                  onClick={() =>
                    updateScannerPreferences({ eventCalendar: { categoryFilter: cat.id } })
                  }
                  style={{
                    padding: '4px 9px',
                    borderRadius: 5,
                    border: `1px solid ${active ? '#2962FF' : colors.border}`,
                    background: active ? '#2962FF' : colors.inputBg,
                    color: active ? '#FFFFFF' : colors.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          <div
            style={{
              marginLeft: 'auto',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 8px',
              borderRadius: 6,
              border: `1px solid ${colors.border}`,
              background: colors.inputBg,
            }}
          >
            <Search size={12} color={colors.subText} />
            <input
              type="text"
              data-testid="ec-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search stock / event..."
              style={{
                width: 135,
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: colors.text,
                fontSize: 11.5,
              }}
            />
          </div>
        </div>
      </div>

      {/* Scrollable Body (block container wrapping flex column prevents flex compression) */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '14px 14px 22px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {(fetchError || data?.statusReason) && (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: `1px solid ${isDark ? 'rgba(245, 158, 11, 0.35)' : '#FCD34D'}`,
                background: isDark ? 'rgba(245, 158, 11, 0.08)' : '#FFFBEB',
                color: isDark ? '#FBBF24' : '#B45309',
                fontSize: 11.5,
              }}
            >
              {fetchError || data?.statusReason}
            </div>
          )}

          {/* Top KPI Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
              gap: 10,
            }}
          >
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: `1px solid ${colors.border}`,
                background: colors.cardBg,
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>
                UPCOMING EVENTS ({windowDays}D)
              </div>
              <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>
                {summary?.totalCount ?? 0}{' '}
                <span style={{ fontSize: 11.5, color: '#089981' }}>
                  ({summary?.foCount ?? 0} F&amp;O)
                </span>
              </div>
            </div>

            <div
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: `1px solid ${isDark ? 'rgba(242, 54, 69, 0.35)' : '#FECACA'}`,
                background: isDark ? 'rgba(242, 54, 69, 0.08)' : '#FEF2F2',
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, color: '#F23645' }}>
                CRITICAL (TODAY / TOMORROW)
              </div>
              <div style={{ fontSize: 18, fontWeight: 700, color: '#F23645' }}>
                {summary?.criticalCount ?? 0}
              </div>
            </div>

            <div
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: `1px solid ${colors.border}`,
                background: colors.cardBg,
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, color: '#F59E0B' }}>
                QUARTERLY RESULTS
              </div>
              <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>
                {summary?.resultsCount ?? 0}
              </div>
            </div>

            <div
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: `1px solid ${colors.border}`,
                background: colors.cardBg,
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, color: '#A855F7' }}>
                DIVIDEND / BONUS / SPLIT
              </div>
              <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>
                {summary?.corpActionCount ?? 0}
              </div>
            </div>
          </div>

          {/* Events Table */}
          <section
            data-testid="event-calendar-table"
            style={{
              borderRadius: 10,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              overflow: 'hidden',
            }}
          >
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr
                    style={{
                      color: colors.subText,
                      textAlign: 'left',
                      borderBottom: `1px solid ${colors.border}`,
                      background: colors.headerBg,
                      fontSize: 10.5,
                    }}
                  >
                    <th style={{ padding: '8px 12px' }}>Script</th>
                    <th style={{ padding: '8px 8px' }}>Event Date</th>
                    <th style={{ padding: '8px 8px' }}>Category</th>
                    <th style={{ padding: '8px 8px' }}>Subject / Purpose</th>
                    <th style={{ padding: '8px 12px', textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        style={{ padding: 18, textAlign: 'center', color: colors.subText }}
                      >
                        {isLoading
                          ? 'Fetching NSE Corporate Event Calendar...'
                          : 'No upcoming corporate events match this filter.'}
                      </td>
                    </tr>
                  ) : (
                    filteredItems.map((row) => {
                      const catMeta = getCategoryMeta(row.category);
                      const cd = formatCountdown(row.daysRemaining);
                      return (
                        <tr
                          key={row.id}
                          data-testid={`ec-row-${row.symbol}`}
                          style={{
                            borderBottom: `1px solid ${colors.border}`,
                            verticalAlign: 'middle',
                          }}
                        >
                          <td style={{ padding: '9px 12px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span style={{ fontWeight: 700, color: colors.text }}>
                                {row.symbol}
                              </span>
                              {row.isFo && (
                                <span
                                  style={{
                                    fontSize: 9.5,
                                    fontWeight: 700,
                                    padding: '1px 5px',
                                    borderRadius: 4,
                                    background: 'rgba(8, 153, 129, 0.16)',
                                    color: '#089981',
                                  }}
                                >
                                  F&amp;O
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 10.5, color: colors.subText }}>
                              {row.company}
                            </div>
                          </td>
                          <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>
                            <div style={{ fontWeight: 600, color: colors.text }}>
                              {row.dateLabel}
                            </div>
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: 4,
                                background: `${cd.color}20`,
                                color: cd.color,
                              }}
                            >
                              {cd.label}
                            </span>
                          </td>
                          <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: 5,
                                background: `${catMeta.color}20`,
                                color: catMeta.color,
                              }}
                            >
                              {catMeta.label}
                            </span>
                          </td>
                          <td style={{ padding: '9px 8px', maxWidth: 420 }}>
                            <div style={{ fontWeight: 600, color: colors.text }}>{row.title}</div>
                            {row.details && row.details !== row.title && (
                              <div
                                style={{
                                  fontSize: 10.5,
                                  color: colors.subText,
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  maxWidth: 410,
                                }}
                                title={row.details}
                              >
                                {row.details}
                              </div>
                            )}
                          </td>
                          <td style={{ padding: '9px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                              <button
                                type="button"
                                data-testid={`ec-chart-${row.symbol}`}
                                onClick={() => openStockChart(row)}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  padding: '3px 7px',
                                  borderRadius: 5,
                                  border: `1px solid ${colors.border}`,
                                  background: colors.inputBg,
                                  color: colors.text,
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                <span>Chart</span>
                                <ArrowUpRight size={11} />
                              </button>
                              {row.isFo && onPickStrikesForSymbol && (
                                <button
                                  type="button"
                                  data-testid={`ec-strikes-${row.symbol}`}
                                  onClick={() => onPickStrikesForSymbol(row.symbol, 'BULLISH_BUY')}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 3,
                                    padding: '3px 7px',
                                    borderRadius: 5,
                                    border: 'none',
                                    background: 'rgba(41, 98, 255, 0.16)',
                                    color: '#2962FF',
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <Crosshair size={11} />
                                  <span>Strikes</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
});
