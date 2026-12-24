import React, { useMemo, useRef } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import {
  buildChartSeriesForType,
  computeOhlcLegendFromCandle,
  isValidCanonicalCandle,
  resolveEffectiveRenkoBoxSize,
  type ChartPipelineOutput,
} from '../../chart-engine';
import { useAppStore } from '../../store/useAppStore';
import { isMarketSessionOpen } from '../../utils/marketHours';
import { resolveChartDataSourceLabel } from '../../utils/liveDataSource';
import type {
  CanonicalCandle,
  ChartSettings,
  ChartType,
  CrosshairLegendData,
  StreamConnectionState,
  Timeframe,
} from '../../types/market';

export function formatMarketClosedTimestamp(timestampMs?: number): string {
  const date =
    timestampMs && Number.isFinite(timestampMs) && timestampMs > 0
      ? new Date(timestampMs)
      : new Date();
  try {
    const weekday = date.toLocaleDateString('en-US', { weekday: 'short' });
    const month = date.toLocaleDateString('en-US', { month: 'short' });
    const day = date.getDate();
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const offsetMin = -date.getTimezoneOffset();
    const sign = offsetMin >= 0 ? '+' : '-';
    const offHours = Math.floor(Math.abs(offsetMin) / 60);
    const offMins = Math.abs(offsetMin) % 60;
    const tzStr =
      offMins > 0
        ? `GMT${sign}${offHours}:${String(offMins).padStart(2, '0')}`
        : `GMT${sign}${offHours}`;
    return `${weekday} ${month} ${day}, ${hours}:${minutes} ${tzStr}`;
  } catch {
    return date.toISOString();
  }
}

export interface OhlcHeaderProps {
  symbol: string;
  displayName: string;
  provider: string;
  timeframe: Timeframe;
  chartType: ChartType;
  pricePrecision: number;
  pipSize?: number;
  volumeUnit?: string;
  streamState?: StreamConnectionState;
  streamChannel?: string | null;
  settings?: Partial<ChartSettings>;
  candles?: readonly CanonicalCandle[];
  latestLiveCandle?: CanonicalCandle | null;
  crosshairData?: CrosshairLegendData | null;
  isCandleVisible?: boolean;
  onToggleCandleVisibility?: () => void;
  plotBounds?: { left: number; top: number; width: number; height: number };
}

function extractCompactVolumeUnit(volumeUnit?: string): string {
  if (!volumeUnit) {
    return '';
  }
  return volumeUnit
    .replace(/\s*\((?:Spot Base Asset|Futures Contract Qty)\)\s*/gi, '')
    .trim();
}

