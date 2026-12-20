import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Settings, X as LucideX } from 'lucide-react';
import {
  computeIndicatorSeries,
  isValidCanonicalCandle,
  resolveFootprintAvailabilityState,
} from '../../chart-engine';
import { usesLogicalOrderflowTimeMap } from '../../chart-engine/chart-type-switcher';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { tickAggregator } from '../../chart-engine/tick-aggregator';
import { isExecutedTradeFootprint } from '../../chart-engine/footprint';
import { useAppStore } from '../../store/useAppStore';
import type {
  AppThemeId,
  CanonicalCandle,
  FootprintAvailability,
  FootprintCandle,
  FootprintDisplaySettings,
  IndicatorConfig,
  Instrument,
  Timeframe,
} from '../../types/market';
import { isMarketSessionOpen } from '../../utils/marketHours';
import { formatCandleCloseCountdown, isTickTimeframe } from '../../utils/timeframe';
import type { FootprintCanvasHandle } from './FootprintCanvasOverlay';

const BarStatsMatrixOverlay = lazy(() =>
  import('./BarStatsMatrixOverlay').then((m) => ({ default: m.BarStatsMatrixOverlay })),
);
const FootprintCanvasOverlay = lazy(() =>
  import('./FootprintCanvasOverlay').then((m) => ({ default: m.FootprintCanvasOverlay })),
);

export type ComputedIndicatorOutput = NonNullable<ReturnType<typeof computeIndicatorSeries>>;

function findPointByTimeSec<T extends { time: unknown }>(
  data: readonly T[],
  targetTimeSec: number | null,
): T | null {
  if (data.length === 0) return null;
  if (targetTimeSec === null) return data[data.length - 1];
  let lo = 0;
  let hi = data.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = Number(data[mid].time);
    if (t === targetTimeSec) return data[mid];
    if (t < targetTimeSec) lo = mid + 1;
    else hi = mid - 1;
  }
  return data[data.length - 1];
}

function findCandleByTimeSec(
  candles: readonly CanonicalCandle[],
  targetTimeSec: number | null,
): CanonicalCandle | null {
  if (candles.length === 0) return null;
  if (targetTimeSec === null) return candles[candles.length - 1];
  let lo = 0;
  let hi = candles.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = Math.floor(candles[mid].openTimeMs / 1000);
    if (t === targetTimeSec) return candles[mid];
    if (t < targetTimeSec) lo = mid + 1;
    else hi = mid - 1;
  }
  return candles[candles.length - 1];
}

export interface CandleCloseCountdownBadgeProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  wrapperRef: React.MutableRefObject<HTMLDivElement | null>;
  candles: readonly CanonicalCandle[];
  activeInstrument?: Instrument;
  selectedSymbol: string;
  selectedInstrumentId: string | null;
  activeTimeframe: Timeframe;
  isCandleVisible: boolean;
  priceScalePosition: string;
  bullishColor: string;
  bearishColor: string;
  plotBounds: { left: number; top: number; width: number; height: number };
  svgTick: number;
}

