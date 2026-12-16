import React, { Suspense, lazy, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Bell,
  Briefcase,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  ExternalLink,
  FileText,
  Flame,
  KeyRound,
  Link2,
  LogOut,
  Moon,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Star,
  Sun,
  Trash2,
  TrendingDown,
  TrendingUp,
  Vibrate,
  X,
} from 'lucide-react';
import { DEFAULT_CLOUD_SYNC_URL, isSameInstrumentId, type CloudSyncState } from '../services/cloudSyncClient';
import {
  disconnectFyersCentralConfig,
  exchangeFyersCentralAuthCode,
  fetchFyersCentralStatus,
  formatFyersExpiryIst,
  refreshFyersCentralToken,
  saveFyersCentralConfig,
  startFyersCentralOAuth,
  type FyersCentralStatus,
} from '../services/fyersCentralClient';
import {
  PAPER_ACCOUNT_IDS,
  PAPER_ACCOUNT_META,
  formatPaperCurrency,
  normalizePaperAccountId,
  type PaperAccountId,
  type PaperAccountWallet,
  type SyncedOptionContractMeta,
} from '../services/trading/DualPaperAccounts';
import {
  evaluateMobilePositionLive,
  type MobilePositionLiveValuation,
} from '../services/trading/MobilePaperBrokerEngine';
import { APP_VERSION } from '../utils/appVersion';
import type { MobileUpdateCheckResult } from './mobileAppUpdater';
import type { MobileSymbolEntry, WatchlistQuoteItem } from './mobileMarketFeed';
import {
  formatPendingOrderTypeLabel,
  type MobilePendingOrder,
} from './MobileOrderLinesOverlay';
import { getMobileRuntimeLabel, isNativeCapacitorApp, openNativeExternalBrowser } from './mobileNativeBridge';
import {
  fetchCloudPushStatus,
  sendCloudTestPush,
  type CloudPushStatusResult,
  type MobileTelemetrySnapshot,
} from './mobileTelemetry';
import {
  INDIAN_BROKERS_LIST,
  deleteCloudUserAccount,
  fetchUserBrokerConnections,
  getLegalUrls,
  type IndianBrokerId,
  type UserBrokerConnectionItem,
} from '../services/userBrokerClient';
import { MobileBrokerConnectModal } from './MobileBrokerConnectModal';

export type MobilePrimaryTab = 'watchlist' | 'chart' | 'options' | 'scanner' | 'trade' | 'menu';
export type MobileThemeMode = 'dark' | 'light' | 'midnight';

export interface MobilePalette {
  bg: string;
  surface: string;
  surfaceAlt: string;
  inputBg: string;
  border: string;
  borderStrong: string;
  text: string;
  textStrong: string;
  muted: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  green: string;
  red: string;
  legendBg: string;
  dangerText?: string;
  warningText?: string;
  infoIcon?: string;
}

export interface MobilePaperPosition {
  id: string;
  accountId?: PaperAccountId;
  currency?: 'USD' | 'INR';
  instrumentId: string;
  symbol: string;
  displayName?: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  lots?: number;
  lotSize?: number;
  marginUsed?: number;
  entryFee?: number;
  multiplier?: number;
  entryPrice: number;
  slPrice?: number | null;
  tpPrice?: number | null;
  openedAtMs: number;
  pricePrecision?: number;
  optionMeta?: SyncedOptionContractMeta;
}

export interface MobileClosedTrade {
  id: string;
  accountId?: PaperAccountId;
  currency?: 'USD' | 'INR';
  instrumentId?: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  lots?: number;
  lotSize?: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  grossPnl?: number;
  feesPaid?: number;
  reason?: 'CLOSE_MARKET' | 'EXPIRY' | 'SL' | 'TP';
  closedAtMs: number;
}

function formatCompactPrice(val: number, precision: number): string {
  if (!Number.isFinite(val)) return '—';
  return val.toFixed(Math.max(0, Math.min(8, precision)));
}

function formatMobileProviderBadge(s: MobileSymbolEntry): string {
  if (s.provider === 'EXNESS_API') return 'SWISSQUOTE';
  if (s.provider === 'FYERS' || s.provider === 'NSE') return 'NSE';
  if (s.productType === 'FUTURES') return s.provider === 'COINDCX_FUTURES' ? 'COINDCX PERP' : 'PERP';
  return s.provider.replace('_SPOT', '').replace('_API', '');
}

function resolveSemanticColors(P: MobilePalette) {
  const isLight = P.bg.toUpperCase() === '#FFFFFF' || P.bg.toUpperCase() === '#F8FAFC';
  return {
    dangerText: P.dangerText ?? (isLight ? '#B91C1C' : '#FCA5A5'),
    warningText: P.warningText ?? (isLight ? '#B45309' : '#F59E0B'),
    infoIcon: P.infoIcon ?? (isLight ? '#0284C7' : '#38BDF8'),
  };
}

export type MobileWatchlistCategory = 'ALL' | 'FAV' | 'BINANCE' | 'COINDCX' | 'FOREX' | 'INDIAN' | 'METALS';
export type MobileWatchlistSort = 'default' | 'gainers' | 'losers';

export function filterAndSortWatchlistSymbols(
  symbols: readonly MobileSymbolEntry[],
  quotes: Record<string, WatchlistQuoteItem>,
  favSet: ReadonlySet<string>,
  category: MobileWatchlistCategory,
  query: string,
  sortBy: MobileWatchlistSort,
): MobileSymbolEntry[] {
  const q = query.trim().toLowerCase();
  const filtered = symbols.filter((s) => {
    if (category === 'FAV' && !favSet.has(s.id)) return false;
    if (category === 'BINANCE' && !s.provider.startsWith('BINANCE')) return false;
    if (category === 'COINDCX' && !s.provider.startsWith('COINDCX')) return false;
    if (category === 'FOREX' && s.category !== 'FOREX') return false;
    if (category === 'INDIAN' && s.provider !== 'FYERS' && s.provider !== 'NSE') return false;
    if (category === 'METALS' && s.category !== 'METALS') return false;
    if (!q) return true;
    return (
      s.symbol.toLowerCase().includes(q) ||
      s.displayName.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q) ||
      s.provider.toLowerCase().includes(q) ||
      (s.provider === 'EXNESS_API' && 'swissquote'.includes(q))
    );
  });
  if (sortBy === 'default') return filtered;
  return [...filtered].sort((a, b) => {
    const rawA = quotes[a.id]?.changePct;
    const rawB = quotes[b.id]?.changePct;
    const hasA = typeof rawA === 'number' && Number.isFinite(rawA);
    const hasB = typeof rawB === 'number' && Number.isFinite(rawB);
    if (sortBy === 'gainers') {
      const pa = hasA ? rawA : Number.NEGATIVE_INFINITY;
      const pb = hasB ? rawB : Number.NEGATIVE_INFINITY;
      return pb - pa;
    }
    const pa = hasA ? rawA : Number.POSITIVE_INFINITY;
    const pb = hasB ? rawB : Number.POSITIVE_INFINITY;
    return pa - pb;
  });
}

/* ============================================================================
 * 1. WATCHLIST SCREEN (TradingView Mobile Signature Watchlist)
 * ============================================================================ */
