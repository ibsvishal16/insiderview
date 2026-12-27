import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Radar,
  RefreshCw,
  ShieldAlert,
  Snowflake,
  Zap,
} from 'lucide-react';
import {
  formatRadarAge,
  formatRadarQty,
  inferSafeBookTickSize,
  type LiquidityRadarFrame,
} from '../../chart-engine/liquidity-radar';
import { backendClient } from '../../services/backend-client';
import {
  buildAggregatedOrderBookView,
  l2MarketFeedHub,
  type AggregatedOrderBookRow,
} from '../../services/l2MarketFeedHub';
import { useAppStore } from '../../store/useAppStore';
import type {
  AppThemeId,
  OrderBookSnapshotView,
  TimeSalesTradeRecord,
  WideLiquidityBookSnapshot,
} from '../../types/market';
import { SuperDomLadderView } from './SuperDomLadderView';

type OrderBookViewMode = 'both' | 'bids' | 'asks';
type OrderBookDisplayMode = 'book' | 'dom';

const ORDERBOOK_DISPLAY_MODE_KEY = 'insiderview_orderbook_display_mode_v1';

function readInitialDisplayMode(): OrderBookDisplayMode {
  try {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem(ORDERBOOK_DISPLAY_MODE_KEY);
      if (saved === 'dom' || saved === 'book') return saved;
    }
  } catch {
    // Ignore storage errors
  }
  return 'book';
}

const AGG_MULTIPLIERS = [1, 2, 5, 10, 25, 50] as const;

interface BookPalette {
  bg: string;
  headerBg: string;
  surfaceBg: string;
  border: string;
  text: string;
  subText: string;
  bidText: string;
  bidBar: string;
  bidWallBar: string;
  bidGhostBar: string;
  askText: string;
  askBar: string;
  askWallBar: string;
  askGhostBar: string;
  spoofColor: string;
  spoofBg: string;
  icebergColor: string;
  icebergBg: string;
  accent: string;
  accentBg: string;
  spreadBg: string;
}

function getBookPalette(theme: AppThemeId): BookPalette {
  if (theme === 'light') {
    return {
      bg: '#FFFFFF',
      headerBg: '#F8FAFC',
      surfaceBg: '#F1F5F9',
      border: 'rgba(15, 23, 42, 0.12)',
      text: '#0F172A',
      subText: '#64748B',
      bidText: '#059669',
      bidBar: 'rgba(16, 185, 129, 0.16)',
      bidWallBar: 'rgba(5, 150, 105, 0.30)',
      bidGhostBar: 'rgba(16, 185, 129, 0.08)',
      askText: '#E11D48',
      askBar: 'rgba(244, 63, 94, 0.15)',
      askWallBar: 'rgba(225, 29, 72, 0.28)',
      askGhostBar: 'rgba(244, 63, 94, 0.08)',
      spoofColor: '#B45309',
      spoofBg: 'rgba(254, 243, 199, 0.95)',
      icebergColor: '#0284C7',
      icebergBg: 'rgba(224, 242, 254, 0.95)',
      accent: '#0284C7',
      accentBg: 'rgba(2, 132, 199, 0.12)',
      spreadBg: '#F8FAFC',
    };
  }
  if (theme === 'nebula') {
    return {
      bg: '#060917',
      headerBg: '#0A1026',
      surfaceBg: '#0E1533',
      border: 'rgba(124, 92, 255, 0.22)',
      text: '#F1F5F9',
      subText: '#8E9BB8',
      bidText: '#36D6B8',
      bidBar: 'rgba(54, 214, 184, 0.16)',
      bidWallBar: 'rgba(54, 214, 184, 0.34)',
      bidGhostBar: 'rgba(54, 214, 184, 0.09)',
      askText: '#F87185',
      askBar: 'rgba(248, 113, 133, 0.16)',
      askWallBar: 'rgba(248, 113, 133, 0.34)',
      askGhostBar: 'rgba(248, 113, 133, 0.09)',
      spoofColor: '#FBBF24',
      spoofBg: 'rgba(120, 53, 15, 0.42)',
      icebergColor: '#22D3EE',
      icebergBg: 'rgba(8, 51, 68, 0.52)',
      accent: '#36D6B8',
      accentBg: 'rgba(54, 214, 184, 0.14)',
      spreadBg: '#0B122A',
    };
  }
  return {
    bg: 'var(--bg-primary, #131722)',
    headerBg: 'var(--bg-secondary, #161B26)',
    surfaceBg: 'rgba(30, 41, 59, 0.48)',
    border: 'var(--border-color, #2A2E39)',
    text: 'var(--text-primary, #E2E8F0)',
    subText: 'var(--text-secondary, #848E9C)',
    bidText: '#26A69A',
    bidBar: 'rgba(38, 166, 154, 0.17)',
    bidWallBar: 'rgba(16, 185, 129, 0.34)',
    bidGhostBar: 'rgba(38, 166, 154, 0.09)',
    askText: '#EF5350',
    askBar: 'rgba(239, 83, 80, 0.17)',
    askWallBar: 'rgba(244, 63, 94, 0.34)',
    askGhostBar: 'rgba(239, 83, 80, 0.09)',
    spoofColor: '#F59E0B',
    spoofBg: 'rgba(120, 53, 15, 0.42)',
    icebergColor: '#38BDF8',
    icebergBg: 'rgba(8, 47, 73, 0.52)',
    accent: '#22D3EE',
    accentBg: 'rgba(34, 211, 238, 0.14)',
    spreadBg: 'rgba(15, 23, 42, 0.55)',
  };
}

