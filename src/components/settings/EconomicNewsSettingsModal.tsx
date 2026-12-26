import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, RotateCcw, CalendarClock, RefreshCw } from 'lucide-react';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import {
  abbreviateEconomicEventTitle,
  buildOfficialMacroSchedule,
  filterEconomicNewsEvents,
  formatEconomicCountdown,
  getEconomicImpactColor,
  mergeEconomicNewsEvents,
  resolveRelevantCurrenciesForSymbol,
  type EconomicNewsEvent,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import { resolveEffectiveIanaTimezone, resolveExchangeIanaTimezone } from '../../utils/timezones';

interface EconomicNewsSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const DAY_MS = 86_400_000;

export const EconomicNewsSettingsModal: React.FC<EconomicNewsSettingsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const instruments = useAppStore((s) => s.instruments);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';

  const [liveEvents, setLiveEvents] = useState<EconomicNewsEvent[]>([]);
  const [feedSource, setFeedSource] = useState<'LIVE_FEED' | 'SCHEDULED'>('SCHEDULED');
  const [refreshing, setRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const mountedRef = useRef(true);
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(isOpen);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const activeInstrument = useMemo(
    () =>
      instruments.find((i) => i.id === selectedInstrumentId) ||
      instruments.find((i) => i.symbol === selectedSymbol),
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

  const loadFeed = useCallback(async (forceRefresh = false) => {
    setRefreshing(true);
    try {
      const res = await backendClient.fetchEconomicNews({ refresh: forceRefresh });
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
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setNowMs(Date.now());
    void loadFeed(false);
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [isOpen, loadFeed]);

  const impactFilter = chartSettings.economicNewsImpactFilter || 'high';
  const currencyScope = chartSettings.economicNewsCurrencyScope || 'auto';
  const showVerticalLines = Boolean(chartSettings.economicNewsShowVerticalLines);
  const showCountdown = chartSettings.economicNewsShowCountdown ?? true;
  const showPast = chartSettings.economicNewsShowPast ?? true;

  const autoCurrencies = useMemo(
    () =>
      Array.from(
        resolveRelevantCurrenciesForSymbol(
          selectedSymbol,
          selectedInstrumentId ?? undefined,
          activeInstrument?.dataProvider,
        ),
      ),
    [selectedSymbol, selectedInstrumentId, activeInstrument?.dataProvider],
  );

  const upcomingPreview = useMemo(() => {
    if (!isOpen) return [];
    const now = Date.now();
    const scheduled = buildOfficialMacroSchedule(now - DAY_MS, now + 45 * DAY_MS);
    const merged = mergeEconomicNewsEvents(liveEvents, scheduled);
    const filtered = filterEconomicNewsEvents(merged, {
      symbol: selectedSymbol,
      instrumentId: selectedInstrumentId ?? undefined,
      provider: activeInstrument?.dataProvider,
      impactFilter,
      currencyScope,
      showPast: false,
      nowMs: now,
    });
    return filtered.slice(0, 6);
  }, [
    isOpen,
    liveEvents,
    selectedSymbol,
    selectedInstrumentId,
    activeInstrument?.dataProvider,
    impactFilter,
    currencyScope,
  ]);

  if (!isOpen) return null;

  const updateAndSave = (partial: Parameters<typeof updateChartSettings>[0]) => {
    updateChartSettings(partial);
    void backendClient.saveChartSettings();
  };

  const handleReset = () => {
    updateAndSave({
      economicNewsHidden: false,
      economicNewsImpactFilter: 'high',
      economicNewsCurrencyScope: 'auto',
      economicNewsShowVerticalLines: false,
      economicNewsShowCountdown: true,
      economicNewsShowPast: true,
      eventsMarkersVisible: true,
    });
  };

  const surfaceBg = isDark ? '#181C27' : '#FFFFFF';
  const subtleBg = isDark ? '#111520' : '#F8FAFC';
  const borderCol = isDark ? '#2A2E39' : '#D1D4DC';
  const textPrimary = isDark ? '#E0E3EB' : '#131722';
  const textMuted = isDark ? '#868993' : '#64748B';

  return (
    <div
      data-testid="economic-news-settings-modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.55)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        ref={cardRef}
        data-testid="economic-news-settings-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '450px',
          maxWidth: '94vw',
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: surfaceBg,
          border: `1px solid ${borderCol}`,
          borderRadius: '10px',
          boxShadow: isDark
            ? '0 18px 46px rgba(0, 0, 0, 0.55)'
            : '0 16px 40px rgba(15, 23, 42, 0.16)',
          color: textPrimary,
          overflow: 'hidden',
          fontSize: '12px',
          fontFamily: 'var(--font-ui)',
          ...dragStyle,
        }}
      >
        {/* Header (Movable) */}
        <div
          data-testid="economic-news-settings-header"
          onMouseDown={headerDragProps.onMouseDown}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: `1px solid ${borderCol}`,
            ...headerDragProps.style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600, fontSize: '13px' }}>
            <CalendarClock size={15} color="#F23645" />
            <span>Economic News &amp; Events</span>
            <span
              style={{
                fontSize: '9.5px',
                fontWeight: 700,
                padding: '2px 6px',
                borderRadius: '4px',
                backgroundColor:
                  feedSource === 'LIVE_FEED'
                    ? 'rgba(8, 153, 129, 0.16)'
                    : 'rgba(245, 158, 11, 0.16)',
                color: feedSource === 'LIVE_FEED' ? '#089981' : '#F59E0B',
              }}
            >
              {feedSource === 'LIVE_FEED' ? 'LIVE FEED' : 'OFFICIAL SCHEDULE'}
            </span>
          </div>
          <button
            type="button"
            aria-label="Close Economic News Settings"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: textMuted,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div
          style={{
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            overflowY: 'auto',
          }}
        >
          {/* Impact Filter */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <span style={{ fontWeight: 600 }}>Impact Tier</span>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr 1fr',
                gap: '6px',
                padding: '3px',
                borderRadius: '7px',
                backgroundColor: subtleBg,
                border: `1px solid ${borderCol}`,
              }}
            >
              {([
                { id: 'high', label: 'High Only' },
                { id: 'high_medium', label: 'High + Med' },
                { id: 'all', label: 'High/Med/Low' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`econ-impact-${opt.id}`}
                  onClick={() => updateAndSave({ economicNewsImpactFilter: opt.id })}
                  style={{
                    height: '28px',
                    borderRadius: '5px',
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    backgroundColor: impactFilter === opt.id ? '#F23645' : 'transparent',
                    color: impactFilter === opt.id ? '#FFFFFF' : textMuted,
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Currency Scope */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontWeight: 600 }}>Currency Scope</span>
              <span style={{ fontSize: '11px', color: '#2962FF', fontWeight: 600 }}>
                {currencyScope === 'auto'
                  ? `${selectedSymbol} → ${autoCurrencies.join(' · ')}`
                  : 'USD · EUR · GBP · JPY · INR · Major'}
              </span>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '6px',
                padding: '3px',
                borderRadius: '7px',
                backgroundColor: subtleBg,
                border: `1px solid ${borderCol}`,
              }}
            >
              {([
                { id: 'auto', label: 'Auto (Active Symbol)' },
                { id: 'all_major', label: 'All Major Currencies' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`econ-scope-${opt.id}`}
                  onClick={() => updateAndSave({ economicNewsCurrencyScope: opt.id })}
                  style={{
                    height: '28px',
                    borderRadius: '5px',
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    backgroundColor: currencyScope === opt.id ? '#2962FF' : 'transparent',
                    color: currencyScope === opt.id ? '#FFFFFF' : textMuted,
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Display Toggles */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              padding: '10px 12px',
              borderRadius: '8px',
              backgroundColor: subtleBg,
              border: `1px solid ${borderCol}`,
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
              <span>Show Vertical Event Guide Lines</span>
              <input
                type="checkbox"
                data-testid="econ-toggle-lines"
                checked={showVerticalLines}
                onChange={(e) => updateAndSave({ economicNewsShowVerticalLines: e.target.checked })}
              />
            </label>

            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
              <span>Show Upcoming Event Countdown Badge</span>
              <input
                type="checkbox"
                data-testid="econ-toggle-countdown"
                checked={showCountdown}
                onChange={(e) => updateAndSave({ economicNewsShowCountdown: e.target.checked })}
              />
            </label>

            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
              <span>Show Historical Events on Chart Timeline</span>
              <input
                type="checkbox"
                data-testid="econ-toggle-past"
                checked={showPast}
                onChange={(e) => updateAndSave({ economicNewsShowPast: e.target.checked })}
              />
            </label>
          </div>

          {/* Upcoming Catalysts Preview */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontWeight: 600 }}>Upcoming Catalysts</span>
              <button
                type="button"
                data-testid="econ-refresh-btn"
                onClick={() => void loadFeed(true)}
                disabled={refreshing}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  background: 'transparent',
                  border: `1px solid ${borderCol}`,
                  borderRadius: '5px',
                  padding: '2px 7px',
                  fontSize: '10.5px',
                  color: textMuted,
                  cursor: 'pointer',
                }}
              >
                <RefreshCw size={11} />
                <span>{refreshing ? 'Syncing…' : 'Refresh'}</span>
              </button>
            </div>

            <div
              data-testid="econ-upcoming-list"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '5px',
                padding: '8px',
                borderRadius: '8px',
                backgroundColor: subtleBg,
                border: `1px solid ${borderCol}`,
              }}
            >
              {upcomingPreview.length === 0 ? (
                <div style={{ fontSize: '11px', color: textMuted, textAlign: 'center', padding: '8px 0' }}>
                  No upcoming matching events in the next 45 days.
                </div>
              ) : (
                upcomingPreview.map((ev) => {
                  const accent = getEconomicImpactColor(ev.impact, !isDark);
                  let dtLabel: string;
                  try {
                    dtLabel = new Date(ev.timeMs).toLocaleString(undefined, {
                      timeZone: effectiveIanaTz,
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: false,
                    });
                  } catch {
                    dtLabel = new Date(ev.timeMs).toISOString().slice(5, 16).replace('T', ' ');
                  }
                  return (
                    <div
                      key={ev.id}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '2px',
                        padding: '5px 7px',
                        borderRadius: '5px',
                        backgroundColor: surfaceBg,
                        border: `1px solid ${borderCol}`,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '8px',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: '50%',
                              backgroundColor: accent,
                              flexShrink: 0,
                            }}
                          />
                          <span style={{ fontWeight: 700, fontSize: '10.5px', color: accent, flexShrink: 0 }}>
                            {ev.currency}
                          </span>
                          <span
                            style={{
                              fontWeight: 600,
                              fontSize: '11px',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={ev.title}
                          >
                            {ev.title}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                          <span style={{ fontSize: '10px', color: textMuted }}>{dtLabel}</span>
                          <span
                            style={{
                              fontSize: '10px',
                              fontWeight: 700,
                              color: accent,
                              fontFamily: 'var(--font-mono, var(--font-ui))',
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {formatEconomicCountdown(Math.max(0, ev.timeMs - nowMs))}
                          </span>
                        </div>
                      </div>
                      {(ev.forecast || ev.previous) && (
                        <div
                          style={{
                            display: 'flex',
                            gap: '10px',
                            paddingLeft: '12px',
                            fontSize: '10px',
                            color: textMuted,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {ev.forecast && (
                            <span>
                              Fcst: <strong style={{ color: textPrimary }}>{ev.forecast}</strong>
                            </span>
                          )}
                          {ev.previous && (
                            <span>
                              Prev: <strong style={{ color: textPrimary }}>{ev.previous}</strong>
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 16px',
            borderTop: `1px solid ${borderCol}`,
            backgroundColor: subtleBg,
          }}
        >
          <button
            type="button"
            data-testid="econ-reset-btn"
            onClick={handleReset}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              background: 'transparent',
              border: `1px solid ${borderCol}`,
              borderRadius: '6px',
              padding: '5px 10px',
              color: textMuted,
              cursor: 'pointer',
              fontSize: '11.5px',
              fontWeight: 500,
            }}
          >
            <RotateCcw size={12} />
            <span>Reset</span>
          </button>

          <button
            type="button"
            data-testid="econ-done-btn"
            onClick={onClose}
            style={{
              backgroundColor: '#2962FF',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '6px',
              padding: '6px 16px',
              cursor: 'pointer',
              fontSize: '12px',
              fontWeight: 600,
            }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
