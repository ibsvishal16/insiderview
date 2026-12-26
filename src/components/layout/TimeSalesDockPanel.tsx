import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Flame, Pause, Play, RefreshCw, ShieldAlert } from 'lucide-react';
import { formatRadarQty } from '../../chart-engine/liquidity-radar';
import { l2MarketFeedHub } from '../../services/l2MarketFeedHub';
import { useAppStore } from '../../store/useAppStore';
import type { AppThemeId, TimeSalesTradeRecord } from '../../types/market';

type TapeSideFilter = 'ALL' | 'BUY' | 'SELL';

interface TapePalette {
  bg: string;
  headerBg: string;
  surfaceBg: string;
  border: string;
  text: string;
  subText: string;
  buyText: string;
  buyWhaleBg: string;
  sellText: string;
  sellWhaleBg: string;
  accent: string;
  accentBg: string;
  whaleTagBg: string;
  whaleTagText: string;
}

function getTapePalette(theme: AppThemeId): TapePalette {
  if (theme === 'light') {
    return {
      bg: '#FFFFFF',
      headerBg: '#F8FAFC',
      surfaceBg: '#F1F5F9',
      border: 'rgba(15, 23, 42, 0.12)',
      text: '#0F172A',
      subText: '#64748B',
      buyText: '#059669',
      buyWhaleBg: 'rgba(16, 185, 129, 0.14)',
      sellText: '#E11D48',
      sellWhaleBg: 'rgba(244, 63, 94, 0.13)',
      accent: '#0284C7',
      accentBg: 'rgba(2, 132, 199, 0.12)',
      whaleTagBg: 'rgba(254, 243, 199, 0.96)',
      whaleTagText: '#B45309',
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
      buyText: '#36D6B8',
      buyWhaleBg: 'rgba(54, 214, 184, 0.16)',
      sellText: '#F87185',
      sellWhaleBg: 'rgba(248, 113, 133, 0.16)',
      accent: '#36D6B8',
      accentBg: 'rgba(54, 214, 184, 0.14)',
      whaleTagBg: 'rgba(120, 53, 15, 0.48)',
      whaleTagText: '#FBBF24',
    };
  }
  return {
    bg: 'var(--bg-primary, #131722)',
    headerBg: 'var(--bg-secondary, #161B26)',
    surfaceBg: 'rgba(30, 41, 59, 0.48)',
    border: 'var(--border-color, #2A2E39)',
    text: 'var(--text-primary, #E2E8F0)',
    subText: 'var(--text-secondary, #848E9C)',
    buyText: '#26A69A',
    buyWhaleBg: 'rgba(16, 185, 129, 0.16)',
    sellText: '#EF5350',
    sellWhaleBg: 'rgba(244, 63, 94, 0.16)',
    accent: '#22D3EE',
    accentBg: 'rgba(34, 211, 238, 0.14)',
    whaleTagBg: 'rgba(120, 53, 15, 0.45)',
    whaleTagText: '#F59E0B',
  };
}

function formatTapePrice(price: number, precision: number): string {
  if (!Number.isFinite(price)) return '--';
  return price.toFixed(Math.max(0, Math.min(8, precision)));
}

function formatTapeTime(tsMs: number): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '--:--:--';
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function computeMedianQty(trades: ReadonlyArray<TimeSalesTradeRecord>): number {
  if (trades.length === 0) return 0;
  const qtys = trades
    .map((t) => t.quantity)
    .filter((q) => Number.isFinite(q) && q > 0)
    .sort((a, b) => a - b);
  if (qtys.length === 0) return 0;
  const mid = Math.floor(qtys.length / 2);
  return qtys.length % 2 === 0 ? (qtys[mid - 1] + qtys[mid]) / 2 : qtys[mid];
}

