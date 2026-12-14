import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bell,
  ChevronRight,
  Layers,
  RefreshCw,
  Search,
  Target,
  WifiOff,
  X,
} from 'lucide-react';
import type { MobilePalette } from './MobileScreens';
import type { MobileSymbolEntry } from './mobileMarketFeed';
import { triggerMobileHaptic } from './mobileNativeBridge';
import { isNseMarketOpenIst } from './mobileTimeframeAlign';

export type MobileOptionsProvider = 'NSE' | 'COINDCX';
export type MobileOptionsColumnView = 'oi' | 'greeks';
export type MobileOptionsStrikeWindow = 10 | 20 | 'all';

export interface MobileOptionLeg {
  symbol: string;
  strike: number;
  side: 'CALL' | 'PUT';
  expiry: string;
  expiryDateFormatted?: string;
  dte: number;
  ltp: number;
  bid: number;
  ask: number;
  iv: number;
  delta: number;
  theta: number;
  gamma: number;
  vega: number;
  oi: number;
  oiChange: number;
  oiChangePct: number;
  volume: number;
  isItm: boolean;
}

export interface MobileOptionStrikeRow {
  strike: number;
  isAtm: boolean;
  distanceFromSpotPct: number;
  call: MobileOptionLeg;
  put: MobileOptionLeg;
}

export interface MobileOptionChainSnapshot {
  underlying: string;
  provider: string;
  exchange?: string;
  spotPrice: number;
  spotChange24hPct: number;
  status: 'LIVE' | 'DELAYED' | 'STALE' | 'PARTIAL' | 'UNAVAILABLE';
  statusReason: string | null;
  availableExpiries: string[];
  availableExpiriesMeta?: Array<{ code: string; formatted: string; dte: number; label?: string }>;
  selectedExpiry: string;
  dte: number;
  strikes: MobileOptionStrikeRow[];
  totalCallOi: number;
  totalPutOi: number;
  pcrRatio: number;
  maxPainStrike: number | null;
  callGammaWallStrike?: number | null;
  putGammaWallStrike?: number | null;
  contractMultiplier?: number;
  quoteCurrency?: string;
  updatedAtMs: number;
  source?: string;
}

export const NSE_OPTION_UNDERLYINGS: readonly string[] = [
  'NIFTY',
  'BANKNIFTY',
  'FINNIFTY',
  'MIDCPNIFTY',
  'NIFTYNXT50',
  'RELIANCE',
  'HDFCBANK',
  'ICICIBANK',
  'SBIN',
  'TCS',
  'INFY',
  'BHARTIARTL',
  'TATAMOTORS',
  'BAJFINANCE',
  'LT',
  'ITC',
  'AXISBANK',
  'KOTAKBANK',
  'MARUTI',
  'ADANIENT',
  'SUNPHARMA',
  'M&M',
  'HINDUNILVR',
  'NTPC',
  'ONGC',
  'POWERGRID',
  'TATASTEEL',
  'JSWSTEEL',
  'HINDALCO',
  'ADANIPORTS',
  'HCLTECH',
  'WIPRO',
  'TECHM',
  'ULTRACEMCO',
  'TITAN',
  'ASIANPAINT',
  'BAJAJFINSV',
  'BAJAJ-AUTO',
  'COALINDIA',
  'DRREDDY',
  'CIPLA',
  'DIVISLAB',
  'EICHERMOT',
  'GRASIM',
  'HEROMOTOCO',
  'INDUSINDBK',
  'NESTLEIND',
  'SBILIFE',
  'HDFCLIFE',
  'SHRIRAMFIN',
  'TRENT',
  'BEL',
  'HAL',
  'BPCL',
  'IOC',
  'GAIL',
  'VEDL',
  'DLF',
  'GODREJPROP',
  'OBEROIRLTY',
  'LODHA',
  'INDIGO',
  'JIOFIN',
  'DMART',
  'PIDILITIND',
  'SIEMENS',
  'ABB',
  'CUMMINSIND',
  'BHEL',
  'RECLTD',
  'PFC',
  'IRCTC',
  'BANKBARODA',
  'PNB',
  'CANBK',
  'UNIONBANK',
  'FEDERALBNK',
  'IDFCFIRSTB',
  'RBLBANK',
  'BANDHANBNK',
  'AUBANK',
  'CHOLAFIN',
  'MUTHOOTFIN',
  'MANAPPURAM',
  'LICHSGFIN',
  'LTIM',
  'PERSISTENT',
  'COFORGE',
  'MPHASIS',
  'DIXON',
  'POLYCAB',
  'HAVELLS',
  'VOLTAS',
  'DABUR',
  'MARICO',
  'GODREJCP',
  'COLPAL',
  'TATACONSUM',
  'BRITANNIA',
  'UBL',
  'UNITDSPR',
  'APOLLOHOSP',
  'LUPIN',
  'AUROPHARMA',
  'BIOCON',
  'TORNTPHARM',
  'TVSMOTOR',
  'ASHOKLEY',
  'MOTHERSON',
  'SRF',
  'PIIND',
  'UPL',
  'DEEPAKNTR',
  'AARTIIND',
  'CHAMBLFERT',
  'TATAPOWER',
  'ADANIGREEN',
  'SAIL',
  'NMDC',
  'NATIONALUM',
  'JINDALSTEL',
  'MCX',
  'CDSL',
  'BSE',
  'ANGELONE',
  'ICICIGI',
  'ICICIPRULI',
  'SBICARD',
  'PAYTM',
  'POLICYBZR',
  'NAUKRI',
  'NYKAA',
  'DELHIVERY',
  'CONCOR',
  'ZYDUSLIFE',
  'PAGEIND',
  'M&MFIN',
];

export const COINDCX_OPTION_UNDERLYINGS: readonly string[] = [
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'DOGE',
];

const COINDCX_OPTION_SET = new Set<string>(COINDCX_OPTION_UNDERLYINGS);
const NSE_LOT_DEFAULTS: Readonly<Record<string, number>> = {
  NIFTY: 75,
  BANKNIFTY: 30,
  FINNIFTY: 65,
  MIDCPNIFTY: 120,
  NIFTYNXT50: 25,
};

const MAX_CHAIN_CACHE = 16;
const CHAIN_FRESH_TTL_MS = 12_000;

interface CachedChainEntry {
  snapshot: MobileOptionChainSnapshot;
  fetchedAtMs: number;
}

const mobileChainCache = new Map<string, CachedChainEntry>();

export function clearMobileOptionChainCache(): void {
  mobileChainCache.clear();
}

