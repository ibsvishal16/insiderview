import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  abbreviateEconomicEventTitle,
  buildEconomicNewsMarkers,
  buildOfficialMacroSchedule,
  compareEconomicActualVsForecast,
  filterEconomicNewsEvents,
  findNextUpcomingEconomicEvent,
  formatEconomicCountdown,
  getEconomicCurrencyBadge,
  getEconomicImpactColor,
  mergeEconomicNewsEvents,
  type CandlestickChartController,
  type EconomicNewsEvent,
  type EconomicNewsMarkerCluster,
} from '../../chart-engine';
import { backendClient } from '../../services/backend-client';
import type { AppThemeId, CanonicalCandle, ChartSettings } from '../../types/market';
import { resolveEffectiveIanaTimezone, resolveExchangeIanaTimezone } from '../../utils/timezones';
import { useControllerViewportSync } from './workspace/useControllerViewportSync';
import type { PlotBounds } from './workspace/drawingRenderTypes';

export interface EconomicNewsOverlayProps {
  candles: readonly CanonicalCandle[];
  chartSettings: ChartSettings;
  effectiveInstrumentId?: string;
  selectedSymbol: string;
  provider?: string;
  isReplayActive: boolean;
  appTheme: AppThemeId;
  plotBounds: PlotBounds;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  svgTick: number;
  onOpenSettings?: () => void;
}

const DAY_MS = 86_400_000;

