import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  CandlestickSeries,
  LineSeries,
  PriceScaleMode,
  TickMarkType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
} from '../../tv-engine';
import { Maximize2 } from 'lucide-react';
import {
  formatBottomAxisTick,
  formatCrosshairAxisTime,
  resolveEffectiveThemeCandleColors,
} from '../../chart-engine/CandlestickChartController';
import { buildChartSeriesForType, usesLogicalOrderflowTimeMap } from '../../chart-engine/chart-type-switcher';
import {
  DEFAULT_FIB_LEVELS,
  isDrawingVisibleAtReplayCutoff,
  isDrawingVisibleOnTimeframe,
} from '../../chart-engine/drawing-tools';
import { tickAggregator } from '../../chart-engine/tick-aggregator';
import { isValidCanonicalCandle } from '../../chart-engine';
import { resolveChartCandlePrecision } from './workspace/chartWorkspaceHelpers';
import { resolveExchangeIanaTimezone } from '../../utils/timezones';
import { backendClient } from '../../services/backend-client';
import { isSameInstrumentId, matchesInstrumentDrawing } from '../../services/cloudSyncClient';
import { historicalDataManager } from '../../services/historical-data-manager';
import { persistChartTabs } from '../../store/storageHelpers';
import { useAppStore } from '../../store/useAppStore';
import { rendererFrameCapController } from '../../utils/frameRateLimiter';
import { mergeCandlePreservingRange } from '../../utils/candle-merge';
import { isMarketSessionOpen } from '../../utils/marketHours';
import { resolveCandleDurationMs } from '../../utils/tickReplayEngine';
import {
  computeReplayCutoffTimestampMs,
  computeTimeframeBarOffset,
  formatCandleCloseCountdown,
  getNominalTimeframeDurationSec,
  isSameTimeframe,
  isSecondsTimeframe,
  isTickTimeframe,
} from '../../utils/timeframe';
import {
  findNearestSyncedBarMatch,
  multiChartSyncBus,
} from '../../utils/multiChartSyncBus';
import type { CanonicalCandle, ChartTabItem, ChartType, Timeframe } from '../../types/market';

export interface SecondaryChartSlotProps {
  tab: ChartTabItem;
  isActive: boolean;
  slotIndex: number;
  onSelect?: () => void;
  onMaximize?: () => void;
  onSelectTab?: (tabId: string) => void;
  onMaximizeTab?: (tabId: string) => void;
}

const QUICK_TIMEFRAMES: Timeframe[] = ['5m', '15m', '1h', '4h', '1D'];

function normalizeLogicalMapSec(raw: number): number {
  return raw > 1e11 ? Math.floor(raw / 1000) : raw;
}

function normalizeLogicalMapMs(raw: number): number {
  return raw > 1e11 ? raw : raw * 1000;
}

function resolveSecondarySlotCurrencyPrefix(instrumentId: string, symbol: string): string {
  const upId = (instrumentId || '').trim().toUpperCase();
  const upSym = (symbol || '').trim().toUpperCase();
  if (
    upId.startsWith('FYERS:') ||
    upId.startsWith('NSE:') ||
    upId.startsWith('BSE:') ||
    upId.startsWith('MCX:') ||
    upSym.endsWith('INR')
  ) {
    return '₹';
  }
  if (upId.startsWith('EXNESS:') || upId.startsWith('SWISSQUOTE:') || upId.startsWith('DUKASCOPY:')) {
    return '';
  }
  return '$';
}

interface SecondarySlotCountdownBadgeProps {
  chartRef: React.MutableRefObject<IChartApi | null>;
  seriesRef: React.MutableRefObject<ISeriesApi<'Candlestick', Time> | null>;
  lineSeriesRef: React.MutableRefObject<ISeriesApi<'Line', Time> | null>;
  containerRef: React.MutableRefObject<HTMLDivElement | null>;
  latestCandle: CanonicalCandle | null;
  symbol: string;
  instrumentId: string;
  timeframe: Timeframe;
  chartType: ChartType;
  assetCategory?: string;
  dataProvider?: string;
  bullishColor: string;
  bearishColor: string;
  slotIndex: number;
  chartReadyVersion: number;
}

/**
 * Isolated memoized candle-close countdown badge for SecondaryChartSlot panes.
 * Updates on its own 1s timer without re-rendering the parent chart slot, and aligns
 * pixel-perfectly beneath the tv-engine right-axis price pill on every paint frame.
 */
const SecondarySlotCountdownBadge: React.FC<SecondarySlotCountdownBadgeProps> = React.memo(
  function SecondarySlotCountdownBadge({
    chartRef,
    seriesRef,
    lineSeriesRef,
    containerRef,
    latestCandle,
    symbol,
    instrumentId,
    timeframe,
    chartType,
    assetCategory,
    dataProvider,
    bullishColor,
    bearishColor,
    slotIndex,
    chartReadyVersion,
  }) {
    const isReplayActive = useAppStore((s) => s.isReplayActive);
    const badgeRef = useRef<HTMLDivElement | null>(null);
    const [countdownNowMs, setCountdownNowMs] = useState(() => Date.now());
    const [isOnline, setIsOnline] = useState<boolean>(() =>
      typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
    );

    useEffect(() => {
      if (typeof window === 'undefined') return;
      const onOff = () => setIsOnline(false);
      const onOn = () => {
        setIsOnline(true);
        setCountdownNowMs(Date.now());
      };
      window.addEventListener('offline', onOff);
      window.addEventListener('online', onOn);
      return () => {
        window.removeEventListener('offline', onOff);
        window.removeEventListener('online', onOn);
      };
    }, []);

    const isMarketOpen = isMarketSessionOpen({
      symbol,
      provider: dataProvider ?? '',
      instrumentId: instrumentId ?? '',
      assetCategory,
      nowMs: countdownNowMs,
    });

    useEffect(() => {
      if (!latestCandle || !isOnline || isReplayActive) return;
      const syncNow = () => setCountdownNowMs(Date.now());
      syncNow();
      const intervalMs = !isMarketOpen
        ? 15000
        : isSecondsTimeframe(timeframe)
          ? 250
          : 1000;
      const id = window.setInterval(syncNow, intervalMs);
      return () => window.clearInterval(id);
    }, [latestCandle !== null, isOnline, isReplayActive, timeframe, isMarketOpen, symbol, instrumentId]);

    const countdownText = useMemo(() => {
      if (!isOnline || !isMarketOpen || isReplayActive) return null;
      if (usesLogicalOrderflowTimeMap(chartType)) return null;
      if (isTickTimeframe(timeframe)) {
        const progress =
          (instrumentId ? tickAggregator.getLiveProgress(instrumentId, timeframe) : null) ??
          tickAggregator.getLiveProgress(symbol, timeframe);
        if (!progress) return timeframe;
        return progress.targetTicks <= 1
          ? '1T'
          : `${progress.currentTicks}/${progress.targetTicks} T`;
      }
      if (!latestCandle || !isValidCanonicalCandle(latestCandle)) return null;
      return formatCandleCloseCountdown(timeframe, latestCandle.openTimeMs, countdownNowMs, {
        symbol,
        provider: dataProvider ?? null,
        instrumentId: instrumentId || null,
        assetCategory: assetCategory ?? null,
      });
    }, [
      isOnline,
      isMarketOpen,
      isReplayActive,
      chartType,
      timeframe,
      latestCandle,
      countdownNowMs,
      symbol,
      dataProvider,
      instrumentId,
      assetCategory,
    ]);

    const isCountdownActive = Boolean(countdownText && latestCandle);

    const syncStateRef = useRef({
      latestCandle,
      chartType,
      isCountdownActive,
    });
    syncStateRef.current = {
      latestCandle,
      chartType,
      isCountdownActive,
    };

    const resolveCountdownGeometry = useCallback((): {
      visible: boolean;
      topPx: number;
      minWidthPx: number;
    } | null => {
      const chart = chartRef.current;
      const { latestCandle: curCandle, chartType: ct, isCountdownActive: active } = syncStateRef.current;
      if (!chart || !active || !curCandle) return null;
      const activeSeries = ct === 'line' ? lineSeriesRef.current : seriesRef.current;
      if (!activeSeries) return null;
      const py = activeSeries.priceToCoordinate(curCandle.close);
      let paneH = 0;
      let paneW = 0;
      try {
        const pane0 = chart.paneSize(0);
        if (pane0 && pane0.height > 0) {
          paneH = pane0.height;
          paneW = pane0.width;
        }
      } catch {
        // fallback below
      }
      const totalH = containerRef.current?.clientHeight || 300;
      const totalW = containerRef.current?.clientWidth || 400;
      const boundsH = paneH > 0 ? paneH : Math.max(80, totalH - 28);
      if (py === null || !Number.isFinite(py) || py < 0 || py > boundsH + 8) {
        return { visible: false, topPx: 4, minWidthPx: 54 };
      }
      let rightScaleW = 62;
      try {
        const rw = chart.priceScale('right').width();
        if (Number.isFinite(rw) && rw > 20) {
          rightScaleW = rw;
        } else if (totalW > 0 && paneW > 0) {
          rightScaleW = totalW - paneW;
        }
      } catch {
        if (totalW > 0 && paneW > 0) rightScaleW = totalW - paneW;
      }
      const clampedRightW = Math.max(54, Math.min(96, rightScaleW));
      const clampedPillCenterY = Math.max(9, Math.min(boundsH - 9, py));
      const topPx = Math.min(
        Math.max(4, boundsH - 20),
        Math.max(4, Math.round(clampedPillCenterY + 9)),
      );
      return {
        visible: true,
        topPx,
        minWidthPx: clampedRightW - 4,
      };
    }, [chartRef, seriesRef, lineSeriesRef, containerRef]);

    useEffect(() => {
      const chart = chartRef.current;
      if (!chart || !isCountdownActive) return;

      const syncDomPosition = () => {
        const el = badgeRef.current;
        if (!el) return;
        const geo = resolveCountdownGeometry();
        if (!geo || !geo.visible) {
          el.style.visibility = 'hidden';
          return;
        }
        el.style.visibility = 'visible';
        el.style.top = `${geo.topPx}px`;
        el.style.minWidth = `${geo.minWidthPx}px`;
      };

      syncDomPosition();

      const chartEl =
        typeof chart.chartElement === 'function'
          ? (chart.chartElement() as (HTMLElement & { __ivAfterPaint?: () => void }) | null)
          : null;
      const prevAfterPaint = chartEl?.__ivAfterPaint;
      const wrappedAfterPaint = () => {
        if (prevAfterPaint) prevAfterPaint();
        syncDomPosition();
      };
      if (chartEl) {
        chartEl.__ivAfterPaint = wrappedAfterPaint;
      }
      const ts = chart.timeScale();
      ts.subscribeVisibleLogicalRangeChange(syncDomPosition);

      return () => {
        ts.unsubscribeVisibleLogicalRangeChange(syncDomPosition);
        if (chartEl && chartEl.__ivAfterPaint === wrappedAfterPaint) {
          if (prevAfterPaint) {
            chartEl.__ivAfterPaint = prevAfterPaint;
          } else {
            delete chartEl.__ivAfterPaint;
          }
        }
      };
    }, [chartReadyVersion, isCountdownActive, resolveCountdownGeometry, chartRef]);

    if (!isCountdownActive || !latestCandle || !countdownText) {
      return null;
    }

    const initialGeo = resolveCountdownGeometry();
    const isUp = latestCandle.close >= latestCandle.open;
    const badgeBg = isUp ? bullishColor : bearishColor;

    return (
      <div
        ref={badgeRef}
        data-testid={`secondary-slot-countdown-${slotIndex}`}
        className="candle-close-countdown"
        title={`Candle closes in ${countdownText} (${timeframe})`}
        style={{
          position: 'absolute',
          top: `${initialGeo?.topPx ?? 16}px`,
          right: '2px',
          visibility: initialGeo && !initialGeo.visible ? 'hidden' : 'visible',
          backgroundColor: badgeBg,
          color: '#FFFFFF',
          zIndex: 9,
          pointerEvents: 'none',
          fontFamily: 'var(--font-ui)',
          fontVariantNumeric: 'tabular-nums',
          fontSize: '11px',
          fontWeight: 700,
          lineHeight: '18px',
          minHeight: '18px',
          minWidth: `${initialGeo?.minWidthPx ?? 54}px`,
          width: 'max-content',
          whiteSpace: 'nowrap',
          padding: '0 4px',
          borderRadius: '0 0 2px 2px',
          borderTop: 'none',
          textAlign: 'center',
          letterSpacing: '0.02em',
          boxShadow: 'none',
        }}
      >
        {countdownText}
      </div>
    );
  },
);