function setChainCache(key: string, snapshot: MobileOptionChainSnapshot): void {
  if (mobileChainCache.has(key)) {
    mobileChainCache.delete(key);
  }
  mobileChainCache.set(key, { snapshot, fetchedAtMs: Date.now() });
  while (mobileChainCache.size > MAX_CHAIN_CACHE) {
    const oldest = mobileChainCache.keys().next().value;
    if (oldest !== undefined) mobileChainCache.delete(oldest);
    else break;
  }
}

export function normalizeMobileOptionUnderlying(raw: string, provider: MobileOptionsProvider): string {
  let clean = (raw || '').trim().toUpperCase();
  clean = clean.replace(/^(?:NSE:|BSE:|MCX:|FYERS:|COINDCX:|BINANCE:)(?:INDEX:|STOCK:|FUTURES:|SPOT:)?/i, '');
  clean = clean.replace(/(?:-INDEX|-EQ)$/i, '');
  clean = clean.replace(/^B-/, '').replace(/_?USDT$|_?USD$|_?INR$/i, '').replace(/_/g, '');

  if (provider === 'NSE') {
    if (!clean || clean === 'NIFTY50' || clean === 'NIFTY 50' || clean === 'NIFTY 50 INDEX') return 'NIFTY';
    if (clean === 'NIFTYBANK' || clean === 'NIFTY BANK') return 'BANKNIFTY';
    if (clean === 'NIFTY FIN SERVICE' || clean === 'NIFTYFINSERVICE') return 'FINNIFTY';
    if (clean === 'NIFTY MID SELECT' || clean === 'NIFTYMIDSELECT') return 'MIDCPNIFTY';
    if (clean === 'NIFTY NEXT 50' || clean === 'NIFTYNEXT50') return 'NIFTYNXT50';
    return clean;
  }

  return COINDCX_OPTION_SET.has(clean) ? clean : 'BTC';
}

export function resolveMobileOptionContext(
  activeSymbol?: MobileSymbolEntry | null,
): { provider: MobileOptionsProvider; underlying: string } {
  if (!activeSymbol) {
    return { provider: 'NSE', underlying: 'NIFTY' };
  }
  const prov = (activeSymbol.provider || '').toUpperCase();
  const cat = (activeSymbol.category || '').toUpperCase();
  if (prov === 'NSE' || prov === 'FYERS' || cat === 'INDIAN') {
    return {
      provider: 'NSE',
      underlying: normalizeMobileOptionUnderlying(activeSymbol.symbol, 'NSE'),
    };
  }
  if (prov.startsWith('COINDCX') || prov.startsWith('BINANCE') || cat === 'CRYPTO') {
    return {
      provider: 'COINDCX',
      underlying: normalizeMobileOptionUnderlying(activeSymbol.symbol, 'COINDCX'),
    };
  }
  return { provider: 'NSE', underlying: 'NIFTY' };
}

export function sliceStrikesAroundAtm<T extends { strike: number; isAtm?: boolean }>(
  strikes: readonly T[],
  spotPrice: number,
  windowRadius: MobileOptionsStrikeWindow,
): T[] {
  if (strikes.length === 0 || windowRadius === 'all') {
    return [...strikes];
  }
  let atmIndex = strikes.findIndex((r) => r.isAtm);
  if (atmIndex < 0) {
    atmIndex = 0;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let i = 0; i < strikes.length; i += 1) {
      const diff = Math.abs(strikes[i].strike - spotPrice);
      if (diff < bestDiff) {
        bestDiff = diff;
        atmIndex = i;
      }
    }
  }
  const start = Math.max(0, atmIndex - windowRadius);
  const end = Math.min(strikes.length, atmIndex + windowRadius + 1);
  return strikes.slice(start, end);
}

export function formatCompactOi(val: number, isNse: boolean): string {
  if (!Number.isFinite(val) || val === 0) return '—';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (isNse) {
    if (abs >= 10_000_000) return `${sign}${(abs / 10_000_000).toFixed(2)}Cr`;
    if (abs >= 100_000) return `${sign}${(abs / 100_000).toFixed(1)}L`;
    if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
    return `${sign}${Math.round(abs)}`;
  }
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  if (abs >= 10) return `${sign}${Math.round(abs)}`;
  return `${sign}${abs.toFixed(1)}`;
}

export function formatOptionPremium(val: number, isNse: boolean): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  if (isNse) {
    return val >= 1000 ? val.toFixed(1) : val.toFixed(2);
  }
  if (val >= 1000) return val.toFixed(1);
  if (val >= 1) return val.toFixed(2);
  return val.toFixed(4);
}

function formatStrikeLabel(strike: number): string {
  if (!Number.isFinite(strike)) return '—';
  if (Math.abs(strike - Math.round(strike)) < 1e-6) {
    return String(Math.round(strike));
  }
  return strike >= 10 ? strike.toFixed(2) : strike.toFixed(4);
}