export const MobileWatchlistScreen: React.FC<{
  palette: MobilePalette;
  symbols: readonly MobileSymbolEntry[];
  activeInstrumentId: string;
  quotes: Record<string, WatchlistQuoteItem>;
  favorites: string[];
  onToggleFavorite: (instrumentId: string) => void;
  onSelectSymbol: (instrumentId: string) => void;
  onRefreshQuotes: () => void;
  isRefreshing?: boolean;
}> = memo(({
  palette: P,
  symbols,
  activeInstrumentId,
  quotes,
  favorites,
  onToggleFavorite,
  onSelectSymbol,
  onRefreshQuotes,
  isRefreshing = false,
}) => {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [category, setCategory] = useState<MobileWatchlistCategory>('ALL');
  const [sortBy, setSortBy] = useState<MobileWatchlistSort>('default');
  const [visibleLimit, setVisibleLimit] = useState(120);
  const sem = resolveSemanticColors(P);

  const favSet = useMemo(() => new Set(favorites), [favorites]);

  const filteredRows = useMemo(
    () => filterAndSortWatchlistSymbols(symbols, {}, favSet, category, deferredQuery, 'default'),
    [symbols, favSet, category, deferredQuery],
  );

  const rows = useMemo(() => {
    if (sortBy === 'default') return filteredRows;
    return filterAndSortWatchlistSymbols(filteredRows, quotes, favSet, 'ALL', '', sortBy);
  }, [filteredRows, sortBy, quotes, favSet]);

  const visibleRows = useMemo(() => rows.slice(0, visibleLimit), [rows, visibleLimit]);

  return (
    <div
      data-testid="mobile-screen-watchlist"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        backgroundColor: P.bg,
        overflow: 'hidden',
      }}
    >
      {/* Top Header */}
      <div
        style={{
          padding: '12px 14px 10px',
          paddingTop: 'calc(12px + env(safe-area-inset-top, 0px))',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 18, fontWeight: 800, color: P.textStrong, letterSpacing: '-0.02em' }}>
              Watchlist
            </div>
            <div style={{ fontSize: 11, color: P.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {rows.length} Markets · Showing {visibleRows.length}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              onClick={() =>
                setSortBy((prev) =>
                  prev === 'default' ? 'gainers' : prev === 'gainers' ? 'losers' : 'default',
                )
              }
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: `1px solid ${sortBy !== 'default' ? P.accent : P.borderStrong}`,
                backgroundColor: sortBy !== 'default' ? P.accentSoft : P.surfaceAlt,
                color: sortBy !== 'default' ? P.accentText : P.text,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {sortBy === 'gainers' ? 'Chg% ▲' : sortBy === 'losers' ? 'Chg% ▼' : 'Sort'}
            </button>
            <button
              type="button"
              onClick={onRefreshQuotes}
              disabled={isRefreshing}
              aria-label="Refresh Quotes"
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: isRefreshing ? P.accentText : P.text,
                display: 'grid',
                placeItems: 'center',
                cursor: isRefreshing ? 'wait' : 'pointer',
              }}
            >
              <RefreshCw size={14} style={isRefreshing ? { opacity: 0.65 } : undefined} />
            </button>
          </div>
        </div>

        {/* Search Input */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.borderStrong}`,
            borderRadius: 10,
            padding: '8px 10px',
          }}
        >
          <Search size={14} color={P.muted} style={{ flexShrink: 0 }} />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setVisibleLimit(120);
            }}
            placeholder="Search Binance, CoinDCX, Forex, USDCHF, NSE..."
            style={{
              flex: 1,
              minWidth: 0,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: P.textStrong,
              fontSize: 13,
            }}
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery('')}
              style={{
                background: 'transparent',
                border: 'none',
                padding: 2,
                color: P.muted,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Category Pills */}
        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
          {(
            [
              { id: 'ALL', label: 'All' },
              { id: 'FAV', label: `★ Saved (${favorites.length})` },
              { id: 'BINANCE', label: 'Binance' },
              { id: 'COINDCX', label: 'CoinDCX' },
              { id: 'FOREX', label: 'Forex' },
              { id: 'INDIAN', label: 'NSE' },
              { id: 'METALS', label: 'Metals & Oil' },
            ] as const
          ).map((tab) => {
            const active = category === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setCategory(tab.id);
                  setVisibleLimit(120);
                }}
                style={{
                  padding: '5px 11px',
                  borderRadius: 999,
                  border: `1px solid ${active ? P.accent : P.border}`,
                  backgroundColor: active ? P.accent : P.surfaceAlt,
                  color: active ? '#FFFFFF' : P.text,
                  fontSize: 11.5,
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  cursor: 'pointer',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Column Header */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr auto 74px',
          gap: 10,
          padding: '7px 14px',
          borderBottom: `1px solid ${P.border}`,
          fontSize: 10.5,
          fontWeight: 700,
          color: P.muted,
          textTransform: 'uppercase',
          letterSpacing: '0.04em',
        }}
      >
        <span>Symbol</span>
        <span style={{ textAlign: 'right' }}>Last</span>
        <span style={{ textAlign: 'right' }}>Chg %</span>
      </div>

      {/* Scrollable Live Watchlist Rows */}
      <div style={{ flex: 1, overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
        {visibleRows.length === 0 ? (
          <div style={{ padding: 36, textAlign: 'center', color: P.muted, fontSize: 13 }}>
            {category === 'FAV'
              ? 'Tap the ★ star on any instrument to save it to your Watchlist.'
              : 'No matching markets found.'}
          </div>
        ) : (
          <>
            {visibleRows.map((s) => {
              const q = quotes[s.id];
              const pct = typeof q?.changePct === 'number' && Number.isFinite(q.changePct) ? q.changePct : null;
              const isSelected = s.id === activeInstrumentId;
              const isFav = favSet.has(s.id);
              const isUp = pct !== null ? pct >= 0 : true;
              return (
                <div
                  key={s.id}
                  data-testid={`mobile-wl-row-${s.id}`}
                  onClick={() => onSelectSymbol(s.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') onSelectSymbol(s.id);
                  }}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr auto 74px',
                    alignItems: 'center',
                    gap: 8,
                    padding: '11px 14px',
                    borderBottom: `1px solid ${P.border}`,
                    backgroundColor: isSelected ? P.accentSoft : 'transparent',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <button
                      type="button"
                      aria-label={isFav ? `Remove ${s.symbol} from favorites` : `Save ${s.symbol} to favorites`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(s.id);
                      }}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        padding: 2,
                        color: isFav ? '#F59E0B' : P.muted,
                        cursor: 'pointer',
                        flexShrink: 0,
                        display: 'grid',
                        placeItems: 'center',
                      }}
                    >
                      <Star size={15} fill={isFav ? '#F59E0B' : 'none'} />
                    </button>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 700,
                            color: P.textStrong,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {s.symbol}
                        </span>
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            padding: '1px 5px',
                            borderRadius: 4,
                            backgroundColor: P.surfaceAlt,
                            color: s.productType === 'FUTURES' ? sem.warningText : P.muted,
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                          }}
                        >
                          {formatMobileProviderBadge(s)}
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          color: P.muted,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {s.displayName}
                      </div>
                    </div>
                  </div>

                  <div
                    style={{
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                      fontSize: 13.5,
                      fontWeight: 700,
                      color: P.textStrong,
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    {q ? formatCompactPrice(q.price, s.pricePrecision) : '—'}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', flexShrink: 0 }}>
                    <span
                      style={{
                        minWidth: 66,
                        textAlign: 'center',
                        padding: '5px 7px',
                        borderRadius: 6,
                        fontSize: 12,
                        fontWeight: 700,
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                        backgroundColor:
                          pct === null
                            ? P.surfaceAlt
                            : isUp
                              ? 'rgba(8, 153, 129, 0.18)'
                              : 'rgba(242, 54, 69, 0.18)',
                        color: pct === null ? P.muted : isUp ? P.green : P.red,
                      }}
                    >
                      {pct !== null ? `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%` : s.category}
                    </span>
                  </div>
                </div>
              );
            })}
            {rows.length > visibleRows.length && (
              <div style={{ padding: '12px 14px', textAlign: 'center' }}>
                <button
                  type="button"
                  onClick={() => setVisibleLimit((n) => n + 120)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: 8,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    color: P.textStrong,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Load More ({rows.length - visibleRows.length} remaining)
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
});

/* ============================================================================
 * 2. MARKET SCANNER / EXPLORE SCREEN (Top Movers + Market Breadth)
 * ============================================================================ */
const LazyInstitutionalScannerPanels = lazy(() => import('./MobileInstitutionalScannerPanels'));

export const MobileScannerScreen: React.FC<{
  palette: MobilePalette;
  symbols: readonly MobileSymbolEntry[];
  quotes: Record<string, WatchlistQuoteItem>;
  favorites: string[];
  serverUrl?: string;
  onToggleFavorite: (instrumentId: string) => void;
  onSelectSymbol: (instrumentId: string) => void;
  onRefreshQuotes?: () => void;
  isRefreshing?: boolean;
}> = memo(({
  palette: P,
  symbols,
  quotes,
  favorites,
  serverUrl,
  onToggleFavorite,
  onSelectSymbol,
  onRefreshQuotes,
  isRefreshing = false,
}) => {
  const [scannerTab, setScannerTab] = useState<'sector' | 'fii-dii' | 'delivery' | 'movers'>('sector');
  const [instRefreshSignal, setInstRefreshSignal] = useState(0);
  const [filter, setFilter] = useState<'movers' | 'gainers' | 'losers' | 'forex'>('movers');
  const [visibleLimit, setVisibleLimit] = useState(60);
  const favSet = useMemo(() => new Set(favorites), [favorites]);

  const breadth = useMemo(() => {
    if (scannerTab !== 'movers') {
      return { adv: 0, dec: 0, hasData: false, advPct: 50 };
    }
    let adv = 0;
    let dec = 0;
    for (const s of symbols) {
      const pct = quotes[s.id]?.changePct;
      if (typeof pct === 'number' && Number.isFinite(pct)) {
        if (pct >= 0) adv += 1;
        else dec += 1;
      }
    }
    const count = adv + dec;
    return {
      adv,
      dec,
      hasData: count > 0,
      advPct: count > 0 ? Math.round((adv / count) * 100) : 50,
    };
  }, [scannerTab, symbols, quotes]);

  const ranked = useMemo(() => {
    if (scannerTab !== 'movers') return [];
    const pool =
      filter === 'forex'
        ? symbols.filter((s) => s.category === 'FOREX' || s.category === 'METALS')
        : symbols;
    // Exclude unquoted symbols when sorting momentum/gainers/losers so dead pairs never pollute top ranks
    const quotedOnly = pool.filter((s) => {
      const p = quotes[s.id]?.changePct;
      return typeof p === 'number' && Number.isFinite(p);
    });
    const list = quotedOnly.length > 0 ? quotedOnly : [...pool];
    return [...list].sort((a, b) => {
      const rawA = quotes[a.id]?.changePct;
      const rawB = quotes[b.id]?.changePct;
      const pa = typeof rawA === 'number' && Number.isFinite(rawA) ? rawA : null;
      const pb = typeof rawB === 'number' && Number.isFinite(rawB) ? rawB : null;
      if (pa === null && pb === null) return 0;
      if (pa === null) return 1;
      if (pb === null) return -1;
      if (filter === 'gainers') return pb - pa;
      if (filter === 'losers') return pa - pb;
      return Math.abs(pb) - Math.abs(pa);
    });
  }, [scannerTab, symbols, quotes, filter]);

  const visibleRanked = useMemo(() => ranked.slice(0, visibleLimit), [ranked, visibleLimit]);
  const hasLiveQuotes = breadth.hasData || Object.keys(quotes).length > 0;

  return (
    <div
      data-testid="mobile-screen-scanner"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        backgroundColor: P.bg,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          padding: '12px 14px',
          paddingTop: 'calc(12px + env(safe-area-inset-top, 0px))',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Flame size={18} color="#F59E0B" style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 17, fontWeight: 800, color: P.textStrong }}>Market Scanner</div>
              <div style={{ fontSize: 11, color: P.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {scannerTab === 'sector'
                  ? 'NSE Sector Rotation & India VIX Money Flow'
                  : scannerTab === 'fii-dii'
                    ? 'FII / DII Cash & Participant F&O OI Flow'
                    : scannerTab === 'delivery'
                      ? 'NSE EOD Delivery % Accumulation Scanner'
                      : 'Real-time Volatility & Momentum Movers'}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                padding: '3px 8px',
                borderRadius: 999,
                backgroundColor:
                  scannerTab !== 'movers' || hasLiveQuotes ? 'rgba(16, 185, 129, 0.14)' : P.surfaceAlt,
                color: scannerTab !== 'movers' || hasLiveQuotes ? P.green : P.muted,
                whiteSpace: 'nowrap',
              }}
            >
              {scannerTab !== 'movers' ? 'NSE EDGE' : hasLiveQuotes ? 'LIVE' : 'SYNCING'}
            </span>
            <button
              type="button"
              aria-label="Refresh Scanner"
              onClick={() => {
                if (scannerTab === 'movers') {
                  onRefreshQuotes?.();
                } else {
                  setInstRefreshSignal((n) => n + 1);
                }
              }}
              disabled={scannerTab === 'movers' && isRefreshing}
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.text,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={13} />
            </button>
          </div>
        </div>

        {/* Primary 4-Tab Institutional Scanner Switcher */}
        <div
          role="tablist"
          aria-label="Scanner sections"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            gap: 5,
            padding: 3,
            borderRadius: 10,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
          }}
        >
          {(
            [
              { id: 'sector', label: 'Sector' },
              { id: 'fii-dii', label: 'FII / DII' },
              { id: 'delivery', label: 'Delivery' },
              { id: 'movers', label: 'Movers' },
            ] as const
          ).map((t) => {
            const active = scannerTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`scanner-tab-${t.id}`}
                onClick={() => setScannerTab(t.id)}
                style={{
                  padding: '7px 4px',
                  borderRadius: 7,
                  border: active ? `1px solid ${P.accent}` : '1px solid transparent',
                  backgroundColor: active ? P.accentSoft : 'transparent',
                  color: active ? P.accentText : P.muted,
                  fontSize: 11.5,
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {scannerTab === 'movers' && (
          <>
            {/* Market Breadth Bar */}
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 10,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 700 }}>
                <span style={{ color: P.green }}>▲ Advancing: {breadth.adv}</span>
                <span style={{ color: P.muted }}>
                  {breadth.hasData ? `Breadth ${breadth.advPct}%` : 'Waiting for quotes'}
                </span>
                <span style={{ color: P.red }}>▼ Declining: {breadth.dec}</span>
              </div>
              <div
                style={{
                  height: 6,
                  borderRadius: 999,
                  backgroundColor: breadth.hasData ? 'rgba(242, 54, 69, 0.35)' : P.surfaceAlt,
                  overflow: 'hidden',
                }}
              >
                {breadth.hasData && (
                  <div
                    style={{
                      width: `${breadth.advPct}%`,
                      height: '100%',
                      backgroundColor: P.green,
                      transition: 'width 0.3s ease',
                    }}
                  />
                )}
              </div>
            </div>

            {/* Filter Chips (scrollable cleanly at 360px) */}
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
              {(
                [
                  { id: 'movers', label: 'Movers' },
                  { id: 'gainers', label: 'Gainers' },
                  { id: 'losers', label: 'Losers' },
                  { id: 'forex', label: 'FX & Gold' },
                ] as const
              ).map((f) => {
                const active = filter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setFilter(f.id);
                      setVisibleLimit(60);
                    }}
                    style={{
                      flex: 1,
                      minWidth: 74,
                      padding: '6px 8px',
                      borderRadius: 8,
                      border: `1px solid ${active ? P.accent : P.border}`,
                      backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                      color: active ? P.accentText : P.text,
                      fontSize: 11,
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                    }}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Institutional Lazy Panels (Sector Rotation, FII/DII Flow, NSE Delivery Accumulation) */}
      {scannerTab !== 'movers' ? (
        <Suspense
          fallback={
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[0, 1, 2, 3].map((k) => (
                <div
                  key={k}
                  style={{
                    height: 66,
                    borderRadius: 12,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.border}`,
                    opacity: 0.65,
                  }}
                />
              ))}
            </div>
          }
        >
          <LazyInstitutionalScannerPanels
            mode={scannerTab}
            palette={P}
            serverUrl={serverUrl}
            symbols={symbols}
            favorites={favorites}
            onToggleFavorite={onToggleFavorite}
            onSelectSymbol={onSelectSymbol}
            refreshSignal={instRefreshSignal}
          />
        </Suspense>
      ) : (
        /* Movers Scanner Cards */
        <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {visibleRanked.map((s) => {
          const q = quotes[s.id];
          const pct = typeof q?.changePct === 'number' && Number.isFinite(q.changePct) ? q.changePct : null;
          const isUp = pct !== null ? pct >= 0 : true;
          const strength = pct !== null ? Math.min(100, Math.max(8, Math.round(Math.abs(pct) * 14))) : 8;
          const isFav = favSet.has(s.id);
          return (
            <div
              key={s.id}
              role="button"
              tabIndex={0}
              onClick={() => onSelectSymbol(s.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onSelectSymbol(s.id);
              }}
              style={{
                padding: '11px 12px',
                borderRadius: 12,
                backgroundColor: P.surface,
                border: `1px solid ${P.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 9,
                      backgroundColor:
                        pct === null
                          ? P.surfaceAlt
                          : isUp
                            ? 'rgba(8, 153, 129, 0.14)'
                            : 'rgba(242, 54, 69, 0.14)',
                      color: pct === null ? P.muted : isUp ? P.green : P.red,
                      display: 'grid',
                      placeItems: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {isUp ? <TrendingUp size={16} /> : <TrendingDown size={16} />}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 700,
                        color: P.textStrong,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {s.symbol}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: P.muted,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {s.displayName}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: P.textStrong }}>
                      {q ? formatCompactPrice(q.price, s.pricePrecision) : '—'}
                    </div>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: pct === null ? P.muted : isUp ? P.green : P.red }}>
                      {pct !== null ? `${isUp ? '+' : ''}${pct.toFixed(2)}%` : '—'}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={isFav ? `Remove ${s.symbol} from favorites` : `Save ${s.symbol} to favorites`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFavorite(s.id);
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: isFav ? '#F59E0B' : P.muted,
                      padding: 4,
                      cursor: 'pointer',
                    }}
                  >
                    <Star size={15} fill={isFav ? '#F59E0B' : 'none'} />
                  </button>
                </div>
              </div>
              {/* Momentum Bar */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div
                  style={{
                    flex: 1,
                    height: 4,
                    borderRadius: 999,
                    backgroundColor: P.surfaceAlt,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${strength}%`,
                      height: '100%',
                      backgroundColor: pct === null ? P.borderStrong : isUp ? P.green : P.red,
                    }}
                  />
                </div>
                <span style={{ fontSize: 10, fontWeight: 600, color: P.muted, whiteSpace: 'nowrap' }}>
                  {pct === null ? 'No %' : Math.abs(pct) >= 3 ? 'High Momentum' : Math.abs(pct) >= 1 ? 'Active Trend' : 'Range'}
                </span>
              </div>
            </div>
          );
        })}
        {ranked.length > visibleRanked.length && (
          <div style={{ padding: '8px 0 4px', textAlign: 'center' }}>
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 60)}
              style={{
                padding: '8px 16px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.textStrong,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Show More ({ranked.length - visibleRanked.length} more)
            </button>
          </div>
        )}
      </div>
      )}
    </div>
  );
});