export const SecondaryChartSlot: React.FC<SecondaryChartSlotProps> = React.memo(({
  tab,
  isActive,
  slotIndex,
  onSelect,
  onMaximize,
  onSelectTab,
  onMaximizeTab,
}) => {
  const handleSelectSlot = useCallback(() => {
    if (onSelectTab) onSelectTab(tab.id);
    else onSelect?.();
  }, [onSelectTab, onSelect, tab.id]);
  const handleMaximizeSlot = useCallback(() => {
    if (onMaximizeTab) onMaximizeTab(tab.id);
    else onMaximize?.();
  }, [onMaximizeTab, onMaximize, tab.id]);
  const hasMaximizeHandler = Boolean(onMaximizeTab || onMaximize);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const lineSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const candlesCacheRef = useRef<CanonicalCandle[]>([]);
  const appTheme = useAppStore((s) => s.appTheme);
  const chartSettings = useAppStore((s) => s.chartSettings);
  const drawings = useAppStore((s) => s.drawings);
  const drawingsHidden = useAppStore((s) => s.drawingsHidden);
  const connectionState = useAppStore((s) => s.connectionState);
  const streamState = useAppStore((s) => s.streamState);
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const isReplaySelecting = useAppStore((s) => s.isReplaySelecting);
  const replayCutoffMs = useAppStore((s) => {
    if (!s.isReplayActive) return null;
    const activeTick =
      (s.replayGranularity === 'tick' || s.replayGranularity === 'subbar') &&
      s.replayCurrentTicks.length > 0
        ? s.replayCurrentTicks[Math.min(s.replayTickIndex, s.replayCurrentTicks.length - 1)]
        : null;
    if (activeTick && Number.isFinite(activeTick.timestampMs)) {
      return activeTick.timestampMs;
    }
    return computeReplayCutoffTimestampMs(s.candles, true, s.activeTimeframe);
  });
  const replayStepKey = useAppStore((s) =>
    s.isReplayActive ? `${s.replayCutIndex}:${s.replayTickIndex}:${s.candles.length}` : '',
  );
  const [overlayTick, setOverlayTick] = useState(0);
  const [chartReadyVersion, setChartReadyVersion] = useState(0);
  const [latestCandle, setLatestCandle] = useState<CanonicalCandle | null>(null);
  const [hasLiveTick, setHasLiveTick] = useState(false);
  const replayFullCandlesRef = useRef<CanonicalCandle[]>([]);
  const wasReplayActiveRef = useRef(false);
  const lastReplayBackfillCutoffRef = useRef<number | null>(null);
  const instruments = useAppStore((s) => s.instruments);
  const slotInstrument = useMemo(
    () =>
      instruments.find((i) => isSameInstrumentId(i.id, tab.instrumentId)) ??
      instruments.find((i) => i.symbol.toUpperCase() === tab.symbol.toUpperCase()) ??
      null,
    [instruments, tab.instrumentId, tab.symbol],
  );
  const slotExchangeIana = useMemo(() => resolveExchangeIanaTimezone(slotInstrument), [slotInstrument]);
  const slotInstrumentRef = useRef(slotInstrument);
  slotInstrumentRef.current = slotInstrument;
  const tabSymbolRef = useRef(tab.symbol);
  tabSymbolRef.current = tab.symbol;
  const isDark = appTheme !== 'light';
  const slotThemeCandles = useMemo(
    () => resolveEffectiveThemeCandleColors(chartSettings, appTheme),
    [chartSettings, appTheme],
  );
  const slotBgColor =
    appTheme === 'light'
      ? '#ffffff'
      : appTheme === 'midnight'
        ? '#05070C'
        : appTheme === 'nebula'
          ? '#060917'
          : '#11151E';
  const slotHeaderBg =
    appTheme === 'light'
      ? '#F1F3F6'
      : appTheme === 'midnight'
        ? '#080B11'
        : appTheme === 'nebula'
          ? '#090D1F'
          : '#141924';
  const slotGridColor =
    appTheme === 'light'
      ? 'rgba(235, 238, 244, 0.7)'
      : appTheme === 'midnight'
        ? 'rgba(20, 26, 38, 0.45)'
        : appTheme === 'nebula'
          ? 'rgba(21, 28, 54, 0.52)'
          : 'rgba(29, 35, 50, 0.42)';
  const slotBorderColor =
    appTheme === 'light'
      ? 'rgba(224, 227, 235, 0.8)'
      : appTheme === 'midnight'
        ? 'rgba(23, 29, 43, 0.7)'
        : appTheme === 'nebula'
          ? 'rgba(27, 35, 66, 0.85)'
          : 'rgba(24, 29, 41, 0.7)';
  const [lastPrice, setLastPrice] = useState<number | null>(null);
  const [slotPrecision, setSlotPrecision] = useState<number>(() =>
    resolveChartCandlePrecision({
      candles: [],
      latestLiveCandle: null,
      activeInstrument: slotInstrument,
      selectedSymbol: tab.symbol,
    }),
  );
  const loadingOlderRef = useRef(false);
  const initialLoadSettledRef = useRef(false);
  const renderedCountRef = useRef(0);
  const renderedTimeSecsRef = useRef<number[]>([]);
  const renkoTimeMapRef = useRef<Map<number, number>>(new Map());
  const chartTypeRef = useRef(tab.chartType || 'candlestick');
  chartTypeRef.current = tab.chartType || 'candlestick';

  const effectiveDrawingReplayCutoffMs =
    isReplayActive && !isReplaySelecting ? replayCutoffMs : null;

  const matchingDrawings = useMemo(() => {
    if (drawingsHidden || drawings.length === 0) return [];
    const targetInst = tab.instrumentId || tab.symbol;
    return drawings.filter((d) => {
      if (d.visible === false || !Array.isArray(d.points) || d.points.length === 0) return false;
      if (!isDrawingVisibleOnTimeframe(d, tab.timeframe)) return false;
      if (!isDrawingVisibleAtReplayCutoff(d, effectiveDrawingReplayCutoffMs)) return false;
      if (!d.instrumentId) return false;
      return matchesInstrumentDrawing(d.instrumentId, targetInst, tab.symbol);
    });
  }, [
    drawings,
    drawingsHidden,
    tab.instrumentId,
    tab.symbol,
    tab.timeframe,
    effectiveDrawingReplayCutoffMs,
  ]);

  const buildLeakFreeReplaySlice = useCallback(
    (sourceFull: readonly CanonicalCandle[], cutoffMs: number): CanonicalCandle[] => {
      const slotTfMs = Math.max(1000, (getNominalTimeframeDurationSec(tab.timeframe) ?? 60) * 1000);
      const sliced = sourceFull.filter((b) => b.openTimeMs <= cutoffMs);
      if (sliced.length === 0) return sliced;

      const lastBar = sliced[sliced.length - 1];
      const barDurationMs = resolveCandleDurationMs(lastBar, slotTfMs);
      const lastBarEndMs = lastBar.openTimeMs + barDurationMs - 1;
      if (lastBarEndMs > cutoffMs) {
        const st = useAppStore.getState();
        const matchesActiveSymbol =
          Boolean(
            st.selectedInstrumentId &&
              tab.instrumentId &&
              isSameInstrumentId(st.selectedInstrumentId, tab.instrumentId),
          ) || st.selectedSymbol.toUpperCase() === tab.symbol.toUpperCase();
        if (matchesActiveSymbol && st.candles.length > 0) {
          const activeInside = st.candles.filter(
            (c) => c.openTimeMs >= lastBar.openTimeMs && c.openTimeMs <= cutoffMs,
          );
          if (activeInside.length > 0) {
            let hi = -Infinity;
            let lo = Infinity;
            let vol = 0;
            for (const c of activeInside) {
              if (c.high > hi) hi = c.high;
              if (c.low < lo) lo = c.low;
              vol += Number.isFinite(c.volume) ? c.volume : 0;
            }
            sliced[sliced.length - 1] = {
              ...lastBar,
              open: activeInside[0].open,
              high: Number.isFinite(hi) ? hi : activeInside[0].high,
              low: Number.isFinite(lo) ? lo : activeInside[0].low,
              close: activeInside[activeInside.length - 1].close,
              volume: vol,
              isComplete: false,
            };
          } else {
            sliced.pop();
          }
        } else {
          sliced.pop();
        }
      }
      return sliced;
    },
    [tab.instrumentId, tab.symbol, tab.timeframe],
  );

  const hasMatchingDrawingsRef = useRef(matchingDrawings.length > 0);
  hasMatchingDrawingsRef.current = matchingDrawings.length > 0;
  const pricePrefix = useMemo(
    () => resolveSecondarySlotCurrencyPrefix(tab.instrumentId, tab.symbol),
    [tab.instrumentId, tab.symbol],
  );

  const renderSlotData = useCallback(
    (rawList: readonly CanonicalCandle[], fitViewport = false) => {
      const chart = chartRef.current;
      const candleS = seriesRef.current;
      const lineS = lineSeriesRef.current;
      if (!chart || !candleS || !lineS || rawList.length === 0) {
        return;
      }
      const secondaryLimit = rendererFrameCapController.getProfileBudgets().secondarySlotLimit;
      const maxRetainedBars = Math.max(secondaryLimit, 35_000);
      const sliced = rawList.length > maxRetainedBars ? rawList.slice(-maxRetainedBars) : rawList;
      candlesCacheRef.current = sliced.slice();

      const ct = chartTypeRef.current;
      const settings = useAppStore.getState().chartSettings;
      const pipe = buildChartSeriesForType({
        candles: sliced,
        chartType: ct,
        settings,
      });

      const isLine = ct === 'line';
      const isCandle = !isLine;

      const prevRange = !fitViewport ? chart.timeScale().getVisibleLogicalRange() : null;
      const prevTimeSecs = renderedTimeSecsRef.current;
      const prevRenkoTimeMap = renkoTimeMapRef.current;
      const prevAnchorIdx =
        prevRange && prevTimeSecs.length > 0
          ? Math.max(0, Math.min(prevTimeSecs.length - 1, Math.round(prevRange.from)))
          : -1;
      const prevAnchorTime = prevAnchorIdx >= 0 ? prevTimeSecs[prevAnchorIdx] : undefined;

      const resolvedPrec = resolveChartCandlePrecision({
        candles: sliced,
        latestLiveCandle: null,
        activeInstrument: slotInstrumentRef.current,
        selectedSymbol: tabSymbolRef.current,
      });
      const minMove = Number((10 ** -resolvedPrec).toFixed(resolvedPrec));
      const priceFormat = { type: 'price' as const, precision: resolvedPrec, minMove };
      setSlotPrecision((prev) => (prev === resolvedPrec ? prev : resolvedPrec));

      candleS.applyOptions({ visible: isCandle, priceFormat });
      lineS.applyOptions({ visible: isLine, lineType: 0, priceFormat });

      if (isLine) {
        lineS.setData(pipe.lineData);
        candleS.setData([]);
      } else {
        const visibleCandles =
          ct === 'point-and-figure' || ct === 'footprint' || settings.orderflowBarFootprintOverlay
            ? pipe.candleData.map((bar) => {
                const up = bar.close >= bar.open;
                const col = up ? settings.bullishColor : settings.bearishColor;
                return { ...bar, color: col, borderColor: col, wickColor: col };
              })
            : pipe.candleData;
        candleS.setData(visibleCandles);
        lineS.setData([]);
      }

      const nextTimeSecs = (isLine ? pipe.lineData : pipe.candleData).map((d) =>
        Number(d.time),
      );
      renderedTimeSecsRef.current = nextTimeSecs;
      renkoTimeMapRef.current = pipe.renkoTimeMap;
      renderedCountRef.current = nextTimeSecs.length;

      if (fitViewport) {
        if (nextTimeSecs.length > 120) {
          chart.timeScale().setVisibleLogicalRange({
            from: Math.max(0, nextTimeSecs.length - 110),
            to: nextTimeSecs.length + 5,
          });
        } else {
          chart.timeScale().fitContent();
        }
      } else if (
        prevRange &&
        prevAnchorTime !== undefined &&
        prevAnchorIdx >= 0 &&
        nextTimeSecs.length > 0
      ) {
        // Preserve exact anchor bar index via binary search so right-edge live appends do not jump
        // while left-edge older history prepends keep the user's exact candles locked in place.
        let nextAnchorIdx = prevAnchorIdx;
        if (usesLogicalOrderflowTimeMap(ct)) {
          const prevRaw = prevRenkoTimeMap.get(prevAnchorTime);
          const prevSourceMs =
            typeof prevRaw === 'number' && Number.isFinite(prevRaw)
              ? normalizeLogicalMapMs(prevRaw)
              : undefined;
          if (typeof prevSourceMs === 'number' && Number.isFinite(prevSourceMs)) {
            let lo = 0;
            let hi = nextTimeSecs.length - 1;
            let found = nextTimeSecs.length - 1;
            while (lo <= hi) {
              const mid = (lo + hi) >> 1;
              const tSec = nextTimeSecs[mid];
              const mapped = pipe.renkoTimeMap.get(tSec);
              const srcMs = mapped !== undefined ? normalizeLogicalMapMs(mapped) : tSec * 1000;
              if (srcMs >= prevSourceMs) {
                found = mid;
                hi = mid - 1;
              } else {
                lo = mid + 1;
              }
            }
            nextAnchorIdx = found;
          }
        } else {
          let lo = 0;
          let hi = nextTimeSecs.length - 1;
          let found = nextTimeSecs.length - 1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (nextTimeSecs[mid] >= prevAnchorTime) {
              found = mid;
              hi = mid - 1;
            } else {
              lo = mid + 1;
            }
          }
          nextAnchorIdx = found;
        }
        const delta = nextAnchorIdx - prevAnchorIdx;
        if (delta !== 0) {
          chart.timeScale().setVisibleLogicalRange({
            from: prevRange.from + delta,
            to: prevRange.to + delta,
          });
        } else if (
          useAppStore.getState().isReplayActive &&
          nextTimeSecs.length > prevTimeSecs.length &&
          prevRange.to >= prevTimeSecs.length - 5 &&
          prevRange.to <= prevTimeSecs.length + 10
        ) {
          const addedRight = nextTimeSecs.length - prevTimeSecs.length;
          chart.timeScale().setVisibleLogicalRange({
            from: prevRange.from + addedRight,
            to: prevRange.to + addedRight,
          });
        }
      }
      const newestBar = sliced[sliced.length - 1];
      setLastPrice(newestBar.close);
      setLatestCandle(newestBar);
      if (hasMatchingDrawingsRef.current) {
        setOverlayTick((t) => (t + 1) % 1_000_000);
      }
    },
    [],
  );

  // Initialize and mount LightweightCharts
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: el.clientWidth || 400,
      height: el.clientHeight || 300,
      layout: {
        background: { color: slotBgColor },
        textColor: isDark ? '#989CA6' : '#131722',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: slotGridColor },
        horzLines: { color: slotGridColor },
      },
      localization: {
        timeFormatter: (time: Time): string => {
          const st = useAppStore.getState();
          const inst =
            st.instruments.find((i) => i.id === tab.instrumentId) ??
            st.instruments.find((i) => i.symbol === tab.symbol);
          const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
            ? renkoTimeMapRef.current
            : undefined;
          return formatCrosshairAxisTime(
            time,
            logicalMap,
            st.chartSettings.timezone,
            false,
            resolveExchangeIanaTimezone(inst),
          );
        },
      },
      timeScale: {
        borderColor: isDark ? 'rgba(42, 46, 57, 0.6)' : 'rgba(224, 227, 235, 0.8)',
        rightOffset: 6,
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
          const st = useAppStore.getState();
          const inst =
            st.instruments.find((i) => i.id === tab.instrumentId) ??
            st.instruments.find((i) => i.symbol === tab.symbol);
          const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
            ? renkoTimeMapRef.current
            : undefined;
          return formatBottomAxisTick(time, tickMarkType, logicalMap, {
            timezone: st.chartSettings.timezone,
            exchangeTimezone: resolveExchangeIanaTimezone(inst),
            showDateLabels: st.chartSettings.showDateLabels,
            showTimeLabels: st.chartSettings.showTimeLabels,
          });
        },
      },
      rightPriceScale: {
        borderColor: isDark ? 'rgba(42, 46, 57, 0.6)' : 'rgba(224, 227, 235, 0.8)',
        scaleMargins: { top: 0.12, bottom: 0.10 },
      },
      crosshair: {
        mode: 1,
      },
    });

    const initialPrec = resolveChartCandlePrecision({
      candles: [],
      latestLiveCandle: null,
      activeInstrument: slotInstrumentRef.current,
      selectedSymbol: tab.symbol,
    });
    setSlotPrecision(initialPrec);
    setLastPrice(null);
    setLatestCandle(null);
    setHasLiveTick(false);
    initialLoadSettledRef.current = false;
    const initialMinMove = Number((10 ** -initialPrec).toFixed(initialPrec));
    const initialPriceFormat = { type: 'price' as const, precision: initialPrec, minMove: initialMinMove };

    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#089981',
      downColor: '#F23645',
      borderUpColor: '#089981',
      borderDownColor: '#F23645',
      wickUpColor: '#089981',
      wickDownColor: '#F23645',
      priceFormat: initialPriceFormat,
    });
    const lineSeries = chart.addSeries(LineSeries, {
      color: '#2962FF',
      lineWidth: 2,
      visible: false,
      priceFormat: initialPriceFormat,
    });

    chartRef.current = chart;
    seriesRef.current = series;
    lineSeriesRef.current = lineSeries;
    setChartReadyVersion((v) => v + 1);
    const panelKey = `secondary-slot-${tab.id}`;
    rendererFrameCapController.registerChartPanel(panelKey, false);

    let isMounted = true;
    const secondaryLimit = rendererFrameCapController.getProfileBudgets().secondarySlotLimit;
    const applySlotCandles = (rawList: readonly CanonicalCandle[]) => {
      if (!isMounted || !rawList || rawList.length === 0) return;
      const st = useAppStore.getState();
      if (st.isReplayActive) {
        // Merge into replayFullCandlesRef so backfilled historical bars are never wiped
        const byTime = new Map<number, CanonicalCandle>();
        for (const bar of replayFullCandlesRef.current) byTime.set(bar.openTimeMs, bar);
        for (const bar of rawList) {
          if (isValidCanonicalCandle(bar)) byTime.set(bar.openTimeMs, bar);
        }
        const mergedFull = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        replayFullCandlesRef.current = mergedFull;
        if (!st.isReplaySelecting) {
          const activeTick =
            (st.replayGranularity === 'tick' || st.replayGranularity === 'subbar') &&
            st.replayCurrentTicks.length > 0
              ? st.replayCurrentTicks[Math.min(st.replayTickIndex, st.replayCurrentTicks.length - 1)]
              : null;
          const cutMs =
            activeTick && Number.isFinite(activeTick.timestampMs)
              ? activeTick.timestampMs
              : computeReplayCutoffTimestampMs(st.candles, true, st.activeTimeframe);
          if (cutMs !== null && cutMs > 0) {
            const cutSlice = buildLeakFreeReplaySlice(mergedFull, cutMs);
            if (cutSlice.length > 0) {
              renderSlotData(cutSlice, true);
            }
            // NEVER fall through to renderSlotData(rawList, true) while Replay is active — prevents future leak!
            return;
          }
        }
      }
      renderSlotData(rawList, true);
    };

    const minFullBars = tab.timeframe === '1M' || tab.timeframe === '3M' ? 5 : 20;
    const cached =
      historicalDataManager.getSeriesWindow(tab.instrumentId || tab.symbol, tab.timeframe) ??
      historicalDataManager.peekSwrSeriesWindow(tab.instrumentId || tab.symbol, tab.timeframe);
    const hasFullExactCache =
      Boolean(historicalDataManager.getSeriesWindow(tab.instrumentId || tab.symbol, tab.timeframe)) &&
      Boolean(cached && cached.candles.length >= minFullBars);
    if (hasFullExactCache && cached) {
      initialLoadSettledRef.current = true;
      applySlotCandles(cached.candles);
    } else {
      if (cached && cached.candles.length >= 5) {
        applySlotCandles(cached.candles);
      }
      // Never treat a 1–19 bar live-only/gap-heal cache fragment as complete history!
      void historicalDataManager
        .loadInitialWindow({
          instrumentId: tab.instrumentId,
          symbol: tab.symbol,
          timeframe: tab.timeframe,
          limit: secondaryLimit,
          bypassCache: Boolean(cached && cached.candles.length < minFullBars),
        })
        .then(async (data) => {
          if (!isMounted) return;
          if (data?.candles && data.candles.length >= minFullBars) {
            initialLoadSettledRef.current = true;
            applySlotCandles(data.candles);
            return;
          }
          // Retry once with bypassCache + staleWhileRevalidate:false if initial load returned < minFullBars
          await new Promise((resolve) => setTimeout(resolve, 250));
          if (!isMounted) return;
          const retried = await historicalDataManager.loadInitialWindow({
            instrumentId: tab.instrumentId,
            symbol: tab.symbol,
            timeframe: tab.timeframe,
            limit: secondaryLimit,
            bypassCache: true,
            staleWhileRevalidate: false,
          });
          if (!isMounted) return;
          initialLoadSettledRef.current = true;
          if (retried?.candles?.length && retried.candles.length >= (data?.candles?.length ?? 0)) {
            applySlotCandles(retried.candles);
          } else if (data?.candles?.length) {
            applySlotCandles(data.candles);
          } else if (cached?.candles?.length) {
            applySlotCandles(cached.candles);
          }
        })
        .catch((err) => {
          if (isMounted) {
            initialLoadSettledRef.current = true;
            console.warn(`[SecondaryChartSlot ${tab.symbol}] candle load error:`, err);
          }
        });
    }

    // Multi-Chart 60Hz Crosshair Sync (zero React re-renders)
    let isApplyingRemoteCrosshair = false;
    const onSecondaryCrosshairMove = (param: { time?: Time; point?: { x: number; y: number } }) => {
      if (!isMounted || isApplyingRemoteCrosshair) return;
      const st = useAppStore.getState();
      if (st.multiChartLayout === '1x' || !st.multiChartSync.crosshair) return;
      if (typeof param.time === 'number' && Number.isFinite(param.time)) {
        // Resolve real Unix timestamp (seconds) when this pane uses a logical orderflow time map
        const mappedRaw = usesLogicalOrderflowTimeMap(chartTypeRef.current)
          ? renkoTimeMapRef.current.get(param.time)
          : param.time;
        if (typeof mappedRaw !== 'number' || !Number.isFinite(mappedRaw)) return;
        const realTimeSec = normalizeLogicalMapSec(mappedRaw);

        const activeS = chartTypeRef.current === 'line' ? lineSeries : series;
        const yPrice =
          param.point && typeof activeS.coordinateToPrice === 'function'
            ? activeS.coordinateToPrice(param.point.y)
            : null;
        multiChartSyncBus.publishCrosshair({
          sourceSlotId: tab.id,
          timeSec: realTimeSec,
          price: typeof yPrice === 'number' && Number.isFinite(yPrice) ? yPrice : null,
          symbol: tabSymbolRef.current,
        });
      } else {
        multiChartSyncBus.clear(tab.id);
      }
    };
    chart.subscribeCrosshairMove(onSecondaryCrosshairMove);

    const unsubscribeSyncBus = multiChartSyncBus.subscribe((ev) => {
      if (!isMounted || ev.sourceSlotId === tab.id) return;
      const st = useAppStore.getState();
      if (ev.sourceSlotId !== '__broadcast__' && (st.multiChartLayout === '1x' || !st.multiChartSync.crosshair)) {
        return;
      }
      isApplyingRemoteCrosshair = true;
      try {
        if (ev.timeSec === null) {
          if (typeof chart.clearCrosshairPosition === 'function') {
            chart.clearCrosshairPosition();
          }
          return;
        }
        const activeS = chartTypeRef.current === 'line' ? lineSeries : series;
        const sameSymbol = Boolean(ev.symbol && ev.symbol === tabSymbolRef.current);

        // Handle logical-time-mapped chart types (Renko / Range / Volume / Delta) via O(log N) binary search
        if (usesLogicalOrderflowTimeMap(chartTypeRef.current) && renkoTimeMapRef.current.size > 0) {
          let bestKey: number | null = null;
          let minRealSec = Infinity;
          let maxRealSec = -Infinity;
          const logicalKeys = renderedTimeSecsRef.current;
          if (logicalKeys.length > 0) {
            const getRealSec = (idx: number): number => {
              const raw = renkoTimeMapRef.current.get(logicalKeys[idx]);
              return raw !== undefined ? normalizeLogicalMapSec(raw) : logicalKeys[idx];
            };
            minRealSec = getRealSec(0);
            maxRealSec = getRealSec(logicalKeys.length - 1);
            if (ev.timeSec >= minRealSec && ev.timeSec <= maxRealSec + 7200) {
              let lo = 0;
              let hi = logicalKeys.length - 1;
              while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (getRealSec(mid) <= ev.timeSec) {
                  bestKey = logicalKeys[mid];
                  lo = mid + 1;
                } else {
                  hi = mid - 1;
                }
              }
            }
          } else {
            let bestRealSec = -Infinity;
            renkoTimeMapRef.current.forEach((rawReal, logicalKey) => {
              const realSec = normalizeLogicalMapSec(rawReal);
              if (realSec < minRealSec) minRealSec = realSec;
              if (realSec > maxRealSec) maxRealSec = realSec;
              if (realSec <= ev.timeSec! && realSec >= bestRealSec) {
                bestRealSec = realSec;
                bestKey = logicalKey;
              }
            });
          }
          if (bestKey === null || ev.timeSec < minRealSec || ev.timeSec > maxRealSec + 7200) {
            if (typeof chart.clearCrosshairPosition === 'function') {
              chart.clearCrosshairPosition();
            }
            return;
          }
          const fallbackClose =
            candlesCacheRef.current.length > 0
              ? candlesCacheRef.current[candlesCacheRef.current.length - 1].close
              : 0;
          const targetPrice =
            sameSymbol && ev.price !== null && Number.isFinite(ev.price) ? ev.price : fallbackClose;
          if (typeof chart.setCrosshairPosition === 'function') {
            chart.setCrosshairPosition(targetPrice, bestKey as Time, activeS);
          }
          return;
        }

        const match = findNearestSyncedBarMatch(renderedTimeSecsRef.current, ev.timeSec);
        if (!match) {
          if (typeof chart.clearCrosshairPosition === 'function') {
            chart.clearCrosshairPosition();
          }
          return;
        }
        const snappedBar = candlesCacheRef.current[match.index];
        const fallbackPrice =
          snappedBar?.close ??
          (candlesCacheRef.current.length > 0
            ? candlesCacheRef.current[candlesCacheRef.current.length - 1].close
            : 0);
        const targetPrice =
          sameSymbol && ev.price !== null && Number.isFinite(ev.price) ? ev.price : fallbackPrice;
        if (typeof chart.setCrosshairPosition === 'function') {
          chart.setCrosshairPosition(targetPrice, match.timeSec as Time, activeS);
        }
      } catch {
        // Ignore if series has no matching coordinate
      } finally {
        isApplyingRemoteCrosshair = false;
      }
    });

    // Load older history automatically on zoom-out or scroll-left in secondary multi-chart panes
    // Coalesce drawing overlay sync via rAF and skip React re-renders completely when no drawings exist!
    let overlaySyncRaf = 0;
    const onSecondaryRangeChange = (logicalRange: { from: number; to: number } | null) => {
      if (isMounted && hasMatchingDrawingsRef.current && !overlaySyncRaf) {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          overlaySyncRaf = window.requestAnimationFrame(() => {
            overlaySyncRaf = 0;
            if (isMounted) setOverlayTick((t) => (t + 1) % 1_000_000);
          });
        } else {
          setOverlayTick((t) => (t + 1) % 1_000_000);
        }
      }
      if (!isMounted || !logicalRange || loadingOlderRef.current || !window.insiderview?.candles) {
        return;
      }
      if (useAppStore.getState().isReplayActive) {
        return;
      }
      const identity = tab.instrumentId || tab.symbol;
      if (!historicalDataManager.shouldPrefetchOlder(identity, tab.timeframe, logicalRange)) {
        return;
      }
      const isDerived = usesLogicalOrderflowTimeMap(chartTypeRef.current);
      const upperId = identity.trim().toUpperCase();
      const upperSym = tab.symbol.trim().toUpperCase();
      const isDuka = upperId.startsWith('EXNESS:') && upperSym !== 'BTCUSD' && upperSym !== 'ETHUSD';
      const pageSize = historicalDataManager.computeRecommendedOlderPageSize(logicalRange, {
        isDukascopy: isDuka,
        isDerived,
      });

      loadingOlderRef.current = true;
      void historicalDataManager
        .loadOlderPage({
          instrumentId: tab.instrumentId,
          symbol: tab.symbol,
          timeframe: tab.timeframe,
          visibleRange: logicalRange,
          pageSize,
          ...(isDerived ? { maxActiveCandles: 35_000 } : {}),
        })
        .then((res) => {
          if (
            !isMounted ||
            useAppStore.getState().isReplayActive ||
            !res ||
            (res.addedCount === 0 && res.evictedCount === 0)
          ) {
            return;
          }
          renderSlotData(res.candles, false);
        })
        .catch(() => {})
        .finally(() => {
          loadingOlderRef.current = false;
        });
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onSecondaryRangeChange);

    // Geometry-gated after-paint hook so synced drawings align immediately after initial
    // paint, price-axis drag, or resize — with zero React re-renders when geometry is unchanged!
    let lastOverlayGeoSig = '';
    const chartEl =
      typeof chart.chartElement === 'function'
        ? (chart.chartElement() as (HTMLElement & { __ivAfterPaint?: () => void }) | null)
        : null;
    const prevSlotAfterPaint = chartEl?.__ivAfterPaint;
    const onSlotAfterPaint = () => {
      if (prevSlotAfterPaint) prevSlotAfterPaint();
      if (!isMounted || !hasMatchingDrawingsRef.current) return;
      const len = renderedTimeSecsRef.current.length;
      if (len === 0) return;
      let paneW = 0;
      let paneH = 0;
      try {
        const p0 = chart.paneSize(0);
        if (p0) {
          paneW = Math.round(p0.width);
          paneH = Math.round(p0.height);
        }
      } catch {
        // fallback below
      }
      const activeS = chartTypeRef.current === 'line' ? lineSeries : series;
      const tsApi = chart.timeScale();
      const x0 = tsApi.logicalToCoordinate(0 as never);
      const xLast = tsApi.logicalToCoordinate((len - 1) as never);
      const refBar = candlesCacheRef.current[candlesCacheRef.current.length - 1];
      const yHi = refBar ? activeS.priceToCoordinate(refBar.high) : null;
      const yLo = refBar ? activeS.priceToCoordinate(refBar.low) : null;
      const sig = `${paneW}|${paneH}|${x0 !== null ? x0.toFixed(1) : 'n'}|${xLast !== null ? xLast.toFixed(1) : 'n'}|${yHi !== null ? yHi.toFixed(1) : 'n'}|${yLo !== null ? yLo.toFixed(1) : 'n'}`;
      if (sig !== lastOverlayGeoSig) {
        lastOverlayGeoSig = sig;
        if (!overlaySyncRaf) {
          if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            overlaySyncRaf = window.requestAnimationFrame(() => {
              overlaySyncRaf = 0;
              if (isMounted) setOverlayTick((t) => (t + 1) % 1_000_000);
            });
          } else {
            setOverlayTick((t) => (t + 1) % 1_000_000);
          }
        }
      }
    };
    if (chartEl) {
      chartEl.__ivAfterPaint = onSlotAfterPaint;
    }

    // Resize observer with rAF coalescing
    let ro: ResizeObserver | null = null;
    let resizeRaf = 0;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const last = entries[entries.length - 1];
        if (!last) return;
        const { width, height } = last.contentRect;
        if (width > 0 && height > 0) {
          if (resizeRaf) cancelAnimationFrame(resizeRaf);
          resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0;
            if (isMounted) {
              chart.applyOptions({ width, height });
              if (hasMatchingDrawingsRef.current) {
                setOverlayTick((t) => (t + 1) % 1_000_000);
              }
            }
          });
        }
      });
      ro.observe(el);
    }

    return () => {
      isMounted = false;
      loadingOlderRef.current = false;
      initialLoadSettledRef.current = false;
      renderedCountRef.current = 0;
      renderedTimeSecsRef.current = [];
      renkoTimeMapRef.current = new Map();
      candlesCacheRef.current = [];
      replayFullCandlesRef.current = [];
      wasReplayActiveRef.current = false;
      lastReplayBackfillCutoffRef.current = null;
      rendererFrameCapController.unregisterChartPanel(panelKey);
      if (overlaySyncRaf) cancelAnimationFrame(overlaySyncRaf);
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      if (ro) ro.disconnect();
      if (chartEl && chartEl.__ivAfterPaint === onSlotAfterPaint) {
        if (prevSlotAfterPaint) {
          chartEl.__ivAfterPaint = prevSlotAfterPaint;
        } else {
          delete chartEl.__ivAfterPaint;
        }
      }
      multiChartSyncBus.clear(tab.id);
      unsubscribeSyncBus();
      chart.unsubscribeCrosshairMove(onSecondaryCrosshairMove);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onSecondaryRangeChange);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      lineSeriesRef.current = null;
    };
  }, [tab.instrumentId, tab.symbol, tab.timeframe, tab.id]);

  // Re-render secondary slot series cleanly when chartSettings, resolved exchange timezone, or tab.chartType updates
  useEffect(() => {
    const chart = chartRef.current;
    if (chart) {
      const exchangeTz = slotExchangeIana;
      chart.applyOptions({
        localization: {
          timeFormatter: (time: Time): string => {
            const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
              ? renkoTimeMapRef.current
              : undefined;
            return formatCrosshairAxisTime(time, logicalMap, chartSettings.timezone, false, exchangeTz);
          },
        },
        timeScale: {
          tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
            const logicalMap = usesLogicalOrderflowTimeMap(chartTypeRef.current)
              ? renkoTimeMapRef.current
              : undefined;
            return formatBottomAxisTick(time, tickMarkType, logicalMap, {
              timezone: chartSettings.timezone,
              exchangeTimezone: exchangeTz,
              showDateLabels: chartSettings.showDateLabels,
              showTimeLabels: chartSettings.showTimeLabels,
            });
          },
        },
      });
    }
    if (candlesCacheRef.current.length > 0) {
      renderSlotData(candlesCacheRef.current, false);
    }
  }, [chartSettings, slotExchangeIana, tab.chartType, tab.instrumentId, tab.symbol, renderSlotData]);

  // Separate non-exclusive stream lease so backend reconnects re-subscribe without destroying the chart canvas
  useEffect(() => {
    if (!window.insiderview?.stream) return;
    const ownerId = `chart-slot:${tab.id}`;
    const streamTf: Timeframe = isTickTimeframe(tab.timeframe) ? '1m' : tab.timeframe;
    void backendClient
      .subscribeStream({
        instrumentId: tab.instrumentId,
        symbol: tab.symbol,
        timeframe: streamTf,
        exclusiveView: false,
        autoBackfill: false,
        ownerId,
        streamType: 'BARS',
        reason: 'secondary_chart_slot',
      })
      .catch(() => {});

    return () => {
      void backendClient
        .unsubscribeStream({
          instrumentId: tab.instrumentId || tab.symbol,
          timeframe: streamTf,
          ownerId,
        })
        .catch(() => {});
    };
  }, [tab.instrumentId, tab.symbol, tab.timeframe, tab.id, connectionState]);

  // Apply theme palette & price-scale mode changes without tearing down chart controllers or streams
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const effectiveMode = tab.priceScaleMode ?? (chartSettings.logScale ? 'logarithmic' : chartSettings.priceScaleMode);
    const tvScaleMode =
      effectiveMode === 'logarithmic'
        ? PriceScaleMode.Logarithmic
        : effectiveMode === 'percentage'
          ? PriceScaleMode.Percentage
          : effectiveMode === 'indexed100'
            ? PriceScaleMode.IndexedTo100
            : PriceScaleMode.Normal;
    chart.applyOptions({
      layout: {
        background: { color: slotBgColor },
        textColor: isDark ? '#989CA6' : '#131722',
      },
      grid: {
        vertLines: { color: slotGridColor },
        horzLines: { color: slotGridColor },
      },
      timeScale: {
        borderColor: slotBorderColor,
        secondsVisible: isSecondsTimeframe(tab.timeframe) || isTickTimeframe(tab.timeframe),
      },
      rightPriceScale: {
        borderColor: slotBorderColor,
        mode: tvScaleMode,
        ...(typeof tab.autoScale === 'boolean' ? { autoScale: tab.autoScale } : {}),
      },
    });
    seriesRef.current?.applyOptions({
      upColor: slotThemeCandles.bullishColor || '#089981',
      downColor: slotThemeCandles.bearishColor || '#F23645',
      borderUpColor: slotThemeCandles.bullishBorderColor || slotThemeCandles.bullishColor || '#089981',
      borderDownColor: slotThemeCandles.bearishBorderColor || slotThemeCandles.bearishColor || '#F23645',
      wickUpColor: slotThemeCandles.bullishWickColor || slotThemeCandles.bullishColor || '#089981',
      wickDownColor: slotThemeCandles.bearishWickColor || slotThemeCandles.bearishColor || '#F23645',
      ...(slotThemeCandles.pricePillColor ? { priceLineColor: slotThemeCandles.pricePillColor } : {}),
    });
    if (hasMatchingDrawingsRef.current) {
      setOverlayTick((t) => (t + 1) % 1_000_000);
    }
  }, [
    appTheme,
    isDark,
    slotBgColor,
    slotGridColor,
    slotBorderColor,
    chartReadyVersion,
    chartSettings.priceScaleMode,
    chartSettings.logScale,
    chartSettings.bullishColor,
    chartSettings.bearishColor,
    chartSettings.bullishBorderColor,
    chartSettings.bearishBorderColor,
    chartSettings.bullishWickColor,
    chartSettings.bearishWickColor,
    tab.priceScaleMode,
    tab.autoScale,
    tab.timeframe,
  ]);

  // Live WebSocket streaming listener (throttled state header updates on secondary panels)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.insiderview?.stream?.onEvent) return;
    const panelKey = `secondary-slot-${tab.id}`;
    let cancelled = false;
    let pendingCandle: CanonicalCandle | null = null;
    let pendingCompletedCandle: CanonicalCandle | null = null;
    let lastDirectTradeMs = 0;
    let lastQuoteTickPrice = 0;

    const scheduleSecondaryLiveBar = (
      bar: CanonicalCandle,
      completedBar?: CanonicalCandle,
    ) => {
      pendingCandle = bar;
      if (completedBar && isValidCanonicalCandle(completedBar)) {
        pendingCompletedCandle = completedBar;
      }
      rendererFrameCapController.scheduleChartOverlay(panelKey, 'series-live', () => {
        if (cancelled || useAppStore.getState().isReplayActive) return;
        const c = pendingCandle;
        const completed = pendingCompletedCandle;
        pendingCompletedCandle = null;
        if (!c || !seriesRef.current) return;
        setHasLiveTick(true);
        if (!initialLoadSettledRef.current && candlesCacheRef.current.length === 0) {
          setLastPrice(c.close);
          setLatestCandle(c);
          return;
        }
        const ct = chartTypeRef.current;
        const cache = candlesCacheRef.current;
        const upsertCacheBar = (item: CanonicalCandle) => {
          const barSec = Math.floor(item.openTimeMs / 1000);
          for (let i = cache.length - 1; i >= Math.max(0, cache.length - 8); i--) {
            const itemSec = Math.floor(cache[i].openTimeMs / 1000);
            if (itemSec === barSec) {
              cache[i] = item;
              return;
            }
            if (itemSec < barSec) {
              if (i === cache.length - 1) cache.push(item);
              else cache.splice(i + 1, 0, item);
              return;
            }
          }
          if (cache.length === 0 || Math.floor(cache[cache.length - 1].openTimeMs / 1000) < barSec) {
            cache.push(item);
          }
        };
        if (completed) {
          upsertCacheBar(completed);
        }
        upsertCacheBar(c);
        if (
          usesLogicalOrderflowTimeMap(ct) ||
          ct === 'heikin-ashi' ||
          ct === 'hollow-candles' ||
          ct === 'volume-candles'
        ) {
          renderSlotData(cache, false);
          return;
        }
        const pushBarToSeries = (item: CanonicalCandle) => {
          const barSec = Math.floor(item.openTimeMs / 1000);
          const lastRenderedSec =
            renderedTimeSecsRef.current.length > 0
              ? renderedTimeSecsRef.current[renderedTimeSecsRef.current.length - 1]
              : undefined;
          if (lastRenderedSec !== undefined && barSec < lastRenderedSec) {
            return;
          }
          const t = barSec as Time;
          if (ct === 'line') {
            lineSeriesRef.current?.update({ time: t, value: item.close });
          } else {
            seriesRef.current?.update({
              time: t,
              open: item.open,
              high: item.high,
              low: item.low,
              close: item.close,
            });
          }
          if (lastRenderedSec === undefined || barSec > lastRenderedSec) {
            renderedTimeSecsRef.current.push(barSec);
            renderedCountRef.current = renderedTimeSecsRef.current.length;
          }
        };
        if (completed) {
          pushBarToSeries(completed);
        }
        pushBarToSeries(c);
        setLastPrice(c.close);
        setLatestCandle(c);
      });
    };

    const matchesSecondaryInstrument = (rawInstId: unknown, rawSym: unknown): boolean => {
      const targetId = tab.instrumentId || tab.symbol;
      const pId = String(rawInstId || rawSym || '');
      if (pId && isSameInstrumentId(pId, targetId)) return true;
      const normTargetSym = tab.symbol.trim().toUpperCase().replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
      const normPayloadSym = String(rawSym || '').trim().toUpperCase().replace(/^(?:NSE|BSE):/i, '').replace(/[-_/]/g, '');
      return !rawInstId && normPayloadSym !== '' && normPayloadSym === normTargetSym;
    };

    const pushSecondaryTick = (
      price: number,
      qty: number,
      timestampMs: number,
      side: 'BUY' | 'SELL' | 'UNKNOWN',
    ) => {
      if (!isTickTimeframe(tab.timeframe) || !Number.isFinite(price) || price <= 0 || !seriesRef.current) {
        return;
      }
      const targetId = tab.instrumentId || tab.symbol;
      const tickRes = tickAggregator.processTick(
        targetId,
        tab.timeframe,
        { price, quantity: qty, timestampMs, side },
        { symbol: tab.symbol, instrumentId: targetId },
      );
      if (!tickRes) return;
      scheduleSecondaryLiveBar(
        { ...tickRes.updatedCandle, instrumentId: targetId },
        tickRes.completedCandle ? { ...tickRes.completedCandle, instrumentId: targetId } : undefined,
      );
    };

    const unsubscribe = window.insiderview.stream.onEvent((event) => {
      // Never inject live future ticks into secondary panes during Bar Replay
      if (cancelled || useAppStore.getState().isReplayActive) return;

      if (event.type === 'live_trade_update' && event.payload && isTickTimeframe(tab.timeframe)) {
        const p = event.payload as Record<string, unknown>;
        if (matchesSecondaryInstrument(p.instrumentId, p.symbol)) {
          const price = Number(p.price ?? p.p);
          const qty = Number(p.qty ?? p.quantity ?? p.q ?? 1);
          const ts = Number(p.timestampMs ?? p.ts ?? Date.now());
          const rawSide = String(p.side || '').toUpperCase();
          const side: 'BUY' | 'SELL' | 'UNKNOWN' =
            rawSide === 'BUY' || rawSide === 'SELL' ? rawSide : 'UNKNOWN';
          if (Number.isFinite(price) && price > 0) {
            lastDirectTradeMs = Date.now();
            pushSecondaryTick(
              price,
              Number.isFinite(qty) && qty > 0 ? qty : 1,
              Number.isFinite(ts) && ts > 0 ? ts : Date.now(),
              side,
            );
          }
        }
        return;
      }

      if (event.type === 'live_quote_update' && event.payload && isTickTimeframe(tab.timeframe)) {
        const p = event.payload as Record<string, unknown>;
        if (
          Date.now() - lastDirectTradeMs > 2_000 &&
          matchesSecondaryInstrument(p.instrumentId, p.symbol)
        ) {
          const price = Number(p.lastPrice ?? p.ltp ?? p.mid ?? p.price);
          const ts = Number(p.timestampMs ?? p.updatedAtMs ?? Date.now());
          if (Number.isFinite(price) && price > 0 && price !== lastQuoteTickPrice) {
            lastQuoteTickPrice = price;
            pushSecondaryTick(price, 1, Number.isFinite(ts) && ts > 0 ? ts : Date.now(), 'UNKNOWN');
          }
        }
        return;
      }

      if (event.type === 'live_candle_update' && event.payload) {
        const payload = event.payload as unknown as {
          instrumentId?: string;
          symbol?: string;
          timeframe?: string;
          candle?: CanonicalCandle;
          completedCandle?: CanonicalCandle;
        };
        const targetId = tab.instrumentId || tab.symbol;
        const matchesInstrument = matchesSecondaryInstrument(payload.instrumentId, payload.symbol);
        if (
          matchesInstrument &&
          isSameTimeframe(payload.timeframe, tab.timeframe) &&
          payload.candle &&
          seriesRef.current
        ) {
          const seriesWin = historicalDataManager.peekSeriesWindow(targetId, tab.timeframe);
          let prevMatching: CanonicalCandle | undefined;
          if (seriesWin?.liveCandle && seriesWin.liveCandle.openTimeMs === payload.candle.openTimeMs) {
            prevMatching = seriesWin.liveCandle;
          } else if (seriesWin && seriesWin.candles.length > 0) {
            // O(1) tail-backward scan instead of scanning 35,000 bars from index 0
            for (let i = seriesWin.candles.length - 1; i >= Math.max(0, seriesWin.candles.length - 6); i--) {
              if (seriesWin.candles[i].openTimeMs === payload.candle.openTimeMs) {
                prevMatching = seriesWin.candles[i];
                break;
              }
            }
          }
          scheduleSecondaryLiveBar(
            mergeCandlePreservingRange(prevMatching, payload.candle),
            payload.completedCandle,
          );
        }
      } else if (event.type === 'candles_reconciled' && event.payload) {
        const payload = event.payload as unknown as {
          instrumentId?: string;
          symbol?: string;
          timeframe?: string;
          candles?: CanonicalCandle[];
        };
        const targetId = tab.instrumentId || tab.symbol;
        const pId = payload.instrumentId || payload.symbol || '';
        const matchesInstrument =
          (pId && isSameInstrumentId(pId, targetId)) ||
          (!payload.instrumentId && payload.symbol === tab.symbol);
        if (
          matchesInstrument &&
          isSameTimeframe(payload.timeframe, tab.timeframe) &&
          Array.isArray(payload.candles) &&
          payload.candles.length > 0 &&
          seriesRef.current
        ) {
          const rec = historicalDataManager.reconcileCandles(targetId, tab.timeframe, payload.candles);
          const existingBars = candlesCacheRef.current;
          let mergedList: CanonicalCandle[];
          if (rec.candles && rec.candles.length >= existingBars.length) {
            mergedList = rec.candles;
          } else if (existingBars.length > 0) {
            // Merge reconciled tail bars into existing slot history by openTimeMs — NEVER wipe full history with a small gap-heal tail!
            const byTime = new Map<number, CanonicalCandle>();
            for (const bar of existingBars) {
              byTime.set(bar.openTimeMs, bar);
            }
            for (const bar of payload.candles) {
              if (isValidCanonicalCandle(bar)) {
                byTime.set(bar.openTimeMs, bar);
              }
            }
            mergedList = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
          } else {
            mergedList = rec.candles && rec.candles.length > 0 ? rec.candles : payload.candles;
          }
          const shouldFit = renderedCountRef.current < 5 && mergedList.length >= 5;
          renderSlotData(mergedList, shouldFit);
        }
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [tab.instrumentId, tab.symbol, tab.timeframe, tab.id]);

  // Synchronized Multi-Chart Bar Replay: strictly cut/step every secondary pane to the active
  // replay timestamp (with zero future-leak HTF synthesis & auto historical backfill on deep jumps),
  // and restore full live history immediately when exiting Replay.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    if (!isReplayActive) {
      if (wasReplayActiveRef.current) {
        wasReplayActiveRef.current = false;
        lastReplayBackfillCutoffRef.current = null;
        const targetId = tab.instrumentId || tab.symbol;
        const warm = historicalDataManager.peekSeriesWindow(targetId, tab.timeframe)?.candles ?? [];
        const baseFull = replayFullCandlesRef.current;
        const byTime = new Map<number, CanonicalCandle>();
        for (const bar of baseFull) byTime.set(bar.openTimeMs, bar);
        for (const bar of warm) byTime.set(bar.openTimeMs, bar);
        const restored = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        replayFullCandlesRef.current = [];
        if (restored.length > 0) {
          renderSlotData(restored, true);
        }
        // Pull latest live bars formed during Replay so every secondary pane lands on exact live current price
        let cancelledExitRefresh = false;
        void historicalDataManager
          .loadInitialWindow({
            instrumentId: tab.instrumentId,
            symbol: tab.symbol,
            timeframe: tab.timeframe,
            limit: rendererFrameCapController.getProfileBudgets().secondarySlotLimit,
            bypassCache: true,
            staleWhileRevalidate: false,
          })
          .then((res) => {
            if (cancelledExitRefresh || useAppStore.getState().isReplayActive) return;
            if (res?.candles && res.candles.length > 0) {
              renderSlotData(res.candles, true);
            }
          })
          .catch(() => {});
        return () => {
          cancelledExitRefresh = true;
        };
      }
      return;
    }

    // Entering Replay: snapshot full pre-replay candles once so Exit Replay restores cleanly
    if (!wasReplayActiveRef.current) {
      wasReplayActiveRef.current = true;
      const targetId = tab.instrumentId || tab.symbol;
      const warm = historicalDataManager.peekSeriesWindow(targetId, tab.timeframe)?.candles ?? [];
      const seed = candlesCacheRef.current.length >= warm.length ? candlesCacheRef.current : warm;
      if (seed.length > 0) {
        replayFullCandlesRef.current = seed.slice();
      }
    } else if (replayFullCandlesRef.current.length === 0 && candlesCacheRef.current.length > 0) {
      replayFullCandlesRef.current = candlesCacheRef.current.slice();
    }

    if (isReplaySelecting || replayCutoffMs === null || replayCutoffMs <= 0) {
      return;
    }

    const full = replayFullCandlesRef.current;
    const sliced = buildLeakFreeReplaySlice(full, replayCutoffMs);
    const prevCount = renderedCountRef.current;
    if (sliced.length > 0) {
      // Keep the secondary chart pinned in place when the replay cut bar is already visible on screen;
      // only fit/re-frame if the pane had no candles yet or the cut bar is off-screen.
      const curRange = chartRef.current?.timeScale().getVisibleLogicalRange() ?? null;
      const cutIdx = sliced.length - 1;
      const isCutAlreadyVisible =
        prevCount > 0 &&
        curRange !== null &&
        Number.isFinite(curRange.from) &&
        Number.isFinite(curRange.to) &&
        cutIdx >= curRange.from + 1 &&
        cutIdx <= curRange.to - 1;
      const shouldFitViewport = prevCount === 0 || (sliced.length < prevCount && !isCutAlreadyVisible);
      renderSlotData(sliced, shouldFitViewport);
    } else {
      candlesCacheRef.current = [];
      renderedTimeSecsRef.current = [];
      renderedCountRef.current = 0;
      seriesRef.current?.setData([]);
      lineSeriesRef.current?.setData([]);
      setLastPrice(null);
      setLatestCandle(null);
    }

    // If the user jumped further back than this lower-TF pane's currently loaded history, backfill historical
    // bars ending right at replayCutoffMs so the secondary pane stays populated with real candles.
    if (
      sliced.length < 25 &&
      lastReplayBackfillCutoffRef.current !== replayCutoffMs &&
      typeof backendClient.fetchCandles === 'function'
    ) {
      lastReplayBackfillCutoffRef.current = replayCutoffMs;
      let cancelled = false;
      void backendClient
        .fetchCandles({
          instrumentId: tab.instrumentId,
          symbol: tab.symbol,
          timeframe: tab.timeframe,
          endTimeMs: replayCutoffMs + 1,
          limit: 300,
        })
        .then((resp) => {
          if (cancelled || !useAppStore.getState().isReplayActive) return;
          if (!resp?.candles || resp.candles.length === 0) return;
          const byTime = new Map<number, CanonicalCandle>();
          for (const bar of replayFullCandlesRef.current) byTime.set(bar.openTimeMs, bar);
          for (const bar of resp.candles) {
            if (isValidCanonicalCandle(bar)) byTime.set(bar.openTimeMs, bar);
          }
          const mergedFull = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
          replayFullCandlesRef.current = mergedFull;
          const reSliced = buildLeakFreeReplaySlice(mergedFull, replayCutoffMs);
          if (reSliced.length > 0) {
            renderSlotData(reSliced, true);
          }
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
  }, [
    isReplayActive,
    isReplaySelecting,
    replayCutoffMs,
    replayStepKey,
    chartReadyVersion,
    tab.instrumentId,
    tab.symbol,
    tab.timeframe,
    renderSlotData,
    buildLeakFreeReplaySlice,
  ]);

  const handleTimeframeChange = useCallback(
    (e: React.MouseEvent, tf: Timeframe) => {
      e.stopPropagation();
      const st = useAppStore.getState();
      if (st.multiChartSync.timeframe) {
        st.setActiveTimeframe(tf);
      } else {
        useAppStore.setState((prev) => {
          const updatedTabs = prev.chartTabs.map((t) =>
            t.id === tab.id ? { ...t, timeframe: tf, title: `${t.symbol} · ${tf}` } : t,
          );
          persistChartTabs(updatedTabs, prev.activeTabId);
          return { chartTabs: updatedTabs };
        });
      }
    },
    [tab.id],
  );

  return (
    <div
      data-testid={`multi-chart-slot-${slotIndex}`}
      data-slot-active={isActive ? 'true' : 'false'}
      onClick={handleSelectSlot}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        border: 'none',
        borderRadius: 0,
        background: slotBgColor,
        cursor: 'pointer',
        boxSizing: 'border-box',
      }}
    >
      {/* Slot Mini Header Bar */}
      <div
        data-testid={`slot-header-${slotIndex}`}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '4px 8px',
          background: slotHeaderBg,
          borderBottom: isDark ? '1px solid rgba(255, 255, 255, 0.06)' : '1px solid #E0E3EB',
          fontSize: '11px',
          height: '28px',
          boxSizing: 'border-box',
          zIndex: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span
            data-testid={`slot-badge-${slotIndex}`}
            style={{
              padding: '1px 5px',
              borderRadius: '3px',
              background: isActive
                ? 'var(--accent-primary, #2962FF)'
                : isDark
                  ? 'rgba(255, 255, 255, 0.12)'
                  : '#e2e8f0',
              color: isActive ? '#FFFFFF' : isDark ? '#FFFFFF' : '#1e293b',
              fontWeight: 600,
              fontSize: '10px',
              letterSpacing: '0.3px',
            }}
          >
            #{slotIndex + 1}{isActive ? ' ACTIVE' : ''}
          </span>
          <span style={{ fontWeight: 600, color: isDark ? '#D1D4DC' : '#0f172a' }}>
            {tab.symbol}
          </span>
          <span style={{ color: isDark ? '#787B86' : '#475569', fontSize: '10px' }}>
            {tab.timeframe}
          </span>
          {typeof lastPrice === 'number' && Number.isFinite(lastPrice) && (
            <span
              data-testid={`slot-price-${slotIndex}`}
              style={{
                color:
                  latestCandle && latestCandle.close < latestCandle.open
                    ? chartSettings.bearishColor || '#F23645'
                    : chartSettings.bullishColor || (isDark ? '#089981' : '#047857'),
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
                marginLeft: 4,
              }}
            >
              {pricePrefix}{lastPrice.toFixed(slotPrecision)}
            </span>
          )}
          {(() => {
            const slotMarketOpen = isMarketSessionOpen({
              symbol: tab.symbol,
              provider: slotInstrument?.dataProvider ?? '',
              instrumentId: tab.instrumentId || '',
              assetCategory: slotInstrument?.assetCategory,
            });
            const isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
            const liveKind = isReplayActive
              ? 'REPLAY'
              : !slotMarketOpen
                ? 'CLOSED'
                : isOnline &&
                    (hasLiveTick ||
                      connectionState === 'CONNECTED' ||
                      streamState === 'CONNECTED')
                  ? 'LIVE'
                  : connectionState === 'STARTING' ||
                      streamState === 'RECONNECTING' ||
                      streamState === 'CONNECTING'
                    ? 'SYNC'
                    : 'OFFLINE';
            const dotColor =
              liveKind === 'LIVE'
                ? '#089981'
                : liveKind === 'REPLAY'
                  ? '#2962FF'
                  : liveKind === 'SYNC'
                    ? '#F59E0B'
                    : liveKind === 'CLOSED'
                      ? '#94A3B8'
                      : '#F23645';
            const textColor =
              liveKind === 'LIVE'
                ? isDark
                  ? '#10B981'
                  : '#047857'
                : liveKind === 'REPLAY'
                  ? '#60A5FA'
                  : liveKind === 'SYNC'
                    ? '#F59E0B'
                    : isDark
                      ? '#94A3B8'
                      : '#64748B';
            return (
              <span
                data-testid={`slot-live-badge-${slotIndex}`}
                data-live-state={liveKind}
                title={
                  liveKind === 'LIVE'
                    ? `${tab.symbol} ${tab.timeframe} streaming live`
                    : liveKind === 'CLOSED'
                      ? `${tab.symbol} market is currently closed`
                      : liveKind === 'REPLAY'
                        ? 'Bar Replay active'
                        : `Feed status: ${liveKind}`
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  marginLeft: '4px',
                  padding: '1px 5px',
                  borderRadius: '3px',
                  background:
                    liveKind === 'LIVE'
                      ? 'rgba(8, 153, 129, 0.14)'
                      : liveKind === 'REPLAY'
                        ? 'rgba(41, 98, 255, 0.14)'
                        : 'rgba(148, 163, 184, 0.12)',
                  color: textColor,
                  fontSize: '9px',
                  fontWeight: 700,
                  letterSpacing: '0.35px',
                  whiteSpace: 'nowrap',
                }}
              >
                <span
                  className={liveKind === 'LIVE' ? 'secondary-slot-live-dot' : undefined}
                  style={{
                    width: '5px',
                    height: '5px',
                    borderRadius: '50%',
                    backgroundColor: dotColor,
                    display: 'inline-block',
                    flexShrink: 0,
                  }}
                />
                {liveKind}
              </span>
            );
          })()}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          {QUICK_TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={(e) => handleTimeframeChange(e, tf)}
              style={{
                background:
                  tab.timeframe === tf
                    ? 'var(--accent-primary-muted, rgba(41, 98, 255, 0.16))'
                    : 'transparent',
                border:
                  tab.timeframe === tf
                    ? '1px solid var(--accent-primary, #2962FF)'
                    : 'none',
                color:
                  tab.timeframe === tf
                    ? 'var(--accent-primary, #2962FF)'
                    : isDark
                      ? '#787B86'
                      : '#475569',
                borderRadius: '3px',
                padding: '1px 4px',
                fontSize: '10px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {tf}
            </button>
          ))}

          {hasMaximizeHandler && (
            <button
              type="button"
              title="Maximize this chart (1x)"
              onClick={(e) => {
                e.stopPropagation();
                handleMaximizeSlot();
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: isDark ? '#787B86' : '#475569',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                padding: '2px',
                marginLeft: '4px',
              }}
            >
              <Maximize2 size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Chart Canvas Host */}
      <div
        ref={containerRef}
        onDoubleClick={(e) => {
          const chart = chartRef.current;
          const host = containerRef.current;
          if (!chart || !host) return;
          const rect = host.getBoundingClientRect();
          const relX = e.clientX - rect.left;
          const relY = e.clientY - rect.top;
          // Ignore double-clicks on right price scale or bottom time axis
          if (relX > rect.width - 56 || relY > rect.height - 26) return;
          const store = useAppStore.getState();
          store.setActiveChartTab(tab.id);
          const ct = tab.chartType;
          if (
            ct === 'renko' ||
            ct === 'line-break' ||
            ct === 'range-bars' ||
            ct === 'point-and-figure'
          ) {
            store.setSettingsModalOpen(true, ct);
          } else {
            store.setSettingsModalOpen(true, 'symbol');
          }
        }}
        style={{
          flex: 1,
          width: '100%',
          height: 'calc(100% - 28px)',
          position: 'relative',
        }}
      >
        <SecondarySlotCountdownBadge
          chartRef={chartRef}
          seriesRef={seriesRef}
          lineSeriesRef={lineSeriesRef}
          containerRef={containerRef}
          latestCandle={latestCandle}
          symbol={tab.symbol}
          instrumentId={tab.instrumentId || tab.symbol}
          timeframe={tab.timeframe}
          chartType={tab.chartType || 'candlestick'}
          assetCategory={slotInstrument?.assetCategory}
          dataProvider={slotInstrument?.dataProvider}
          bullishColor={slotThemeCandles.bullishColor || '#089981'}
          bearishColor={slotThemeCandles.bearishColor || '#F23645'}
          slotIndex={slotIndex}
          chartReadyVersion={chartReadyVersion}
        />

        {/* Lightweight synced read-only drawings overlay (clipped strictly to plot area) */}
        {matchingDrawings.length > 0 && (() => {
          void overlayTick;
          const chart = chartRef.current;
          const ct = tab.chartType || 'candlestick';
          const activeS = ct === 'line' ? lineSeriesRef.current : seriesRef.current;
          if (!chart || !activeS) return null;
          const matching = matchingDrawings;
          const timeSecs = renderedTimeSecsRef.current;
          if (timeSecs.length === 0) return null;
          const ts = chart.timeScale();

          // Resolve exact plot area bounds so drawings NEVER bleed over the right price axis or bottom time axis
          let plotW = 0;
          let plotH = 0;
          try {
            const p0 = chart.paneSize(0);
            if (p0 && p0.width > 0 && p0.height > 0) {
              plotW = p0.width;
              plotH = p0.height;
            }
          } catch {
            // fallback below
          }
          if (plotW <= 0) {
            const tsW = ts.width();
            const hostW = containerRef.current?.clientWidth || 400;
            plotW = tsW > 0 ? tsW : Math.max(80, hostW - 62);
          }
          if (plotH <= 0) {
            const hostH = containerRef.current?.clientHeight || 300;
            plotH = Math.max(60, hostH - 26);
          }

          const fallbackStepSec =
            getNominalTimeframeDurationSec(tab.timeframe) ??
            (timeSecs.length >= 2 ? Math.max(1, timeSecs[timeSecs.length - 1] - timeSecs[timeSecs.length - 2]) : 60);

          // Full interpolation + past/future right-offset extrapolation matching CandlestickChartController
          const resolveX = (tSec: number): number | null => {
            if (!Number.isFinite(tSec)) return null;
            const isLogicalMap = usesLogicalOrderflowTimeMap(ct) && renkoTimeMapRef.current.size > 0;
            if (!isLogicalMap) {
              const direct = ts.timeToCoordinate(tSec as Time);
              if (direct !== null && Number.isFinite(direct)) return direct;
            }
            const len = timeSecs.length;
            const lastIdx = len - 1;
            if (isLogicalMap) {
              const getBrickSec = (idx: number): number => {
                const mapped = renkoTimeMapRef.current.get(timeSecs[idx]);
                return mapped !== undefined ? normalizeLogicalMapSec(mapped) : timeSecs[idx];
              };
              const firstSec = getBrickSec(0);
              const lastSec = getBrickSec(lastIdx);
              const avgStep =
                lastIdx > 0 ? Math.max(fallbackStepSec, (lastSec - firstSec) / lastIdx) : fallbackStepSec;
              if (tSec <= firstSec) {
                const x = ts.logicalToCoordinate(((tSec - firstSec) / Math.max(1, avgStep)) as never);
                return x !== null && Number.isFinite(x) ? x : null;
              }
              if (tSec >= lastSec) {
                const barOff = Math.min(200, (tSec - lastSec) / Math.max(1, avgStep));
                const x = ts.logicalToCoordinate((lastIdx + barOff) as never);
                return x !== null && Number.isFinite(x) ? x : null;
              }
              let lo = 1;
              let hi = lastIdx;
              while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (getBrickSec(mid) < tSec) lo = mid + 1;
                else hi = mid;
              }
              const tRight = getBrickSec(lo);
              const logical =
                tRight === tSec
                  ? lo
                  : lo - 1 + (tSec - getBrickSec(lo - 1)) / Math.max(1, tRight - getBrickSec(lo - 1));
              const x = ts.logicalToCoordinate(logical as never);
              return x !== null && Number.isFinite(x) ? x : null;
            }

            if (tSec <= timeSecs[0]) {
              const barOffset = computeTimeframeBarOffset(timeSecs[0], tSec, tab.timeframe, fallbackStepSec);
              const x = ts.logicalToCoordinate(barOffset as never);
              return x !== null && Number.isFinite(x) ? x : null;
            }
            if (tSec >= timeSecs[lastIdx]) {
              const barOffset = computeTimeframeBarOffset(timeSecs[lastIdx], tSec, tab.timeframe, fallbackStepSec);
              const x = ts.logicalToCoordinate((lastIdx + barOffset) as never);
              return x !== null && Number.isFinite(x) ? x : null;
            }
            let lo = 1;
            let hi = lastIdx;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (timeSecs[mid] < tSec) lo = mid + 1;
              else hi = mid;
            }
            const logical =
              timeSecs[lo] === tSec
                ? lo
                : lo - 1 + (tSec - timeSecs[lo - 1]) / Math.max(1, timeSecs[lo] - timeSecs[lo - 1]);
            const x = ts.logicalToCoordinate(logical as never);
            return x !== null && Number.isFinite(x) ? x : null;
          };

          const extendLineSegment = (
            x1: number,
            y1: number,
            x2: number,
            y2: number,
            extLeft: boolean,
            extRight: boolean,
          ): { ax1: number; ay1: number; ax2: number; ay2: number } => {
            let ax1 = x1;
            let ay1 = y1;
            let ax2 = x2;
            let ay2 = y2;
            const dx = x2 - x1;
            const dy = y2 - y1;
            if (Math.abs(dx) < 1e-6) {
              if (extLeft) ay1 = dy >= 0 ? 0 : plotH;
              if (extRight) ay2 = dy >= 0 ? plotH : 0;
              return { ax1, ay1, ax2, ay2 };
            }
            const slope = dy / dx;
            const yMinBound = -2000;
            const yMaxBound = plotH + 2000;
            const clampYEnd = (fromX: number, fromY: number, toX: number, toY: number) => {
              if (toY >= yMinBound && toY <= yMaxBound) return { x: toX, y: toY };
              const clampedY = toY < yMinBound ? yMinBound : yMaxBound;
              const spanY = toY - fromY;
              if (Math.abs(spanY) < 1e-6) return { x: toX, y: clampedY };
              return { x: fromX + (toX - fromX) * ((clampedY - fromY) / spanY), y: clampedY };
            };
            if (extRight) {
              const targetX = dx >= 0 ? plotW + 20 : -20;
              const c = clampYEnd(x1, y1, targetX, y1 + slope * (targetX - x1));
              ax2 = c.x;
              ay2 = c.y;
            }
            if (extLeft) {
              const targetX = dx >= 0 ? -20 : plotW + 20;
              const c = clampYEnd(x2, y2, targetX, y1 + slope * (targetX - x1));
              ax1 = c.x;
              ay1 = c.y;
            }
            return { ax1, ay1, ax2, ay2 };
          };

          return (
            <svg
              data-testid={`secondary-slot-drawings-${slotIndex}`}
              width={plotW}
              height={plotH}
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: `${plotW}px`,
                height: `${plotH}px`,
                pointerEvents: 'none',
                zIndex: 6,
                overflow: 'hidden',
              }}
            >
              {matching.map((d) => {
                const col = d.color || '#2962FF';
                const lw = Math.max(1, d.lineWidth || 1.5);
                const strokeOp = typeof d.opacity === 'number' ? Math.max(0.05, Math.min(1, d.opacity)) : 1;
                const dash =
                  d.lineStyle === 'dashed' ? '5 4' : d.lineStyle === 'dotted' ? '2 3' : undefined;

                if (d.tool === 'hline' || d.tool === 'hray') {
                  const y = activeS.priceToCoordinate(d.points[0].price);
                  if (y === null || !Number.isFinite(y)) return null;
                  const anchorX = resolveX(d.points[0].timeSec) ?? 0;
                  const xStart = d.tool === 'hray' && !d.extendLeft ? Math.max(-20, anchorX) : 0;
                  const xEnd = d.tool === 'hray' && d.extendRight === false && d.extendLeft ? Math.min(plotW + 20, anchorX) : plotW;
                  return (
                    <line
                      key={d.id}
                      x1={xStart}
                      x2={xEnd}
                      y1={y}
                      y2={y}
                      stroke={col}
                      strokeOpacity={strokeOp}
                      strokeWidth={lw}
                      strokeDasharray={dash}
                    />
                  );
                }

                if (d.tool === 'vline') {
                  const x = resolveX(d.points[0].timeSec);
                  if (x === null) return null;
                  return (
                    <line
                      key={d.id}
                      x1={x}
                      x2={x}
                      y1={0}
                      y2={plotH}
                      stroke={col}
                      strokeOpacity={strokeOp}
                      strokeWidth={lw}
                      strokeDasharray={dash}
                    />
                  );
                }

                if (d.tool === 'text') {
                  const x = resolveX(d.points[0].timeSec);
                  const y = activeS.priceToCoordinate(d.points[0].price);
                  if (x === null || y === null) return null;
                  return (
                    <text
                      key={d.id}
                      x={x}
                      y={y}
                      fill={d.textColor || col}
                      fontSize={Math.max(10, Math.min(18, d.fontSize || 12))}
                      fontWeight={d.fontBold ? 700 : 500}
                    >
                      {d.text || 'Text'}
                    </text>
                  );
                }

                if ((d.tool === 'brush' || d.tool === 'path') && d.points.length >= 2) {
                  const coords: string[] = [];
                  for (const pt of d.points) {
                    const px = resolveX(pt.timeSec);
                    const py = activeS.priceToCoordinate(pt.price);
                    if (px !== null && py !== null && Number.isFinite(px) && Number.isFinite(py)) {
                      coords.push(`${px.toFixed(1)},${py.toFixed(1)}`);
                    }
                  }
                  if (coords.length < 2) return null;
                  return (
                    <polyline
                      key={d.id}
                      points={coords.join(' ')}
                      fill="none"
                      stroke={col}
                      strokeOpacity={strokeOp}
                      strokeWidth={lw}
                      strokeDasharray={dash}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  );
                }

                if (d.points.length >= 2) {
                  const x1 = resolveX(d.points[0].timeSec);
                  const y1 = activeS.priceToCoordinate(d.points[0].price);
                  const x2 = resolveX(d.points[1].timeSec);
                  const y2 = activeS.priceToCoordinate(d.points[1].price);
                  if (x1 === null || y1 === null || x2 === null || y2 === null) return null;

                  if (d.tool === 'rectangle' || d.tool === 'measure' || d.tool === 'dateRange') {
                    const extAll = Boolean(d.extendAll);
                    const leftX = extAll || d.extendLeft ? 0 : Math.min(x1, x2);
                    const rightX = extAll || d.extendRight ? plotW : Math.max(x1, x2);
                    const topY = d.extendTop ? 0 : Math.min(y1, y2);
                    const botY = d.extendBottom ? plotH : Math.max(y1, y2);
                    const rectW = Math.max(1, rightX - leftX);
                    const rectH = Math.max(1, botY - topY);
                    const fillCol = d.fillColor || col;
                    const fillOp =
                      d.showFill === false
                        ? 0
                        : typeof d.fillOpacity === 'number'
                          ? Math.max(0, Math.min(1, d.fillOpacity))
                          : 0.16;
                    const midY = (topY + botY) / 2;
                    return (
                      <g key={d.id}>
                        <rect
                          x={leftX}
                          y={topY}
                          width={rectW}
                          height={rectH}
                          fill={fillCol}
                          fillOpacity={fillOp}
                          stroke={col}
                          strokeOpacity={strokeOp}
                          strokeWidth={lw}
                          strokeDasharray={dash}
                        />
                        {d.showMiddleLine && (
                          <line
                            x1={leftX}
                            x2={leftX + rectW}
                            y1={midY}
                            y2={midY}
                            stroke={col}
                            strokeOpacity={strokeOp * 0.75}
                            strokeWidth={1}
                            strokeDasharray="4 3"
                          />
                        )}
                        {d.showText !== false && d.text && (
                          <text
                            x={leftX + rectW / 2}
                            y={topY + rectH / 2 + 4}
                            textAnchor="middle"
                            fill={d.textColor || col}
                            fontSize={Math.max(10, Math.min(15, d.fontSize || 11))}
                            fontWeight={d.fontBold ? 700 : 500}
                          >
                            {d.text}
                          </text>
                        )}
                      </g>
                    );
                  }

                  if (d.tool === 'fibRetracement') {
                    const pStart = d.points[0].price;
                    const pEnd = d.points[1].price;
                    const diff = pStart - pEnd;
                    const levels = (d.fibLevels && d.fibLevels.length > 0 ? d.fibLevels : DEFAULT_FIB_LEVELS).filter(
                      (lvl) => lvl.enabled,
                    );
                    const lx = d.extendLeft ? 0 : Math.min(x1, x2);
                    const rx = d.extendRight ? plotW : Math.max(x1, x2);
                    return (
                      <g key={d.id}>
                        <line
                          x1={x1}
                          y1={y1}
                          x2={x2}
                          y2={y2}
                          stroke={col}
                          strokeOpacity={0.45}
                          strokeWidth={1}
                          strokeDasharray="3 3"
                        />
                        {levels.map((lvl) => {
                          const ratio = d.fibReverse ? 1 - lvl.ratio : lvl.ratio;
                          const lvlPrice = pEnd + diff * ratio;
                          const ly = activeS.priceToCoordinate(lvlPrice);
                          if (ly === null || !Number.isFinite(ly)) return null;
                          const lvlColor = d.fibUnicolor ? d.fibUnicolorColor || col : lvl.color;
                          return (
                            <g key={lvl.id}>
                              <line
                                x1={lx}
                                x2={rx}
                                y1={ly}
                                y2={ly}
                                stroke={lvlColor}
                                strokeOpacity={strokeOp * 0.9}
                                strokeWidth={lvl.lineWidth || 1}
                                strokeDasharray={
                                  lvl.lineStyle === 'dashed'
                                    ? '5 4'
                                    : lvl.lineStyle === 'dotted'
                                      ? '2 3'
                                      : undefined
                                }
                              />
                              {d.fibShowLevels !== false && (
                                <text
                                  x={Math.max(4, lx + 4)}
                                  y={ly - 2}
                                  fill={lvlColor}
                                  fontSize={9.5}
                                  fontWeight={600}
                                >
                                  {lvl.ratio}
                                </text>
                              )}
                            </g>
                          );
                        })}
                      </g>
                    );
                  }

                  if (d.tool === 'longPosition' || d.tool === 'shortPosition') {
                    const entryPrice = d.points[0].price;
                    const targetPrice = d.points[1].price;
                    const stopPrice =
                      d.points.length >= 3
                        ? d.points[2].price
                        : entryPrice - (targetPrice - entryPrice) * 0.5;
                    const yEntry = activeS.priceToCoordinate(entryPrice);
                    const yTarget = activeS.priceToCoordinate(targetPrice);
                    const yStop = activeS.priceToCoordinate(stopPrice);
                    if (yEntry === null || yTarget === null || yStop === null) return null;
                    const lx = Math.min(x1, x2);
                    const rw = Math.max(12, Math.abs(x2 - x1));
                    const targetFill = d.targetFillColor || '#089981';
                    const stopFill = d.stopFillColor || '#F23645';
                    return (
                      <g key={d.id}>
                        <rect
                          x={lx}
                          y={Math.min(yEntry, yTarget)}
                          width={rw}
                          height={Math.max(1, Math.abs(yTarget - yEntry))}
                          fill={targetFill}
                          fillOpacity={typeof d.targetFillOpacity === 'number' ? d.targetFillOpacity : 0.2}
                          stroke={targetFill}
                          strokeWidth={1}
                        />
                        <rect
                          x={lx}
                          y={Math.min(yEntry, yStop)}
                          width={rw}
                          height={Math.max(1, Math.abs(yStop - yEntry))}
                          fill={stopFill}
                          fillOpacity={typeof d.stopFillOpacity === 'number' ? d.stopFillOpacity : 0.2}
                          stroke={stopFill}
                          strokeWidth={1}
                        />
                        <line
                          x1={lx}
                          x2={lx + rw}
                          y1={yEntry}
                          y2={yEntry}
                          stroke="#94A3B8"
                          strokeWidth={1}
                          strokeDasharray="3 3"
                        />
                      </g>
                    );
                  }

                  if (d.tool === 'frvp' || d.tool === 'frdp' || d.tool === 'frvdt') {
                    const bx = Math.min(x1, x2);
                    const by = Math.min(y1, y2);
                    const bw = Math.max(8, Math.abs(x2 - x1));
                    const bh = Math.max(12, Math.abs(y2 - y1));
                    const accent =
                      d.tool === 'frvdt' ? '#22D3EE' : d.tool === 'frdp' ? '#22C55E' : '#2962FF';
                    const tag = d.tool === 'frvdt' ? 'V·D·T' : d.tool === 'frdp' ? 'FRDP' : 'FRVP';
                    return (
                      <g key={d.id}>
                        <rect
                          x={bx}
                          y={by}
                          width={bw}
                          height={bh}
                          rx={2}
                          fill={accent}
                          fillOpacity={0.07}
                          stroke={accent}
                          strokeOpacity={0.55}
                          strokeWidth={1}
                          strokeDasharray="4 3"
                        />
                        {bw >= 38 && (
                          <text
                            x={bx + 4}
                            y={by + 11}
                            fill={accent}
                            fontSize={9}
                            fontWeight={700}
                            fontFamily="ui-monospace, monospace"
                          >
                            {tag}
                          </text>
                        )}
                      </g>
                    );
                  }

                  const isRay = d.tool === 'ray';
                  const { ax1, ay1, ax2, ay2 } = extendLineSegment(
                    x1,
                    y1,
                    x2,
                    y2,
                    Boolean(d.extendLeft),
                    Boolean(d.extendRight || isRay),
                  );
                  return (
                    <line
                      key={d.id}
                      x1={ax1}
                      y1={ay1}
                      x2={ax2}
                      y2={ay2}
                      stroke={col}
                      strokeOpacity={strokeOp}
                      strokeWidth={lw}
                      strokeDasharray={dash}
                    />
                  );
                }
                return null;
              })}
            </svg>
          );
        })()}

        {/* Compact per-pane Bottom-Right Price-Axis Footer (%, log, A) */}
        {(() => {
          const paneMode =
            tab.priceScaleMode ??
            (chartSettings.logScale ? 'logarithmic' : chartSettings.priceScaleMode);
          const paneAuto = tab.autoScale ?? chartSettings.autoScale !== false;
          const isPercent = paneMode === 'percentage';
          const isLog = paneMode === 'logarithmic';
          const isDarkTheme = appTheme !== 'light';
          const btnStyle = (active: boolean): React.CSSProperties => ({
            background: active
              ? isDarkTheme
                ? 'rgba(41, 98, 255, 0.22)'
                : 'rgba(41, 98, 255, 0.14)'
              : 'transparent',
            color: active ? '#2962FF' : isDarkTheme ? '#9598A1' : '#5D606B',
            border: 'none',
            borderRadius: 3,
            padding: '0px 4px',
            height: 16,
            minWidth: 16,
            fontSize: 9.5,
            fontWeight: active ? 700 : 600,
            lineHeight: '15px',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          });
          const updatePaneScale = (patch: Partial<Pick<ChartTabItem, 'priceScaleMode' | 'autoScale'>>) => {
            useAppStore.setState((prev) => {
              const updatedTabs = prev.chartTabs.map((t) =>
                t.id === tab.id ? { ...t, ...patch } : t,
              );
              persistChartTabs(updatedTabs, prev.activeTabId);
              return { chartTabs: updatedTabs };
            });
          };
          return (
            <div
              data-testid={`secondary-price-scale-footer-${slotIndex}`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                right: 3,
                bottom: 2,
                zIndex: 12,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 1,
                padding: '1px 2px',
                borderRadius: 3,
                background: isDarkTheme ? 'rgba(19, 23, 34, 0.9)' : 'rgba(255, 255, 255, 0.92)',
                border: `1px solid ${isDarkTheme ? 'rgba(54, 58, 69, 0.8)' : 'rgba(224, 227, 235, 0.95)'}`,
                pointerEvents: 'auto',
                userSelect: 'none',
              }}
            >
              <button
                type="button"
                data-testid={`secondary-scale-percent-btn-${slotIndex}`}
                aria-pressed={isPercent}
                title="Percentage Scale (%)"
                style={btnStyle(isPercent)}
                onClick={() => updatePaneScale({ priceScaleMode: isPercent ? 'regular' : 'percentage' })}
              >
                %
              </button>
              <button
                type="button"
                data-testid={`secondary-scale-log-btn-${slotIndex}`}
                aria-pressed={isLog}
                title="Logarithmic Scale (Log)"
                style={btnStyle(isLog)}
                onClick={() => updatePaneScale({ priceScaleMode: isLog ? 'regular' : 'logarithmic' })}
              >
                log
              </button>
              <button
                type="button"
                data-testid={`secondary-scale-auto-btn-${slotIndex}`}
                aria-pressed={paneAuto}
                title="Auto Scale"
                style={btnStyle(paneAuto)}
                onClick={() => updatePaneScale({ autoScale: !paneAuto })}
              >
                A
              </button>
            </div>
          );
        })()}
      </div>
    </div>
  );
});