export const TimeSalesDockPanel: React.FC = () => {
  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const appTheme = useAppStore((s) => s.appTheme);
  const isReplayActive = useAppStore((s) => s.isReplayActive);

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

  const [sideFilter, setSideFilter] = useState<TapeSideFilter>('ALL');
  const [bigOnly, setBigOnly] = useState(false);
  const [minQtyInput, setMinQtyInput] = useState('');
  const [paused, setPaused] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [visibleTrades, setVisibleTrades] = useState<TimeSalesTradeRecord[]>([]);
  const [queuedCount, setQueuedCount] = useState(0);
  const [tradesPerSec, setTradesPerSec] = useState(0);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const latestHubTradesRef = useRef<TimeSalesTradeRecord[]>([]);
  const frozenHeadIdRef = useRef<string | null>(null);

  const palette = useMemo(() => getTapePalette(appTheme), [appTheme]);

  // Subscribe to the shared coalesced L2 & Tape Feed Hub (needOrderBook: false -> never polls depth!)
  useEffect(() => {
    setVisibleTrades([]);
    latestHubTradesRef.current = [];
    frozenHeadIdRef.current = null;
    setQueuedCount(0);
    setTradesPerSec(0);
    setAvailable(null);
    setUnavailableReason(null);
    setPaused(false);

    if (!instrumentId || !instrumentSymbol || isReplayActive) return;

    return l2MarketFeedHub.subscribe(
      {
        instrumentId,
        symbol: instrumentSymbol,
        needOrderBook: false,
        needTrades: true,
      },
      (evt) => {
        setAvailable(evt.tradesAvailable);
        setUnavailableReason(evt.tradesUnavailableReason);
        setTradesPerSec(evt.tradesPerSec);
        latestHubTradesRef.current = evt.trades;

        if (pausedRef.current) {
          const headId = frozenHeadIdRef.current;
          if (!headId) {
            setQueuedCount(evt.trades.length);
          } else {
            const idx = evt.trades.findIndex((t) => t.tradeId === headId);
            setQueuedCount(idx === -1 ? evt.trades.length : idx);
          }
          return;
        }

        setVisibleTrades(evt.trades);
      },
    );
  }, [instrumentId, instrumentSymbol, isReplayActive]);

  const handleTogglePause = useCallback(() => {
    setPaused((wasPaused) => {
      if (wasPaused) {
        // Resuming: immediately catch up to full live buffer with zero gaps!
        frozenHeadIdRef.current = null;
        setQueuedCount(0);
        setVisibleTrades(latestHubTradesRef.current);
        return false;
      }
      // Freezing: pin current head tradeId so we can count queued prints cleanly
      frozenHeadIdRef.current = latestHubTradesRef.current[0]?.tradeId ?? null;
      setQueuedCount(0);
      return true;
    });
  }, []);

  const handleManualRefresh = useCallback(async () => {
    if (refreshing || isReplayActive || !instrumentId || !instrumentSymbol) return;
    setRefreshing(true);
    try {
      await l2MarketFeedHub.refreshTrades(instrumentId, instrumentSymbol);
    } finally {
      setRefreshing(false);
    }
  }, [instrumentId, instrumentSymbol, isReplayActive, refreshing]);

  const medianQty = useMemo(() => computeMedianQty(visibleTrades), [visibleTrades]);
  const bigThreshold = medianQty > 0 ? medianQty * 3 : 0;

  const parsedMinQty = useMemo(() => {
    const n = Number(minQtyInput.trim());
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [minQtyInput]);

  const { buyVol, sellVol, netDelta, buyPct, sellPct, whaleCount } = useMemo(() => {
    let b = 0;
    let s = 0;
    let whales = 0;
    for (let i = 0; i < visibleTrades.length; i++) {
      const tr = visibleTrades[i];
      if (tr.aggressorSide === 'BUY') b += tr.quantity;
      else if (tr.aggressorSide === 'SELL') s += tr.quantity;
      if (bigThreshold > 0 && tr.quantity >= bigThreshold) whales += 1;
    }
    const tot = b + s;
    const bp = tot > 0 ? (b / tot) * 100 : 50;
    return {
      buyVol: b,
      sellVol: s,
      netDelta: b - s,
      buyPct: bp,
      sellPct: 100 - bp,
      whaleCount: whales,
    };
  }, [bigThreshold, visibleTrades]);

  const filteredTrades = useMemo(() => {
    return visibleTrades.filter((tr) => {
      if (sideFilter !== 'ALL' && tr.aggressorSide !== sideFilter) return false;
      if (bigOnly && bigThreshold > 0 && tr.quantity < bigThreshold) return false;
      if (parsedMinQty > 0 && tr.quantity < parsedMinQty) return false;
      return true;
    });
  }, [bigOnly, bigThreshold, parsedMinQty, sideFilter, visibleTrades]);

  const statusText = isReplayActive
    ? 'REPLAY'
    : paused
      ? queuedCount > 0
        ? `PAUSED (+${queuedCount})`
        : 'PAUSED'
      : available === null
        ? 'SYNC…'
        : available === false
          ? 'TAPE N/A'
          : 'TAPE LIVE';

  const statusColor =
    isReplayActive || available === false
      ? palette.subText
      : paused || available === null
        ? palette.whaleTagText
        : palette.buyText;

  return (
    <div
      className="timesales-dock-panel"
      data-testid="timesales-dock-panel"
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
      {/* Header Controls */}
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
              data-testid="timesales-active-symbol"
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
              data-testid="timesales-status-badge"
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                border: `1px solid ${palette.border}`,
                color: statusColor,
                whiteSpace: 'nowrap',
              }}
            >
              {statusText}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              data-testid="timesales-pause-btn"
              title={paused ? 'Resume Live Tape & Catch Up' : 'Freeze Tape Stream'}
              disabled={isReplayActive}
              onClick={handleTogglePause}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '2px 6px',
                borderRadius: 5,
                fontSize: 10,
                fontWeight: 700,
                cursor: isReplayActive ? 'not-allowed' : 'pointer',
                border: `1px solid ${paused ? palette.whaleTagText : palette.border}`,
                backgroundColor: paused ? palette.whaleTagBg : 'transparent',
                color: paused ? palette.whaleTagText : palette.subText,
              }}
            >
              {paused ? <Play size={10} /> : <Pause size={10} />}
              <span>{paused ? 'Resume' : 'Freeze'}</span>
            </button>

            <button
              type="button"
              data-testid="timesales-refresh-btn"
              title="Refresh Time & Sales"
              aria-label="Refresh Time & Sales"
              disabled={refreshing || isReplayActive}
              onClick={() => void handleManualRefresh()}
              style={{
                background: 'none',
                border: `1px solid ${palette.border}`,
                borderRadius: 5,
                padding: 3,
                color: palette.subText,
                cursor: refreshing || isReplayActive ? 'not-allowed' : 'pointer',
                display: 'inline-flex',
                opacity: refreshing ? 0.5 : 1,
              }}
            >
              <RefreshCw size={12} />
            </button>
          </div>
        </div>

        {/* Filters Row */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 5, flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', gap: 3 }}>
            {(['ALL', 'BUY', 'SELL'] as const).map((side) => {
              const active = sideFilter === side;
              const activeColor =
                side === 'BUY' ? palette.buyText : side === 'SELL' ? palette.sellText : palette.accent;
              return (
                <button
                  key={side}
                  type="button"
                  data-testid={`timesales-filter-${side.toLowerCase()}`}
                  onClick={() => setSideFilter(side)}
                  style={{
                    padding: '2px 6px',
                    borderRadius: 4,
                    fontSize: 10,
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: `1px solid ${active ? activeColor : palette.border}`,
                    backgroundColor: active ? palette.accentBg : 'transparent',
                    color: active ? activeColor : palette.subText,
                  }}
                >
                  {side === 'ALL' ? 'All' : side === 'BUY' ? 'Buy' : 'Sell'}
                </button>
              );
            })}
            <button
              type="button"
              data-testid="timesales-filter-big"
              title="Show Institutional Big Prints Only (≥ 3× median)"
              onClick={() => setBigOnly((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: '2px 6px',
                borderRadius: 4,
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
                border: `1px solid ${bigOnly ? palette.whaleTagText : palette.border}`,
                backgroundColor: bigOnly ? palette.whaleTagBg : 'transparent',
                color: bigOnly ? palette.whaleTagText : palette.subText,
              }}
            >
              <Flame size={10} />
              <span>Big</span>
            </button>
          </div>

          <input
            type="number"
            min="0"
            step="any"
            placeholder="Min qty"
            aria-label="Minimum trade size"
            data-testid="timesales-min-qty-input"
            value={minQtyInput}
            onChange={(e) => setMinQtyInput(e.target.value)}
            style={{
              width: 66,
              padding: '2px 5px',
              borderRadius: 4,
              border: `1px solid ${palette.border}`,
              backgroundColor: palette.surfaceBg,
              color: palette.text,
              fontSize: 10.5,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            }}
          />
        </div>

        {/* Rolling Aggressor Delta Pressure Bar + Tape Velocity */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div
            data-testid="timesales-delta-summary"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 10,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            }}
          >
            <span style={{ color: palette.buyText, fontWeight: 700 }}>
              B {formatRadarQty(buyVol)} ({buyPct.toFixed(0)}%)
            </span>
            <span
              style={{
                color: netDelta >= 0 ? palette.buyText : palette.sellText,
                fontWeight: 700,
              }}
            >
              Δ {netDelta >= 0 ? '+' : '-'}
              {formatRadarQty(Math.abs(netDelta))}
            </span>
            <span style={{ color: palette.sellText, fontWeight: 700 }}>
              {sellPct.toFixed(0)}% S ({formatRadarQty(sellVol)})
            </span>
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
                width: `${buyPct.toFixed(1)}%`,
                backgroundColor: palette.buyText,
                transition: 'width 180ms ease',
              }}
            />
            <div
              style={{
                width: `${sellPct.toFixed(1)}%`,
                backgroundColor: palette.sellText,
                transition: 'width 180ms ease',
              }}
            />
          </div>
          <div
            style={{
              fontSize: 9.5,
              color: palette.subText,
              display: 'flex',
              justifyContent: 'space-between',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            }}
          >
            <span>
              {filteredTrades.length} prints
              {tradesPerSec > 0 ? ` · ${tradesPerSec} t/s` : ''}
            </span>
            {whaleCount > 0 && (
              <span style={{ color: palette.whaleTagText, fontWeight: 700 }}>
                {whaleCount} big (≥{formatRadarQty(bigThreshold)})
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Column Headers */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '64px minmax(72px, 1fr) minmax(56px, 0.85fr)',
          padding: '4px 10px',
          fontSize: 10,
          fontWeight: 600,
          color: palette.subText,
          borderBottom: `1px solid ${palette.border}`,
          flexShrink: 0,
        }}
      >
        <span>Time</span>
        <span style={{ textAlign: 'right' }}>Price</span>
        <span style={{ textAlign: 'right' }}>Size</span>
      </div>

      {/* Body */}
      {isReplayActive ? (
        <div
          data-testid="timesales-replay-notice"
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
            Live Time &amp; Sales tape is paused during Bar Replay to prevent future trade leakage.
          </div>
        </div>
      ) : available === false ? (
        <div
          data-testid="timesales-unavailable-state"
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
          <div style={{ fontWeight: 700, color: palette.text }}>Time &amp; Sales Unavailable</div>
          <div style={{ fontSize: 11, lineHeight: 1.45 }}>
            {unavailableReason ||
              'Executed tick-by-tick trade tape is not published for this feed. Switch to Crypto (Binance) or NSE.'}
          </div>
        </div>
      ) : filteredTrades.length === 0 ? (
        <div
          data-testid="timesales-empty-state"
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
            color: palette.subText,
            fontSize: 11,
            textAlign: 'center',
          }}
        >
          {visibleTrades.length === 0
            ? 'Waiting for live executed prints…'
            : 'No prints match the current Side / Min Qty filter.'}
        </div>
      ) : (
        <div
          data-testid="timesales-rows-list"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontVariantNumeric: 'tabular-nums',
            fontSize: 11,
          }}
        >
          {filteredTrades.map((tr, idx) => {
            const isBuy = tr.aggressorSide === 'BUY';
            const isSell = tr.aggressorSide === 'SELL';
            const isBig = bigThreshold > 0 && tr.quantity >= bigThreshold;
            const sideColor = isBuy ? palette.buyText : isSell ? palette.sellText : palette.text;

            return (
              <div
                key={tr.tradeId || `${tr.timestampMs}-${idx}`}
                data-testid="timesales-trade-row"
                data-side={tr.aggressorSide}
                data-big={isBig ? 'true' : 'false'}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '64px minmax(72px, 1fr) minmax(56px, 0.85fr)',
                  alignItems: 'center',
                  height: 21,
                  padding: '0 8px',
                  lineHeight: '21px',
                  backgroundColor: isBig
                    ? isBuy
                      ? palette.buyWhaleBg
                      : isSell
                        ? palette.sellWhaleBg
                        : palette.surfaceBg
                    : 'transparent',
                  borderLeft: isBig ? `2px solid ${sideColor}` : '2px solid transparent',
                }}
              >
                <span style={{ color: palette.subText, fontSize: 10 }}>
                  {formatTapeTime(tr.timestampMs)}
                </span>
                <span
                  style={{
                    textAlign: 'right',
                    color: sideColor,
                    fontWeight: isBig ? 700 : 600,
                  }}
                >
                  {formatTapePrice(tr.price, pricePrecision)}
                </span>
                <span
                  style={{
                    textAlign: 'right',
                    color: palette.text,
                    fontWeight: isBig ? 700 : 500,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    gap: 3,
                  }}
                >
                  <span>{formatRadarQty(tr.quantity)}</span>
                  {isBig && (
                    <span
                      data-testid="timesales-big-badge"
                      style={{
                        fontSize: 8.5,
                        padding: '0 3px',
                        borderRadius: 3,
                        backgroundColor: palette.whaleTagBg,
                        color: palette.whaleTagText,
                        fontWeight: 700,
                        lineHeight: '13px',
                      }}
                    >
                      BIG
                    </span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