function formatEventDateTime(timeMs: number, ianaZone?: string): string {
  try {
    const dt = new Date(timeMs);
    return dt.toLocaleString(undefined, {
      ...(ianaZone ? { timeZone: ianaZone } : {}),
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return new Date(timeMs).toISOString().slice(5, 16).replace('T', ' ');
  }
}

export const EconomicNewsOverlay: React.FC<EconomicNewsOverlayProps> = React.memo(
  ({
    candles,
    chartSettings,
    effectiveInstrumentId,
    selectedSymbol,
    provider,
    isReplayActive,
    appTheme,
    plotBounds,
    controllerRef,
    svgTick,
    onOpenSettings,
  }) => {
    const enabled = Boolean(chartSettings.eventsShowEconomic && !chartSettings.economicNewsHidden);
    const impactFilter = chartSettings.economicNewsImpactFilter || 'high';
    const currencyScope = chartSettings.economicNewsCurrencyScope || 'auto';
    const showVerticalLines = Boolean(chartSettings.economicNewsShowVerticalLines);
    const showCountdown = chartSettings.economicNewsShowCountdown ?? true;
    const showPast = chartSettings.economicNewsShowPast ?? true;
    const showMarkers = chartSettings.eventsMarkersVisible !== false;
    const showLabels = Boolean(chartSettings.eventsLabelsVisible);
    const customEventColor =
      chartSettings.eventsColor &&
      chartSettings.eventsColor.trim().toUpperCase() !== '#2962FF'
        ? chartSettings.eventsColor
        : null;

    const clipPathId = `econ-news-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const [liveFeedEvents, setLiveFeedEvents] = useState<EconomicNewsEvent[]>([]);
    const [hoveredClusterId, setHoveredClusterId] = useState<string | null>(null);
    const [pinnedClusterId, setPinnedClusterId] = useState<string | null>(null);
    const [nowMs, setNowMs] = useState<number>(() => Date.now());

    const effectiveIanaTz = useMemo(
      () =>
        resolveEffectiveIanaTimezone(
          chartSettings.timezone,
          resolveExchangeIanaTimezone({
            id: effectiveInstrumentId,
            dataProvider: provider,
          }),
        ),
      [chartSettings.timezone, effectiveInstrumentId, provider],
    );

    // Clear stale hover/pinned card when symbol, filter, or visibility changes
    useEffect(() => {
      setHoveredClusterId(null);
      setPinnedClusterId(null);
    }, [effectiveInstrumentId, selectedSymbol, impactFilter, currencyScope, enabled]);

    // Dismiss pinned card on Escape or outside chart click
    useEffect(() => {
      if (!pinnedClusterId) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setPinnedClusterId(null);
      };
      const onDocClick = () => setPinnedClusterId(null);
      window.addEventListener('keydown', onKey);
      window.addEventListener('click', onDocClick);
      return () => {
        window.removeEventListener('keydown', onKey);
        window.removeEventListener('click', onDocClick);
      };
    }, [pinnedClusterId]);

    // Fetch live weekly economic calendar once (cached 10m in backendClient)
    useEffect(() => {
      if (!enabled) return;
      let cancelled = false;
      void backendClient
        .fetchEconomicNews()
        .then((res) => {
          if (cancelled || !res || !Array.isArray(res.items)) return;
          const normalized = res.items.map((ev) => ({
            ...ev,
            shortTitle: abbreviateEconomicEventTitle(ev.title, ev.currency),
          }));
          setLiveFeedEvents(normalized);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }, [enabled]);

    // Schedule range spans loaded candles (for historical markers) + 35 days ahead (for upcoming countdown)
    const rangeBounds = useMemo(() => {
      const now = Date.now();
      const firstCandleMs =
        candles.length > 0 && Number.isFinite(candles[0].openTimeMs)
          ? candles[0].openTimeMs
          : now - 30 * DAY_MS;
      const lastCandleMs =
        candles.length > 0 && Number.isFinite(candles[candles.length - 1].openTimeMs)
          ? candles[candles.length - 1].openTimeMs
          : now;
      const fromMs = Math.min(firstCandleMs, now - 60 * DAY_MS);
      const toMs = isReplayActive ? lastCandleMs : Math.max(lastCandleMs, now) + 35 * DAY_MS;
      return { fromMs, toMs, lastCandleMs };
    }, [candles.length > 0 ? candles[0].openTimeMs : 0, candles.length > 0 ? candles[candles.length - 1].openTimeMs : 0, isReplayActive]);

    const mergedEvents = useMemo(() => {
      if (!enabled) return [];
      const scheduled = buildOfficialMacroSchedule(rangeBounds.fromMs, rangeBounds.toMs);
      const effectiveLive = isReplayActive
        ? liveFeedEvents.filter((ev) => ev.timeMs <= rangeBounds.lastCandleMs)
        : liveFeedEvents;
      return mergeEconomicNewsEvents(effectiveLive, scheduled);
    }, [enabled, liveFeedEvents, rangeBounds, isReplayActive]);

    const effectiveNowMs = isReplayActive ? rangeBounds.lastCandleMs : nowMs;
    const effectiveNowMinuteBucket = Math.floor(effectiveNowMs / 60_000);

    const filteredEvents = useMemo(
      () =>
        enabled
          ? filterEconomicNewsEvents(mergedEvents, {
              symbol: selectedSymbol,
              instrumentId: effectiveInstrumentId,
              provider,
              impactFilter,
              currencyScope,
              showPast,
              nowMs: effectiveNowMs,
            })
          : [],
      [
        enabled,
        mergedEvents,
        selectedSymbol,
        effectiveInstrumentId,
        provider,
        impactFilter,
        currencyScope,
        showPast,
        // Bucket nowMs to 1-minute resolution for filtering so we don't re-filter every second
        effectiveNowMinuteBucket,
      ],
    );

    const upcoming = useMemo(
      () =>
        enabled && showCountdown && !isReplayActive
          ? findNextUpcomingEconomicEvent(filteredEvents, nowMs, 72 * 3_600_000)
          : null,
      [enabled, showCountdown, isReplayActive, filteredEvents, nowMs],
    );

    // Smart adaptive countdown tick: 1s ONLY when <1h away, 30s when upcoming within 72h,
    // and 5m heartbeat when idle so events entering the 72h lookahead appear automatically.
    const hasUpcoming = Boolean(upcoming);
    const isWithinOneHour = Boolean(upcoming && upcoming.remainMs <= 3_600_000);
    useEffect(() => {
      if (!enabled || !showCountdown || isReplayActive) return;
      const tickMs = hasUpcoming ? (isWithinOneHour ? 1000 : 30_000) : 300_000;
      const timer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        setNowMs(Date.now());
      }, tickMs);
      return () => window.clearInterval(timer);
    }, [enabled, showCountdown, isReplayActive, hasUpcoming, isWithinOneHour]);

    const viewportSyncTick = useControllerViewportSync(
      controllerRef,
      enabled && plotBounds.width > 120 && plotBounds.height > 80,
      selectedSymbol,
    );
    const clusters: EconomicNewsMarkerCluster[] = useMemo(() => {
      if (!enabled || plotBounds.width <= 120 || plotBounds.height <= 80) return [];
      const ctrl = controllerRef.current;
      if (!ctrl) return [];
      void svgTick;
      void viewportSyncTick;
      return buildEconomicNewsMarkers({
        events: filteredEvents,
        plotWidth: plotBounds.width,
        timeToCoordinate: (sec) => ctrl.timeToCoordinate(sec),
        nowMs: effectiveNowMinuteBucket * 60_000,
        minClusterGapPx: 22,
      });
    }, [enabled, plotBounds.width, plotBounds.height, controllerRef, svgTick, viewportSyncTick, filteredEvents, effectiveNowMinuteBucket]);

    if (!enabled || plotBounds.width <= 120 || plotBounds.height <= 80) {
      return null;
    }

    const ctrl = controllerRef.current;
    if (!ctrl) return null;

    const effW = plotBounds.width;
    const effH = plotBounds.height;
    const isLight = appTheme === 'light';
    const htfOverlayActive = Boolean(chartSettings.showHtfCandles && !chartSettings.htfCandlesHidden);

    const activeClusterId = hoveredClusterId ?? pinnedClusterId;
    const hoveredCluster =
      activeClusterId ? clusters.find((c) => c.id === activeClusterId) ?? null : null;

    const markerY = effH - 14;
    const highColor = getEconomicImpactColor('high', isLight);
    const medColor = getEconomicImpactColor('medium', isLight);
    const lowColor = getEconomicImpactColor('low', isLight);
    const betterColor = isLight ? '#059669' : '#10B981';
    const cardBg = isLight ? 'rgba(255, 255, 255, 0.98)' : 'rgba(18, 22, 33, 0.97)';
    const cardBorder = isLight ? '#CBD5E1' : '#2E3444';
    const textPrimary = isLight ? '#0F172A' : '#E2E8F0';
    const textMuted = isLight ? '#475569' : '#94A3B8';

    const impactColorOf = (imp: EconomicNewsEvent['impact']) =>
      imp === 'high' ? highColor : imp === 'medium' ? medColor : lowColor;
    const impactTintOf = (imp: EconomicNewsEvent['impact']) =>
      isLight
        ? imp === 'high'
          ? '#FEF2F2'
          : imp === 'medium'
            ? '#FFFBEB'
            : '#FEFCE8'
        : '#131722';

    return (
      <div
        className="chart-economic-news-layer"
        data-testid="economic-news-overlay"
        style={{
          position: 'absolute',
          left: `${plotBounds.left}px`,
          top: `${plotBounds.top}px`,
          width: `${effW}px`,
          height: `${effH}px`,
          zIndex: 10,
          pointerEvents: 'none',
          overflow: 'visible',
        }}
      >
        {/* SVG Timeline Flags + Subtle Vertical Event Guide Lines */}
        <svg
          style={{
            position: 'absolute',
            inset: 0,
            width: `${effW}px`,
            height: `${effH}px`,
            overflow: 'visible',
            pointerEvents: 'none',
          }}
        >
          <defs>
            <clipPath id={clipPathId}>
              <rect x={0} y={0} width={effW} height={effH} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${clipPathId})`}>
            {clusters.map((cluster) => {
              const isHovered = hoveredCluster?.id === cluster.id;
              const accent = customEventColor || impactColorOf(cluster.maxImpact);
              const badge = getEconomicCurrencyBadge(cluster.primaryCurrency);
              const count = cluster.events.length;
              const primaryShort = cluster.events[0]?.shortTitle || '';

              return (
                <g key={cluster.id} data-testid={`economic-news-marker-${cluster.maxImpact}`}>
                  {/* Subtle vertical guide line: OFF by default (shown on hover or when user explicitly turns V-Lines ON) */}
                  {(showVerticalLines || isHovered) && (
                    <line
                      data-testid="economic-news-vline"
                      x1={cluster.x}
                      y1={0}
                      x2={cluster.x}
                      y2={showMarkers ? markerY - 11 : effH}
                      stroke={accent}
                      strokeWidth={isHovered ? 1.25 : 1}
                      strokeDasharray={isHovered ? '4,3' : '2,4'}
                      strokeOpacity={
                        isHovered
                          ? 0.72
                          : isLight
                            ? cluster.isUpcoming
                              ? 0.45
                              : 0.3
                            : cluster.isUpcoming
                              ? 0.28
                              : 0.16
                      }
                    />
                  )}

                  {/* TradingView-Style Bottom Circular News Icon */}
                  {showMarkers && (
                  <g
                    data-testid="economic-news-flag-btn"
                    style={{ pointerEvents: 'auto', cursor: 'pointer' }}
                    onMouseEnter={() => setHoveredClusterId(cluster.id)}
                    onMouseLeave={() =>
                      setHoveredClusterId((prev) => (prev === cluster.id ? null : prev))
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      setPinnedClusterId((prev) => (prev === cluster.id ? null : cluster.id));
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onOpenSettings?.();
                    }}
                  >
                    {/* Generous invisible hit box for effortless hovering */}
                    <rect
                      x={cluster.x - 14}
                      y={markerY - 14}
                      width={28}
                      height={28}
                      fill="transparent"
                    />
                    {/* Soft hover ring */}
                    {isHovered && (
                      <circle
                        cx={cluster.x}
                        cy={markerY}
                        r={13}
                        fill={accent}
                        fillOpacity={0.18}
                      />
                    )}
                    {/* Circular icon badge */}
                    <circle
                      cx={cluster.x}
                      cy={markerY}
                      r={10}
                      fill={isHovered ? accent : impactTintOf(cluster.maxImpact)}
                      fillOpacity={0.98}
                      stroke={accent}
                      strokeWidth={isHovered ? 1.8 : 1.45}
                    />
                    {/* Mini currency badge code inside circle */}
                    <text
                      x={cluster.x}
                      y={markerY + 0.5}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={isHovered ? '#FFFFFF' : isLight ? '#0F172A' : '#E2E8F0'}
                      fontSize={8}
                      fontWeight={800}
                      letterSpacing="0.02em"
                      fontFamily="var(--font-ui)"
                    >
                      {badge.code}
                    </text>

                    {/* Cluster count micro-badge when multiple events share this candle */}
                    {count > 1 && (
                      <g>
                        <circle
                          cx={cluster.x + 8.5}
                          cy={markerY - 8}
                          r={5.5}
                          fill={accent}
                          stroke={isLight ? '#FFFFFF' : '#131722'}
                          strokeWidth={1.1}
                        />
                        <text
                          x={cluster.x + 8.5}
                          y={markerY - 7.5}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill="#FFFFFF"
                          fontSize={7.5}
                          fontWeight={700}
                          fontFamily="var(--font-ui)"
                        >
                          {count}
                        </text>
                      </g>
                    )}

                    {/* Optional inline short label (controlled by Chart Settings -> Events -> Event labels) */}
                    {showLabels && primaryShort && (() => {
                      const lblW = Math.max(30, primaryShort.length * 5.6 + 10);
                      const lblX = Math.max(4, Math.min(effW - lblW - 4, cluster.x - lblW / 2));
                      const lblY = markerY - 26;
                      return (
                        <g data-testid="economic-news-event-label">
                          <rect
                            x={Math.round(lblX)}
                            y={Math.round(lblY)}
                            width={Math.round(lblW)}
                            height={14}
                            rx={3}
                            fill={isLight ? 'rgba(255,255,255,0.95)' : 'rgba(19,23,34,0.92)'}
                            stroke={accent}
                            strokeWidth={0.9}
                          />
                          <text
                            x={lblX + lblW / 2}
                            y={lblY + 7.5}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill={accent}
                            fontSize={8.5}
                            fontWeight={700}
                            fontFamily="var(--font-ui)"
                          >
                            {primaryShort}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                  )}
                </g>
              );
            })}
          </g>
        </svg>

        {/* Rich Glass Hover Card above active bottom news icon */}
        {hoveredCluster && (() => {
          const cardW = 296;
          const clampedLeft = Math.max(10, Math.min(effW - cardW - 10, hoveredCluster.x - cardW / 2));
          const shownEvents = hoveredCluster.events.slice(0, 5);
          const extraCount = hoveredCluster.events.length - shownEvents.length;
          const clusterAccent = impactColorOf(hoveredCluster.maxImpact);
          const deltaMs = hoveredCluster.timeMs - effectiveNowMs;

          return (
            <div
              data-testid="economic-news-hover-card"
              style={{
                position: 'absolute',
                left: `${Math.round(clampedLeft)}px`,
                bottom: '34px',
                width: `${cardW}px`,
                backgroundColor: cardBg,
                border: `1px solid ${hoveredCluster.maxImpact === 'high' ? 'rgba(242,54,69,0.55)' : cardBorder}`,
                borderRadius: '8px',
                padding: '9px 11px',
                boxShadow: isLight
                  ? '0 10px 28px rgba(15, 23, 42, 0.16)'
                  : '0 12px 32px rgba(0, 0, 0, 0.58)',
                color: textPrimary,
                fontFamily: 'var(--font-ui)',
                fontSize: '11px',
                pointerEvents: 'none',
                zIndex: 25,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '6px',
                  paddingBottom: '5px',
                  borderBottom: `1px solid ${cardBorder}`,
                }}
              >
                <span
                  style={{
                    fontSize: '9.5px',
                    fontWeight: 700,
                    letterSpacing: '0.04em',
                    color: clusterAccent,
                    textTransform: 'uppercase',
                  }}
                >
                  {hoveredCluster.maxImpact === 'high'
                    ? 'High Impact News'
                    : hoveredCluster.maxImpact === 'medium'
                      ? 'Medium Impact News'
                      : 'Low Impact News'}
                </span>
                <span style={{ fontSize: '10px', color: textMuted, fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
                  {formatEventDateTime(hoveredCluster.timeMs, effectiveIanaTz)}
                  {deltaMs > 0 ? ` · in ${formatEconomicCountdown(deltaMs)}` : ''}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {shownEvents.map((ev) => {
                  const accent = impactColorOf(ev.impact);
                  const verdict = compareEconomicActualVsForecast(ev.actual, ev.forecast, ev.title);
                  const actualColor =
                    verdict === 'better'
                      ? betterColor
                      : verdict === 'worse'
                        ? highColor
                        : textPrimary;
                  return (
                    <div key={ev.id} style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: '50%',
                            backgroundColor: accent,
                            flexShrink: 0,
                          }}
                        />
                        <span
                          style={{
                            fontSize: '10px',
                            fontWeight: 700,
                            color: accent,
                            flexShrink: 0,
                          }}
                        >
                          {ev.currency}
                        </span>
                        <span
                          style={{
                            fontWeight: 600,
                            color: textPrimary,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {ev.title}
                        </span>
                      </div>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(3, 1fr)',
                          gap: '4px',
                          paddingLeft: '12px',
                          fontSize: '10px',
                          color: textMuted,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <span>
                          Act: <strong style={{ color: actualColor }}>{ev.actual || '--'}</strong>
                        </span>
                        <span>
                          Fcst: <strong style={{ color: textPrimary }}>{ev.forecast || '--'}</strong>
                        </span>
                        <span>
                          Prev: <strong style={{ color: textPrimary }}>{ev.previous || '--'}</strong>
                        </span>
                      </div>
                    </div>
                  );
                })}
                {extraCount > 0 && (
                  <div style={{ fontSize: '10px', color: textMuted, paddingLeft: '12px' }}>
                    +{extraCount} more event{extraCount > 1 ? 's' : ''}
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* Upcoming High-Impact News Countdown Badge (positioned cleanly BELOW LIVE REST / Vol strip) */}
        {upcoming && (
          <button
            type="button"
            data-testid="economic-news-countdown-badge"
            title={`${upcoming.event.currency} · ${upcoming.event.title} (${formatEventDateTime(upcoming.event.timeMs, effectiveIanaTz)}) — Click to open Economic Calendar`}
            onClick={(e) => {
              e.stopPropagation();
              window.dispatchEvent(new CustomEvent('insiderview:open-economic-calendar'));
            }}
            style={{
              position: 'absolute',
              top: '38px',
              ...(htfOverlayActive
                ? { left: '50%', transform: 'translateX(-50%)' }
                : { right: '12px' }),
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '3.5px 9px',
              borderRadius: '999px',
              border: `1px solid ${
                upcoming.event.impact === 'high'
                  ? upcoming.isImminent
                    ? '#F23645'
                    : 'rgba(242, 54, 69, 0.5)'
                  : 'rgba(245, 158, 11, 0.5)'
              }`,
              backgroundColor: upcoming.isImminent
                ? isLight
                  ? '#FEE2E2'
                  : 'rgba(242, 54, 69, 0.18)'
                : isLight
                  ? upcoming.event.impact === 'high'
                    ? '#FEF2F2'
                    : '#FFFBEB'
                  : 'rgba(19, 23, 34, 0.92)',
              color: textPrimary,
              fontFamily: 'var(--font-ui)',
              fontSize: '11px',
              fontWeight: 600,
              cursor: 'pointer',
              pointerEvents: 'auto',
              boxShadow: isLight
                ? '0 4px 12px rgba(15, 23, 42, 0.1)'
                : '0 4px 14px rgba(0, 0, 0, 0.45)',
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                backgroundColor: impactColorOf(upcoming.event.impact),
                boxShadow: upcoming.isImminent ? '0 0 8px rgba(242, 54, 69, 0.9)' : 'none',
              }}
            />
            <span style={{ color: impactColorOf(upcoming.event.impact), fontWeight: 700 }}>
              {upcoming.event.currency}
            </span>
            <span>{upcoming.event.shortTitle}</span>
            <span
              style={{
                fontFamily: 'var(--font-mono, var(--font-ui))',
                color: upcoming.isImminent ? highColor : textMuted,
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              in {upcoming.countdownText}
            </span>
          </button>
        )}
      </div>
    );
  },
);

EconomicNewsOverlay.displayName = 'EconomicNewsOverlay';
