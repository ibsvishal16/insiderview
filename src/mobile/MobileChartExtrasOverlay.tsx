import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  abbreviateEconomicEventTitle,
  attachHtfCountdowns,
  buildEconomicNewsMarkers,
  buildHtfCandleGroups,
  buildOfficialMacroSchedule,
  buildPeriodSeparators,
  buildPeriodicBreaks,
  compareEconomicActualVsForecast,
  dedupePeriodicBreaksForRender,
  extractPeriodAnchorOpens,
  filterEconomicNewsEvents,
  findNextUpcomingEconomicEvent,
  formatPriceLevel,
  getBreakDashArray,
  getEconomicCurrencyBadge,
  getEconomicImpactColor,
  getMarketPeriodKeys,
  isPeriodTierAllowedForTimeframe,
  mergeEconomicNewsEvents,
  resolveEffectiveHtfTimeframes,
  resolvePeriodMarketMode,
  type CandlestickChartController,
  type EconomicNewsEvent,
  type EconomicNewsMarkerCluster,
  type HtfCandleTimeframe,
  type HtfResampledCandle,
  type PeriodAnchorOpens,
} from '../chart-engine';
import type { CanonicalCandle, ChartSettings, Timeframe } from '../types/market';
import { parseTimeframeInput } from '../utils/timeframe';
import { resolveEffectiveIanaTimezone, resolveExchangeIanaTimezone } from '../utils/timezones';
import { fetchMobileOhlcCandles, type MobileSymbolEntry } from './mobileMarketFeed';

const DAY_MS = 86_400_000;
const HTF_FETCH_COOLDOWN_MS = 60_000;
const MAX_MOBILE_HTF_CACHE = 30;
let mobileLiveNewsCache: { items: EconomicNewsEvent[]; fetchedAtMs: number } | null = null;

function trimMobileHtfMap<K, V>(map: Map<K, V>, maxEntries: number): void {
  while (map.size > maxEntries) {
    const firstKey = map.keys().next().value;
    if (firstKey === undefined) break;
    map.delete(firstKey);
  }
}

export interface MobileChartExtrasOverlayProps {
  controller: CandlestickChartController | null;
  candles: readonly CanonicalCandle[];
  timeframe: Timeframe;
  activeSymbol: MobileSymbolEntry;
  chartSettings: ChartSettings;
  cloudWorkerUrl: string;
  isLight: boolean;
  isOnline: boolean;
}