/* ============================================================================
 * 3. TRADE & ALERTS SCREEN (4 Isolated Broker Paper Wallets + Positions + Alerts)
 * ============================================================================ */
export const MobileTradeAlertsScreen: React.FC<{
  palette: MobilePalette;
  activeSymbol: MobileSymbolEntry;
  livePrice: number | null;
  activePaperAccountId: PaperAccountId;
  onSelectPaperAccount: (accountId: PaperAccountId) => void;
  paperWallets: Record<PaperAccountId, PaperAccountWallet>;
  paperEquity: number;
  openUnrealizedPnl: number;
  positions: MobilePaperPosition[];
  pendingOrders?: MobilePendingOrder[];
  closedTrades: MobileClosedTrade[];
  quotes: Record<string, WatchlistQuoteItem>;
  nowMs?: number;
  onClosePosition: (pos: MobilePaperPosition) => void;
  onCancelPendingOrder?: (orderId: string) => void;
  onResetPaperAccount: (accountId: PaperAccountId) => void;
  onSetPaperAccountBalance?: (accountId: PaperAccountId, newBalance: number) => void;
  onOpenChartSymbol: (instrumentId: string) => void;
  alertsCount: number;
  renderAlertsBody: () => React.ReactNode;
}> = memo(({
  palette: P,
  activeSymbol,
  livePrice,
  activePaperAccountId,
  onSelectPaperAccount,
  paperWallets,
  positions,
  pendingOrders = [],
  closedTrades,
  quotes,
  nowMs,
  onClosePosition,
  onCancelPendingOrder,
  onResetPaperAccount,
  onSetPaperAccountBalance,
  onOpenChartSymbol,
  alertsCount,
  renderAlertsBody,
}) => {
  const [subTab, setSubTab] = useState<'trade' | 'alerts'>('trade');
  const [confirmReset, setConfirmReset] = useState(false);
  const confirmResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [editingBalance, setEditingBalance] = useState(false);
  const [balanceDraft, setBalanceDraft] = useState('');
  const [localNowMs, setLocalNowMs] = useState<number>(() => Date.now());
  const effectiveNowMs = nowMs ?? localNowMs;

  useEffect(() => {
    setConfirmReset(false);
    if (confirmResetTimerRef.current !== null) {
      clearTimeout(confirmResetTimerRef.current);
      confirmResetTimerRef.current = null;
    }
  }, [activePaperAccountId]);

  useEffect(() => {
    return () => {
      if (confirmResetTimerRef.current !== null) {
        clearTimeout(confirmResetTimerRef.current);
        confirmResetTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (nowMs !== undefined || subTab !== 'trade') return;
    const hasOpt = positions.some((p) => Boolean(p.optionMeta));
    if (!hasOpt) return;
    const timer = window.setInterval(() => setLocalNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [nowMs, subTab, positions]);

  const sem = resolveSemanticColors(P);
  const activeMeta = PAPER_ACCOUNT_META[activePaperAccountId];
  const activeWallet = paperWallets[activePaperAccountId];
  const currency: 'INR' | 'USD' = activeWallet.currency;

  const accountPositions = useMemo(
    () =>
      positions.filter(
        (p) =>
          normalizePaperAccountId(p.accountId, {
            instrumentId: p.instrumentId,
            symbol: p.symbol,
            currency: p.currency,
          }) === activePaperAccountId,
      ),
    [positions, activePaperAccountId],
  );

  const accountPendingOrders = useMemo(
    () =>
      pendingOrders.filter(
        (o) =>
          normalizePaperAccountId(o.accountId, {
            instrumentId: o.instrumentId,
            symbol: o.symbol,
            currency: o.currency,
          }) === activePaperAccountId,
      ),
    [pendingOrders, activePaperAccountId],
  );

  const accountClosedTrades = useMemo(
    () =>
      closedTrades.filter(
        (t) =>
          normalizePaperAccountId(t.accountId, {
            instrumentId: t.instrumentId,
            symbol: t.symbol,
            currency: t.currency,
          }) === activePaperAccountId,
      ),
    [closedTrades, activePaperAccountId],
  );

  const posCountByAccount = useMemo(() => {
    const counts: Record<PaperAccountId, number> = {
      nse_inr: 0,
      exness_usd: 0,
      coindcx_usd: 0,
      binance_usd: 0,
    };
    for (const p of positions) {
      const id = normalizePaperAccountId(p.accountId, {
        instrumentId: p.instrumentId,
        symbol: p.symbol,
        currency: p.currency,
      });
      counts[id] += 1;
    }
    for (const o of pendingOrders) {
      const id = normalizePaperAccountId(o.accountId, {
        instrumentId: o.instrumentId,
        symbol: o.symbol,
        currency: o.currency,
      });
      counts[id] += 1;
    }
    return counts;
  }, [positions, pendingOrders]);

  const evaluatedPositions = useMemo(() => {
    const map = new Map<string, MobilePositionLiveValuation>();
    if (subTab !== 'trade') return map;
    for (const pos of accountPositions) {
      map.set(
        pos.id,
        evaluateMobilePositionLive(pos, {
          activeSymbolId: activeSymbol.id,
          activeLivePrice: livePrice,
          quotes,
          nowMs: effectiveNowMs,
        }),
      );
    }
    return map;
  }, [subTab, accountPositions, activeSymbol.id, livePrice, quotes, effectiveNowMs]);

  const { accountUnrealizedPnl, accountEstFees } = useMemo(() => {
    let netSum = 0;
    let feesSum = 0;
    for (const val of evaluatedPositions.values()) {
      if (Number.isFinite(val.netPnl)) netSum += val.netPnl;
      if (Number.isFinite(val.totalFees)) feesSum += val.totalFees;
    }
    return {
      accountUnrealizedPnl: Math.round(netSum * 100) / 100,
      accountEstFees: Math.round(feesSum * 100) / 100,
    };
  }, [evaluatedPositions]);

  const usedMargin = useMemo(
    () =>
      accountPositions.reduce((acc, p) => {
        if (typeof p.marginUsed === 'number' && Number.isFinite(p.marginUsed) && p.marginUsed > 0) {
          return acc + p.marginUsed;
        }
        return acc + p.entryPrice * p.qty;
      }, 0),
    [accountPositions],
  );

  const totalEquity = activeWallet.balance + accountUnrealizedPnl;
  const availableMargin = Math.max(0, totalEquity - usedMargin);

  return (
    <div
      data-testid="mobile-screen-trade"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        backgroundColor: P.bg,
        overflow: 'hidden',
      }}
    >
      {/* Header + Sub-tabs */}
      <div
        style={{
          padding: '12px 14px 10px',
          paddingTop: 'calc(12px + env(safe-area-inset-top, 0px))',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Briefcase size={18} color={P.accent} style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 17, fontWeight: 800, color: P.textStrong }}>Paper Trade &amp; Alerts</div>
              <div style={{ fontSize: 11, color: P.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                Simulated Paper Only · NSE · Exness · CoinDCX · Binance
              </div>
            </div>
          </div>
          {subTab === 'trade' && (
            <button
              type="button"
              data-testid="mobile-paper-reset-btn"
              onClick={() => {
                if (!confirmReset) {
                  setConfirmReset(true);
                  if (confirmResetTimerRef.current !== null) {
                    clearTimeout(confirmResetTimerRef.current);
                  }
                  confirmResetTimerRef.current = setTimeout(() => {
                    confirmResetTimerRef.current = null;
                    setConfirmReset(false);
                  }, 3000);
                  return;
                }
                if (confirmResetTimerRef.current !== null) {
                  clearTimeout(confirmResetTimerRef.current);
                  confirmResetTimerRef.current = null;
                }
                setConfirmReset(false);
                onResetPaperAccount(activePaperAccountId);
              }}
              title={`Reset ${activeMeta.label} to ${formatPaperCurrency(activeMeta.defaultBalance, activeMeta.currency)}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '5px 9px',
                borderRadius: 7,
                border: `1px solid ${confirmReset ? 'rgba(239,68,68,0.55)' : P.borderStrong}`,
                backgroundColor: confirmReset ? 'rgba(239,68,68,0.14)' : P.surfaceAlt,
                color: confirmReset ? sem.dangerText : P.text,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              <RotateCcw size={11} />
              {confirmReset ? 'Confirm Reset' : 'Reset'}
            </button>
          )}
        </div>

        {/* Sub-tab switcher: Positions vs Alerts */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button
            type="button"
            onClick={() => setSubTab('trade')}
            style={{
              padding: '7px 10px',
              borderRadius: 9,
              border: `1px solid ${subTab === 'trade' ? P.accent : P.border}`,
              backgroundColor: subTab === 'trade' ? P.accentSoft : P.surfaceAlt,
              color: subTab === 'trade' ? P.accentText : P.text,
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Accounts &amp; Positions ({positions.length + pendingOrders.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('alerts')}
            style={{
              padding: '7px 10px',
              borderRadius: 9,
              border: `1px solid ${subTab === 'alerts' ? P.accent : P.border}`,
              backgroundColor: subTab === 'alerts' ? P.accentSoft : P.surfaceAlt,
              color: subTab === 'alerts' ? P.accentText : P.text,
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
            }}
          >
            <Bell size={13} />
            Alerts ({alertsCount})
          </button>
        </div>

        {/* 4-Broker Isolated Paper Account Switcher: NSE | Exness | CoinDCX | Binance */}
        {subTab === 'trade' && (
          <div
            data-testid="mobile-paper-account-switcher"
            style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5 }}
          >
            {PAPER_ACCOUNT_IDS.map((acctId) => {
              const meta = PAPER_ACCOUNT_META[acctId];
              const isSelected = activePaperAccountId === acctId;
              const cnt = posCountByAccount[acctId];
              return (
                <button
                  key={acctId}
                  type="button"
                  data-testid={`mobile-paper-acct-${acctId}`}
                  onClick={() => {
                    setConfirmReset(false);
                    setEditingBalance(false);
                    onSelectPaperAccount(acctId);
                  }}
                  style={{
                    padding: '6px 4px',
                    borderRadius: 8,
                    border: `1px solid ${isSelected ? meta.accent : P.borderStrong}`,
                    backgroundColor: isSelected ? meta.accentSoft : P.inputBg,
                    color: isSelected ? meta.accent : P.text,
                    fontSize: 10.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 3,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                  }}
                >
                  <span>{meta.shortLabel}</span>
                  {cnt > 0 && (
                    <span
                      style={{
                        fontSize: 9.5,
                        padding: '0 4px',
                        borderRadius: 99,
                        backgroundColor: isSelected ? meta.accent : P.surfaceAlt,
                        color: isSelected ? '#0B0F19' : P.textStrong,
                        fontWeight: 900,
                      }}
                    >
                      {cnt}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {subTab === 'alerts' ? (
          renderAlertsBody()
        ) : (
          <>
            {/* Selected Broker Account Equity & Margin Card */}
            <div
              data-testid="mobile-paper-equity-card"
              style={{
                padding: 13,
                borderRadius: 12,
                background: `linear-gradient(135deg, ${activeMeta.accentSoft}, rgba(15, 23, 42, 0.14))`,
                border: `1px solid ${P.borderStrong}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 11.5, fontWeight: 800, color: activeMeta.accent }}>
                  {activeMeta.label}
                </span>
                {onSetPaperAccountBalance && !editingBalance && (
                  <button
                    type="button"
                    onClick={() => {
                      setBalanceDraft(String(Math.round(activeWallet.balance)));
                      setEditingBalance(true);
                    }}
                    style={{
                      padding: '2px 8px',
                      borderRadius: 6,
                      border: `1px solid ${P.borderStrong}`,
                      backgroundColor: P.surface,
                      color: P.text,
                      fontSize: 10,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Edit Funds
                  </button>
                )}
              </div>

              {editingBalance && onSetPaperAccountBalance && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const v = Number(balanceDraft);
                    if (Number.isFinite(v) && v >= 100) {
                      onSetPaperAccountBalance(activePaperAccountId, v);
                    }
                    setEditingBalance(false);
                  }}
                  style={{ display: 'flex', gap: 6 }}
                >
                  <input
                    type="number"
                    min="100"
                    step="any"
                    value={balanceDraft}
                    onChange={(e) => setBalanceDraft(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '6px 8px',
                      borderRadius: 7,
                      border: `1px solid ${P.borderStrong}`,
                      backgroundColor: P.inputBg,
                      color: P.textStrong,
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  />
                  <button
                    type="submit"
                    style={{
                      padding: '6px 12px',
                      borderRadius: 7,
                      border: 'none',
                      backgroundColor: P.accent,
                      color: '#FFFFFF',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Save
                  </button>
                </form>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 10, color: P.muted, fontWeight: 700, textTransform: 'uppercase' }}>
                    Net Equity
                  </div>
                  <div style={{ fontSize: 19, fontWeight: 900, color: P.textStrong, fontVariantNumeric: 'tabular-nums' }}>
                    {formatPaperCurrency(totalEquity, currency)}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 10, color: P.muted, fontWeight: 700, textTransform: 'uppercase' }}>
                    Open MTM P&amp;L
                  </div>
                  <div
                    style={{
                      fontSize: 18,
                      fontWeight: 800,
                      color: accountUnrealizedPnl >= 0 ? P.green : P.red,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {formatPaperCurrency(accountUnrealizedPnl, currency, true)}
                  </div>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 8,
                  paddingTop: 8,
                  borderTop: `1px solid ${P.border}`,
                  fontSize: 11,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <div>
                  <span style={{ color: P.muted }}>Available: </span>
                  <strong style={{ color: P.textStrong }}>{formatPaperCurrency(availableMargin, currency)}</strong>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span style={{ color: P.muted }}>Used Margin: </span>
                  <strong style={{ color: P.textStrong }}>{formatPaperCurrency(usedMargin, currency)}</strong>
                </div>
                {accountEstFees > 0 && (
                  <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'space-between', color: P.muted, fontSize: 10.5 }}>
                    <span>Real Broker Charges &amp; Taxes (Est. RT)</span>
                    <strong data-testid="mobile-account-est-fees" style={{ color: sem.warningText }}>
                      -{formatPaperCurrency(accountEstFees, currency)}
                    </strong>
                  </div>
                )}
              </div>
            </div>

            {/* Pending Limit / Stop Orders (Filtered strictly to Selected Broker!) */}
            {accountPendingOrders.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: P.muted, textTransform: 'uppercase' }}>
                  {activeMeta.label} · Pending Limit Orders ({accountPendingOrders.length})
                </div>
                {accountPendingOrders.map((ord) => (
                  <div
                    key={ord.id}
                    data-testid={`mobile-paper-pending-${ord.id}`}
                    style={{
                      padding: '10px 11px',
                      borderRadius: 10,
                      backgroundColor: P.surface,
                      border: `1px dashed ${ord.side === 'LONG' ? 'rgba(56,189,248,0.55)' : 'rgba(251,113,133,0.55)'}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenChartSymbol(ord.instrumentId)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        textAlign: 'left',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                        minWidth: 0,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 13, color: P.textStrong }}>{ord.symbol}</strong>
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 800,
                            padding: '2px 6px',
                            borderRadius: 4,
                            backgroundColor: ord.side === 'LONG' ? 'rgba(56,189,248,0.16)' : 'rgba(251,113,133,0.16)',
                            color: ord.side === 'LONG' ? '#38BDF8' : '#FB7185',
                          }}
                        >
                          {formatPendingOrderTypeLabel(ord.orderType)} ·{' '}
                          {ord.lots && ord.lotSize && ord.lotSize > 1
                            ? `${ord.lots}L (${ord.qty})`
                            : ord.accountId === 'exness_usd'
                              ? `${ord.qty}L`
                              : ord.qty}
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: P.muted, fontVariantNumeric: 'tabular-nums' }}>
                        Entry <b style={{ color: P.textStrong }}>{formatCompactPrice(ord.limitPrice, ord.pricePrecision)}</b>
                        {typeof ord.slPrice === 'number' && ord.slPrice > 0 && (
                          <> · <span style={{ color: P.red }}>SL {formatCompactPrice(ord.slPrice, ord.pricePrecision)}</span></>
                        )}
                        {typeof ord.tpPrice === 'number' && ord.tpPrice > 0 && (
                          <> · <span style={{ color: P.green }}>TP {formatCompactPrice(ord.tpPrice, ord.pricePrecision)}</span></>
                        )}
                      </div>
                    </button>
                    {onCancelPendingOrder && (
                      <button
                        type="button"
                        onClick={() => onCancelPendingOrder(ord.id)}
                        style={{
                          padding: '5px 10px',
                          borderRadius: 6,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.surfaceAlt,
                          color: sem.dangerText,
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Open Positions List (Filtered strictly to Selected Broker!) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: P.muted, textTransform: 'uppercase' }}>
                {activeMeta.label} · Open Positions ({accountPositions.length})
              </div>
              {accountPositions.length === 0 ? (
                <div
                  style={{
                    padding: 20,
                    borderRadius: 10,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.border}`,
                    textAlign: 'center',
                    fontSize: 12,
                    color: P.muted,
                  }}
                >
                  No open positions in {activeMeta.label}. Orders placed on {activeMeta.shortLabel} charts or Option Chain automatically route here.
                </div>
              ) : (
                accountPositions.map((pos) => {
                  const isCurrent = isSameInstrumentId(pos.instrumentId, activeSymbol.id);
                  const evalRes =
                    evaluatedPositions.get(pos.id) ??
                    evaluateMobilePositionLive(pos, {
                      activeSymbolId: activeSymbol.id,
                      activeLivePrice: livePrice,
                      quotes,
                      nowMs: effectiveNowMs,
                    });
                  const mark = evalRes.markPrice;
                  const pnl = evalRes.netPnl;
                  const posCcy: 'INR' | 'USD' = evalRes.accountCurrency;
                  const opt = evalRes.optionAnalytics;
                  const prec =
                    pos.pricePrecision ??
                    (isCurrent
                      ? activeSymbol.pricePrecision
                      : pos.instrumentId.startsWith('EXNESS')
                        ? 5
                        : 2);
                  return (
                    <div
                      key={pos.id}
                      data-testid={`mobile-paper-pos-${pos.id}`}
                      style={{
                        padding: 11,
                        borderRadius: 10,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.border}`,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 7,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => onOpenChartSymbol(pos.instrumentId)}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            padding: 0,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            cursor: 'pointer',
                            minWidth: 0,
                          }}
                        >
                          <strong style={{ fontSize: 13.5, color: P.textStrong, textAlign: 'left' }}>{pos.symbol}</strong>
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 800,
                              padding: '2px 6px',
                              borderRadius: 4,
                              backgroundColor:
                                pos.side === 'LONG' ? 'rgba(8,153,129,0.18)' : 'rgba(242,54,69,0.18)',
                              color: pos.side === 'LONG' ? P.green : P.red,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {pos.side === 'LONG' ? 'BUY' : 'SELL'} ·{' '}
                            {pos.lots && pos.lotSize && pos.lotSize > 1
                              ? `${pos.lots}L (${pos.qty})`
                              : evalRes.accountId === 'exness_usd'
                                ? `${pos.qty}L`
                                : pos.qty}
                          </span>
                        </button>
                        <div style={{ textAlign: 'right', flexShrink: 0 }}>
                          <strong
                            data-testid={`mobile-pos-net-pnl-${pos.id}`}
                            style={{
                              fontSize: 14,
                              color: pnl >= 0 ? P.green : P.red,
                              fontVariantNumeric: 'tabular-nums',
                              display: 'block',
                            }}
                          >
                            {formatPaperCurrency(pnl, posCcy, true)}
                          </strong>
                          <span
                            style={{
                              fontSize: 9.5,
                              color: P.muted,
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            Net ({evalRes.pnlPercent >= 0 ? '+' : ''}{evalRes.pnlPercent.toFixed(1)}%)
                          </span>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11.5, color: P.muted }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                            Avg <b style={{ color: P.text }}>{formatCompactPrice(pos.entryPrice, prec)}</b> → Mark{' '}
                            <b style={{ color: P.text }}>{formatCompactPrice(mark, prec)}</b>
                          </span>
                          <span
                            data-testid={`mobile-pos-fees-${pos.id}`}
                            style={{ fontSize: 10, color: P.muted, fontVariantNumeric: 'tabular-nums' }}
                          >
                            Gross {formatPaperCurrency(evalRes.grossPnl, posCcy, true)} · {evalRes.brokerLabel} Fees{' '}
                            <b style={{ color: sem.warningText }}>-{formatPaperCurrency(evalRes.totalFees, posCcy)}</b>
                          </span>
                          {(pos.slPrice || pos.tpPrice) && (
                            <span style={{ fontSize: 10, color: P.muted, fontVariantNumeric: 'tabular-nums' }}>
                              {pos.slPrice ? (
                                <span style={{ color: P.red, fontWeight: 700 }}>
                                  SL {formatCompactPrice(pos.slPrice, prec)}
                                </span>
                              ) : null}
                              {pos.slPrice && pos.tpPrice ? ' · ' : ''}
                              {pos.tpPrice ? (
                                <span style={{ color: P.green, fontWeight: 700 }}>
                                  TP {formatCompactPrice(pos.tpPrice, prec)}
                                </span>
                              ) : null}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onClosePosition(pos)}
                          style={{
                            padding: '5px 12px',
                            borderRadius: 6,
                            border: `1px solid ${P.borderStrong}`,
                            backgroundColor: P.surfaceAlt,
                            color: P.textStrong,
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        >
                          Exit
                        </button>
                      </div>

                      {opt && (
                        <div
                          data-testid={`mobile-pos-theta-${pos.id}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            gap: 6,
                            padding: '5px 8px',
                            borderRadius: 7,
                            backgroundColor: P.inputBg,
                            border: `1px solid ${P.border}`,
                            fontSize: 10,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          <span style={{ color: opt.positionThetaPerDay >= 0 ? P.green : sem.warningText, fontWeight: 700 }}>
                            Θ {formatPaperCurrency(opt.positionThetaPerDay, posCcy, true)}/d
                          </span>
                          <span style={{ color: opt.thetaDecayPnl >= 0 ? P.green : P.red, fontWeight: 700 }}>
                            Time Decay: {formatPaperCurrency(opt.thetaDecayPnl, posCcy, true)}
                          </span>
                          <span style={{ color: P.muted }}>
                            Δ {opt.delta.toFixed(2)} · {opt.dteLabel}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Recent Closed Trades (Filtered to Active Account!) */}
            {accountClosedTrades.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: P.muted, textTransform: 'uppercase' }}>
                  Recent Closed Trades ({accountClosedTrades.length})
                </div>
                {accountClosedTrades.slice(0, 12).map((t) => {
                  const tradeCcy: 'INR' | 'USD' = t.currency ?? currency;
                  return (
                    <div
                      key={t.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '8px 10px',
                        borderRadius: 8,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.border}`,
                        fontSize: 11.5,
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                        <span>
                          <b style={{ color: P.textStrong }}>{t.symbol}</b> · {t.side === 'LONG' ? 'BUY' : 'SELL'}{' '}
                          {t.lots && t.lotSize && t.lotSize > 1 ? `${t.lots}L (${t.qty})` : t.qty}
                          {t.reason === 'EXPIRY' && (
                            <span
                              style={{
                                marginLeft: 5,
                                fontSize: 9,
                                fontWeight: 800,
                                padding: '1px 5px',
                                borderRadius: 4,
                                backgroundColor: 'rgba(245,158,11,0.18)',
                                color: sem.warningText,
                              }}
                            >
                              EXPIRY
                            </span>
                          )}
                          {t.reason === 'SL' && (
                            <span
                              data-testid={`mobile-closed-reason-sl-${t.id}`}
                              style={{
                                marginLeft: 5,
                                fontSize: 9,
                                fontWeight: 800,
                                padding: '1px 5px',
                                borderRadius: 4,
                                backgroundColor: 'rgba(239,68,68,0.18)',
                                color: P.red,
                              }}
                            >
                              SL
                            </span>
                          )}
                          {t.reason === 'TP' && (
                            <span
                              data-testid={`mobile-closed-reason-tp-${t.id}`}
                              style={{
                                marginLeft: 5,
                                fontSize: 9,
                                fontWeight: 800,
                                padding: '1px 5px',
                                borderRadius: 4,
                                backgroundColor: 'rgba(16,185,129,0.18)',
                                color: P.green,
                              }}
                            >
                              TP
                            </span>
                          )}
                        </span>
                        {typeof t.feesPaid === 'number' && t.feesPaid > 0 && (
                          <span style={{ fontSize: 10, color: P.muted, fontVariantNumeric: 'tabular-nums' }}>
                            Fees {formatPaperCurrency(t.feesPaid, tradeCcy)}
                          </span>
                        )}
                      </div>
                      <span style={{ fontWeight: 700, color: t.pnl >= 0 ? P.green : P.red, fontVariantNumeric: 'tabular-nums' }}>
                        {formatPaperCurrency(t.pnl, tradeCcy, true)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
});

/* ============================================================================
 * 4. MENU / ACCOUNT & SETTINGS SCREEN (Profile, Theme, Sync, Native Controls)
 * ============================================================================ */
export const MobileMenuScreen: React.FC<{
  palette: MobilePalette;
  cloudState: CloudSyncState;
  theme: MobileThemeMode;
  onChangeTheme: (t: MobileThemeMode) => void;
  showQuickTradeOverlay?: boolean;
  onToggleQuickTradeOverlay?: () => void;
  showBottomTradeBar?: boolean;
  onToggleBottomTradeBar?: () => void;
  showVolumeProfile?: boolean;
  onToggleVolumeProfile?: () => void;
  hapticsEnabled: boolean;
  onToggleHaptics: () => void;
  notificationsEnabled?: boolean;
  onRequestNotifications?: () => void;
  onTestAlertNotification?: () => void;
  telemetrySnapshot?: MobileTelemetrySnapshot;
  appUpdate?: MobileUpdateCheckResult | null;
  isCheckingUpdate?: boolean;
  onCheckForUpdates?: () => void;
  onInstallAppUpdate?: () => void;
  drawingsCount: number;
  indicatorsCount: number;
  alertsCount: number;
  favoritesCount: number;
  onSignOut: () => void;
  onAccountDeleted?: () => void;
  onManualRetrySync?: () => void;
}> = memo(({
  palette: P,
  cloudState,
  theme,
  onChangeTheme,
  hapticsEnabled,
  onToggleHaptics,
  notificationsEnabled = false,
  onRequestNotifications,
  onTestAlertNotification,
  telemetrySnapshot,
  appUpdate = null,
  isCheckingUpdate = false,
  onCheckForUpdates,
  onInstallAppUpdate,
  drawingsCount,
  indicatorsCount,
  alertsCount,
  favoritesCount,
  onSignOut,
  onAccountDeleted,
  onManualRetrySync,
}) => {
  const runtimeLabel = getMobileRuntimeLabel();
  const initials = (cloudState.user?.displayName || cloudState.user?.email || 'IV')
    .slice(0, 2)
    .toUpperCase();
  const sem = resolveSemanticColors(P);
  const hasSyncErr = Boolean(cloudState.lastSyncError);

  const workerUrl = (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
  const [fyersStatus, setFyersStatus] = useState<FyersCentralStatus | null>(null);
  const [fyersFormOpen, setFyersFormOpen] = useState(false);
  const [fyersBusy, setFyersBusy] = useState(false);
  const [fyersFeedback, setFyersFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [fyersAppId, setFyersAppId] = useState('');
  const [fyersSecret, setFyersSecret] = useState('');
  const [fyersClientId, setFyersClientId] = useState('');
  const [fyersPin, setFyersPin] = useState('');
  const [fyersTotpKey, setFyersTotpKey] = useState('');
  const [pushStatus, setPushStatus] = useState<CloudPushStatusResult | null>(null);
  const [pushTestBusy, setPushTestBusy] = useState(false);
  const [pushTestFeedback, setPushTestFeedback] = useState<string | null>(null);
  const [brokerConnections, setBrokerConnections] = useState<UserBrokerConnectionItem[]>([]);
  const [selectedBrokerId, setSelectedBrokerId] = useState<IndianBrokerId | null>(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const legalUrls = useMemo(() => getLegalUrls(workerUrl), [workerUrl]);

  useEffect(() => {
    if (!cloudState.token) {
      setPushStatus(null);
      setBrokerConnections([]);
      return;
    }
    let active = true;
    void fetchCloudPushStatus({
      serverUrl: workerUrl,
      authToken: cloudState.token,
    }).then((res) => {
      if (active && res) setPushStatus(res);
    });
    void fetchUserBrokerConnections(workerUrl, cloudState.token).then((list) => {
      if (active) setBrokerConnections(list);
    });
    return () => {
      active = false;
    };
  }, [workerUrl, cloudState.token]);

  const handleConfirmDeleteAccount = async () => {
    if (!cloudState.token || deleteBusy) return;
    if (deleteConfirmInput.trim().toUpperCase() !== 'DELETE') {
      setDeleteError('Type DELETE in capital letters to confirm.');
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    const res = await deleteCloudUserAccount(workerUrl, cloudState.token, 'DELETE');
    setDeleteBusy(false);
    if (!res.ok) {
      setDeleteError(res.error || 'Could not delete account. Please try again.');
      return;
    }
    setDeleteModalOpen(false);
    setDeleteConfirmInput('');
    if (onAccountDeleted) {
      onAccountDeleted();
    } else {
      onSignOut();
    }
  };

  const handleSendCloudPushTest = async () => {
    if (!cloudState.token || pushTestBusy) return;
    setPushTestBusy(true);
    setPushTestFeedback(null);
    const res = await sendCloudTestPush({
      serverUrl: workerUrl,
      authToken: cloudState.token,
    });
    setPushTestBusy(false);
    if (res.ok) {
      setPushTestFeedback(`Background push sent to ${res.sent} device${res.sent === 1 ? '' : 's'}.`);
    } else if (res.reason === 'fcm_not_configured') {
      setPushTestFeedback('Add FCM_SERVICE_ACCOUNT_JSON secret on Cloudflare Worker to enable killed-app push.');
    } else if (res.reason === 'no_registered_devices') {
      setPushTestFeedback('No Firebase device token registered yet (add google-services.json in Android build).');
    } else {
      setPushTestFeedback(`Push test failed (${res.reason || 'unknown'}).`);
    }
  };
  const [fyersAuthPasteOpen, setFyersAuthPasteOpen] = useState(false);
  const [fyersAuthCodeInput, setFyersAuthCodeInput] = useState('');
  const fyersPollAbortRef = useRef<AbortController | null>(null);

  const loadFyersStatus = useCallback(async (signal?: AbortSignal) => {
    const res = await fetchFyersCentralStatus(workerUrl, signal);
    if (!signal?.aborted && res) {
      setFyersStatus(res);
    }
  }, [workerUrl]);

  useEffect(() => {
    const controller = new AbortController();
    void loadFyersStatus(controller.signal);
    return () => {
      controller.abort();
      fyersPollAbortRef.current?.abort();
      fyersPollAbortRef.current = null;
    };
  }, [loadFyersStatus]);

  const handleSaveCentralFyers = async () => {
    if (!cloudState.token) {
      setFyersFeedback({ ok: false, text: 'Sign in to Cloud Sync first.' });
      return;
    }
    setFyersBusy(true);
    setFyersFeedback(null);
    const res = await saveFyersCentralConfig(workerUrl, cloudState.token, {
      appId: fyersAppId.trim(),
      secretKey: fyersSecret.trim(),
      fyersId: fyersClientId.trim(),
      pin: fyersPin.trim(),
      totpKey: fyersTotpKey.trim(),
    });
    setFyersBusy(false);
    setFyersFeedback({ ok: res.ok, text: res.message });
    if (res.status) setFyersStatus(res.status);
    if (res.ok) {
      setFyersSecret('');
      setFyersPin('');
      setFyersTotpKey('');
      setFyersFormOpen(false);
    }
  };

  const handleRefreshCentralFyers = async () => {
    if (!cloudState.token) {
      setFyersFeedback({ ok: false, text: 'Sign in to Cloud Sync first.' });
      return;
    }
    setFyersBusy(true);
    setFyersFeedback(null);
    const res = await refreshFyersCentralToken(workerUrl, cloudState.token);
    setFyersBusy(false);
    setFyersFeedback({ ok: res.ok, text: res.message });
    if (res.status) setFyersStatus(res.status);
  };

  const handleAuthorizeCentralFyersOAuth = async () => {
    if (!cloudState.token) {
      setFyersFeedback({ ok: false, text: 'Sign in to Cloud Sync first.' });
      return;
    }
    fyersPollAbortRef.current?.abort();
    const pollController = new AbortController();
    fyersPollAbortRef.current = pollController;
    const prevGeneratedAtMs = fyersStatus?.generatedAtMs ?? 0;
    const wasAlreadyConnected = Boolean(fyersStatus?.connected);

    setFyersBusy(true);
    setFyersFeedback(null);
    const start = await startFyersCentralOAuth(workerUrl, cloudState.token);
    if (pollController.signal.aborted) return;
    if (!start.ok || !start.authUrl) {
      setFyersBusy(false);
      setFyersFeedback({ ok: false, text: start.error || 'Could not start FYERS OAuth.' });
      return;
    }
    await openNativeExternalBrowser(start.authUrl);
    if (pollController.signal.aborted) return;
    if (start.isWorkerCallback) {
      setFyersAuthPasteOpen(false);
      setFyersFeedback({ ok: true, text: 'Approve FYERS login in browser — auto-connecting...' });
      for (let i = 0; i < 45; i += 1) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 2_000);
          const onAbort = () => {
            clearTimeout(t);
            resolve();
          };
          pollController.signal.addEventListener('abort', onAbort, { once: true });
        });
        if (pollController.signal.aborted) return;
        const latest = await fetchFyersCentralStatus(workerUrl, pollController.signal);
        if (pollController.signal.aborted) return;
        if (latest) {
          setFyersStatus(latest);
          const isFreshToken =
            !wasAlreadyConnected ||
            (typeof latest.generatedAtMs === 'number' && latest.generatedAtMs > prevGeneratedAtMs);
          if (latest.connected && isFreshToken) {
            setFyersBusy(false);
            setFyersFeedback({
              ok: true,
              text: 'FYERS Central Hub LIVE! 15-Day automatic daily token refresh active.',
            });
            return;
          }
        }
      }
      if (!pollController.signal.aborted) {
        setFyersBusy(false);
        setFyersFeedback({
          ok: false,
          text: 'FYERS login approval timed out. If you approved in browser, tap Refresh Status.',
        });
      }
    } else {
      setFyersBusy(false);
      setFyersAuthPasteOpen(true);
      setFyersFeedback({
        ok: true,
        text: 'Browser me FYERS login karein, fir Redirect URL copy karke neeche paste karein (15 din auto-refresh start ho jayega).',
      });
    }
  };

  const handleExchangeCentralFyersAuthCode = async () => {
    if (!cloudState.token || !fyersAuthCodeInput.trim()) return;
    setFyersBusy(true);
    setFyersFeedback(null);
    const res = await exchangeFyersCentralAuthCode(workerUrl, cloudState.token, fyersAuthCodeInput.trim());
    setFyersBusy(false);
    setFyersFeedback({ ok: res.ok, text: res.message });
    if (res.status) setFyersStatus(res.status);
    if (res.ok) {
      setFyersAuthCodeInput('');
      setFyersAuthPasteOpen(false);
    }
  };

  const handleDisconnectCentralFyers = async () => {
    if (!cloudState.token) return;
    setFyersBusy(true);
    setFyersFeedback(null);
    const res = await disconnectFyersCentralConfig(workerUrl, cloudState.token);
    setFyersBusy(false);
    setFyersFeedback({ ok: res.ok, text: res.message });
    if (res.status) setFyersStatus(res.status);
  };

  return (
    <div
      data-testid="mobile-screen-menu"
      style={{
        flex: 1,
        overflowY: 'auto',
        backgroundColor: P.bg,
        padding: 14,
        paddingTop: 'calc(14px + env(safe-area-inset-top, 0px))',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      {/* Profile Card */}
      <div
        style={{
          padding: 14,
          borderRadius: 14,
          backgroundColor: P.surface,
          border: `1px solid ${P.border}`,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <div
          style={{
            width: 46,
            height: 46,
            borderRadius: 14,
            background: 'linear-gradient(135deg, #2962FF, #38BDF8)',
            color: '#FFFFFF',
            fontWeight: 800,
            fontSize: 16,
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
          }}
        >
          {initials}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <strong style={{ fontSize: 15, color: P.textStrong, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {cloudState.user?.displayName || 'Insiderview Trader'}
            </strong>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 800,
                padding: '2px 6px',
                borderRadius: 999,
                backgroundColor: 'rgba(245, 158, 11, 0.16)',
                color: sem.warningText,
                flexShrink: 0,
              }}
            >
              BETA
            </span>
          </div>
          <div style={{ fontSize: 12, color: P.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {cloudState.user?.email}
          </div>
          <div
            style={{
              fontSize: 10.5,
              color: hasSyncErr ? sem.dangerText : P.green,
              fontWeight: 600,
              marginTop: 2,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <CheckCircle2 size={11} />
            {hasSyncErr
              ? `Sync error · ${runtimeLabel}`
              : cloudState.lastSyncedAtMs
                ? `Edge Synced ${new Date(cloudState.lastSyncedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${runtimeLabel}`
                : `Ready · ${runtimeLabel}`}
          </div>
        </div>
      </div>

      {/* Automatic 3-Platform Cloud Sync Status (Desktop · Web · Mobile) */}
      <div
        style={{
          padding: 12,
          borderRadius: 12,
          backgroundColor: P.surface,
          border: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700, color: P.textStrong, minWidth: 0 }}>
            <Cloud size={15} color={sem.infoIcon} style={{ flexShrink: 0 }} />
            <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              Desktop · Web · Mobile Sync
            </span>
          </div>
          <span
            data-testid="mobile-autosync-status"
            style={{
              padding: '4px 9px',
              borderRadius: 999,
              border: hasSyncErr ? '1px solid rgba(239, 68, 68, 0.45)' : '1px solid rgba(16, 185, 129, 0.4)',
              backgroundColor: hasSyncErr ? 'rgba(239, 68, 68, 0.14)' : 'rgba(16, 185, 129, 0.14)',
              color: hasSyncErr ? sem.dangerText : P.green,
              fontSize: 10.5,
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              flexShrink: 0,
            }}
          >
            <CheckCircle2 size={11} />
            {cloudState.syncing ? 'Auto-Syncing...' : hasSyncErr ? 'Sync Retry Needed' : 'Auto-Sync ON'}
          </span>
        </div>

        {hasSyncErr && (
          <div
            style={{
              padding: '7px 9px',
              borderRadius: 8,
              backgroundColor: 'rgba(239, 68, 68, 0.1)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              fontSize: 11,
              color: sem.dangerText,
            }}
          >
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {cloudState.lastSyncError}
            </span>
            {onManualRetrySync && (
              <button
                type="button"
                onClick={onManualRetrySync}
                style={{
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: '1px solid rgba(239, 68, 68, 0.45)',
                  backgroundColor: 'transparent',
                  color: sem.dangerText,
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                Retry
              </button>
            )}
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
          {[
            { label: 'Drawings', value: drawingsCount },
            { label: 'Indicators', value: indicatorsCount },
            { label: 'Alerts', value: alertsCount },
            { label: 'Saved ★', value: favoritesCount },
          ].map((stat) => (
            <div
              key={stat.label}
              style={{
                padding: '8px 4px',
                borderRadius: 8,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
                textAlign: 'center',
              }}
            >
              <div style={{ fontSize: 15, fontWeight: 800, color: P.textStrong }}>{stat.value}</div>
              <div style={{ fontSize: 10, color: P.muted }}>{stat.label}</div>
            </div>
          ))}
        </div>
      </div>

      {/* FYERS Central Cloud Auto-Token Hub (1 Connection -> Desktop + Mobile + Web) */}
      <div
        data-testid="mobile-fyers-central-hub"
        style={{
          padding: 12,
          borderRadius: 12,
          backgroundColor: P.surface,
          border: `1px solid ${fyersStatus?.connected ? 'rgba(16, 185, 129, 0.35)' : P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <KeyRound size={15} color="#F59E0B" style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>FYERS Central Data Hub</div>
              <div style={{ fontSize: 10, color: P.muted }}>
                Auto daily TOTP token · Live NSE Chain, Charts &amp; L2 Depth
              </div>
            </div>
          </div>
          <span
            data-testid="mobile-fyers-status-badge"
            style={{
              padding: '3px 8px',
              borderRadius: 999,
              fontSize: 10,
              fontWeight: 800,
              whiteSpace: 'nowrap',
              flexShrink: 0,
              backgroundColor: fyersStatus?.connected
                ? 'rgba(16, 185, 129, 0.14)'
                : fyersStatus?.configured
                  ? 'rgba(245, 158, 11, 0.16)'
                  : P.surfaceAlt,
              color: fyersStatus?.connected
                ? P.green
                : fyersStatus?.configured
                  ? sem.warningText
                  : P.muted,
            }}
          >
            {fyersStatus?.connected
              ? 'LIVE · AUTO'
              : fyersStatus?.configured
                ? 'NEEDS REFRESH'
                : 'NOT LINKED'}
          </span>
        </div>

        {fyersStatus?.configured && (
          <div
            style={{
              padding: '7px 9px',
              borderRadius: 8,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.border}`,
              fontSize: 11,
              color: P.text,
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ color: P.muted }}>Account / App</span>
              <strong style={{ color: P.textStrong }}>
                {fyersStatus.fyersIdMasked || 'FYERS'} · {fyersStatus.appIdMasked || 'APP'}
              </strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ color: P.muted }}>Token Valid Until</span>
              <strong style={{ color: fyersStatus.connected ? P.green : sem.warningText }}>
                {fyersStatus.connected ? formatFyersExpiryIst(fyersStatus.expiresAtIso) : 'Authorize Needed'}
              </strong>
            </div>
            {fyersStatus.hasRefreshToken && (
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ color: P.muted }}>Auto-Refresh Mode</span>
                <strong style={{ color: P.green }}>15-Day Official API ON</strong>
              </div>
            )}
            {fyersStatus.lastError && !fyersStatus.connected && (
              <div style={{ fontSize: 10, color: sem.dangerText, marginTop: 2 }}>{fyersStatus.lastError}</div>
            )}
          </div>
        )}

        <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
          {fyersStatus?.configured && (
            <button
              type="button"
              data-testid="mobile-fyers-authorize-btn"
              disabled={fyersBusy}
              onClick={() => void handleAuthorizeCentralFyersOAuth()}
              style={{
                flex: '1 1 100%',
                padding: '8px 10px',
                borderRadius: 8,
                border: 'none',
                backgroundColor: '#10B981',
                color: '#FFFFFF',
                fontSize: 12,
                fontWeight: 800,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                cursor: fyersBusy ? 'wait' : 'pointer',
              }}
            >
              <KeyRound size={13} />
              {fyersBusy
                ? 'Connecting FYERS...'
                : fyersStatus.hasRefreshToken
                  ? 'Re-Authorize 15-Day Session'
                  : 'Authorize FYERS (15-Day Auto-Refresh)'}
            </button>
          )}
          {fyersStatus?.configured && (
            <button
              type="button"
              data-testid="mobile-fyers-refresh-btn"
              disabled={fyersBusy}
              onClick={() => void handleRefreshCentralFyers()}
              style={{
                flex: 1,
                padding: '7px 8px',
                borderRadius: 8,
                border: `1px solid ${P.accent}`,
                backgroundColor: P.accentSoft,
                color: P.accentText,
                fontSize: 11.5,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                cursor: fyersBusy ? 'wait' : 'pointer',
              }}
            >
              <RefreshCw size={12} />
              {fyersBusy ? 'Refreshing...' : 'Refresh Token'}
            </button>
          )}
          {fyersStatus?.source !== 'env_secrets' && (
            <button
              type="button"
              data-testid="mobile-fyers-configure-toggle"
              onClick={() => setFyersFormOpen((v) => !v)}
              style={{
                flex: 1,
                padding: '7px 8px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.inputBg,
                color: P.textStrong,
                fontSize: 11.5,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                cursor: 'pointer',
              }}
            >
              <span>{fyersStatus?.configured ? 'Update Keys' : 'Connect FYERS Once'}</span>
              {fyersFormOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          )}
        </div>

        {fyersAuthPasteOpen && (
          <div
            data-testid="mobile-fyers-oauth-paste-box"
            style={{
              padding: 9,
              borderRadius: 9,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.accent}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ fontSize: 10.5, color: P.muted }}>
              Browser login ke baad address bar ka Redirect URL (ya auth_code) paste karein:
            </div>
            <input
              type="text"
              value={fyersAuthCodeInput}
              onChange={(e) => setFyersAuthCodeInput(e.target.value)}
              placeholder="https://trade.fyers.in/api-login/redirect-uri/index.html?s=ok&auth_code=..."
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '8px 9px',
                borderRadius: 7,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surface,
                color: P.textStrong,
                fontSize: 11.5,
                outline: 'none',
              }}
            />
            <button
              type="button"
              disabled={fyersBusy || !fyersAuthCodeInput.trim()}
              onClick={() => void handleExchangeCentralFyersAuthCode()}
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                border: 'none',
                backgroundColor: P.accent,
                color: '#FFFFFF',
                fontSize: 12,
                fontWeight: 800,
                cursor: fyersBusy || !fyersAuthCodeInput.trim() ? 'not-allowed' : 'pointer',
                opacity: fyersBusy || !fyersAuthCodeInput.trim() ? 0.6 : 1,
              }}
            >
              Activate 15-Day Auto-Refresh
            </button>
          </div>
        )}

        {fyersFeedback && (
          <div
            style={{
              padding: '7px 9px',
              borderRadius: 8,
              fontSize: 11,
              fontWeight: 600,
              backgroundColor: fyersFeedback.ok ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.12)',
              border: `1px solid ${fyersFeedback.ok ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`,
              color: fyersFeedback.ok ? P.green : sem.dangerText,
            }}
          >
            {fyersFeedback.text}
          </div>
        )}

        {fyersFormOpen && fyersStatus?.source !== 'env_secrets' && (
          <div
            data-testid="mobile-fyers-config-form"
            style={{
              padding: 10,
              borderRadius: 10,
              backgroundColor: P.inputBg,
              border: `1px solid ${P.border}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
            }}
          >
            <div style={{ fontSize: 10.5, color: P.muted, lineHeight: 1.4 }}>
              Encrypted with AES-256-GCM on Cloudflare. Generates daily FYERS token automatically before 09:15 IST for Desktop, Mobile &amp; Web.
            </div>
            {(
              [
                { key: 'appId', label: 'App ID (e.g. XXXXXXXXXX-100)', val: fyersAppId, set: setFyersAppId, type: 'text' },
                { key: 'secret', label: 'Secret Key', val: fyersSecret, set: setFyersSecret, type: 'password' },
                { key: 'fyersId', label: 'FYERS Client ID (e.g. XB12345)', val: fyersClientId, set: setFyersClientId, type: 'text' },
                { key: 'pin', label: '4-Digit FYERS PIN', val: fyersPin, set: setFyersPin, type: 'password' },
                { key: 'totp', label: 'TOTP 2FA Secret Key (Base32)', val: fyersTotpKey, set: setFyersTotpKey, type: 'password' },
              ] as const
            ).map((field) => (
              <input
                key={field.key}
                type={field.type}
                placeholder={field.label}
                value={field.val}
                onChange={(e) => field.set(e.target.value)}
                autoComplete="off"
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 9px',
                  borderRadius: 7,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.surface,
                  color: P.textStrong,
                  fontSize: 12,
                  outline: 'none',
                }}
              />
            ))}
            <div style={{ display: 'flex', gap: 7, marginTop: 2 }}>
              <button
                type="button"
                data-testid="mobile-fyers-save-btn"
                disabled={fyersBusy || !fyersAppId.trim()}
                onClick={() => void handleSaveCentralFyers()}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: P.accent,
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: fyersBusy ? 'wait' : 'pointer',
                  opacity: fyersBusy || !fyersAppId.trim() ? 0.65 : 1,
                }}
              >
                {fyersBusy ? 'Verifying TOTP...' : 'Save & Activate Hub'}
              </button>
              {fyersStatus?.configured && (
                <button
                  type="button"
                  disabled={fyersBusy}
                  onClick={() => void handleDisconnectCentralFyers()}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid rgba(239, 68, 68, 0.45)',
                    backgroundColor: 'rgba(239, 68, 68, 0.12)',
                    color: sem.dangerText,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Unlink
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Public Multi-Broker Direct Connect Hub (8 Indian Brokers: Dhan, Upstox, FYERS, Zerodha, Groww, Samco, 5paisa, Sahi) */}
      <div
        data-testid="mobile-menu-indian-brokers"
        style={{
          padding: 12,
          borderRadius: 12,
          backgroundColor: P.surface,
          border: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <Link2 size={15} color={P.accentText} style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>
                Connect Your Indian Broker
              </div>
              <div style={{ fontSize: 10, color: P.muted }}>
                Direct login or manual API token · Personal encrypted vault
              </div>
            </div>
          </div>
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 800,
              padding: '2px 7px',
              borderRadius: 999,
              backgroundColor: brokerConnections.some((b) => b.connected) ? 'rgba(16,185,129,0.16)' : P.accentSoft,
              color: brokerConnections.some((b) => b.connected) ? P.green : P.accentText,
              whiteSpace: 'nowrap',
            }}
          >
            {brokerConnections.filter((b) => b.connected).length} / {INDIAN_BROKERS_LIST.length} Linked
          </span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 7 }}>
          {INDIAN_BROKERS_LIST.map((broker) => {
            const conn = brokerConnections.find((c) => c.brokerId === broker.id);
            const isLinked = Boolean(conn?.connected);
            return (
              <button
                key={broker.id}
                type="button"
                data-testid={`mobile-broker-card-${broker.id}`}
                onClick={() => setSelectedBrokerId(broker.id)}
                style={{
                  padding: '8px 9px',
                  borderRadius: 9,
                  border: `1px solid ${isLinked ? broker.accentColor : P.borderStrong}`,
                  backgroundColor: isLinked ? `${broker.accentColor}16` : P.inputBg,
                  color: P.textStrong,
                  textAlign: 'left',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  minWidth: 0,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 99,
                        backgroundColor: broker.accentColor,
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 800,
                        color: P.textStrong,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {broker.shortName}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 9.5,
                      color: isLinked ? P.green : P.muted,
                      fontWeight: isLinked ? 700 : 500,
                      marginTop: 2,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {isLinked
                      ? conn?.isPrimary
                        ? `Primary · ${conn.clientLabel || 'Live'}`
                        : `Linked · ${conn?.clientLabel || 'Live'}`
                      : broker.apiLabel}
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 800,
                    color: isLinked ? P.green : P.accentText,
                    flexShrink: 0,
                  }}
                >
                  {isLinked ? 'Manage' : 'Login →'}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Appearance Theme Switcher */}
      <div
        style={{
          padding: 12,
          borderRadius: 12,
          backgroundColor: P.surface,
          border: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>Appearance Theme</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          {(
            [
              { id: 'dark', label: 'Dark Pro', icon: Moon },
              { id: 'midnight', label: 'OLED Black', icon: Sparkles },
              { id: 'light', label: 'Light Day', icon: Sun },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`mobile-theme-${t.id}`}
                onClick={() => onChangeTheme(t.id)}
                style={{
                  padding: '9px 6px',
                  borderRadius: 9,
                  border: `1px solid ${active ? P.accent : P.border}`,
                  backgroundColor: active ? P.accentSoft : P.inputBg,
                  color: active ? P.accentText : P.text,
                  fontSize: 11.5,
                  fontWeight: 700,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 4,
                  cursor: 'pointer',
                }}
              >
                <Icon size={15} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Pro Chart & Device Toggles */}
      <div
        style={{
          padding: 12,
          borderRadius: 12,
          backgroundColor: P.surface,
          border: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>Chart &amp; Native Preferences</div>
        {[
          {
            id: 'haptics',
            label: 'Haptic Tactile Feedback',
            desc: 'Subtle vibration on taps, trades & alerts',
            icon: Vibrate,
            active: hapticsEnabled,
            onToggle: onToggleHaptics,
          },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              role="switch"
              aria-checked={item.active}
              onClick={item.onToggle}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '8px 6px',
                borderRadius: 8,
                background: 'transparent',
                border: 'none',
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Icon size={16} color={P.accentText} />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>{item.label}</div>
                  <div style={{ fontSize: 10.5, color: P.muted }}>{item.desc}</div>
                </div>
              </div>
              <span
                style={{
                  width: 38,
                  height: 22,
                  borderRadius: 999,
                  backgroundColor: item.active ? P.accent : P.borderStrong,
                  padding: 2,
                  display: 'inline-flex',
                  justifyContent: item.active ? 'flex-end' : 'flex-start',
                  alignItems: 'center',
                  flexShrink: 0,
                }}
              >
                <span style={{ width: 18, height: 18, borderRadius: 999, backgroundColor: '#FFFFFF' }} />
              </span>
            </button>
          );
        })}
      </div>

      {/* Alert Notifications & Runtime Vitals Card */}
      <div
        data-testid="mobile-menu-diagnostics"
        style={{
          padding: 12,
          borderRadius: 12,
          backgroundColor: P.surface,
          border: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: P.textStrong }}>
            <Bell size={14} color={P.accentText} />
            <span>Alert Notifications &amp; Vitals</span>
          </div>
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              padding: '2px 7px',
              borderRadius: 999,
              backgroundColor: notificationsEnabled ? 'rgba(16,185,129,0.14)' : 'rgba(245,158,11,0.14)',
              color: notificationsEnabled ? P.green : sem.warningText,
            }}
          >
            {notificationsEnabled ? 'Alerts Enabled' : 'Permission Needed'}
          </span>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          {!notificationsEnabled && onRequestNotifications && (
            <button
              type="button"
              data-testid="mobile-enable-notifications-btn"
              onClick={onRequestNotifications}
              style={{
                flex: 1,
                padding: '8px 10px',
                borderRadius: 8,
                border: `1px solid ${P.accent}`,
                backgroundColor: P.accentSoft,
                color: P.accentText,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Enable System Alerts
            </button>
          )}
          {onTestAlertNotification && (
            <button
              type="button"
              data-testid="mobile-test-notification-btn"
              onClick={onTestAlertNotification}
              style={{
                flex: 1,
                padding: '8px 10px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.inputBg,
                color: P.text,
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Send Test Alert
            </button>
          )}
        </div>

        {telemetrySnapshot && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
            {[
              {
                label: 'Cold TTID',
                value:
                  telemetrySnapshot.coldStartTtidMs !== null
                    ? `${telemetrySnapshot.coldStartTtidMs}ms`
                    : '—',
              },
              {
                label: 'Display',
                value:
                  telemetrySnapshot.diagnostics?.displayRefreshRateHz
                    ? `${telemetrySnapshot.diagnostics.displayRefreshRateHz}Hz`
                    : 'Auto',
              },
              {
                label: 'Long Tasks',
                value: String(telemetrySnapshot.longTaskCount),
              },
              {
                label: 'Crash Guard',
                value: telemetrySnapshot.errorCount === 0 ? 'Clean' : `${telemetrySnapshot.errorCount} err`,
              },
            ].map((m) => (
              <div
                key={m.label}
                style={{
                  padding: '6px 4px',
                  borderRadius: 8,
                  backgroundColor: P.inputBg,
                  border: `1px solid ${P.border}`,
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>{m.value}</div>
                <div style={{ fontSize: 9.5, color: P.muted }}>{m.label}</div>
              </div>
            ))}
          </div>
        )}

        {/* Background FCM Push Status (Killed-App Price Alerts) */}
        <div
          data-testid="mobile-menu-fcm-status"
          style={{
            padding: '8px 9px',
            borderRadius: 9,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: P.textStrong }}>
              Background Push (FCM)
            </span>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 800,
                padding: '2px 6px',
                borderRadius: 999,
                backgroundColor:
                  pushStatus?.fcmConfigured && (pushStatus.registeredDevices > 0 || telemetrySnapshot?.diagnostics?.hasFirebaseConfig)
                    ? 'rgba(16,185,129,0.16)'
                    : 'rgba(148,163,184,0.14)',
                color:
                  pushStatus?.fcmConfigured && (pushStatus.registeredDevices > 0 || telemetrySnapshot?.diagnostics?.hasFirebaseConfig)
                    ? P.green
                    : P.muted,
              }}
            >
              {pushStatus?.fcmConfigured && pushStatus.registeredDevices > 0
                ? `Active · ${pushStatus.registeredDevices} dev`
                : telemetrySnapshot?.diagnostics?.hasFirebaseConfig
                  ? 'Firebase Ready'
                  : 'Local Alerts Only'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 10, color: P.muted, lineHeight: 1.35 }}>
              {pushStatus?.fcmConfigured && pushStatus.registeredDevices > 0
                ? 'Price alerts fire even when the app is closed (5-min Edge monitor).'
                : 'Add Firebase google-services.json + Worker FCM key to enable killed-app push.'}
            </span>
            {cloudState.token && (
              <button
                type="button"
                data-testid="mobile-send-fcm-test-btn"
                disabled={pushTestBusy}
                onClick={() => void handleSendCloudPushTest()}
                style={{
                  padding: '5px 8px',
                  borderRadius: 7,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.surfaceAlt,
                  color: P.textStrong,
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: pushTestBusy ? 'wait' : 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {pushTestBusy ? 'Sending…' : 'Test Push'}
              </button>
            )}
          </div>
          {pushTestFeedback && (
            <div style={{ fontSize: 10, color: P.accentText, fontWeight: 600 }}>
              {pushTestFeedback}
            </div>
          )}
        </div>
      </div>

      {/* App Info, Auto-Update + Sign Out */}
      <div
        data-testid="mobile-menu-app-update"
        style={{
          padding: 12,
          borderRadius: 12,
          backgroundColor: P.surface,
          border: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
          <span style={{ color: P.muted, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Smartphone size={14} /> Insiderview Mobile Pro
          </span>
          <strong style={{ color: P.textStrong }}>
            v{telemetrySnapshot?.diagnostics?.versionName || APP_VERSION}
          </strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
          <span style={{ color: P.muted, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={14} color={P.green} /> Security
          </span>
          <span style={{ color: P.green, fontWeight: 600 }}>HTTPS · JWT Edge Auth</span>
        </div>

        {/* Unified Multi-Platform App Update Status */}
        {appUpdate?.status === 'update-available' && appUpdate.latestVersion ? (
          <div
            data-testid="mobile-update-available-banner"
            style={{
              padding: 10,
              borderRadius: 10,
              border: `1px solid ${P.accent}`,
              backgroundColor: P.accentSoft,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 800, color: P.accentText }}>
                Update Available · v{appUpdate.latestVersion}
              </span>
              {appUpdate.apkSizeBytes > 0 && isNativeCapacitorApp() && (
                <span style={{ fontSize: 10.5, fontWeight: 600, color: P.muted }}>
                  {(appUpdate.apkSizeBytes / (1024 * 1024)).toFixed(1)} MB
                </span>
              )}
            </div>
            <button
              type="button"
              data-testid="mobile-install-update-btn"
              onClick={onInstallAppUpdate}
              style={{
                width: '100%',
                padding: '9px 12px',
                borderRadius: 8,
                border: 'none',
                backgroundColor: P.accent,
                color: '#FFFFFF',
                fontSize: 12.5,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                cursor: 'pointer',
              }}
            >
              <ArrowDownToLine size={14} />
              {isNativeCapacitorApp()
                ? appUpdate.apkDownloadUrl
                  ? 'Update Now (Direct In-App)'
                  : 'Open Release Page'
                : 'Reload to Latest Web Version'}
            </button>
          </div>
        ) : (
          onCheckForUpdates && (
            <button
              type="button"
              data-testid="mobile-check-updates-btn"
              disabled={isCheckingUpdate}
              onClick={onCheckForUpdates}
              style={{
                width: '100%',
                padding: '8px 10px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.inputBg,
                color: P.text,
                fontSize: 12,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                cursor: isCheckingUpdate ? 'wait' : 'pointer',
                opacity: isCheckingUpdate ? 0.7 : 1,
              }}
            >
              <RefreshCw size={13} />
              {isCheckingUpdate
                ? 'Checking for updates...'
                : appUpdate?.status === 'up-to-date'
                  ? `Up to date (v${appUpdate.latestVersion || APP_VERSION}) · Check Again`
                  : 'Check for App Updates'}
            </button>
          )
        )}
        {/* Legal, Financial Disclaimer & Permanent Account Deletion (Google Play Compliant) */}
        <div
          data-testid="mobile-menu-legal-card"
          style={{
            padding: 10,
            borderRadius: 10,
            backgroundColor: P.inputBg,
            border: `1px solid ${P.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 10, color: P.muted, lineHeight: 1.45 }}>
            <ShieldAlert size={13} color={sem.warningText} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>
              <strong style={{ color: P.textStrong }}>Disclaimer:</strong> Paper trading is 100% simulated for educational &amp; analytical use only. Insiderview is not a SEBI-registered investment advisor or broker.
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <button
              type="button"
              data-testid="mobile-menu-privacy-btn"
              onClick={() => void openNativeExternalBrowser(legalUrls.privacyUrl)}
              style={{
                padding: '7px 8px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surface,
                color: P.text,
                fontSize: 11,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                cursor: 'pointer',
              }}
            >
              <FileText size={12} color={P.accentText} />
              Privacy Policy
              <ExternalLink size={10} color={P.muted} />
            </button>
            <button
              type="button"
              data-testid="mobile-menu-terms-btn"
              onClick={() => void openNativeExternalBrowser(legalUrls.termsUrl)}
              style={{
                padding: '7px 8px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surface,
                color: P.text,
                fontSize: 11,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                cursor: 'pointer',
              }}
            >
              <FileText size={12} color={P.accentText} />
              Terms &amp; Rules
              <ExternalLink size={10} color={P.muted} />
            </button>
          </div>
          {cloudState.token && (
            <button
              type="button"
              data-testid="mobile-delete-account-open-btn"
              onClick={() => {
                setDeleteConfirmInput('');
                setDeleteError(null);
                setDeleteModalOpen(true);
              }}
              style={{
                width: '100%',
                padding: '7px 10px',
                borderRadius: 8,
                border: '1px solid rgba(239, 68, 68, 0.35)',
                backgroundColor: 'rgba(239, 68, 68, 0.08)',
                color: sem.dangerText,
                fontSize: 11,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                cursor: 'pointer',
              }}
            >
              <Trash2 size={12} />
              Delete Account &amp; Cloud Data
            </button>
          )}
        </div>

        <button
          type="button"
          data-testid="mobile-menu-logout-btn"
          onClick={onSignOut}
          style={{
            marginTop: 4,
            padding: '10px 12px',
            borderRadius: 9,
            border: '1px solid rgba(239, 68, 68, 0.45)',
            backgroundColor: 'rgba(239, 68, 68, 0.12)',
            color: sem.dangerText,
            fontSize: 13,
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            cursor: 'pointer',
          }}
        >
          <LogOut size={15} />
          Sign Out of Account
        </button>
      </div>

      {/* 8-Broker Direct Connect Bottom Sheet */}
      <MobileBrokerConnectModal
        open={selectedBrokerId !== null}
        brokerId={selectedBrokerId}
        palette={P}
        workerUrl={workerUrl}
        authToken={cloudState.token}
        connection={brokerConnections.find((b) => b.brokerId === selectedBrokerId) ?? null}
        hapticsEnabled={hapticsEnabled}
        onUpdated={(next) => setBrokerConnections(next)}
        onClose={() => setSelectedBrokerId(null)}
      />

      {/* Permanent Account & Cloud Data Deletion Confirmation Modal */}
      {deleteModalOpen && (
        <div
          data-testid="mobile-delete-account-modal"
          onClick={() => !deleteBusy && setDeleteModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 96,
            backgroundColor: 'rgba(2, 6, 15, 0.78)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 380,
              borderRadius: 14,
              backgroundColor: P.surface,
              border: '1px solid rgba(239, 68, 68, 0.45)',
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              boxShadow: '0 20px 50px rgba(0,0,0,0.65)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 14, color: sem.dangerText }}>Delete Account Permanently</strong>
              <button
                type="button"
                aria-label="Close"
                onClick={() => !deleteBusy && setDeleteModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: P.muted, cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <p style={{ margin: 0, fontSize: 11.5, color: P.muted, lineHeight: 1.45 }}>
              This permanently erases your Insiderview account, synced drawings, indicators, alerts, paper-trading records, push tokens, and encrypted broker connections. This action cannot be undone.
            </p>
            <label style={{ fontSize: 11, fontWeight: 700, color: P.textStrong }}>
              Type <code>DELETE</code> to confirm:
            </label>
            <input
              type="text"
              data-testid="mobile-delete-account-confirm-input"
              value={deleteConfirmInput}
              onChange={(e) => setDeleteConfirmInput(e.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '9px 10px',
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.inputBg,
                color: P.textStrong,
                fontSize: 13,
                fontWeight: 800,
                outline: 'none',
              }}
            />
            {deleteError && (
              <div style={{ fontSize: 11, fontWeight: 700, color: sem.dangerText }}>{deleteError}</div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteModalOpen(false)}
                style={{
                  flex: 1,
                  padding: '9px 10px',
                  borderRadius: 8,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  color: P.text,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="mobile-delete-account-confirm-btn"
                disabled={deleteBusy || deleteConfirmInput.trim().toUpperCase() !== 'DELETE'}
                onClick={() => void handleConfirmDeleteAccount()}
                style={{
                  flex: 1,
                  padding: '9px 10px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: '#DC2626',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: deleteBusy ? 'wait' : 'pointer',
                  opacity: deleteBusy || deleteConfirmInput.trim().toUpperCase() !== 'DELETE' ? 0.5 : 1,
                }}
              >
                {deleteBusy ? 'Deleting...' : 'Delete Forever'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
