import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ChevronRight,
  Layers,
  RefreshCw,
  Search,
  Target,
  WifiOff,
} from 'lucide-react';
import type { MobilePalette } from './MobileScreens';
import type { MobileSymbolEntry } from './mobileMarketFeed';
import { registerMobileAppStateChange, triggerMobileHaptic } from './mobileNativeBridge';
import { isNseMarketOpenIst } from './mobileTimeframeAlign';
import { MobileOptionStrikeSheet } from './MobileOptionStrikeSheet';
import { getIndianLotSize } from '../services/trading/DualPaperAccounts';

export type MobileOptionsProvider = 'NSE' | 'COINDCX';
export type MobileOptionsColumnView = 'oi' | 'greeks';
export type MobileOptionsChainPane = 'center' | 'puts' | 'calls';
export type MobileOptionsHighlightFilter = 'none' | 'high-oi' | 'high-vol' | 'high-iv';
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

const MAX_CHAIN_CACHE = 16;
const CHAIN_FRESH_TTL_MS = 1_500;
const CHAIN_MAX_STALE_ONLINE_MS = 5 * 60_000;
const CHAIN_MAX_STALE_OFFLINE_MS = 60 * 60_000;

interface CachedChainEntry {
  snapshot: MobileOptionChainSnapshot;
  fetchedAtMs: number;
}

const mobileChainCache = new Map<string, CachedChainEntry>();
const mobileChainNearPointer = new Map<string, string>();

export function clearMobileOptionChainCache(): void {
  mobileChainCache.clear();
  mobileChainNearPointer.clear();
}

function getChainCache(key: string, isOnline = true): CachedChainEntry | undefined {
  const resolvedKey = mobileChainNearPointer.get(key) ?? key;
  const hit = mobileChainCache.get(resolvedKey);
  if (!hit) return undefined;
  const maxAge = isOnline ? CHAIN_MAX_STALE_ONLINE_MS : CHAIN_MAX_STALE_OFFLINE_MS;
  if (Date.now() - hit.fetchedAtMs > maxAge) {
    mobileChainCache.delete(resolvedKey);
    if (resolvedKey !== key) mobileChainNearPointer.delete(key);
    return undefined;
  }
  return hit;
}

function setChainCache(key: string, snapshot: MobileOptionChainSnapshot, canonicalExpiryKey?: string): void {
  const storageKey = canonicalExpiryKey || key;
  if (mobileChainCache.has(storageKey)) {
    mobileChainCache.delete(storageKey);
  }
  mobileChainCache.set(storageKey, { snapshot, fetchedAtMs: Date.now() });
  if (canonicalExpiryKey && canonicalExpiryKey !== key) {
    mobileChainNearPointer.set(key, canonicalExpiryKey);
  }
  while (mobileChainCache.size > MAX_CHAIN_CACHE) {
    const oldest = mobileChainCache.keys().next().value;
    if (oldest !== undefined) {
      mobileChainCache.delete(oldest);
      for (const [ptrKey, targetKey] of mobileChainNearPointer.entries()) {
        if (targetKey === oldest) mobileChainNearPointer.delete(ptrKey);
      }
    } else break;
  }
}

export function normalizeMobileOptionUnderlying(raw: string, provider: MobileOptionsProvider): string {
  let clean = (raw || '').trim().toUpperCase();
  clean = clean.replace(
    /^(?:NSE(?:_OPT)?|BSE(?:_OPT)?|MCX|FYERS|COINDCX(?:_SPOT|_FUTURES|_OPT)?|BINANCE(?:_SPOT|_FUTURES)?):(?:INDEX:|STOCK:|FUTURES:|SPOT:|OPTIONS:)?/i,
    '',
  );
  clean = clean.replace(/(?:-INDEX|-EQ)$/i, '');

  if (provider === 'NSE') {
    if (!clean || clean === 'NIFTY50' || clean === 'NIFTY 50' || clean === 'NIFTY 50 INDEX') return 'NIFTY';
    if (clean === 'NIFTYBANK' || clean === 'NIFTY BANK') return 'BANKNIFTY';
    if (clean === 'NIFTY FIN SERVICE' || clean === 'NIFTYFINSERVICE') return 'FINNIFTY';
    if (clean === 'NIFTY MID SELECT' || clean === 'NIFTYMIDSELECT') return 'MIDCPNIFTY';
    if (clean === 'NIFTY NEXT 50' || clean === 'NIFTYNEXT50') return 'NIFTYNXT50';
    return clean;
  }

  clean = clean.replace(/^B-/, '').replace(/(?:_?USDT|_?USDC|_?USD|_?INR|_?PERP)$/i, '').replace(/_/g, '');
  return COINDCX_OPTION_SET.has(clean) ? clean : 'BTC';
}