export const OhlcHeader: React.FC<OhlcHeaderProps> = React.memo(({
  symbol,
  displayName,
  provider,
  timeframe,
  chartType,
  pricePrecision,
  pipSize = 0.01,
  volumeUnit,
  streamState: propStreamState,
  streamChannel: propStreamChannel,
  settings: propSettings,
  candles: propCandles,
  latestLiveCandle: propLatestLiveCandle,
  crosshairData: propCrosshairData,
  isCandleVisible: propIsCandleVisible,
  onToggleCandleVisibility: propOnToggleCandleVisibility,
  plotBounds,
}) => {
  if (typeof window !== 'undefined' && (window as any).__componentRenderCounts) {
    (window as any).__componentRenderCounts.ohlcHeader =
      ((window as any).__componentRenderCounts.ohlcHeader || 0) + 1;
  }

  const storeCandles = useAppStore((s) => s.candles);
  const storeLatestLive = useAppStore((s) => s.latestLiveCandle);
  const storeIsReplayActive = useAppStore((s) => s.isReplayActive);
  const storeCrosshair = useAppStore((s) => s.crosshairData);
  const storeStreamState = useAppStore((s) => s.streamState);
  const storeStreamChannel = useAppStore((s) => s.streamChannel);
  const storeSettings = useAppStore((s) => s.chartSettings);
  const storeSelectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const multiChartLayout = useAppStore((s) => s.multiChartLayout);
  const storeInstruments = useAppStore((s) => s.instruments);
  const activeTickerSnapshot = useAppStore((s) =>
    (storeSelectedInstrumentId ? s.tickerSnapshots[storeSelectedInstrumentId] : undefined) ??
    s.tickerSnapshots[symbol] ??
    null,
  );
  const currentInstrument = useMemo(
    () => storeInstruments.find((i) => i.id === storeSelectedInstrumentId) ?? null,
    [storeInstruments, storeSelectedInstrumentId],
  );
  const storeIsCandleVisible = useAppStore((s) => s.isCandleVisible);
  const storeToggleCandleVisibility = useAppStore((s) => s.toggleCandleVisibility);

  const candles = propCandles ?? storeCandles;
  const latestLiveCandle = storeIsReplayActive
    ? null
    : propLatestLiveCandle !== undefined
      ? propLatestLiveCandle
      : storeLatestLive;
  const crosshairData = propCrosshairData !== undefined ? propCrosshairData : storeCrosshair;
  const streamState = propStreamState ?? storeStreamState;
  const streamChannel = propStreamChannel !== undefined ? propStreamChannel : storeStreamChannel;
  const settings = propSettings ?? storeSettings;
  const isCandleVisible = propIsCandleVisible !== undefined ? propIsCandleVisible : storeIsCandleVisible;
  const toggleCandleVisibility = propOnToggleCandleVisibility ?? storeToggleCandleVisibility;

  const isDerivedMode =
    chartType === 'heikin-ashi' ||
    chartType === 'renko' ||
    chartType === 'line-break' ||
    chartType === 'range-bars' ||
    chartType === 'point-and-figure';

  // Compute Renko box size independently of live ticks & crosshair hover so `Box ...` badge stays O(1)
  const effectiveRenkoBoxSize = useMemo(() => {
    if (chartType !== 'renko' || candles.length === 0) {
      return null;
    }
    return resolveEffectiveRenkoBoxSize({
      candles,
      method: settings?.renkoMethod ?? 'ATR',
      configuredBoxSize: settings?.renkoBoxSize ?? 10,
      atrPeriod: settings?.renkoAtrPeriod ?? 14,
      atrMultiplier: settings?.renkoAtrMultiplier ?? 1,
      atrTimeframe: settings?.renkoAtrTimeframe ?? 'chart',
      pipSize,
      lockedAtrBoxes: settings?.renkoLockedAtrBoxes,
    });
  }, [
    chartType,
    candles,
    settings?.renkoMethod,
    settings?.renkoBoxSize,
    settings?.renkoAtrPeriod,
    settings?.renkoAtrMultiplier,
    settings?.renkoAtrTimeframe,
    settings?.renkoLockedAtrBoxes,
    pipSize,
  ]);

  // Skip full derived pipeline rebuild whenever crosshair readout is supplied directly by chart controller
  const needsDerivedSummary = isDerivedMode && !crosshairData;

  const derivedCacheRef = useRef<{
    candlesRef: readonly CanonicalCandle[];
    chartType: ChartType;
    settingsRef: Partial<ChartSettings> | undefined;
    pipSize: number;
    output: ChartPipelineOutput;
  } | null>(null);

  const derivedSummary = useMemo(() => {
    if (!needsDerivedSummary) {
      return null;
    }
    // O(1) Renko live-tick fast path in OhlcHeader: when live candle stays inside the active
    // brick's continuation/reversal threshold, ZERO bricks change — reuse cached summary!
    const prevCache = derivedCacheRef.current;
    if (
      chartType === 'renko' &&
      prevCache &&
      prevCache.candlesRef === candles &&
      prevCache.chartType === chartType &&
      prevCache.settingsRef === settings &&
      prevCache.pipSize === pipSize &&
      prevCache.output.candleData.length > 0 &&
      effectiveRenkoBoxSize !== null &&
      effectiveRenkoBoxSize > 0 &&
      latestLiveCandle &&
      isValidCanonicalCandle(latestLiveCandle)
    ) {
      const lastBar = prevCache.output.candleData[prevCache.output.candleData.length - 1];
      const box = effectiveRenkoBoxSize;
      const eps = box * 1e-6;
      const variant = settings?.renkoVariant ?? 'classic';
      const trendStep =
        variant === 'mean'
          ? box * 0.5
          : variant === 'unirenko'
            ? box * Math.max(0.25, settings?.unirenkoTrendStep ?? 1.0)
            : box;
      const revStep =
        variant === 'mean'
          ? box * 1.5
          : variant === 'unirenko'
            ? box * Math.max(0.5, settings?.unirenkoReversalStep ?? 2.0)
            : box * 2;
      const useCloseOnly = settings?.renkoSource === 'CLOSE';
      const hi = useCloseOnly ? latestLiveCandle.close : latestLiveCandle.high;
      const lo = useCloseOnly ? latestLiveCandle.close : latestLiveCandle.low;
      const isUp = lastBar.close >= lastBar.open;
      const withinThreshold = isUp
        ? hi < lastBar.close + trendStep - eps && lo > lastBar.close - revStep + eps
        : lo > lastBar.close - trendStep + eps && hi < lastBar.close + revStep - eps;
      if (withinThreshold) {
        return prevCache.output;
      }
    }

    let effective = candles;
    if (latestLiveCandle && isValidCanonicalCandle(latestLiveCandle)) {
      if (candles.length === 0) {
        effective = [latestLiveCandle];
      } else {
        const last = candles[candles.length - 1];
        if (last.openTimeMs === latestLiveCandle.openTimeMs) {
          effective = [...candles.slice(0, -1), latestLiveCandle];
        } else if (latestLiveCandle.openTimeMs > last.openTimeMs) {
          effective = [...candles, latestLiveCandle];
        }
      }
    }
    const output = buildChartSeriesForType({
      candles: effective,
      chartType,
      settings,
      pipSize,
    });
    derivedCacheRef.current = {
      candlesRef: candles,
      chartType,
      settingsRef: settings,
      pipSize,
      output,
    };
    return output;
  }, [needsDerivedSummary, candles, latestLiveCandle, chartType, settings, pipSize, effectiveRenkoBoxSize]);

  const activeReadout = useMemo<CrosshairLegendData | null>(() => {
    if (crosshairData) {
      return crosshairData;
    }
    if (!isDerivedMode) {
      const liveValid = latestLiveCandle && isValidCanonicalCandle(latestLiveCandle) ? latestLiveCandle : null;
      const lastCandle = liveValid ?? (candles.length > 0 ? candles[candles.length - 1] : null);
      if (lastCandle && isValidCanonicalCandle(lastCandle)) {
        return computeOhlcLegendFromCandle(lastCandle);
      }
      return null;
    }
    if (!derivedSummary || derivedSummary.legendsByTimeSec.size === 0) {
      return null;
    }
    // O(1) last-bar lookup instead of iterating the entire legend Map
    if (derivedSummary.candleData.length > 0) {
      const lastSec = Number(derivedSummary.candleData[derivedSummary.candleData.length - 1].time);
      const direct = derivedSummary.legendsByTimeSec.get(lastSec);
      if (direct) return direct;
    }
    let last: CrosshairLegendData | null = null;
    for (const val of derivedSummary.legendsByTimeSec.values()) {
      last = val;
    }
    return last;
  }, [crosshairData, isDerivedMode, latestLiveCandle, candles, derivedSummary]);

  const activeSourceCandle = useMemo(() => {
    if (!activeReadout) {
      return null;
    }
    if (latestLiveCandle && latestLiveCandle.openTimeMs === activeReadout.timeMs) {
      return latestLiveCandle;
    }
    // O(log N) binary search over sorted candles (avoids O(N) scan at 60Hz crosshair hover)
    let lo = 0;
    let hi = candles.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = candles[mid].openTimeMs;
      if (t === activeReadout.timeMs) {
        return candles[mid];
      }
      if (t < activeReadout.timeMs) lo = mid + 1;
      else hi = mid - 1;
    }
    return candles.length > 0 ? candles[candles.length - 1] : latestLiveCandle;
  }, [activeReadout, candles, latestLiveCandle]);

  const isPartialBucket = Boolean(activeSourceCandle && activeSourceCandle.isComplete === false);
  const compactUnit = extractCompactVolumeUnit(volumeUnit);

  const showSymbol = settings?.statusShowSymbol ?? true;
  const showDescription = settings?.statusShowDescription ?? true;
  const showTimeframe = settings?.statusShowTimeframe ?? true;
  const showMarketType = settings?.statusShowMarketType ?? true;
  const showExchange = settings?.statusShowExchange ?? true;
  const showLiveStatus = settings?.statusShowLiveStatus ?? true;
  const showVolume = settings?.statusShowVolume ?? true;
  const showVolumeUnit = settings?.statusShowVolumeUnit ?? true;
  const showOhlc = settings?.statusShowOhlc ?? true;
  const showCurrentPrice = settings?.statusShowCurrentPrice ?? true;
  const showPriceChange = settings?.statusShowPriceChange ?? true;
  const showPercentChange = settings?.statusShowPercentChange ?? true;
  const showBidAsk = settings?.statusShowBidAsk ?? false;

  const unitSuffix = showVolumeUnit && compactUnit ? ` ${compactUnit}` : '';

  const safePrecision = Number.isFinite(pricePrecision) ? Math.max(0, Math.min(20, Math.round(pricePrecision))) : 2;
  const fmt = (val: number | undefined | null) =>
    typeof val === 'number' && Number.isFinite(val) ? val.toFixed(safePrecision) : '--';

  const isChangePositive = activeReadout ? activeReadout.change > 0 : false;
  const isChangeNegative = activeReadout ? activeReadout.change < 0 : false;
  const changeColor = activeReadout
    ? isChangePositive
      ? 'var(--color-bullish)'
      : isChangeNegative
        ? 'var(--color-bearish)'
        : 'var(--text-secondary)'
    : 'var(--text-secondary)';

  const isCandleBullish = activeReadout ? activeReadout.close > activeReadout.open : false;
  const isCandleBearish = activeReadout ? activeReadout.close < activeReadout.open : false;
  const candleColor = activeReadout
    ? isCandleBullish
      ? 'var(--color-bullish)'
      : isCandleBearish
        ? 'var(--color-bearish)'
        : 'var(--text-secondary)'
    : 'var(--text-secondary)';

  // Backwards compatibility for existing valueColor references
  const valueColor = candleColor;

  const renkoBadge =
    chartType === 'renko' && candles.length > 0
      ? typeof effectiveRenkoBoxSize === 'number' && Number.isFinite(effectiveRenkoBoxSize)
        ? `Box ${effectiveRenkoBoxSize.toFixed(safePrecision)} (${settings?.renkoMethod ?? 'FIXED'})`
        : 'ATR Insufficient History'
      : '';

  const providerParts = provider
    .split('·')
    .map((part) => part.trim())
    .filter(Boolean);
  const rawBrokerName =
    providerParts.length >= 2
      ? providerParts[1]
      : providerParts[0] ?? '';
  const brokerName = resolveChartDataSourceLabel({
    provider: rawBrokerName,
    symbol,
    candleSource: activeSourceCandle?.source,
  });

  const marketTypeLabel = useMemo(() => {
    const prod = String(currentInstrument?.productType || '').trim().toUpperCase();
    const cat = String(currentInstrument?.assetCategory || '').trim().toUpperCase();
    if (prod === 'PERP' || prod === 'PERPETUAL') return 'PERP';
    if (prod === 'FUT' || prod === 'FUTURES') return 'FUT';
    if (prod === 'OPT' || prod === 'OPTIONS') return 'OPT';
    if (cat === 'FOREX' || cat === 'METALS' || cat === 'CRYPTO' || cat === 'INDEX' || cat === 'EQUITY') {
      return cat;
    }
    if (prod) return prod;
    return '';
  }, [currentInstrument?.productType, currentInstrument?.assetCategory]);

  const isCompactMultiChartHeader = Boolean(
    multiChartLayout !== '1x' && plotBounds && plotBounds.width > 40 && plotBounds.width < 740,
  );

  const subtitleParts = isCompactMultiChartHeader
    ? [showTimeframe ? timeframe : ''].filter(Boolean)
    : [
        showDescription ? displayName : '',
        showTimeframe ? timeframe : '',
        showMarketType &&
        marketTypeLabel &&
        !displayName.toUpperCase().includes(marketTypeLabel) &&
        !brokerName.toUpperCase().includes(marketTypeLabel)
          ? marketTypeLabel
          : '',
        showExchange ? brokerName : '',
      ].filter(Boolean);

  const isForexOtcUnavailable = Boolean(
    volumeUnit && (volumeUnit.includes('Unavailable') || volumeUnit.includes('Forex OTC')),
  );
  const isPerBrickVolumeDisabled =
    chartType === 'renko' &&
    candles.length > 0 &&
    (!activeReadout || activeReadout.volume === null);

  const isVolumeDegraded = Boolean(
    activeSourceCandle &&
      (activeSourceCandle.hasIncompleteVolume === true ||
        activeSourceCandle.dataQuality === 'DEGRADED_LOCAL_OVERFLOW' ||
        activeSourceCandle.dataQuality === 'DEGRADED_UNKNOWN_ATTRIBUTION' ||
        activeSourceCandle.integrityStatus === 'DEGRADED_LOCAL_OVERFLOW' ||
        activeSourceCandle.integrityStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION' ||
        (activeSourceCandle.source && activeSourceCandle.source.includes('LOCAL_OVERFLOW'))),
  );

  const degradedReason =
    activeSourceCandle?.integrityStatus === 'DEGRADED_UNKNOWN_ATTRIBUTION' ||
    activeSourceCandle?.dataQuality === 'DEGRADED_UNKNOWN_ATTRIBUTION'
      ? 'Volume Degraded (Unknown Attribution Drop)'
      : 'Volume Degraded (Local Queue Overflow)';

  const isZeroQuoteOnlyVolume = Boolean(
    activeReadout &&
      activeReadout.volume !== null &&
      Number.isFinite(activeReadout.volume) &&
      activeReadout.volume <= 0 &&
      (brokerName.toUpperCase().includes('SWISSQUOTE') || brokerName.toUpperCase().includes('DUKASCOPY')),
  );

  const volumeText = isForexOtcUnavailable || isZeroQuoteOnlyVolume
    ? ''
    : activeReadout && activeReadout.volume !== null && Number.isFinite(activeReadout.volume)
      ? `${activeReadout.volume.toFixed(2)}${unitSuffix}`
      : 'N/A';
  const volumeTooltip = [
    volumeUnit,
    isVolumeDegraded ? degradedReason : isPartialBucket ? 'Partial live candle' : null,
  ]
    .filter(Boolean)
    .join(' · ') || undefined;

  const showAnyLegendNumber = showOhlc || showCurrentPrice || showPriceChange || showPercentChange;
  const changePrefix = activeReadout && activeReadout.change > 0 ? '+' : '';
  const pctPrefix = activeReadout && activeReadout.changePercent > 0 ? '+' : '';

  const marketStatus = useMemo(() => {
    const lastTimestampMs =
      activeReadout?.timeMs ||
      latestLiveCandle?.openTimeMs ||
      (candles.length > 0 ? candles[candles.length - 1].openTimeMs : undefined);

    const isOpen = isMarketSessionOpen({
      symbol,
      provider,
      instrumentId: currentInstrument?.id || storeSelectedInstrumentId,
      assetCategory: currentInstrument?.assetCategory,
    });

    if (isOpen) {
      return {
        isOpen: true,
        tooltip: 'Market is open',
      };
    }

    const asOnStr = formatMarketClosedTimestamp(lastTimestampMs);
    return {
      isOpen: false,
      tooltip: `Market is closed as on ${asOnStr}`,
    };
  }, [
    activeReadout,
    latestLiveCandle,
    candles,
    currentInstrument,
    provider,
    storeSelectedInstrumentId,
    symbol,
  ]);

  const avatarSpec = useMemo<{ glyph: string; bg: string; color: string }>(() => {
    const upper = symbol.toUpperCase();
    const base = upper.slice(0, 3);
    if (base === 'XAU') return { glyph: 'Au', bg: '#D99A00', color: '#FFFFFF' };
    if (base === 'XAG') return { glyph: 'Ag', bg: '#64748B', color: '#FFFFFF' };
    if (base === 'BTC') return { glyph: '₿', bg: '#F7931A', color: '#FFFFFF' };
    if (base === 'ETH') return { glyph: 'Ξ', bg: '#627EEA', color: '#FFFFFF' };
    if (base === 'SOL') return { glyph: 'S', bg: '#7C3AED', color: '#FFFFFF' };
    if (upper.includes('OIL') || upper.includes('WTI') || upper.includes('BRENT')) {
      return { glyph: 'OIL', bg: '#334155', color: '#FBBF24' };
    }
    if (base === 'EUR') return { glyph: '€', bg: '#2563EB', color: '#FFFFFF' };
    if (base === 'GBP') return { glyph: '£', bg: '#4F46E5', color: '#FFFFFF' };
    if (base === 'USD') return { glyph: '$', bg: '#089981', color: '#FFFFFF' };
    if (base === 'JPY') return { glyph: '¥', bg: '#DC2626', color: '#FFFFFF' };
    if (base === 'AUD' || base === 'CAD' || base === 'NZD' || base === 'CHF') {
      return { glyph: base.slice(0, 2), bg: '#0284C7', color: '#FFFFFF' };
    }
    if (upper.includes('NIFTY') || upper.includes('SENSEX') || upper.includes('BANK')) {
      return { glyph: upper.slice(0, 2), bg: '#089981', color: '#FFFFFF' };
    }
    return { glyph: upper.slice(0, 2), bg: '#2962FF', color: '#FFFFFF' };
  }, [symbol]);

  const overlayBoundsStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!plotBounds || !Number.isFinite(plotBounds.width) || plotBounds.width <= 40) {
      return undefined;
    }
    const leftPx = Math.round((Number.isFinite(plotBounds.left) ? plotBounds.left : 0) + 10);
    const widthPx = Math.round(Math.max(120, plotBounds.width - 20));
    return {
      left: `${leftPx}px`,
      width: `${widthPx}px`,
      right: 'auto',
    };
  }, [plotBounds?.left, plotBounds?.width]);

  return (
    <div
      className="chart-header-overlay"
      data-testid="chart-ohlc-header"
      style={overlayBoundsStyle}
    >
      <div className="chart-header-left">
        <div className="chart-symbol-meta">
          <span
            className="ohlc-avatar-chip"
            aria-hidden="true"
            style={{
              backgroundColor: avatarSpec.bg,
              color: avatarSpec.color,
              fontSize: avatarSpec.glyph.length > 2 ? '8px' : undefined,
            }}
          >
            {avatarSpec.glyph}
          </span>
          {showSymbol && (
            <span className="chart-symbol-title" data-testid="chart-header-symbol">
              {symbol}
            </span>
          )}
          {subtitleParts.length > 0 && (
            <span
              className="chart-symbol-subtitle"
              data-testid="chart-header-subtitle"
              style={isCompactMultiChartHeader ? { flexShrink: 0 } : undefined}
            >
              {subtitleParts.join(' · ')}
              {renkoBadge ? (
                <>
                  {' · '}
                  <span
                    role="button"
                    tabIndex={0}
                    data-testid="ohlc-renko-box-badge"
                    title="Click to configure Renko Box Size, ATR & Wicks"
                    style={{
                      cursor: 'pointer',
                      pointerEvents: 'auto',
                      textDecoration: 'underline dotted rgba(134, 137, 147, 0.55)',
                      textUnderlineOffset: 2,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      useAppStore.getState().setSettingsModalOpen(true, 'renko');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        useAppStore.getState().setSettingsModalOpen(true, 'renko');
                      }
                    }}
                  >
                    {renkoBadge}
                  </span>
                </>
              ) : null}
            </span>
          )}
          <div
            className={`market-status-pill ${marketStatus.isOpen ? 'open' : 'closed'}`}
            data-testid="market-status-pill"
            data-status={marketStatus.isOpen ? 'open' : 'closed'}
            title={marketStatus.tooltip}
            aria-label={marketStatus.tooltip}
          >
            <span className="market-status-dot" />
          </div>

          <div
            className={`symbol-ticker-actions ${!isCandleVisible ? 'is-hidden' : ''}`}
            data-testid="symbol-ticker-actions"
          >
            <button
              type="button"
              className={`ticker-action-btn ${!isCandleVisible ? 'active-hidden' : ''}`}
              data-testid="candle-visibility-toggle-btn"
              title={isCandleVisible ? 'Hide candles' : 'Show candles'}
              aria-label={isCandleVisible ? 'Hide candles' : 'Show candles'}
              onClick={(e) => {
                e.stopPropagation();
                toggleCandleVisibility();
              }}
            >
              {isCandleVisible ? <Eye size={13} /> : <EyeOff size={13} />}
            </button>
          </div>
        </div>

        {activeReadout ? (
          showAnyLegendNumber ? (
            <div
              className="ohlc-legend-values ohlc-pill-group"
              data-testid="ohlc-legend-values"
            >
              {showOhlc && (
                <>
                  <span className="ohlc-metric-chip">
                    <span style={{ color: 'var(--text-primary)' }}>O</span>
                    <span style={{ color: valueColor }} data-testid="ohlc-open">
                      {fmt(activeReadout.open)}
                    </span>
                  </span>
                  <span className="ohlc-metric-chip">
                    <span style={{ color: 'var(--text-primary)' }}>H</span>
                    <span style={{ color: valueColor }} data-testid="ohlc-high">
                      {fmt(activeReadout.high)}
                    </span>
                  </span>
                  <span className="ohlc-metric-chip">
                    <span style={{ color: 'var(--text-primary)' }}>L</span>
                    <span style={{ color: valueColor }} data-testid="ohlc-low">
                      {fmt(activeReadout.low)}
                    </span>
                  </span>
                </>
              )}
              {showCurrentPrice && (
                <span className="ohlc-metric-chip">
                  <span style={{ color: 'var(--text-primary)' }}>C</span>
                  <span style={{ color: valueColor, fontWeight: 600 }} data-testid="ohlc-close">
                    {fmt(activeReadout.close)}
                  </span>
                </span>
              )}
              {!isCompactMultiChartHeader && (showPriceChange || showPercentChange) && (
                <span className="ohlc-metric-chip" style={{ color: changeColor }} data-testid="ohlc-change">
                  {showPriceChange && `${changePrefix}${fmt(activeReadout.change)}`}
                  {showPriceChange && showPercentChange && ' '}
                  {showPercentChange &&
                    `(${pctPrefix}${typeof activeReadout.changePercent === 'number' && Number.isFinite(activeReadout.changePercent) ? activeReadout.changePercent.toFixed(2) : '0.00'}%)`}
                </span>
              )}
              {showBidAsk &&
                activeTickerSnapshot &&
                typeof activeTickerSnapshot.bidPrice === 'number' &&
                Number.isFinite(activeTickerSnapshot.bidPrice) &&
                typeof activeTickerSnapshot.askPrice === 'number' &&
                Number.isFinite(activeTickerSnapshot.askPrice) && (
                  <span
                    className="ohlc-metric-chip"
                    data-testid="ohlc-bid-ask"
                    style={{ marginLeft: 4, gap: 4 }}
                  >
                    <span style={{ color: 'var(--color-bearish)' }}>
                      B {fmt(activeTickerSnapshot.bidPrice)}
                    </span>
                    <span style={{ color: 'var(--text-muted)' }}>/</span>
                    <span style={{ color: 'var(--color-bullish)' }}>
                      A {fmt(activeTickerSnapshot.askPrice)}
                    </span>
                  </span>
                )}
            </div>
          ) : null
        ) : (
          showOhlc && (
            <div
              style={{
                fontSize: 11,
                color: 'var(--text-muted)',
                fontFamily: 'var(--font-ui)',
              }}
              data-testid="ohlc-no-data-label"
            >
              O — · H — · L — · C —
            </div>
          )
        )}
        <span
          id="ohlc-inline-trade-slot"
          style={{ display: 'inline-flex', alignItems: 'center', marginLeft: 4, pointerEvents: 'auto' }}
        />
      </div>

      {(showLiveStatus || (showVolume && !isForexOtcUnavailable && !isPerBrickVolumeDisabled && !isZeroQuoteOnlyVolume)) && (
        <div className="chart-status-volume-group" data-testid="chart-status-volume-group">
          {showLiveStatus && (storeIsReplayActive || streamState !== 'DISCONNECTED') && (
            <span
              data-testid="chart-stream-badge"
              className="chart-stream-badge"
              data-state={storeIsReplayActive ? 'REPLAY' : streamState}
              title={storeIsReplayActive ? 'Historical Bar Replay Active' : streamChannel ? `Channel: ${streamChannel}` : undefined}
              style={
                storeIsReplayActive
                  ? { background: 'rgba(41, 98, 255, 0.2)', color: '#60A5FA' }
                  : undefined
              }
            >
              {storeIsReplayActive
                ? 'REPLAY'
                : streamState === 'CONNECTED'
                  ? typeof window !== 'undefined' &&
                    Boolean(window.insiderview?.__isWebRuntime) &&
                    (brokerName.toUpperCase().includes('BINANCE') ||
                      Boolean(streamChannel && streamChannel.includes('@kline_')))
                    ? 'LIVE WS'
                    : 'LIVE REST'
                  : streamState}
            </span>
          )}
          {showVolume && !isForexOtcUnavailable && !isPerBrickVolumeDisabled && !isZeroQuoteOnlyVolume && (
            <span
              className="chart-volume-chip"
              data-testid="chart-volume-chip"
              data-degraded={isVolumeDegraded ? 'true' : undefined}
              title={volumeTooltip}
            >
              <span className="chart-vol-label">Vol</span>
              <span className="chart-vol-value" data-testid="ohlc-volume">
                {volumeText}
              </span>
            </span>
          )}
        </div>
      )}
    </div>
  );
});