function formatSpotPrice(spot: number, isNse: boolean): string {
  if (!Number.isFinite(spot) || spot <= 0) return '—';
  const prefix = isNse ? '₹' : '$';
  if (spot >= 100) {
    return `${prefix}${spot.toLocaleString(isNse ? 'en-IN' : 'en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  return `${prefix}${spot.toFixed(spot >= 1 ? 3 : 4)}`;
}

async function fetchOptionChainFromWorker(params: {
  workerBaseUrl: string;
  provider: MobileOptionsProvider;
  underlying: string;
  expiry?: string;
  spotHint?: number;
  signal?: AbortSignal;
}): Promise<MobileOptionChainSnapshot | null> {
  const base = params.workerBaseUrl.trim().replace(/\/+$/, '');
  if (!base || typeof fetch !== 'function') return null;

  const qs = new URLSearchParams({
    underlying: params.underlying,
    provider: params.provider,
  });
  if (params.expiry) qs.set('expiry', params.expiry);
  if (typeof params.spotHint === 'number' && Number.isFinite(params.spotHint) && params.spotHint > 0) {
    qs.set('spot_price', String(params.spotHint));
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 11_000);
  const onParentAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(`${base}/api/options/chain?${qs.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as MobileOptionChainSnapshot;
    if (data && typeof data === 'object' && Array.isArray(data.strikes)) {
      return data;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    params.signal?.removeEventListener('abort', onParentAbort);
  }
}

export interface MobileOptionChainScreenProps {
  palette: MobilePalette;
  workerBaseUrl: string;
  activeSymbol?: MobileSymbolEntry | null;
  activeSpotPrice?: number | null;
  isOnline: boolean;
  hapticsEnabled: boolean;
  onOpenUnderlyingChart: (provider: MobileOptionsProvider, underlying: string) => void;
  onCreateStrikeAlert?: (params: {
    provider: MobileOptionsProvider;
    underlying: string;
    strike: number;
    spotPrice: number;
  }) => void;
}

export const MobileOptionChainScreen: React.FC<MobileOptionChainScreenProps> = memo(({
  palette: P,
  workerBaseUrl,
  activeSymbol,
  activeSpotPrice,
  isOnline,
  hapticsEnabled,
  onOpenUnderlyingChart,
  onCreateStrikeAlert,
}) => {
  const initialCtx = useMemo(() => resolveMobileOptionContext(activeSymbol), []);
  const [provider, setProvider] = useState<MobileOptionsProvider>(initialCtx.provider);
  const [underlying, setUnderlying] = useState<string>(initialCtx.underlying);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [columnView, setColumnView] = useState<MobileOptionsColumnView>('oi');
  const [strikeWindow, setStrikeWindow] = useState<MobileOptionsStrikeWindow>(10);
  const [nseSearchOpen, setNseSearchOpen] = useState(false);
  const [nseSearchInput, setNseSearchInput] = useState('');

  const [snapshot, setSnapshot] = useState<MobileOptionChainSnapshot | null>(() => {
    const cached = mobileChainCache.get(`${initialCtx.provider}:${initialCtx.underlying}:NEAR`);
    return cached?.snapshot ?? null;
  });
  const [loading, setLoading] = useState<boolean>(!snapshot);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [detailRow, setDetailRow] = useState<MobileOptionStrikeRow | null>(null);

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const atmRowRef = useRef<HTMLButtonElement | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const hasAutoCenteredKeyRef = useRef<string>('');

  const isNse = provider === 'NSE';
  const isLight = P.bg.toUpperCase() === '#FFFFFF' || P.bg.toUpperCase() === '#F8FAFC';

  const scrollToAtm = useCallback((smooth = true) => {
    const container = listScrollRef.current;
    const atmEl = atmRowRef.current;
    if (!container || !atmEl) return;
    const targetTop = Math.max(0, atmEl.offsetTop - container.clientHeight * 0.42);
    if (typeof container.scrollTo === 'function') {
      container.scrollTo({ top: targetTop, behavior: smooth ? 'smooth' : 'auto' });
    } else {
      container.scrollTop = targetTop;
    }
  }, []);

  const loadChain = useCallback(
    async (opts?: { force?: boolean; silent?: boolean }) => {
      const cacheKey = `${provider}:${underlying}:${selectedExpiry || 'NEAR'}`;
      const cached = mobileChainCache.get(cacheKey);

      if (!isOnline) {
        if (cached) {
          setSnapshot(cached.snapshot);
          setErrorMsg(null);
        } else {
          setErrorMsg('No internet connection. Connect to load live NSE & CoinDCX options.');
        }
        setLoading(false);
        setIsRefreshing(false);
        return;
      }

      if (cached && !opts?.force && Date.now() - cached.fetchedAtMs < CHAIN_FRESH_TTL_MS) {
        setSnapshot(cached.snapshot);
        setErrorMsg(null);
        setLoading(false);
        return;
      }

      if (cached && !opts?.silent) {
        setSnapshot(cached.snapshot);
      }

      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      if (!opts?.silent) {
        if (!cached) setLoading(true);
        setIsRefreshing(true);
      }

      const activeCtx = resolveMobileOptionContext(activeSymbol);
      const spotHint =
        activeCtx.provider === provider &&
        activeCtx.underlying === underlying &&
        typeof activeSpotPrice === 'number' &&
        Number.isFinite(activeSpotPrice) &&
        activeSpotPrice > 0
          ? activeSpotPrice
          : undefined;

      let result = await fetchOptionChainFromWorker({
        workerBaseUrl,
        provider,
        underlying,
        expiry: selectedExpiry || undefined,
        spotHint,
        signal: controller.signal,
      });

      // Single silent retry on transient NSE Akamai hiccup
      if (
        !controller.signal.aborted &&
        provider === 'NSE' &&
        (!result || (result.status === 'UNAVAILABLE' && result.strikes.length === 0))
      ) {
        await new Promise((r) => setTimeout(r, 850));
        if (!controller.signal.aborted) {
          const retry = await fetchOptionChainFromWorker({
            workerBaseUrl,
            provider,
            underlying,
            expiry: selectedExpiry || undefined,
            spotHint,
            signal: controller.signal,
          });
          if (retry) result = retry;
        }
      }

      if (controller.signal.aborted) return;

      if (result && result.strikes.length > 0) {
        setChainCache(cacheKey, result);
        if (result.selectedExpiry) {
          setChainCache(`${provider}:${underlying}:${result.selectedExpiry}`, result);
        }
        setSnapshot(result);
        setErrorMsg(null);
      } else if (result) {
        setSnapshot((prev) => (prev && prev.provider === provider && prev.underlying === underlying && prev.strikes.length > 0 ? prev : result));
        setErrorMsg(result.statusReason || `Option chain currently unavailable for ${underlying}.`);
      } else {
        setErrorMsg(`Unable to load ${provider} option chain for ${underlying}.`);
      }

      setLoading(false);
      setIsRefreshing(false);
    },
    [provider, underlying, selectedExpiry, isOnline, workerBaseUrl, activeSymbol, activeSpotPrice],
  );

  // Trigger fetch on provider/underlying/expiry change or reconnect
  useEffect(() => {
    void loadChain({ force: false, silent: false });
    return () => {
      activeAbortRef.current?.abort();
    };
  }, [loadChain]);

  // Lightweight visibility-aware polling ONLY while Options tab is mounted, online, and exchange is open
  useEffect(() => {
    if (!isOnline) return;
    if (provider === 'NSE' && !isNseMarketOpenIst()) return;
    const intervalMs = provider === 'NSE' ? 15_000 : 12_000;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (provider === 'NSE' && !isNseMarketOpenIst()) return;
      void loadChain({ force: true, silent: true });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isOnline, provider, loadChain]);

  const visibleStrikes = useMemo(() => {
    if (!snapshot?.strikes?.length) return [];
    return sliceStrikesAroundAtm(snapshot.strikes, snapshot.spotPrice, strikeWindow);
  }, [snapshot, strikeWindow]);

  // Auto-center ATM row once per chain load
  useEffect(() => {
    if (!snapshot || visibleStrikes.length === 0) return;
    const centerKey = `${snapshot.provider}:${snapshot.underlying}:${snapshot.selectedExpiry}:${strikeWindow}`;
    if (hasAutoCenteredKeyRef.current === centerKey) return;
    hasAutoCenteredKeyRef.current = centerKey;
    const raf = window.requestAnimationFrame(() => scrollToAtm(false));
    return () => window.cancelAnimationFrame(raf);
  }, [snapshot, visibleStrikes.length, strikeWindow, scrollToAtm]);

  const maxOiInView = useMemo(() => {
    let maxOi = 1;
    for (const row of visibleStrikes) {
      if (row.call.oi > maxOi) maxOi = row.call.oi;
      if (row.put.oi > maxOi) maxOi = row.put.oi;
    }
    return maxOi;
  }, [visibleStrikes]);

  const oiBarSplit = useMemo(() => {
    const callOi = Math.max(0, snapshot?.totalCallOi ?? 0);
    const putOi = Math.max(0, snapshot?.totalPutOi ?? 0);
    const total = callOi + putOi;
    if (total <= 0) return { callPct: 50, putPct: 50 };
    const callPct = Math.max(5, Math.min(95, Math.round((callOi / total) * 100)));
    return { callPct, putPct: 100 - callPct };
  }, [snapshot?.totalCallOi, snapshot?.totalPutOi]);

  const handleSwitchProvider = (next: MobileOptionsProvider) => {
    if (next === provider) return;
    triggerMobileHaptic('light', hapticsEnabled);
    setProvider(next);
    setUnderlying(next === 'NSE' ? 'NIFTY' : 'BTC');
    setSelectedExpiry('');
    setNseSearchOpen(false);
    setNseSearchInput('');
    setDetailRow(null);
    setErrorMsg(null);
    const cached = mobileChainCache.get(`${next}:${next === 'NSE' ? 'NIFTY' : 'BTC'}:NEAR`);
    setSnapshot(cached?.snapshot ?? null);
    setLoading(!cached);
  };

  const handleSelectUnderlying = (sym: string) => {
    const norm = normalizeMobileOptionUnderlying(sym, provider);
    if (!norm || norm === underlying) {
      setNseSearchOpen(false);
      return;
    }
    triggerMobileHaptic('light', hapticsEnabled);
    setUnderlying(norm);
    setSelectedExpiry('');
    setNseSearchOpen(false);
    setNseSearchInput('');
    setDetailRow(null);
    setErrorMsg(null);
    const cached = mobileChainCache.get(`${provider}:${norm}:NEAR`);
    setSnapshot(cached?.snapshot ?? null);
    setLoading(!cached);
  };

  const handleSelectExpiry = (code: string) => {
    if (code === selectedExpiry) return;
    triggerMobileHaptic('light', hapticsEnabled);
    setSelectedExpiry(code);
    setDetailRow(null);
    const cached = mobileChainCache.get(`${provider}:${underlying}:${code}`);
    if (cached) setSnapshot(cached.snapshot);
  };

  const underlyingsList = useMemo(() => {
    const base = isNse ? [...NSE_OPTION_UNDERLYINGS] : [...COINDCX_OPTION_UNDERLYINGS];
    if (!base.includes(underlying)) {
      base.unshift(underlying);
    }
    return base;
  }, [isNse, underlying]);

  const expiriesList = useMemo(() => {
    if (snapshot?.availableExpiriesMeta && snapshot.availableExpiriesMeta.length > 0) {
      return snapshot.availableExpiriesMeta.slice(0, 8);
    }
    if (snapshot?.availableExpiries && snapshot.availableExpiries.length > 0) {
      return snapshot.availableExpiries.slice(0, 8).map((code) => ({
        code,
        formatted: code,
        dte: snapshot.dte,
      }));
    }
    return [];
  }, [snapshot]);

  const activeExpiryCode = selectedExpiry || snapshot?.selectedExpiry || expiriesList[0]?.code || '';
  const lotSize = isNse ? (snapshot?.contractMultiplier || NSE_LOT_DEFAULTS[underlying] || 1) : 1;
  const pcr = snapshot?.pcrRatio ?? 0;
  const pcrColor = pcr >= 1.1 ? P.green : pcr > 0 && pcr <= 0.8 ? P.red : P.textStrong;
  const pcrTone = pcr >= 1.1 ? 'Bullish' : pcr > 0 && pcr <= 0.8 ? 'Bearish' : 'Neutral';

  const isNseClosed = isNse && !isNseMarketOpenIst();
  const statusBadge = !isOnline
    ? { label: 'OFFLINE', bg: 'rgba(239, 68, 68, 0.16)', color: '#F87171' }
    : isRefreshing
      ? { label: 'SYNCING', bg: P.accentSoft, color: P.accentText }
      : isNseClosed
        ? { label: 'CLOSED', bg: 'rgba(100, 116, 139, 0.22)', color: '#94A3B8' }
        : snapshot?.status === 'LIVE'
          ? { label: 'LIVE', bg: 'rgba(16, 185, 129, 0.15)', color: P.green }
          : { label: snapshot?.status || 'WAIT', bg: 'rgba(245, 158, 11, 0.16)', color: '#F59E0B' };

  const itmCallBg = isLight ? 'rgba(239, 68, 68, 0.055)' : 'rgba(239, 68, 68, 0.075)';
  const itmPutBg = isLight ? 'rgba(16, 185, 129, 0.055)' : 'rgba(16, 185, 129, 0.075)';

  return (
    <div
      data-testid="mobile-screen-options"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        backgroundColor: P.bg,
        color: P.text,
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* ==================== 1. HEADER & PROVIDER SWITCHER (NSE | COINDCX ONLY) ==================== */}
      <div
        style={{
          padding: '10px 12px 8px',
          paddingTop: 'calc(10px + env(safe-area-inset-top, 0px))',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <Layers size={16} color={P.accentText} style={{ flexShrink: 0 }} />
            <span style={{ fontSize: 16, fontWeight: 800, color: P.textStrong, letterSpacing: '-0.01em' }}>
              Options
            </span>
            <span
              data-testid="mobile-options-status-badge"
              style={{
                fontSize: 9.5,
                fontWeight: 800,
                padding: '2px 6px',
                borderRadius: 999,
                backgroundColor: statusBadge.bg,
                color: statusBadge.color,
                letterSpacing: '0.03em',
              }}
            >
              {statusBadge.label}
            </span>
          </div>

          {/* NSE / CoinDCX Segmented Toggle */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div
              role="tablist"
              aria-label="Options Exchange"
              style={{
                display: 'inline-flex',
                padding: 2,
                borderRadius: 8,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.borderStrong}`,
              }}
            >
              {(['NSE', 'COINDCX'] as const).map((prov) => {
                const active = provider === prov;
                return (
                  <button
                    key={prov}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`mobile-options-provider-${prov}`}
                    onClick={() => handleSwitchProvider(prov)}
                    style={{
                      padding: '4px 9px',
                      borderRadius: 6,
                      border: 'none',
                      backgroundColor: active ? P.accent : 'transparent',
                      color: active ? '#FFFFFF' : P.muted,
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    {prov === 'NSE' ? 'NSE' : 'CoinDCX'}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              aria-label="Refresh Option Chain"
              data-testid="mobile-options-refresh-btn"
              disabled={isRefreshing || !isOnline}
              onClick={() => {
                triggerMobileHaptic('light', hapticsEnabled);
                void loadChain({ force: true, silent: false });
              }}
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: isOnline ? P.text : P.muted,
                display: 'grid',
                placeItems: 'center',
                cursor: isOnline ? 'pointer' : 'not-allowed',
                opacity: isOnline ? 1 : 0.55,
              }}
            >
              <RefreshCw size={13} />
            </button>
          </div>
        </div>

        {/* Underlying Quick Pills + Optional NSE Stock Search */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {isNse && (
            <button
              type="button"
              aria-label="Search NSE F&O Symbol"
              data-testid="mobile-options-nse-search-toggle"
              onClick={() => {
                triggerMobileHaptic('light', hapticsEnabled);
                setNseSearchOpen((v) => !v);
              }}
              style={{
                width: 28,
                height: 26,
                borderRadius: 7,
                border: `1px solid ${nseSearchOpen ? P.accent : P.borderStrong}`,
                backgroundColor: nseSearchOpen ? P.accentSoft : P.surfaceAlt,
                color: nseSearchOpen ? P.accentText : P.muted,
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
                cursor: 'pointer',
              }}
            >
              <Search size={13} />
            </button>
          )}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              overflowX: 'auto',
              scrollbarWidth: 'none',
              flex: 1,
              paddingBottom: 1,
            }}
          >
            {underlyingsList.map((sym) => {
              const active = sym === underlying;
              return (
                <button
                  key={sym}
                  type="button"
                  data-testid={`mobile-options-underlying-${sym}`}
                  onClick={() => handleSelectUnderlying(sym)}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 7,
                    border: `1px solid ${active ? P.accent : P.border}`,
                    backgroundColor: active ? P.accentSoft : P.inputBg,
                    color: active ? P.accentText : P.text,
                    fontSize: 11,
                    fontWeight: active ? 800 : 600,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    cursor: 'pointer',
                  }}
                >
                  {sym}
                </button>
              );
            })}
          </div>
        </div>

        {/* Custom NSE F&O Search Input + Instant Suggestions */}
        {isNse && nseSearchOpen && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (nseSearchInput.trim()) {
                  handleSelectUnderlying(nseSearchInput.trim());
                }
              }}
              style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <input
                type="text"
                data-testid="mobile-options-nse-search-input"
                value={nseSearchInput}
                onChange={(e) => setNseSearchInput(e.target.value.toUpperCase())}
                placeholder="Search NSE F&O symbol (e.g. HAL, DLF, M&M)..."
                style={{
                  flex: 1,
                  height: 30,
                  padding: '0 10px',
                  borderRadius: 7,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.inputBg,
                  color: P.textStrong,
                  fontSize: 12,
                  outline: 'none',
                }}
              />
              <button
                type="submit"
                style={{
                  height: 30,
                  padding: '0 12px',
                  borderRadius: 7,
                  border: 'none',
                  backgroundColor: P.accent,
                  color: '#FFFFFF',
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Load
              </button>
            </form>
            {nseSearchInput.trim().length > 0 && (() => {
              const q = nseSearchInput.trim().toUpperCase();
              const hits = NSE_OPTION_UNDERLYINGS.filter((s) => s.includes(q)).slice(0, 8);
              if (hits.length === 0) return null;
              return (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {hits.map((sym) => (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => handleSelectUnderlying(sym)}
                      style={{
                        padding: '3px 8px',
                        borderRadius: 6,
                        border: `1px solid ${P.borderStrong}`,
                        backgroundColor: P.surfaceAlt,
                        color: P.textStrong,
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {sym}
                    </button>
                  ))}
                </div>
              );
            })()}
          </div>
        )}

        {/* Spot Price + Open Chart + Expiry Pills */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: P.muted }}>{underlying} Spot</span>
            <span
              data-testid="mobile-options-spot-price"
              style={{
                fontSize: 15,
                fontWeight: 800,
                color: P.textStrong,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {formatSpotPrice(snapshot?.spotPrice ?? 0, isNse)}
            </span>
            {isNse && lotSize > 1 && (
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '1px 5px',
                  borderRadius: 5,
                  backgroundColor: P.surfaceAlt,
                  color: P.muted,
                }}
              >
                Lot {lotSize}
              </span>
            )}
            {snapshot && snapshot.dte >= 0 && snapshot.strikes.length > 0 && (
              <span style={{ fontSize: 10, fontWeight: 700, color: P.muted }}>
                {snapshot.dte < 1 ? '<1d' : `${Math.round(snapshot.dte)}d`} DTE
              </span>
            )}
          </div>

          <button
            type="button"
            data-testid="mobile-options-open-chart-btn"
            onClick={() => {
              triggerMobileHaptic('light', hapticsEnabled);
              onOpenUnderlyingChart(provider, underlying);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              padding: '4px 8px',
              borderRadius: 7,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.surfaceAlt,
              color: P.accentText,
              fontSize: 10.5,
              fontWeight: 700,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <Activity size={12} />
            <span>Chart</span>
            <ChevronRight size={11} />
          </button>
        </div>

        {/* Expiry Selector Strip */}
        {expiriesList.length > 0 && (
          <div
            data-testid="mobile-options-expiry-strip"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              overflowX: 'auto',
              scrollbarWidth: 'none',
            }}
          >
            {expiriesList.map((exp) => {
              const active = exp.code === activeExpiryCode;
              return (
                <button
                  key={exp.code}
                  type="button"
                  data-testid={`mobile-options-expiry-${exp.code}`}
                  onClick={() => handleSelectExpiry(exp.code)}
                  style={{
                    padding: '3px 8px',
                    borderRadius: 6,
                    border: `1px solid ${active ? P.accent : P.border}`,
                    backgroundColor: active ? P.accent : P.inputBg,
                    color: active ? '#FFFFFF' : P.muted,
                    fontSize: 10.5,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    cursor: 'pointer',
                  }}
                >
                  {exp.formatted || exp.code}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* ==================== 2. ANALYTICS SUMMARY STRIP (PCR · MAX PAIN · OI WALLS) ==================== */}
      {snapshot && snapshot.strikes.length > 0 && (
        <div
          data-testid="mobile-options-analytics"
          style={{
            padding: '7px 12px',
            backgroundColor: P.surfaceAlt,
            borderBottom: `1px solid ${P.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
            <div
              style={{
                padding: '5px 7px',
                borderRadius: 8,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>PCR</div>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: pcrColor, fontVariantNumeric: 'tabular-nums' }}>
                {pcr > 0 ? pcr.toFixed(2) : '—'}
                <span style={{ fontSize: 9, fontWeight: 600, marginLeft: 3, opacity: 0.85 }}>{pcrTone}</span>
              </div>
            </div>

            <div
              style={{
                padding: '5px 7px',
                borderRadius: 8,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>Max Pain</div>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: '#F59E0B', fontVariantNumeric: 'tabular-nums' }}>
                {snapshot.maxPainStrike ? formatStrikeLabel(snapshot.maxPainStrike) : '—'}
              </div>
            </div>

            <div
              style={{
                padding: '5px 7px',
                borderRadius: 8,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>Put Wall</div>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: P.green, fontVariantNumeric: 'tabular-nums' }}>
                {snapshot.putGammaWallStrike ? formatStrikeLabel(snapshot.putGammaWallStrike) : '—'}
              </div>
            </div>

            <div
              style={{
                padding: '5px 7px',
                borderRadius: 8,
                backgroundColor: P.inputBg,
                border: `1px solid ${P.border}`,
              }}
            >
              <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>Call Wall</div>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: P.red, fontVariantNumeric: 'tabular-nums' }}>
                {snapshot.callGammaWallStrike ? formatStrikeLabel(snapshot.callGammaWallStrike) : '—'}
              </div>
            </div>
          </div>

          {/* Call vs Put OI Tug-of-War Bar */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, fontWeight: 700 }}>
              <span style={{ color: P.red }}>CE OI: {formatCompactOi(snapshot.totalCallOi, isNse)}</span>
              <span style={{ color: P.green }}>PE OI: {formatCompactOi(snapshot.totalPutOi, isNse)}</span>
            </div>
            <div
              style={{
                height: 4,
                borderRadius: 999,
                overflow: 'hidden',
                display: 'flex',
                backgroundColor: P.border,
              }}
            >
              <div style={{ width: `${oiBarSplit.callPct}%`, backgroundColor: P.red }} />
              <div style={{ width: `${oiBarSplit.putPct}%`, backgroundColor: P.green }} />
            </div>
          </div>
        </div>
      )}

      {/* ==================== 3. VIEW MODE & STRIKE RANGE BAR ==================== */}
      <div
        style={{
          padding: '6px 12px',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          flexShrink: 0,
        }}
      >
        {/* OI/LTP vs Greeks/IV Switch */}
        <div style={{ display: 'inline-flex', gap: 4 }}>
          {(
            [
              { id: 'oi', label: 'OI & LTP' },
              { id: 'greeks', label: 'Greeks & IV' },
            ] as const
          ).map((mode) => {
            const active = columnView === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                data-testid={`mobile-options-view-${mode.id}`}
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setColumnView(mode.id);
                }}
                style={{
                  padding: '3px 8px',
                  borderRadius: 6,
                  border: `1px solid ${active ? P.accent : P.border}`,
                  backgroundColor: active ? P.accentSoft : 'transparent',
                  color: active ? P.accentText : P.muted,
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {mode.label}
              </button>
            );
          })}
        </div>

        {/* Strike Window (±10 / ±20 / All) + ATM Center */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {([10, 20, 'all'] as const).map((win) => {
            const active = strikeWindow === win;
            return (
              <button
                key={String(win)}
                type="button"
                data-testid={`mobile-options-window-${win}`}
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setStrikeWindow(win);
                }}
                style={{
                  padding: '3px 6px',
                  borderRadius: 6,
                  border: `1px solid ${active ? P.accent : P.border}`,
                  backgroundColor: active ? P.accentSoft : 'transparent',
                  color: active ? P.accentText : P.muted,
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {win === 'all' ? 'All' : `±${win}`}
              </button>
            );
          })}
          <button
            type="button"
            aria-label="Center on ATM Strike"
            data-testid="mobile-options-atm-btn"
            onClick={() => {
              triggerMobileHaptic('light', hapticsEnabled);
              scrollToAtm(true);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              padding: '3px 6px',
              borderRadius: 6,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.surfaceAlt,
              color: P.textStrong,
              fontSize: 10,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            <Target size={11} />
            <span>ATM</span>
          </button>
        </div>
      </div>

      {/* ==================== 4. STICKY COLUMN HEADERS ==================== */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 58px 68px 58px 1fr',
          padding: '6px 8px',
          backgroundColor: P.surfaceAlt,
          borderBottom: `1px solid ${P.borderStrong}`,
          fontSize: 9.5,
          fontWeight: 800,
          color: P.muted,
          textTransform: 'uppercase',
          letterSpacing: '0.03em',
          flexShrink: 0,
        }}
      >
        <span style={{ textAlign: 'left', color: P.red }}>
          {columnView === 'oi' ? 'Call OI' : 'CE Δ · IV'}
        </span>
        <span style={{ textAlign: 'right', color: P.red }}>CE LTP</span>
        <span style={{ textAlign: 'center', color: P.textStrong }}>Strike</span>
        <span style={{ textAlign: 'left', color: P.green }}>PE LTP</span>
        <span style={{ textAlign: 'right', color: P.green }}>
          {columnView === 'oi' ? 'Put OI' : 'PE Δ · IV'}
        </span>
      </div>

      {/* ==================== 5. SCROLLABLE OPTION CHAIN TABLE ==================== */}
      <div
        ref={listScrollRef}
        data-testid="mobile-options-table"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
        }}
      >
        {loading && visibleStrikes.length === 0 ? (
          <div
            style={{
              padding: '36px 16px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
              color: P.muted,
              fontSize: 12.5,
            }}
          >
            <RefreshCw size={20} color={P.accentText} />
            <span>Loading live {provider} {underlying} option chain…</span>
          </div>
        ) : visibleStrikes.length === 0 ? (
          <div
            data-testid="mobile-options-empty"
            style={{
              padding: '32px 18px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: 10,
            }}
          >
            {!isOnline ? (
              <WifiOff size={24} color="#F87171" />
            ) : (
              <AlertCircle size={24} color="#F59E0B" />
            )}
            <div style={{ fontSize: 13, fontWeight: 700, color: P.textStrong }}>
              {!isOnline ? 'No internet connection' : `${provider} ${underlying} chain unavailable`}
            </div>
            <div style={{ fontSize: 11.5, color: P.muted, maxWidth: 300, lineHeight: 1.45 }}>
              {errorMsg || 'Live option chain data could not be loaded right now. Tap Retry to try again.'}
            </div>
            {isOnline && (
              <button
                type="button"
                onClick={() => void loadChain({ force: true, silent: false })}
                style={{
                  marginTop: 4,
                  padding: '7px 14px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: P.accent,
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Retry
              </button>
            )}
          </div>
        ) : (
          visibleStrikes.map((row) => {
            const callBarPct = Math.min(100, Math.round((row.call.oi / maxOiInView) * 100));
            const putBarPct = Math.min(100, Math.round((row.put.oi / maxOiInView) * 100));
            const isCallWall = snapshot?.callGammaWallStrike === row.strike;
            const isPutWall = snapshot?.putGammaWallStrike === row.strike;

            return (
              <React.Fragment key={row.strike}>
                {row.isAtm && snapshot && snapshot.spotPrice > 0 && (
                  <div
                    data-testid="mobile-options-spot-divider"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      padding: '3px 10px',
                      backgroundColor: P.accentSoft,
                      borderTop: `1px solid ${P.accent}`,
                      borderBottom: `1px solid ${P.accent}`,
                      fontSize: 10.5,
                      fontWeight: 800,
                      color: P.accentText,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <span>ATM SPOT</span>
                    <span>{formatSpotPrice(snapshot.spotPrice, isNse)}</span>
                  </div>
                )}

                <button
                  ref={row.isAtm ? atmRowRef : undefined}
                  type="button"
                  data-testid={`mobile-options-row-${row.strike}`}
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setDetailRow(row);
                  }}
                  style={{
                    width: '100%',
                    display: 'grid',
                    gridTemplateColumns: '1fr 58px 68px 58px 1fr',
                    alignItems: 'center',
                    padding: 0,
                    minHeight: 40,
                    border: 'none',
                    borderBottom: `1px solid ${P.border}`,
                    backgroundColor: 'transparent',
                    color: P.text,
                    cursor: 'pointer',
                    textAlign: 'left',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {/* CALL OI / GREEKS */}
                  <div
                    style={{
                      position: 'relative',
                      height: '100%',
                      padding: '5px 6px 5px 8px',
                      backgroundColor: row.call.isItm ? itmCallBg : 'transparent',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'center',
                      overflow: 'hidden',
                    }}
                  >
                    {columnView === 'oi' && callBarPct > 0 && (
                      <div
                        style={{
                          position: 'absolute',
                          top: 3,
                          bottom: 3,
                          right: 0,
                          width: `${callBarPct}%`,
                          backgroundColor: isCallWall ? 'rgba(239, 68, 68, 0.30)' : 'rgba(239, 68, 68, 0.14)',
                          borderRadius: '3px 0 0 3px',
                          pointerEvents: 'none',
                        }}
                      />
                    )}
                    {columnView === 'oi' ? (
                      <>
                        <span style={{ position: 'relative', fontSize: 11, fontWeight: isCallWall ? 800 : 600, color: isCallWall ? P.red : P.textStrong }}>
                          {formatCompactOi(row.call.oi, isNse)}
                        </span>
                        {row.call.oiChange !== 0 && (
                          <span
                            style={{
                              position: 'relative',
                              fontSize: 9,
                              fontWeight: 600,
                              color: row.call.oiChange > 0 ? P.red : P.green,
                            }}
                          >
                            {row.call.oiChange > 0 ? '+' : ''}
                            {formatCompactOi(row.call.oiChange, isNse)}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span style={{ fontSize: 11, fontWeight: 700, color: P.textStrong }}>
                          {row.call.delta ? row.call.delta.toFixed(2) : '—'}
                        </span>
                        <span style={{ fontSize: 9.5, color: P.muted }}>
                          {row.call.iv > 0 ? `${row.call.iv.toFixed(1)}%` : '—'}
                        </span>
                      </>
                    )}
                  </div>

                  {/* CALL LTP */}
                  <div
                    style={{
                      height: '100%',
                      padding: '5px 6px',
                      backgroundColor: row.call.isItm ? itmCallBg : 'transparent',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'flex-end',
                      fontSize: 11.5,
                      fontWeight: 700,
                      color: row.call.ltp > 0 ? P.textStrong : P.muted,
                    }}
                  >
                    {formatOptionPremium(row.call.ltp, isNse)}
                  </div>

                  {/* CENTER STRIKE */}
                  <div
                    style={{
                      height: '100%',
                      padding: '4px 3px',
                      backgroundColor: row.isAtm ? P.accentSoft : P.surfaceAlt,
                      borderLeft: `1px solid ${P.border}`,
                      borderRight: `1px solid ${P.border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 800,
                        color: row.isAtm ? P.accentText : P.textStrong,
                      }}
                    >
                      {formatStrikeLabel(row.strike)}
                    </span>
                    {(isCallWall || isPutWall) && (
                      <span
                        style={{
                          fontSize: 8,
                          fontWeight: 800,
                          color: isCallWall ? P.red : P.green,
                          lineHeight: 1.1,
                        }}
                      >
                        {isCallWall && isPutWall ? 'C/P WALL' : isCallWall ? 'RES WALL' : 'SUP WALL'}
                      </span>
                    )}
                  </div>

                  {/* PUT LTP */}
                  <div
                    style={{
                      height: '100%',
                      padding: '5px 6px',
                      backgroundColor: row.put.isItm ? itmPutBg : 'transparent',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'flex-start',
                      fontSize: 11.5,
                      fontWeight: 700,
                      color: row.put.ltp > 0 ? P.textStrong : P.muted,
                    }}
                  >
                    {formatOptionPremium(row.put.ltp, isNse)}
                  </div>

                  {/* PUT OI / GREEKS */}
                  <div
                    style={{
                      position: 'relative',
                      height: '100%',
                      padding: '5px 8px 5px 6px',
                      backgroundColor: row.put.isItm ? itmPutBg : 'transparent',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-end',
                      justifyContent: 'center',
                      overflow: 'hidden',
                    }}
                  >
                    {columnView === 'oi' && putBarPct > 0 && (
                      <div
                        style={{
                          position: 'absolute',
                          top: 3,
                          bottom: 3,
                          left: 0,
                          width: `${putBarPct}%`,
                          backgroundColor: isPutWall ? 'rgba(16, 185, 129, 0.30)' : 'rgba(16, 185, 129, 0.14)',
                          borderRadius: '0 3px 3px 0',
                          pointerEvents: 'none',
                        }}
                      />
                    )}
                    {columnView === 'oi' ? (
                      <>
                        <span style={{ position: 'relative', fontSize: 11, fontWeight: isPutWall ? 800 : 600, color: isPutWall ? P.green : P.textStrong }}>
                          {formatCompactOi(row.put.oi, isNse)}
                        </span>
                        {row.put.oiChange !== 0 && (
                          <span
                            style={{
                              position: 'relative',
                              fontSize: 9,
                              fontWeight: 600,
                              color: row.put.oiChange > 0 ? P.green : P.red,
                            }}
                          >
                            {row.put.oiChange > 0 ? '+' : ''}
                            {formatCompactOi(row.put.oiChange, isNse)}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span style={{ fontSize: 11, fontWeight: 700, color: P.textStrong }}>
                          {row.put.delta ? row.put.delta.toFixed(2) : '—'}
                        </span>
                        <span style={{ fontSize: 9.5, color: P.muted }}>
                          {row.put.iv > 0 ? `${row.put.iv.toFixed(1)}%` : '—'}
                        </span>
                      </>
                    )}
                  </div>
                </button>
              </React.Fragment>
            );
          })
        )}
      </div>

      {/* ==================== 6. STRIKE DETAIL BOTTOM SHEET (ON ROW TAP) ==================== */}
      {detailRow && (
        <div
          data-testid="mobile-options-strike-modal"
          onClick={() => setDetailRow(null)}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 60,
            backgroundColor: 'rgba(0, 0, 0, 0.58)',
            display: 'flex',
            alignItems: 'flex-end',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              backgroundColor: P.surface,
              borderTop: `1px solid ${P.borderStrong}`,
              borderRadius: '16px 16px 0 0',
              padding: '12px 14px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              boxShadow: '0 -14px 36px rgba(0,0,0,0.45)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 800, color: P.textStrong }}>
                  {underlying} {formatStrikeLabel(detailRow.strike)} · {provider}
                </div>
                <div style={{ fontSize: 11, color: P.muted }}>
                  Exp {detailRow.call.expiryDateFormatted || detailRow.call.expiry} ·{' '}
                  {detailRow.distanceFromSpotPct >= 0 ? '+' : ''}
                  {detailRow.distanceFromSpotPct.toFixed(2)}% from spot
                </div>
              </div>
              <button
                type="button"
                aria-label="Close Strike Details"
                onClick={() => setDetailRow(null)}
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 8,
                  border: `1px solid ${P.borderStrong}`,
                  backgroundColor: P.surfaceAlt,
                  color: P.text,
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={15} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {(
                [
                  { label: 'CALL (CE)', leg: detailRow.call, color: P.red },
                  { label: 'PUT (PE)', leg: detailRow.put, color: P.green },
                ] as const
              ).map(({ label, leg, color }) => (
                <div
                  key={label}
                  style={{
                    padding: '9px 10px',
                    borderRadius: 10,
                    backgroundColor: P.inputBg,
                    border: `1px solid ${P.border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    fontSize: 11,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                    <span style={{ fontWeight: 800, color }}>{label}</span>
                    <span style={{ fontSize: 9.5, fontWeight: 700, color: P.muted }}>
                      {leg.isItm ? 'ITM' : detailRow.isAtm ? 'ATM' : 'OTM'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: P.muted }}>LTP</span>
                    <strong style={{ color: P.textStrong }}>{formatOptionPremium(leg.ltp, isNse)}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: P.muted }}>Bid / Ask</span>
                    <span>
                      {formatOptionPremium(leg.bid, isNse)} / {formatOptionPremium(leg.ask, isNse)}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: P.muted }}>IV</span>
                    <span>{leg.iv > 0 ? `${leg.iv.toFixed(1)}%` : '—'}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: P.muted }}>OI (Chg)</span>
                    <span>
                      {formatCompactOi(leg.oi, isNse)}
                      {leg.oiChange !== 0 ? ` (${leg.oiChange > 0 ? '+' : ''}${formatCompactOi(leg.oiChange, isNse)})` : ''}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: P.muted }}>Volume</span>
                    <span>{formatCompactOi(leg.volume, isNse)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: `1px solid ${P.border}`, paddingTop: 4, marginTop: 2 }}>
                    <span style={{ color: P.muted }}>Δ / Θ</span>
                    <span>
                      {leg.delta.toFixed(2)} / {leg.theta.toFixed(1)}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: P.muted }}>Γ / ν</span>
                    <span>
                      {leg.gamma.toFixed(4)} / {leg.vega.toFixed(2)}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: onCreateStrikeAlert ? '1fr 1fr' : '1fr', gap: 8 }}>
              {onCreateStrikeAlert && (
                <button
                  type="button"
                  data-testid="mobile-options-strike-alert-btn"
                  onClick={() => {
                    triggerMobileHaptic('medium', hapticsEnabled);
                    onCreateStrikeAlert({
                      provider,
                      underlying,
                      strike: detailRow.strike,
                      spotPrice: snapshot?.spotPrice ?? detailRow.strike,
                    });
                    setDetailRow(null);
                  }}
                  style={{
                    height: 38,
                    borderRadius: 9,
                    border: `1px solid ${P.borderStrong}`,
                    backgroundColor: P.surfaceAlt,
                    color: '#F59E0B',
                    fontSize: 12,
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    cursor: 'pointer',
                  }}
                >
                  <Bell size={14} />
                  <span>Alert at {formatStrikeLabel(detailRow.strike)}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setDetailRow(null);
                  onOpenUnderlyingChart(provider, underlying);
                }}
                style={{
                  height: 38,
                  borderRadius: 9,
                  border: 'none',
                  backgroundColor: P.accent,
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  cursor: 'pointer',
                }}
              >
                <Activity size={14} />
                <span>Open {underlying} Chart</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