export function resolveMobileOptionContext(
  activeSymbol?: MobileSymbolEntry | null,
): { provider: MobileOptionsProvider; underlying: string } {
  if (!activeSymbol) {
    return { provider: 'NSE', underlying: 'NIFTY' };
  }
  if (activeSymbol.optionMeta) {
    const optProv: MobileOptionsProvider =
      activeSymbol.optionMeta.provider === 'COINDCX' || activeSymbol.id.startsWith('COINDCX_OPT:')
        ? 'COINDCX'
        : 'NSE';
    return {
      provider: optProv,
      underlying: normalizeMobileOptionUnderlying(activeSymbol.optionMeta.underlying, optProv),
    };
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

function recalculateChainSnapshotForLiveSpot(
  base: MobileOptionChainSnapshot,
  liveSpot: number,
): MobileOptionChainSnapshot {
  if (!Number.isFinite(liveSpot) || liveSpot <= 0 || base.strikes.length === 0) return base;
  const baseSpot = base.spotPrice;
  if (!Number.isFinite(baseSpot) || baseSpot <= 0) return base;
  const dSpot = liveSpot - baseSpot;
  if (Math.abs(dSpot) < 1e-6 || Math.abs(dSpot / baseSpot) > 0.15) {
    return base;
  }

  let closestStrike = base.strikes[0].strike;
  let minDiff = Number.POSITIVE_INFINITY;
  for (const r of base.strikes) {
    const diff = Math.abs(r.strike - liveSpot);
    if (diff < minDiff) {
      minDiff = diff;
      closestStrike = r.strike;
    }
  }

  const adjLeg = (leg: MobileOptionLeg, isCall: boolean): MobileOptionLeg => {
    const isItm = isCall ? leg.strike < liveSpot : leg.strike > liveSpot;
    if (!Number.isFinite(leg.ltp) || leg.ltp <= 0 || !Number.isFinite(leg.delta)) {
      return { ...leg, isItm };
    }
    const gammaTerm = Number.isFinite(leg.gamma) ? 0.5 * leg.gamma * dSpot * dSpot : 0;
    const minFloor = leg.ltp < 1 ? 0.0001 : 0.05;
    const intrinsic = isCall ? Math.max(0, liveSpot - leg.strike) : Math.max(0, leg.strike - liveSpot);
    const nextLtp = Math.max(minFloor, intrinsic, leg.ltp + leg.delta * dSpot + gammaTerm);
    const nextDeltaRaw = Number.isFinite(leg.gamma) ? leg.delta + leg.gamma * dSpot : leg.delta;
    const nextDelta = isCall
      ? Math.max(0.001, Math.min(0.999, nextDeltaRaw))
      : Math.max(-0.999, Math.min(-0.001, nextDeltaRaw));
    const decimals = nextLtp < 1 ? 4 : 2;
    const spread = leg.bid > 0 && leg.ask > leg.bid ? leg.ask - leg.bid : 0;
    return {
      ...leg,
      isItm,
      delta: Number(nextDelta.toFixed(4)),
      ltp: Number(nextLtp.toFixed(decimals)),
      bid: spread > 0 ? Number(Math.max(minFloor, nextLtp - spread * 0.5).toFixed(decimals)) : leg.bid,
      ask: spread > 0 ? Number((nextLtp + spread * 0.5).toFixed(decimals)) : leg.ask,
    };
  };

  return {
    ...base,
    spotPrice: Number(liveSpot.toFixed(liveSpot >= 100 ? 2 : 4)),
    updatedAtMs: Date.now(),
    strikes: base.strikes.map((r) => ({
      ...r,
      isAtm: r.strike === closestStrike,
      distanceFromSpotPct: Number((((r.strike - liveSpot) / liveSpot) * 100).toFixed(2)),
      call: adjLeg(r.call, true),
      put: adjLeg(r.put, false),
    })),
  };
}

async function fetchOptionChainFromWorker(params: {
  workerBaseUrl: string;
  provider: MobileOptionsProvider;
  underlying: string;
  expiry?: string;
  spotHint?: number;
  forceLive?: boolean;
  signal?: AbortSignal;
}): Promise<MobileOptionChainSnapshot | null> {
  const base = params.workerBaseUrl.trim().replace(/\/+$/, '');
  if (!base || typeof fetch !== 'function') return null;

  const qs = new URLSearchParams({
    underlying: params.underlying,
    provider: params.provider,
  });
  if (params.expiry) qs.set('expiry', params.expiry);
  if (params.forceLive) qs.set('live', '1');
  if (
    params.provider !== 'NSE' &&
    typeof params.spotHint === 'number' &&
    Number.isFinite(params.spotHint) &&
    params.spotHint > 0
  ) {
    qs.set('spot_price', params.spotHint >= 100 ? params.spotHint.toFixed(2) : params.spotHint.toFixed(4));
  }

  if (params.signal?.aborted) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 11_000);
  const onParentAbort = () => controller.abort();
  params.signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(`${base}/api/options/chain?${qs.toString()}`, {
      headers: { Accept: 'application/json' },
      ...(params.forceLive ? { cache: 'no-store' as RequestCache } : {}),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as MobileOptionChainSnapshot;
    if (data && typeof data === 'object' && Array.isArray(data.strikes)) {
      const cleanStrikes = data.strikes.filter(
        (r) => r && Number.isFinite(r.strike) && r.call && r.put,
      );
      return { ...data, strikes: cleanStrikes };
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
  favorites?: string[];
  onOpenUnderlyingChart: (provider: MobileOptionsProvider, underlying: string) => void;
  onOpenOptionStrikeChart?: (params: {
    provider: MobileOptionsProvider;
    underlying: string;
    leg: MobileOptionLeg;
    lotSize: number;
    spotPrice: number;
  }) => void;
  onPlaceOptionPaperOrder?: (params: {
    provider: MobileOptionsProvider;
    underlying: string;
    leg: MobileOptionLeg;
    side: 'LONG' | 'SHORT';
    lots: number;
    lotSize: number;
    spotPrice?: number;
  }) => boolean | void;
  onToggleOptionFavorite?: (instrumentId: string) => void;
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
  favorites = [],
  onOpenUnderlyingChart,
  onOpenOptionStrikeChart,
  onPlaceOptionPaperOrder,
  onToggleOptionFavorite,
  onCreateStrikeAlert,
}) => {
  const initialCtx = useMemo(() => resolveMobileOptionContext(activeSymbol), []);
  const [provider, setProvider] = useState<MobileOptionsProvider>(initialCtx.provider);
  const [underlying, setUnderlying] = useState<string>(initialCtx.underlying);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [columnView, setColumnView] = useState<MobileOptionsColumnView>('oi');
  const [chainPane, setChainPane] = useState<MobileOptionsChainPane>('center');
  const [highlightFilter, setHighlightFilter] = useState<MobileOptionsHighlightFilter>('none');
  const [activeOnlyStrikes, setActiveOnlyStrikes] = useState<boolean>(false);
  const [strikeWindow, setStrikeWindow] = useState<MobileOptionsStrikeWindow>(10);
  const [nseSearchOpen, setNseSearchOpen] = useState(false);
  const [nseSearchInput, setNseSearchInput] = useState('');

  const [snapshot, setSnapshot] = useState<MobileOptionChainSnapshot | null>(() => {
    const cached = getChainCache(`${initialCtx.provider}:${initialCtx.underlying}:NEAR`, isOnline);
    return cached?.snapshot ?? null;
  });
  const [loading, setLoading] = useState<boolean>(!snapshot);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [detailTarget, setDetailTarget] = useState<{ strike: number; side: 'CALL' | 'PUT'; fallbackRow: MobileOptionStrikeRow } | null>(null);
  const [marketStatusTick, setMarketStatusTick] = useState<number>(0);

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const atmRowRef = useRef<HTMLElement | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef<number>(0);
  const hasAutoCenteredKeyRef = useRef<string>('');
  const activeSymbolRef = useRef(activeSymbol);
  activeSymbolRef.current = activeSymbol;
  const activeSpotPriceRef = useRef(activeSpotPrice);
  activeSpotPriceRef.current = activeSpotPrice;
  const baseChainSnapshotRef = useRef<MobileOptionChainSnapshot | null>(snapshot);
  const lastLiveSpotApplyMsRef = useRef<number>(0);

  const isNse = provider === 'NSE';
  const isLight = P.bg.toUpperCase() === '#FFFFFF' || P.bg.toUpperCase() === '#F8FAFC';

  const scrollToAtm = useCallback((smooth = true): boolean => {
    const container = listScrollRef.current;
    const atmEl = atmRowRef.current;
    if (!container || !atmEl) return false;
    const containerRect = container.getBoundingClientRect();
    const atmRect = atmEl.getBoundingClientRect();
    const relTop =
      containerRect.height > 0 && atmRect.height > 0
        ? atmRect.top - containerRect.top + container.scrollTop
        : atmEl.offsetTop;
    const targetTop = Math.max(0, relTop - Math.max(0, container.clientHeight - (atmEl.offsetHeight || 44)) * 0.45);
    if (typeof container.scrollTo === 'function') {
      container.scrollTo({ top: targetTop, behavior: smooth ? 'smooth' : 'auto' });
    } else {
      container.scrollTop = targetTop;
    }
    return true;
  }, []);

  const loadChain = useCallback(
    async (opts?: { force?: boolean; silent?: boolean; forceLive?: boolean }) => {
      const cacheKey = `${provider}:${underlying}:${selectedExpiry || 'NEAR'}`;
      const cached = getChainCache(cacheKey, isOnline);

      if (!isOnline) {
        if (cached) {
          baseChainSnapshotRef.current = cached.snapshot;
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
        baseChainSnapshotRef.current = cached.snapshot;
        setSnapshot(cached.snapshot);
        setErrorMsg(null);
        setLoading(false);
        setIsRefreshing(false);
        return;
      }

      if (cached && !opts?.silent) {
        baseChainSnapshotRef.current = cached.snapshot;
        setSnapshot(cached.snapshot);
      }

      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;
      const myReqId = (requestIdRef.current += 1);

      if (!opts?.silent) {
        if (!cached) setLoading(true);
        setIsRefreshing(true);
      }

      try {
        const activeCtx = resolveMobileOptionContext(activeSymbolRef.current);
        const liveSpotHint = activeSpotPriceRef.current;
        const spotHint =
          !activeSymbolRef.current?.optionMeta &&
          activeCtx.provider === provider &&
          activeCtx.underlying === underlying &&
          typeof liveSpotHint === 'number' &&
          Number.isFinite(liveSpotHint) &&
          liveSpotHint > 0
            ? liveSpotHint
            : undefined;

        let result = await fetchOptionChainFromWorker({
          workerBaseUrl,
          provider,
          underlying,
          expiry: selectedExpiry || undefined,
          spotHint,
          forceLive: opts?.forceLive,
          signal: controller.signal,
        });

        // Single abort-aware silent retry on transient NSE Akamai hiccup
        if (
          !controller.signal.aborted &&
          provider === 'NSE' &&
          (!result || (result.status === 'UNAVAILABLE' && result.strikes.length === 0))
        ) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 850);
            controller.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          });
          if (!controller.signal.aborted) {
            const retry = await fetchOptionChainFromWorker({
              workerBaseUrl,
              provider,
              underlying,
              expiry: selectedExpiry || undefined,
              spotHint,
              forceLive: opts?.forceLive,
              signal: controller.signal,
            });
            if (retry) result = retry;
          }
        }

        if (controller.signal.aborted || myReqId !== requestIdRef.current) return;

        if (result && result.strikes.length > 0) {
          const canonicalKey = result.selectedExpiry ? `${provider}:${underlying}:${result.selectedExpiry}` : undefined;
          setChainCache(cacheKey, result, canonicalKey);
          baseChainSnapshotRef.current = result;
          setSnapshot(result);
          setErrorMsg(null);
        } else if (result) {
          setSnapshot((prev) =>
            prev &&
            prev.provider === provider &&
            prev.underlying === underlying &&
            (!selectedExpiry || prev.selectedExpiry === selectedExpiry) &&
            prev.strikes.length > 0
              ? prev
              : result,
          );
          setErrorMsg(result.statusReason || `Option chain currently unavailable for ${underlying}.`);
        } else {
          setErrorMsg(`Unable to load ${provider} option chain for ${underlying}.`);
        }
      } finally {
        if (myReqId === requestIdRef.current) {
          setLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [provider, underlying, selectedExpiry, isOnline, workerBaseUrl],
  );

  // Trigger fetch on provider/underlying/expiry change or reconnect
  useEffect(() => {
    void loadChain({ force: false, silent: false });
    return () => {
      activeAbortRef.current?.abort();
    };
  }, [loadChain]);

  // Self-scheduling real-time option chain poller: 3s (NSE live) / 2.5s (Crypto 24/7)
  useEffect(() => {
    if (!isOnline) return;
    let disposed = false;
    let pollTimer: number | null = null;

    let appIsActive = true;
    const scheduleNext = () => {
      if (disposed || typeof window === 'undefined') return;
      const nseOpen = provider !== 'NSE' || isNseMarketOpenIst();
      const delayMs = !nseOpen ? 30_000 : provider === 'NSE' ? 3_000 : 2_500;
      pollTimer = window.setTimeout(async () => {
        if (disposed) return;
        setMarketStatusTick((n) => n + 1);
        const hidden = !appIsActive || (typeof document !== 'undefined' && document.visibilityState === 'hidden');
        const openNow = provider !== 'NSE' || isNseMarketOpenIst();
        if (!hidden && openNow) {
          await loadChain({ force: true, silent: true });
        }
        scheduleNext();
      }, delayMs);
    };

    const handleResume = () => {
      if (disposed) return;
      setMarketStatusTick((n) => n + 1);
      if (provider !== 'NSE' || isNseMarketOpenIst()) {
        void loadChain({ force: true, silent: true, forceLive: true });
      }
    };

    const onVisibility = () => {
      if (disposed || typeof document === 'undefined') return;
      if (document.visibilityState === 'visible') {
        handleResume();
      }
    };

    const unsubAppState = registerMobileAppStateChange((active) => {
      appIsActive = active;
      if (active) handleResume();
    });

    scheduleNext();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      disposed = true;
      unsubAppState();
      if (pollTimer !== null && typeof window !== 'undefined') window.clearTimeout(pollTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [isOnline, provider, loadChain]);

  // Sub-second Spot & BS-delta option premium reaction between REST chain polls
  const applyLiveUnderlyingSpot = useCallback(
    (nextSpot: number) => {
      if (!Number.isFinite(nextSpot) || nextSpot <= 0) return;
      const now = Date.now();
      if (now - lastLiveSpotApplyMsRef.current < 300) return;
      const base = baseChainSnapshotRef.current;
      if (!base || base.provider !== provider || base.underlying !== underlying || base.strikes.length === 0) {
        return;
      }
      lastLiveSpotApplyMsRef.current = now;
      setSnapshot(recalculateChainSnapshotForLiveSpot(base, nextSpot));
    },
    [provider, underlying],
  );

  useEffect(() => {
    if (!activeSpotPrice || !Number.isFinite(activeSpotPrice) || activeSpotPrice <= 0) return;
    if (activeSymbol?.optionMeta) return;
    const ctx = resolveMobileOptionContext(activeSymbol);
    if (ctx.provider === provider && ctx.underlying === underlying) {
      applyLiveUnderlyingSpot(activeSpotPrice);
    }
  }, [activeSpotPrice, activeSymbol, provider, underlying, applyLiveUnderlyingSpot]);

  useEffect(() => {
    if (!isOnline || provider !== 'COINDCX' || typeof WebSocket === 'undefined') return;
    const isTestEnv = typeof process !== 'undefined' && (process.env?.NODE_ENV === 'test' || Boolean(process.env?.VITEST));
    if (isTestEnv) return;

    const symUpper = `${underlying}USDT`;
    let closed = false;
    let appActive = typeof document === 'undefined' ? true : document.visibilityState !== 'hidden';
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let watchdogTimer: number | null = null;
    let pingTimer: number | null = null;
    let candidateIdx = 0;
    let attempt = 0;
    const urls = [
      `wss://data-stream.binance.vision/ws/${symUpper.toLowerCase()}@aggTrade`,
      `wss://stream.bybit.com/v5/public/linear`,
    ];

    const cleanupSocket = () => {
      if (watchdogTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
      if (pingTimer !== null && typeof window !== 'undefined') {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
    };

    const scheduleNextConnect = () => {
      if (closed || !appActive || typeof window === 'undefined') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      attempt += 1;
      const delayMs = Math.min(15_000, 1_000 * Math.pow(2, Math.min(attempt - 1, 4)));
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connectSpotWs();
      }, delayMs);
    };

    const connectSpotWs = () => {
      if (closed || !appActive) return;
      cleanupSocket();
      const url = urls[candidateIdx % urls.length];
      try {
        const s = new WebSocket(url);
        ws = s;
        if (typeof window !== 'undefined') {
          watchdogTimer = window.setTimeout(() => {
            watchdogTimer = null;
            if (!closed && ws === s && s.readyState !== WebSocket.OPEN) {
              candidateIdx += 1;
              cleanupSocket();
              scheduleNextConnect();
            }
          }, 2_500);
        }
        s.onopen = () => {
          if (closed || !appActive || ws !== s) {
            try { s.close(); } catch {}
            return;
          }
          if (watchdogTimer !== null && typeof window !== 'undefined') {
            window.clearTimeout(watchdogTimer);
            watchdogTimer = null;
          }
          attempt = 0;
          if (url.includes('bybit.com')) {
            try {
              s.send(JSON.stringify({ op: 'subscribe', args: [`tickers.${symUpper}`] }));
            } catch {
              // ignore
            }
            if (typeof window !== 'undefined') {
              pingTimer = window.setInterval(() => {
                if (closed || ws !== s || s.readyState !== WebSocket.OPEN) return;
                try {
                  s.send(JSON.stringify({ op: 'ping' }));
                } catch {
                  // ignore
                }
              }, 18_000);
            }
          }
        };
        s.onmessage = (ev) => {
          if (closed || !appActive || ws !== s) return;
          if (typeof document !== 'undefined' && document.hidden) return;
          try {
            const msg = JSON.parse(String(ev.data)) as {
              p?: string;
              topic?: string;
              data?: { lastPrice?: string };
            };
            const px = Number(msg.p ?? msg.data?.lastPrice ?? 0);
            if (Number.isFinite(px) && px > 0) {
              applyLiveUnderlyingSpot(px);
            }
          } catch {
            // ignore
          }
        };
        s.onerror = () => {
          try {
            s.close();
          } catch {
            // ignore
          }
        };
        s.onclose = () => {
          if (ws !== s) return;
          cleanupSocket();
          if (!closed && appActive) {
            candidateIdx += 1;
            scheduleNextConnect();
          }
        };
      } catch {
        candidateIdx += 1;
        scheduleNextConnect();
      }
    };

    const handleAppActiveToggle = (visible: boolean) => {
      if (closed) return;
      appActive = visible;
      if (!visible) {
        if (reconnectTimer !== null && typeof window !== 'undefined') {
          window.clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        cleanupSocket();
      } else if (!ws) {
        attempt = 0;
        connectSpotWs();
      }
    };

    const onVisibilityChange = () => {
      if (closed || typeof document === 'undefined') return;
      handleAppActiveToggle(document.visibilityState !== 'hidden');
    };

    const onOnline = () => {
      if (closed || !appActive) return;
      if (!ws) {
        attempt = 0;
        connectSpotWs();
      }
    };

    const unsubAppState = registerMobileAppStateChange((active) => {
      handleAppActiveToggle(active);
    });

    connectSpotWs();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
    }
    return () => {
      closed = true;
      unsubAppState();
      if (reconnectTimer !== null && typeof window !== 'undefined') window.clearTimeout(reconnectTimer);
      cleanupSocket();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
    };
  }, [isOnline, provider, underlying, applyLiveUnderlyingSpot]);

  const visibleStrikes = useMemo(() => {
    if (!snapshot?.strikes?.length) return [];
    // Anchor strike window slicing to fetched base snapshot spot so 300ms live spot micro-ticks
    // never shift the top row by +/-44px and cause vertical scroll jitter.
    const anchorSpot =
      baseChainSnapshotRef.current &&
      baseChainSnapshotRef.current.provider === snapshot.provider &&
      baseChainSnapshotRef.current.underlying === snapshot.underlying &&
      Number.isFinite(baseChainSnapshotRef.current.spotPrice) &&
      baseChainSnapshotRef.current.spotPrice > 0
        ? baseChainSnapshotRef.current.spotPrice
        : snapshot.spotPrice;
    const sliced = sliceStrikesAroundAtm(snapshot.strikes, anchorSpot, strikeWindow);
    if (!activeOnlyStrikes) return sliced;
    const activeRows = sliced.filter(
      (r) => r.isAtm || r.call.ltp > 0 || r.put.ltp > 0 || r.call.oi > 0 || r.put.oi > 0,
    );
    return activeRows.length > 0 ? activeRows : sliced;
  }, [snapshot, strikeWindow, activeOnlyStrikes]);

  // Reset horizontal scroll cleanly to 0 when switching to Calls/Puts Full Greeks table
  useEffect(() => {
    const el = listScrollRef.current;
    if (!el) return;
    if (chainPane !== 'center') {
      el.scrollLeft = 0;
    }
  }, [chainPane]);

  // Top-3 strike highlight sets for High OI / High Vol / High IV bottom filter pills
  const highlightSets = useMemo(() => {
    const topN = (pairs: Array<{ strike: number; value: number }>, n = 3): Set<number> => {
      const sorted = pairs
        .filter((p) => Number.isFinite(p.value) && p.value > 0)
        .sort((a, b) => b.value - a.value)
        .slice(0, n);
      return new Set(sorted.map((s) => s.strike));
    };
    return {
      callOi: topN(visibleStrikes.map((r) => ({ strike: r.strike, value: r.call.oi }))),
      putOi: topN(visibleStrikes.map((r) => ({ strike: r.strike, value: r.put.oi }))),
      callVol: topN(visibleStrikes.map((r) => ({ strike: r.strike, value: r.call.volume }))),
      putVol: topN(visibleStrikes.map((r) => ({ strike: r.strike, value: r.put.volume }))),
      callIv: topN(visibleStrikes.map((r) => ({ strike: r.strike, value: r.call.iv }))),
      putIv: topN(visibleStrikes.map((r) => ({ strike: r.strike, value: r.put.iv }))),
    };
  }, [visibleStrikes]);

  const formatStrikePcr = (callOi: number, putOi: number): string => {
    const safeCall = Number.isFinite(callOi) ? callOi : 0;
    const safePut = Number.isFinite(putOi) && putOi > 0 ? putOi : 0;
    if (safeCall <= 0) return safePut > 0 ? '∞' : '—';
    const r = safePut / safeCall;
    if (!Number.isFinite(r)) return '—';
    return r >= 10 ? r.toFixed(1) : r.toFixed(2);
  };

  // Guaranteed ATM strike & exact Spot Divider index (handles spotPrice > atmStrike accurately)
  const { atmStrikeValue, spotDividerIdx } = useMemo(() => {
    if (visibleStrikes.length === 0) return { atmStrikeValue: null as number | null, spotDividerIdx: -1 };
    const spot = snapshot?.spotPrice ?? 0;
    const marked = visibleStrikes.find((r) => r.isAtm);
    let atmVal = marked ? marked.strike : visibleStrikes[Math.floor(visibleStrikes.length / 2)].strike;
    if (!marked && spot > 0) {
      let bestDist = Number.POSITIVE_INFINITY;
      for (const r of visibleStrikes) {
        const d = Math.abs(r.strike - spot);
        if (d < bestDist) {
          bestDist = d;
          atmVal = r.strike;
        }
      }
    }
    let divIdx = -1;
    if (spot > 0) {
      divIdx = visibleStrikes.findIndex((r) => r.strike >= spot);
      if (divIdx === -1) divIdx = visibleStrikes.length - 1;
    }
    return { atmStrikeValue: atmVal, spotDividerIdx: divIdx };
  }, [visibleStrikes, snapshot?.spotPrice]);

  const setAtmRowRef = useCallback((el: HTMLElement | null) => {
    atmRowRef.current = el;
  }, []);

  // Auto-center ATM row once per chain/pane load (sets lock inside rAF so cancelled frames never skip centering)
  useEffect(() => {
    if (!snapshot || visibleStrikes.length === 0) return;
    const centerKey = `${snapshot.provider}:${snapshot.underlying}:${snapshot.selectedExpiry}:${strikeWindow}:${chainPane}:${activeOnlyStrikes}`;
    if (hasAutoCenteredKeyRef.current === centerKey) return;
    const raf = window.requestAnimationFrame(() => {
      if (scrollToAtm(false)) {
        hasAutoCenteredKeyRef.current = centerKey;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [snapshot, visibleStrikes.length, strikeWindow, chainPane, activeOnlyStrikes, scrollToAtm]);

  const maxOiInView = useMemo(() => {
    let maxOi = 1;
    for (const row of visibleStrikes) {
      if (Number.isFinite(row.call.oi) && row.call.oi > maxOi) maxOi = row.call.oi;
      if (Number.isFinite(row.put.oi) && row.put.oi > maxOi) maxOi = row.put.oi;
    }
    return maxOi;
  }, [visibleStrikes]);

  const oiBarSplit = useMemo(() => {
    const callOi = Number.isFinite(snapshot?.totalCallOi) ? Math.max(0, snapshot!.totalCallOi) : 0;
    const putOi = Number.isFinite(snapshot?.totalPutOi) ? Math.max(0, snapshot!.totalPutOi) : 0;
    const total = callOi + putOi;
    if (!Number.isFinite(total) || total <= 0) return { callPct: 50, putPct: 50 };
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
    setDetailTarget(null);
    setErrorMsg(null);
    setIsRefreshing(false);
    const cached = getChainCache(`${next}:${next === 'NSE' ? 'NIFTY' : 'BTC'}:NEAR`, isOnline);
    baseChainSnapshotRef.current = cached?.snapshot ?? null;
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
    setDetailTarget(null);
    setErrorMsg(null);
    setIsRefreshing(false);
    const cached = getChainCache(`${provider}:${norm}:NEAR`, isOnline);
    baseChainSnapshotRef.current = cached?.snapshot ?? null;
    setSnapshot(cached?.snapshot ?? null);
    setLoading(!cached);
  };

  const handleSelectExpiry = (code: string) => {
    if (code === activeExpiryCode) return;
    triggerMobileHaptic('light', hapticsEnabled);
    setSelectedExpiry(code);
    setDetailTarget(null);
    setErrorMsg(null);
    setIsRefreshing(false);
    const cached = getChainCache(`${provider}:${underlying}:${code}`, isOnline);
    baseChainSnapshotRef.current = cached?.snapshot ?? null;
    setSnapshot(cached?.snapshot ?? null);
    setLoading(!cached);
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
  const lotSize = isNse
    ? snapshot?.contractMultiplier && snapshot.contractMultiplier > 1
      ? Math.round(snapshot.contractMultiplier)
      : getIndianLotSize(underlying, true)
    : 1;
  const pcr = Number.isFinite(snapshot?.pcrRatio) && (snapshot?.pcrRatio ?? 0) > 0 ? snapshot!.pcrRatio : 0;
  const pcrColor = pcr >= 1.1 ? P.green : pcr > 0 && pcr <= 0.8 ? P.red : P.textStrong;
  const pcrTone = pcr >= 1.1 ? 'Bullish' : pcr > 0 && pcr <= 0.8 ? 'Bearish' : 'Neutral';

  void marketStatusTick;
  const isNseClosed = isNse && !isNseMarketOpenIst();
  const statusBadge = !isOnline
    ? { label: 'OFFLINE', bg: 'rgba(239, 68, 68, 0.16)', color: P.dangerText ?? (isLight ? '#B91C1C' : '#F87171') }
    : isRefreshing
      ? { label: 'SYNCING', bg: P.accentSoft, color: P.accentText }
      : isNseClosed
        ? { label: 'CLOSED', bg: 'rgba(100, 116, 139, 0.22)', color: P.muted }
        : snapshot?.status === 'LIVE'
          ? { label: 'LIVE', bg: 'rgba(16, 185, 129, 0.15)', color: P.green }
          : { label: snapshot?.status || 'WAIT', bg: 'rgba(245, 158, 11, 0.16)', color: P.warningText ?? (isLight ? '#B45309' : '#F59E0B') };

  const itmCallBg = isLight ? 'rgba(239, 68, 68, 0.055)' : 'rgba(239, 68, 68, 0.075)';
  const itmPutBg = isLight ? 'rgba(16, 185, 129, 0.055)' : 'rgba(16, 185, 129, 0.075)';

  return (
    <div
      data-testid="mobile-screen-options"
      className="iv-tab-enter"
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
                void loadChain({ force: true, silent: false, forceLive: true });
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

      {/* ==================== 3. SIMPLE 3-TAB MODE BAR (CHAIN · CALLS GREEKS · PUTS GREEKS) ==================== */}
      <div
        data-testid="mobile-options-pane-bar"
        style={{
          padding: '6px 10px',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'grid',
          gridTemplateColumns: '1fr 1fr 1fr',
          gap: 6,
          flexShrink: 0,
        }}
      >
        {(
          [
            { id: 'center', label: 'Option Chain', testId: 'mobile-options-pane-center', accent: P.accent },
            { id: 'calls', label: 'Calls Greeks', testId: 'mobile-options-pane-calls', accent: '#F59E0B' },
            { id: 'puts', label: 'Puts Greeks', testId: 'mobile-options-pane-puts', accent: '#10B981' },
          ] as const
        ).map((tab) => {
          const active = chainPane === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={tab.testId}
              onClick={() => {
                triggerMobileHaptic('light', hapticsEnabled);
                setChainPane(tab.id);
              }}
              style={{
                padding: '6px 8px',
                borderRadius: 8,
                border: `1px solid ${active ? tab.accent : P.borderStrong}`,
                backgroundColor: active
                  ? tab.id === 'calls'
                    ? 'rgba(245, 158, 11, 0.16)'
                    : tab.id === 'puts'
                      ? 'rgba(16, 185, 129, 0.16)'
                      : P.accentSoft
                  : P.inputBg,
                color: active
                  ? tab.id === 'calls'
                    ? '#F59E0B'
                    : tab.id === 'puts'
                      ? P.green
                      : P.accentText
                  : P.text,
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Sub-Controls: Quick View Toggle + Strike Range + ATM Center */}
      <div
        style={{
          padding: '5px 10px',
          backgroundColor: P.surface,
          borderBottom: `1px solid ${P.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          flexShrink: 0,
        }}
      >
        {chainPane === 'center' ? (
          <div style={{ display: 'inline-flex', gap: 4 }}>
            <button
              type="button"
              data-testid="mobile-options-view-oi"
              onClick={() => {
                triggerMobileHaptic('light', hapticsEnabled);
                setColumnView('oi');
              }}
              style={{
                padding: '3px 8px',
                borderRadius: 6,
                border: `1px solid ${columnView === 'oi' ? P.accent : P.border}`,
                backgroundColor: columnView === 'oi' ? P.accentSoft : 'transparent',
                color: columnView === 'oi' ? P.accentText : P.muted,
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              OI &amp; LTP
            </button>
            <button
              type="button"
              data-testid="mobile-options-view-greeks"
              onClick={() => {
                triggerMobileHaptic('light', hapticsEnabled);
                setColumnView('greeks');
              }}
              style={{
                padding: '3px 8px',
                borderRadius: 6,
                border: `1px solid ${columnView === 'greeks' ? '#F59E0B' : P.border}`,
                backgroundColor: columnView === 'greeks' ? 'rgba(245, 158, 11, 0.16)' : 'transparent',
                color: columnView === 'greeks' ? '#F59E0B' : P.muted,
                fontSize: 10.5,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              Greeks (Δ · IV)
            </button>
          </div>
        ) : (
          <div
            data-testid={`mobile-options-showing-${chainPane}`}
            style={{ fontSize: 10.5, fontWeight: 700, color: P.muted, display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            <span style={{ color: chainPane === 'calls' ? '#F59E0B' : P.green, fontWeight: 800 }}>
              {chainPane === 'calls' ? 'CE Full Greeks' : 'PE Full Greeks'}
            </span>
            <span>· Scroll ↔ for OI/Vol</span>
          </div>
        )}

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

      {/* ==================== 4. STICKY COLUMN HEADERS (CENTER T-TABLE MODE) ==================== */}
      {chainPane === 'center' && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 62px 72px 62px 1fr',
            padding: '6px 8px',
            backgroundColor: P.surfaceAlt,
            borderBottom: `1px solid ${P.borderStrong}`,
            fontSize: 9.5,
            fontWeight: 800,
            color: P.muted,
            letterSpacing: '0.02em',
            flexShrink: 0,
          }}
        >
          <span style={{ textAlign: 'left', color: P.red }}>
            {columnView === 'oi' ? 'OI · chg' : 'CE Δ · IV'}
          </span>
          <span style={{ textAlign: 'right', color: P.red }}>LTP</span>
          <span style={{ textAlign: 'center', color: P.textStrong }}>Strike / PCR</span>
          <span style={{ textAlign: 'left', color: P.green }}>LTP</span>
          <span style={{ textAlign: 'right', color: P.green }}>
            {columnView === 'oi' ? 'OI · chg' : 'PE Δ · IV'}
          </span>
        </div>
      )}

      {/* Inline non-blocking error banner when prior strikes are still on screen */}
      {errorMsg && visibleStrikes.length > 0 && (
        <div
          data-testid="mobile-options-inline-error"
          style={{
            padding: '5px 10px',
            backgroundColor: 'rgba(239, 68, 68, 0.14)',
            borderBottom: '1px solid rgba(239, 68, 68, 0.35)',
            color: P.dangerText ?? (isLight ? '#B91C1C' : '#FCA5A5'),
            fontSize: 10.5,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void loadChain({ force: true, silent: false })}
            style={{
              border: 'none',
              background: 'transparent',
              color: P.accentText,
              fontSize: 10.5,
              fontWeight: 800,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            Retry
          </button>
        </div>
      )}

      {/* ==================== 5. SINGLE SMOOTH-SCROLL OPTION CHAIN & FULL GREEKS TABLE ==================== */}
      <div
        ref={listScrollRef}
        data-testid="mobile-options-table"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: chainPane === 'center' ? 'hidden' : 'auto',
          WebkitOverflowScrolling: 'touch',
          overscrollBehavior: 'contain',
          touchAction: chainPane === 'center' ? 'pan-y' : 'pan-x pan-y',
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
        ) : chainPane === 'center' ? (
          visibleStrikes.map((row, idx) => {
            const callBarPct = Math.min(100, Math.round((row.call.oi / maxOiInView) * 100));
            const putBarPct = Math.min(100, Math.round((row.put.oi / maxOiInView) * 100));
            const isCallWall = snapshot?.callGammaWallStrike === row.strike;
            const isPutWall = snapshot?.putGammaWallStrike === row.strike;
            const callHighlighted =
              (highlightFilter === 'high-oi' && highlightSets.callOi.has(row.strike)) ||
              (highlightFilter === 'high-vol' && highlightSets.callVol.has(row.strike)) ||
              (highlightFilter === 'high-iv' && highlightSets.callIv.has(row.strike));
            const putHighlighted =
              (highlightFilter === 'high-oi' && highlightSets.putOi.has(row.strike)) ||
              (highlightFilter === 'high-vol' && highlightSets.putVol.has(row.strike)) ||
              (highlightFilter === 'high-iv' && highlightSets.putIv.has(row.strike));
            const strikePcr = formatStrikePcr(row.call.oi, row.put.oi);

            return (
              <React.Fragment key={row.strike}>
                {idx === spotDividerIdx && snapshot && snapshot.spotPrice > 0 && (
                  <div
                    data-testid="mobile-options-spot-divider"
                    style={{
                      position: 'relative',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '4px 10px',
                      backgroundColor: isLight ? 'rgba(13, 148, 136, 0.06)' : 'rgba(13, 148, 136, 0.10)',
                      borderTop: `1px dashed rgba(13, 148, 136, 0.55)`,
                      borderBottom: `1px dashed rgba(13, 148, 136, 0.55)`,
                    }}
                  >
                    <span
                      style={{
                        padding: '2px 10px',
                        borderRadius: 6,
                        backgroundColor: '#0D9488',
                        color: '#FFFFFF',
                        fontSize: 11,
                        fontWeight: 800,
                        fontVariantNumeric: 'tabular-nums',
                        boxShadow: '0 2px 6px rgba(13, 148, 136, 0.35)',
                      }}
                    >
                      {formatSpotPrice(snapshot.spotPrice, isNse)}
                    </span>
                  </div>
                )}

                <div
                  ref={row.strike === atmStrikeValue ? setAtmRowRef : undefined}
                  data-testid={`mobile-options-row-${row.strike}`}
                  onClick={() => {
                    triggerMobileHaptic('light', hapticsEnabled);
                    setDetailTarget({ strike: row.strike, side: 'CALL', fallbackRow: row });
                  }}
                  style={{
                    width: '100%',
                    display: 'grid',
                    gridTemplateColumns: '1fr 62px 72px 62px 1fr',
                    alignItems: 'center',
                    padding: 0,
                    minHeight: 44,
                    borderBottom: `1px solid ${P.border}`,
                    backgroundColor: 'transparent',
                    color: P.text,
                    textAlign: 'left',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {/* CALL OI / GREEKS (tap opens Strike Sheet on CALL) */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      triggerMobileHaptic('light', hapticsEnabled);
                      setDetailTarget({ strike: row.strike, side: 'CALL', fallbackRow: row });
                    }}
                    style={{
                      position: 'relative',
                      height: '100%',
                      padding: '5px 6px 5px 8px',
                      backgroundColor: callHighlighted
                        ? 'rgba(245, 158, 11, 0.18)'
                        : row.call.isItm
                          ? itmCallBg
                          : 'transparent',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'center',
                      overflow: 'hidden',
                      cursor: 'pointer',
                    }}
                  >
                    {columnView === 'oi' && callBarPct > 0 && (
                      <div
                        style={{
                          position: 'absolute',
                          bottom: 2,
                          left: 6,
                          width: `${Math.max(8, Math.round(callBarPct * 0.78))}%`,
                          height: 3,
                          backgroundColor: isCallWall ? P.red : 'rgba(239, 68, 68, 0.45)',
                          borderRadius: 99,
                          pointerEvents: 'none',
                        }}
                      />
                    )}
                    {columnView === 'oi' ? (
                      <>
                        <span
                          style={{
                            position: 'relative',
                            fontSize: 11.5,
                            fontWeight: isCallWall || callHighlighted ? 800 : 700,
                            color: isCallWall ? P.red : P.textStrong,
                          }}
                        >
                          {formatCompactOi(row.call.oi, isNse)}
                        </span>
                        {Number.isFinite(row.call.oiChange) && row.call.oiChange !== 0 && (
                          <span
                            style={{
                              position: 'relative',
                              fontSize: 9.5,
                              fontWeight: 600,
                              color: row.call.oiChange > 0 ? P.green : P.red,
                            }}
                          >
                            {row.call.oiChange > 0 ? '+' : ''}
                            {formatCompactOi(row.call.oiChange, isNse)}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span style={{ fontSize: 11.5, fontWeight: 700, color: P.textStrong }}>
                          {Number.isFinite(row.call.delta) ? row.call.delta.toFixed(2) : '—'}
                        </span>
                        <span style={{ fontSize: 9.5, color: P.muted }}>
                          {Number.isFinite(row.call.iv) && row.call.iv > 0 ? `${row.call.iv.toFixed(1)}%` : '—'}
                        </span>
                      </>
                    )}
                  </div>

                  {/* CALL LTP */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      triggerMobileHaptic('light', hapticsEnabled);
                      setDetailTarget({ strike: row.strike, side: 'CALL', fallbackRow: row });
                    }}
                    style={{
                      height: '100%',
                      padding: '5px 6px',
                      backgroundColor: callHighlighted
                        ? 'rgba(245, 158, 11, 0.14)'
                        : row.call.isItm
                          ? itmCallBg
                          : 'transparent',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-end',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 800,
                        color: row.call.ltp > 0 ? P.textStrong : P.muted,
                      }}
                    >
                      {formatOptionPremium(row.call.ltp, isNse)}
                    </span>
                    {highlightFilter === 'high-vol' ? (
                      <span style={{ fontSize: 9, color: callHighlighted ? '#F59E0B' : P.muted, fontWeight: 700 }}>
                        V {formatCompactOi(row.call.volume, isNse)}
                      </span>
                    ) : highlightFilter === 'high-iv' ? (
                      <span style={{ fontSize: 9, color: callHighlighted ? '#F59E0B' : P.muted, fontWeight: 700 }}>
                        IV {row.call.iv > 0 ? `${row.call.iv.toFixed(1)}` : '—'}
                      </span>
                    ) : null}
                  </div>

                  {/* CENTER STRIKE + PCR (Dhan Style) */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      triggerMobileHaptic('light', hapticsEnabled);
                      setDetailTarget({ strike: row.strike, side: 'CALL', fallbackRow: row });
                    }}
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
                      gap: 1,
                      cursor: 'pointer',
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
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 700,
                        color: isCallWall ? P.red : isPutWall ? P.green : P.muted,
                        lineHeight: 1.1,
                      }}
                    >
                      {isCallWall && isPutWall
                        ? 'C/P WALL'
                        : isCallWall
                          ? 'RES · ' + strikePcr
                          : isPutWall
                            ? 'SUP · ' + strikePcr
                            : strikePcr}
                    </span>
                  </div>

                  {/* PUT LTP */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      triggerMobileHaptic('light', hapticsEnabled);
                      setDetailTarget({ strike: row.strike, side: 'PUT', fallbackRow: row });
                    }}
                    style={{
                      height: '100%',
                      padding: '5px 6px',
                      backgroundColor: putHighlighted
                        ? 'rgba(16, 185, 129, 0.14)'
                        : row.put.isItm
                          ? itmPutBg
                          : 'transparent',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 800,
                        color: row.put.ltp > 0 ? P.textStrong : P.muted,
                      }}
                    >
                      {formatOptionPremium(row.put.ltp, isNse)}
                    </span>
                    {highlightFilter === 'high-vol' ? (
                      <span style={{ fontSize: 9, color: putHighlighted ? P.green : P.muted, fontWeight: 700 }}>
                        V {formatCompactOi(row.put.volume, isNse)}
                      </span>
                    ) : highlightFilter === 'high-iv' ? (
                      <span style={{ fontSize: 9, color: putHighlighted ? P.green : P.muted, fontWeight: 700 }}>
                        IV {row.put.iv > 0 ? `${row.put.iv.toFixed(1)}` : '—'}
                      </span>
                    ) : null}
                  </div>

                  {/* PUT OI / GREEKS */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      triggerMobileHaptic('light', hapticsEnabled);
                      setDetailTarget({ strike: row.strike, side: 'PUT', fallbackRow: row });
                    }}
                    style={{
                      position: 'relative',
                      height: '100%',
                      padding: '5px 8px 5px 6px',
                      backgroundColor: putHighlighted
                        ? 'rgba(16, 185, 129, 0.18)'
                        : row.put.isItm
                          ? itmPutBg
                          : 'transparent',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-end',
                      justifyContent: 'center',
                      overflow: 'hidden',
                      cursor: 'pointer',
                    }}
                  >
                    {columnView === 'oi' && putBarPct > 0 && (
                      <div
                        style={{
                          position: 'absolute',
                          bottom: 2,
                          right: 6,
                          width: `${Math.max(8, Math.round(putBarPct * 0.78))}%`,
                          height: 3,
                          backgroundColor: isPutWall ? P.green : 'rgba(16, 185, 129, 0.45)',
                          borderRadius: 99,
                          pointerEvents: 'none',
                        }}
                      />
                    )}
                    {columnView === 'oi' ? (
                      <>
                        <span
                          style={{
                            position: 'relative',
                            fontSize: 11.5,
                            fontWeight: isPutWall || putHighlighted ? 800 : 700,
                            color: isPutWall ? P.green : P.textStrong,
                          }}
                        >
                          {formatCompactOi(row.put.oi, isNse)}
                        </span>
                        {Number.isFinite(row.put.oiChange) && row.put.oiChange !== 0 && (
                          <span
                            style={{
                              position: 'relative',
                              fontSize: 9.5,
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
                        <span style={{ fontSize: 11.5, fontWeight: 700, color: P.textStrong }}>
                          {Number.isFinite(row.put.delta) ? row.put.delta.toFixed(2) : '—'}
                        </span>
                        <span style={{ fontSize: 9.5, color: P.muted }}>
                          {Number.isFinite(row.put.iv) && row.put.iv > 0 ? `${row.put.iv.toFixed(1)}%` : '—'}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </React.Fragment>
            );
          })
        ) : (
          /* ==================== SIMPLE SMOOTH-SCROLL FULL OPTION GREEKS VIEW (IV, Δ, Θ, Γ, ν) ==================== */
          <div
            data-testid={`mobile-options-expanded-${chainPane}`}
            style={{ width: 'max-content', minWidth: '100%' }}
          >
            {/* Sticky Header Row (sticks vertically at top while table scrolls horizontally & vertically!) */}
            <div
              style={{
                position: 'sticky',
                top: 0,
                zIndex: 8,
                display: 'flex',
                backgroundColor: P.surfaceAlt,
                borderBottom: `1px solid ${P.borderStrong}`,
                fontSize: 10,
                fontWeight: 800,
                color: P.muted,
              }}
            >
              <div
                style={{
                  position: 'sticky',
                  left: 0,
                  zIndex: 10,
                  width: 74,
                  flexShrink: 0,
                  padding: '7px 6px',
                  textAlign: 'center',
                  backgroundColor: P.surfaceAlt,
                  borderRight: `1px solid ${P.borderStrong}`,
                  color: P.textStrong,
                }}
              >
                Strike / PCR
              </div>
              {(
                [
                  { label: 'LTP', w: 68 },
                  { label: 'IV %', w: 58 },
                  { label: 'Delta Δ', w: 66 },
                  { label: 'Theta Θ', w: 66 },
                  { label: 'Gamma Γ', w: 72 },
                  { label: 'Vega ν', w: 60 },
                  { label: 'OI · chg', w: 78 },
                  { label: 'Vol', w: 70 },
                ] as const
              ).map((col) => (
                <div
                  key={col.label}
                  style={{
                    width: col.w,
                    flexShrink: 0,
                    padding: '7px 6px',
                    textAlign: 'right',
                  }}
                >
                  {col.label}
                </div>
              ))}
            </div>

            {/* Smooth-Scroll Full Greeks Rows */}
            {visibleStrikes.map((row, idx) => {
              const isPutPane = chainPane === 'puts';
              const leg = isPutPane ? row.put : row.call;
              const strikePcr = formatStrikePcr(row.call.oi, row.put.oi);
              const oiHit =
                highlightFilter === 'high-oi' &&
                (isPutPane ? highlightSets.putOi.has(row.strike) : highlightSets.callOi.has(row.strike));
              const volHit =
                highlightFilter === 'high-vol' &&
                (isPutPane ? highlightSets.putVol.has(row.strike) : highlightSets.callVol.has(row.strike));
              const ivHit =
                highlightFilter === 'high-iv' &&
                (isPutPane ? highlightSets.putIv.has(row.strike) : highlightSets.callIv.has(row.strike));
              const rowItmBg = leg.isItm ? (isPutPane ? itmPutBg : itmCallBg) : P.bg;

              return (
                <React.Fragment key={row.strike}>
                  {idx === spotDividerIdx && snapshot && snapshot.spotPrice > 0 && (
                    <div
                      data-testid="mobile-options-spot-divider"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'flex-start',
                        padding: '4px 8px',
                        backgroundColor: isLight ? 'rgba(13, 148, 136, 0.06)' : 'rgba(13, 148, 136, 0.10)',
                        borderTop: '1px dashed rgba(13, 148, 136, 0.55)',
                        borderBottom: '1px dashed rgba(13, 148, 136, 0.55)',
                      }}
                    >
                      <span
                        style={{
                          position: 'sticky',
                          left: 6,
                          padding: '2px 10px',
                          borderRadius: 6,
                          backgroundColor: '#0D9488',
                          color: '#FFFFFF',
                          fontSize: 11,
                          fontWeight: 800,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        Spot {formatSpotPrice(snapshot.spotPrice, isNse)}
                      </span>
                    </div>
                  )}

                  <div
                    role="button"
                    tabIndex={0}
                    ref={row.strike === atmStrikeValue ? setAtmRowRef : undefined}
                    data-testid={`mobile-options-row-${row.strike}`}
                    onClick={() => {
                      triggerMobileHaptic('light', hapticsEnabled);
                      setDetailTarget({ strike: row.strike, side: isPutPane ? 'PUT' : 'CALL', fallbackRow: row });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setDetailTarget({ strike: row.strike, side: isPutPane ? 'PUT' : 'CALL', fallbackRow: row });
                      }
                    }}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'stretch',
                      minHeight: 46,
                      padding: 0,
                      borderBottom: `1px solid ${P.border}`,
                      backgroundColor: rowItmBg,
                      color: P.text,
                      cursor: 'pointer',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {/* Sticky Left Strike + PCR (Opaque base prevents scrolled Greeks bleed-through) */}
                    <div
                      style={{
                        position: 'sticky',
                        left: 0,
                        zIndex: 4,
                        width: 74,
                        flexShrink: 0,
                        padding: '6px 4px',
                        backgroundColor: P.surface,
                        backgroundImage: row.isAtm ? `linear-gradient(${P.accentSoft}, ${P.accentSoft})` : undefined,
                        borderRight: `1px solid ${P.borderStrong}`,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <span style={{ fontSize: 11.5, fontWeight: 800, color: row.isAtm ? P.accentText : P.textStrong }}>
                        {formatStrikeLabel(row.strike)}
                      </span>
                      <span style={{ fontSize: 9, fontWeight: 700, color: P.muted }}>{strikePcr}</span>
                    </div>

                    {/* LTP */}
                    <div style={{ width: 68, flexShrink: 0, padding: '6px 6px', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center' }}>
                      <span style={{ fontSize: 12, fontWeight: 800, color: leg.ltp > 0 ? P.textStrong : P.muted }}>
                        {formatOptionPremium(leg.ltp, isNse)}
                      </span>
                      <span style={{ fontSize: 8.5, color: P.muted }}>
                        {row.isAtm ? 'ATM' : leg.isItm ? 'ITM' : 'OTM'}
                      </span>
                    </div>

                    {/* IV % */}
                    <div style={{ width: 58, flexShrink: 0, padding: '6px 6px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', backgroundColor: ivHit ? 'rgba(245, 158, 11, 0.16)' : 'transparent' }}>
                      <span style={{ fontSize: 11.5, fontWeight: 700, color: '#F59E0B' }}>
                        {leg.iv > 0 ? `${leg.iv.toFixed(1)}%` : '—'}
                      </span>
                    </div>

                    {/* Delta */}
                    <div style={{ width: 66, flexShrink: 0, padding: '6px 6px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
                      <span style={{ fontSize: 11.5, fontWeight: 800, color: leg.delta >= 0 ? P.green : '#F87171' }}>
                        {Number.isFinite(leg.delta) ? leg.delta.toFixed(3) : '—'}
                      </span>
                    </div>

                    {/* Theta */}
                    <div style={{ width: 66, flexShrink: 0, padding: '6px 6px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
                      <span style={{ fontSize: 11.5, fontWeight: 700, color: P.red }}>
                        {Number.isFinite(leg.theta) ? leg.theta.toFixed(2) : '—'}
                      </span>
                    </div>

                    {/* Gamma */}
                    <div style={{ width: 72, flexShrink: 0, padding: '6px 6px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: '#38BDF8' }}>
                        {Number.isFinite(leg.gamma) ? leg.gamma.toFixed(5) : '—'}
                      </span>
                    </div>

                    {/* Vega */}
                    <div style={{ width: 60, flexShrink: 0, padding: '6px 6px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
                      <span style={{ fontSize: 11.5, fontWeight: 700, color: P.accentText }}>
                        {Number.isFinite(leg.vega) ? leg.vega.toFixed(2) : '—'}
                      </span>
                    </div>

                    {/* OI + Change */}
                    <div style={{ width: 78, flexShrink: 0, padding: '6px 6px', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center', backgroundColor: oiHit ? 'rgba(16, 185, 129, 0.16)' : 'transparent' }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: P.textStrong }}>
                        {formatCompactOi(leg.oi, isNse)}
                      </span>
                      <span style={{ fontSize: 9, fontWeight: 600, color: leg.oiChange > 0 ? P.green : leg.oiChange < 0 ? P.red : P.muted }}>
                        {leg.oiChange > 0 ? '+' : ''}
                        {formatCompactOi(leg.oiChange, isNse)}
                      </span>
                    </div>

                    {/* Volume */}
                    <div style={{ width: 70, flexShrink: 0, padding: '6px 6px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', backgroundColor: volHit ? 'rgba(245, 158, 11, 0.16)' : 'transparent' }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: P.text }}>
                        {formatCompactOi(leg.volume, isNse)}
                      </span>
                    </div>
                  </div>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>

      {/* ==================== 5B. DHAN-STYLE BOTTOM HIGHLIGHT FILTER BAR ==================== */}
      {snapshot && snapshot.strikes.length > 0 && (
        <div
          data-testid="mobile-options-highlight-bar"
          style={{
            padding: '6px 10px',
            backgroundColor: P.surface,
            borderTop: `1px solid ${P.border}`,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            overflowX: 'auto',
            scrollbarWidth: 'none',
            flexShrink: 0,
          }}
        >
          {(
            [
              { id: 'high-oi', label: 'High OI' },
              { id: 'high-vol', label: 'High Vol' },
              { id: 'high-iv', label: 'High IV' },
            ] as const
          ).map((f) => {
            const active = highlightFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                data-testid={`mobile-options-filter-${f.id}`}
                onClick={() => {
                  triggerMobileHaptic('light', hapticsEnabled);
                  setHighlightFilter((curr) => (curr === f.id ? 'none' : f.id));
                }}
                style={{
                  padding: '4px 10px',
                  borderRadius: 999,
                  border: `1px solid ${active ? P.accent : P.borderStrong}`,
                  backgroundColor: active ? P.accentSoft : P.inputBg,
                  color: active ? P.accentText : P.text,
                  fontSize: 10.5,
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  cursor: 'pointer',
                }}
              >
                {f.label}
              </button>
            );
          })}

          <button
            type="button"
            data-testid="mobile-options-filter-active-only"
            onClick={() => {
              triggerMobileHaptic('light', hapticsEnabled);
              setActiveOnlyStrikes((v) => !v);
            }}
            style={{
              marginLeft: 'auto',
              padding: '4px 10px',
              borderRadius: 999,
              border: `1px solid ${activeOnlyStrikes ? P.green : P.borderStrong}`,
              backgroundColor: activeOnlyStrikes ? 'rgba(16, 185, 129, 0.15)' : P.surfaceAlt,
              color: activeOnlyStrikes ? P.green : P.text,
              fontSize: 10.5,
              fontWeight: 700,
              whiteSpace: 'nowrap',
              flexShrink: 0,
              cursor: 'pointer',
            }}
          >
            {activeOnlyStrikes ? 'Show: Active' : 'Show: All'}
          </button>
        </div>
      )}

      {/* ==================== 6. DHAN-STYLE OPTION STRIKE SHEET + 5-LEVEL MARKET DEPTH ==================== */}
      {detailTarget && (() => {
        const liveRow =
          snapshot?.strikes.find((r) => Math.abs(r.strike - detailTarget.strike) < 0.0001) ?? detailTarget.fallbackRow;
        return (
          <MobileOptionStrikeSheet
            palette={P}
            provider={provider}
            underlying={underlying}
            row={liveRow}
            initialSide={detailTarget.side}
            spotPrice={snapshot?.spotPrice ?? liveRow.strike}
            lotSize={lotSize}
            workerBaseUrl={workerBaseUrl}
            isOnline={isOnline}
            isLiveMarket={isOnline && (isNse ? isNseMarketOpenIst() : true)}
            hapticsEnabled={hapticsEnabled}
            isFavoriteForId={(id) => favorites.includes(id)}
            onClose={() => setDetailTarget(null)}
            onOpenStrikeChart={(leg, resolvedLotSize) => {
              if (onOpenOptionStrikeChart) {
                onOpenOptionStrikeChart({
                  provider,
                  underlying,
                  leg,
                  lotSize: resolvedLotSize,
                  spotPrice: snapshot?.spotPrice ?? leg.strike,
                });
              } else {
                onOpenUnderlyingChart(provider, underlying);
              }
            }}
            onOpenUnderlyingChart={() => onOpenUnderlyingChart(provider, underlying)}
            onPlacePaperOrder={({ leg, side, lots, lotSize: resolvedLotSize }) => {
              return onPlaceOptionPaperOrder?.({
                provider,
                underlying,
                leg,
                side,
                lots,
                lotSize: resolvedLotSize,
                spotPrice: snapshot?.spotPrice ?? leg.strike,
              });
            }}
            onCreateStrikeAlert={
              onCreateStrikeAlert
                ? (strike) =>
                    onCreateStrikeAlert({
                      provider,
                      underlying,
                      strike,
                      spotPrice: snapshot?.spotPrice ?? strike,
                    })
                : undefined
            }
            onToggleFavorite={onToggleOptionFavorite}
          />
        );
      })()}
    </div>
  );
});