export const CandleCloseCountdownBadge: React.FC<CandleCloseCountdownBadgeProps> = React.memo(
  function CandleCloseCountdownBadge({
    controllerRef,
    wrapperRef,
    candles,
    activeInstrument,
    selectedSymbol,
    selectedInstrumentId,
    activeTimeframe,
    isCandleVisible,
    priceScalePosition,
    bullishColor,
    bearishColor,
    plotBounds,
    svgTick,
  }) {
    const latestLiveCandle = useAppStore((s) => s.latestLiveCandle);
    const activeChartType = useAppStore((s) => s.activeChartType);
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

    const hasValidCandles = useMemo(() => {
      if (candles.some((c) => isValidCanonicalCandle(c))) return true;
      return Boolean(latestLiveCandle && isValidCanonicalCandle(latestLiveCandle));
    }, [candles, latestLiveCandle]);

    const isMarketOpen = isMarketSessionOpen({
      symbol: selectedSymbol,
      provider: activeInstrument?.dataProvider ?? '',
      instrumentId: selectedInstrumentId ?? '',
      assetCategory: activeInstrument?.assetCategory,
      nowMs: countdownNowMs,
    });

    useEffect(() => {
      if (!hasValidCandles || !isOnline) return;
      const syncNow = () => setCountdownNowMs(Date.now());
      syncNow();
      const intervalMs = isMarketOpen ? 1000 : 15000;
      const id = window.setInterval(syncNow, intervalMs);
      return () => window.clearInterval(id);
    }, [hasValidCandles, isOnline, activeTimeframe, isMarketOpen, selectedSymbol, selectedInstrumentId]);

    const activeLatestCandle = useMemo(() => {
      const lastHist = candles.length > 0 ? candles[candles.length - 1] : null;
      if (latestLiveCandle && isValidCanonicalCandle(latestLiveCandle)) {
        if (!lastHist || latestLiveCandle.openTimeMs >= lastHist.openTimeMs) {
          return latestLiveCandle;
        }
      }
      return lastHist && isValidCanonicalCandle(lastHist) ? lastHist : null;
    }, [candles, latestLiveCandle]);

    const candleCountdownText = useMemo(() => {
      if (!isOnline || !isMarketOpen) return null;
      if (isTickTimeframe(activeTimeframe)) {
        const progress =
          (selectedInstrumentId
            ? tickAggregator.getLiveProgress(selectedInstrumentId, activeTimeframe)
            : null) ?? tickAggregator.getLiveProgress(selectedSymbol, activeTimeframe);
        return progress ? `${progress.currentTicks}/${progress.targetTicks} T` : activeTimeframe;
      }
      if (!activeLatestCandle) return null;
      return formatCandleCloseCountdown(activeTimeframe, activeLatestCandle.openTimeMs, countdownNowMs, {
        symbol: selectedSymbol,
        provider: activeInstrument?.dataProvider ?? null,
        instrumentId: selectedInstrumentId ?? null,
        assetCategory: activeInstrument?.assetCategory ?? null,
      });
    }, [isOnline, isMarketOpen, activeLatestCandle, activeTimeframe, countdownNowMs, selectedSymbol, selectedInstrumentId, activeInstrument]);

    void svgTick;
    const isCountdownActive =
      isCandleVisible &&
      !usesLogicalOrderflowTimeMap(activeChartType) &&
      Boolean(candleCountdownText) &&
      Boolean(activeLatestCandle) &&
      priceScalePosition !== 'none';

    const syncPropsRef = useRef({
      activeLatestCandle,
      plotBounds,
      priceScalePosition,
      isCountdownActive,
    });
    syncPropsRef.current = {
      activeLatestCandle,
      plotBounds,
      priceScalePosition,
      isCountdownActive,
    };

    // Zero-lag same-frame DOM positioning: runs synchronously inside tv-engine's flushPaint
    // (afterPaint) AND visibleRangeChange so the countdown pill moves on the EXACT same frame
    // as the canvas price label during mousewheel zoom-in/zoom-out, pan, and price-axis scaling.
    const activeCtrl = controllerRef.current;
    useEffect(() => {
      if (!activeCtrl || !isCountdownActive) return;
      const syncDomPosition = () => {
        const el = badgeRef.current;
        const {
          activeLatestCandle: curCandle,
          plotBounds: pb,
          priceScalePosition: scalePos,
          isCountdownActive: active,
        } = syncPropsRef.current;
        if (!el || !active || !curCandle) return;
        const py = activeCtrl.priceToCoordinate(curCandle.close);
        const liveBounds =
          typeof activeCtrl.getPlotAreaBounds === 'function' ? activeCtrl.getPlotAreaBounds() : pb;
        const boundsTop = liveBounds.height > 0 ? liveBounds.top : pb.top;
        const boundsH =
          liveBounds.height > 0
            ? liveBounds.height
            : pb.height > 0
              ? pb.height
              : wrapperRef.current?.clientHeight || 400;
        if (py === null || !Number.isFinite(py) || py < 0 || py > boundsH + 8) {
          el.style.visibility = 'hidden';
          return;
        }
        const clampedPillCenterY = Math.max(9, Math.min(boundsH - 9, py));
        const nextTop = Math.min(
          Math.max(4, boundsTop + boundsH - 21),
          Math.max(4, Math.round(boundsTop + clampedPillCenterY + 9)),
        );
        el.style.visibility = 'visible';
        el.style.top = `${nextTop}px`;
        if (scalePos === 'left') {
          const leftW = (liveBounds.left > 0 ? liveBounds.left : pb.left) || 62;
          el.style.minWidth = `${Math.max(50, Math.min(92, leftW - 4))}px`;
        } else {
          const totalW = wrapperRef.current?.clientWidth || 0;
          const bLeft = liveBounds.width > 0 ? liveBounds.left : pb.left;
          const bWidth = liveBounds.width > 0 ? liveBounds.width : pb.width;
          if (totalW > 0 && bWidth > 0) {
            const rightW = Math.max(54, Math.min(96, totalW - (bLeft + bWidth)));
            el.style.minWidth = `${rightW - 4}px`;
          }
        }
      };

      syncDomPosition();
      const unsubAfterPaint =
        typeof activeCtrl.subscribeAfterPaint === 'function'
          ? activeCtrl.subscribeAfterPaint(syncDomPosition)
          : () => {};
      const unsubRange =
        typeof activeCtrl.subscribeVisibleRangeChange === 'function'
          ? activeCtrl.subscribeVisibleRangeChange(syncDomPosition)
          : () => {};
      return () => {
        unsubAfterPaint();
        unsubRange();
      };
    }, [activeCtrl, isCountdownActive, controllerRef, wrapperRef]);

    // Price-driven derived chart types (Renko, Line Break, Range, Volume, Delta bars) do not close on wall-clock timers
    if (!isCountdownActive || !activeLatestCandle || !candleCountdownText) {
      return null;
    }

    const ctrl = controllerRef.current;
    const priceY = ctrl ? ctrl.priceToCoordinate(activeLatestCandle.close) : null;
    if (priceY === null) return null;
    const boundsH = plotBounds.height > 0 ? plotBounds.height : wrapperRef.current?.clientHeight || 400;
    const isInitiallyVisible = priceY >= 0 && priceY <= boundsH + 8;

    const isLeftOnly = priceScalePosition === 'left';
    const totalW = wrapperRef.current?.clientWidth || 0;
    const rightScaleW =
      totalW > 0 && plotBounds.width > 0
        ? Math.max(54, Math.min(96, totalW - (plotBounds.left + plotBounds.width)))
        : 62;
    const leftScaleW = plotBounds.left > 0 ? Math.max(54, Math.min(96, plotBounds.left)) : 62;
    const isUp = activeLatestCandle.close >= activeLatestCandle.open;
    const badgeBg = isUp ? bullishColor : bearishColor;
    const topPx = Math.min(
      Math.max(4, plotBounds.top + boundsH - 21),
      Math.max(4, Math.round(plotBounds.top + priceY + 9)),
    );

    return (
      <div
        ref={badgeRef}
        data-testid="candle-close-countdown"
        className="candle-close-countdown"
        title={`Candle closes in ${candleCountdownText} (${activeTimeframe})`}
        style={{
          position: 'absolute',
          top: `${topPx}px`,
          visibility: isInitiallyVisible ? 'visible' : 'hidden',
          ...(isLeftOnly ? { left: '2px' } : { right: '2px' }),
          backgroundColor: badgeBg,
          color: '#FFFFFF',
          zIndex: 9,
          pointerEvents: 'none',
          fontFamily: 'var(--font-ui)',
          fontVariantNumeric: 'tabular-nums',
          fontSize: '12px',
          fontWeight: 700,
          lineHeight: '19px',
          minHeight: '19px',
          minWidth: `${(isLeftOnly ? leftScaleW : rightScaleW) - 4}px`,
          width: 'max-content',
          whiteSpace: 'nowrap',
          padding: '0 5px',
          borderRadius: '0 0 3px 3px',
          borderTop: '1px solid rgba(255, 255, 255, 0.24)',
          textAlign: 'center',
          letterSpacing: '0.02em',
          boxShadow: '0 2px 6px rgba(0, 0, 0, 0.28)',
        }}
      >
        {candleCountdownText}
      </div>
    );
  },
);