function formatLadderPrice(price: number, precision: number): string {
  if (!Number.isFinite(price)) return '--';
  const clamped = Math.max(0, Math.min(8, precision));
  return price.toFixed(clamped);
}

export const OrderBookDockPanel: React.FC = () => {
  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const appTheme = useAppStore((s) => s.appTheme);
  const isReplayActive = useAppStore((s) => s.isReplayActive);
  const liquidityRadarSettings = useAppStore((s) => s.liquidityRadarSettings);
  const toggleLiquidityRadar = useAppStore((s) => s.toggleLiquidityRadar);

  const activeInstrument = useMemo(
    () =>
      instruments.find((i) => i.id === selectedInstrumentId) ||
      instruments.find((i) => i.symbol === selectedSymbol) ||
      null,
    [instruments, selectedInstrumentId, selectedSymbol],
  );

  const instrumentId = activeInstrument?.id || selectedInstrumentId || selectedSymbol;
  const instrumentSymbol = activeInstrument?.symbol || selectedSymbol || 'BTCUSDT';
  const pricePrecision = activeInstrument?.pricePrecision ?? 2;

  const [displayMode, setDisplayMode] = useState<OrderBookDisplayMode>(readInitialDisplayMode);
  const [viewMode, setViewMode] = useState<OrderBookViewMode>('both');
  const [aggMult, setAggMult] = useState<(typeof AGG_MULTIPLIERS)[number]>(1);
  const [signalsOpen, setSignalsOpen] = useState(false);
  const [resyncing, setResyncing] = useState(false);
  const [copiedPrice, setCopiedPrice] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [snapshot, setSnapshot] = useState<OrderBookSnapshotView | null>(null);
  const [radarFrame, setRadarFrame] = useState<LiquidityRadarFrame | null>(null);
  const [wideBook, setWideBook] = useState<WideLiquidityBookSnapshot | null>(null);
  const [trades, setTrades] = useState<TimeSalesTradeRecord[]>([]);

  const handleChangeDisplayMode = useCallback((next: OrderBookDisplayMode) => {
    setDisplayMode(next);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(ORDERBOOK_DISPLAY_MODE_KEY, next);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const palette = useMemo(() => getBookPalette(appTheme), [appTheme]);

  // Keep shared hub radar config synced
  useEffect(() => {
    if (!instrumentId || !instrumentSymbol) return;
    l2MarketFeedHub.updateRadarConfig(instrumentId, instrumentSymbol, {
      sensitivity: liquidityRadarSettings.sensitivity,
      ghostWindowSec: liquidityRadarSettings.ghostWindowSec,
      maxRailsPerSide: liquidityRadarSettings.maxRailsPerSide,
    });
  }, [
    instrumentId,
    instrumentSymbol,
    liquidityRadarSettings.sensitivity,
    liquidityRadarSettings.ghostWindowSec,
    liquidityRadarSettings.maxRailsPerSide,
  ]);

  // Subscribe to the shared coalesced L2 Hub (zero duplicate polling or duplicate Radar engines!)
  useEffect(() => {
    setSnapshot(null);
    setRadarFrame(null);
    setWideBook(null);
    setTrades([]);

    if (!instrumentId || !instrumentSymbol || isReplayActive) return;

    return l2MarketFeedHub.subscribe(
      {
        instrumentId,
        symbol: instrumentSymbol,
        dataProvider: activeInstrument?.dataProvider,
        needOrderBook: true,
        needTrades: displayMode === 'dom',
        needWideBook: displayMode === 'dom',
        radarConfig: {
          sensitivity: liquidityRadarSettings.sensitivity,
          ghostWindowSec: liquidityRadarSettings.ghostWindowSec,
          maxRailsPerSide: liquidityRadarSettings.maxRailsPerSide,
        },
      },
      (evt) => {
        if (evt.orderBook) setSnapshot(evt.orderBook);
        if (evt.radarFrame) setRadarFrame(evt.radarFrame);
        if (displayMode === 'dom') {
          if (evt.wideBook) setWideBook(evt.wideBook);
          if (evt.trades) setTrades(evt.trades);
        }
      },
    );
    // Config updates handled smoothly by updateRadarConfig above without re-subscribing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeInstrument?.dataProvider, displayMode, instrumentId, instrumentSymbol, isReplayActive]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleManualResync = useCallback(async () => {
    if (!instrumentId || !instrumentSymbol || resyncing || isReplayActive) return;
    setResyncing(true);
    try {
      await l2MarketFeedHub.resyncOrderBook(instrumentId, instrumentSymbol);
    } finally {
      setResyncing(false);
    }
  }, [instrumentId, instrumentSymbol, isReplayActive, resyncing]);

  const handleCopyPrice = useCallback((priceStr: string) => {
    try {
      void navigator.clipboard?.writeText(priceStr);
    } catch {
      // Ignore clipboard permission denials in non-secure test/iframe contexts
    }
    setCopiedPrice(priceStr);
    if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedPrice(null);
      copyTimerRef.current = null;
    }, 1200);
  }, []);

  const baseTickSize = useMemo(() => {
    if (snapshot && (snapshot.bids.length > 0 || snapshot.asks.length > 0)) {
      return inferSafeBookTickSize(
        snapshot.bids,
        snapshot.asks,
        activeInstrument?.pipSize && activeInstrument.pipSize > 0
          ? Math.min(activeInstrument.pipSize, snapshot.tickSize || activeInstrument.pipSize)
          : snapshot.tickSize,
      );
    }
    if (activeInstrument?.pipSize && activeInstrument.pipSize > 0) {
      return activeInstrument.pipSize;
    }
    return Number((10 ** -Math.min(pricePrecision, 6)).toFixed(6));
  }, [activeInstrument?.pipSize, pricePrecision, snapshot]);

  const effectiveAggStep = useMemo(() => {
    if (aggMult <= 1) return 0;
    return Number((baseTickSize * aggMult).toPrecision(6));
  }, [aggMult, baseTickSize]);

  const rowLimit = viewMode === 'both' ? 18 : 36;

  // Instant 0ms client-side aggregation that preserves Ghost Shadows, Spoofs, Icebergs & Order Counts!
  const aggregated = useMemo(
    () => buildAggregatedOrderBookView(snapshot, radarFrame, effectiveAggStep, rowLimit),
    [effectiveAggStep, radarFrame, rowLimit, snapshot],
  );

  const totalBidQty = snapshot?.totalBidQty ?? 0;
  const totalAskQty = snapshot?.totalAskQty ?? 0;
  const totalBookQty = totalBidQty + totalAskQty;
  const bidPct = totalBookQty > 0 ? (totalBidQty / totalBookQty) * 100 : 50;
  const askPct = 100 - bidPct;

  const isUnavailable =
    !isReplayActive &&
    snapshot != null &&
    (snapshot.status === 'UNAVAILABLE' ||
      (snapshot.bids.length === 0 && snapshot.asks.length === 0));

  const isStale =
    !isReplayActive &&
    snapshot != null &&
    (snapshot.status === 'STALE' || snapshot.status === 'RESYNCING');

  const statusBadgeText = isReplayActive
    ? 'REPLAY'
    : !snapshot
      ? 'SYNC…'
      : isUnavailable
        ? 'L2 N/A'
        : isStale
          ? 'STALE'
          : snapshot.depthCapability === 'SHALLOW_5'
            ? 'L2 · 5'
            : 'L2 LIVE';

  const statusBadgeColor =
    isReplayActive || isUnavailable
      ? palette.subText
      : !snapshot || isStale
        ? palette.spoofColor
        : palette.bidText;

  const renderDepthRow = (row: AggregatedOrderBookRow, side: 'BID' | 'ASK') => {
    const livePct = Math.min(100, Math.max(2, (row.quantity / aggregated.maxRowQty) * 100));
    const hasGhost = row.ghostPeakQty > row.quantity * 1.15;
    const ghostPct = hasGhost
      ? Math.min(100, (row.ghostPeakQty / aggregated.maxRowQty) * 100)
      : 0;

    const deltaSign =
      Math.abs(row.recentDeltaQty) >= aggregated.maxRowQty * 0.08
        ? row.recentDeltaQty > 0
          ? '+'
          : '-'
        : '';

    const formattedPrice = formatLadderPrice(row.price, pricePrecision);
    const tooltipParts = [
      `${side} @ ${formattedPrice} (click to copy)`,
      `Size: ${formatRadarQty(row.quantity)}`,
      `Cum: ${formatRadarQty(row.total)}`,
    ];
    if (typeof row.orderCount === 'number' && row.orderCount > 0) {
      tooltipParts.push(`Orders: ${row.orderCount}`);
    }
    if (hasGhost) tooltipParts.push(`Ghost Peak: ${formatRadarQty(row.ghostPeakQty)}`);
    if (row.hasSpoofGhost) {
      tooltipParts.push(`⚡ PULLED -${row.pulledPct}% (-${formatRadarQty(row.pulledQty)})`);
    }
    if (row.isIceberg) tooltipParts.push('❄ ICEBERG Absorbing');
    if (row.isWall && row.ageMs >= 1000) tooltipParts.push(`Wall Age: ${formatRadarAge(row.ageMs)}`);

    const barFill = row.isIceberg
      ? palette.icebergBg
      : side === 'BID'
        ? row.isWall
          ? palette.bidWallBar
          : palette.bidBar
        : row.isWall
          ? palette.askWallBar
          : palette.askBar;

    return (
      <div
        key={`${side}-${row.price}`}
        data-testid={`orderbook-row-${side.toLowerCase()}`}
        title={tooltipParts.join(' · ')}
        onClick={() => handleCopyPrice(formattedPrice)}
        style={{
          position: 'relative',
          display: 'grid',
          gridTemplateColumns: 'minmax(74px, 1.05fr) minmax(56px, 0.85fr) minmax(56px, 0.85fr)',
          alignItems: 'center',
          height: 21,
          padding: '0 8px',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontVariantNumeric: 'tabular-nums',
          fontSize: 11,
          lineHeight: '21px',
          overflow: 'hidden',
          cursor: 'pointer',
          borderLeft: row.hasSpoofGhost
            ? `2px solid ${palette.spoofColor}`
            : row.isIceberg
              ? `2px solid ${palette.icebergColor}`
              : row.isWall
                ? `2px solid ${side === 'BID' ? palette.bidText : palette.askText}`
                : '2px solid transparent',
        }}
      >
        {hasGhost && (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              top: 1,
              bottom: 1,
              right: 0,
              width: `${ghostPct.toFixed(1)}%`,
              backgroundColor: side === 'BID' ? palette.bidGhostBar : palette.askGhostBar,
              borderLeft: `1px dashed ${row.hasSpoofGhost ? palette.spoofColor : side === 'BID' ? palette.bidText : palette.askText}`,
              pointerEvents: 'none',
            }}
          />
        )}

        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 1,
            bottom: 1,
            right: 0,
            width: `${livePct.toFixed(1)}%`,
            backgroundColor: barFill,
            pointerEvents: 'none',
            transition: 'width 120ms ease-out',
          }}
        />

        <span
          style={{
            position: 'relative',
            zIndex: 1,
            color: side === 'BID' ? palette.bidText : palette.askText,
            fontWeight: row.isWall || row.isIceberg ? 700 : 600,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            whiteSpace: 'nowrap',
          }}
        >
          <span>{formattedPrice}</span>
          {row.hasSpoofGhost && (
            <span
              data-testid="orderbook-spoof-tag"
              style={{
                fontSize: 9,
                padding: '0 3px',
                borderRadius: 3,
                backgroundColor: palette.spoofBg,
                color: palette.spoofColor,
                fontWeight: 700,
                lineHeight: '14px',
              }}
            >
              ⚡-{row.pulledPct}%
            </span>
          )}
          {!row.hasSpoofGhost && row.isIceberg && (
            <span
              data-testid="orderbook-iceberg-tag"
              style={{
                fontSize: 9,
                padding: '0 3px',
                borderRadius: 3,
                backgroundColor: palette.icebergBg,
                color: palette.icebergColor,
                fontWeight: 700,
                lineHeight: '14px',
              }}
            >
              ❄ICE
            </span>
          )}
        </span>

        <span
          style={{
            position: 'relative',
            zIndex: 1,
            textAlign: 'right',
            color: palette.text,
            fontWeight: row.isWall ? 700 : 500,
          }}
        >
          {formatRadarQty(row.quantity)}
          {deltaSign && (
            <span
              style={{
                marginLeft: 2,
                fontSize: 9.5,
                fontWeight: 700,
                color: deltaSign === '+' ? palette.icebergColor : palette.spoofColor,
              }}
            >
              {deltaSign}
            </span>
          )}
        </span>

        <span
          style={{
            position: 'relative',
            zIndex: 1,
            textAlign: 'right',
            color: palette.subText,
            fontSize: 10.5,
          }}
        >
          {formatRadarQty(row.total)}
        </span>
      </div>
    );
  };

  const spoofsCount = radarFrame?.summary.recentSpoofsCount ?? 0;
  const icebergsCount = radarFrame?.summary.activeIcebergsCount ?? 0;
  const wallsCount = radarFrame?.summary.activeWallsCount ?? 0;

  return (
    <div
      className="orderbook-dock-panel"
      data-testid="orderbook-dock-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        backgroundColor: palette.bg,
        color: palette.text,
        fontSize: 12,
        overflow: 'hidden',
      }}
    >
      {/* Symbol & Controls Header */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: '8px 10px',
          backgroundColor: palette.headerBg,
          borderBottom: `1px solid ${palette.border}`,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span
              data-testid="orderbook-active-symbol"
              style={{
                fontWeight: 700,
                fontSize: 12,
                letterSpacing: '0.02em',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {instrumentSymbol}
            </span>
            <span
              data-testid="orderbook-status-badge"
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                border: `1px solid ${palette.border}`,
                color: statusBadgeColor,
                whiteSpace: 'nowrap',
              }}
            >
              {statusBadgeText}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {/* Book | DOM Segmented Switch */}
            <div
              role="tablist"
              aria-label="Order Book Display Style"
              style={{
                display: 'inline-flex',
                borderRadius: 5,
                border: `1px solid ${palette.border}`,
                backgroundColor: palette.surfaceBg,
                padding: 1,
              }}
            >
              {(['book', 'dom'] as const).map((dm) => {
                const active = displayMode === dm;
                return (
                  <button
                    key={dm}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`orderbook-display-${dm}`}
                    title={
                      dm === 'dom'
                        ? 'SuperDOM Price Ladder (Fixed ticks + 1-Click Trading)'
                        : 'Classic Split Order Book'
                    }
                    onClick={() => handleChangeDisplayMode(dm)}
                    style={{
                      padding: '1px 6px',
                      borderRadius: 4,
                      border: 'none',
                      fontSize: 9.5,
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      cursor: 'pointer',
                      backgroundColor: active ? palette.accentBg : 'transparent',
                      color: active ? palette.accent : palette.subText,
                    }}
                  >
                    {dm === 'dom' ? 'DOM' : 'Book'}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              data-testid="orderbook-toggle-chart-radar"
              title={
                liquidityRadarSettings.enabled
                  ? 'Chart Liquidity Radar is ON (click to disable)'
                  : 'Sync Ghost-Shadow DOM & Whale Rails on Chart'
              }
              onClick={() => {
                toggleLiquidityRadar();
                void backendClient.saveChartSettings();
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 6px',
                borderRadius: 5,
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
                border: `1px solid ${liquidityRadarSettings.enabled ? palette.accent : palette.border}`,
                backgroundColor: liquidityRadarSettings.enabled ? palette.accentBg : 'transparent',
                color: liquidityRadarSettings.enabled ? palette.accent : palette.subText,
              }}
            >
              <Radar size={11} />
              <span>Radar</span>
            </button>

            <button
              type="button"
              data-testid="orderbook-resync-btn"
              title="Resync L2 Order Book"
              aria-label="Resync L2 Order Book"
              onClick={() => void handleManualResync()}
              disabled={resyncing || isReplayActive}
              style={{
                background: 'none',
                border: `1px solid ${palette.border}`,
                borderRadius: 5,
                padding: 3,
                color: palette.subText,
                cursor: resyncing || isReplayActive ? 'not-allowed' : 'pointer',
                display: 'inline-flex',
                opacity: resyncing ? 0.5 : 1,
              }}
            >
              <RefreshCw size={12} />
            </button>
          </div>
        </div>

        {/* View Mode + Instant Tick Grouping Row (Classic Book Mode only) */}
        {displayMode === 'book' && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <div style={{ display: 'inline-flex', gap: 3 }}>
              {(['both', 'bids', 'asks'] as const).map((mode) => {
                const active = viewMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    data-testid={`orderbook-mode-${mode}`}
                    onClick={() => setViewMode(mode)}
                    style={{
                      padding: '2px 7px',
                      borderRadius: 4,
                      fontSize: 10.5,
                      fontWeight: 600,
                      textTransform: 'capitalize',
                      cursor: 'pointer',
                      border: `1px solid ${active ? palette.accent : palette.border}`,
                      backgroundColor: active ? palette.accentBg : 'transparent',
                      color: active ? palette.accent : palette.subText,
                    }}
                  >
                    {mode}
                  </button>
                );
              })}
            </div>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: palette.subText }}>
              <span>Step</span>
              <select
                aria-label="Order Book Tick Grouping"
                data-testid="orderbook-agg-select"
                value={aggMult}
                onChange={(e) => setAggMult(Number(e.target.value) as (typeof AGG_MULTIPLIERS)[number])}
                style={{
                  backgroundColor: palette.surfaceBg,
                  color: palette.text,
                  border: `1px solid ${palette.border}`,
                  borderRadius: 4,
                  fontSize: 10.5,
                  padding: '1px 4px',
                  cursor: 'pointer',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                }}
              >
                {AGG_MULTIPLIERS.map((m) => (
                  <option key={m} value={m}>
                    {m === 1
                      ? `${Number(baseTickSize.toPrecision(4))}`
                      : `${Number((baseTickSize * m).toPrecision(4))} (${m}×)`}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {/* Bid / Ask Book Imbalance Pressure Bar */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 10,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            }}
          >
            <span style={{ color: palette.bidText, fontWeight: 700 }}>B {bidPct.toFixed(1)}%</span>
            <span style={{ color: palette.subText, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {wallsCount > 0 && <span>{wallsCount}W</span>}
              {spoofsCount > 0 && (
                <span style={{ color: palette.spoofColor, fontWeight: 700 }}>⚡{spoofsCount}</span>
              )}
              {icebergsCount > 0 && (
                <span style={{ color: palette.icebergColor, fontWeight: 700 }}>❄{icebergsCount}</span>
              )}
            </span>
            <span style={{ color: palette.askText, fontWeight: 700 }}>{askPct.toFixed(1)}% A</span>
          </div>
          <div
            style={{
              display: 'flex',
              height: 4,
              borderRadius: 999,
              overflow: 'hidden',
              backgroundColor: palette.surfaceBg,
            }}
          >
            <div
              style={{
                width: `${bidPct.toFixed(1)}%`,
                backgroundColor: palette.bidText,
                transition: 'width 180ms ease',
              }}
            />
            <div
              style={{
                width: `${askPct.toFixed(1)}%`,
                backgroundColor: palette.askText,
                transition: 'width 180ms ease',
              }}
            />
          </div>
        </div>
      </div>

      {/* Column Headers (Classic Book Mode only — SuperDOM renders its own 5-col ladder header) */}
      {displayMode === 'book' && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(74px, 1.05fr) minmax(56px, 0.85fr) minmax(56px, 0.85fr)',
            padding: '4px 10px',
            fontSize: 10,
            fontWeight: 600,
            color: palette.subText,
            borderBottom: `1px solid ${palette.border}`,
            flexShrink: 0,
          }}
        >
          <span>Price</span>
          <span style={{ textAlign: 'right' }}>Size</span>
          <span style={{ textAlign: 'right' }}>Total</span>
        </div>
      )}

      {/* Body */}
      {isReplayActive ? (
        <div
          data-testid="orderbook-replay-notice"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
            textAlign: 'center',
            gap: 8,
            color: palette.subText,
          }}
        >
          <ShieldAlert size={22} />
          <div style={{ fontWeight: 700, color: palette.text }}>Paused in Bar Replay</div>
          <div style={{ fontSize: 11, lineHeight: 1.45 }}>
            Live L2 order book is paused while Bar Replay is active so future depth cannot leak into historical practice.
          </div>
        </div>
      ) : isUnavailable ? (
        <div
          data-testid="orderbook-unavailable-state"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
            textAlign: 'center',
            gap: 8,
            color: palette.subText,
          }}
        >
          <ShieldAlert size={22} />
          <div style={{ fontWeight: 700, color: palette.text }}>L2 Order Book Unavailable</div>
          <div style={{ fontSize: 11, lineHeight: 1.45 }}>
            {snapshot?.statusReason ||
              'This instrument feed does not publish live L2 depth. Switch to Crypto (Binance) or NSE L2 instruments.'}
          </div>
        </div>
      ) : displayMode === 'dom' ? (
        <SuperDomLadderView
          instrument={activeInstrument}
          instrumentId={instrumentId}
          instrumentSymbol={instrumentSymbol}
          pricePrecision={pricePrecision}
          baseTickSize={baseTickSize}
          snapshot={snapshot}
          radarFrame={radarFrame}
          wideBook={wideBook}
          trades={trades}
          palette={palette}
          appTheme={appTheme}
          onCopyPrice={handleCopyPrice}
        />
      ) : (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {(viewMode === 'both' || viewMode === 'asks') && (
            <div
              data-testid="orderbook-asks-list"
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: viewMode === 'both' ? 'flex-end' : 'flex-start',
              }}
            >
              {aggregated.asks.map((row) => renderDepthRow(row, 'ASK'))}
            </div>
          )}

          {/* Spread / Midpoint Center Bar */}
          <div
            data-testid="orderbook-spread-bar"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '5px 10px',
              backgroundColor: palette.spreadBg,
              borderTop: `1px solid ${palette.border}`,
              borderBottom: `1px solid ${palette.border}`,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              flexShrink: 0,
            }}
          >
            <span style={{ fontWeight: 700, fontSize: 13, color: palette.text }}>
              {aggregated.midpoint != null
                ? formatLadderPrice(aggregated.midpoint, pricePrecision)
                : '--'}
            </span>
            {copiedPrice ? (
              <span
                data-testid="orderbook-copied-toast"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 10,
                  fontWeight: 700,
                  color: palette.accent,
                }}
              >
                <Check size={11} />
                Copied {copiedPrice}
              </span>
            ) : (
              <span style={{ fontSize: 10.5, color: palette.subText }}>
                Spread{' '}
                <strong style={{ color: palette.text }}>
                  {aggregated.spread != null
                    ? formatLadderPrice(aggregated.spread, pricePrecision)
                    : '--'}
                </strong>
                {aggregated.spreadPct != null && Number.isFinite(aggregated.spreadPct)
                  ? ` (${aggregated.spreadPct.toFixed(3)}%)`
                  : ''}
              </span>
            )}
          </div>

          {(viewMode === 'both' || viewMode === 'bids') && (
            <div
              data-testid="orderbook-bids-list"
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              {aggregated.bids.map((row) => renderDepthRow(row, 'BID'))}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Bottom Signal Bar: Spoof Pulls & Icebergs Only */}
      <div
        style={{
          borderTop: `1px solid ${palette.border}`,
          backgroundColor: palette.headerBg,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <button
          type="button"
          data-testid="orderbook-drawer-signals"
          aria-expanded={signalsOpen}
          onClick={() => setSignalsOpen((v) => !v)}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            width: '100%',
            padding: '5px 10px',
            background: 'none',
            border: 'none',
            color: spoofsCount + icebergsCount > 0 ? palette.text : palette.subText,
            fontSize: 10.5,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>Spoof &amp; Iceberg Radar ({spoofsCount + icebergsCount})</span>
            {spoofsCount > 0 && (
              <span style={{ color: palette.spoofColor, fontWeight: 700 }}>⚡{spoofsCount}</span>
            )}
            {icebergsCount > 0 && (
              <span style={{ color: palette.icebergColor, fontWeight: 700 }}>❄{icebergsCount}</span>
            )}
          </span>
          {signalsOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        </button>

        {signalsOpen && (
          <div
            data-testid="orderbook-signals-body"
            style={{
              maxHeight: 135,
              overflowY: 'auto',
              borderTop: `1px solid ${palette.border}`,
              backgroundColor: palette.bg,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              fontVariantNumeric: 'tabular-nums',
              fontSize: 10.5,
            }}
          >
            {spoofsCount === 0 && icebergsCount === 0 ? (
              <div style={{ padding: '10px', color: palette.subText, textAlign: 'center', fontFamily: 'inherit' }}>
                No spoof pulls or icebergs detected in the last {liquidityRadarSettings.ghostWindowSec}s.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '4px 8px' }}>
                {(radarFrame?.spoofGhosts ?? []).map((g) => (
                  <div
                    key={g.id}
                    data-testid="orderbook-signal-spoof"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '3px 6px',
                      borderRadius: 4,
                      backgroundColor: palette.spoofBg,
                      color: palette.spoofColor,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 700 }}>
                      <Zap size={10} />
                      {g.side} {formatLadderPrice(g.price, pricePrecision)}
                    </span>
                    <span>
                      -{g.pulledPct}% (-{formatRadarQty(g.pulledQty)})
                    </span>
                  </div>
                ))}
                {(radarFrame?.whaleRails ?? [])
                  .filter((r) => r.status === 'ICEBERG')
                  .map((r) => (
                    <div
                      key={`ice-${r.tickIdx}`}
                      data-testid="orderbook-signal-iceberg"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '3px 6px',
                        borderRadius: 4,
                        backgroundColor: palette.icebergBg,
                        color: palette.icebergColor,
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 700 }}>
                        <Snowflake size={10} />
                        {r.side} {formatLadderPrice(r.price, pricePrecision)}
                      </span>
                      <span>
                        {formatRadarQty(r.qty)} ({formatRadarQty(r.absorbedQty)} abs)
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