function formatCompactNewsTime(timeMs: number, ianaZone?: string): string {
  try {
    return new Date(timeMs).toLocaleString(undefined, {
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

export const MobileChartExtrasOverlay: React.FC<MobileChartExtrasOverlayProps> = memo(
  ({
    controller,
    candles,
    timeframe,
    activeSymbol,
    chartSettings,
    cloudWorkerUrl,
    isLight,
    isOnline,
  }) => {
    const showBreaks = Boolean(
      chartSettings.showDayBreak ||
        chartSettings.showWeekBreak ||
        chartSettings.showMonthBreak,
    );
    const showSeparators = Boolean(chartSettings.showPeriodSeparators);
    const showHtf = Boolean(chartSettings.showHtfCandles && !chartSettings.htfCandlesHidden);
    const showNews = Boolean(chartSettings.eventsShowEconomic && !chartSettings.economicNewsHidden);
    const anyEnabled = showBreaks || showSeparators || showHtf || showNews;

    const [viewportTick, setViewportTick] = useState(0);
    const [nowMs, setNowMs] = useState<number>(() => Date.now());
    const [selectedHtf, setSelectedHtf] = useState<{ label: string; candle: HtfResampledCandle } | null>(null);
    const [selectedNewsId, setSelectedNewsId] = useState<string | null>(null);
    const [liveNewsEvents, setLiveNewsEvents] = useState<EconomicNewsEvent[]>(
      () => mobileLiveNewsCache?.items ?? [],
    );

    const rafIdRef = useRef<number | null>(null);
    const lastViewportSigRef = useRef<string>('');

    // Authentic HTF OHLC hydration cache (one-shot per symbol+tf, 60s cooldown, falls back to local resample offline)
    const htfCacheRef = useRef<Map<string, CanonicalCandle[]>>(new Map());
    const htfLastTryRef = useRef<Map<string, number>>(new Map());
    const [backendHtfByTf, setBackendHtfByTf] = useState<{
      ownerKey: string;
      map: Partial<Record<HtfCandleTimeframe, CanonicalCandle[]>>;
    }>({ ownerKey: '', map: {} });

    // Authentic 1D Period Anchor Opens cache (matches Desktop parity for MO/WO on intraday mobile charts)
    const periodAnchorCacheRef = useRef<Map<string, PeriodAnchorOpens>>(new Map());
    const periodAnchorLastTryRef = useRef<Map<string, number>>(new Map());
    const [periodAnchorState, setPeriodAnchorState] = useState<{
      ownerKey: string;
      opens: PeriodAnchorOpens;
    }>({ ownerKey: '', opens: {} });

    const htfMode = chartSettings.htfCandlesMode || 'single';
    const htfCustomCsv = chartSettings.htfCandlesCustomTimeframes || '4h';
    const htfCount = Math.max(1, Math.min(3, chartSettings.htfCandlesCount ?? 2));
    const htfShowTimer = chartSettings.htfCandlesShowTimer ?? true;
    const htfShowOpenLine = chartSettings.htfCandlesShowOpenLine ?? false;
    const htfOpacity = chartSettings.htfCandlesOpacity ?? 0.9;

    const targetHtfTfs = useMemo(
      () => (showHtf ? resolveEffectiveHtfTimeframes(timeframe, htfMode, htfCustomCsv) : []),
      [showHtf, timeframe, htfMode, htfCustomCsv],
    );
    const targetHtfKey = targetHtfTfs.join(',');
    const ownerKey = `${activeSymbol.id.toUpperCase()}::${activeSymbol.provider}`;

    // Reset transient popovers when switching symbol, timeframe, or toggling overlays
    useEffect(() => {
      setSelectedHtf(null);
      setSelectedNewsId(null);
    }, [activeSymbol.id, timeframe, showHtf, showNews]);

    // Subscribe to chart pan/zoom/scale repaints with full Y-axis & X-axis signature (never freezes on price-axis zoom)
    useEffect(() => {
      if (!controller || !anyEnabled) return;
      const checkAndBump = () => {
        const sig = controller.getViewportSyncSignature();
        if (sig && sig !== lastViewportSigRef.current) {
          lastViewportSigRef.current = sig;
          setViewportTick((t) => (t + 1) & 0x3fffffff);
        }
      };

      const schedule = () => {
        if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
          checkAndBump();
          return;
        }
        if (rafIdRef.current !== null) return;
        rafIdRef.current = window.requestAnimationFrame(() => {
          rafIdRef.current = null;
          checkAndBump();
        });
      };

      schedule();
      const unsubPaint = controller.subscribeAfterPaint(schedule);
      const unsubRange = controller.subscribeVisibleRangeChange(schedule);

      return () => {
        unsubPaint();
        unsubRange();
        if (rafIdRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
      };
    }, [controller, anyEnabled]);

    // Hydrate authentic HTF OHLC candles on mobile when HTF Candles overlay is enabled
    useEffect(() => {
      if (!showHtf || !isOnline || targetHtfTfs.length === 0) return;
      let cancelled = false;
      const immediate: Partial<Record<HtfCandleTimeframe, CanonicalCandle[]>> = {};
      const toFetch: HtfCandleTimeframe[] = [];
      const now = Date.now();

      for (const tf of targetHtfTfs) {
        const reqKey = `${ownerKey}::${tf}`;
        const cached = htfCacheRef.current.get(reqKey);
        if (cached && cached.length > 0) {
          immediate[tf] = cached;
        }
        const lastTry = htfLastTryRef.current.get(reqKey) ?? 0;
        if (now - lastTry >= HTF_FETCH_COOLDOWN_MS) {
          htfLastTryRef.current.set(reqKey, now);
          trimMobileHtfMap(htfLastTryRef.current, MAX_MOBILE_HTF_CACHE);
          toFetch.push(tf);
        }
      }

      if (Object.keys(immediate).length > 0) {
        setBackendHtfByTf((prev) => ({
          ownerKey,
          map: prev.ownerKey === ownerKey ? { ...prev.map, ...immediate } : immediate,
        }));
      }

      for (const tf of toFetch) {
        void fetchMobileOhlcCandles(activeSymbol, tf as Timeframe, cloudWorkerUrl, 6)
          .then((res) => {
            if (cancelled || !res?.candles || res.candles.length === 0) return;
            const reqKey = `${ownerKey}::${tf}`;
            htfCacheRef.current.set(reqKey, res.candles);
            trimMobileHtfMap(htfCacheRef.current, MAX_MOBILE_HTF_CACHE);
            setBackendHtfByTf((prev) => ({
              ownerKey,
              map:
                prev.ownerKey === ownerKey
                  ? { ...prev.map, [tf]: res.candles }
                  : { [tf]: res.candles },
            }));
          })
          .catch(() => {
            // Safe fallback: local resampling remains active
          });
      }

      return () => {
        cancelled = true;
      };
    }, [showHtf, isOnline, targetHtfKey, ownerKey, activeSymbol, cloudWorkerUrl]);

    const periodMarketMode = useMemo(
      () =>
        resolvePeriodMarketMode({
          provider: activeSymbol.provider,
          symbol: activeSymbol.symbol,
          instrumentId: activeSymbol.id,
        }),
      [activeSymbol.provider, activeSymbol.symbol, activeSymbol.id],
    );

    const hasVisiblePeriodSeparatorTier = useMemo(() => {
      if (!showSeparators) return false;
      const monthOn = Boolean(
        chartSettings.showMonthVertical ||
          chartSettings.showMonthHorizontal ||
          chartSettings.showMonthOpen,
      );
      const weekOn = Boolean(
        chartSettings.showWeekVertical ||
          chartSettings.showWeekHorizontal ||
          chartSettings.showWeekOpen,
      );
      const dayOn = Boolean(
        chartSettings.showDayVertical ||
          chartSettings.showDayHorizontal ||
          chartSettings.showDayOpen,
      );
      return (
        (monthOn && isPeriodTierAllowedForTimeframe('month', timeframe)) ||
        (weekOn && isPeriodTierAllowedForTimeframe('week', timeframe)) ||
        (dayOn && isPeriodTierAllowedForTimeframe('day', timeframe))
      );
    }, [
      showSeparators,
      chartSettings.showMonthVertical,
      chartSettings.showMonthHorizontal,
      chartSettings.showMonthOpen,
      chartSettings.showWeekVertical,
      chartSettings.showWeekHorizontal,
      chartSettings.showWeekOpen,
      chartSettings.showDayVertical,
      chartSettings.showDayHorizontal,
      chartSettings.showDayOpen,
      timeframe,
    ]);

    const isDailyTimeframe = parseTimeframeInput(timeframe)?.canonical === '1D';
    const periodAnchorOwnerKey = `${ownerKey}::${periodMarketMode}`;
    const latestPeriodSignature = useMemo(() => {
      if (candles.length === 0) return '';
      const last = candles[candles.length - 1];
      if (!last || !Number.isFinite(last.openTimeMs)) return '';
      const keys = getMarketPeriodKeys(last.openTimeMs, periodMarketMode);
      return `${keys.dayKey}:${keys.weekKey}:${keys.monthKey}:${keys.year}`;
    }, [candles, periodMarketMode]);

    // Derive 1D period anchor opens locally when viewing 1D candles
    useEffect(() => {
      if (!hasVisiblePeriodSeparatorTier || !isDailyTimeframe || candles.length === 0) return;
      const derived = extractPeriodAnchorOpens(candles, periodMarketMode);
      const reqKey = `${periodAnchorOwnerKey}::${latestPeriodSignature}`;
      periodAnchorCacheRef.current.set(reqKey, derived);
      trimMobileHtfMap(periodAnchorCacheRef.current, MAX_MOBILE_HTF_CACHE);
      setPeriodAnchorState({ ownerKey: periodAnchorOwnerKey, opens: derived });
    }, [
      hasVisiblePeriodSeparatorTier,
      isDailyTimeframe,
      candles,
      periodMarketMode,
      periodAnchorOwnerKey,
      latestPeriodSignature,
    ]);

    // Hydrate 1D period anchor opens for intraday mobile charts (60s cooldown, bounded cache)
    useEffect(() => {
      if (!hasVisiblePeriodSeparatorTier || isDailyTimeframe || !isOnline || !latestPeriodSignature) {
        return;
      }
      const reqKey = `${periodAnchorOwnerKey}::${latestPeriodSignature}`;
      const cached = periodAnchorCacheRef.current.get(reqKey);
      if (cached) {
        setPeriodAnchorState({ ownerKey: periodAnchorOwnerKey, opens: cached });
        return;
      }
      const now = Date.now();
      const lastTry = periodAnchorLastTryRef.current.get(reqKey) ?? 0;
      if (now - lastTry < HTF_FETCH_COOLDOWN_MS) return;
      periodAnchorLastTryRef.current.set(reqKey, now);
      trimMobileHtfMap(periodAnchorLastTryRef.current, MAX_MOBILE_HTF_CACHE);

      let cancelled = false;
      void fetchMobileOhlcCandles(activeSymbol, '1D', cloudWorkerUrl, 65)
        .then((res) => {
          if (cancelled || !res?.candles || res.candles.length === 0) return;
          const derived = extractPeriodAnchorOpens(res.candles, periodMarketMode);
          periodAnchorCacheRef.current.set(reqKey, derived);
          trimMobileHtfMap(periodAnchorCacheRef.current, MAX_MOBILE_HTF_CACHE);
          setPeriodAnchorState({ ownerKey: periodAnchorOwnerKey, opens: derived });
        })
        .catch(() => {
          // Safe fallback: buildPeriodSeparators falls back to visible intraday candles
        });
      return () => {
        cancelled = true;
      };
    }, [
      hasVisiblePeriodSeparatorTier,
      isDailyTimeframe,
      isOnline,
      latestPeriodSignature,
      periodAnchorOwnerKey,
      activeSymbol,
      cloudWorkerUrl,
      periodMarketMode,
    ]);

    const activePeriodAnchorOpens =
      periodAnchorState.ownerKey === periodAnchorOwnerKey ? periodAnchorState.opens : undefined;

    const activeBackendHtfMap = backendHtfByTf.ownerKey === ownerKey ? backendHtfByTf.map : undefined;

    // Separate OHLC resampling from 1s countdown updates so timer ticks never re-resample candle buffers
    const baseHtfGroups = useMemo(
      () =>
        showHtf
          ? buildHtfCandleGroups({
              activeCandles: candles,
              chartTimeframe: timeframe,
              mode: htfMode,
              customTimeframesCsv: htfCustomCsv,
              count: htfCount,
              backendCandlesByTf: activeBackendHtfMap,
              marketContext: periodMarketMode,
              showTimer: false,
              isReplayActive: false,
            })
          : [],
      [
        showHtf,
        candles,
        timeframe,
        htfMode,
        htfCustomCsv,
        htfCount,
        activeBackendHtfMap,
        periodMarketMode,
      ],
    );

    const htfGroups = useMemo(
      () =>
        attachHtfCountdowns(baseHtfGroups, {
          marketContext: periodMarketMode,
          showTimer: htfShowTimer,
          isReplayActive: false,
          nowMs,
        }),
      [baseHtfGroups, periodMarketMode, htfShowTimer, nowMs],
    );

    // Official Macro Economic Calendar Schedule (FOMC / CPI / NFP / RBI / ECB / BOE)
    const newsRange = useMemo(() => {
      const now = Date.now();
      const firstMs =
        candles.length > 0 && Number.isFinite(candles[0].openTimeMs)
          ? candles[0].openTimeMs
          : now - 30 * DAY_MS;
      const lastMs =
        candles.length > 0 && Number.isFinite(candles[candles.length - 1].openTimeMs)
          ? candles[candles.length - 1].openTimeMs
          : now;
      return {
        fromMs: Math.min(firstMs, now - 60 * DAY_MS),
        toMs: Math.max(lastMs, now) + 35 * DAY_MS,
      };
    }, [
      candles.length > 0 ? candles[0].openTimeMs : 0,
      candles.length > 0 ? candles[candles.length - 1].openTimeMs : 0,
    ]);

    // Official Macro Schedule + Live TradingView/ForexFactory Calendar Proxy (cached 10m; 20s retry on empty)
    useEffect(() => {
      if (!showNews || !isOnline || !cloudWorkerUrl) return;
      if (mobileLiveNewsCache) {
        const ttl = mobileLiveNewsCache.items.length > 0 ? 10 * 60_000 : 20_000;
        if (Date.now() - mobileLiveNewsCache.fetchedAtMs < ttl) {
          if (mobileLiveNewsCache.items.length > 0) {
            setLiveNewsEvents(mobileLiveNewsCache.items);
          }
          return;
        }
      }
      let cancelled = false;
      const base = cloudWorkerUrl.trim().replace(/\/+$/, '');
      if (!base) return;
      const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId =
        ac && typeof window !== 'undefined'
          ? window.setTimeout(() => ac.abort(), 8_000)
          : null;
      void fetch(`${base}/api/scanner/economic-news`, {
        headers: { Accept: 'application/json' },
        ...(ac ? { signal: ac.signal } : {}),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((json: { items?: EconomicNewsEvent[] } | null) => {
          if (cancelled) return;
          if (!json || !Array.isArray(json.items) || json.items.length === 0) {
            // Preserve prior non-empty cached events on transient empty response
            if (!mobileLiveNewsCache || mobileLiveNewsCache.items.length === 0) {
              mobileLiveNewsCache = { items: [], fetchedAtMs: Date.now() };
            }
            return;
          }
          const normalized = json.items.map((ev) => ({
            ...ev,
            shortTitle: abbreviateEconomicEventTitle(ev.title, ev.currency),
          }));
          mobileLiveNewsCache = { items: normalized, fetchedAtMs: Date.now() };
          setLiveNewsEvents(normalized);
        })
        .catch(() => {
          // Preserve existing non-empty cache on transient offline/timeout errors
          if (!mobileLiveNewsCache || mobileLiveNewsCache.items.length === 0) {
            mobileLiveNewsCache = { items: [], fetchedAtMs: Date.now() };
          }
        })
        .finally(() => {
          if (timeoutId !== null && typeof window !== 'undefined') {
            window.clearTimeout(timeoutId);
          }
        });
      return () => {
        cancelled = true;
        if (timeoutId !== null && typeof window !== 'undefined') {
          window.clearTimeout(timeoutId);
        }
        ac?.abort();
      };
    }, [showNews, isOnline, cloudWorkerUrl]);

    const filteredNewsEvents = useMemo(() => {
      if (!showNews) return [];
      const schedule = buildOfficialMacroSchedule(newsRange.fromMs, newsRange.toMs);
      const merged = mergeEconomicNewsEvents(liveNewsEvents, schedule);
      return filterEconomicNewsEvents(merged, {
        symbol: activeSymbol.symbol,
        instrumentId: activeSymbol.id,
        provider: activeSymbol.provider,
        impactFilter: chartSettings.economicNewsImpactFilter || 'high',
        currencyScope: chartSettings.economicNewsCurrencyScope || 'auto',
        showPast: chartSettings.economicNewsShowPast ?? true,
        nowMs,
      });
    }, [
      showNews,
      newsRange,
      liveNewsEvents,
      activeSymbol.symbol,
      activeSymbol.id,
      activeSymbol.provider,
      chartSettings.economicNewsImpactFilter,
      chartSettings.economicNewsCurrencyScope,
      chartSettings.economicNewsShowPast,
      Math.floor(nowMs / 60_000),
    ]);

    const upcomingNews = useMemo(
      () =>
        showNews && (chartSettings.economicNewsShowCountdown ?? true)
          ? findNextUpcomingEconomicEvent(filteredNewsEvents, nowMs, 72 * 3_600_000)
          : null,
      [showNews, chartSettings.economicNewsShowCountdown, filteredNewsEvents, nowMs],
    );

    // Smart adaptive countdown tick (battery-friendly on mobile: pauses in background tabs, 1s only when needed)
    const needFastTick =
      (showHtf && htfShowTimer && targetHtfTfs.length > 0) ||
      Boolean(upcomingNews && upcomingNews.remainMs <= 3_600_000);
    const needSlowTick = !needFastTick && Boolean(upcomingNews);
    useEffect(() => {
      if (!needFastTick && !needSlowTick) return;
      const tickMs = needFastTick ? 1000 : 30_000;
      const timer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        setNowMs(Date.now());
      }, tickMs);
      return () => window.clearInterval(timer);
    }, [needFastTick, needSlowTick]);

    const effectiveNewsTz = useMemo(
      () =>
        resolveEffectiveIanaTimezone(
          chartSettings.timezone,
          resolveExchangeIanaTimezone({
            id: activeSymbol.id,
            dataProvider: activeSymbol.provider,
          }),
        ),
      [chartSettings.timezone, activeSymbol.id, activeSymbol.provider],
    );

    if (!anyEnabled || !controller || candles.length === 0) return null;

    // Reference viewportTick so pan/zoom/scale ticks always re-project coordinates cleanly
    void viewportTick;

    const bounds = controller.getPlotAreaBounds();
    const plotLeft = bounds.left;
    const plotTop = bounds.top;
    const effW = bounds.width;
    const effH = bounds.height;
    if (effW < 60 || effH < 60) return null;

    // 1. Periodic Breaks + Period Separators
    const periodicBreaks =
      showBreaks && candles.length >= 2
        ? buildPeriodicBreaks({
            candles,
            plotWidth: effW,
            plotHeight: effH,
            marketContext: periodMarketMode,
            timeframe,
            autoMode: false,
            showDayBreak: chartSettings.showDayBreak,
            dayBreakColor: chartSettings.dayBreakColor,
            dayBreakWidth: chartSettings.dayBreakWidth,
            dayBreakStyle: chartSettings.dayBreakStyle,
            showWeekBreak: chartSettings.showWeekBreak,
            weekBreakColor: chartSettings.weekBreakColor,
            weekBreakWidth: chartSettings.weekBreakWidth,
            weekBreakStyle: chartSettings.weekBreakStyle,
            showMonthBreak: chartSettings.showMonthBreak,
            monthBreakColor: chartSettings.monthBreakColor,
            monthBreakWidth: chartSettings.monthBreakWidth,
            monthBreakStyle: chartSettings.monthBreakStyle,
            showYearBreak: false,
            timeToCoordinate: (timeSec) => controller.timeToCoordinate(timeSec),
          })
        : [];

    const periodSeparators = showSeparators
      ? buildPeriodSeparators({
          candles,
          timeframe,
          plotWidth: effW,
          plotHeight: effH,
          pricePrecision: activeSymbol.pricePrecision,
          anchorOpens: activePeriodAnchorOpens,
          marketContext: periodMarketMode,
          showMonthVertical: chartSettings.showMonthVertical,
          showMonthHorizontal: chartSettings.showMonthHorizontal,
          showWeekVertical: chartSettings.showWeekVertical,
          showWeekHorizontal: chartSettings.showWeekHorizontal,
          showDayVertical: chartSettings.showDayVertical,
          showDayHorizontal: chartSettings.showDayHorizontal,
          showYearVertical: false,
          showYearHorizontal: false,
          showDayOpen: chartSettings.showDayOpen,
          showWeekOpen: chartSettings.showWeekOpen,
          showMonthOpen: chartSettings.showMonthOpen,
          showPrevDayHighLow: false,
          showPrevWeekHighLow: false,
          showPrevMonthHighLow: false,
          showPrevYearHighLow: false,
          dayColor: chartSettings.daySeparatorColor,
          weekColor: chartSettings.weekSeparatorColor,
          monthColor: chartSettings.monthSeparatorColor,
          dayWidth: chartSettings.daySeparatorWidth,
          weekWidth: chartSettings.weekSeparatorWidth,
          monthWidth: chartSettings.monthSeparatorWidth,
          dayDashArray: getBreakDashArray(chartSettings.daySeparatorStyle),
          weekDashArray: getBreakDashArray(chartSettings.weekSeparatorStyle),
          monthDashArray: getBreakDashArray(chartSettings.monthSeparatorStyle),
          lineDashArray: getBreakDashArray(chartSettings.daySeparatorStyle),
          timeToCoordinate: (timeSec) => controller.timeToCoordinate(timeSec),
          priceToCoordinate: (price) => controller.priceToCoordinate(price),
        })
      : { verticalSeparators: [], openLevels: [] };

    // De-overlap vertical separator labels & right-side level badges
    const badgeBg = isLight ? '#F8FAFC' : '#131722';

    const placedVertLabels: Array<{ x: number; y: number }> = [];
    const vertItems = periodSeparators.verticalSeparators.map((sep) => {
      const flipLeft = sep.x > effW - 46;
      let labelY = 14;
      for (let tries = 0; tries < 4; tries++) {
        const collides = placedVertLabels.some(
          (p) => Math.abs(p.x - sep.x) < 40 && Math.abs(p.y - labelY) < 12,
        );
        if (!collides) break;
        labelY += 13;
      }
      placedVertLabels.push({ x: sep.x, y: labelY });
      return { sep, labelY, flipLeft };
    });

    const placedBadgeYs: number[] = [];
    const levelItems = periodSeparators.openLevels.map((lvl) => {
      const badgeWidth = Math.max(60, lvl.label.length * 6.2 + 12);
      const badgeX = Math.max(6, effW - badgeWidth - 8);
      let badgeY = lvl.y;
      for (let tries = 0; tries < 6; tries++) {
        const colliding = placedBadgeYs.find((py) => Math.abs(py - badgeY) < 19);
        if (colliding === undefined) break;
        const preferDown = colliding + 19 <= effH - 12;
        badgeY = preferDown ? colliding + 19 : Math.max(12, colliding - 19);
      }
      placedBadgeYs.push(badgeY);
      return { lvl, badgeWidth, badgeX, badgeY };
    });

    // 2. HTF Candles Right-Margin Layout (mobile-tuned compact geometry)
    const bullFill = chartSettings.bullishColor || '#089981';
    const bearFill = chartSettings.bearishColor || '#F23645';
    const bullBorder = chartSettings.bullishBorderColor || bullFill;
    const bearBorder = chartSettings.bearishBorderColor || bearFill;
    const bullWick = chartSettings.bullishWickColor || bullFill;
    const bearWick = chartSettings.bearishWickColor || bearFill;

    const liveCandleW = effW < 420 ? 10 : 12;
    const prevCandleW = effW < 420 ? 7 : 9;
    const candleGap = 4;
    const groupPadX = 6;
    const groupGap = 7;

    const htfGroupWidths = htfGroups.map((g) => {
      const cw = g.candles.reduce(
        (acc, c, idx) => acc + (c.isCurrent ? liveCandleW : prevCandleW) + (idx > 0 ? candleGap : 0),
        0,
      );
      return Math.max(g.countdownText ? 48 : 32, cw + groupPadX * 2);
    });
    const totalHtfStripW =
      htfGroupWidths.reduce((a, b) => a + b, 0) + Math.max(0, htfGroups.length - 1) * groupGap;
    const htfRightMargin = Math.min(20, Math.max(8, (chartSettings.htfCandlesRightOffset ?? 14) * 0.7));
    let htfCursorX = Math.max(8, effW - htfRightMargin - totalHtfStripW);

    const laidOutHtfGroups = htfGroups.map((g, gi) => {
      const gw = htfGroupWidths[gi];
      const cw = g.candles.reduce(
        (acc, c, idx) => acc + (c.isCurrent ? liveCandleW : prevCandleW) + (idx > 0 ? candleGap : 0),
        0,
      );
      let cX = htfCursorX + (gw - cw) / 2;
      let minClampedY = effH;
      const laidCandles: Array<{
        candle: HtfResampledCandle;
        cx: number;
        width: number;
        clampedHigh: number;
        clampedLow: number;
        clampedTop: number;
        clampedBottom: number;
        yOpen: number;
      }> = [];

      for (const c of g.candles) {
        const w = c.isCurrent ? liveCandleW : prevCandleW;
        const rawO = controller.priceToCoordinate(c.open);
        const rawC = controller.priceToCoordinate(c.close);
        const rawH = controller.priceToCoordinate(c.high);
        const rawL = controller.priceToCoordinate(c.low);
        if (rawO === null || rawC === null || rawH === null || rawL === null) {
          cX += w + candleGap;
          continue;
        }
        const yO = rawO;
        const yC = rawC;
        const yH = rawH;
        const yL = rawL;
        const safeTop = 30;
        const safeBot = effH - 12;
        const clampedHigh = Math.max(safeTop, Math.min(safeBot, yH));
        const clampedLow = Math.max(safeTop, Math.min(safeBot, yL));
        const clampedTop = Math.max(safeTop, Math.min(safeBot, Math.min(yO, yC)));
        const clampedBottom = Math.max(safeTop, Math.min(safeBot, Math.max(yO, yC)));
        if (clampedHigh < minClampedY) minClampedY = clampedHigh;
        laidCandles.push({
          candle: c,
          cx: Math.round(cX + w / 2) + 0.5,
          width: w,
          clampedHigh,
          clampedLow,
          clampedTop,
          clampedBottom,
          yOpen: yO,
        });
        cX += w + candleGap;
      }

      const headerY = Math.max(18, Math.min(effH - 38, minClampedY - (g.countdownText ? 22 : 12)));
      const item = {
        timeframe: g.timeframe,
        label: g.label,
        countdownText: g.countdownText,
        leftX: htfCursorX,
        centerX: htfCursorX + gw / 2,
        width: gw,
        headerY,
        candles: laidCandles,
      };
      htfCursorX += gw + groupGap;
      return item;
    });

    // 3. Economic News Markers (default: bottom circular icons only, zero static vertical lines)
    const showNewsMarkers = chartSettings.eventsMarkersVisible !== false;
    const showNewsLines = Boolean(chartSettings.economicNewsShowVerticalLines);
    const showNewsLabels = Boolean(chartSettings.eventsLabelsVisible);
    const customNewsColor =
      chartSettings.eventsColor && chartSettings.eventsColor.trim().toUpperCase() !== '#2962FF'
        ? chartSettings.eventsColor
        : null;

    const newsClusters: EconomicNewsMarkerCluster[] =
      showNews && showNewsMarkers
        ? buildEconomicNewsMarkers({
            events: filteredNewsEvents,
            plotWidth: effW,
            timeToCoordinate: (timeSec) => controller.timeToCoordinate(timeSec),
            nowMs,
            minClusterGapPx: 26,
          })
        : [];

    const activeNewsCluster = selectedNewsId
      ? newsClusters.find((c) => c.id === selectedNewsId) ?? null
      : null;

    const htfPanelFill = isLight ? 'rgba(248, 250, 252, 0.90)' : 'rgba(13, 18, 30, 0.80)';
    const htfPanelBorder = isLight ? 'rgba(15, 23, 42, 0.22)' : 'rgba(148, 163, 184, 0.24)';
    const htfLabelColor = isLight ? '#0F172A' : '#E2E8F0';
    const htfSubColor = isLight ? '#334155' : '#94A3B8';

    return (
      <div
        data-testid="mobile-chart-extras-overlay"
        style={{
          position: 'absolute',
          left: plotLeft,
          top: plotTop,
          width: effW,
          height: effH,
          zIndex: 8,
          pointerEvents: 'none',
          overflow: 'hidden',
        }}
      >
        <svg
          width={effW}
          height={effH}
          viewBox={`0 0 ${effW} ${effH}`}
          style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}
        >
          {/* Periodic History Breaks (deduped by pixel X & skipping coincident vertical separators) */}
          {dedupePeriodicBreaksForRender(
            periodicBreaks,
            showSeparators ? vertItems.map((v) => v.sep.x) : undefined,
          ).map((b) => (
            <line
              key={b.id}
              data-testid={`mobile-periodic-break-${b.kind}`}
              x1={b.x}
              y1={0}
              x2={b.x}
              y2={effH}
              stroke={b.color}
              strokeWidth={b.strokeWidth}
              strokeDasharray={b.dashArray || undefined}
              strokeOpacity={0.8}
            />
          ))}

          {/* Period Separators Vertical Lines */}
          {vertItems.map(({ sep, labelY, flipLeft }) => (
            <g key={sep.id} data-testid={`mobile-period-separator-${sep.kind}`}>
              <line
                x1={sep.x}
                y1={0}
                x2={sep.x}
                y2={effH}
                stroke={sep.color}
                strokeWidth={sep.strokeWidth}
                strokeDasharray={sep.dashArray || undefined}
                strokeOpacity={0.75}
              />
              <text
                x={flipLeft ? sep.x - 3 : sep.x + 3}
                y={labelY}
                textAnchor={flipLeft ? 'end' : 'start'}
                fill={sep.color}
                fontSize={9.5}
                fontWeight={700}
                opacity={0.95}
              >
                {sep.kind.toUpperCase()}
              </text>
            </g>
          ))}

          {/* Period Open Levels */}
          {levelItems.map(({ lvl, badgeWidth, badgeX, badgeY }) => (
            <g key={lvl.id} data-testid={`mobile-period-level-${lvl.kind}`}>
              <line
                x1={lvl.startX}
                y1={lvl.y}
                x2={lvl.endX}
                y2={lvl.y}
                stroke={lvl.color}
                strokeWidth={lvl.strokeWidth}
                strokeDasharray={lvl.dashArray || undefined}
                strokeOpacity={lvl.isCurrent ? 0.85 : 0.7}
              />
              <rect
                x={badgeX}
                y={badgeY - 8.5}
                width={badgeWidth}
                height={17}
                rx={3.5}
                fill={badgeBg}
                fillOpacity={isLight ? 0.96 : 0.92}
                stroke={lvl.color}
                strokeWidth={1.1}
                strokeOpacity={0.9}
              />
              <text
                x={badgeX + badgeWidth / 2}
                y={badgeY}
                textAnchor="middle"
                dominantBaseline="central"
                fill={lvl.color}
                fontSize={9.5}
                fontWeight={700}
              >
                {lvl.label}
              </text>
            </g>
          ))}

          {/* Economic News Vertical Guidelines (OFF by default; shown when tapped or explicitly enabled) */}
          {showNews &&
            newsClusters.map((cl) => {
              const isSelected = selectedNewsId === cl.id;
              if (!showNewsLines && !isSelected) return null;
              const stroke = customNewsColor || getEconomicImpactColor(cl.maxImpact, isLight);
              return (
                <line
                  key={`news-line-${cl.id}`}
                  x1={cl.x}
                  y1={0}
                  x2={cl.x}
                  y2={effH - 22}
                  stroke={stroke}
                  strokeWidth={isSelected ? 1.25 : 1}
                  strokeDasharray="3 3"
                  strokeOpacity={isSelected ? 0.65 : isLight ? 0.35 : 0.28}
                />
              );
            })}

          {/* HTF Candles Right-Margin Overlay */}
          {showHtf && laidOutHtfGroups.length > 0 && (
            <g data-testid="mobile-htf-candles-group" opacity={htfOpacity}>
              {laidOutHtfGroups.map((g) => {
                if (g.candles.length === 0) return null;
                const activeC = g.candles[g.candles.length - 1];
                return (
                  <g key={g.timeframe} data-testid={`mobile-htf-col-${g.timeframe}`}>
                    {htfShowOpenLine && activeC && activeC.yOpen >= 4 && activeC.yOpen <= effH - 4 && (
                      <line
                        x1={0}
                        y1={activeC.yOpen}
                        x2={g.leftX}
                        y2={activeC.yOpen}
                        stroke={activeC.candle.isBullish ? bullFill : bearFill}
                        strokeWidth={1}
                        strokeDasharray="3 3"
                        strokeOpacity={isLight ? 0.65 : 0.45}
                      />
                    )}
                    <rect
                      x={g.leftX}
                      y={g.headerY - 10}
                      width={g.width}
                      height={g.countdownText ? 24 : 15}
                      rx={4}
                      fill={htfPanelFill}
                      stroke={htfPanelBorder}
                      strokeWidth={0.9}
                    />
                    <text
                      x={g.centerX}
                      y={g.headerY - (g.countdownText ? 1 : -1)}
                      textAnchor="middle"
                      fill={htfLabelColor}
                      fontSize={9}
                      fontWeight={800}
                    >
                      {g.label}
                    </text>
                    {g.countdownText && (
                      <text
                        x={g.centerX}
                        y={g.headerY + 9.5}
                        textAnchor="middle"
                        fill={htfSubColor}
                        fontSize={8}
                        fontWeight={700}
                      >
                        {g.countdownText}
                      </text>
                    )}

                    {g.candles.map((c) => {
                      const isBull = c.candle.isBullish;
                      const bodyH = Math.max(2, c.clampedBottom - c.clampedTop);
                      const bodyFill = isBull ? bullFill : bearFill;
                      const bodyStroke = isBull ? bullBorder : bearBorder;
                      const wickColor = isBull ? bullWick : bearWick;
                      const alpha = c.candle.isCurrent ? 1 : 0.72;
                      return (
                        <g
                          key={`${g.timeframe}-${c.candle.openTimeMs}`}
                          opacity={alpha}
                          style={{ pointerEvents: 'auto', cursor: 'pointer' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedHtf((prev) =>
                              prev && prev.candle.openTimeMs === c.candle.openTimeMs && prev.label === g.label
                                ? null
                                : { label: g.label, candle: c.candle },
                            );
                          }}
                        >
                          <line
                            x1={c.cx}
                            y1={c.clampedHigh}
                            x2={c.cx}
                            y2={c.clampedLow}
                            stroke={wickColor}
                            strokeWidth={1.3}
                          />
                          <rect
                            x={c.cx - c.width / 2}
                            y={c.clampedTop}
                            width={c.width}
                            height={bodyH}
                            rx={1.5}
                            fill={bodyFill}
                            stroke={bodyStroke}
                            strokeWidth={0.9}
                          />
                        </g>
                      );
                    })}
                  </g>
                );
              })}
            </g>
          )}
        </svg>

        {/* Economic News Bottom Circular Timeline Icons (Tappable on Mobile) */}
        {showNews && showNewsMarkers && newsClusters.length > 0 && (
          <div
            data-testid="mobile-economic-news-strip"
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 4,
              height: 22,
              pointerEvents: 'none',
            }}
          >
            {newsClusters.map((cl) => {
              const accent = customNewsColor || getEconomicImpactColor(cl.maxImpact, isLight);
              const active = selectedNewsId === cl.id;
              const primary = cl.events[0];
              const badge = getEconomicCurrencyBadge(primary.currency);
              return (
                <button
                  key={cl.id}
                  type="button"
                  data-testid={`mobile-news-marker-${cl.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedNewsId((prev) => (prev === cl.id ? null : cl.id));
                  }}
                  style={{
                    position: 'absolute',
                    left: Math.max(12, Math.min(effW - 14, cl.x)),
                    bottom: 0,
                    transform: 'translateX(-50%)',
                    pointerEvents: 'auto',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 3,
                    minWidth: showNewsLabels ? 22 : 20,
                    height: 20,
                    padding: showNewsLabels ? '0 6px' : '0 4px',
                    borderRadius: 999,
                    border: `1.4px solid ${accent}`,
                    backgroundColor: active
                      ? accent
                      : isLight
                        ? 'rgba(255, 255, 255, 0.98)'
                        : 'rgba(13, 18, 30, 0.96)',
                    color: active ? '#FFFFFF' : isLight ? '#0F172A' : '#E2E8F0',
                    fontSize: 8.5,
                    fontWeight: 800,
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                    boxShadow: isLight
                      ? '0 1px 4px rgba(15,23,42,0.14)'
                      : '0 2px 6px rgba(0,0,0,0.45)',
                  }}
                >
                  <span>{badge.code}</span>
                  {showNewsLabels && <span style={{ color: active ? '#FFFFFF' : accent }}>{primary.shortTitle}</span>}
                  {cl.events.length > 1 && <span style={{ color: active ? '#FFFFFF' : accent }}>+{cl.events.length - 1}</span>}
                </button>
              );
            })}
          </div>
        )}

        {/* Upcoming High-Impact Economic Event Countdown Chip (positioned cleanly below Quick Trade HUD) */}
        {showNews && upcomingNews && (
          <div
            data-testid="mobile-economic-news-countdown"
            style={{
              position: 'absolute',
              top: 56,
              left: '50%',
              transform: 'translateX(-50%)',
              pointerEvents: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '3px 8px',
              borderRadius: 999,
              border: `1px solid ${
                upcomingNews.event.impact === 'high'
                  ? isLight ? 'rgba(185,28,28,0.45)' : 'rgba(242,54,69,0.5)'
                  : isLight ? 'rgba(180,83,9,0.45)' : 'rgba(245,158,11,0.5)'
              }`,
              backgroundColor: isLight ? 'rgba(255,255,255,0.94)' : 'rgba(15,23,42,0.88)',
              color: isLight ? '#0F172A' : '#F8FAFC',
              fontSize: 10,
              fontWeight: 700,
              whiteSpace: 'nowrap',
              maxWidth: 'calc(100% - 16px)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              boxShadow: isLight ? '0 2px 8px rgba(15,23,42,0.12)' : '0 2px 10px rgba(0,0,0,0.4)',
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: 999,
                backgroundColor: getEconomicImpactColor(upcomingNews.event.impact, isLight),
              }}
            />
            <span>{upcomingNews.event.currency}</span>
            <span>{upcomingNews.event.shortTitle}</span>
            <span style={{ fontVariantNumeric: 'tabular-nums', color: isLight ? '#B91C1C' : '#FCA5A5' }}>
              {upcomingNews.countdownText}
            </span>
          </div>
        )}

        {/* Tapped HTF Candle Detail Card */}
        {selectedHtf && (
          <div
            data-testid="mobile-htf-detail-card"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedHtf(null);
            }}
            style={{
              position: 'absolute',
              top: 32,
              right: 8,
              pointerEvents: 'auto',
              padding: '6px 9px',
              borderRadius: 8,
              backgroundColor: isLight ? 'rgba(255,255,255,0.97)' : 'rgba(15,23,42,0.95)',
              border: `1px solid ${isLight ? '#CBD5E1' : '#334155'}`,
              color: isLight ? '#0F172A' : '#F1F5F9',
              fontSize: 10.5,
              boxShadow: '0 6px 20px rgba(0,0,0,0.32)',
              cursor: 'pointer',
            }}
          >
            <div style={{ fontWeight: 800, marginBottom: 3 }}>
              {selectedHtf.label} {selectedHtf.candle.isCurrent ? '(Live)' : '(Closed)'}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'auto auto', gap: '2px 10px', fontVariantNumeric: 'tabular-nums' }}>
              <span style={{ opacity: 0.7 }}>O</span>
              <strong>{formatPriceLevel(selectedHtf.candle.open, activeSymbol.pricePrecision)}</strong>
              <span style={{ opacity: 0.7 }}>H</span>
              <strong>{formatPriceLevel(selectedHtf.candle.high, activeSymbol.pricePrecision)}</strong>
              <span style={{ opacity: 0.7 }}>L</span>
              <strong>{formatPriceLevel(selectedHtf.candle.low, activeSymbol.pricePrecision)}</strong>
              <span style={{ opacity: 0.7 }}>C</span>
              <strong style={{ color: selectedHtf.candle.isBullish ? bullFill : bearFill }}>
                {formatPriceLevel(selectedHtf.candle.close, activeSymbol.pricePrecision)}
              </strong>
            </div>
          </div>
        )}

        {/* Tapped Economic News Detail Card */}
        {activeNewsCluster && (
          <div
            data-testid="mobile-news-detail-card"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedNewsId(null);
            }}
            style={{
              position: 'absolute',
              left: 8,
              right: 8,
              bottom: 30,
              maxWidth: 320,
              maxHeight: Math.max(120, effH - 42),
              overflowY: 'auto',
              margin: '0 auto',
              pointerEvents: 'auto',
              padding: '8px 10px',
              borderRadius: 10,
              backgroundColor: isLight ? 'rgba(255,255,255,0.98)' : 'rgba(15,23,42,0.96)',
              border: `1px solid ${isLight ? '#CBD5E1' : '#334155'}`,
              color: isLight ? '#0F172A' : '#F1F5F9',
              fontSize: 11,
              boxShadow: '0 8px 24px rgba(0,0,0,0.38)',
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
              cursor: 'pointer',
            }}
          >
            {activeNewsCluster.events.slice(0, 4).map((ev) => {
              const evAccent = getEconomicImpactColor(ev.impact, isLight);
              const verdict = compareEconomicActualVsForecast(ev.actual, ev.forecast, ev.title);
              const actColor =
                verdict === 'better'
                  ? isLight ? '#059669' : '#10B981'
                  : verdict === 'worse'
                    ? isLight ? '#DC2626' : '#F23645'
                    : isLight ? '#0F172A' : '#F1F5F9';
              return (
                <div key={ev.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontWeight: 800 }}>
                      {ev.currency} · {ev.title}
                    </span>
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 800,
                        padding: '1px 5px',
                        borderRadius: 4,
                        backgroundColor: `${evAccent}24`,
                        color: evAccent,
                      }}
                    >
                      {ev.impact.toUpperCase()}
                    </span>
                  </div>
                  <div style={{ fontSize: 10, opacity: 0.75 }}>{formatCompactNewsTime(ev.timeMs, effectiveNewsTz)}</div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, 1fr)',
                      gap: 4,
                      fontSize: 10,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <span>
                      Act: <strong style={{ color: actColor }}>{ev.actual || '--'}</strong>
                    </span>
                    <span>
                      Fcst: <strong>{ev.forecast || '--'}</strong>
                    </span>
                    <span>
                      Prev: <strong style={{ opacity: 0.8 }}>{ev.previous || '--'}</strong>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  },
);
