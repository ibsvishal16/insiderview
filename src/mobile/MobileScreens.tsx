import React, { Suspense, lazy, memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Bell,
  Briefcase,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  EyeOff,
  FileText,
  Fingerprint,
  Flame,
  Landmark,
  Link2,
  Lock,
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
import {
  DEFAULT_CLOUD_SYNC_URL,
  isSameInstrumentId,
  sharedCloudSyncClient,
  type CloudSyncState,
} from '../services/cloudSyncClient';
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
import {
  formatIntegrityReasonLabel,
  isNativeCapacitorApp,
  openNativeExternalBrowser,
  type NativeDeviceIntegrityStatus,
} from './mobileNativeBridge';
import {
  fetchCloudPushStatus,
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
import { MobileBrokerHubModal } from './MobileBrokerHubModal';
import { UNIFIED_BROKER_CATALOG } from '../services/trading/brokerCatalog';
import { MobileCoinDcxLivePanel } from './MobileCoinDcxLivePanel';
import {
  fetchSecurityAuditLog,
  type CoinDcxLiveAccount,
  type CoinDcxLiveStatus,
  type CoinDcxMarketType,
  type SecurityAuditLogEntry,
} from '../services/coindcxLiveClient';

export type MobilePrimaryTab = 'watchlist' | 'chart' | 'options' | 'scanner' | 'trade' | 'menu';
export type MobileThemeMode = 'dark' | 'light' | 'midnight' | 'nebula';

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
  isMaker?: boolean;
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
export type MobileWatchlistSegment = 'ALL' | 'FUTURES' | 'SPOT';
export type MobileWatchlistSort = 'default' | 'gainers' | 'losers';

const symbolSearchBlobCache = new WeakMap<MobileSymbolEntry, string>();
const NOOP_VOID = () => {};

function getSymbolSearchBlob(s: MobileSymbolEntry): string {
  let blob = symbolSearchBlobCache.get(s);
  if (blob === undefined) {
    const extra =
      s.productType === 'FUTURES'
        ? ' futures perp'
        : s.productType === 'SPOT'
          ? ' spot'
          : '';
    const alias = s.provider === 'EXNESS_API' ? ' swissquote' : '';
    blob = `${s.symbol} ${s.displayName} ${s.category} ${s.provider}${extra}${alias}`.toLowerCase();
    symbolSearchBlobCache.set(s, blob);
  }
  return blob;
}

export function filterAndSortWatchlistSymbols(
  symbols: readonly MobileSymbolEntry[],
  quotes: Record<string, WatchlistQuoteItem>,
  favSet: ReadonlySet<string>,
  category: MobileWatchlistCategory,
  query: string,
  sortBy: MobileWatchlistSort,
  segment: MobileWatchlistSegment = 'ALL',
): MobileSymbolEntry[] {
  const q = query.trim().toLowerCase();
  const filtered = symbols.filter((s) => {
    if (category === 'FAV' && !favSet.has(s.id)) return false;
    if (category === 'BINANCE' && !s.provider.startsWith('BINANCE')) return false;
    if (category === 'COINDCX' && !s.provider.startsWith('COINDCX')) return false;
    if (category === 'FOREX' && s.category !== 'FOREX') return false;
    if (category === 'INDIAN' && s.provider !== 'FYERS' && s.provider !== 'NSE') return false;
    if (category === 'METALS' && s.category !== 'METALS') return false;
    if (segment !== 'ALL' && (category === 'COINDCX' || category === 'BINANCE' || category === 'ALL')) {
      const isOption = s.productType === 'OPTIONS';
      const isFut =
        !isOption &&
        (s.productType === 'FUTURES' ||
          s.provider === 'COINDCX_FUTURES' ||
          s.provider === 'BINANCE_FUTURES');
      const isSpot =
        !isOption &&
        (s.productType === 'SPOT' ||
          s.provider === 'COINDCX_SPOT' ||
          s.provider === 'BINANCE_SPOT');
      if (segment === 'FUTURES' && !isFut) return false;
      if (segment === 'SPOT' && !isSpot) return false;
    }
    if (!q) return true;
    return getSymbolSearchBlob(s).includes(q);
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

/**
 * Compact zero-jitter SVG intraday momentum curve & high-low range micro-bar
 * built purely from live quote OHLC / changePct fields.
 */
const WatchlistMiniSparkline: React.FC<{
  quote: WatchlistQuoteItem | undefined;
  pct: number | null;
  isUp: boolean;
  P: MobilePalette;
}> = memo(({ quote, pct, isUp, P }) => {
  if (!quote) {
    return (
      <span
        aria-hidden="true"
        style={{
          display: 'inline-block',
          width: 36,
          height: 12,
          borderRadius: 4,
          backgroundColor: P.surfaceAlt,
          animation: 'ivWatchlistPulse 1.3s ease-in-out infinite',
        }}
      />
    );
  }

  const stroke = pct === null || Math.abs(pct) < 0.005 ? P.muted : isUp ? P.green : P.red;
  const px = quote.price;
  const openPx =
    typeof quote.open === 'number' && quote.open > 0
      ? quote.open
      : pct !== null && 1 + pct / 100 > 0.05
        ? px / (1 + pct / 100)
        : px;

  const hasRange =
    typeof quote.high === 'number' &&
    typeof quote.low === 'number' &&
    quote.high > quote.low;

  let ys: number[];
  if (hasRange) {
    const hi = quote.high!;
    const lo = quote.low!;
    const span = Math.max(1e-9, hi - lo);
    const mid1 = isUp ? lo : hi;
    const mid2 = isUp ? hi : lo;
    const raw = [openPx, mid1, mid2, px];
    ys = raw.map((v) => Math.max(2, Math.min(14, 14 - ((v - lo) / span) * 11)));
  } else {
    const mag = Math.min(1, Math.abs(pct ?? 0) / 4.5);
    const delta = 5.5 * (0.3 + 0.7 * mag);
    if (pct === null || Math.abs(pct) < 0.005) {
      ys = [8, 8, 8, 8];
    } else if (isUp) {
      ys = [8 + delta * 0.85, 8 + delta * 0.35, 8 - delta * 0.45, 8 - delta];
    } else {
      ys = [8 - delta * 0.85, 8 - delta * 0.35, 8 + delta * 0.45, 8 + delta];
    }
  }

  const xs = [2, 13, 25, 36];
  const d = `M ${xs[0]} ${ys[0].toFixed(1)} L ${xs[1]} ${ys[1].toFixed(1)} L ${xs[2]} ${ys[2].toFixed(1)} L ${xs[3]} ${ys[3].toFixed(1)}`;
  const areaD = `${d} L 36 16 L 2 16 Z`;
  const rangeRatio = hasRange
    ? Math.max(0.05, Math.min(0.95, (px - quote.low!) / (quote.high! - quote.low!)))
    : null;

  return (
    <div
      data-testid="watchlist-sparkline"
      aria-hidden="true"
      style={{
        width: 36,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 2,
      }}
    >
      <svg width="36" height="16" viewBox="0 0 38 16" fill="none" style={{ display: 'block', overflow: 'visible' }}>
        <path d={areaD} fill={stroke} fillOpacity="0.14" />
        <path d={d} stroke={stroke} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={xs[3]} cy={ys[3].toFixed(1)} r="1.8" fill={stroke} />
      </svg>
      {rangeRatio !== null && (
        <div
          style={{
            position: 'relative',
            width: 34,
            height: 2,
            borderRadius: 99,
            backgroundColor: P.borderStrong,
          }}
        >
          <span
            style={{
              position: 'absolute',
              left: `${(rangeRatio * 100).toFixed(0)}%`,
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 4,
              height: 4,
              borderRadius: 99,
              backgroundColor: stroke,
            }}
          />
        </div>
      )}
    </div>
  );
});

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
  const [segment, setSegment] = useState<MobileWatchlistSegment>('ALL');
  const [sortBy, setSortBy] = useState<MobileWatchlistSort>('default');
  const [visibleLimit, setVisibleLimit] = useState(120);
  const sem = resolveSemanticColors(P);

  const favSet = useMemo(() => new Set(favorites), [favorites]);
  const showSegmentTabs = category === 'COINDCX' || category === 'BINANCE';

  const segmentCounts = useMemo(() => {
    if (!showSegmentTabs) return { all: 0, futures: 0, spot: 0 };
    let all = 0;
    let futures = 0;
    let spot = 0;
    const prefix = category === 'COINDCX' ? 'COINDCX' : 'BINANCE';
    for (const s of symbols) {
      if (!s.provider.startsWith(prefix)) continue;
      all += 1;
      if (s.productType === 'OPTIONS') continue;
      const isFut = s.productType === 'FUTURES' || s.provider.endsWith('_FUTURES');
      if (isFut) futures += 1;
      else spot += 1;
    }
    return { all, futures, spot };
  }, [symbols, category, showSegmentTabs]);

  const filteredRows = useMemo(
    () =>
      filterAndSortWatchlistSymbols(
        symbols,
        {},
        favSet,
        category,
        deferredQuery,
        'default',
        showSegmentTabs ? segment : 'ALL',
      ),
    [symbols, favSet, category, deferredQuery, segment, showSegmentTabs],
  );

  const rows = useMemo(() => {
    if (sortBy === 'default') return filteredRows;
    return filterAndSortWatchlistSymbols(filteredRows, quotes, favSet, 'ALL', '', sortBy);
  }, [filteredRows, sortBy, quotes, favSet]);

  const visibleRows = useMemo(() => rows.slice(0, visibleLimit), [rows, visibleLimit]);

  return (
    <div
      data-testid="mobile-screen-watchlist"
      className="iv-tab-enter"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        backgroundColor: P.bg,
        overflow: 'hidden',
      }}
    >
      <style>{'@keyframes ivWatchlistPulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 0.85; } }'}</style>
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
                minHeight: 34,
                padding: '6px 12px',
                borderRadius: 9,
                border: `1px solid ${sortBy !== 'default' ? P.accent : P.borderStrong}`,
                backgroundColor: sortBy !== 'default' ? P.accentSoft : P.surfaceAlt,
                color: sortBy !== 'default' ? P.accentText : P.text,
                fontSize: 11.5,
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
                  if (tab.id !== 'COINDCX' && tab.id !== 'BINANCE') {
                    setSegment('ALL');
                  }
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

        {/* Futures / Spot Sub-Filter when browsing CoinDCX or Binance */}
        {showSegmentTabs && (
          <div
            data-testid="mobile-wl-segment-bar"
            style={{ display: 'flex', gap: 6, alignItems: 'center' }}
          >
            {(
              [
                { id: 'ALL', label: `All (${segmentCounts.all})` },
                { id: 'FUTURES', label: `Futures (${segmentCounts.futures})` },
                { id: 'SPOT', label: `Spot (${segmentCounts.spot})` },
              ] as const
            ).map((seg) => {
              const active = segment === seg.id;
              const segColor =
                seg.id === 'FUTURES'
                  ? '#A855F7'
                  : seg.id === 'SPOT'
                    ? '#0EA5E9'
                    : P.accent;
              return (
                <button
                  key={seg.id}
                  type="button"
                  data-testid={`mobile-wl-segment-${seg.id}`}
                  onClick={() => {
                    setSegment(seg.id);
                    setVisibleLimit(120);
                  }}
                  style={{
                    flex: 1,
                    padding: '5px 8px',
                    borderRadius: 7,
                    border: `1px solid ${active ? segColor : P.border}`,
                    backgroundColor: active ? `${segColor}24` : P.inputBg,
                    color: active ? segColor : P.muted,
                    fontSize: 11,
                    fontWeight: 800,
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                  }}
                >
                  {seg.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Column Header */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) 36px auto 64px',
          gap: 5,
          padding: '7px 12px',
          borderBottom: `1px solid ${P.border}`,
          fontSize: 10.5,
          fontWeight: 700,
          color: P.muted,
          textTransform: 'uppercase',
          letterSpacing: '0.04em',
        }}
      >
        <span>Symbol</span>
        <span style={{ textAlign: 'center' }}>Trend</span>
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
                    gridTemplateColumns: 'minmax(0, 1fr) 36px auto 64px',
                    alignItems: 'center',
                    gap: 5,
                    padding: '10px 12px',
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
                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 800,
                          color: P.textStrong,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {s.symbol}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, marginTop: 1 }}>
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 800,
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
                        <span
                          style={{
                            fontSize: 10.5,
                            color: P.muted,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {s.displayName}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>
                    <WatchlistMiniSparkline quote={q} pct={pct} isUp={isUp} P={P} />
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
                      display: 'flex',
                      justifyContent: 'flex-end',
                    }}
                  >
                    {q ? (
                      formatCompactPrice(q.price, s.pricePrecision)
                    ) : (
                      <span
                        data-testid={`watchlist-price-skeleton-${s.id}`}
                        aria-label="Loading quote"
                        style={{
                          display: 'inline-block',
                          width: 54,
                          height: 14,
                          borderRadius: 4,
                          backgroundColor: P.surfaceAlt,
                          animation: 'ivWatchlistPulse 1.3s ease-in-out infinite',
                        }}
                      />
                    )}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', flexShrink: 0 }}>
                    <span
                      style={{
                        minWidth: 68,
                        textAlign: 'center',
                        padding: '5px 8px',
                        borderRadius: 7,
                        fontSize: pct === null ? 10.5 : 12,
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
const LazyMobileMacroPanels = lazy(() => import('./MobileMacroPanels'));

export type MobileScannerTab = 'sector' | 'fii-dii' | 'delivery' | 'calendar' | 'cot' | 'movers';

export const MobileScannerScreen: React.FC<{
  palette: MobilePalette;
  symbols: readonly MobileSymbolEntry[];
  quotes: Record<string, WatchlistQuoteItem>;
  favorites: string[];
  serverUrl?: string;
  initialTab?: MobileScannerTab;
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
  initialTab,
  onToggleFavorite,
  onSelectSymbol,
  onRefreshQuotes,
  isRefreshing = false,
}) => {
  const [scannerTab, setScannerTab] = useState<MobileScannerTab>(initialTab ?? 'sector');
  const [instRefreshSignal, setInstRefreshSignal] = useState(0);
  const [filter, setFilter] = useState<'movers' | 'gainers' | 'losers' | 'forex'>('movers');
  const [visibleLimit, setVisibleLimit] = useState(60);
  const favSet = useMemo(() => new Set(favorites), [favorites]);

  useEffect(() => {
    if (initialTab) {
      setScannerTab(initialTab);
    }
  }, [initialTab]);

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
      className="iv-tab-enter"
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
                      : scannerTab === 'calendar'
                        ? 'Global High-Impact Economic Calendar & Releases'
                        : scannerTab === 'cot'
                          ? 'Official CFTC Weekly Institutional COT Positioning'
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
              {scannerTab === 'calendar'
                ? 'MACRO LIVE'
                : scannerTab === 'cot'
                  ? 'CFTC COT'
                  : scannerTab !== 'movers'
                    ? 'NSE EDGE'
                    : hasLiveQuotes
                      ? 'LIVE'
                      : 'SYNCING'}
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

        {/* Scrollable 6-Tab Institutional Scanner & Macro Switcher */}
        <div
          role="tablist"
          aria-label="Scanner sections"
          style={{
            display: 'flex',
            gap: 5,
            overflowX: 'auto',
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
              { id: 'calendar', label: 'Calendar' },
              { id: 'cot', label: 'COT' },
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
                  flex: '1 0 auto',
                  minWidth: 64,
                  padding: '7px 8px',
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

      {/* Institutional & Macro Lazy Panels (Sector, FII/DII, Delivery, Economic Calendar, CFTC COT) */}
      {scannerTab === 'calendar' || scannerTab === 'cot' ? (
        <Suspense
          fallback={
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[0, 1, 2, 3].map((k) => (
                <div
                  key={k}
                  style={{
                    height: 76,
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
          <LazyMobileMacroPanels
            mode={scannerTab}
            palette={P}
            serverUrl={serverUrl}
            symbols={symbols}
            onSelectSymbol={onSelectSymbol}
            refreshSignal={instRefreshSignal}
          />
        </Suspense>
      ) : scannerTab !== 'movers' ? (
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
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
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
  allowCoinDcxRealTrading?: boolean;
  isSignedIn?: boolean;
  coinDcxLiveStatus?: CoinDcxLiveStatus | null;
  coinDcxLiveAccount?: CoinDcxLiveAccount | null;
  coinDcxLiveLoading?: boolean;
  exitingCoinDcxPositionIds?: ReadonlySet<string>;
  cancellingCoinDcxOrderIds?: ReadonlySet<string>;
  updatingCoinDcxTpSlIds?: ReadonlySet<string>;
  deviceIntegrityBlocked?: boolean;
  deviceIntegrityReasons?: string[];
  onRefreshCoinDcxLive?: () => void;
  onOpenCoinDcxConnect?: () => void;
  onExitCoinDcxPosition?: (positionId: string) => void;
  onUpdateCoinDcxPositionTpSl?: (params: {
    positionId: string;
    pair: string;
    slPrice: number | null;
    tpPrice: number | null;
  }) => Promise<boolean> | void;
  onCancelCoinDcxOrder?: (orderId: string, marketType: CoinDcxMarketType) => void;
  onCoinDcxLiveVisibilityChange?: (visible: boolean) => void;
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
  allowCoinDcxRealTrading = false,
  isSignedIn = false,
  coinDcxLiveStatus = null,
  coinDcxLiveAccount = null,
  coinDcxLiveLoading = false,
  exitingCoinDcxPositionIds,
  cancellingCoinDcxOrderIds,
  updatingCoinDcxTpSlIds,
  deviceIntegrityBlocked = false,
  deviceIntegrityReasons = [],
  onRefreshCoinDcxLive,
  onOpenCoinDcxConnect,
  onExitCoinDcxPosition,
  onUpdateCoinDcxPositionTpSl,
  onCancelCoinDcxOrder,
  onCoinDcxLiveVisibilityChange,
}) => {
  const [subTab, setSubTab] = useState<'trade' | 'coindcx_live' | 'alerts'>('trade');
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
    if (!allowCoinDcxRealTrading && subTab === 'coindcx_live') {
      setSubTab('trade');
    }
  }, [allowCoinDcxRealTrading, subTab]);

  useEffect(() => {
    const isVisible = allowCoinDcxRealTrading && subTab === 'coindcx_live';
    onCoinDcxLiveVisibilityChange?.(isVisible);
    return () => {
      if (isVisible) onCoinDcxLiveVisibilityChange?.(false);
    };
  }, [allowCoinDcxRealTrading, subTab, onCoinDcxLiveVisibilityChange]);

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
      className="iv-tab-enter"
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

        {/* Sub-tab switcher: Paper | CoinDCX Live (direct builds) | Alerts */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: allowCoinDcxRealTrading ? '1fr 1fr 0.85fr' : '1fr 1fr',
            gap: 6,
          }}
        >
          <button
            type="button"
            data-testid="mobile-trade-subtab-paper"
            onClick={() => setSubTab('trade')}
            style={{
              padding: '7px 8px',
              borderRadius: 9,
              border: `1px solid ${subTab === 'trade' ? P.accent : P.border}`,
              backgroundColor: subTab === 'trade' ? P.accentSoft : P.surfaceAlt,
              color: subTab === 'trade' ? P.accentText : P.text,
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            Paper ({positions.length + pendingOrders.length})
          </button>
          {allowCoinDcxRealTrading && (
            <button
              type="button"
              data-testid="mobile-trade-subtab-coindcx-live"
                onClick={() => {
                  setSubTab('coindcx_live');
                }}
              style={{
                padding: '7px 8px',
                borderRadius: 9,
                border: `1px solid ${subTab === 'coindcx_live' ? '#F59E0B' : P.border}`,
                backgroundColor: subTab === 'coindcx_live' ? 'rgba(245,158,11,0.16)' : P.surfaceAlt,
                color: subTab === 'coindcx_live' ? '#F59E0B' : P.text,
                fontSize: 11.5,
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                whiteSpace: 'nowrap',
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 99,
                  backgroundColor: coinDcxLiveStatus?.connected ? P.green : '#F59E0B',
                  flexShrink: 0,
                }}
              />
              <span>CoinDCX Live</span>
            </button>
          )}
          <button
            type="button"
            data-testid="mobile-trade-subtab-alerts"
            onClick={() => setSubTab('alerts')}
            style={{
              padding: '7px 8px',
              borderRadius: 9,
              border: `1px solid ${subTab === 'alerts' ? P.accent : P.border}`,
              backgroundColor: subTab === 'alerts' ? P.accentSoft : P.surfaceAlt,
              color: subTab === 'alerts' ? P.accentText : P.text,
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              whiteSpace: 'nowrap',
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

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {subTab === 'alerts' ? (
          renderAlertsBody()
        ) : subTab === 'coindcx_live' && allowCoinDcxRealTrading ? (
          <MobileCoinDcxLivePanel
            palette={P}
            isSignedIn={isSignedIn}
            status={coinDcxLiveStatus}
            account={coinDcxLiveAccount}
            loading={coinDcxLiveLoading}
            exitingPositionIds={exitingCoinDcxPositionIds}
            cancellingOrderIds={cancellingCoinDcxOrderIds}
            updatingTpSlPositionIds={updatingCoinDcxTpSlIds}
            deviceIntegrityBlocked={deviceIntegrityBlocked}
            deviceIntegrityReasons={deviceIntegrityReasons}
            onRefresh={onRefreshCoinDcxLive || NOOP_VOID}
            onOpenConnectModal={onOpenCoinDcxConnect || NOOP_VOID}
            onExitPosition={onExitCoinDcxPosition || NOOP_VOID}
            onUpdatePositionTpSl={onUpdateCoinDcxPositionTpSl}
            onCancelOrder={onCancelCoinDcxOrder || NOOP_VOID}
          />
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
                            color: ord.side === 'LONG' ? sem.infoIcon : sem.dangerText,
                          }}
                        >
                          {formatPendingOrderTypeLabel(ord.orderType)} ·{' '}
                          {ord.lots && ord.lotSize && ord.lotSize > 1
                            ? `${ord.lots}L (${ord.qty})`
                            : ord.accountId === 'exness_usd'
                              ? `${ord.qty}L`
                              : ord.qty}
                        </span>
                        {ord.isAmo && (
                          <span
                            data-testid={`mobile-order-amo-badge-${ord.id}`}
                            style={{
                              fontSize: 9,
                              fontWeight: 800,
                              padding: '2px 5px',
                              borderRadius: 4,
                              backgroundColor: 'rgba(245, 158, 11, 0.18)',
                              color: '#FBBF24',
                              border: '1px solid rgba(245, 158, 11, 0.4)',
                            }}
                          >
                            AMO
                          </span>
                        )}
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
                        padding: '12px 12px',
                        borderRadius: 12,
                        backgroundColor: P.surface,
                        border: `1px solid ${P.border}`,
                        borderLeft: `3px solid ${pos.side === 'LONG' ? P.green : P.red}`,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        boxShadow: '0 2px 10px rgba(0,0,0,0.16)',
                      }}
                    >
                      {/* Zone 1: Header (Symbol + Direction Badge | Net P&L + ROE%) */}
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
                          <strong style={{ fontSize: 14, color: P.textStrong, textAlign: 'left', letterSpacing: '-0.01em' }}>
                            {pos.symbol}
                          </strong>
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 800,
                              padding: '2.5px 7px',
                              borderRadius: 5,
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
                              fontSize: 15,
                              fontWeight: 800,
                              color: pnl >= 0 ? P.green : P.red,
                              fontVariantNumeric: 'tabular-nums',
                              display: 'block',
                              lineHeight: 1.15,
                            }}
                          >
                            {formatPaperCurrency(pnl, posCcy, true)}
                          </strong>
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              color: P.muted,
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            Net ({evalRes.pnlPercent >= 0 ? '+' : ''}{evalRes.pnlPercent.toFixed(1)}%)
                          </span>
                        </div>
                      </div>

                      {/* Zone 2: Price Transition + Fees & Risk Pills + Exit CTA */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 11.5, color: P.muted }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: 1 }}>
                          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                            Avg <b style={{ color: P.textStrong }}>{formatCompactPrice(pos.entryPrice, prec)}</b> → Mark{' '}
                            <b style={{ color: P.textStrong }}>{formatCompactPrice(mark, prec)}</b>
                          </span>
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                            <span
                              data-testid={`mobile-pos-fees-${pos.id}`}
                              style={{
                                fontSize: 10,
                                color: P.muted,
                                fontVariantNumeric: 'tabular-nums',
                                padding: '2px 6px',
                                borderRadius: 5,
                                backgroundColor: P.inputBg,
                                border: `1px solid ${P.border}`,
                              }}
                            >
                              Gross {formatPaperCurrency(evalRes.grossPnl, posCcy, true)} · {evalRes.brokerLabel} Fees{' '}
                              <b style={{ color: sem.warningText }}>-{formatPaperCurrency(evalRes.totalFees, posCcy)}</b>
                            </span>
                            {pos.slPrice ? (
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 700,
                                  color: P.red,
                                  padding: '2px 6px',
                                  borderRadius: 5,
                                  backgroundColor: 'rgba(242,54,69,0.1)',
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                SL {formatCompactPrice(pos.slPrice, prec)}
                              </span>
                            ) : null}
                            {pos.tpPrice ? (
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 700,
                                  color: P.green,
                                  padding: '2px 6px',
                                  borderRadius: 5,
                                  backgroundColor: 'rgba(8,153,129,0.1)',
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                TP {formatCompactPrice(pos.tpPrice, prec)}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onClosePosition(pos)}
                          style={{
                            minHeight: 34,
                            padding: '6px 14px',
                            borderRadius: 8,
                            border: `1px solid ${P.borderStrong}`,
                            backgroundColor: P.surfaceAlt,
                            color: P.textStrong,
                            fontSize: 12,
                            fontWeight: 800,
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        >
                          Exit
                        </button>
                      </div>

                      {/* Zone 3: Option Time Decay & Greeks Footer */}
                      {opt && (
                        <div
                          data-testid={`mobile-pos-theta-${pos.id}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            gap: 6,
                            padding: '6px 9px',
                            borderRadius: 8,
                            backgroundColor: P.inputBg,
                            border: `1px solid ${P.border}`,
                            fontSize: 10.5,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          <span style={{ color: opt.positionThetaPerDay >= 0 ? P.green : sem.warningText, fontWeight: 700 }}>
                            Θ {formatPaperCurrency(opt.positionThetaPerDay, posCcy, true)}/d
                          </span>
                          <span style={{ color: opt.thetaDecayPnl >= 0 ? P.green : P.red, fontWeight: 700 }}>
                            Time Decay: {formatPaperCurrency(opt.thetaDecayPnl, posCcy, true)}
                          </span>
                          <span style={{ color: P.muted, fontWeight: 600 }}>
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
  onSignOutAllDevices?: () => Promise<void> | void;
  onAccountDeleted?: () => void;
  onManualRetrySync?: () => void;
  allowCoinDcxRealTrading?: boolean;
  coinDcxLiveStatus?: CoinDcxLiveStatus | null;
  onOpenCoinDcxConnect?: () => void;
  activeSymbol?: string;
  activeProvider?: string;
  onSelectPaperTrading?: () => void;
  onOpenScannerTab?: (tab: MobileScannerTab) => void;
  biometricAvailable?: boolean;
  biometricAppLockEnabled?: boolean;
  onToggleBiometricAppLock?: () => void;
  biometricOrderLockEnabled?: boolean;
  onToggleBiometricOrderLock?: () => void;
  hardwareKeystoreActive?: boolean;
  screenPrivacyEnabled?: boolean;
  onToggleScreenPrivacy?: () => void;
  deviceIntegrity?: NativeDeviceIntegrityStatus | null;
  onSensitiveModalChange?: (open: boolean) => void;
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
  onSignOutAllDevices,
  onAccountDeleted,
  onManualRetrySync,
  allowCoinDcxRealTrading = false,
  coinDcxLiveStatus = null,
  onOpenCoinDcxConnect,
  activeSymbol,
  activeProvider,
  onSelectPaperTrading,
  onOpenScannerTab,
  biometricAvailable = false,
  biometricAppLockEnabled = false,
  onToggleBiometricAppLock,
  biometricOrderLockEnabled = true,
  onToggleBiometricOrderLock,
  hardwareKeystoreActive = false,
  screenPrivacyEnabled = true,
  onToggleScreenPrivacy,
  deviceIntegrity = null,
  onSensitiveModalChange,
}) => {
  const workerUrl = (cloudState.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
  const [brokerConnections, setBrokerConnections] = useState<UserBrokerConnectionItem[]>([]);
  const [cloudPushStatus, setCloudPushStatus] = useState<CloudPushStatusResult | null>(null);
  const [brokersOpen, setBrokersOpen] = useState(false);
  const [brokerHubOpen, setBrokerHubOpen] = useState(false);
  const [selectedBrokerId, setSelectedBrokerId] = useState<IndianBrokerId | null>(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);
  const [logoutAllBusy, setLogoutAllBusy] = useState(false);
  const logoutAllResetTimerRef = useRef<number | null>(null);
  const [auditLogOpen, setAuditLogOpen] = useState(false);
  const [auditLogLoading, setAuditLogLoading] = useState(false);
  const [auditLogError, setAuditLogError] = useState<string | null>(null);
  const [auditShowAll, setAuditShowAll] = useState(false);
  const [auditLogData, setAuditLogData] = useState<{
    events: SecurityAuditLogEntry[];
    chainValid: boolean;
    vaultIsolationMode?: 'dedicated_vmk' | 'legacy_jwt_fallback';
  } | null>(null);
  const auditReqSeqRef = useRef(0);
  const menuMountedRef = useRef(true);

  useEffect(() => {
    menuMountedRef.current = true;
    return () => {
      menuMountedRef.current = false;
    };
  }, []);

  // Reset audit log state cleanly on sign-out or account switch (preventing cross-account leak)
  useEffect(() => {
    auditReqSeqRef.current += 1;
    setAuditLogData(null);
    setAuditLogError(null);
    setAuditLogOpen(false);
    setAuditShowAll(false);
    setAuditLogLoading(false);
  }, [cloudState.user?.id, Boolean(cloudState.token || cloudState.refreshToken)]);

  const loadSecurityAuditLog = async () => {
    if (!cloudState.token && !cloudState.refreshToken) return;
    const reqSeq = ++auditReqSeqRef.current;
    setAuditLogLoading(true);
    setAuditLogError(null);
    try {
      const cs = sharedCloudSyncClient.getState();
      const fresh = cs.token || cs.refreshToken ? await sharedCloudSyncClient.ensureFreshAccessToken() : null;
      const tok = fresh || (!cs.token && !cs.refreshToken ? cloudState.token : null);
      if (!menuMountedRef.current || auditReqSeqRef.current !== reqSeq) return;
      if (!tok) {
        setAuditLogData(null);
        setAuditLogError('Cloud session expired. Sign in again to verify audit log.');
        return;
      }
      const res = await fetchSecurityAuditLog(workerUrl, tok, 25);
      if (!menuMountedRef.current || auditReqSeqRef.current !== reqSeq) return;
      if (res.ok) {
        setAuditLogData({
          events: res.events,
          chainValid: res.chainValid,
          vaultIsolationMode: res.vaultIsolationMode,
        });
        setAuditLogError(null);
      } else {
        setAuditLogData(null);
        setAuditLogError(res.error || 'Could not verify audit log right now.');
      }
    } finally {
      if (menuMountedRef.current && auditReqSeqRef.current === reqSeq) {
        setAuditLogLoading(false);
      }
    }
  };

  useEffect(() => {
    onSensitiveModalChange?.(Boolean(selectedBrokerId || brokerHubOpen || deleteModalOpen || auditLogOpen));
    return () => {
      onSensitiveModalChange?.(false);
    };
  }, [selectedBrokerId, brokerHubOpen, deleteModalOpen, auditLogOpen, onSensitiveModalChange]);
  const legalUrls = useMemo(() => getLegalUrls(workerUrl), [workerUrl]);

  useEffect(() => {
    return () => {
      if (logoutAllResetTimerRef.current !== null) {
        window.clearTimeout(logoutAllResetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!cloudState.token && !cloudState.refreshToken) {
      setBrokerConnections([]);
      setCloudPushStatus(null);
      return;
    }
    let active = true;
    const resolveToken = async (): Promise<string | null> => {
      const fresh = await sharedCloudSyncClient.ensureFreshAccessToken();
      // Support unit tests that pass a mock cloudState.token directly without adopting into sharedCloudSyncClient
      if (fresh) return fresh;
      return !sharedCloudSyncClient.getState().token && cloudState.token ? cloudState.token : null;
    };
    void resolveToken().then((tok) => {
      if (!active || !tok) return;
      void fetchUserBrokerConnections(workerUrl, tok).then((list) => {
        if (active) setBrokerConnections(list);
      });
    });
    const fetchPush = () => {
      void resolveToken().then((tok) => {
        if (!active || !tok) return;
        void fetchCloudPushStatus({ serverUrl: workerUrl, authToken: tok }).then((status) => {
          if (active) setCloudPushStatus(status);
        });
      });
    };
    fetchPush();
    // Re-check once after 1.5s when notifications permission was just enabled so newly registered FCM token shows up
    const timer = notificationsEnabled ? window.setTimeout(fetchPush, 1_500) : null;
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [workerUrl, cloudState.token, cloudState.refreshToken, notificationsEnabled]);

  const handleConfirmDeleteAccount = async () => {
    if ((!cloudState.token && !cloudState.refreshToken) || deleteBusy) return;
    if (deleteConfirmInput.trim().toUpperCase() !== 'DELETE') {
      setDeleteError('Type DELETE in capital letters to confirm.');
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    const freshToken =
      (await sharedCloudSyncClient.ensureFreshAccessToken()) ||
      (!sharedCloudSyncClient.getState().token ? cloudState.token : null);
    if (!freshToken) {
      setDeleteBusy(false);
      setDeleteError('Session expired. Please sign in again to delete your account.');
      return;
    }
    const res = await deleteCloudUserAccount(workerUrl, freshToken, 'DELETE');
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

  const initials = (cloudState.user?.displayName || cloudState.user?.email || 'IV')
    .slice(0, 2)
    .toUpperCase();
  const sem = resolveSemanticColors(P);
  const hasSyncErr = Boolean(cloudState.lastSyncError);
  const linkedBrokerCount = brokerConnections.filter((b) => b.connected).length;
  const appVersionLabel = telemetrySnapshot?.diagnostics?.versionName || APP_VERSION;

  return (
    <>
    <div
      data-testid="mobile-screen-menu"
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: 'auto',
        WebkitOverflowScrolling: 'touch',
        backgroundColor: P.bg,
        padding: 14,
        paddingTop: 'calc(14px + env(safe-area-inset-top, 0px))',
        paddingBottom: 28,
      }}
    >
      <div className="iv-tab-enter" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* 1. Profile & Cloud Sync Card */}
      <div
        style={{
          padding: 14,
          borderRadius: 14,
          backgroundColor: P.surface,
          border: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 11,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            style={{
              width: 46,
              height: 46,
              borderRadius: 14,
              background: 'linear-gradient(135deg, #2962FF, #0EA5E9)',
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
              <strong
                style={{
                  fontSize: 15,
                  color: P.textStrong,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {cloudState.user?.displayName || 'Insiderview Trader'}
              </strong>
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 800,
                  padding: '2px 6px',
                  borderRadius: 999,
                  backgroundColor: P.accentSoft,
                  color: P.accentText,
                  flexShrink: 0,
                }}
              >
                v{appVersionLabel}
              </span>
            </div>
            <div
              style={{
                fontSize: 12,
                color: P.muted,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                marginTop: 1,
              }}
            >
              {cloudState.user?.email}
            </div>
          </div>
          <span
            data-testid="mobile-autosync-status"
            style={{
              padding: '4px 8px',
              borderRadius: 999,
              border: hasSyncErr
                ? '1px solid rgba(239, 68, 68, 0.45)'
                : '1px solid rgba(16, 185, 129, 0.38)',
              backgroundColor: hasSyncErr ? 'rgba(239, 68, 68, 0.14)' : 'rgba(16, 185, 129, 0.12)',
              color: hasSyncErr ? sem.dangerText : P.green,
              fontSize: 10,
              fontWeight: 800,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              flexShrink: 0,
              whiteSpace: 'nowrap',
            }}
          >
            <CheckCircle2 size={11} />
            {cloudState.syncing ? 'Syncing' : hasSyncErr ? 'Sync Error' : 'Auto-Sync ON'}
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingTop: 9,
            borderTop: `1px solid ${P.border}`,
            fontSize: 11,
            color: P.muted,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <span>
            {drawingsCount} Drawings · {indicatorsCount} Indicators · {alertsCount} Alerts · {favoritesCount} ★
          </span>
          {hasSyncErr && onManualRetrySync ? (
            <button
              type="button"
              onClick={onManualRetrySync}
              style={{
                padding: '3px 8px',
                borderRadius: 6,
                border: '1px solid rgba(239, 68, 68, 0.45)',
                backgroundColor: 'rgba(239, 68, 68, 0.1)',
                color: sem.dangerText,
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Retry
            </button>
          ) : (
            <span style={{ fontSize: 10.5, color: P.muted }}>
              {cloudState.lastSyncedAtMs
                ? `Synced ${new Date(cloudState.lastSyncedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : 'Cloud Ready'}
            </span>
          )}
        </div>
      </div>

      {/* 2. App Update Alert Banner (Only when a newer version is ready) */}
      {appUpdate?.status === 'update-available' && appUpdate.latestVersion && (
        <div
          data-testid="mobile-update-available-banner"
          style={{
            padding: 12,
            borderRadius: 12,
            border: `1px solid ${P.accent}`,
            backgroundColor: P.accentSoft,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>
              Update v{appUpdate.latestVersion} Ready
            </div>
            <div style={{ fontSize: 10.5, color: P.muted, marginTop: 1 }}>
              {appUpdate.apkSizeBytes > 0 && isNativeCapacitorApp()
                ? `${(appUpdate.apkSizeBytes / (1024 * 1024)).toFixed(1)} MB · Direct in-app install`
                : 'Latest features & performance fixes'}
            </div>
          </div>
          <button
            type="button"
            data-testid="mobile-install-update-btn"
            onClick={onInstallAppUpdate}
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              border: 'none',
              backgroundColor: P.accent,
              color: '#FFFFFF',
              fontSize: 11.5,
              fontWeight: 800,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <ArrowDownToLine size={13} />
            Update
          </button>
        </div>
      )}

      {/* 2b. Macro Intelligence Quick Shortcuts (Economic Calendar + CFTC COT Report) */}
      {onOpenScannerTab && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 7, flexShrink: 0 }}>
          <span
            style={{
              fontSize: 11,
              fontWeight: 800,
              color: P.muted,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              padding: '0 2px',
            }}
          >
            Macro Intelligence
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
            <button
              type="button"
              data-testid="mobile-menu-open-calendar"
              onClick={() => onOpenScannerTab('calendar')}
              style={{
                padding: '11px 10px',
                borderRadius: 13,
                backgroundColor: P.surface,
                border: `1px solid ${P.borderStrong}`,
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              <div
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 9,
                  backgroundColor: 'rgba(245, 158, 11, 0.14)',
                  color: '#F59E0B',
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0,
                }}
              >
                <CalendarDays size={16} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>Calendar</div>
                <div style={{ fontSize: 10, color: P.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  CPI · FOMC · NFP
                </div>
              </div>
            </button>

            <button
              type="button"
              data-testid="mobile-menu-open-cot"
              onClick={() => onOpenScannerTab('cot')}
              style={{
                padding: '11px 10px',
                borderRadius: 13,
                backgroundColor: P.surface,
                border: `1px solid ${P.borderStrong}`,
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              <div
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 9,
                  backgroundColor: P.accentSoft,
                  color: P.accentText,
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0,
                }}
              >
                <Landmark size={16} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>COT Report</div>
                <div style={{ fontSize: 10, color: P.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  CFTC Smart Money
                </div>
              </div>
            </button>
          </div>
        </div>
      )}

      {/* 3. Unified Trade with Your Broker Hub + NSE Live Data Feed */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7, flexShrink: 0 }}>
        <span
          style={{
            fontSize: 11,
            fontWeight: 800,
            color: P.muted,
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            padding: '0 2px',
          }}
        >
          Trade with your broker
        </span>
        <button
          type="button"
          data-testid="mobile-menu-broker-hub-btn"
          onClick={() => setBrokerHubOpen(true)}
          style={{
            width: '100%',
            minHeight: 58,
            padding: '12px',
            borderRadius: 14,
            backgroundColor: P.surface,
            border: `1px solid ${P.accent}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            textAlign: 'left',
            cursor: 'pointer',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
                background: 'linear-gradient(135deg, rgba(41,98,255,0.22), rgba(56,189,248,0.18))',
                border: `1px solid ${P.accent}`,
                color: P.accentText,
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <Briefcase size={16} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong }}>
                Trade with your broker
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: P.muted,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {UNIFIED_BROKER_CATALOG.length} Brokers + Paper · FYERS, Dhan, Zerodha, CoinDCX, MT5…
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <span
              style={{
                fontSize: 10,
                fontWeight: 800,
                padding: '3px 7px',
                borderRadius: 999,
                backgroundColor: P.accentSoft,
                border: `1px solid ${P.accent}`,
                color: P.accentText,
              }}
            >
              {UNIFIED_BROKER_CATALOG.length}
            </span>
            <ChevronRight size={15} color={P.accentText} />
          </div>
        </button>

        <div
          data-testid="mobile-menu-indian-brokers"
          style={{
            borderRadius: 14,
            backgroundColor: P.surface,
            border: `1px solid ${brokersOpen ? P.accent : P.borderStrong}`,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            data-testid="mobile-menu-indian-brokers-toggle"
            aria-expanded={brokersOpen}
            onClick={() => setBrokersOpen((prev) => !prev)}
            style={{
              width: '100%',
              minHeight: 58,
              padding: '12px',
              background: 'transparent',
              border: 'none',
              borderBottom: brokersOpen ? `1px solid ${P.border}` : 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              textAlign: 'left',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 9,
                  backgroundColor: linkedBrokerCount > 0 ? 'rgba(16,185,129,0.14)' : P.accentSoft,
                  color: linkedBrokerCount > 0 ? P.green : P.accentText,
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0,
                }}
              >
                <Link2 size={16} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong }}>
                  Connect for NSE Live Data
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: linkedBrokerCount > 0 ? P.green : P.muted,
                    fontWeight: linkedBrokerCount > 0 ? 700 : 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {linkedBrokerCount > 0
                    ? `${brokerConnections
                        .filter((b) => b.connected)
                        .map((b) => b.shortName)
                        .join(', ')} · Live Quote Active`
                    : 'Dhan · Upstox · FYERS · Zerodha · Groww +3'}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  padding: '3px 7px',
                  borderRadius: 999,
                  backgroundColor: linkedBrokerCount > 0 ? 'rgba(16,185,129,0.14)' : P.surfaceAlt,
                  border: `1px solid ${linkedBrokerCount > 0 ? 'rgba(16,185,129,0.38)' : P.borderStrong}`,
                  color: linkedBrokerCount > 0 ? P.green : P.accentText,
                }}
              >
                {linkedBrokerCount} / {INDIAN_BROKERS_LIST.length}
              </span>
              {brokersOpen ? (
                <ChevronUp size={16} color={P.accentText} />
              ) : (
                <ChevronDown size={16} color={P.accentText} />
              )}
            </div>
          </button>

        {brokersOpen && (
          <div
            data-testid="mobile-menu-indian-brokers-list"
            style={{
              padding: 10,
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 7,
            }}
          >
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
                    padding: '9px 10px',
                    borderRadius: 10,
                    border: `1px solid ${isLinked ? broker.accentColor : P.border}`,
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
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
                          fontSize: 12,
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
                        fontSize: 10,
                        color: isLinked ? P.green : P.muted,
                        fontWeight: isLinked ? 700 : 500,
                        marginTop: 2,
                        paddingLeft: 13,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {isLinked ? (conn?.isPrimary ? 'Primary' : 'Connected') : 'Connect'}
                    </div>
                  </div>
                  <ChevronRight size={14} color={isLinked ? P.green : P.muted} style={{ flexShrink: 0 }} />
                </button>
              );
            })}
          </div>
        )}
        </div>

        {/* CoinDCX Real Trading (API) — Direct APK & Web builds (hidden on Play Store flavor) */}
        {allowCoinDcxRealTrading && onOpenCoinDcxConnect && (
          <button
            type="button"
            data-testid="mobile-menu-coindcx-live-btn"
            onClick={onOpenCoinDcxConnect}
            style={{
              width: '100%',
              minHeight: 58,
              padding: '12px',
              borderRadius: 14,
              backgroundColor: P.surface,
              border: `1px solid ${coinDcxLiveStatus?.connected ? 'rgba(245,158,11,0.55)' : P.border}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              textAlign: 'left',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 9,
                  backgroundColor: 'rgba(245,158,11,0.16)',
                  border: '1px solid rgba(245,158,11,0.4)',
                  color: '#F59E0B',
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 12,
                  fontWeight: 900,
                  flexShrink: 0,
                }}
              >
                CX
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong }}>
                  CoinDCX Real Trading (API)
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: coinDcxLiveStatus?.connected ? P.green : P.muted,
                    fontWeight: coinDcxLiveStatus?.connected ? 700 : 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {coinDcxLiveStatus?.connected
                    ? `Connected (${coinDcxLiveStatus.maskedKey || 'API'}) · ${coinDcxLiveStatus.defaultMarginCurrency} ${coinDcxLiveStatus.defaultLeverage}x`
                    : 'Connect CoinDCX API Key for Real Spot & Futures'}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  padding: '3px 7px',
                  borderRadius: 999,
                  backgroundColor: coinDcxLiveStatus?.connected ? 'rgba(16,185,129,0.14)' : 'rgba(245,158,11,0.14)',
                  border: `1px solid ${coinDcxLiveStatus?.connected ? 'rgba(16,185,129,0.38)' : 'rgba(245,158,11,0.4)'}`,
                  color: coinDcxLiveStatus?.connected ? P.green : '#F59E0B',
                }}
              >
                {coinDcxLiveStatus?.connected ? 'LIVE' : 'Connect'}
              </span>
              <ChevronRight size={15} color={P.muted} />
            </div>
          </button>
        )}
      </div>

      {/* 4. Appearance & Preferences */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <span
          style={{
            fontSize: 11,
            fontWeight: 800,
            color: P.muted,
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            padding: '0 2px',
          }}
        >
          Preferences
        </span>
        <div
          style={{
            borderRadius: 14,
            backgroundColor: P.surface,
            border: `1px solid ${P.border}`,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {/* Theme Switcher */}
          <div style={{ padding: 12, borderBottom: `1px solid ${P.border}` }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong, marginBottom: 8 }}>Theme</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 7 }}>
              {(
                [
                  { id: 'dark', label: 'Dark Pro', icon: Moon },
                  { id: 'midnight', label: 'AMOLED', icon: Sparkles },
                  { id: 'nebula', label: 'Nebula', icon: Sparkles },
                  { id: 'light', label: 'Light', icon: Sun },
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
                      padding: '8px 6px',
                      borderRadius: 9,
                      border: `1px solid ${active ? P.accent : P.border}`,
                      backgroundColor: active ? P.accentSoft : P.inputBg,
                      color: active ? P.accentText : P.text,
                      fontSize: 11.5,
                      fontWeight: 700,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 5,
                      cursor: 'pointer',
                    }}
                  >
                    <Icon size={14} />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Haptic Feedback */}
          <button
            type="button"
            role="switch"
            aria-checked={hapticsEnabled}
            onClick={onToggleHaptics}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '12px',
              background: 'transparent',
              border: 'none',
              borderBottom: `1px solid ${P.border}`,
              textAlign: 'left',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Vibrate size={16} color={P.accentText} />
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>Haptic Feedback</div>
                <div style={{ fontSize: 10.5, color: P.muted }}>Vibration on orders &amp; alerts</div>
              </div>
            </div>
            <span
              style={{
                width: 38,
                height: 22,
                borderRadius: 999,
                backgroundColor: hapticsEnabled ? P.accent : P.borderStrong,
                padding: 2,
                display: 'inline-flex',
                justifyContent: hapticsEnabled ? 'flex-end' : 'flex-start',
                alignItems: 'center',
                flexShrink: 0,
              }}
            >
              <span style={{ width: 18, height: 18, borderRadius: 999, backgroundColor: '#FFFFFF' }} />
            </span>
          </button>

          {/* Price Alert Notifications */}
          {(() => {
            const hasFirebaseBuild = Boolean(telemetrySnapshot?.diagnostics?.hasFirebaseConfig);
            const hasCloudFcm = Boolean(cloudPushStatus?.fcmConfigured);
            const hasRegisteredDevice = (cloudPushStatus?.registeredDevices ?? 0) > 0;
            const isFcmFullyActive = notificationsEnabled && hasFirebaseBuild && hasCloudFcm && hasRegisteredDevice;
            const statusText = !notificationsEnabled
              ? 'Permission required for tray & background alerts'
              : isFcmFullyActive
                ? 'Enabled · Tray, sound & killed-app FCM push active'
                : isNativeCapacitorApp() && !hasFirebaseBuild
                  ? 'Tray enabled · Firebase app config (google-services.json) needed for killed-app alerts'
                  : cloudState.token && cloudPushStatus && !cloudPushStatus.fcmConfigured
                    ? 'Tray enabled · Cloud FCM key pending on Worker'
                    : 'Enabled · Tray & sound alerts active';

            return (
              <div
                data-testid="mobile-menu-diagnostics"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '12px',
                  borderBottom: `1px solid ${P.border}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <Bell size={16} color={notificationsEnabled ? P.green : sem.warningText} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>Price Alert Notifications</div>
                    <div style={{ fontSize: 10.5, color: P.muted, lineHeight: 1.35 }}>
                      {statusText}
                    </div>
                  </div>
                </div>
                {!notificationsEnabled && onRequestNotifications ? (
                  <button
                    type="button"
                    data-testid="mobile-enable-notifications-btn"
                    onClick={onRequestNotifications}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: `1px solid ${P.accent}`,
                      backgroundColor: P.accentSoft,
                      color: P.accentText,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    Enable
                  </button>
                ) : (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {onTestAlertNotification && (
                      <button
                        type="button"
                        data-testid="mobile-test-notifications-btn"
                        onClick={onTestAlertNotification}
                        style={{
                          padding: '4px 8px',
                          borderRadius: 8,
                          border: `1px solid ${P.borderStrong}`,
                          backgroundColor: P.surfaceAlt,
                          color: P.textStrong,
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Test
                      </button>
                    )}
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 800,
                        color: P.green,
                        padding: '3px 8px',
                        borderRadius: 999,
                        backgroundColor: 'rgba(16,185,129,0.12)',
                      }}
                    >
                      {isFcmFullyActive ? 'FCM ON' : 'ON'}
                    </span>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Check for App Updates */}
          {onCheckForUpdates && (
            <button
              type="button"
              data-testid="mobile-check-updates-btn"
              disabled={isCheckingUpdate}
              onClick={onCheckForUpdates}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '12px',
                background: 'transparent',
                border: 'none',
                textAlign: 'left',
                cursor: isCheckingUpdate ? 'wait' : 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Smartphone size={16} color={P.accentText} />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>App Updates</div>
                  <div style={{ fontSize: 10.5, color: P.muted }}>
                    {isCheckingUpdate
                      ? 'Checking for latest release...'
                      : appUpdate?.status === 'up-to-date'
                        ? `Up to date (v${appUpdate.latestVersion || appVersionLabel})`
                        : `Installed v${appVersionLabel} · Tap to check`}
                  </div>
                </div>
              </div>
              <RefreshCw size={14} color={isCheckingUpdate ? P.accentText : P.muted} />
            </button>
          )}
        </div>
      </div>

      {/* 5. Legal & Account */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <span
          style={{
            fontSize: 11,
            fontWeight: 800,
            color: P.muted,
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            padding: '0 2px',
          }}
        >
          Legal &amp; Account
        </span>
        <div
          data-testid="mobile-menu-legal-card"
          style={{
            borderRadius: 14,
            backgroundColor: P.surface,
            border: `1px solid ${P.border}`,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <button
            type="button"
            data-testid="mobile-menu-privacy-btn"
            onClick={() => void openNativeExternalBrowser(legalUrls.privacyUrl)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '11px 12px',
              background: 'transparent',
              border: 'none',
              borderBottom: `1px solid ${P.border}`,
              color: P.textStrong,
              fontSize: 12.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
              <ShieldCheck size={15} color={P.accentText} />
              Privacy Policy
            </span>
            <ChevronRight size={14} color={P.muted} />
          </button>
          <button
            type="button"
            data-testid="mobile-menu-terms-btn"
            onClick={() => void openNativeExternalBrowser(legalUrls.termsUrl)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '11px 12px',
              background: 'transparent',
              border: 'none',
              borderBottom: `1px solid ${P.border}`,
              color: P.textStrong,
              fontSize: 12.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
              <FileText size={15} color={P.accentText} />
              Terms &amp; Disclaimer
            </span>
            <ChevronRight size={14} color={P.muted} />
          </button>
          {(cloudState.token || cloudState.refreshToken) && (
            <button
              type="button"
              data-testid="mobile-delete-account-open-btn"
              onClick={() => {
                setDeleteConfirmInput('');
                setDeleteError(null);
                setDeleteModalOpen(true);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '11px 12px',
                background: 'transparent',
                border: 'none',
                borderBottom: `1px solid ${P.border}`,
                color: sem.dangerText,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                <Trash2 size={15} />
                Delete Account &amp; Cloud Data
              </span>
              <ChevronRight size={14} color={sem.dangerText} />
            </button>
          )}
          <div style={{ padding: '9px 12px', fontSize: 10, color: P.muted, lineHeight: 1.4 }}>
            Paper trading is simulated for analytical &amp; educational use only. Insiderview is not a SEBI-registered advisor or broker.
          </div>
        </div>
      </div>

      {/* Security & Device Protection (Tier 1 Hardening) */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
        <div
          style={{
            fontSize: 10.5,
            fontWeight: 800,
            color: P.muted,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            padding: '0 4px',
          }}
        >
          Security &amp; Device Protection
        </div>
        <div
          style={{
            borderRadius: 14,
            backgroundColor: P.surface,
            border: `1px solid ${P.border}`,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 12px',
              borderBottom: `1px solid ${P.border}`,
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <ShieldCheck size={15} color={P.green} />
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                  {hardwareKeystoreActive ? 'Android Hardware Keystore Vault' : 'Encrypted Session Rotation'}
                </div>
                <div style={{ fontSize: 10, color: P.muted }}>
                  {hardwareKeystoreActive
                    ? 'AES-256-GCM hardware vault · 1h rotating JWT'
                    : 'Short-lived 1h JWT · server-side revocation active'}
                </div>
              </div>
            </div>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 800,
                padding: '3px 7px',
                borderRadius: 999,
                backgroundColor: 'rgba(16, 185, 129, 0.14)',
                color: P.green,
                border: '1px solid rgba(16, 185, 129, 0.35)',
                flexShrink: 0,
              }}
            >
              ACTIVE
            </span>
          </div>

          {deviceIntegrity && (
            <div
              data-testid="mobile-menu-device-integrity-row"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 12px',
                borderBottom: `1px solid ${P.border}`,
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                {deviceIntegrity.riskLevel === 'blocked' ? (
                  <ShieldAlert size={15} color="#ef4444" style={{ flexShrink: 0 }} />
                ) : deviceIntegrity.riskLevel === 'warn' ? (
                  <ShieldAlert size={15} color="#f59e0b" style={{ flexShrink: 0 }} />
                ) : (
                  <ShieldCheck size={15} color={P.green} style={{ flexShrink: 0 }} />
                )}
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                    Device Integrity &amp; Anti-Tamper
                  </div>
                  <div
                    style={{
                      fontSize: 10,
                      color: deviceIntegrity.riskLevel === 'blocked' ? '#fca5a5' : P.muted,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {deviceIntegrity.riskLevel === 'blocked'
                      ? `Live trading blocked: ${deviceIntegrity.reasons.map(formatIntegrityReasonLabel).join(' · ') || 'compromised device'}`
                      : deviceIntegrity.riskLevel === 'warn'
                        ? deviceIntegrity.reasons.map(formatIntegrityReasonLabel).join(' · ') || 'Runtime warning detected'
                        : deviceIntegrity.isNative
                          ? 'TLS SPKI pinning · APK cert pinning · Clean runtime'
                          : 'HTTPS + server-verified session integrity'}
                  </div>
                </div>
              </div>
              <span
                data-testid="mobile-menu-device-integrity-badge"
                style={{
                  fontSize: 9.5,
                  fontWeight: 800,
                  padding: '3px 7px',
                  borderRadius: 999,
                  backgroundColor:
                    deviceIntegrity.riskLevel === 'blocked'
                      ? 'rgba(239, 68, 68, 0.16)'
                      : deviceIntegrity.riskLevel === 'warn'
                        ? 'rgba(245, 158, 11, 0.16)'
                        : 'rgba(16, 185, 129, 0.14)',
                  color:
                    deviceIntegrity.riskLevel === 'blocked'
                      ? '#f87171'
                      : deviceIntegrity.riskLevel === 'warn'
                        ? '#fbbf24'
                        : P.green,
                  border:
                    deviceIntegrity.riskLevel === 'blocked'
                      ? '1px solid rgba(239, 68, 68, 0.4)'
                      : deviceIntegrity.riskLevel === 'warn'
                        ? '1px solid rgba(245, 158, 11, 0.4)'
                        : '1px solid rgba(16, 185, 129, 0.35)',
                  flexShrink: 0,
                }}
              >
                {deviceIntegrity.riskLevel === 'blocked'
                  ? 'BLOCKED'
                  : deviceIntegrity.riskLevel === 'warn'
                    ? 'WARN'
                    : 'VERIFIED'}
              </span>
            </div>
          )}

          {isNativeCapacitorApp() && onToggleScreenPrivacy && (
            <button
              type="button"
              role="switch"
              data-testid="mobile-menu-screen-privacy-toggle"
              aria-checked={screenPrivacyEnabled}
              onClick={onToggleScreenPrivacy}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '11px 12px',
                background: 'transparent',
                border: 'none',
                borderBottom: `1px solid ${P.border}`,
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <EyeOff size={15} color={P.accentText} />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
                    Screen Capture Privacy
                  </div>
                  <div style={{ fontSize: 10, color: P.muted }}>
                    {biometricAvailable && biometricAppLockEnabled
                      ? 'Always enforced while Biometric App Lock is ON'
                      : 'Auto-block screenshots & Recents on login, API keys & live trades'}
                  </div>
                </div>
              </div>
              <div
                style={{
                  width: 38,
                  height: 22,
                  borderRadius: 999,
                  backgroundColor: screenPrivacyEnabled ? P.accent : P.borderStrong,
                  padding: 2,
                  display: 'inline-flex',
                  justifyContent: screenPrivacyEnabled ? 'flex-end' : 'flex-start',
                  alignItems: 'center',
                  flexShrink: 0,
                }}
              >
                <div style={{ width: 18, height: 18, borderRadius: '50%', backgroundColor: '#ffffff' }} />
              </div>
            </button>
          )}

          {onToggleBiometricAppLock && (
            <button
              type="button"
              role="switch"
              data-testid="mobile-menu-biometric-app-lock-toggle"
              aria-checked={biometricAvailable && biometricAppLockEnabled}
              disabled={!biometricAvailable}
              onClick={onToggleBiometricAppLock}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '11px 12px',
                background: 'transparent',
                border: 'none',
                borderBottom: `1px solid ${P.border}`,
                textAlign: 'left',
                cursor: biometricAvailable ? 'pointer' : 'not-allowed',
                opacity: biometricAvailable ? 1 : 0.55,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <Fingerprint size={16} color={P.accentText} />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
                    Biometric App Lock
                  </div>
                  <div style={{ fontSize: 10, color: P.muted }}>
                    {biometricAvailable
                      ? 'Require Fingerprint / Face / PIN after 30s away'
                      : 'Enroll fingerprint or screen lock in Android Settings'}
                  </div>
                </div>
              </div>
              <div
                style={{
                  width: 38,
                  height: 22,
                  borderRadius: 999,
                  backgroundColor: biometricAvailable && biometricAppLockEnabled ? P.accent : P.borderStrong,
                  padding: 2,
                  display: 'inline-flex',
                  justifyContent: biometricAvailable && biometricAppLockEnabled ? 'flex-end' : 'flex-start',
                  alignItems: 'center',
                  flexShrink: 0,
                }}
              >
                <div style={{ width: 18, height: 18, borderRadius: '50%', backgroundColor: '#ffffff' }} />
              </div>
            </button>
          )}

          {allowCoinDcxRealTrading && onToggleBiometricOrderLock && (
            <button
              type="button"
              role="switch"
              data-testid="mobile-menu-biometric-order-lock-toggle"
              aria-checked={biometricAvailable && biometricOrderLockEnabled}
              disabled={!biometricAvailable}
              onClick={onToggleBiometricOrderLock}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '11px 12px',
                background: 'transparent',
                border: 'none',
                textAlign: 'left',
                cursor: biometricAvailable ? 'pointer' : 'not-allowed',
                opacity: biometricAvailable ? 1 : 0.55,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <Lock size={15} color={P.accentText} />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
                    Biometric Live Order Gate
                  </div>
                  <div style={{ fontSize: 10, color: P.muted }}>
                    {biometricAvailable
                      ? 'Confirm with Biometrics / PIN before every live order'
                      : 'Available on native Android devices with screen lock'}
                  </div>
                </div>
              </div>
              <div
                style={{
                  width: 38,
                  height: 22,
                  borderRadius: 999,
                  backgroundColor: biometricAvailable && biometricOrderLockEnabled ? P.accent : P.borderStrong,
                  padding: 2,
                  display: 'inline-flex',
                  justifyContent: biometricAvailable && biometricOrderLockEnabled ? 'flex-end' : 'flex-start',
                  alignItems: 'center',
                  flexShrink: 0,
                }}
              >
                <div style={{ width: 18, height: 18, borderRadius: '50%', backgroundColor: '#ffffff' }} />
              </div>
            </button>
          )}

          {(cloudState.token || cloudState.refreshToken) && (
            <div style={{ borderTop: `1px solid ${P.border}` }}>
              <button
                type="button"
                data-testid="mobile-menu-audit-log-toggle"
                onClick={() => {
                  const next = !auditLogOpen;
                  setAuditLogOpen(next);
                  if (next && !auditLogData) {
                    void loadSecurityAuditLog();
                  }
                }}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '11px 12px',
                  background: 'transparent',
                  border: 'none',
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                  <FileText size={15} color={P.accentText} />
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: P.textStrong }}>
                      Security &amp; Trade Audit Log
                    </div>
                    <div style={{ fontSize: 10, color: P.muted }}>
                      Immutable hash-chained logins, API links &amp; live orders
                    </div>
                  </div>
                </div>
                {auditLogOpen ? <ChevronUp size={15} color={P.muted} /> : <ChevronDown size={15} color={P.muted} />}
              </button>

              {auditLogOpen && (
                <div
                  data-testid="mobile-menu-audit-log-panel"
                  style={{
                    padding: '0 12px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                      <span
                        data-testid="mobile-menu-audit-chain-badge"
                        style={{
                          fontSize: 9.5,
                          fontWeight: 800,
                          padding: '2px 7px',
                          borderRadius: 999,
                          backgroundColor: auditLogLoading
                            ? 'rgba(59,130,246,0.14)'
                            : auditLogError || !auditLogData
                              ? 'rgba(245,158,11,0.16)'
                              : !auditLogData.chainValid
                                ? 'rgba(239,68,68,0.18)'
                                : 'rgba(16,185,129,0.14)',
                          color: auditLogLoading
                            ? P.accentText
                            : auditLogError || !auditLogData
                              ? '#fbbf24'
                              : !auditLogData.chainValid
                                ? '#f87171'
                                : P.green,
                          border: auditLogLoading
                            ? '1px solid rgba(59,130,246,0.35)'
                            : auditLogError || !auditLogData
                              ? '1px solid rgba(245,158,11,0.4)'
                              : !auditLogData.chainValid
                                ? '1px solid rgba(239,68,68,0.45)'
                                : '1px solid rgba(16,185,129,0.35)',
                        }}
                      >
                        {auditLogLoading
                          ? 'VERIFYING...'
                          : auditLogError || !auditLogData
                            ? 'VERIFICATION FAILED'
                            : !auditLogData.chainValid
                              ? 'CHAIN TAMPER ALERT'
                              : 'SHA-256 CHAIN VERIFIED'}
                      </span>
                      {auditLogData?.vaultIsolationMode && (
                        <span
                          data-testid="mobile-menu-vault-mode-badge"
                          style={{
                            fontSize: 9,
                            fontWeight: 800,
                            padding: '2px 6px',
                            borderRadius: 999,
                            backgroundColor:
                              auditLogData.vaultIsolationMode === 'dedicated_vmk'
                                ? 'rgba(16,185,129,0.12)'
                                : 'rgba(245,158,11,0.14)',
                            color: auditLogData.vaultIsolationMode === 'dedicated_vmk' ? P.green : '#fbbf24',
                            border:
                              auditLogData.vaultIsolationMode === 'dedicated_vmk'
                                ? '1px solid rgba(16,185,129,0.3)'
                                : '1px solid rgba(245,158,11,0.35)',
                          }}
                        >
                          {auditLogData.vaultIsolationMode === 'dedicated_vmk' ? 'DEDICATED VMK' : 'LEGACY VAULT'}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      data-testid="mobile-menu-audit-refresh-btn"
                      disabled={auditLogLoading}
                      onClick={() => void loadSecurityAuditLog()}
                      style={{
                        padding: '3px 8px',
                        borderRadius: 6,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.surfaceAlt,
                        color: P.text,
                        fontSize: 10,
                        fontWeight: 700,
                        cursor: auditLogLoading ? 'wait' : 'pointer',
                      }}
                    >
                      {auditLogError ? 'Retry' : 'Refresh'}
                    </button>
                  </div>

                  {auditLogError && (
                    <div
                      data-testid="mobile-menu-audit-error"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        backgroundColor: 'rgba(245,158,11,0.12)',
                        border: '1px solid rgba(245,158,11,0.4)',
                        color: '#fbbf24',
                        fontSize: 10.5,
                        fontWeight: 700,
                        lineHeight: 1.4,
                      }}
                    >
                      {auditLogError}
                    </div>
                  )}

                  {auditLogData && !auditLogData.chainValid && (
                    <div
                      data-testid="mobile-menu-audit-tamper-banner"
                      style={{
                        padding: '9px 10px',
                        borderRadius: 8,
                        backgroundColor: 'rgba(239,68,68,0.16)',
                        border: '1px solid rgba(239,68,68,0.55)',
                        color: '#fca5a5',
                        fontSize: 10.5,
                        fontWeight: 800,
                        lineHeight: 1.45,
                      }}
                    >
                      SECURITY ALERT: Cryptographic SHA-256 audit chain integrity check failed (missing or modified entries detected). Enable the 24h Kill Switch, tap Sign Out All Devices, and rotate your exchange API keys immediately.
                    </div>
                  )}

                  {auditLogData && auditLogData.events.length === 0 ? (
                    <div style={{ fontSize: 10.5, color: P.muted, padding: '6px 0' }}>
                      No security or live-trade events recorded yet.
                    </div>
                  ) : auditLogData ? (
                    <>
                      {(auditShowAll ? auditLogData.events : auditLogData.events.slice(0, 10)).map((ev) => (
                        <div
                          key={ev.id}
                          style={{
                            padding: '7px 9px',
                            borderRadius: 8,
                            backgroundColor: P.inputBg,
                            border: `1px solid ${ev.severity === 'warn' || ev.severity === 'critical' ? 'rgba(245,158,11,0.35)' : P.border}`,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 2,
                            minWidth: 0,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6, fontSize: 10 }}>
                            <span
                              style={{
                                fontWeight: 800,
                                minWidth: 0,
                                overflowWrap: 'anywhere',
                                color:
                                  ev.severity === 'critical'
                                    ? '#f87171'
                                    : ev.severity === 'warn'
                                      ? '#fbbf24'
                                      : P.accentText,
                              }}
                            >
                              #{ev.seq} · {ev.eventType}
                            </span>
                            <span style={{ color: P.muted, flexShrink: 0, whiteSpace: 'nowrap' }}>
                              {new Date(ev.createdAtMs).toLocaleDateString([], { month: 'short', day: 'numeric' })}{' '}
                              {new Date(ev.createdAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <div style={{ fontSize: 10.5, color: P.text, lineHeight: 1.35, overflowWrap: 'anywhere' }}>
                            {ev.summary}
                          </div>
                        </div>
                      ))}
                      {auditLogData.events.length > 10 && (
                        <button
                          type="button"
                          onClick={() => setAuditShowAll((v) => !v)}
                          style={{
                            padding: '5px 8px',
                            borderRadius: 7,
                            border: `1px solid ${P.borderStrong}`,
                            backgroundColor: P.surfaceAlt,
                            color: P.accentText,
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {auditShowAll ? 'Show Less' : `Show All (${auditLogData.events.length})`}
                        </button>
                      )}
                    </>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Sign Out & Sign Out All Devices */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 }}>
        {(cloudState.token || cloudState.refreshToken) && onSignOutAllDevices && (
          <button
            type="button"
            data-testid="mobile-menu-logout-all-btn"
            disabled={logoutAllBusy}
            onClick={() => {
              if (!confirmLogoutAll) {
                setConfirmLogoutAll(true);
                if (logoutAllResetTimerRef.current !== null) {
                  window.clearTimeout(logoutAllResetTimerRef.current);
                }
                logoutAllResetTimerRef.current = window.setTimeout(() => {
                  logoutAllResetTimerRef.current = null;
                  setConfirmLogoutAll(false);
                }, 4_000);
                return;
              }
              if (logoutAllResetTimerRef.current !== null) {
                window.clearTimeout(logoutAllResetTimerRef.current);
                logoutAllResetTimerRef.current = null;
              }
              setConfirmLogoutAll(false);
              setLogoutAllBusy(true);
              void Promise.resolve(onSignOutAllDevices()).finally(() => setLogoutAllBusy(false));
            }}
            style={{
              padding: '10px 12px',
              borderRadius: 12,
              border: `1px solid ${confirmLogoutAll ? 'rgba(245, 158, 11, 0.7)' : P.borderStrong}`,
              backgroundColor: confirmLogoutAll ? 'rgba(245, 158, 11, 0.14)' : P.surface,
              color: confirmLogoutAll ? '#fbbf24' : P.textStrong,
              fontSize: 12,
              fontWeight: 800,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 7,
              cursor: logoutAllBusy ? 'wait' : 'pointer',
              opacity: logoutAllBusy ? 0.6 : 1,
            }}
          >
            <ShieldCheck size={14} />
            {logoutAllBusy
              ? 'Revoking all sessions…'
              : confirmLogoutAll
                ? 'Tap again to revoke ALL devices'
                : 'Sign Out All Devices'}
          </button>
        )}

        <button
          type="button"
          data-testid="mobile-menu-logout-btn"
          onClick={onSignOut}
          style={{
            padding: '11px 12px',
            borderRadius: 12,
            border: '1px solid rgba(239, 68, 68, 0.42)',
            backgroundColor: 'rgba(239, 68, 68, 0.1)',
            color: sem.dangerText,
            fontSize: 13,
            fontWeight: 800,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 7,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <LogOut size={15} />
          Sign Out
        </button>
      </div>
      </div>
    </div>

      {/* Unified 13-Broker + Paper Hub Bottom Sheet */}
      <MobileBrokerHubModal
        open={brokerHubOpen}
        palette={P}
        workerUrl={workerUrl}
        authToken={cloudState.token}
        activeSymbol={activeSymbol}
        activeProvider={activeProvider}
        brokerConnections={brokerConnections}
        allowCoinDcxRealTrading={allowCoinDcxRealTrading}
        coinDcxLiveStatus={coinDcxLiveStatus}
        hapticsEnabled={hapticsEnabled}
        onSelectPaperTrading={onSelectPaperTrading}
        onSelectIndianBroker={(id) => setSelectedBrokerId(id)}
        onPrimaryBrokerChanged={(primaryId) => {
          setBrokerConnections((prev) =>
            prev.map((c) => ({ ...c, isPrimary: c.brokerId === primaryId })),
          );
        }}
        onOpenCoinDcxConnect={onOpenCoinDcxConnect}
        onClose={() => setBrokerHubOpen(false)}
      />

      {/* 8-Broker Direct Connect Bottom Sheet */}
      <MobileBrokerConnectModal
        open={selectedBrokerId !== null}
        brokerId={selectedBrokerId}
        palette={P}
        workerUrl={workerUrl}
        authToken={cloudState.token}
        connection={brokerConnections.find((b) => b.brokerId === selectedBrokerId) ?? null}
        hapticsEnabled={hapticsEnabled}
        deviceIntegrityBlocked={Boolean(deviceIntegrity?.liveTradingBlocked)}
        deviceIntegrityReasons={deviceIntegrity?.reasons}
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
    </>
  );
});