export interface ChartIndicatorStatusListProps {
  indicators: readonly IndicatorConfig[];
  precomputedIndicators: ReadonlyMap<string, ComputedIndicatorOutput>;
  candles: readonly CanonicalCandle[];
  effectivePrecision: number;
  showTitle: boolean;
  showInputs: boolean;
  showValues: boolean;
  topPx: number;
  leftPx: number;
  inlineInStack?: boolean;
  onToggleIndicator: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onRemoveIndicator: (id: string) => void;
}

export const ChartIndicatorStatusList: React.FC<ChartIndicatorStatusListProps> = React.memo(
  function ChartIndicatorStatusList({
    indicators,
    precomputedIndicators,
    candles,
    effectivePrecision,
    showTitle,
    showInputs,
    showValues,
    topPx,
    leftPx,
    inlineInStack = false,
    onToggleIndicator,
    onOpenSettings,
    onRemoveIndicator,
  }) {
    const crosshairTimeMs = useAppStore((s) => s.crosshairData?.timeMs ?? null);
    const latestLiveCandle = useAppStore((s) => s.latestLiveCandle);
    const compareOverlayConfig = useAppStore((s) => s.compareOverlayConfig);
    const mansfieldRsConfig = useAppStore((s) => s.mansfieldRsConfig);
    const updateCompareOverlayConfig = useAppStore((s) => s.updateCompareOverlayConfig);
    const updateMansfieldRsConfig = useAppStore((s) => s.updateMansfieldRsConfig);
    const setCompareModalOpen = useAppStore((s) => s.setCompareModalOpen);

    const indicatorStatusRows = useMemo(() => {
      if (!showTitle && !showInputs && !showValues) return [];
      if (indicators.length === 0) return [];
      const targetTimeSec = crosshairTimeMs !== null ? Math.floor(crosshairTimeMs / 1000) : null;
      const validLive = latestLiveCandle && isValidCanonicalCandle(latestLiveCandle) ? latestLiveCandle : null;
      const liveTimeSec = validLive ? Math.floor(validLive.openTimeMs / 1000) : null;

      return indicators.map((ind) => {
        const baseName = ind.name || (ind.typeId ?? 'indicator').toUpperCase();
        const paramValues = Object.values(ind.params ?? {});
        const rawInputsText = paramValues.length > 0 ? `(${paramValues.join(', ')})` : '';
        // Avoid duplicating "(20)" when baseName is already "EMA (20)"
        const inputsText = rawInputsText && !baseName.endsWith(rawInputsText) ? rawInputsText : '';
        let formattedValues: string[] = [];

        if (showValues && ind.enabled) {
          if (ind.typeId === 'volume') {
            let targetCandle: CanonicalCandle | null = null;
            if (validLive && (targetTimeSec === null || targetTimeSec === liveTimeSec)) {
              targetCandle = validLive;
            } else {
              targetCandle = findCandleByTimeSec(candles, targetTimeSec);
            }
            if (targetCandle && Number.isFinite(targetCandle.volume)) {
              formattedValues = [targetCandle.volume.toFixed(2)];
            }
          } else {
            const computed = precomputedIndicators.get(ind.id);
            if (computed) {
              const dec =
                ind.typeId === 'rsi' ||
                ind.typeId === 'stoch' ||
                ind.typeId === 'adx' ||
                ind.typeId === 'pace_of_tape'
                  ? 2
                  : effectivePrecision;
              const candleValues = (computed.candles ?? [])
                .map((series) => {
                  const pt = findPointByTimeSec(series.data, targetTimeSec);
                  return pt && Number.isFinite(pt.close) ? pt.close.toFixed(dec) : null;
                })
                .filter((v): v is string => v !== null);
              const lineValues = computed.lines
                .filter((line) => line.key !== 'zero')
                .map((line) => {
                  const pt = findPointByTimeSec(line.data, targetTimeSec);
                  return pt && Number.isFinite(pt.value) ? pt.value.toFixed(dec) : null;
                })
                .filter((v): v is string => v !== null);
              formattedValues = [...candleValues, ...lineValues];
            }
          }
        }

        const allowName = showTitle && (ind.showName ?? true);
        const mtfBadge =
          ind.mtfTimeframe && ind.mtfTimeframe !== 'chart' ? ` [${ind.mtfTimeframe}]` : '';
        return {
          id: ind.id,
          enabled: ind.enabled,
          color: ind.color,
          title: allowName ? `${baseName}${mtfBadge}` : '',
          inputs: showInputs && allowName ? inputsText : '',
          valuesText: showValues && formattedValues.length > 0 ? formattedValues.join(' / ') : '',
        };
      });
    }, [
      showTitle,
      showInputs,
      showValues,
      indicators,
      candles,
      precomputedIndicators,
      crosshairTimeMs,
      latestLiveCandle,
      effectivePrecision,
    ]);

    const hasCompareRows = compareOverlayConfig.enabled || mansfieldRsConfig.enabled;
    if (indicatorStatusRows.length === 0 && !hasCompareRows) return null;

    return (
      <div
        className="chart-indicator-status-list"
        data-testid="chart-indicator-status-list"
        style={{
          position: inlineInStack ? 'static' : 'absolute',
          ...(inlineInStack ? {} : { top: topPx, left: leftPx, zIndex: 12 }),
          pointerEvents: 'auto',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 3,
          fontSize: 11,
          fontFamily: 'var(--font-ui)',
        }}
      >
        {indicatorStatusRows.map((row) => (
          <div
            key={row.id}
            className={`chart-indicator-status-row ${!row.enabled ? 'hidden' : ''}`}
            data-testid={`indicator-status-${row.id}`}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onOpenSettings(row.id);
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                backgroundColor: row.color,
                flexShrink: 0,
                opacity: row.enabled ? 1 : 0.4,
              }}
            />
            {row.title && (
              <span
                style={{
                  color: row.enabled ? 'var(--text-primary)' : 'var(--text-muted)',
                  fontWeight: 600,
                  textDecoration: row.enabled ? 'none' : 'line-through',
                }}
              >
                {row.title}
              </span>
            )}
            {row.inputs && <span style={{ color: '#868993' }}>{row.inputs}</span>}
            {row.valuesText && row.enabled && <span style={{ color: row.color }}>{row.valuesText}</span>}

            <div className="indicator-status-actions" data-testid={`indicator-actions-${row.id}`}>
              <button
                type="button"
                className="ind-action-btn"
                data-testid={`indicator-hide-btn-${row.id}`}
                title={row.enabled ? 'Hide' : 'Show'}
                aria-label={row.enabled ? 'Hide' : 'Show'}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleIndicator(row.id);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {row.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
              </button>

              <button
                type="button"
                className="ind-action-btn"
                data-testid={`indicator-settings-btn-${row.id}`}
                title="Settings"
                aria-label="Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings(row.id);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <Settings size={12} />
              </button>

              <button
                type="button"
                className="ind-action-btn danger"
                data-testid={`indicator-remove-btn-${row.id}`}
                title="Remove"
                aria-label="Remove"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemoveIndicator(row.id);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <LucideX size={12} />
              </button>
            </div>
          </div>
        ))}

        {compareOverlayConfig.enabled && (
          <div
            className="indicator-status-row"
            data-testid="indicator-status-compare-overlay"
            onDoubleClick={(e) => {
              e.stopPropagation();
              setCompareModalOpen(true);
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                backgroundColor: compareOverlayConfig.color || '#F59E0B',
                flexShrink: 0,
                opacity: compareOverlayConfig.hidden ? 0.4 : 1,
              }}
            />
            <span
              style={{
                color: compareOverlayConfig.hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                fontWeight: 600,
                textDecoration: compareOverlayConfig.hidden ? 'line-through' : 'none',
              }}
            >
              Compare ({compareOverlayConfig.benchmarkSymbol} · {compareOverlayConfig.mode === 'percent' ? '%' : 'Rebased'})
            </span>
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="compare-overlay-hide-btn"
                title={compareOverlayConfig.hidden ? 'Show' : 'Hide'}
                aria-label={compareOverlayConfig.hidden ? 'Show' : 'Hide'}
                onClick={(e) => {
                  e.stopPropagation();
                  updateCompareOverlayConfig({ hidden: !compareOverlayConfig.hidden });
                }}
              >
                {compareOverlayConfig.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="compare-overlay-settings-btn"
                title="Settings"
                aria-label="Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  setCompareModalOpen(true);
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="compare-overlay-remove-btn"
                title="Remove"
                aria-label="Remove"
                onClick={(e) => {
                  e.stopPropagation();
                  updateCompareOverlayConfig({ enabled: false, hidden: false });
                }}
              >
                <LucideX size={12} />
              </button>
            </div>
          </div>
        )}

        {mansfieldRsConfig.enabled && (
          <div
            className="indicator-status-row"
            data-testid="indicator-status-mansfield-rs"
            onDoubleClick={(e) => {
              e.stopPropagation();
              setCompareModalOpen(true);
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                backgroundColor: mansfieldRsConfig.color || '#22D3EE',
                flexShrink: 0,
                opacity: mansfieldRsConfig.hidden ? 0.4 : 1,
              }}
            />
            <span
              style={{
                color: mansfieldRsConfig.hidden ? 'var(--text-muted)' : 'var(--text-primary)',
                fontWeight: 600,
                textDecoration: mansfieldRsConfig.hidden ? 'line-through' : 'none',
              }}
            >
              Mansfield RS ({mansfieldRsConfig.benchmarkSymbol}, {mansfieldRsConfig.maPeriod})
            </span>
            <div className="indicator-status-actions">
              <button
                type="button"
                className="ind-action-btn"
                data-testid="mansfield-rs-hide-btn"
                title={mansfieldRsConfig.hidden ? 'Show' : 'Hide'}
                aria-label={mansfieldRsConfig.hidden ? 'Show' : 'Hide'}
                onClick={(e) => {
                  e.stopPropagation();
                  updateMansfieldRsConfig({ hidden: !mansfieldRsConfig.hidden });
                }}
              >
                {mansfieldRsConfig.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
              </button>
              <button
                type="button"
                className="ind-action-btn"
                data-testid="mansfield-rs-settings-btn"
                title="Settings"
                aria-label="Settings"
                onClick={(e) => {
                  e.stopPropagation();
                  setCompareModalOpen(true);
                }}
              >
                <Settings size={12} />
              </button>
              <button
                type="button"
                className="ind-action-btn danger"
                data-testid="mansfield-rs-remove-btn"
                title="Remove"
                aria-label="Remove"
                onClick={(e) => {
                  e.stopPropagation();
                  updateMansfieldRsConfig({ enabled: false, hidden: false });
                }}
              >
                <LucideX size={12} />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  },
);

export interface FootprintOverlayHostProps {
  overlayRef: React.RefObject<FootprintCanvasHandle | null>;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  active: boolean;
  innerCandle: boolean;
  instrument: Instrument | null;
  selectedSymbol: string;
  timeframe: Timeframe;
  settings: FootprintDisplaySettings;
  appTheme: AppThemeId;
  footprintCandlesSortedRef: React.MutableRefObject<FootprintCandle[]>;
  footprintCandlesMapRef: React.MutableRefObject<Map<number, FootprintCandle>>;
  availability: FootprintAvailability | null;
  loading: boolean;
  error: string | null;
  latestCandle: FootprintCandle | null;
  onUpdateSettings: (partial: Partial<FootprintDisplaySettings>) => void;
  onResetSettings: () => void;
  onToggleFootprintOff: () => void;
  svgTick: number;
  isReplayActive: boolean;
  replayMaxTimestampMs: number | null;
}

export const FootprintOverlayHost: React.FC<FootprintOverlayHostProps> = React.memo(
  function FootprintOverlayHost({
    overlayRef,
    controllerRef,
    plotBounds,
    active,
    innerCandle,
    instrument,
    selectedSymbol,
    timeframe,
    settings,
    appTheme,
    footprintCandlesSortedRef,
    footprintCandlesMapRef,
    availability,
    loading,
    error,
    latestCandle,
    onUpdateSettings,
    onResetSettings,
    onToggleFootprintOff,
    svgTick,
    isReplayActive,
    replayMaxTimestampMs,
  }) {
    const hoveredTimeMs = useAppStore((s) => (active ? (s.crosshairData?.timeMs ?? null) : null));
    const summaryCandidate =
      hoveredTimeMs !== null ? footprintCandlesMapRef.current.get(hoveredTimeMs) : latestCandle;
    const summaryCandle =
      settings.dataMode === 'executed-trades-only'
        ? summaryCandidate && isExecutedTradeFootprint(summaryCandidate)
          ? summaryCandidate
          : null
        : summaryCandidate ?? latestCandle;

    if (!active) return null;

    return (
      <Suspense fallback={null}>
        <FootprintCanvasOverlay
          ref={overlayRef}
          controllerRef={controllerRef}
          plotBounds={plotBounds}
          active={active}
          innerCandle={innerCandle}
          instrument={instrument}
          selectedSymbol={selectedSymbol}
          timeframe={timeframe}
          settings={settings}
          appTheme={appTheme}
          availabilityState={resolveFootprintAvailabilityState({
            candles: footprintCandlesSortedRef.current,
            availability,
            productType: instrument?.productType,
            innerCandle,
          })}
          loading={loading}
          error={error}
          summaryCandle={summaryCandle}
          onUpdateSettings={onUpdateSettings}
          onResetSettings={onResetSettings}
          onToggleFootprintOff={onToggleFootprintOff}
          svgTick={svgTick}
          isReplayActive={isReplayActive}
          replayMaxTimestampMs={replayMaxTimestampMs}
        />
      </Suspense>
    );
  },
);

export interface BarStatsMatrixHostProps {
  barStatsIndicatorId: string | null;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  candles: CanonicalCandle[];
  isReplayActive: boolean;
  footprintCandlesMapRef: React.MutableRefObject<Map<number, FootprintCandle>>;
  plotLeft: number;
  plotWidth: number;
  svgTick: number;
  appTheme: AppThemeId;
  onToggleIndicator: (id: string) => void;
}

export const BarStatsMatrixHost: React.FC<BarStatsMatrixHostProps> = React.memo(
  function BarStatsMatrixHost({
    barStatsIndicatorId,
    controllerRef,
    candles,
    isReplayActive,
    footprintCandlesMapRef,
    plotLeft,
    plotWidth,
    svgTick,
    appTheme,
    onToggleIndicator,
  }) {
    const active = Boolean(barStatsIndicatorId);
    const hoveredTimeMs = useAppStore((s) => (active ? (s.crosshairData?.timeMs ?? null) : null));
    const latestLiveCandle = useAppStore((s) => (active ? s.latestLiveCandle : null));

    const effectiveCandles = useMemo(() => {
      if (!active || isReplayActive) return candles;
      if (latestLiveCandle && isValidCanonicalCandle(latestLiveCandle)) {
        return candles.length > 0 && candles[candles.length - 1].openTimeMs === latestLiveCandle.openTimeMs
          ? [...candles.slice(0, -1), latestLiveCandle]
          : [...candles, latestLiveCandle];
      }
      return candles;
    }, [active, isReplayActive, candles, latestLiveCandle]);

    if (!active) return null;

    return (
      <Suspense fallback={null}>
        <BarStatsMatrixOverlay
          active={active}
          controllerRef={controllerRef}
          candles={effectiveCandles}
          footprintCandlesMapRef={footprintCandlesMapRef}
          hoveredTimeMs={hoveredTimeMs}
          plotLeft={plotLeft}
          plotWidth={plotWidth}
          svgTick={svgTick}
          appTheme={appTheme}
          onClose={() => {
            if (barStatsIndicatorId) {
              onToggleIndicator(barStatsIndicatorId);
            }
          }}
        />
      </Suspense>
    );
  },
);
