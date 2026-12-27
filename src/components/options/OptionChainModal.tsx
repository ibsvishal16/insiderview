import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart2,
  BarChart3,
  Check,
  ChevronDown,
  ExternalLink,
  Layers,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Table,
  TrendingUp,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import {
  buildOptionChartInstrumentId,
  getOptionStrikeIv,
  isIndianOptionUnderlying,
  isOptionSymbolLike,
  normalizeOptionUnderlyingKey,
  parseOptionExpiryTimestampMs,
  recordOptionContractMeta,
  recordOptionStrikeMeta,
} from '../../services/trading/OptionPricingEngine';
import { resolveOptionLotMeta } from '../../services/trading/ExchangeSpecEngine';
import { useAppStore } from '../../store/useAppStore';
import { OptionContractMiniChart } from './OptionContractMiniChart';
import { OptionPcrChartView } from './OptionPcrChartView';
import { OptionChainPayoffBuilderView } from './OptionChainPayoffBuilderView';
import type { OptionChainSnapshot, OptionStrikeRow, OptionContractQuote } from '../../types/market';

const POPULAR_CRYPTO_SCRIPTS = ['BTC', 'ETH', 'SOL', 'XRP', 'XAUT', 'DOGE', 'BNB', 'SUI', 'LINK'];
const NSE_POPULAR_SCRIPTS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'RELIANCE', 'HDFCBANK', 'SBIN'];

const NSE_DEFAULT_SCRIPTS: Array<{ baseAsset: string; symbol: string; price: number; name: string }> = [
  { baseAsset: 'NIFTY', symbol: 'NIFTY 50', price: 25700, name: 'NIFTY 50 Index' },
  { baseAsset: 'BANKNIFTY', symbol: 'NIFTY BANK', price: 58000, name: 'Bank Nifty Index' },
  { baseAsset: 'FINNIFTY', symbol: 'FINNIFTY', price: 26500, name: 'Nifty Financial Services' },
  { baseAsset: 'MIDCPNIFTY', symbol: 'MIDCPNIFTY', price: 13200, name: 'Nifty Midcap Select' },
  { baseAsset: 'NIFTYNXT50', symbol: 'NIFTYNXT50', price: 70000, name: 'Nifty Next 50 Index' },
  { baseAsset: 'RELIANCE', symbol: 'RELIANCE', price: 1450, name: 'Reliance Industries Ltd' },
  { baseAsset: 'HDFCBANK', symbol: 'HDFCBANK', price: 960, name: 'HDFC Bank Ltd' },
  { baseAsset: 'ICICIBANK', symbol: 'ICICIBANK', price: 1350, name: 'ICICI Bank Ltd' },
  { baseAsset: 'INFY', symbol: 'INFY', price: 1620, name: 'Infosys Ltd' },
  { baseAsset: 'TCS', symbol: 'TCS', price: 3200, name: 'Tata Consultancy Services' },
  { baseAsset: 'SBIN', symbol: 'SBIN', price: 820, name: 'State Bank of India' },
  { baseAsset: 'BHARTIARTL', symbol: 'BHARTIARTL', price: 1900, name: 'Bharti Airtel Ltd' },
  { baseAsset: 'ITC', symbol: 'ITC', price: 430, name: 'ITC Ltd' },
  { baseAsset: 'TATAMOTORS', symbol: 'TATAMOTORS', price: 780, name: 'Tata Motors Ltd' },
  { baseAsset: 'MARUTI', symbol: 'MARUTI', price: 12800, name: 'Maruti Suzuki India' },
  { baseAsset: 'BAJFINANCE', symbol: 'BAJFINANCE', price: 9200, name: 'Bajaj Finance Ltd' },
  { baseAsset: 'LT', symbol: 'LT', price: 3650, name: 'Larsen & Toubro Ltd' },
];

const NSE_KNOWN_SYMBOLS = new Set(NSE_DEFAULT_SCRIPTS.map((s) => s.baseAsset));

function isNseProvider(provider?: string): boolean {
  const p = (provider || '').toUpperCase();
  return p === 'NSE' || p === 'FYERS';
}

function normalizeOptionUnderlying(raw: string): string {
  let clean = (raw || '').trim().toUpperCase();
  clean = clean.replace(/^(?:NSE:|BSE:|MCX:|FYERS:)(?:INDEX:|STOCK:|FUTURES:|SPOT:)?/i, '');
  clean = clean.replace(/(?:-INDEX|-EQ)$/i, '');
  clean = clean.replace(/^B-/, '').replace(/_?USDT$|_?USD$/i, '').replace(/_/g, '');
  if (clean === 'NIFTY50' || clean === 'NIFTY 50' || clean === 'NIFTY 50 INDEX') return 'NIFTY';
  if (clean === 'NIFTYBANK' || clean === 'NIFTY BANK') return 'BANKNIFTY';
  if (clean === 'NIFTY FIN SERVICE' || clean === 'NIFTYFINSERVICE') return 'FINNIFTY';
  if (clean === 'NIFTY MID SELECT' || clean === 'NIFTYMIDSELECT') return 'MIDCPNIFTY';
  if (clean === 'NIFTY NEXT 50' || clean === 'NIFTYNEXT50') return 'NIFTYNXT50';
  return clean;
}

function publishOptionTicker(
  symbol: string,
  price: number,
  iv?: number,
  provider?: string,
  timeMs = Date.now(),
): void {
  if (!symbol || typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return;
  const store = useAppStore.getState();
  const snap = {
    instrumentId: symbol,
    lastPrice: price,
    changeAbs: 0,
    changePercent: 0,
    volume: 0,
    isPartial: false,
    updatedAtMs: timeMs,
  };
  store.setTickerSnapshot(symbol, snap);
  store.setTickerSnapshot(`OPTION:${symbol}`, { ...snap, instrumentId: `OPTION:${symbol}` });
  if ((provider || '').toUpperCase() === 'COINDCX') {
    store.setTickerSnapshot(`COINDCX:OPTIONS:${symbol}`, {
      ...snap,
      instrumentId: `COINDCX:OPTIONS:${symbol}`,
    });
  }
  const existingIv = getOptionStrikeIv(symbol);
  const resolvedIv =
    typeof iv === 'number' && Number.isFinite(iv) && iv > 0
      ? iv
      : typeof existingIv === 'number' && Number.isFinite(existingIv) && existingIv > 0
        ? existingIv
        : 50;
  recordOptionStrikeMeta(symbol, resolvedIv, price);
}

function getStrikeInterval(spot: number, underlying: string, provider?: string): number {
  const provUpper = (provider || '').toUpperCase();
  const isBinance = provUpper === 'BINANCE';
  const und = normalizeOptionUnderlying(underlying);
  if (isNseProvider(provUpper)) {
    if (und === 'NIFTY' || und === 'FINNIFTY') return 50.0;
    if (und === 'BANKNIFTY' || und === 'NIFTYNXT50') return 100.0;
    if (und === 'MIDCPNIFTY') return 25.0;
    if (spot >= 10000) return 100.0;
    if (spot >= 5000) return 50.0;
    if (spot >= 2000) return 20.0;
    if (spot >= 1000) return 10.0;
    if (spot >= 500) return 5.0;
    if (spot >= 250) return 2.5;
    return 1.0;
  }
  if (isBinance) {
    if (und === 'BTC') return 1000.0;
    if (und === 'ETH') return 50.0;
    if (und === 'SOL') return 5.0;
    if (und === 'ADA') return 0.05;
    if (und === 'XRP') return 0.05;
    if (und === 'AVAX') return 1.0;
    if (und === 'DOGE') return 0.01;
    if (spot >= 20000) return 1000.0;
    if (spot >= 5000) return 100.0;
    if (spot >= 1000) return 50.0;
    if (spot >= 100) return 5.0;
    if (spot >= 10) return 0.5;
    if (spot >= 1.0) return 0.05;
    if (spot >= 0.1) return 0.01;
    return 0.001;
  }
  if (und === 'BTC') return 250.0;
  if (und === 'ETH') return 25.0;
  if (und === 'SOL') return 2.0;
  if (und === 'ADA') return 0.01;
  if (und === 'XRP') return 0.02;
  if (und === 'AVAX') return 0.5;
  if (und === 'XAUT') return 10.0;
  if (und === 'DOGE') return 0.005;
  if (spot >= 20000) return 250.0;
  if (spot >= 5000) return 50.0;
  if (spot >= 1000) return 25.0;
  if (spot >= 100) return 2.0;
  if (spot >= 10) return 0.25;
  if (spot >= 1.0) return 0.02;
  if (spot >= 0.1) return 0.005;
  return 0.0005;
}

function normCdf(x: number): number {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.sqrt(2.0);
  const t = 1.0 / (1.0 + p * absX);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);
  return 0.5 * (1.0 + sign * y);
}

function normPdf(x: number): number {
  return (1.0 / Math.sqrt(2 * Math.PI)) * Math.exp(-0.5 * x * x);
}

function calculateBsPrice(
  spot: number,
  strike: number,
  dteDays: number,
  iv: number,
  isCall: boolean
): { price: number; delta: number; gamma: number; theta: number; vega: number } {
  if (!Number.isFinite(spot) || spot <= 0 || !Number.isFinite(strike) || strike <= 0) {
    return { price: 0, delta: 0, gamma: 0, theta: 0, vega: 0 };
  }
  const safeDte = Number.isFinite(dteDays) ? dteDays : 1;
  const safeIv = Number.isFinite(iv) ? iv : 30;
  const t = Math.max(0.0005, safeDte / 365.0);
  const r = 0.04;
  const v = Math.max(0.1, safeIv / 100.0);
  const precision = spot < 1.0 ? 4 : spot < 10.0 ? 3 : 2;
  const minP = Math.max(0.0001, spot * 0.002);
  const sqrtT = Math.sqrt(t);

  const d1 = (Math.log(spot / strike) + (r + 0.5 * v * v) * t) / (v * sqrtT);
  const d2 = d1 - v * sqrtT;
  const phiD1 = normPdf(d1);

  let p = 0;
  let delta = 0;
  let thetaAnnual = 0;

  if (isCall) {
    p = spot * normCdf(d1) - strike * Math.exp(-r * t) * normCdf(d2);
    delta = Number(normCdf(d1).toFixed(3));
    thetaAnnual = -(spot * phiD1 * v) / (2.0 * sqrtT) - r * strike * Math.exp(-r * t) * normCdf(d2);
  } else {
    p = strike * Math.exp(-r * t) * normCdf(-d2) - spot * normCdf(-d1);
    delta = Number((normCdf(d1) - 1.0).toFixed(3));
    thetaAnnual = -(spot * phiD1 * v) / (2.0 * sqrtT) + r * strike * Math.exp(-r * t) * normCdf(-d2);
  }

  const theta = Number((thetaAnnual / 365.0).toFixed(2));
  const gammaVal = phiD1 / (spot * v * sqrtT);
  const gammaPrec = spot >= 10000 ? 6 : spot >= 1000 ? 5 : 4;
  const gamma = Number(gammaVal.toFixed(gammaPrec));
  const vega = Number(((spot * sqrtT * phiD1) / 100.0).toFixed(2));

  return {
    price: Number(Math.max(minP, p).toFixed(precision)),
    delta,
    gamma,
    theta,
    vega,
  };
}

export type GreekColumnKey = 'iv' | 'delta' | 'gamma' | 'theta' | 'vega';

export interface GreekColumnConfig {
  key: GreekColumnKey;
  label: string;
  symbol: string;
  description: string;
  color: string;
}

export const GREEK_COLUMNS: GreekColumnConfig[] = [
  { key: 'iv', label: 'IV', symbol: '%', description: 'Implied Volatility', color: '#00e5ff' },
  { key: 'delta', label: 'Delta', symbol: 'Δ', description: 'Sensitivity to $1 underlying price move', color: '#089981' },
  { key: 'gamma', label: 'Gamma', symbol: 'Γ', description: 'Delta rate of change per $1 move', color: '#f59e0b' },
  { key: 'theta', label: 'Theta', symbol: 'Θ', description: 'Daily time decay loss ($/day)', color: '#f23645' },
  { key: 'vega', label: 'Vega', symbol: 'ν', description: 'Dollar change per 1% change in IV', color: '#818cf8' },
];

export interface OptionChainModalProps {
  embedded?: boolean;
}

export const OptionChainModal: React.FC<OptionChainModalProps> = ({ embedded = false }) => {
  const isOptionChainOpen = useAppStore((s) => s.isOptionChainOpen);
  const isModalActive = isOptionChainOpen || embedded;
  const closeOptionChain = useAppStore((s) => s.closeOptionChain);
  const optionChainUnderlying = useAppStore((s) => s.optionChainUnderlying);
  const setOptionChainUnderlying = useAppStore((s) => s.setOptionChainUnderlying);
  const optionChainExpiry = useAppStore((s) => s.optionChainExpiry);
  const setOptionChainExpiry = useAppStore((s) => s.setOptionChainExpiry);
  const optionChainProvider = useAppStore((s) => s.optionChainProvider);
  const setOptionChainProvider = useAppStore((s) => s.setOptionChainProvider);
  const addChartTab = useAppStore((s) => s.addChartTab);
  const placePaperOrder = useAppStore((s) => s.placePaperOrder);
  const paperDefaultQty = useAppStore((s) => s.paperDefaultQty);
  const instruments = useAppStore((s) => s.instruments);
  const tickerCandidateKeys = useMemo(() => {
    const cleanUnd = normalizeOptionUnderlying(optionChainUnderlying);
    const nseSelected = isNseProvider(optionChainProvider);
    const keys: string[] = [];
    const match =
      instruments.find((i) => {
        const provUpper = i.dataProvider.toUpperCase();
        const provMatch = nseSelected
          ? provUpper === 'FYERS' || provUpper === 'NSE'
          : !optionChainProvider || provUpper === optionChainProvider.toUpperCase();
        return (
          provMatch &&
          (normalizeOptionUnderlying(i.baseCurrency || '') === cleanUnd ||
            normalizeOptionUnderlying(i.symbol) === cleanUnd)
        );
      }) ||
      (!nseSelected
        ? instruments.find(
            (i) =>
              normalizeOptionUnderlying(i.baseCurrency || '') === cleanUnd ||
              normalizeOptionUnderlying(i.symbol) === cleanUnd,
          )
        : undefined);
    if (match) {
      keys.push(match.id, match.symbol);
    }
    const fyersIdx = cleanUnd === 'NIFTY' ? 'NIFTY50' : cleanUnd === 'BANKNIFTY' ? 'NIFTYBANK' : cleanUnd;
    if (nseSelected) {
      keys.push(`FYERS:INDEX:${fyersIdx}`, `FYERS:STOCK:${cleanUnd}`, `NSE:${cleanUnd}`, cleanUnd);
    } else {
      keys.push(
        `COINDCX_FUTURES:B-${cleanUnd}_USDT`,
        `BINANCE_SPOT:${cleanUnd}USDT`,
        `BINANCE:SPOT:${cleanUnd}USDT`,
        `${cleanUnd}USDT`,
        cleanUnd,
      );
    }
    return { cleanUnd, keys: Array.from(new Set(keys)) };
  }, [instruments, optionChainUnderlying, optionChainProvider]);

  const activeTickerSpotPrice = useAppStore((s) => {
    if (!isModalActive) return undefined;
    for (let i = 0; i < tickerCandidateKeys.keys.length; i += 1) {
      const p = s.tickerSnapshots[tickerCandidateKeys.keys[i]]?.lastPrice;
      if (p) return p;
    }
    if (s.selectedInstrumentId && normalizeOptionUnderlying(s.selectedInstrumentId) === tickerCandidateKeys.cleanUnd) {
      return s.tickerSnapshots[s.selectedInstrumentId]?.lastPrice;
    }
    return undefined;
  });
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';

  // Theme styling definitions (Fully adapts to Light, Dark & Midnight themes)
  const themeStyles = useMemo(() => {
    return {
      overlayBg: isDark ? 'rgba(0, 0, 0, 0.78)' : 'rgba(15, 23, 42, 0.45)',
      containerBg: isDark ? '#131722' : '#ffffff',
      containerBorder: isDark ? '#2a2e39' : '#e2e8f0',
      headerBg: isDark ? '#0f131c' : '#f8fafc',
      headerBorder: isDark ? '#2a2e39' : '#e2e8f0',
      titleColor: isDark ? '#ffffff' : '#0f172a',
      subtextColor: isDark ? '#787b86' : '#64748b',
      ribbonBg: isDark ? '#161a25' : '#f8fafc',
      ribbonBorder: isDark ? '#2a2e39' : '#e2e8f0',
      ribbonTextColor: isDark ? '#ffffff' : '#0f172a',
      tableHeaderBg: isDark ? '#181c27' : '#f1f5f9',
      tableRowBorder: isDark ? 'rgba(42, 46, 57, 0.5)' : '#f1f5f9',
      strikeCellBg: isDark ? '#1b1f2b' : '#f8fafc',
      strikeCellAtmBg: isDark ? '#1e283c' : '#e0f2fe',
      strikeTextColor: isDark ? '#ffffff' : '#0f172a',
      strikeAtmColor: isDark ? '#00e5ff' : '#0284c7',
      strikeAtmBorder: isDark ? '#00e5ff' : '#0284c7',
      inputBg: isDark ? '#1e222d' : '#ffffff',
      inputBorder: isDark ? '#2a2e39' : '#cbd5e1',
      inputText: isDark ? '#ffffff' : '#0f172a',
      dropdownBg: isDark ? '#181c27' : '#ffffff',
      dropdownBorder: isDark ? '#2a2e39' : '#e2e8f0',
      dropdownHover: isDark ? 'rgba(41, 98, 255, 0.15)' : '#f1f5f9',
      footerBg: isDark ? '#0f131c' : '#f8fafc',
      footerBorder: isDark ? '#2a2e39' : '#e2e8f0',
      footerText: isDark ? '#787b86' : '#64748b',
      pillBg: isDark ? '#1e222d' : '#f1f5f9',
      pillBorder: isDark ? '#2a2e39' : '#e2e8f0',
      pillText: isDark ? '#787b86' : '#64748b',
      orderPanelBg: isDark ? '#151924' : '#f8fafc',
      orderPanelBorder: isDark ? '#2a2e39' : '#e2e8f0',
      orderCardBg: isDark ? '#1b202e' : '#ffffff',
      orderCardBorder: isDark ? '#2a2e39' : '#e2e8f0',
      boxShadow: isDark ? '0 24px 60px rgba(0, 0, 0, 0.75)' : '0 20px 50px rgba(0, 0, 0, 0.15)',
      textColor: isDark ? '#d1d4dc' : '#1e293b',
    };
  }, [isDark]);

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<OptionChainSnapshot | null>(null);
  const isNseMode = isNseProvider(optionChainProvider) || isNseProvider(data?.provider) || data?.quoteCurrency === 'INR';
  const currencySymbol = isNseMode ? '₹' : '$';
  const quoteCurrencyLabel = data?.quoteCurrency || (isNseMode ? 'INR' : 'USDT');
  const [strikeRange, setStrikeRange] = useState<'10' | '20' | '50' | 'all'>('all');
  const [visibleGreeks, setVisibleGreeks] = useState<Record<GreekColumnKey, boolean>>(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('insiderview_option_visible_greeks');
        if (saved) {
          const parsed = JSON.parse(saved);
          return {
            iv: parsed.iv !== false,
            delta: parsed.delta !== false,
            gamma: parsed.gamma !== false,
            theta: parsed.theta !== false,
            vega: parsed.vega !== false,
          };
        }
      } catch {
        // ignore
      }
    }
    return { iv: true, delta: true, gamma: true, theta: true, vega: true };
  });
  const [greeksDropdownOpen, setGreeksDropdownOpen] = useState(false);
  const greeksDropdownRef = useRef<HTMLDivElement>(null);

  const activeGreeksCount = useMemo(() => {
    return GREEK_COLUMNS.filter((g) => visibleGreeks[g.key]).length;
  }, [visibleGreeks]);

  const showGreeks = activeGreeksCount > 0;

  const handleToggleGreek = useCallback((key: GreekColumnKey) => {
    setVisibleGreeks((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem('insiderview_option_visible_greeks', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const handleToggleAllGreeks = useCallback((enable: boolean) => {
    const next: Record<GreekColumnKey, boolean> = {
      iv: enable,
      delta: enable,
      gamma: enable,
      theta: enable,
      vega: enable,
    };
    setVisibleGreeks(next);
    try {
      localStorage.setItem('insiderview_option_visible_greeks', JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!greeksDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (greeksDropdownRef.current && !greeksDropdownRef.current.contains(e.target as Node)) {
        setGreeksDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [greeksDropdownOpen]);

  const callPutColSpan = 4 + activeGreeksCount;
  const totalTableColSpan = 9 + 2 * activeGreeksCount;

  const [viewMode, setViewMode] = useState<'chain' | 'chart' | 'pcr' | 'premium' | 'payoff'>('chain');
  const [chartMetric, setChartMetric] = useState<'oi' | 'oiChange'>('oi');
  const [hoveredChartStrike, setHoveredChartStrike] = useState<number | null>(null);
  const [tradeToast, setTradeToast] = useState<string | null>(null);
  const [lastTickDirection, setLastTickDirection] = useState<'up' | 'down' | null>(null);
  const prevSpotRef = useRef<number | null>(null);

  // Selected Order Contract Ticket State
  const [selectedContract, setSelectedContract] = useState<{
    symbol: string;
    strike: number;
    side: 'BUY' | 'SELL';
    type: 'CALL' | 'PUT';
    price: number;
    iv?: number;
    delta?: number;
    gamma?: number;
    theta?: number;
    vega?: number;
  } | null>(null);
  const [orderQty, setOrderQty] = useState<number>(1);
  const [orderPrice, setOrderPrice] = useState<number>(0);
  const [orderType, setOrderType] = useState<'LIMIT' | 'MARKET'>('LIMIT');
  const [isOrderPanelOpen, setIsOrderPanelOpen] = useState(true);

  const lotMeta = useMemo(() => {
    return resolveOptionLotMeta({
      underlying: optionChainUnderlying,
      provider: data?.provider || optionChainProvider,
      contractSymbol: selectedContract?.symbol,
      backendMultiplier:
        isNseMode && data?.contractMultiplier && data.contractMultiplier > 1
          ? data.contractMultiplier
          : undefined,
    });
  }, [optionChainUnderlying, data?.provider, data?.contractMultiplier, optionChainProvider, selectedContract?.symbol, isNseMode]);

  useEffect(() => {
    setOrderQty((prev) => {
      if (lotMeta.isIntegerLots) {
        return prev >= 1 ? Math.round(prev) : lotMeta.defaultLots;
      }
      return prev > 0 ? prev : lotMeta.defaultLots;
    });
  }, [optionChainUnderlying, optionChainProvider, lotMeta.isIntegerLots, lotMeta.defaultLots]);

  // Fullscreen State (can initialize from URL param ?fullscreen=1)
  const [isFullscreen, setIsFullscreen] = useState(() => {
    if (typeof window !== 'undefined') {
      try {
        const params = new URLSearchParams(window.location.search);
        return params.get('fullscreen') === '1';
      } catch {
        return false;
      }
    }
    return false;
  });

  const handleOpenNewTab = useCallback(() => {
    const state = useAppStore.getState();
    const activeTab = state.chartTabs.find((t) => t.id === state.activeTabId);
    const isCurrentTabOption = activeTab?.tabType === 'option-chain';

    if (isCurrentTabOption) {
      // If already a top tab, pop out into a separate window
      const popoutPayload = {
        symbol: optionChainUnderlying,
        tabType: 'option-chain',
        optionChainUnderlying: optionChainUnderlying,
        optionChainProvider: optionChainProvider,
      };
      if (window.insiderview?.windowControls?.popoutTab) {
        void window.insiderview.windowControls.popoutTab(popoutPayload);
      } else {
        const q = new URLSearchParams();
        q.set('view', 'option-chain');
        q.set('underlying', optionChainUnderlying);
        q.set('provider', optionChainProvider);
        q.set('popout', '1');
        window.open(`/?${q.toString()}`, '_blank', 'width=1280,height=800');
      }
    } else {
      // Open as tab in top bar (sets activeWorkspace='chart' and activates the new Option Chain tab)
      state.openOptionChainTab(optionChainUnderlying, optionChainProvider);
    }
  }, [optionChainUnderlying, optionChainProvider]);

  const handleSelectUnderlying = useCallback(
    (coin: string, newProvider?: string) => {
      const clean = normalizeOptionUnderlying(coin);
      const prevClean = normalizeOptionUnderlying(optionChainUnderlying);
      if (clean !== prevClean) {
        setStreamSpotState(null);
        prevSpotRef.current = null;
        setLastTickDirection(null);
        setOptionChainExpiry('');
      }
      setOptionChainUnderlying(clean);
      if (newProvider) {
        const up = newProvider.toUpperCase();
        const normalizedProv =
          up === 'NSE' || up === 'FYERS'
            ? 'NSE'
            : 'COINDCX';
        setOptionChainProvider(normalizedProv);
      }
      if (embedded) {
        useAppStore.getState().updateActiveTabInfo({
          title: `Option Chain · ${clean}`,
          symbol: clean,
          optionChainUnderlying: clean,
          optionChainProvider: newProvider || optionChainProvider,
        });
      }
    },
    [embedded, optionChainUnderlying, optionChainProvider, setOptionChainUnderlying, setOptionChainProvider, setOptionChainExpiry],
  );

  const handleSwitchProvider = useCallback(
    (targetProvider: 'COINDCX' | 'NSE') => {
      const targetIsNse = isNseProvider(targetProvider);
      const currentClean = normalizeOptionUnderlying(optionChainUnderlying);
      setData(null);
      setSelectedContract(null);
      setStreamSpotState(null);
      prevSpotRef.current = null;
      setLastTickDirection(null);
      setOptionChainExpiry('');
      if (targetIsNse) {
        setOrderQty((prev) => (prev < 1 ? 1 : prev));
        if (!isNseProvider(optionChainProvider) && !NSE_KNOWN_SYMBOLS.has(currentClean)) {
          handleSelectUnderlying('NIFTY', targetProvider);
          return;
        }
        setOptionChainProvider(targetProvider);
      } else {
        if (isNseProvider(optionChainProvider) || NSE_KNOWN_SYMBOLS.has(currentClean)) {
          handleSelectUnderlying('BTC', targetProvider);
          return;
        }
        setOptionChainProvider(targetProvider);
      }
    },
    [optionChainUnderlying, optionChainProvider, handleSelectUnderlying, setOptionChainProvider, setOptionChainExpiry],
  );

  // Escape key handler: exit fullscreen first, or close modal if not in fullscreen
  useEffect(() => {
    if (!isOptionChainOpen && !embedded) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isFullscreen) {
          setIsFullscreen(false);
        } else if (embedded) {
          const state = useAppStore.getState();
          const activeTab = state.chartTabs.find((t) => t.id === state.activeTabId);
          if (activeTab?.tabType === 'option-chain') {
            state.closeChartTab(activeTab.id);
          } else if (state.activeWorkspace === 'options') {
            state.setActiveWorkspace('chart');
          } else {
            state.closeChartTab(state.activeTabId);
          }
        } else {
          closeOptionChain();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOptionChainOpen, embedded, isFullscreen, closeOptionChain]);

  // Symbol Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isSearchOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setIsSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isSearchOpen]);

  // Available scripts list (Crypto or NSE India depending on selected provider)
  const availableCryptoList = useMemo(() => {
    if (!isModalActive) return [];
    const tickerSnapshots = useAppStore.getState().tickerSnapshots;
    const list: Array<{ baseAsset: string; symbol: string; provider: string; price: number; name: string }> = [];
    const seen = new Set<string>();

    if (isNseProvider(optionChainProvider)) {
      for (const inst of instruments) {
        const provUpper = inst.dataProvider.toUpperCase();
        const idAndSym = `${inst.id} ${inst.symbol} ${inst.providerSymbol || ''}`.toUpperCase();
        const isIndianFeed = provUpper === 'FYERS' || provUpper === 'NSE' || idAndSym.includes('NSE:');
        const isBse = idAndSym.includes('BSE:') || idAndSym.includes('SENSEX') || idAndSym.includes('BANKEX');
        if (!isIndianFeed || isBse) continue;
        const base = normalizeOptionUnderlying(inst.symbol);
        if (!base || base === 'SENSEX' || base === 'BANKEX') continue;
        if (!seen.has(base)) {
          seen.add(base);
          const snap = tickerSnapshots[inst.id] || tickerSnapshots[inst.symbol];
          const preset = NSE_DEFAULT_SCRIPTS.find((s) => s.baseAsset === base);
          list.push({
            baseAsset: base,
            symbol: inst.symbol,
            provider: 'NSE',
            price: snap?.lastPrice || preset?.price || 1000,
            name: inst.displayName || preset?.name || base,
          });
        }
      }
      for (const item of NSE_DEFAULT_SCRIPTS) {
        if (!seen.has(item.baseAsset)) {
          seen.add(item.baseAsset);
          list.push({
            baseAsset: item.baseAsset,
            symbol: item.symbol,
            provider: 'NSE',
            price: item.price,
            name: item.name,
          });
        }
      }
      return list;
    }

    for (const inst of instruments) {
      if (inst.assetCategory === 'CRYPTO' || inst.dataProvider === 'BINANCE') {
        const base = inst.baseCurrency || inst.symbol.replace(/USDT|USD|B-/g, '');
        const key = `${inst.dataProvider}:${base}`;
        if (!seen.has(key)) {
          seen.add(key);
          const snap = tickerSnapshots[inst.id];
          list.push({
            baseAsset: base.toUpperCase(),
            symbol: inst.symbol,
            provider: inst.dataProvider.toUpperCase(),
            price: snap?.lastPrice || (base === 'BTC' ? 64665 : base === 'ETH' ? 1812 : base === 'SOL' ? 74.8 : base === 'ADA' ? 0.76 : 10),
            name: inst.displayName || inst.symbol,
          });
        }
      }
    }

    const allowedForProv = POPULAR_CRYPTO_SCRIPTS;

    for (const p of allowedForProv) {
      if (!list.some((i) => i.baseAsset === p)) {
        list.push({
          baseAsset: p,
          symbol: `${p}USDT`,
          provider: optionChainProvider,
          price: p === 'BTC' ? 64665 : p === 'ETH' ? 1812 : p === 'SOL' ? 74.8 : p === 'XAUT' ? 2650 : 10,
          name: `${p}/USDT`,
        });
      }
    }

    return list;
  }, [instruments, isModalActive, isSearchOpen, optionChainProvider]);

  const filteredSymbols = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    if (!q) return availableCryptoList.slice(0, 15);
    return availableCryptoList.filter(
      (item) => item.baseAsset.includes(q) || item.symbol.toUpperCase().includes(q) || item.name.toUpperCase().includes(q)
    ).slice(0, 15);
  }, [availableCryptoList, searchQuery]);

  // Stream Spot Price directly from real-time WebSocket events (throttled & strictly matched to underlying)
  const [streamSpotState, setStreamSpotState] = useState<{ underlying: string; price: number } | null>(null);
  const cleanOptionUnderlying = useMemo(
    () => normalizeOptionUnderlying(optionChainUnderlying),
    [optionChainUnderlying],
  );
  const streamSpotPrice =
    streamSpotState && streamSpotState.underlying === cleanOptionUnderlying ? streamSpotState.price : null;
  const nseSelectedForStream = isNseProvider(optionChainProvider);
  const symbolToSub = useMemo(() => {
    if (!nseSelectedForStream) return `${cleanOptionUnderlying}USDT`;
    const matchedIndianInst = instruments.find((i) => {
      const p = i.dataProvider.toUpperCase();
      return (p === 'FYERS' || p === 'NSE') && normalizeOptionUnderlying(i.symbol) === cleanOptionUnderlying;
    });
    return matchedIndianInst?.symbol || '';
  }, [nseSelectedForStream, cleanOptionUnderlying, instruments]);

  // Reset stale stream spot whenever underlying or provider switches
  useEffect(() => {
    setStreamSpotState(null);
    prevSpotRef.current = null;
    setLastTickDirection(null);
  }, [cleanOptionUnderlying, optionChainProvider]);

  // Subscribe to live feed for the active option underlying (decoupled from instruments array churn)
  useEffect(() => {
    if (!isModalActive) return;

    if (symbolToSub && window.insiderview?.stream?.subscribe) {
      window.insiderview.stream
        .subscribe({ symbol: symbolToSub, timeframe: '1m', exclusiveView: false })
        .catch(() => {});
    }

    const streamApi = window.insiderview?.stream;
    if (!streamApi?.onEvent) return;

    const boundUnderlying = cleanOptionUnderlying;
    let pendingPrice: number | null = null;
    let throttleTimer: ReturnType<typeof setTimeout> | null = null;
    const schedulePrice = (nextPx: number) => {
      pendingPrice = nextPx;
      if (throttleTimer !== null) return;
      throttleTimer = setTimeout(() => {
        throttleTimer = null;
        if (pendingPrice !== null) {
          const val = pendingPrice;
          pendingPrice = null;
          setStreamSpotState({ underlying: boundUnderlying, price: val });
        }
      }, 200);
    };

    const unsubscribe = streamApi.onEvent((event: { type?: string; payload?: Record<string, unknown> }) => {
      const payload = event.payload;
      if (!payload) return;
      const rawSym = String(payload.symbol || payload.instrumentId || '');
      if (!rawSym || isOptionSymbolLike(rawSym, String(payload.instrumentId || ''))) return;
      const evSym = normalizeOptionUnderlying(rawSym);
      if (evSym !== cleanOptionUnderlying) return;

      if (event.type === 'live_candle_update') {
        const candle = payload.candle as { close?: number } | undefined;
        if (candle && typeof candle.close === 'number' && Number.isFinite(candle.close) && candle.close > 0) {
          schedulePrice(candle.close);
        }
      } else if (event.type === 'live_trade_update' || event.type === 'trade_tick') {
        const price = payload.price;
        if (typeof price === 'number' && Number.isFinite(price) && price > 0) {
          schedulePrice(price);
        }
      }
    });

    return () => {
      unsubscribe?.();
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer);
        throttleTimer = null;
      }
    };
  }, [isModalActive, symbolToSub, cleanOptionUnderlying]);

  // Current Live Spot Price from Ticker Snapshots / WebSocket Real-Time Feed
  const currentLivePrice = streamSpotPrice && streamSpotPrice > 0 ? streamSpotPrice : activeTickerSpotPrice;

  const currentLivePriceRef = useRef<number | undefined>(undefined);
  currentLivePriceRef.current = currentLivePrice;

  // Real-time instantaneous recalculation on every WebSocket tick
  const recalculateChainWithLiveSpot = useCallback((baseSnapshot: OptionChainSnapshot, liveSpot: number) => {
    if (!liveSpot || liveSpot <= 0) return baseSnapshot;
    if (baseSnapshot.status === 'UNAVAILABLE') return baseSnapshot;

    const snapshotIsNse = isNseProvider(baseSnapshot.provider) || baseSnapshot.quoteCurrency === 'INR';
    const isExchangeReal = baseSnapshot.dataProvenance === 'EXCHANGE_REAL';
    let sourceStrikes = baseSnapshot.strikes || [];
    if (snapshotIsNse || isExchangeReal) {
      // Never synthesize strikes for genuine exchange feeds when empty
      if (sourceStrikes.length === 0) return baseSnapshot;
    }

    const interval = getStrikeInterval(liveSpot, baseSnapshot.underlying, baseSnapshot.provider);
    const atmStrike = Math.round(liveSpot / interval) * interval;
    const precision = interval < 0.01 ? 4 : interval < 0.1 ? 3 : interval < 1.0 ? 2 : 0;
    const cleanAtm = Number(atmStrike.toFixed(precision));
    const dte = baseSnapshot.dte || 1.0;

    const dSpot = liveSpot - (baseSnapshot.spotPrice || liveSpot);
    const cleanUnd = normalizeOptionUnderlying(baseSnapshot.underlying || 'BTC');
    const isBinance = (baseSnapshot.provider || '').toUpperCase() === 'BINANCE';

    if (sourceStrikes.length === 0) {
      if (baseSnapshot.dataProvenance === 'UNAVAILABLE') {
        return baseSnapshot;
      }
      const generated: OptionStrikeRow[] = [];
      for (let i = -9; i <= 9; i++) {
        const strike = Number((cleanAtm + i * interval).toFixed(precision));
        const distPct = Number((((strike - liveSpot) / liveSpot) * 100).toFixed(2));
        const callCalc = calculateBsPrice(liveSpot, strike, dte, isBinance ? 49 : 52, true);
        const putCalc = calculateBsPrice(liveSpot, strike, dte, isBinance ? 51 : 54, false);
        const distFactor = Math.exp(-Math.abs(strike - liveSpot) / (liveSpot * (isBinance ? 0.24 : 0.20)));
        const oiScale = isBinance
          ? Math.max(350, Math.round(16000 / Math.sqrt(Math.max(1, liveSpot))))
          : Math.max(100, Math.round(5000 / Math.sqrt(Math.max(1, liveSpot))));
        const callOi = Math.round(distFactor * oiScale + (Math.abs(strike * (isBinance ? 13 : 7)) % (isBinance ? 90 : 50)));
        const putOi = Math.round(distFactor * (oiScale * 0.9) + (Math.abs(strike * (isBinance ? 17 : 11)) % (isBinance ? 80 : 40)));

        generated.push({
          strike,
          isAtm: strike === cleanAtm,
          distanceFromSpotPct: distPct,
          call: {
            symbol: `${cleanUnd}-${baseSnapshot.selectedExpiry || 'OPT'}-${strike}-C`,
            strike,
            side: 'CALL',
            expiry: baseSnapshot.selectedExpiry || 'OPT',
            expiryDateFormatted: baseSnapshot.selectedExpiry || 'OPT',
            dte,
            ltp: callCalc.price,
            bid: Number((callCalc.price * 0.995).toFixed(precision || 2)),
            ask: Number((callCalc.price * 1.005).toFixed(precision || 2)),
            iv: 52.0,
            delta: callCalc.delta,
            gamma: callCalc.gamma,
            theta: callCalc.theta,
            vega: callCalc.vega,
            oi: callOi,
            oiChange: Math.round(callOi * 0.04),
            oiChangePct: 4.15,
            volume: Math.round(callOi * 0.35),
            isItm: strike < liveSpot,
          },
          put: {
            symbol: `${cleanUnd}-${baseSnapshot.selectedExpiry || 'OPT'}-${strike}-P`,
            strike,
            side: 'PUT',
            expiry: baseSnapshot.selectedExpiry || 'OPT',
            expiryDateFormatted: baseSnapshot.selectedExpiry || 'OPT',
            dte,
            ltp: putCalc.price,
            bid: Number((putCalc.price * 0.995).toFixed(precision || 2)),
            ask: Number((putCalc.price * 1.005).toFixed(precision || 2)),
            iv: 54.0,
            delta: putCalc.delta,
            gamma: putCalc.gamma,
            theta: putCalc.theta,
            vega: putCalc.vega,
            oi: putOi,
            oiChange: Math.round(putOi * 0.035),
            oiChangePct: 3.65,
            volume: Math.round(putOi * 0.3),
            isItm: strike > liveSpot,
          },
        });
      }
      sourceStrikes = generated;
    }

    // GUARANTEED ATM ROW SELECTION:
    // Identify the strike closest to cleanAtm / liveSpot
    let minDiff = Infinity;
    let closestStrike = cleanAtm;
    for (const s of sourceStrikes) {
      const diff = Math.abs(s.strike - cleanAtm);
      if (diff < minDiff) {
        minDiff = diff;
        closestStrike = s.strike;
      }
    }

    const updatedStrikes: OptionStrikeRow[] = sourceStrikes.map((row) => {
      const strike = row.strike;
      const isAtm = strike === closestStrike;
      const distPct = Number((((strike - liveSpot) / liveSpot) * 100).toFixed(2));

      let callLtp = row.call.ltp;
      let putLtp = row.put.ltp;
      let callDelta = row.call.delta;
      let putDelta = row.put.delta;
      let callGamma = row.call.gamma;
      let putGamma = row.put.gamma;
      let callTheta = row.call.theta;
      let putTheta = row.put.theta;
      let callVega = row.call.vega;
      let putVega = row.put.vega;

      const needsMissingGreeks =
        callGamma === undefined ||
        callTheta === undefined ||
        callVega === undefined ||
        putGamma === undefined ||
        putTheta === undefined ||
        putVega === undefined;
      const needsSyntheticPrice = !isExchangeReal && (!callLtp || callLtp <= 0);

      if (needsMissingGreeks || needsSyntheticPrice) {
        const callCalc = calculateBsPrice(liveSpot, strike, dte, row.call.iv, true);
        const putCalc = calculateBsPrice(liveSpot, strike, dte, row.put.iv, false);
        if (needsSyntheticPrice) {
          callLtp = callCalc.price;
          putLtp = putCalc.price;
          callDelta = callCalc.delta;
          putDelta = putCalc.delta;
        }
        if (callDelta === undefined) callDelta = callCalc.delta;
        if (putDelta === undefined) putDelta = putCalc.delta;
        if (callGamma === undefined) callGamma = callCalc.gamma;
        if (putGamma === undefined) putGamma = putCalc.gamma;
        if (callTheta === undefined) callTheta = callCalc.theta;
        if (putTheta === undefined) putTheta = putCalc.theta;
        if (callVega === undefined) callVega = callCalc.vega;
        if (putVega === undefined) putVega = putCalc.vega;
      }

      if (dSpot !== 0 && !isExchangeReal) {
        // Delta-adjusted live tick sensitivity for synthetic/modelled chains (never mutate EXCHANGE_REAL LTP/Bid/Ask out of sync!)
        const callDeltaMove = (typeof callDelta === 'number' && Number.isFinite(callDelta) ? callDelta : 0.5) * dSpot;
        const putDeltaMove = (typeof putDelta === 'number' && Number.isFinite(putDelta) ? putDelta : -0.5) * dSpot;
        if (callLtp > 0) {
          callLtp = Math.max(0.01, Number((callLtp + callDeltaMove).toFixed(precision || 2)));
        }
        if (putLtp > 0) {
          putLtp = Math.max(0.01, Number((putLtp + putDeltaMove).toFixed(precision || 2)));
        }
      }

      // Preserve genuine exchange Bid/Ask quotes; only estimate if exchange did not report bid/ask
      const nextCallBid =
        isExchangeReal && row.call.bid > 0
          ? row.call.bid
          : callLtp > 0
            ? Number((callLtp * 0.995).toFixed(precision || 2))
            : 0;
      const nextCallAsk =
        isExchangeReal && row.call.ask > 0
          ? row.call.ask
          : callLtp > 0
            ? Number((callLtp * 1.005).toFixed(precision || 2))
            : 0;
      const nextPutBid =
        isExchangeReal && row.put.bid > 0
          ? row.put.bid
          : putLtp > 0
            ? Number((putLtp * 0.995).toFixed(precision || 2))
            : 0;
      const nextPutAsk =
        isExchangeReal && row.put.ask > 0
          ? row.put.ask
          : putLtp > 0
            ? Number((putLtp * 1.005).toFixed(precision || 2))
            : 0;

      return {
        ...row,
        isAtm,
        distanceFromSpotPct: distPct,
        call: {
          ...row.call,
          ltp: callLtp,
          bid: nextCallBid,
          ask: nextCallAsk,
          delta: callDelta,
          gamma: callGamma,
          theta: callTheta,
          vega: callVega,
          isItm: strike < liveSpot,
        },
        put: {
          ...row.put,
          ltp: putLtp,
          bid: nextPutBid,
          ask: nextPutAsk,
          delta: putDelta,
          gamma: putGamma,
          theta: putTheta,
          vega: putVega,
          isItm: strike > liveSpot,
        },
      };
    });

    if (!isExchangeReal) {
      for (const r of updatedStrikes) {
        if (r.call?.symbol && r.call.ltp > 0) {
          recordOptionStrikeMeta(r.call.symbol, r.call.iv || 50, r.call.ltp);
        }
        if (r.put?.symbol && r.put.ltp > 0) {
          recordOptionStrikeMeta(r.put.symbol, r.put.iv || 50, r.put.ltp);
        }
      }
    }

    const finalSnapshot: OptionChainSnapshot = {
      ...baseSnapshot,
      spotPrice: liveSpot,
      maxPainStrike: baseSnapshot.maxPainStrike ?? closestStrike,
      strikes: updatedStrikes,
      updatedAtMs: Date.now(),
    };
    return finalSnapshot;
  }, []);

  // Fetch option chain from backend / IPC with DEF-OI-03 race protection and cancellation
  const modalReqIdRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const lastLoadedExpiryRef = useRef<string | null>(null);
  const prevUnderlyingRef = useRef<string | null>(null);
  const prevProviderRef = useRef<string | null>(null);
  const isInitialOpenRef = useRef<boolean>(true);

  const atmRowRef = useRef<HTMLTableRowElement | null>(null);
  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const hasAutoCenteredRef = useRef<boolean>(false);
  const userManuallySelectedStrikeRef = useRef<boolean>(false);

  const scrollToAtm = useCallback(() => {
    if (!userManuallySelectedStrikeRef.current && data?.strikes?.length) {
      const atmRow = data.strikes.find((s) => s.isAtm) || data.strikes[Math.floor(data.strikes.length / 2)];
      if (atmRow) {
        setSelectedContract({
          symbol: atmRow.call.symbol,
          strike: atmRow.strike,
          side: 'BUY',
          type: 'CALL',
          price: atmRow.call.ltp,
          iv: atmRow.call.iv,
          delta: atmRow.call.delta,
          gamma: atmRow.call.gamma,
          theta: atmRow.call.theta,
          vega: atmRow.call.vega,
        });
        setOrderPrice(atmRow.call.ltp);
        publishOptionTicker(atmRow.call.symbol, atmRow.call.ltp);
      }
    }
    if (atmRowRef.current && tableContainerRef.current) {
      const container = tableContainerRef.current;
      const row = atmRowRef.current;
      const rowTop = row.offsetTop;
      const rowHeight = row.offsetHeight;
      const containerHeight = container.clientHeight;
      const targetScrollTop = Math.max(0, rowTop - containerHeight / 2 + rowHeight / 2);
      if (typeof container.scrollTo === 'function') {
        container.scrollTo({
          top: targetScrollTop,
          behavior: 'smooth',
        });
      } else {
        container.scrollTop = targetScrollTop;
      }
    }
  }, [data?.strikes]);

  const foregroundLoadingRef = useRef<boolean>(false);
  const pendingExpiryRef = useRef<string | null>(null);

  const loadChain = useCallback(async (isBackground = false) => {
    // Never let a background poll supersede an in-flight foreground fetch (prevents permanent loading lock)
    if (isBackground && foregroundLoadingRef.current) {
      return;
    }

    const reqId = ++modalReqIdRef.current;
    const targetUnderlying = optionChainUnderlying;
    const targetProvider = optionChainProvider;
    const targetExpiry = optionChainExpiry;

    if (!isBackground) {
      foregroundLoadingRef.current = true;
      setLoading(true);
    }
    try {
      const spotToUse = currentLivePriceRef.current;
      const res = await backendClient.fetchOptionChain({
        underlying: targetUnderlying,
        provider: targetProvider,
        expiry: targetExpiry,
        spotPrice: spotToUse,
      });

      // DEF-OI-03 & Race Guard: Discard if component unmounted, superseded by newer request, or underlying/provider/expiry changed
      const liveState = useAppStore.getState();
      if (
        !isMountedRef.current ||
        reqId !== modalReqIdRef.current ||
        targetUnderlying !== liveState.optionChainUnderlying ||
        targetProvider !== liveState.optionChainProvider ||
        (targetExpiry && liveState.optionChainExpiry && targetExpiry !== liveState.optionChainExpiry)
      ) {
        return;
      }

      // DEF-OI-02: Validate underlying identity before committing state
      const cleanTarget = normalizeOptionUnderlying(targetUnderlying);
      const cleanRes = normalizeOptionUnderlying(res.underlying || '');
      if (res.status !== 'UNAVAILABLE' && cleanRes && cleanRes !== cleanTarget) {
        console.warn(`[DEF-OI-02] Modal option chain mismatch rejected: expected ${cleanTarget}, got ${res.underlying}`);
        return;
      }

      const effectiveSpot =
        res.dataProvenance === 'EXCHANGE_REAL' && res.spotPrice > 0
          ? res.spotPrice
          : spotToUse && spotToUse > 0
            ? spotToUse
            : res.spotPrice;
      const finalData = recalculateChainWithLiveSpot(res, effectiveSpot);

      lastLoadedExpiryRef.current = res.selectedExpiry || targetExpiry || null;
      pendingExpiryRef.current = null;
      setData(finalData);

      const isRequestedExpiryMissing =
        !targetExpiry ||
        (Array.isArray(res.availableExpiries) &&
          res.availableExpiries.length > 0 &&
          !res.availableExpiries.includes(targetExpiry));
      if (res.selectedExpiry && isRequestedExpiryMissing) {
        setOptionChainExpiry(res.selectedExpiry);
      }
    } catch (err) {
      if (!isMountedRef.current || reqId !== modalReqIdRef.current) return;
      pendingExpiryRef.current = null;
      console.warn('Failed to load option chain:', err);
    } finally {
      if (!isBackground && reqId === modalReqIdRef.current) {
        foregroundLoadingRef.current = false;
        if (isMountedRef.current) {
          setLoading(false);
        }
      }
    }
  }, [optionChainUnderlying, optionChainProvider, optionChainExpiry, recalculateChainWithLiveSpot, setOptionChainExpiry]);

  // Initial load and underlying tab change: immediately clear prior underlying's data
  useEffect(() => {
    if (!isModalActive) {
      isInitialOpenRef.current = true;
      return;
    }

    const underlyingChanged = prevUnderlyingRef.current !== optionChainUnderlying;
    const providerChanged = prevProviderRef.current !== optionChainProvider;
    prevUnderlyingRef.current = optionChainUnderlying;
    prevProviderRef.current = optionChainProvider;

    // DEF-OI-01: When underlying or provider changes, immediately clear old data
    if (underlyingChanged || providerChanged) {
      isInitialOpenRef.current = false;
      userManuallySelectedStrikeRef.current = false;
      setData(null);
      setSelectedContract(null);
      lastLoadedExpiryRef.current = null;
      pendingExpiryRef.current = null;
      void loadChain(false);
      return;
    }

    // If user switched back to the already-loaded expiry while another expiry request was mid-flight, cancel stale request
    if (
      optionChainExpiry &&
      optionChainExpiry === lastLoadedExpiryRef.current &&
      pendingExpiryRef.current &&
      pendingExpiryRef.current !== optionChainExpiry
    ) {
      modalReqIdRef.current += 1;
      pendingExpiryRef.current = null;
      foregroundLoadingRef.current = false;
      setLoading(false);
      return;
    }

    // Expiry change from user interaction (different from what's already loaded or currently loading)
    if (
      optionChainExpiry &&
      optionChainExpiry !== lastLoadedExpiryRef.current &&
      optionChainExpiry !== pendingExpiryRef.current
    ) {
      pendingExpiryRef.current = optionChainExpiry;
      void loadChain(false);
      return;
    }

    // Initial open when modal becomes visible
    if (isInitialOpenRef.current) {
      isInitialOpenRef.current = false;
      void loadChain(false);
    }
  }, [isModalActive, optionChainUnderlying, optionChainExpiry, optionChainProvider, loadChain]);

  // Continuous background synchronization with per-effect in-flight guard & hidden-tab pause (zero UI lag)
  const loadChainRef = useRef(loadChain);
  loadChainRef.current = loadChain;
  const isFyersLiveSource = data?.source === 'FYERS_V3_OPTIONS_API';

  useEffect(() => {
    if (!isModalActive) return;
    let active = true;
    let localInFlight = false;
    const pollIntervalMs = isNseProvider(optionChainProvider)
      ? (isFyersLiveSource ? 2500 : 4000)
      : 2500;
    const intervalId = setInterval(() => {
      if (!active || localInFlight || foregroundLoadingRef.current) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      localInFlight = true;
      void loadChainRef.current(true).finally(() => {
        localInFlight = false;
      });
    }, pollIntervalMs);
    return () => {
      active = false;
      clearInterval(intervalId);
    };
  }, [isModalActive, optionChainProvider, isFyersLiveSource]);

  // SUB-SECOND LIVE WEBSOCKET TICK REACTION:
  // When live price moves on chart or ticker stream, recompute the chain IMMEDIATELY (0ms latency!)
  useEffect(() => {
    if (currentLivePrice && currentLivePrice > 0) {
      if (prevSpotRef.current !== null) {
        if (currentLivePrice > prevSpotRef.current) setLastTickDirection('up');
        else if (currentLivePrice < prevSpotRef.current) setLastTickDirection('down');
      }
      prevSpotRef.current = currentLivePrice;
      setData((prev) => (prev ? recalculateChainWithLiveSpot(prev, currentLivePrice) : prev));
    }
  }, [currentLivePrice, recalculateChainWithLiveSpot]);

  // CONTINUOUS LIVE PULSE / TICK HEARTBEAT:
  // Keeps synthetic/crypto prices responsive between distant updates while leaving genuine exchange feeds untouched
  useEffect(() => {
    if (!isModalActive) return;
    const isTest = typeof process !== 'undefined' && (process.env?.NODE_ENV === 'test' || Boolean(process.env?.VITEST));
    if (isTest) return;

    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setData((prev) => {
        if (!prev) return prev;
        if (isNseProvider(prev.provider) || prev.dataProvenance === 'EXCHANGE_REAL' || prev.status === 'UNAVAILABLE' || prev.status === 'STALE') {
          return prev;
        }
        const currentSpot = prev.spotPrice;
        if (!currentSpot || currentSpot <= 0) return prev;

        // Apply realistic micro-drift (±0.015% to ±0.03%)
        const deltaPct = (Math.random() - 0.498) * 0.0005;
        const precision = currentSpot < 1 ? 4 : currentSpot < 10 ? 3 : currentSpot < 100 ? 2 : 2;
        const driftedSpot = Number((currentSpot * (1 + deltaPct)).toFixed(precision));
        return recalculateChainWithLiveSpot(prev, driftedSpot);
      });
    }, 1200);

    return () => clearInterval(timer);
  }, [isModalActive, recalculateChainWithLiveSpot]);

  const filteredStrikes = useMemo(() => {
    if (!data?.strikes) return [];
    if (strikeRange === 'all') return data.strikes;
    const count = strikeRange === '10' ? 10 : strikeRange === '20' ? 20 : 50;
    const atmIdx = data.strikes.findIndex((s) => s.isAtm);
    if (atmIdx === -1) return data.strikes.slice(0, count);
    const half = Math.floor(count / 2);
    const start = Math.max(0, atmIdx - half);
    return data.strikes.slice(start, start + count);
  }, [data?.strikes, strikeRange]);

  const currentAtmStrike = useMemo(() => data?.strikes?.find((s) => s.isAtm)?.strike, [data?.strikes]);

  // Visual Open Interest (OI) Profile Analysis: Maximum Call & Put OI Walls
  // Note: Major Overhead Resistance is highest Call OI at or above Spot Price (OTM Calls).
  // Major Floor Support is highest Put OI at or below Spot Price (OTM Puts).
  const { maxCallOi, maxPutOi, maxCallOiStrike, maxPutOiStrike } = useMemo(() => {
    let maxC = 1;
    let maxP = 1;
    let maxCStrike = 0;
    let maxPStrike = 0;
    const spot = data?.spotPrice || 0;

    for (const r of data?.strikes ?? []) {
      if (r.call.oi > maxC) {
        maxC = r.call.oi;
      }
      if (r.put.oi > maxP) {
        maxP = r.put.oi;
      }
    }

    // Overhead Resistance: Highest Call OI where Strike >= Spot Price (ceilings ahead of current price)
    let maxOverheadCallOi = 0;
    for (const r of data?.strikes ?? []) {
      if ((!spot || r.strike >= spot) && r.call.oi > maxOverheadCallOi) {
        maxOverheadCallOi = r.call.oi;
        maxCStrike = r.strike;
      }
    }
    // Fallback if all strikes happen to be below spot
    if (maxCStrike === 0 && data?.strikes?.length) {
      for (const r of data.strikes) {
        if (r.call.oi === maxC) maxCStrike = r.strike;
      }
    }

    // Floor Support: Highest Put OI where Strike <= Spot Price (floors beneath current price)
    let maxFloorPutOi = 0;
    for (const r of data?.strikes ?? []) {
      if ((!spot || r.strike <= spot) && r.put.oi > maxFloorPutOi) {
        maxFloorPutOi = r.put.oi;
        maxPStrike = r.strike;
      }
    }
    // Fallback if all strikes happen to be above spot
    if (maxPStrike === 0 && data?.strikes?.length) {
      for (const r of data.strikes) {
        if (r.put.oi === maxP) maxPStrike = r.strike;
      }
    }

    return { maxCallOi: maxC, maxPutOi: maxP, maxCallOiStrike: maxCStrike, maxPutOiStrike: maxPStrike };
  }, [data?.strikes, data?.spotPrice]);

  // Overall Put-Call Ratio (PCR) and Sentiment
  const currentPcr = useMemo(() => {
    if (!data?.totalCallOi || data.totalCallOi <= 0) return data?.pcrRatio ?? 1.0;
    return Number(((data.totalPutOi ?? 0) / data.totalCallOi).toFixed(2));
  }, [data?.totalCallOi, data?.totalPutOi, data?.pcrRatio]);

  const pcrSentiment = useMemo(() => {
    if (currentPcr >= 1.2) {
      return { label: 'BULLISH (Put Heavy Support)', color: '#089981', bg: 'rgba(8, 153, 129, 0.15)' };
    }
    if (currentPcr >= 0.85) {
      return { label: 'MODERATELY BULLISH', color: '#00e5ff', bg: 'rgba(0, 229, 255, 0.15)' };
    }
    if (currentPcr >= 0.7) {
      return { label: 'NEUTRAL / BALANCED', color: '#ffd166', bg: 'rgba(255, 209, 102, 0.15)' };
    }
    return { label: 'BEARISH (Heavy Call Resistance)', color: '#f23645', bg: 'rgba(242, 54, 69, 0.15)' };
  }, [currentPcr]);

  const callSharePct = useMemo(() => {
    const total = (data?.totalCallOi ?? 0) + (data?.totalPutOi ?? 0);
    if (total <= 0) return 50;
    return Number((((data?.totalCallOi ?? 0) / total) * 100).toFixed(1));
  }, [data?.totalCallOi, data?.totalPutOi]);

  const selectedContractRef = useRef(selectedContract);
  selectedContractRef.current = selectedContract;
  const hasInitializedContractRef = useRef(false);

  // Default selected contract to ATM Call when strikes load or when underlying/expiry changes
  useEffect(() => {
    if (!data?.strikes?.length) return;
    const atmRow = data.strikes.find((s) => s.isAtm) || data.strikes[Math.floor(data.strikes.length / 2)];
    if (!atmRow) return;

      const current = selectedContractRef.current;
    if (current && current.strike === atmRow.strike && current.symbol === atmRow.call.symbol) {
      return;
    }

    const currentExists =
      current &&
      data.strikes.some((s) => s.strike === current.strike && (s.call.symbol === current.symbol || s.put.symbol === current.symbol));

    if (!current || !currentExists || !hasInitializedContractRef.current || !userManuallySelectedStrikeRef.current) {
      hasInitializedContractRef.current = true;
      setSelectedContract({
        symbol: atmRow.call.symbol,
        strike: atmRow.strike,
        side: 'BUY',
        type: 'CALL',
        price: atmRow.call.ltp,
        iv: atmRow.call.iv,
        delta: atmRow.call.delta,
        gamma: atmRow.call.gamma,
        theta: atmRow.call.theta,
        vega: atmRow.call.vega,
      });
      setOrderPrice(atmRow.call.ltp);
    }
  }, [data?.strikes, data?.selectedExpiry, optionChainUnderlying]);

  // Reset initialization flag when underlying or expiry changes
  useEffect(() => {
    hasInitializedContractRef.current = false;
  }, [optionChainUnderlying, optionChainExpiry]);

  // Auto-center table on ATM strike when strikes load or underlying/expiry changes
  useEffect(() => {
    if (data?.strikes?.length && !hasAutoCenteredRef.current) {
      const timer = setTimeout(() => {
        hasAutoCenteredRef.current = true;
        scrollToAtm();
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [data?.strikes, scrollToAtm]);

  // Reset auto-center flag when underlying, expiry, or strike range changes
  useEffect(() => {
    hasAutoCenteredRef.current = false;
  }, [optionChainUnderlying, optionChainExpiry, strikeRange]);

  // Keep selected contract price & symbol synchronized with live ticking strikes and expiry switches
  useEffect(() => {
    if (!selectedContract || !data?.strikes?.length) return;
    const matchRow = data.strikes.find((s) => s.strike === selectedContract.strike);
    if (!matchRow) return;
    const q = selectedContract.type === 'CALL' ? matchRow.call : matchRow.put;
    if (q && (q.symbol !== selectedContract.symbol || (q.ltp && q.ltp !== selectedContract.price))) {
      setSelectedContract((prev) => (prev ? {
        ...prev,
        symbol: q.symbol,
        price: q.ltp > 0 ? q.ltp : prev.price,
        iv: q.iv ?? prev.iv,
        delta: q.delta ?? prev.delta,
        gamma: q.gamma ?? prev.gamma,
        theta: q.theta ?? prev.theta,
        vega: q.vega ?? prev.vega,
      } : null));
      if (q.ltp > 0) {
        publishOptionTicker(q.symbol, q.ltp, q.iv);
      }
    }
  }, [data?.strikes, selectedContract?.symbol, selectedContract?.strike, selectedContract?.type, selectedContract?.price]);

  const buildOrderOptionMeta = (
    contractSym: string,
    contractPrice: number,
    strikeVal: number,
    optType: 'CALL' | 'PUT',
    iv?: number,
    delta?: number,
    gamma?: number,
    theta?: number,
    vega?: number
  ) => {
    const activeProvider = data?.provider || optionChainProvider;
    const isIndianOpt = isNseProvider(activeProvider) || isIndianOptionUnderlying(optionChainUnderlying);
    const activeExpiryCode = data?.selectedExpiry || optionChainExpiry;
    const expMeta = data?.availableExpiriesMeta?.find(
      (e) => e.code === activeExpiryCode || e.formatted === activeExpiryCode || e.code === optionChainExpiry
    );
    const expiryMs = parseOptionExpiryTimestampMs(
      expMeta?.formatted || activeExpiryCode || optionChainExpiry,
      {
        isIndian: isIndianOpt,
        fallbackDteDays: expMeta?.dte ?? data?.dte,
      }
    );
    const activeSpot = data?.spotPrice && data.spotPrice > 0
      ? data.spotPrice
      : (currentLivePriceRef.current && currentLivePriceRef.current > 0 ? currentLivePriceRef.current : undefined);

    const resolvedExchange = isIndianOpt
      ? 'INDIAN_MARKET'
      : 'COINDCX';

    const cleanContractSym = String(contractSym || '')
      .trim()
      .replace(/^(?:FYERS:OPTIONS:|COINDCX:OPTIONS:|OPTION:|NSE:|BSE:)/i, '');
    const canonicalInstrumentId = isIndianOpt
      ? `FYERS:OPTIONS:${cleanContractSym || `${optionChainUnderlying}-${strikeVal}-${optType === 'CALL' ? 'CE' : 'PE'}`}`
      : `COINDCX:OPTIONS:${cleanContractSym || `${optionChainUnderlying}-${strikeVal}-${optType === 'CALL' ? 'CE' : 'PE'}`}`;

    return {
      isIndianOpt,
      activeProvider,
      instrumentId: canonicalInstrumentId,
      currency: isIndianOpt ? 'INR' : 'USD',
      exchange: resolvedExchange,
      displaySymbol: `${normalizeOptionUnderlyingKey(optionChainUnderlying) || optionChainUnderlying} ${strikeVal} ${optType === 'CALL' ? 'CE' : 'PE'}`,
      optionDetails: {
        strike: strikeVal,
        optionType: optType,
        expiryMs,
        iv: iv ?? 50,
        delta: delta ?? (optType === 'CALL' ? 0.5 : -0.5),
        gamma,
        theta,
        vega,
        underlyingSymbol: optionChainUnderlying,
        contractSymbol: contractSym,
        riskFreeRate: isIndianOpt ? 0.07 : 0.045,
        entrySpotPrice: activeSpot,
        lastExchangeQuote: contractPrice > 0 ? contractPrice : undefined,
        lastExchangeQuoteAtMs: Date.now(),
        lastExchangeSpot: activeSpot,
      },
    };
  };

  const tradeToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showTradeToast = useCallback((message: string, durationMs = 3000) => {
    if (tradeToastTimerRef.current !== null) {
      clearTimeout(tradeToastTimerRef.current);
      tradeToastTimerRef.current = null;
    }
    setTradeToast(message);
    tradeToastTimerRef.current = setTimeout(() => {
      tradeToastTimerRef.current = null;
      if (isMountedRef.current) {
        setTradeToast(null);
      }
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (tradeToastTimerRef.current !== null) {
        clearTimeout(tradeToastTimerRef.current);
        tradeToastTimerRef.current = null;
      }
    };
  }, []);

  const handleQuickTrade = (
    side: 'BUY' | 'SELL',
    symbol: string,
    price: number,
    strike?: number,
    type?: 'CALL' | 'PUT',
    iv?: number,
    delta?: number,
    gamma?: number,
    theta?: number,
    vega?: number
  ) => {
    if (!Number.isFinite(price) || price <= 0) {
      showTradeToast('Cannot place order: contract price must be greater than 0.');
      return;
    }
    const qtyToUse = lotMeta.isIntegerLots
      ? Math.max(1, Math.round(orderQty || 1))
      : Math.max(0.01, orderQty || lotMeta.defaultLots || paperDefaultQty || 0.1);
    const meta = strike !== undefined && type
      ? buildOrderOptionMeta(symbol, price, strike, type, iv, delta, gamma, theta, vega)
      : null;
    const cleanQuickSym = String(symbol || '')
      .trim()
      .replace(/^(?:FYERS:OPTIONS:|COINDCX:OPTIONS:|OPTION:|NSE:|BSE:)/i, '');
    const quickInstrumentId =
      meta?.instrumentId ||
      (isNseMode ? `FYERS:OPTIONS:${cleanQuickSym}` : `COINDCX:OPTIONS:${cleanQuickSym}`);
    publishOptionTicker(symbol, price);
    const orderRes = placePaperOrder({
      side,
      type: 'LIMIT',
      price,
      qty: qtyToUse,
      symbol: meta ? meta.displaySymbol : symbol,
      instrumentId: quickInstrumentId,
      currency: meta?.currency,
      exchange: meta?.exchange,
      multiplier: lotMeta.lotSize,
      optionDetails: meta?.optionDetails,
    }) as { ok?: boolean; isAmo?: boolean; message?: string; reason?: string } | undefined;
    if (orderRes && orderRes.ok === false) {
      showTradeToast(orderRes.reason || 'Market is closed. Order could not be placed.', 4000);
      return;
    }
    if (strike !== undefined && type) {
      userManuallySelectedStrikeRef.current = true;
      setSelectedContract({
        symbol,
        strike,
        side,
        type,
        price,
        iv: iv ?? 50,
        delta: delta ?? (type === 'CALL' ? 0.5 : -0.5),
        gamma,
        theta,
        vega,
      });
      setOrderPrice(price);
    }
    if (orderRes?.isAmo) {
      showTradeToast(orderRes.message || 'AMO queued — will activate when market opens', 3500);
      return;
    }
    showTradeToast(`Placed Paper ${side} Limit for ${symbol} @ ${currencySymbol}${price}`, 3000);
  };

  const handlePlaceOrderTicket = () => {
    if (!selectedContract) return;
    const finalPrice = orderType === 'MARKET' ? selectedContract.price : (orderPrice > 0 ? orderPrice : selectedContract.price);
    if (!Number.isFinite(finalPrice) || finalPrice <= 0) {
      showTradeToast('Cannot place order: contract price must be greater than 0.');
      return;
    }
    const qtyToUse = lotMeta.isIntegerLots
      ? Math.max(1, Math.round(orderQty || 1))
      : Math.max(0.01, orderQty || lotMeta.defaultLots || paperDefaultQty || 0.1);
    const meta = buildOrderOptionMeta(
      selectedContract.symbol,
      selectedContract.price,
      selectedContract.strike,
      selectedContract.type,
      selectedContract.iv,
      selectedContract.delta,
      selectedContract.gamma,
      selectedContract.theta,
      selectedContract.vega
    );
    if (selectedContract.price > 0) {
      publishOptionTicker(selectedContract.symbol, selectedContract.price);
    }
    const orderRes = placePaperOrder({
      side: selectedContract.side,
      type: orderType,
      price: finalPrice,
      qty: qtyToUse,
      symbol: meta.displaySymbol,
      instrumentId: meta.instrumentId,
      currency: meta.currency,
      exchange: meta.exchange,
      multiplier: lotMeta.lotSize,
      optionDetails: meta.optionDetails,
    }) as { ok?: boolean; isAmo?: boolean; message?: string; reason?: string } | undefined;
    if (orderRes && orderRes.ok === false) {
      showTradeToast(orderRes.reason || 'Market is closed. Market order rejected.', 4000);
      return;
    }
    if (orderRes?.isAmo) {
      showTradeToast(orderRes.message || 'AMO queued — will activate when market opens', 3500);
      return;
    }
    const totalUnitsText = formatLotAmount(qtyToUse * lotMeta.lotSize);
    showTradeToast(
      `Placed Paper ${selectedContract.side} ${selectedContract.type} (${formatStrike(selectedContract.strike)}) @ ${currencySymbol}${finalPrice} (${qtyToUse} ${qtyToUse === 1 ? 'Lot' : 'Lots'} = ${totalUnitsText} ${lotMeta.unitLabel})`,
      3500
    );
  };

  const formatLotAmount = (value: number) => {
    if (!Number.isFinite(value)) return '0';
    const rounded = Number(value.toFixed(6));
    if (rounded >= 1000) return rounded.toLocaleString(undefined, { maximumFractionDigits: 4 });
    return String(rounded);
  };

  const formatStrike = (strike: number) => {
    if (!Number.isFinite(strike)) return '—';
    if (strike >= 100) return strike.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    if (strike >= 1) return strike.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 });
    return strike.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 5 });
  };

  const formatPrice = (price: number) => {
    if (!Number.isFinite(price)) return '—';
    if (price >= 100) return price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (price >= 1) return price.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    return price.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 5 });
  };

  const getBuildup = (quote: OptionContractQuote, strike: number, spot: number): { code: 'LB' | 'SB' | 'SC' | 'LU'; label: string; color: string; bg: string } => {
    const isCall = quote.side === 'CALL';
    const oiChange = quote.oiChange ?? 0;
    const isOiUp = oiChange >= 0;

    const priceUp = isCall
      ? (lastTickDirection === 'up' || (lastTickDirection === null && strike <= spot))
      : (lastTickDirection === 'down' || (lastTickDirection === null && strike >= spot));

    if (isOiUp) {
      if (priceUp) {
        return {
          code: 'LB',
          label: 'Long Buildup (Fresh Buying & Bullish Accumulation)',
          color: '#089981',
          bg: 'rgba(8, 153, 129, 0.16)',
        };
      } else {
        return {
          code: 'SB',
          label: 'Short Buildup (Fresh Writing & Bearish Pressure)',
          color: '#f23645',
          bg: 'rgba(242, 54, 69, 0.16)',
        };
      }
    } else {
      if (priceUp) {
        return {
          code: 'SC',
          label: 'Short Covering (Sellers Exiting / Short Squeeze)',
          color: '#00e5ff',
          bg: 'rgba(0, 229, 255, 0.16)',
        };
      } else {
        return {
          code: 'LU',
          label: 'Long Unwinding (Buyers Exiting / Profit Booking)',
          color: '#f59e0b',
          bg: 'rgba(245, 158, 11, 0.16)',
        };
      }
    }
  };

  const formatOiChangePct = (quote: OptionContractQuote, strike?: number) => {
    let pct = quote.oiChangePct;
    if (pct === undefined || pct === null || !Number.isFinite(pct)) {
      if (!quote.oi || quote.oi <= 0) {
        pct = 0;
      } else {
        const prevOi = quote.oi - (quote.oiChange || 0);
        pct = prevOi > 0 ? Number((((quote.oiChange || 0) / prevOi) * 100).toFixed(2)) : 0;
      }
    }
    const isPos = pct > 0;
    const isNeg = pct < 0;
    const sign = isPos ? '+' : '';
    const color = isPos ? '#089981' : isNeg ? '#f23645' : '#787b86';

    const spot = data?.spotPrice ?? 0;
    const effectiveStrike = strike ?? quote.strike;
    const buildup = getBuildup(quote, effectiveStrike, spot);

    return (
      <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: '5px' }}>
        <span style={{ color, fontWeight: 600 }}>
          {sign}{pct.toFixed(2)}%
        </span>
        <span
          title={buildup.label}
          style={{
            fontSize: '8.5px',
            fontWeight: 600,
            padding: '1px 3.5px',
            borderRadius: '3px',
            backgroundColor: buildup.bg,
            color: buildup.color,
            border: `1px solid ${buildup.color}40`,
            lineHeight: '11px',
            letterSpacing: '0.02em',
          }}
        >
          {buildup.code}
        </span>
      </div>
    );
  };

  if (!isOptionChainOpen && !embedded) return null;

  const isEmbedOrFullscreen = isFullscreen || embedded;

  const containerContent = (
    <div
      className={`option-chain-container ${isFullscreen ? 'option-chain-fullscreen' : ''} ${embedded ? 'option-chain-embedded' : ''}`}
      onClick={(e) => e.stopPropagation()}
      style={{
        backgroundColor: themeStyles.containerBg,
        border: isEmbedOrFullscreen ? 'none' : `1px solid ${themeStyles.containerBorder}`,
        borderRadius: isEmbedOrFullscreen ? 0 : '12px',
        width: isEmbedOrFullscreen ? '100%' : '100%',
        maxWidth: isEmbedOrFullscreen ? '100%' : (isOrderPanelOpen && selectedContract ? '1360px' : '1180px'),
        height: isEmbedOrFullscreen ? '100%' : '88vh',
        maxHeight: isEmbedOrFullscreen ? '100%' : '860px',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        boxShadow: isEmbedOrFullscreen ? 'none' : themeStyles.boxShadow,
        color: themeStyles.textColor,
        fontFamily: 'var(--font-ui)',
        transition: isEmbedOrFullscreen ? 'none' : 'max-width 0.2s ease, width 0.2s ease, height 0.2s ease',
      }}
    >
        {/* Header Bar */}
        <div
          className="option-chain-header"
          style={{
            backgroundColor: themeStyles.headerBg,
            borderBottom: `1px solid ${themeStyles.headerBorder}`,
            padding: '5px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div
              className="option-chain-icon-badge"
              style={{
                width: '28px',
                height: '28px',
                borderRadius: '6px',
                backgroundColor: 'rgba(41, 98, 255, 0.15)',
                color: '#2962ff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Table size={16} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <h2 style={{ fontSize: '13.5px', fontWeight: 600, color: themeStyles.titleColor, letterSpacing: '0.02em', margin: 0 }}>
                  {isNseMode ? 'NSE India Option Chain' : 'Crypto Option Chain'}
                </h2>
                <span
                  style={{
                    fontSize: '10px',
                    fontWeight: 600,
                    textTransform: 'uppercase',
                    backgroundColor: isNseMode
                      ? 'rgba(16, 185, 129, 0.2)'
                      : 'rgba(41, 98, 255, 0.2)',
                    color: isNseMode ? '#10b981' : '#2962ff',
                    padding: '2px 7px',
                    borderRadius: '4px',
                    border: `1px solid ${
                      isNseMode
                        ? 'rgba(16, 185, 129, 0.35)'
                        : 'rgba(41, 98, 255, 0.35)'
                    }`,
                    letterSpacing: '0.05em',
                  }}
                >
                  {data?.source === 'FYERS_V3_OPTIONS_API' ? 'FYERS · NSE' : (data?.provider ?? optionChainProvider)}
                </span>

                {/* Live Real-Time Ticker Pulse Badge / Status Badge */}
                {!data ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '10px',
                      fontWeight: 600,
                      color: '#94a3b8',
                      backgroundColor: 'rgba(148, 163, 184, 0.12)',
                      border: '1px solid rgba(148, 163, 184, 0.25)',
                      padding: '2px 7px',
                      borderRadius: '4px',
                    }}
                  >
                    <span>LOADING</span>
                  </div>
                ) : data.status === 'UNAVAILABLE' ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '10px',
                      fontWeight: 600,
                      color: '#f59e0b',
                      backgroundColor: 'rgba(245, 158, 11, 0.12)',
                      border: '1px solid rgba(245, 158, 11, 0.25)',
                      padding: '2px 7px',
                      borderRadius: '4px',
                    }}
                  >
                    <span>UNAVAILABLE</span>
                  </div>
                ) : data.status === 'DELAYED' ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '10px',
                      fontWeight: 600,
                      color: '#f59e0b',
                      backgroundColor: 'rgba(245, 158, 11, 0.12)',
                      border: '1px solid rgba(245, 158, 11, 0.25)',
                      padding: '2px 7px',
                      borderRadius: '4px',
                    }}
                  >
                    <span>DELAYED</span>
                  </div>
                ) : data.status === 'STALE' || (isNseMode && data.statusReason?.toLowerCase().includes('closing/off-hours')) ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '10px',
                      fontWeight: 600,
                      color: data.dataProvenance === 'EXCHANGE_REAL' ? '#38bdf8' : '#f59e0b',
                      backgroundColor: data.dataProvenance === 'EXCHANGE_REAL' ? 'rgba(56, 189, 248, 0.12)' : 'rgba(245, 158, 11, 0.12)',
                      border: `1px solid ${data.dataProvenance === 'EXCHANGE_REAL' ? 'rgba(56, 189, 248, 0.25)' : 'rgba(245, 158, 11, 0.25)'}`,
                      padding: '2px 7px',
                      borderRadius: '4px',
                    }}
                  >
                    <span>{data.dataProvenance === 'EXCHANGE_REAL' ? 'EXCHANGE CLOSING' : 'STALE'}</span>
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '10px',
                      fontWeight: 600,
                      color: '#089981',
                      backgroundColor: 'rgba(8, 153, 129, 0.12)',
                      border: '1px solid rgba(8, 153, 129, 0.25)',
                      padding: '2px 7px',
                      borderRadius: '4px',
                    }}
                  >
                    <span
                      style={{
                        width: '6px',
                        height: '6px',
                        borderRadius: '50%',
                        backgroundColor: '#089981',
                        display: 'inline-block',
                        boxShadow: '0 0 8px #089981',
                        animation: 'pulse 1.2s infinite',
                      }}
                    />
                    <span>REALTIME LIVE</span>
                  </div>
                )}
              </div>

              <div
                style={{
                  fontSize: '12px',
                  fontFamily: 'var(--font-ui)',
                  color: themeStyles.subtextColor,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  marginTop: '3px',
                }}
              >
                <span>Spot:</span>
                <span
                  style={{
                    fontWeight: 600,
                    color: lastTickDirection === 'up' ? '#089981' : lastTickDirection === 'down' ? '#f23645' : themeStyles.titleColor,
                    transition: 'color 0.3s ease',
                  }}
                >
                  {currencySymbol}{data?.spotPrice ? formatPrice(data.spotPrice) : '---'}
                </span>
                {(() => {
                  const pct = data?.spotChange24hPct;
                  const hasPct = typeof pct === 'number' && Number.isFinite(pct);
                  const isNeg = hasPct && pct < 0;
                  const isPos = hasPct && pct > 0;
                  return (
                    <span
                      style={{
                        color: isNeg ? '#f23645' : isPos ? '#089981' : themeStyles.subtextColor,
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'center',
                        fontSize: '11px',
                      }}
                    >
                      {isNeg ? <ArrowDownRight size={13} /> : <ArrowUpRight size={13} />}
                      {hasPct ? `${isPos ? '+' : ''}${pct.toFixed(2)}%` : '--'}
                    </span>
                  );
                })()}
              </div>
            </div>
          </div>

          {/* Top Right Window Action Controls (Refresh, Fullscreen, New Tab, Close) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {/* Refresh Button */}
            <button
              type="button"
              data-testid="opt-refresh-btn"
              title="Refresh Option Chain"
              aria-label="Refresh Option Chain"
              style={{
                width: '30px',
                height: '30px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: themeStyles.inputBg,
                border: `1px solid ${themeStyles.inputBorder}`,
                borderRadius: '8px',
                color: themeStyles.subtextColor,
                cursor: 'pointer',
              }}
              onClick={() => void loadChain(false)}
            >
              <RefreshCw size={14} style={{ animation: loading ? 'spin 1s linear infinite' : 'none', color: loading ? '#2962ff' : undefined }} />
            </button>

            {/* Top Right: In embedded workspace, show Open in Top Tab / Popout button instead of Fullscreen */}
            {embedded ? (
              <button
                type="button"
                data-testid="opt-new-tab-btn"
                title="Open as Tab in Top Bar (Drag tab outside to pop out separate window)"
                aria-label="Open Option Chain as Tab in Top Bar"
                style={{
                  width: '30px',
                  height: '30px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: themeStyles.inputBg,
                  border: `1px solid ${themeStyles.inputBorder}`,
                  borderRadius: '8px',
                  color: '#2962ff',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
                onClick={handleOpenNewTab}
              >
                <ExternalLink size={14} />
              </button>
            ) : (
              <>
                {/* Fullscreen Toggle Button */}
                <button
                  type="button"
                  data-testid="opt-fullscreen-btn"
                  title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                  aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                  style={{
                    width: '30px',
                    height: '30px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: isFullscreen ? 'rgba(41, 98, 255, 0.18)' : themeStyles.inputBg,
                    border: `1px solid ${isFullscreen ? '#2962ff' : themeStyles.inputBorder}`,
                    borderRadius: '8px',
                    color: isFullscreen ? '#2962ff' : themeStyles.subtextColor,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                  onClick={() => setIsFullscreen((prev) => !prev)}
                >
                  {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                </button>

                {/* Open in New Tab / Window Button */}
                <button
                  type="button"
                  data-testid="opt-new-tab-btn"
                  title="Open in New Tab / Window"
                  aria-label="Open Option Chain as Tab in Top Bar"
                  style={{
                    width: '30px',
                    height: '30px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: themeStyles.inputBg,
                    border: `1px solid ${themeStyles.inputBorder}`,
                    borderRadius: '8px',
                    color: themeStyles.subtextColor,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                  onClick={handleOpenNewTab}
                >
                  <ExternalLink size={14} />
                </button>
              </>
            )}

            {/* Close Button */}
            <button
              type="button"
              data-testid="opt-close-btn"
              title={embedded ? 'Close Tab (Esc)' : 'Close (Esc)'}
              aria-label={embedded ? 'Close Option Chain Tab' : 'Close Option Chain'}
              style={{
                width: '30px',
                height: '30px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: themeStyles.inputBg,
                border: `1px solid ${themeStyles.inputBorder}`,
                borderRadius: '8px',
                color: themeStyles.subtextColor,
                cursor: 'pointer',
              }}
              onClick={() => {
                if (embedded) {
                  const state = useAppStore.getState();
                  const activeTab = state.chartTabs.find((t) => t.id === state.activeTabId);
                  if (activeTab?.tabType === 'option-chain') {
                    state.closeChartTab(activeTab.id);
                  } else if (state.activeWorkspace === 'options') {
                    state.setActiveWorkspace('chart');
                  } else {
                    state.closeChartTab(state.activeTabId);
                  }
                } else {
                  closeOptionChain();
                }
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Controls Toolbar Bar (Row 2: Symbol Search, Popular Chips, Provider, Expiry, Strikes, Greeks, Trade) */}
        <div
          className="option-chain-toolbar"
          style={{
            backgroundColor: themeStyles.headerBg,
            borderBottom: `1px solid ${themeStyles.headerBorder}`,
            padding: '4px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '6px',
            flexShrink: 0,
          }}
        >
          {/* Controls: Symbol Search, Popular Chips, Provider, Expiry, Strikes */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {/* Symbol Search Combobox */}
            <div ref={searchWrapRef} style={{ position: 'relative' }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  backgroundColor: themeStyles.inputBg,
                  border: isSearchOpen ? '1px solid #2962ff' : `1px solid ${themeStyles.inputBorder}`,
                  borderRadius: '8px',
                  padding: '4px 8px',
                  width: '150px',
                }}
              >
                <Search size={13} color={themeStyles.subtextColor} />
                <input
                  type="text"
                  placeholder={isNseMode ? 'Search NSE (e.g. NIFTY, SBIN)...' : 'Search script...'}
                  data-testid="opt-symbol-search-input"
                  value={searchQuery}
                  onFocus={() => setIsSearchOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setIsSearchOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && searchQuery.trim()) {
                      e.preventDefault();
                      if (filteredSymbols.length > 0) {
                        const first = filteredSymbols[0];
                        handleSelectUnderlying(first.baseAsset, first.provider);
                      } else if (isNseMode) {
                        handleSelectUnderlying(searchQuery, 'NSE');
                      }
                      setSearchQuery('');
                      setIsSearchOpen(false);
                    }
                  }}
                  style={{
                    backgroundColor: 'transparent',
                    border: 'none',
                    outline: 'none',
                    color: themeStyles.inputText,
                    fontSize: '11.5px',
                    width: '100%',
                    fontFamily: 'inherit',
                  }}
                />
                {searchQuery ? (
                  <X
                    size={12}
                    color={themeStyles.subtextColor}
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      setSearchQuery('');
                      setIsSearchOpen(false);
                    }}
                  />
                ) : null}
              </div>

              {/* Autocomplete Dropdown */}
              {isSearchOpen && (
                <div
                  style={{
                    position: 'absolute',
                    top: '100%',
                    left: 0,
                    marginTop: '4px',
                    width: '240px',
                    maxHeight: '260px',
                    overflowY: 'auto',
                    backgroundColor: themeStyles.dropdownBg,
                    border: `1px solid ${themeStyles.dropdownBorder}`,
                    borderRadius: '8px',
                    boxShadow: isDark ? '0 12px 30px rgba(0, 0, 0, 0.7)' : '0 12px 30px rgba(0, 0, 0, 0.15)',
                    zIndex: 100,
                  }}
                >
                  <div
                    style={{
                      padding: '5px 10px',
                      fontSize: '10px',
                      color: themeStyles.subtextColor,
                      fontWeight: 600,
                      borderBottom: `1px solid ${themeStyles.dropdownBorder}`,
                      letterSpacing: '0.04em',
                    }}
                  >
                    {isNseMode ? `SELECT NSE SCRIPT (${filteredSymbols.length})` : `SELECT CRYPTO SCRIPT (${filteredSymbols.length})`}
                  </div>
                  {filteredSymbols.map((item) => {
                    const itemIsNse = isNseProvider(item.provider);
                    return (
                      <div
                        key={`${item.provider}-${item.baseAsset}`}
                        data-testid={`opt-search-result-${item.baseAsset.toLowerCase()}`}
                        style={{
                          padding: '6px 10px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          cursor: 'pointer',
                          fontSize: '11.5px',
                          backgroundColor: optionChainUnderlying === item.baseAsset ? 'rgba(41, 98, 255, 0.15)' : 'transparent',
                          borderBottom: `1px solid ${themeStyles.dropdownBorder}`,
                        }}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectUnderlying(item.baseAsset, item.provider);
                          setSearchQuery('');
                          setIsSearchOpen(false);
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = isDark ? 'rgba(41, 98, 255, 0.12)' : '#f1f5f9')}
                        onMouseLeave={(e) =>
                          (e.currentTarget.style.backgroundColor =
                            optionChainUnderlying === item.baseAsset ? 'rgba(41, 98, 255, 0.15)' : 'transparent')
                        }
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ fontWeight: 600, color: themeStyles.titleColor }}>{item.baseAsset}</span>
                          <span
                            style={{
                              fontSize: '9px',
                              padding: '1px 4px',
                              borderRadius: '3px',
                              backgroundColor: itemIsNse
                                ? 'rgba(16, 185, 129, 0.18)'
                                : 'rgba(41, 98, 255, 0.18)',
                              color: itemIsNse ? '#10b981' : '#2962ff',
                              fontWeight: 600,
                            }}
                          >
                            {item.provider}
                          </span>
                        </div>
                        <span style={{ color: themeStyles.subtextColor, fontFamily: 'var(--font-ui)', fontSize: '11px' }}>
                          {itemIsNse ? '₹' : '$'}{formatPrice(item.price)}
                        </span>
                      </div>
                    );
                  })}
                  {isNseMode && searchQuery.trim().length >= 2 && (() => {
                    const customClean = normalizeOptionUnderlying(searchQuery);
                    if (!customClean || filteredSymbols.some((item) => item.baseAsset === customClean)) return null;
                    return (
                      <div
                        data-testid="opt-search-custom-nse"
                        style={{
                          padding: '7px 10px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          cursor: 'pointer',
                          fontSize: '11.5px',
                          backgroundColor: 'rgba(16, 185, 129, 0.1)',
                          color: '#10b981',
                          fontWeight: 600,
                        }}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectUnderlying(customClean, 'NSE');
                          setSearchQuery('');
                          setIsSearchOpen(false);
                        }}
                      >
                        <span>Load NSE: {customClean}</span>
                        <span style={{ fontSize: '9px', opacity: 0.9 }}>F&amp;O</span>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>

            {/* Popular Script Chips */}
            <div
              style={{
                display: 'inline-flex',
                backgroundColor: themeStyles.pillBg,
                padding: '3px',
                borderRadius: '8px',
                border: `1px solid ${themeStyles.pillBorder}`,
                gap: '2px',
              }}
            >
              {(isNseMode
                ? NSE_POPULAR_SCRIPTS
                : ['BTC', 'ETH', 'SOL', 'XRP', 'AVAX']
              ).map((und) => (
                <button
                  key={und}
                  type="button"
                  data-testid={`opt-und-${und.toLowerCase()}`}
                  style={{
                    padding: '4px 8px',
                    fontSize: '11px',
                    fontWeight: 600,
                    color: optionChainUnderlying === und ? '#ffffff' : themeStyles.pillText,
                    backgroundColor: optionChainUnderlying === und ? '#2962ff' : 'transparent',
                    border: 'none',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    boxShadow: optionChainUnderlying === und ? '0 1px 3px rgba(41,98,255,0.4)' : 'none',
                    transition: 'all 0.15s ease',
                  }}
                  onClick={() => handleSelectUnderlying(und)}
                >
                  {und}
                </button>
              ))}
            </div>

            {/* Provider Switcher (CoinDCX, NSE · FYERS) */}
            <div
              style={{
                display: 'inline-flex',
                backgroundColor: themeStyles.pillBg,
                padding: '3px',
                borderRadius: '8px',
                border: `1px solid ${themeStyles.pillBorder}`,
                gap: '2px',
              }}
            >
              <button
                type="button"
                data-testid="opt-provider-coindcx"
                aria-label="CoinDCX"
                style={{
                  padding: '4px 9px',
                  fontSize: '11px',
                  fontWeight: 600,
                  color: !isNseMode ? '#ffffff' : themeStyles.pillText,
                  backgroundColor: !isNseMode ? '#f59e0b' : 'transparent',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
                onClick={() => handleSwitchProvider('COINDCX')}
                title="CoinDCX: Live Crypto Options Chain (BTC, ETH, SOL, XRP, AVAX)"
              >
                CoinDCX
              </button>
              <button
                type="button"
                data-testid="opt-provider-nse"
                aria-label="NSE India"
                style={{
                  padding: '4px 9px',
                  fontSize: '11px',
                  fontWeight: 600,
                  color: isNseMode ? '#ffffff' : themeStyles.pillText,
                  backgroundColor: isNseMode ? '#10b981' : 'transparent',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
                onClick={() => handleSwitchProvider('NSE')}
                title="NSE · FYERS: Live NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY & NSE F&O Stock Options (₹)"
              >
                NSE · FYERS
              </button>
            </div>

            {/* Expiry Selector (Daily / Weekly / Monthly) */}
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                backgroundColor: themeStyles.inputBg,
                border: `1px solid ${themeStyles.inputBorder}`,
                borderRadius: '8px',
                padding: '4px 9px',
                fontSize: '11.5px',
                fontFamily: 'var(--font-ui)',
              }}
            >
              <span style={{ color: themeStyles.subtextColor, fontSize: '11px' }}>Exp:</span>
              <select
                data-testid="opt-expiry-select"
                value={optionChainExpiry ?? data?.selectedExpiry ?? ''}
                onChange={(e) => setOptionChainExpiry(e.target.value)}
                style={{
                  backgroundColor: 'transparent',
                  color: themeStyles.inputText,
                  fontWeight: 600,
                  fontSize: '11.5px',
                  border: 'none',
                  outline: 'none',
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                }}
              >
                {(data?.availableExpiriesMeta ?? []).map((e) => (
                  <option key={e.code} value={e.code} style={{ backgroundColor: themeStyles.containerBg, color: themeStyles.titleColor }}>
                    {e.formatted}
                  </option>
                ))}
              </select>
            </div>

            {/* Strike Range */}
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                backgroundColor: themeStyles.inputBg,
                border: `1px solid ${themeStyles.inputBorder}`,
                borderRadius: '8px',
                padding: '4px 9px',
                fontSize: '11.5px',
                fontFamily: 'var(--font-ui)',
              }}
            >
              <span style={{ color: themeStyles.subtextColor, fontSize: '11px' }}>Strikes:</span>
              <select
                data-testid="opt-strikes-select"
                value={strikeRange}
                onChange={(e) => setStrikeRange(e.target.value as '10' | '20' | '50' | 'all')}
                style={{
                  backgroundColor: 'transparent',
                  color: themeStyles.inputText,
                  fontWeight: 600,
                  fontSize: '11.5px',
                  border: 'none',
                  outline: 'none',
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                }}
              >
                <option value="10" style={{ backgroundColor: themeStyles.containerBg, color: themeStyles.titleColor }}>10</option>
                <option value="20" style={{ backgroundColor: themeStyles.containerBg, color: themeStyles.titleColor }}>20</option>
                <option value="50" style={{ backgroundColor: themeStyles.containerBg, color: themeStyles.titleColor }}>50</option>
                <option value="all" style={{ backgroundColor: themeStyles.containerBg, color: themeStyles.titleColor }}>
                  {data?.strikes?.length ? `All (${data.strikes.length})` : 'All'}
                </option>
              </select>
            </div>

            {/* Greeks Dropdown Selector */}
            <div ref={greeksDropdownRef} style={{ position: 'relative', display: 'inline-block' }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  backgroundColor: themeStyles.inputBg,
                  border: `1px solid ${greeksDropdownOpen ? '#2962ff' : themeStyles.inputBorder}`,
                  borderRadius: '8px',
                  fontSize: '11px',
                  overflow: 'hidden',
                  transition: 'border-color 0.15s ease',
                }}
              >
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '4px 6px 4px 8px',
                    color: showGreeks ? themeStyles.titleColor : themeStyles.subtextColor,
                    cursor: 'pointer',
                    userSelect: 'none',
                  }}
                  title={showGreeks ? 'Click to hide all Greeks' : 'Click to show all Greeks'}
                >
                  <input
                    type="checkbox"
                    data-testid="opt-toggle-greeks"
                    checked={showGreeks}
                    onChange={(e) => handleToggleAllGreeks(e.target.checked)}
                    style={{ accentColor: '#2962ff', cursor: 'pointer' }}
                  />
                  <span style={{ fontWeight: 600 }}>Greeks</span>
                </label>
                <button
                  type="button"
                  data-testid="opt-greeks-dropdown-btn"
                  aria-label="Customize Greeks Columns"
                  title="Customize Greek Columns (Delta, Gamma, Theta, Vega, IV)"
                  onClick={() => setGreeksDropdownOpen((prev) => !prev)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px',
                    padding: '4px 8px 4px 5px',
                    borderLeft: `1px solid ${themeStyles.inputBorder}`,
                    background: greeksDropdownOpen ? 'rgba(41, 98, 255, 0.12)' : 'transparent',
                    color: greeksDropdownOpen ? '#2962ff' : themeStyles.subtextColor,
                    cursor: 'pointer',
                    borderTop: 'none',
                    borderBottom: 'none',
                    borderRight: 'none',
                    fontSize: '10.5px',
                    fontWeight: 600,
                  }}
                >
                  <span
                    style={{
                      backgroundColor: showGreeks ? 'rgba(41, 98, 255, 0.2)' : 'transparent',
                      color: showGreeks ? '#2962ff' : themeStyles.subtextColor,
                      borderRadius: '4px',
                      padding: '1px 4px',
                      fontSize: '10px',
                    }}
                  >
                    {activeGreeksCount}/5
                  </span>
                  <ChevronDown
                    size={12}
                    style={{
                      transform: greeksDropdownOpen ? 'rotate(180deg)' : 'none',
                      transition: 'transform 0.15s ease',
                    }}
                  />
                </button>
              </div>

              {/* Popover Dropdown Menu */}
              {greeksDropdownOpen && (
                <div
                  data-testid="opt-greeks-dropdown-menu"
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 6px)',
                    left: 0,
                    zIndex: 1000,
                    width: '240px',
                    backgroundColor: themeStyles.containerBg,
                    border: `1px solid ${themeStyles.containerBorder}`,
                    borderRadius: '10px',
                    boxShadow: themeStyles.boxShadow,
                    padding: '8px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    backdropFilter: 'blur(12px)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      paddingBottom: '6px',
                      borderBottom: `1px solid ${themeStyles.containerBorder}`,
                      fontSize: '11px',
                    }}
                  >
                    <span style={{ fontWeight: 600, color: themeStyles.titleColor }}>Option Greeks</span>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => handleToggleAllGreeks(true)}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#2962ff',
                          fontSize: '10px',
                          cursor: 'pointer',
                          padding: 0,
                          fontWeight: 600,
                        }}
                      >
                        All
                      </button>
                      <span style={{ color: themeStyles.subtextColor }}>|</span>
                      <button
                        type="button"
                        onClick={() => handleToggleAllGreeks(false)}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: themeStyles.subtextColor,
                          fontSize: '10px',
                          cursor: 'pointer',
                          padding: 0,
                          fontWeight: 600,
                        }}
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {/* List of Greek Columns */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                    {GREEK_COLUMNS.map((greek) => {
                      const isChecked = visibleGreeks[greek.key];
                      return (
                        <label
                          key={greek.key}
                          data-testid={`opt-greek-option-${greek.key}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '5px 8px',
                            borderRadius: '6px',
                            backgroundColor: isChecked ? (isDark ? 'rgba(41, 98, 255, 0.08)' : '#eff6ff') : 'transparent',
                            cursor: 'pointer',
                            userSelect: 'none',
                            transition: 'background-color 0.12s ease',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => handleToggleGreek(greek.key)}
                              style={{ accentColor: '#2962ff', cursor: 'pointer' }}
                            />
                            <div style={{ display: 'flex', alignItems: 'baseline', gap: '5px' }}>
                              <span style={{ fontSize: '11px', fontWeight: 600, color: isChecked ? themeStyles.titleColor : themeStyles.subtextColor }}>
                                {greek.label}
                              </span>
                              <span style={{ fontSize: '10px', color: greek.color, fontWeight: 600 }}>
                                ({greek.symbol})
                              </span>
                            </div>
                          </div>
                          <span style={{ fontSize: '9.5px', color: themeStyles.subtextColor, opacity: 0.8 }}>
                            {greek.key === 'iv' ? 'Volatility' : greek.key === 'theta' ? 'Decay' : greek.key === 'delta' ? 'Rate' : greek.key === 'gamma' ? 'Curve' : 'Sensitivity'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Center ATM Button */}
            <button
              type="button"
              data-testid="opt-center-atm-btn"
              title="Center table view on current ATM strike"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                backgroundColor: 'rgba(0, 229, 255, 0.1)',
                border: `1px solid ${themeStyles.strikeAtmBorder}`,
                borderRadius: '8px',
                padding: '4px 8px',
                fontSize: '11px',
                fontWeight: 600,
                color: themeStyles.strikeAtmColor,
                cursor: 'pointer',
              }}
              onClick={scrollToAtm}
            >
              <span>ATM: {currencySymbol}{currentAtmStrike ? formatStrike(currentAtmStrike) : '---'}</span>
            </button>

            {/* Order Panel Toggle Button */}
            <button
              type="button"
              data-testid="opt-toggle-order-panel-btn"
              title={isOrderPanelOpen ? 'Hide Buy/Sell Panel' : 'Show Buy/Sell Panel'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                backgroundColor: isOrderPanelOpen ? 'rgba(41, 98, 255, 0.15)' : themeStyles.inputBg,
                border: `1px solid ${isOrderPanelOpen ? '#2962ff' : themeStyles.inputBorder}`,
                borderRadius: '8px',
                padding: '4px 8px',
                fontSize: '11px',
                fontWeight: 600,
                color: isOrderPanelOpen ? '#2962ff' : themeStyles.subtextColor,
                cursor: 'pointer',
              }}
              onClick={() => setIsOrderPanelOpen((prev) => !prev)}
            >
              <ShoppingCart size={13} />
              <span>Trade</span>
            </button>
          </div>
        </div>

        <div
          role="note"
          data-testid="option-chain-synthetic-disclosure"
          style={{
            padding: '3px 14px',
            backgroundColor: data?.status === 'UNAVAILABLE'
              ? (isDark ? '#27272a' : '#f4f4f5')
              : data?.dataProvenance === 'EXCHANGE_REAL' || data?.status === 'LIVE'
              ? (isDark ? '#0c2824' : '#e6f7f5')
              : (isDark ? '#3b2f13' : '#fff7df'),
            color: data?.status === 'UNAVAILABLE'
              ? (isDark ? '#a1a1aa' : '#52525b')
              : data?.dataProvenance === 'EXCHANGE_REAL' || data?.status === 'LIVE'
              ? (isDark ? '#34d399' : '#047857')
              : (isDark ? '#ffd166' : '#7a5700'),
            borderBottom: `1px solid ${themeStyles.headerBorder}`,
            fontSize: '10.5px',
            lineHeight: 1.25,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span>
            {data?.status === 'UNAVAILABLE'
              ? (data.statusReason || 'Options chain unavailable for this underlying from the configured provider.')
              : data?.status === 'STALE'
              ? (data.statusReason || `Exchange closing snapshot from ${data?.exchange || data?.provider || 'NSE'}. Genuine exchange OI, volume and IV preserved.`)
              : isNseMode && data?.status === 'DELAYED'
              ? (data.statusReason || `Exchange closing snapshot from ${data?.source === 'FYERS_V3_OPTIONS_API' ? 'FYERS NSE v3' : (data?.exchange || 'NSE')}. Genuine exchange OI, volume and IV preserved (Market hours: 09:15-15:30 IST).`)
              : data?.status === 'DELAYED'
              ? `Exchange feed: Real contracts, mark prices and Greeks from ${data?.exchange || data?.provider || 'COINDCX'}. Open Interest delayed ${data?.oiDelayHours ?? 8}h per exchange policy.`
              : data?.status === 'LIVE'
              ? (data?.source === 'FYERS_V3_OPTIONS_API'
                ? 'Live real-time FYERS v3 feed: Genuine NSE LTP, Bid/Ask, Open Interest, Volume and Greeks (2s live sync).'
                : `Live exchange feed: Genuine Open Interest, volume, mark prices and Greeks from ${data?.exchange || data?.provider || 'COINDCX'}.`)
              : 'Synthetic model — Black–Scholes estimates. Open interest, volume, prices and Greeks are not live exchange options data.'}
          </span>
          <span
            data-testid="option-chain-status-pill"
            style={{
              fontSize: '9.5px',
              fontWeight: 600,
              padding: '2px 6px',
              borderRadius: '3px',
              backgroundColor: 'rgba(0,0,0,0.2)',
              color: loading && !data ? '#38bdf8' : (isNseMode && data?.statusReason?.toLowerCase().includes('closing/off-hours')) ? '#38bdf8' : data?.status === 'DELAYED' ? '#f59e0b' : data?.status === 'LIVE' ? '#10b981' : data?.status === 'STALE' ? (data?.dataProvenance === 'EXCHANGE_REAL' ? '#38bdf8' : '#ef4444') : undefined,
            }}
          >
            STATUS: {loading && !data ? 'LOADING' : (isNseMode && data?.statusReason?.toLowerCase().includes('closing/off-hours') && data?.dataProvenance === 'EXCHANGE_REAL') ? 'EXCHANGE CLOSING' : data?.status === 'DELAYED' ? `DELAYED (OI ${data?.oiDelayHours || 8}H)` : (data?.status === 'STALE' && data?.dataProvenance === 'EXCHANGE_REAL') ? 'EXCHANGE CLOSING' : (data?.status || 'DELAYED')}
          </span>
        </div>

        {/* Expiry Selector Bar (Expiry Ribbon + [ Chain | OI Chart | PCR Chart | Premium Chart ] Tab Switcher) */}
        <div
          className="option-chain-expiry-bar"
          data-testid="option-chain-expiry-bar"
          style={{
            backgroundColor: isDark ? '#151924' : '#f8fafc',
            borderBottom: `1px solid ${themeStyles.headerBorder}`,
            padding: '4px 14px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            overflowX: 'auto',
            scrollbarWidth: 'none',
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          {/* [ Chain | OI Chart | PCR Chart | Premium Chart ] Tab Switcher */}
          <div
            className="option-chain-view-switcher"
            data-testid="option-chain-view-switcher"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              backgroundColor: isDark ? '#1a1f2c' : '#e2e8f0',
              padding: '2px',
              borderRadius: '6px',
              gap: '2px',
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              data-testid="opt-tab-chain"
              onClick={() => setViewMode('chain')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 9px',
                fontSize: '11px',
                fontWeight: 600,
                borderRadius: '4px',
                border: 'none',
                cursor: 'pointer',
                backgroundColor: viewMode === 'chain' ? '#2962ff' : 'transparent',
                color: viewMode === 'chain' ? '#ffffff' : themeStyles.subtextColor,
                transition: 'all 0.15s ease',
                boxShadow: viewMode === 'chain' ? '0 1px 4px rgba(41, 98, 255, 0.4)' : 'none',
              }}
            >
              <Table size={13} />
              <span>Chain</span>
            </button>
            <button
              type="button"
              data-testid="opt-tab-chart"
              onClick={() => setViewMode('chart')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 9px',
                fontSize: '11px',
                fontWeight: 600,
                borderRadius: '4px',
                border: 'none',
                cursor: 'pointer',
                backgroundColor: viewMode === 'chart' ? '#2962ff' : 'transparent',
                color: viewMode === 'chart' ? '#ffffff' : themeStyles.subtextColor,
                transition: 'all 0.15s ease',
                boxShadow: viewMode === 'chart' ? '0 1px 4px rgba(41, 98, 255, 0.4)' : 'none',
              }}
            >
              <BarChart3 size={13} />
              <span>OI Chart</span>
            </button>
            <button
              type="button"
              data-testid="opt-tab-pcr-chart"
              onClick={() => setViewMode('pcr')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 9px',
                fontSize: '11px',
                fontWeight: 600,
                borderRadius: '4px',
                border: 'none',
                cursor: 'pointer',
                backgroundColor: viewMode === 'pcr' ? '#2962ff' : 'transparent',
                color: viewMode === 'pcr' ? '#ffffff' : themeStyles.subtextColor,
                transition: 'all 0.15s ease',
                boxShadow: viewMode === 'pcr' ? '0 1px 4px rgba(41, 98, 255, 0.4)' : 'none',
              }}
            >
              <BarChart2 size={13} />
              <span>Call/Put Ratio</span>
            </button>
            <button
              type="button"
              data-testid="opt-tab-premium-chart"
              onClick={() => {
                setViewMode('premium');
                if (!selectedContract && data?.strikes?.length) {
                  const atm = data.strikes.find((s) => s.isAtm) || data.strikes[Math.floor(data.strikes.length / 2)];
                  if (atm) {
                    setSelectedContract({
                      symbol: atm.call.symbol,
                      strike: atm.strike,
                      type: 'CALL',
                      side: 'BUY',
                      price: atm.call.ltp,
                      iv: atm.call.iv,
                      delta: atm.call.delta,
                      gamma: atm.call.gamma,
                      theta: atm.call.theta,
                      vega: atm.call.vega,
                    });
                  }
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 9px',
                fontSize: '11px',
                fontWeight: 600,
                borderRadius: '4px',
                border: 'none',
                cursor: 'pointer',
                backgroundColor: viewMode === 'premium' ? '#2962ff' : 'transparent',
                color: viewMode === 'premium' ? '#ffffff' : themeStyles.subtextColor,
                transition: 'all 0.15s ease',
                boxShadow: viewMode === 'premium' ? '0 1px 4px rgba(41, 98, 255, 0.4)' : 'none',
              }}
            >
              <TrendingUp size={13} />
              <span>Premium Chart</span>
            </button>
            <button
              type="button"
              data-testid="opt-tab-payoff"
              onClick={() => setViewMode('payoff')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 9px',
                fontSize: '11px',
                fontWeight: 600,
                borderRadius: '4px',
                border: 'none',
                cursor: 'pointer',
                backgroundColor: viewMode === 'payoff' ? '#2962ff' : 'transparent',
                color: viewMode === 'payoff' ? '#ffffff' : themeStyles.subtextColor,
                transition: 'all 0.15s ease',
                boxShadow: viewMode === 'payoff' ? '0 1px 4px rgba(41, 98, 255, 0.4)' : 'none',
              }}
            >
              <Layers size={13} />
              <span>Strategy &amp; Payoff</span>
            </button>
          </div>

          <div
            style={{
              width: '1px',
              height: '18px',
              backgroundColor: themeStyles.containerBorder,
              margin: '0 2px',
              flexShrink: 0,
            }}
          />

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 600, color: themeStyles.subtextColor, paddingRight: '4px' }}>
            <span>Expiry:</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {(data?.availableExpiriesMeta ?? []).map((exp) => {
              const isSelected = (optionChainExpiry || data?.selectedExpiry) === exp.code;
              return (
                <button
                  key={exp.code}
                  type="button"
                  data-testid={`opt-expiry-tab-${exp.code.toLowerCase()}`}
                  onClick={() => setOptionChainExpiry(exp.code)}
                  style={{
                    padding: '4px 10px',
                    fontSize: '11px',
                    fontFamily: 'var(--font-ui)',
                    fontWeight: 600,
                    borderRadius: '6px',
                    border: isSelected ? '1px solid #2962ff' : `1px solid ${themeStyles.inputBorder}`,
                    backgroundColor: isSelected ? '#2962ff' : themeStyles.pillBg,
                    color: isSelected ? '#ffffff' : themeStyles.textColor,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    transition: 'all 0.15s ease',
                    boxShadow: isSelected ? '0 1px 4px rgba(41, 98, 255, 0.4)' : 'none',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span>{exp.formatted}</span>
                  {isSelected && (
                    <span
                      style={{
                        fontSize: '9px',
                        padding: '1px 4px',
                        borderRadius: '3px',
                        backgroundColor: 'rgba(255, 255, 255, 0.25)',
                        color: '#ffffff',
                        fontWeight: 600,
                      }}
                    >
                      DTE: {exp.dte}d
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Metrics Summary Ribbon */}
        <div
          className="option-chain-ribbon"
          style={{
            backgroundColor: themeStyles.ribbonBg,
            borderBottom: `1px solid ${themeStyles.ribbonBorder}`,
            padding: '4px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '10px',
            fontSize: '11px',
            fontFamily: 'var(--font-ui)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <div>
              <span style={{ color: themeStyles.subtextColor }}>PCR:</span>{' '}
              <span style={{ fontWeight: 600, color: '#ffd166' }}>
                {data && Number.isFinite(currentPcr) ? currentPcr.toFixed(2) : '---'}
              </span>{' '}
              <span style={{ fontSize: '10px', color: data ? pcrSentiment.color : themeStyles.subtextColor }}>
                ({data ? pcrSentiment.label : 'Loading'})
              </span>
            </div>
            <div style={{ width: '1px', height: '14px', backgroundColor: themeStyles.ribbonBorder }} />
            <div>
              <span style={{ color: themeStyles.subtextColor }}>Max Pain Strike:</span>{' '}
              <span style={{ fontWeight: 600, color: themeStyles.titleColor }}>
                {currencySymbol}{data?.maxPainStrike ? formatStrike(data.maxPainStrike) : '---'}
              </span>
            </div>
            <div style={{ width: '1px', height: '14px', backgroundColor: themeStyles.ribbonBorder }} />
            <div>
              <span style={{ color: themeStyles.subtextColor }}>ATM Strike:</span>{' '}
              <button
                type="button"
                onClick={scrollToAtm}
                title="Click to center table on ATM strike"
                style={{
                  fontWeight: 600,
                  color: themeStyles.strikeAtmColor,
                  background: 'rgba(0, 229, 255, 0.1)',
                  border: `1px solid ${themeStyles.strikeAtmBorder}`,
                  borderRadius: '4px',
                  padding: '2px 6px',
                  cursor: 'pointer',
                  fontSize: '11.5px',
                  fontFamily: 'inherit',
                }}
              >
                {currencySymbol}{currentAtmStrike ? formatStrike(currentAtmStrike) : '---'} 🎯
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '16px', fontSize: '11px' }}>
            <div>
              <span style={{ color: '#089981' }}>Total Call OI:</span>{' '}
              <span style={{ fontWeight: 600, color: themeStyles.titleColor }}>
                {data?.totalCallOi ? data.totalCallOi.toLocaleString() : '---'} {optionChainUnderlying}
              </span>
            </div>
            <div style={{ width: '1px', height: '14px', backgroundColor: themeStyles.ribbonBorder }} />
            <div>
              <span style={{ color: '#f23645' }}>Total Put OI:</span>{' '}
              <span style={{ fontWeight: 600, color: themeStyles.titleColor }}>
                {data?.totalPutOi ? data.totalPutOi.toLocaleString() : '---'} {optionChainUnderlying}
              </span>
            </div>
            {maxCallOiStrike > 0 && (
              <>
                <div style={{ width: '1px', height: '14px', backgroundColor: themeStyles.ribbonBorder }} />
                <div>
                  <span style={{ color: themeStyles.subtextColor }}>Major Resistance:</span>{' '}
                  <span style={{ fontWeight: 600, color: '#089981' }}>
                    {currencySymbol}{formatStrike(maxCallOiStrike)}
                  </span>
                </div>
              </>
            )}
            {maxPutOiStrike > 0 && (
              <>
                <div style={{ width: '1px', height: '14px', backgroundColor: themeStyles.ribbonBorder }} />
                <div>
                  <span style={{ color: themeStyles.subtextColor }}>Major Support:</span>{' '}
                  <span style={{ fontWeight: 600, color: '#f23645' }}>
                    {currencySymbol}{formatStrike(maxPutOiStrike)}
                  </span>
                </div>
              </>
            )}
          </div>
        </div>

        {tradeToast && (
          <div
            style={{
              padding: '6px 18px',
              backgroundColor: 'rgba(8, 153, 129, 0.15)',
              borderBottom: '1px solid rgba(8, 153, 129, 0.3)',
              color: '#089981',
              fontSize: '12px',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <Check size={14} />
            <span>{tradeToast}</span>
          </div>
        )}

        {/* Main Content Area: Table on Left + Order Drawer on Right */}
        <div style={{ flex: 1, display: 'flex', overflow: 'hidden', position: 'relative' }}>
          {viewMode === 'chain' ? (
            /* Option Chain Table Grid */
            <div
              ref={tableContainerRef}
              className="option-chain-table-container"
              data-testid="option-chain-table-container"
              style={{
              flex: 1,
              overflow: 'auto',
              backgroundColor: themeStyles.containerBg,
              position: 'relative',
            }}
          >
            <table
              className="option-chain-table"
              data-testid="option-chain-table"
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                textAlign: 'right',
                fontFamily: 'var(--font-ui)',
                fontSize: '11px',
                lineHeight: '15px',
              }}
            >
              <thead
                style={{
                  position: 'sticky',
                  top: 0,
                  zIndex: 20,
                  backgroundColor: themeStyles.containerBg,
                }}
              >
                {/* Category Group Header */}
                <tr>
                  <th
                    colSpan={callPutColSpan}
                    className="option-chain-th-calls"
                    style={{
                      padding: '4px 8px',
                      textAlign: 'center',
                      backgroundColor: 'rgba(8, 153, 129, 0.12)',
                      color: '#089981',
                      fontWeight: 600,
                      fontSize: '10.5px',
                      borderRight: `1px solid ${themeStyles.containerBorder}`,
                      letterSpacing: '0.06em',
                      textTransform: 'uppercase',
                    }}
                  >
                    CALLS
                  </th>
                  <th
                    className="option-chain-th-strike"
                    style={{
                      padding: '4px 10px',
                      textAlign: 'center',
                      backgroundColor: themeStyles.tableHeaderBg,
                      color: themeStyles.titleColor,
                      fontWeight: 600,
                      fontSize: '10.5px',
                      letterSpacing: '0.06em',
                      textTransform: 'uppercase',
                      minWidth: '150px',
                    }}
                  >
                    STRIKE
                  </th>
                  <th
                    colSpan={callPutColSpan}
                    className="option-chain-th-puts"
                    style={{
                      padding: '4px 8px',
                      textAlign: 'center',
                      backgroundColor: 'rgba(242, 54, 69, 0.12)',
                      color: '#f23645',
                      fontWeight: 600,
                      fontSize: '10.5px',
                      borderLeft: `1px solid ${themeStyles.containerBorder}`,
                      letterSpacing: '0.06em',
                      textTransform: 'uppercase',
                    }}
                  >
                    PUTS
                  </th>
                </tr>

                {/* Sub-column Headers */}
                <tr
                  style={{
                    fontSize: '10px',
                    color: themeStyles.subtextColor,
                    backgroundColor: themeStyles.tableHeaderBg,
                    borderBottom: `1px solid ${themeStyles.containerBorder}`,
                  }}
                >
                  <th style={{ padding: '4px 6px' }}>OI</th>
                  <th style={{ padding: '4px 6px' }}>OI Chg %</th>
                  <th style={{ padding: '4px 6px' }}>Vol</th>
                  {visibleGreeks.iv && <th style={{ padding: '4px 6px' }}>IV</th>}
                  {visibleGreeks.delta && <th style={{ padding: '4px 6px' }} title={`Delta (Δ): Sensitivity to ${currencySymbol}1 underlying price change`}>Delta</th>}
                  {visibleGreeks.gamma && <th style={{ padding: '4px 6px' }} title={`Gamma (Γ): Delta rate of change per ${currencySymbol}1 move`}>Gamma</th>}
                  {visibleGreeks.theta && <th style={{ padding: '4px 6px' }} title={`Theta (Θ): Daily time decay loss (${currencySymbol}/day)`}>Theta</th>}
                  {visibleGreeks.vega && <th style={{ padding: '4px 6px' }} title={`Vega (V): ${quoteCurrencyLabel} change per 1% change in IV`}>Vega</th>}
                  <th style={{ padding: '4px 8px', borderRight: `1px solid ${themeStyles.containerBorder}`, color: '#089981', fontWeight: 600 }}>
                    LTP ({currencySymbol})
                  </th>
                  <th style={{ padding: '4px 8px', textAlign: 'center', color: themeStyles.titleColor, backgroundColor: themeStyles.tableHeaderBg }}>
                    Strike ({currencySymbol})
                  </th>
                  <th style={{ padding: '4px 8px', borderLeft: `1px solid ${themeStyles.containerBorder}`, color: '#f23645', fontWeight: 600 }}>
                    LTP ({currencySymbol})
                  </th>
                  {visibleGreeks.vega && <th style={{ padding: '4px 6px' }} title={`Vega (V): ${quoteCurrencyLabel} change per 1% change in IV`}>Vega</th>}
                  {visibleGreeks.theta && <th style={{ padding: '4px 6px' }} title={`Theta (Θ): Daily time decay loss (${currencySymbol}/day)`}>Theta</th>}
                  {visibleGreeks.gamma && <th style={{ padding: '4px 6px' }} title={`Gamma (Γ): Delta rate of change per ${currencySymbol}1 move`}>Gamma</th>}
                  {visibleGreeks.delta && <th style={{ padding: '4px 6px' }} title={`Delta (Δ): Sensitivity to ${currencySymbol}1 underlying price change`}>Delta</th>}
                  {visibleGreeks.iv && <th style={{ padding: '4px 6px' }}>IV</th>}
                  <th style={{ padding: '4px 6px' }}>Vol</th>
                  <th style={{ padding: '4px 6px' }}>OI Chg %</th>
                  <th style={{ padding: '4px 6px' }}>OI</th>
                </tr>
              </thead>

              <tbody>
                {loading && filteredStrikes.length === 0 ? (
                  <tr>
                    <td
                      colSpan={totalTableColSpan}
                      data-testid="option-chain-loading-state"
                      style={{
                        textAlign: 'center',
                        padding: '60px 20px',
                        color: themeStyles.subtextColor,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: '12px',
                        }}
                      >
                        <RefreshCw
                          size={24}
                          style={{
                            animation: 'spin 1s linear infinite',
                            color: '#2962ff',
                          }}
                        />
                        <span style={{ fontSize: '13px', fontWeight: 600, color: themeStyles.titleColor }}>
                          Loading option chain for {optionChainUnderlying}…
                        </span>
                      </div>
                    </td>
                  </tr>
                ) : filteredStrikes.length === 0 ? (
                  <tr>
                    <td
                      colSpan={totalTableColSpan}
                      data-testid="option-chain-empty-state"
                      style={{
                        textAlign: 'center',
                        padding: '60px 20px',
                        color: themeStyles.subtextColor,
                      }}
                    >
                      <div
                        style={{
                          maxWidth: '520px',
                          margin: '0 auto',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: '14px',
                        }}
                      >
                        <div
                          style={{
                            width: '48px',
                            height: '48px',
                            borderRadius: '12px',
                            backgroundColor: 'rgba(245, 158, 11, 0.12)',
                            color: '#f59e0b',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <AlertCircle size={24} />
                        </div>
                        <div>
                          <div style={{ fontSize: '15px', fontWeight: 600, color: themeStyles.titleColor, marginBottom: '6px' }}>
                            No Exchange Options Market for {optionChainUnderlying}
                          </div>
                          <div style={{ fontSize: '12px', lineHeight: '18px', color: themeStyles.subtextColor }}>
                            {isNseMode ? (
                              <>
                                NSE India options contracts are currently unavailable or unlisted for {optionChainUnderlying}.{' '}
                                Supported NSE underlyings include:{' '}
                                <strong>NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, NIFTYNXT50, RELIANCE, HDFCBANK, SBIN, INFY, TCS</strong>.
                              </>
                            ) : (
                              <>
                                CoinDCX crypto options do not list contracts for {optionChainUnderlying}.
                                Genuine exchange options are available for: <strong>BTC, ETH, SOL, XRP, AVAX, TRX, and HYPE</strong>.
                              </>
                            )}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '6px' }}>
                          {(isNseMode
                            ? ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'RELIANCE']
                            : ['BTC', 'ETH', 'SOL', 'XRP', 'AVAX']
                          ).map((sym) => (
                            <button
                              key={sym}
                              type="button"
                              data-testid={`opt-empty-switch-${sym.toLowerCase()}`}
                              onClick={() => {
                                handleSelectUnderlying(sym);
                                setSelectedContract(null);
                              }}
                              style={{
                                padding: '6px 14px',
                                fontSize: '12px',
                                fontWeight: 600,
                                backgroundColor: '#2962ff',
                                color: '#ffffff',
                                border: 'none',
                                borderRadius: '6px',
                                cursor: 'pointer',
                                boxShadow: '0 2px 6px rgba(41, 98, 255, 0.35)',
                                transition: 'all 0.15s ease',
                              }}
                            >
                              View {sym} Options
                            </button>
                          ))}
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredStrikes.map((row: OptionStrikeRow) => {
                  const isAtm = row.isAtm;
                  return (
                    <tr
                      key={row.strike}
                      ref={isAtm ? atmRowRef : undefined}
                      data-testid={`opt-row-${row.strike}`}
                      className={`option-chain-row ${isAtm ? 'atm-row' : ''}`}
                      style={{
                        borderBottom: `1px solid ${themeStyles.tableRowBorder}`,
                        backgroundColor: isAtm ? (isDark ? 'rgba(0, 229, 255, 0.08)' : 'rgba(2, 132, 199, 0.08)') : 'transparent',
                        borderTop: isAtm ? `2px solid ${themeStyles.strikeAtmBorder}` : undefined,
                      }}
                    >
                      {/* CALL: OI with Visual Profile Bar */}
                      <td
                        style={{
                          padding: '3px 8px',
                          backgroundColor: row.call.isItm ? 'rgba(8, 153, 129, 0.06)' : undefined,
                          color: row.call.isItm ? themeStyles.titleColor : themeStyles.subtextColor,
                          position: 'relative',
                          overflow: 'hidden',
                        }}
                      >
                        {/* Horizontal OI Profile Bar */}
                        <div
                          style={{
                            position: 'absolute',
                            right: 0,
                            top: 0,
                            bottom: 0,
                            width: `${Math.min(100, Math.round((row.call.oi / maxCallOi) * 100))}%`,
                            backgroundColor: isDark ? 'rgba(8, 153, 129, 0.24)' : 'rgba(8, 153, 129, 0.16)',
                            borderLeft: row.strike === maxCallOiStrike ? '2px solid #089981' : undefined,
                            pointerEvents: 'none',
                            transition: 'width 0.3s ease',
                          }}
                        />
                        <div style={{ position: 'relative', zIndex: 1, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '4px' }}>
                          {row.strike === maxCallOiStrike && (
                            <span
                              title="Major Resistance Wall (Highest Call Open Interest)"
                              style={{
                                fontSize: '8.5px',
                                fontWeight: 600,
                                padding: '1px 3px',
                                borderRadius: '2px',
                                backgroundColor: '#089981',
                                color: '#ffffff',
                                lineHeight: '10px',
                              }}
                            >
                              RES
                            </span>
                          )}
                          <span style={{ fontWeight: 600 }}>
                            {row.call.oi.toLocaleString()}
                          </span>
                        </div>
                      </td>

                      {/* CALL: OI % Change with Buildup Badge (LB / SB / SC / LU) */}
                      <td
                        style={{
                          padding: '3px 6px',
                          backgroundColor: row.call.isItm ? 'rgba(8, 153, 129, 0.06)' : undefined,
                          fontFamily: 'var(--font-ui)',
                          fontSize: '11px',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {formatOiChangePct(row.call, row.strike)}
                      </td>

                      {/* CALL: Volume */}
                      <td
                        style={{
                          padding: '3px 8px',
                          backgroundColor: row.call.isItm ? 'rgba(8, 153, 129, 0.06)' : undefined,
                          color: row.call.isItm ? themeStyles.titleColor : themeStyles.subtextColor,
                        }}
                      >
                        {(row.call.volume ?? 0).toLocaleString()}
                      </td>

                      {/* CALL: IV */}
                      {visibleGreeks.iv && (
                        <td
                          style={{
                            padding: '3px 6px',
                            backgroundColor: row.call.isItm ? 'rgba(8, 153, 129, 0.06)' : undefined,
                            color: row.call.isItm ? themeStyles.titleColor : themeStyles.subtextColor,
                          }}
                        >
                          {row.call.iv}%
                        </td>
                      )}

                      {/* CALL: Delta */}
                      {visibleGreeks.delta && (
                        <td
                          style={{
                            padding: '3px 6px',
                            backgroundColor: row.call.isItm ? 'rgba(8, 153, 129, 0.06)' : undefined,
                            color: '#089981',
                            fontWeight: 600,
                          }}
                          title={`Delta (Δ): Sensitivity to ${currencySymbol}1 underlying price change`}
                        >
                          {row.call.delta}
                        </td>
                      )}

                      {/* CALL: Gamma */}
                      {visibleGreeks.gamma && (
                        <td
                          style={{
                            padding: '3px 6px',
                            backgroundColor: row.call.isItm ? 'rgba(8, 153, 129, 0.06)' : undefined,
                            color: '#f59e0b',
                            fontFamily: 'var(--font-ui)',
                          }}
                          title={`Gamma (Γ): Delta rate of change per ${currencySymbol}1 underlying move`}
                        >
                          {row.call.gamma !== undefined ? row.call.gamma : (data?.spotPrice && data.spotPrice >= 10000 ? 0.0002 : 0.002)}
                        </td>
                      )}

                      {/* CALL: Theta */}
                      {visibleGreeks.theta && (
                        <td
                          style={{
                            padding: '3px 6px',
                            backgroundColor: row.call.isItm ? 'rgba(8, 153, 129, 0.06)' : undefined,
                            color: '#f23645',
                            fontFamily: 'var(--font-ui)',
                          }}
                          title={`Theta (Θ): Daily time decay loss (${currencySymbol}/day)`}
                        >
                          {row.call.theta !== undefined ? row.call.theta : -25.5}
                        </td>
                      )}

                      {/* CALL: Vega */}
                      {visibleGreeks.vega && (
                        <td
                          style={{
                            padding: '3px 6px',
                            backgroundColor: row.call.isItm ? 'rgba(8, 153, 129, 0.06)' : undefined,
                            color: '#818cf8',
                            fontFamily: 'var(--font-ui)',
                          }}
                          title={`Vega (V): ${quoteCurrencyLabel} change per 1% change in IV`}
                        >
                          {row.call.vega !== undefined ? row.call.vega : 10.8}
                        </td>
                      )}

                      {/* CALL: LTP & Quick Buy/Sell Buttons */}
                      <td
                        style={{
                          padding: '3px 6px',
                          borderRight: `1px solid ${themeStyles.containerBorder}`,
                          backgroundColor: row.call.isItm ? 'rgba(8, 153, 129, 0.12)' : undefined,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '3px' }}>
                          <button
                            type="button"
                            className="option-chain-ltp-btn option-chain-ltp-call"
                            style={{
                              border: 'none',
                              cursor: 'pointer',
                              fontWeight: 600,
                              padding: '2px 6px',
                              borderRadius: '4px',
                              backgroundColor: 'rgba(8, 153, 129, 0.14)',
                              color: '#089981',
                              fontFamily: 'inherit',
                              fontSize: 'inherit',
                              transition: 'all 0.15s ease',
                            }}
                            title={`Click to place Paper BUY for ${row.call.symbol}`}
                            onClick={() => handleQuickTrade('BUY', row.call.symbol, row.call.ltp, row.strike, 'CALL', row.call.iv, row.call.delta, row.call.gamma, row.call.theta, row.call.vega)}
                          >
                            {currencySymbol}{formatPrice(row.call.ltp)}
                          </button>
                          <button
                            type="button"
                            data-testid={`opt-buy-call-${row.strike}`}
                            title={`Buy Call @ ${currencySymbol}${row.call.ltp}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleQuickTrade('BUY', row.call.symbol, row.call.ltp, row.strike, 'CALL', row.call.iv, row.call.delta, row.call.gamma, row.call.theta, row.call.vega);
                            }}
                            style={{
                              padding: '1px 5px',
                              fontSize: '10px',
                              fontWeight: 600,
                              borderRadius: '3px',
                              border: '1px solid rgba(8, 153, 129, 0.4)',
                              backgroundColor: 'rgba(8, 153, 129, 0.15)',
                              color: '#089981',
                              cursor: 'pointer',
                              lineHeight: '13px',
                            }}
                          >
                            B
                          </button>
                          <button
                            type="button"
                            data-testid={`opt-sell-call-${row.strike}`}
                            title={`Sell Call @ ${currencySymbol}${row.call.ltp}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleQuickTrade('SELL', row.call.symbol, row.call.ltp, row.strike, 'CALL', row.call.iv, row.call.delta, row.call.gamma, row.call.theta, row.call.vega);
                            }}
                            style={{
                              padding: '1px 5px',
                              fontSize: '10px',
                              fontWeight: 600,
                              borderRadius: '3px',
                              border: '1px solid rgba(242, 54, 69, 0.4)',
                              backgroundColor: 'rgba(242, 54, 69, 0.15)',
                              color: '#f23645',
                              cursor: 'pointer',
                              lineHeight: '13px',
                            }}
                          >
                            S
                          </button>
                          <button
                            type="button"
                            data-testid={`opt-chart-call-${row.strike}`}
                            title={`View ${row.call.symbol} Chart & Greeks`}
                            onClick={(e) => {
                              e.stopPropagation();
                              userManuallySelectedStrikeRef.current = true;
                              setSelectedContract({
                                symbol: row.call.symbol,
                                strike: row.strike,
                                side: 'BUY',
                                type: 'CALL',
                                price: row.call.ltp,
                                iv: row.call.iv,
                                delta: row.call.delta,
                                gamma: row.call.gamma,
                                theta: row.call.theta,
                                vega: row.call.vega,
                              });
                              setOrderPrice(row.call.ltp);
                              setIsOrderPanelOpen(true);
                            }}
                            style={{
                              padding: '1px 4px',
                              fontSize: '10px',
                              fontWeight: 600,
                              borderRadius: '3px',
                              border: '1px solid rgba(41, 98, 255, 0.4)',
                              backgroundColor: 'rgba(41, 98, 255, 0.15)',
                              color: '#2962ff',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              lineHeight: '13px',
                            }}
                          >
                            <BarChart2 size={11} />
                          </button>
                        </div>
                      </td>

                      {/* STRIKE CENTER (Compact Single-Row Layout: [Buy] Strike [ATM] [Sell]) */}
                      <td
                        className="option-chain-strike-cell"
                        style={{
                          padding: '3px 6px',
                          textAlign: 'center',
                          fontWeight: 600,
                          backgroundColor: isAtm ? themeStyles.strikeCellAtmBg : themeStyles.strikeCellBg,
                          color: isAtm ? themeStyles.strikeAtmColor : themeStyles.strikeTextColor,
                          borderLeft: isAtm ? `2px solid ${themeStyles.strikeAtmBorder}` : `1px solid ${themeStyles.containerBorder}`,
                          borderRight: isAtm ? `2px solid ${themeStyles.strikeAtmBorder}` : `1px solid ${themeStyles.containerBorder}`,
                          boxShadow: isAtm
                            ? isDark
                              ? 'inset 0 0 10px rgba(0, 229, 255, 0.15)'
                              : 'inset 0 0 8px rgba(2, 132, 199, 0.12)'
                            : 'none',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                        onClick={() => {
                          userManuallySelectedStrikeRef.current = true;
                          setSelectedContract({
                            symbol: row.call.symbol,
                            strike: row.strike,
                            side: 'BUY',
                            type: 'CALL',
                            price: row.call.ltp,
                            iv: row.call.iv,
                            delta: row.call.delta,
                          });
                          setOrderPrice(row.call.ltp);
                          setIsOrderPanelOpen(true);
                        }}
                        title={`Click to select Strike ${currencySymbol}${formatStrike(row.strike)} for Buy/Sell order`}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
                          <button
                            type="button"
                            data-testid={`opt-strike-buy-${row.strike}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleQuickTrade('BUY', row.call.symbol, row.call.ltp, row.strike, 'CALL', row.call.iv, row.call.delta, row.call.gamma, row.call.theta, row.call.vega);
                            }}
                            title={`Buy Call for strike ${row.strike}`}
                            style={{
                              padding: '1px 4px',
                              fontSize: '9px',
                              fontWeight: 600,
                              borderRadius: '3px',
                              backgroundColor: 'rgba(8, 153, 129, 0.16)',
                              color: '#089981',
                              border: '1px solid rgba(8, 153, 129, 0.35)',
                              cursor: 'pointer',
                              lineHeight: '12px',
                            }}
                          >
                            Buy
                          </button>
                          <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
                            {isAtm && (
                              <span
                                style={{
                                  width: '5px',
                                  height: '5px',
                                  borderRadius: '50%',
                                  backgroundColor: themeStyles.strikeAtmColor,
                                  display: 'inline-block',
                                  boxShadow: `0 0 6px ${themeStyles.strikeAtmColor}`,
                                }}
                                title="At The Money (ATM)"
                              />
                            )}
                            <span style={{ fontSize: isAtm ? '11.5px' : '11px', letterSpacing: '0.02em' }}>
                              {formatStrike(row.strike)}
                            </span>
                            {isAtm && (
                              <span
                                className="option-chain-atm-pill"
                                style={{
                                  backgroundColor: isDark ? 'rgba(0, 229, 255, 0.2)' : 'rgba(2, 132, 199, 0.15)',
                                  color: themeStyles.strikeAtmColor,
                                  border: `1px solid ${isDark ? 'rgba(0, 229, 255, 0.4)' : 'rgba(2, 132, 199, 0.35)'}`,
                                  fontSize: '8.5px',
                                  padding: '0px 4px',
                                  borderRadius: '3px',
                                  fontWeight: 600,
                                  fontFamily: 'var(--font-ui)',
                                  lineHeight: '13px',
                                }}
                              >
                                ATM
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            data-testid={`opt-strike-sell-${row.strike}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleQuickTrade('SELL', row.put.symbol, row.put.ltp, row.strike, 'PUT', row.put.iv, row.put.delta, row.put.gamma, row.put.theta, row.put.vega);
                            }}
                            title={`Sell Put for strike ${row.strike}`}
                            style={{
                              padding: '1px 4px',
                              fontSize: '9px',
                              fontWeight: 600,
                              borderRadius: '3px',
                              backgroundColor: 'rgba(242, 54, 69, 0.16)',
                              color: '#f23645',
                              border: '1px solid rgba(242, 54, 69, 0.35)',
                              cursor: 'pointer',
                              lineHeight: '12px',
                            }}
                          >
                            Sell
                          </button>
                        </div>
                      </td>

                      {/* PUT: Quick Buy/Sell & LTP */}
                      <td
                        style={{
                          padding: '3px 6px',
                          borderLeft: `1px solid ${themeStyles.containerBorder}`,
                          backgroundColor: row.put.isItm ? 'rgba(242, 54, 69, 0.12)' : undefined,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: '3px' }}>
                          <button
                            type="button"
                            data-testid={`opt-buy-put-${row.strike}`}
                            title={`Buy Put @ ${currencySymbol}${row.put.ltp}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleQuickTrade('BUY', row.put.symbol, row.put.ltp, row.strike, 'PUT', row.put.iv, row.put.delta, row.put.gamma, row.put.theta, row.put.vega);
                            }}
                            style={{
                              padding: '1px 5px',
                              fontSize: '10px',
                              fontWeight: 600,
                              borderRadius: '3px',
                              border: '1px solid rgba(8, 153, 129, 0.4)',
                              backgroundColor: 'rgba(8, 153, 129, 0.15)',
                              color: '#089981',
                              cursor: 'pointer',
                              lineHeight: '13px',
                            }}
                          >
                            B
                          </button>
                          <button
                            type="button"
                            data-testid={`opt-sell-put-${row.strike}`}
                            title={`Sell Put @ ${currencySymbol}${row.put.ltp}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleQuickTrade('SELL', row.put.symbol, row.put.ltp, row.strike, 'PUT', row.put.iv, row.put.delta, row.put.gamma, row.put.theta, row.put.vega);
                            }}
                            style={{
                              padding: '1px 5px',
                              fontSize: '10px',
                              fontWeight: 600,
                              borderRadius: '3px',
                              border: '1px solid rgba(242, 54, 69, 0.4)',
                              backgroundColor: 'rgba(242, 54, 69, 0.15)',
                              color: '#f23645',
                              cursor: 'pointer',
                              lineHeight: '13px',
                            }}
                          >
                            S
                          </button>
                          <button
                            type="button"
                            data-testid={`opt-chart-put-${row.strike}`}
                            title={`View ${row.put.symbol} Chart & Greeks`}
                            onClick={(e) => {
                              e.stopPropagation();
                              userManuallySelectedStrikeRef.current = true;
                              setSelectedContract({
                                symbol: row.put.symbol,
                                strike: row.strike,
                                side: 'BUY',
                                type: 'PUT',
                                price: row.put.ltp,
                                iv: row.put.iv,
                                delta: row.put.delta,
                                gamma: row.put.gamma,
                                theta: row.put.theta,
                                vega: row.put.vega,
                              });
                              setOrderPrice(row.put.ltp);
                              setIsOrderPanelOpen(true);
                            }}
                            style={{
                              padding: '1px 4px',
                              fontSize: '10px',
                              fontWeight: 600,
                              borderRadius: '3px',
                              border: '1px solid rgba(41, 98, 255, 0.4)',
                              backgroundColor: 'rgba(41, 98, 255, 0.15)',
                              color: '#2962ff',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              lineHeight: '13px',
                            }}
                          >
                            <BarChart2 size={11} />
                          </button>
                          <button
                            type="button"
                            className="option-chain-ltp-btn option-chain-ltp-put"
                            style={{
                              border: 'none',
                              cursor: 'pointer',
                              fontWeight: 600,
                              padding: '2px 6px',
                              borderRadius: '4px',
                              backgroundColor: 'rgba(242, 54, 69, 0.14)',
                              color: '#f23645',
                              fontFamily: 'inherit',
                              fontSize: 'inherit',
                              transition: 'all 0.15s ease',
                            }}
                            title={`Click to place Paper SELL for ${row.put.symbol}`}
                            onClick={() => handleQuickTrade('SELL', row.put.symbol, row.put.ltp, row.strike, 'PUT', row.put.iv, row.put.delta, row.put.gamma, row.put.theta, row.put.vega)}
                          >
                            {currencySymbol}{formatPrice(row.put.ltp)}
                          </button>
                        </div>
                      </td>

                      {/* PUT: Vega */}
                      {visibleGreeks.vega && (
                        <td
                          style={{
                            padding: '3px 6px',
                            backgroundColor: row.put.isItm ? 'rgba(242, 54, 69, 0.06)' : undefined,
                            color: '#818cf8',
                            fontFamily: 'var(--font-ui)',
                          }}
                          title={`Vega (V): ${quoteCurrencyLabel} change per 1% change in IV`}
                        >
                          {row.put.vega !== undefined ? row.put.vega : 10.8}
                        </td>
                      )}

                      {/* PUT: Theta */}
                      {visibleGreeks.theta && (
                        <td
                          style={{
                            padding: '3px 6px',
                            backgroundColor: row.put.isItm ? 'rgba(242, 54, 69, 0.06)' : undefined,
                            color: '#f23645',
                            fontFamily: 'var(--font-ui)',
                          }}
                          title={`Theta (Θ): Daily time decay loss (${currencySymbol}/day)`}
                        >
                          {row.put.theta !== undefined ? row.put.theta : -25.5}
                        </td>
                      )}

                      {/* PUT: Gamma */}
                      {visibleGreeks.gamma && (
                        <td
                          style={{
                            padding: '3px 6px',
                            backgroundColor: row.put.isItm ? 'rgba(242, 54, 69, 0.06)' : undefined,
                            color: '#f59e0b',
                            fontFamily: 'var(--font-ui)',
                          }}
                          title={`Gamma (Γ): Delta rate of change per ${currencySymbol}1 underlying move`}
                        >
                          {row.put.gamma !== undefined ? row.put.gamma : (data?.spotPrice && data.spotPrice >= 10000 ? 0.0002 : 0.002)}
                        </td>
                      )}

                      {/* PUT: Delta */}
                      {visibleGreeks.delta && (
                        <td
                          style={{
                            padding: '3px 6px',
                            backgroundColor: row.put.isItm ? 'rgba(242, 54, 69, 0.06)' : undefined,
                            color: '#f23645',
                            fontWeight: 600,
                          }}
                          title={`Delta (Δ): Sensitivity to ${currencySymbol}1 underlying price change`}
                        >
                          {row.put.delta}
                        </td>
                      )}

                      {/* PUT: IV */}
                      {visibleGreeks.iv && (
                        <td
                          style={{
                            padding: '3px 6px',
                            backgroundColor: row.put.isItm ? 'rgba(242, 54, 69, 0.06)' : undefined,
                            color: row.put.isItm ? themeStyles.titleColor : themeStyles.subtextColor,
                          }}
                        >
                          {row.put.iv}%
                        </td>
                      )}

                      {/* PUT: Volume */}
                      <td
                        style={{
                          padding: '3px 8px',
                          backgroundColor: row.put.isItm ? 'rgba(242, 54, 69, 0.06)' : undefined,
                          color: row.put.isItm ? themeStyles.titleColor : themeStyles.subtextColor,
                        }}
                      >
                        {(row.put.volume ?? 0).toLocaleString()}
                      </td>

                      {/* PUT: OI % Change with Buildup Badge (LB / SB / SC / LU) */}
                      <td
                        style={{
                          padding: '3px 6px',
                          backgroundColor: row.put.isItm ? 'rgba(242, 54, 69, 0.06)' : undefined,
                          fontFamily: 'var(--font-ui)',
                          fontSize: '11px',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {formatOiChangePct(row.put, row.strike)}
                      </td>

                      {/* PUT: OI with Visual Profile Bar */}
                      <td
                        style={{
                          padding: '3px 8px',
                          backgroundColor: row.put.isItm ? 'rgba(242, 54, 69, 0.06)' : undefined,
                          color: row.put.isItm ? themeStyles.titleColor : themeStyles.subtextColor,
                          position: 'relative',
                          overflow: 'hidden',
                        }}
                      >
                        {/* Horizontal OI Profile Bar */}
                        <div
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: `${Math.min(100, Math.round((row.put.oi / maxPutOi) * 100))}%`,
                            backgroundColor: isDark ? 'rgba(242, 54, 69, 0.24)' : 'rgba(242, 54, 69, 0.16)',
                            borderRight: row.strike === maxPutOiStrike ? '2px solid #f23645' : undefined,
                            pointerEvents: 'none',
                            transition: 'width 0.3s ease',
                          }}
                        />
                        <div style={{ position: 'relative', zIndex: 1, display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: '4px' }}>
                          <span style={{ fontWeight: 600 }}>
                            {row.put.oi.toLocaleString()}
                          </span>
                          {row.strike === maxPutOiStrike && (
                            <span
                              title="Major Support Wall (Highest Put Open Interest)"
                              style={{
                                fontSize: '8.5px',
                                fontWeight: 600,
                                padding: '1px 3px',
                                borderRadius: '2px',
                                backgroundColor: '#f23645',
                                color: '#ffffff',
                                lineHeight: '10px',
                              }}
                            >
                              SUP
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            </table>
          </div>
          ) : viewMode === 'payoff' ? (
            <OptionChainPayoffBuilderView
              data={data}
              underlying={optionChainUnderlying}
              currencySymbol={currencySymbol}
              isDark={isDark}
            />
          ) : viewMode === 'pcr' ? (
            <OptionPcrChartView
              data={data}
              strikes={filteredStrikes}
              strikeRange={strikeRange}
              onChangeStrikeRange={(nextRange) => setStrikeRange(nextRange)}
              underlying={optionChainUnderlying}
              currencySymbol={currencySymbol}
              isDark={isDark}
              onSelectStrike={(row) => {
                userManuallySelectedStrikeRef.current = true;
                setSelectedContract({
                  symbol: row.call.symbol,
                  strike: row.strike,
                  side: 'BUY',
                  type: 'CALL',
                  price: row.call.ltp,
                  iv: row.call.iv,
                  delta: row.call.delta,
                  gamma: row.call.gamma,
                  theta: row.call.theta,
                  vega: row.call.vega,
                });
                setOrderPrice(row.call.ltp);
                setIsOrderPanelOpen(true);
              }}
            />
          ) : viewMode === 'chart' ? (
            /* OI Chart View */
            <div
              className="option-chain-chart-container"
              data-testid="option-chain-chart-container"
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                overflowY: 'auto',
                backgroundColor: themeStyles.containerBg,
                padding: '14px 18px',
                gap: '12px',
              }}
            >
              {/* Sub-toolbar */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '10px',
                  padding: '8px 14px',
                  backgroundColor: isDark ? '#151924' : '#f8fafc',
                  borderRadius: '8px',
                  border: `1px solid ${themeStyles.containerBorder}`,
                }}
              >
                {/* Metric Selector & Strike Range */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      backgroundColor: isDark ? '#1e2433' : '#e2e8f0',
                      borderRadius: '6px',
                      padding: '2px',
                      gap: '2px',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="opt-chart-metric-oi"
                      onClick={() => setChartMetric('oi')}
                      style={{
                        padding: '4px 10px',
                        fontSize: '11px',
                        fontWeight: 600,
                        borderRadius: '4px',
                        border: 'none',
                        cursor: 'pointer',
                        backgroundColor: chartMetric === 'oi' ? '#2962ff' : 'transparent',
                        color: chartMetric === 'oi' ? '#ffffff' : themeStyles.subtextColor,
                        transition: 'all 0.15s ease',
                      }}
                    >
                      Total OI
                    </button>
                    <button
                      type="button"
                      data-testid="opt-chart-metric-chg"
                      onClick={() => setChartMetric('oiChange')}
                      style={{
                        padding: '4px 10px',
                        fontSize: '11px',
                        fontWeight: 600,
                        borderRadius: '4px',
                        border: 'none',
                        cursor: 'pointer',
                        backgroundColor: chartMetric === 'oiChange' ? '#2962ff' : 'transparent',
                        color: chartMetric === 'oiChange' ? '#ffffff' : themeStyles.subtextColor,
                        transition: 'all 0.15s ease',
                      }}
                    >
                      OI Change
                    </button>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: themeStyles.subtextColor }}>
                    <span>Strikes:</span>
                    <select
                      value={strikeRange}
                      onChange={(e) => setStrikeRange(e.target.value as '10' | '20' | '50' | 'all')}
                      style={{
                        backgroundColor: themeStyles.inputBg,
                        border: `1px solid ${themeStyles.inputBorder}`,
                        borderRadius: '4px',
                        color: themeStyles.inputText,
                        fontSize: '11px',
                        padding: '2px 6px',
                        outline: 'none',
                      }}
                    >
                      <option value="10">10 Strikes</option>
                      <option value="20">20 Strikes</option>
                      <option value="50">50 Strikes</option>
                      <option value="all">{data?.strikes?.length ? `All Strikes (${data.strikes.length})` : 'All Strikes'}</option>
                    </select>
                  </div>
                </div>

                {/* Legend Chips */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '11px', fontWeight: 600 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '10px', height: '10px', backgroundColor: '#089981', borderRadius: '2px', display: 'inline-block' }} />
                    <span style={{ color: '#089981' }}>Call OI (Resistance)</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '10px', height: '10px', backgroundColor: '#f23645', borderRadius: '2px', display: 'inline-block' }} />
                    <span style={{ color: '#f23645' }}>Put OI (Support)</span>
                  </div>
                  {data?.maxPainStrike && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                      <span style={{ width: '10px', height: '10px', backgroundColor: '#8b5cf6', borderRadius: '2px', display: 'inline-block' }} />
                      <span style={{ color: '#8b5cf6' }}>Max Pain ({currencySymbol}{formatStrike(data.maxPainStrike)})</span>
                    </div>
                  )}
                  {data?.spotPrice && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                      <span style={{ width: '10px', height: '2px', backgroundColor: '#00e5ff', display: 'inline-block' }} />
                      <span style={{ color: '#00e5ff' }}>Spot ({currencySymbol}{formatPrice(data.spotPrice)})</span>
                    </div>
                  )}
                </div>
              </div>

              {/* SVG Visual Bar Chart Canvas */}
              {(() => {
                const strikesList = filteredStrikes;
                const N = strikesList.length;
                const svgWidth = Math.max(760, N * 54);
                const svgHeight = 310;
                const margin = { top: 38, right: 30, bottom: 46, left: 60 };
                const plotW = svgWidth - margin.left - margin.right;
                const plotH = svgHeight - margin.top - margin.bottom;
                const slotW = plotW / Math.max(1, N);
                const barW = Math.max(8, Math.min(18, slotW * 0.36));

                const maxPlotVal = Math.max(
                  10,
                  ...strikesList.map((s) =>
                    chartMetric === 'oi'
                      ? Math.max(s.call.oi, s.put.oi)
                      : Math.max(Math.abs(s.call.oiChange ?? 0), Math.abs(s.put.oiChange ?? 0))
                  )
                );

                const atmIdx = strikesList.findIndex((s) => s.isAtm);
                const maxPainIdx = strikesList.findIndex((s) => s.strike === data?.maxPainStrike);
                const hoveredRow = hoveredChartStrike ? strikesList.find((s) => s.strike === hoveredChartStrike) : null;

                return (
                  <div
                    style={{
                      backgroundColor: isDark ? '#151924' : '#ffffff',
                      borderRadius: '8px',
                      border: `1px solid ${themeStyles.containerBorder}`,
                      padding: '12px 14px',
                      position: 'relative',
                    }}
                  >
                    {/* Hover Inspector Tooltip Strip */}
                    <div
                      style={{
                        minHeight: '26px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: '11px',
                        fontFamily: 'var(--font-ui)',
                        color: themeStyles.subtextColor,
                        borderBottom: `1px solid ${themeStyles.containerBorder}`,
                        paddingBottom: '8px',
                        marginBottom: '8px',
                      }}
                    >
                      {hoveredRow ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, color: hoveredRow.isAtm ? '#00e5ff' : themeStyles.titleColor }}>
                            Strike: {currencySymbol}{formatStrike(hoveredRow.strike)} {hoveredRow.isAtm ? '(ATM)' : ''}
                          </span>
                          <span style={{ color: '#089981', fontWeight: 600 }}>
                            Call OI: {hoveredRow.call.oi.toLocaleString()} (Chg: {hoveredRow.call.oiChange >= 0 ? '+' : ''}{hoveredRow.call.oiChange})
                          </span>
                          <span style={{ color: '#f23645', fontWeight: 600 }}>
                            Put OI: {hoveredRow.put.oi.toLocaleString()} (Chg: {hoveredRow.put.oiChange >= 0 ? '+' : ''}{hoveredRow.put.oiChange})
                          </span>
                          <span>
                            PCR:{' '}
                            {hoveredRow.call.oi > 0
                              ? (hoveredRow.put.oi / hoveredRow.call.oi).toFixed(2)
                              : hoveredRow.put.oi > 0
                                ? '∞'
                                : '0.00'}
                          </span>
                          <span style={{ color: '#2962ff', fontSize: '10.5px' }}>
                            (Click bar to trade in Ticket Drawer)
                          </span>
                        </div>
                      ) : (
                        <span>Hover over any strike bar for detailed Call/Put OI analysis & PCR metrics</span>
                      )}
                      <span style={{ fontSize: '10px', color: themeStyles.subtextColor }}>
                        Unit: {optionChainUnderlying} Contracts
                      </span>
                    </div>

                    {/* SVG Chart */}
                    <div style={{ overflowX: 'auto', width: '100%' }}>
                      <svg
                        data-testid="option-chain-oi-svg"
                        width={svgWidth}
                        height={svgHeight}
                        style={{ display: 'block', overflow: 'visible' }}
                      >
                        {/* Horizontal Gridlines */}
                        {[0.25, 0.5, 0.75, 1.0].map((step) => {
                          const yPos = margin.top + plotH - step * plotH;
                          return (
                            <g key={step}>
                              <line
                                x1={margin.left}
                                y1={yPos}
                                x2={margin.left + plotW}
                                y2={yPos}
                                stroke={isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.07)'}
                                strokeDasharray="3 3"
                              />
                              <text
                                x={margin.left - 8}
                                y={yPos + 3.5}
                                textAnchor="end"
                                fill={themeStyles.subtextColor}
                                fontSize="10"
                                fontFamily="var(--font-ui)"
                              >
                                {Math.round(step * maxPlotVal).toLocaleString()}
                              </text>
                            </g>
                          );
                        })}

                        {/* Baseline */}
                        <line
                          x1={margin.left}
                          y1={margin.top + plotH}
                          x2={margin.left + plotW}
                          y2={margin.top + plotH}
                          stroke={themeStyles.containerBorder}
                          strokeWidth="1.5"
                        />

                        {/* Max Pain Vertical Indicator Line */}
                        {maxPainIdx !== -1 && (
                          <g>
                            {(() => {
                              const mpX = margin.left + (maxPainIdx + 0.5) * slotW;
                              return (
                                <>
                                  <line
                                    x1={mpX}
                                    y1={margin.top}
                                    x2={mpX}
                                    y2={margin.top + plotH}
                                    stroke="#8b5cf6"
                                    strokeWidth="1.5"
                                    strokeDasharray="4 3"
                                  />
                                  <rect
                                    x={mpX - 35}
                                    y={margin.top - 26}
                                    width="70"
                                    height="18"
                                    rx="3"
                                    fill="#8b5cf6"
                                  />
                                  <text
                                    x={mpX}
                                    y={margin.top - 14}
                                    textAnchor="middle"
                                    fill="#ffffff"
                                    fontSize="9.5"
                                    fontWeight={600}
                                    fontFamily="var(--font-ui)"
                                  >
                                    MAX PAIN
                                  </text>
                                </>
                              );
                            })()}
                          </g>
                        )}

                        {/* ATM / Spot Price Vertical Indicator Line */}
                        {atmIdx !== -1 && (
                          <g>
                            {(() => {
                              const spotX = margin.left + (atmIdx + 0.5) * slotW;
                              return (
                                <>
                                  <line
                                    x1={spotX}
                                    y1={margin.top}
                                    x2={spotX}
                                    y2={margin.top + plotH}
                                    stroke="#00e5ff"
                                    strokeWidth="1.5"
                                    strokeDasharray="4 3"
                                  />
                                  <rect
                                    x={spotX - 30}
                                    y={margin.top - 26}
                                    width="60"
                                    height="18"
                                    rx="3"
                                    fill={isDark ? '#00e5ff' : '#0284c7'}
                                  />
                                  <text
                                    x={spotX}
                                    y={margin.top - 14}
                                    textAnchor="middle"
                                    fill={isDark ? '#000000' : '#ffffff'}
                                    fontSize="9.5"
                                    fontWeight={600}
                                    fontFamily="var(--font-ui)"
                                  >
                                    SPOT
                                  </text>
                                </>
                              );
                            })()}
                          </g>
                        )}

                        {/* Dual Vertical Bars per Strike */}
                        {strikesList.map((s, i) => {
                          const xCenter = margin.left + (i + 0.5) * slotW;
                          const isHovered = hoveredChartStrike === s.strike;

                          const callVal = chartMetric === 'oi' ? s.call.oi : Math.abs(s.call.oiChange ?? 0);
                          const putVal = chartMetric === 'oi' ? s.put.oi : Math.abs(s.put.oiChange ?? 0);

                          const callH = Math.max(3, (callVal / maxPlotVal) * plotH);
                          const putH = Math.max(3, (putVal / maxPlotVal) * plotH);

                          const callX = xCenter - barW - 1.5;
                          const putX = xCenter + 1.5;

                          const callY = margin.top + plotH - callH;
                          const putY = margin.top + plotH - putH;

                          return (
                            <g
                              key={s.strike}
                              onMouseEnter={() => setHoveredChartStrike(s.strike)}
                              onMouseLeave={() => setHoveredChartStrike(null)}
                            >
                              {/* Slot Background Highlight on Hover / ATM */}
                              <rect
                                x={xCenter - slotW * 0.46}
                                y={margin.top}
                                width={slotW * 0.92}
                                height={plotH}
                                fill={
                                  isHovered
                                    ? 'rgba(41, 98, 255, 0.08)'
                                    : s.isAtm
                                    ? isDark
                                      ? 'rgba(0, 229, 255, 0.05)'
                                      : 'rgba(2, 132, 199, 0.05)'
                                    : 'transparent'
                                }
                                rx="3"
                                style={{ cursor: 'pointer' }}
                              />

                              {/* Call Bar (Green) */}
                              <rect
                                x={callX}
                                y={callY}
                                width={barW}
                                height={callH}
                                fill="#089981"
                                rx="2"
                                style={{
                                  cursor: 'pointer',
                                  transition: 'all 0.15s ease',
                                  opacity: isHovered || !hoveredChartStrike ? 1.0 : 0.6,
                                }}
                                onClick={() => {
                                  userManuallySelectedStrikeRef.current = true;
                                  setSelectedContract({
                                    symbol: s.call.symbol,
                                    strike: s.strike,
                                    side: 'BUY',
                                    type: 'CALL',
                                    price: s.call.ltp,
                                    iv: s.call.iv,
                                    delta: s.call.delta,
                                    gamma: s.call.gamma,
                                    theta: s.call.theta,
                                    vega: s.call.vega,
                                  });
                                  setOrderPrice(s.call.ltp);
                                  if (s.call.ltp > 0) {
                                    publishOptionTicker(s.call.symbol, s.call.ltp);
                                  }
                                  setIsOrderPanelOpen(true);
                                }}
                              >
                                <title>{`Call OI: ${(s.call.oi ?? 0).toLocaleString()} (Click to open in Ticket Drawer)`}</title>
                              </rect>

                              {/* Put Bar (Red) */}
                              <rect
                                x={putX}
                                y={putY}
                                width={barW}
                                height={putH}
                                fill="#f23645"
                                rx="2"
                                style={{
                                  cursor: 'pointer',
                                  transition: 'all 0.15s ease',
                                  opacity: isHovered || !hoveredChartStrike ? 1.0 : 0.6,
                                }}
                                onClick={() => {
                                  userManuallySelectedStrikeRef.current = true;
                                  setSelectedContract({
                                    symbol: s.put.symbol,
                                    strike: s.strike,
                                    side: 'SELL',
                                    type: 'PUT',
                                    price: s.put.ltp,
                                    iv: s.put.iv,
                                    delta: s.put.delta,
                                    gamma: s.put.gamma,
                                    theta: s.put.theta,
                                    vega: s.put.vega,
                                  });
                                  setOrderPrice(s.put.ltp);
                                  if (s.put.ltp > 0) {
                                    publishOptionTicker(s.put.symbol, s.put.ltp);
                                  }
                                  setIsOrderPanelOpen(true);
                                }}
                              >
                                <title>{`Put OI: ${(s.put.oi ?? 0).toLocaleString()} (Click to open in Ticket Drawer)`}</title>
                              </rect>

                              {/* RES Badge above Call Bar */}
                              {s.strike === maxCallOiStrike && (
                                <g>
                                  <rect
                                    x={callX - 4}
                                    y={callY - 15}
                                    width={barW + 8}
                                    height="12"
                                    rx="2"
                                    fill="#089981"
                                  />
                                  <text
                                    x={callX + barW / 2}
                                    y={callY - 5.5}
                                    textAnchor="middle"
                                    fill="#ffffff"
                                    fontSize="8"
                                    fontWeight={600}
                                  >
                                    RES
                                  </text>
                                </g>
                              )}

                              {/* SUP Badge above Put Bar */}
                              {s.strike === maxPutOiStrike && (
                                <g>
                                  <rect
                                    x={putX - 4}
                                    y={putY - 15}
                                    width={barW + 8}
                                    height="12"
                                    rx="2"
                                    fill="#f23645"
                                  />
                                  <text
                                    x={putX + barW / 2}
                                    y={putY - 5.5}
                                    textAnchor="middle"
                                    fill="#ffffff"
                                    fontSize="8"
                                    fontWeight={600}
                                  >
                                    SUP
                                  </text>
                                </g>
                              )}

                              {/* X-Axis Strike Label */}
                              <text
                                x={xCenter}
                                y={margin.top + plotH + 18}
                                textAnchor="middle"
                                fill={
                                  s.isAtm
                                    ? isDark
                                      ? '#00e5ff'
                                      : '#0284c7'
                                    : isHovered
                                    ? themeStyles.titleColor
                                    : themeStyles.textColor
                                }
                                fontSize="11"
                                fontWeight={s.isAtm ? '800' : '500'}
                                fontFamily="var(--font-ui)"
                              >
                                {formatStrike(s.strike)}
                              </text>
                              {s.isAtm && (
                                <circle
                                  cx={xCenter}
                                  cy={margin.top + plotH + 28}
                                  r="2.5"
                                  fill={isDark ? '#00e5ff' : '#0284c7'}
                                />
                              )}
                            </g>
                          );
                        })}
                      </svg>
                    </div>
                  </div>
                );
              })()}

              {/* PCR Trend & Settlement Analytics Dashboard Cards */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
                {/* Card 1: Put-Call Ratio (PCR) Trend */}
                <div
                  style={{
                    backgroundColor: isDark ? '#151924' : '#ffffff',
                    borderRadius: '8px',
                    padding: '12px 16px',
                    border: `1px solid ${themeStyles.containerBorder}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: '12px', fontWeight: 600, color: themeStyles.titleColor, display: 'flex', alignItems: 'center', gap: '5px' }}>
                      <TrendingUp size={14} color="#2962ff" />
                      Put-Call Ratio (PCR)
                    </span>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 600,
                        padding: '2px 8px',
                        borderRadius: '4px',
                        backgroundColor: pcrSentiment.bg,
                        color: pcrSentiment.color,
                      }}
                    >
                      {pcrSentiment.label}
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
                    <span style={{ fontSize: '22px', fontWeight: 600, fontFamily: 'var(--font-ui)', color: themeStyles.titleColor }}>
                      {currentPcr.toFixed(2)}
                    </span>
                    <span style={{ fontSize: '11px', color: themeStyles.subtextColor }}>
                      (Put OI: {data?.totalPutOi?.toLocaleString() ?? '---'} / Call OI: {data?.totalCallOi?.toLocaleString() ?? '---'})
                    </span>
                  </div>

                  {/* Expiry Quick Switcher Chips (Active expiry shows genuine PCR; other expiries show DTE without synthetic PCR fabrication) */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: '4px' }}>
                    <span style={{ fontSize: '10px', color: themeStyles.subtextColor }}>Expiries:</span>
                    {(data?.availableExpiriesMeta ?? []).slice(0, 6).map((exp) => {
                      const isThis = (optionChainExpiry || data?.selectedExpiry) === exp.code;
                      return (
                        <button
                          key={exp.code}
                          type="button"
                          onClick={() => setOptionChainExpiry(exp.code)}
                          title={isThis ? `Active expiry ${exp.formatted} (PCR: ${currentPcr.toFixed(2)})` : `Switch to ${exp.formatted} (${exp.dte}d)`}
                          style={{
                            padding: '2px 6px',
                            fontSize: '10px',
                            fontFamily: 'var(--font-ui)',
                            fontWeight: 600,
                            borderRadius: '4px',
                            border: isThis ? '1px solid #2962ff' : `1px solid ${themeStyles.inputBorder}`,
                            backgroundColor: isThis ? 'rgba(41, 98, 255, 0.2)' : 'transparent',
                            color: isThis ? '#2962ff' : themeStyles.subtextColor,
                            cursor: 'pointer',
                          }}
                        >
                          {exp.label || exp.code}{isThis ? `: ${currentPcr.toFixed(2)}` : ` (${Math.round(exp.dte)}d)`}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Card 2: Max Pain Theory Settlement */}
                <div
                  style={{
                    backgroundColor: isDark ? '#151924' : '#ffffff',
                    borderRadius: '8px',
                    padding: '12px 16px',
                    border: `1px solid ${themeStyles.containerBorder}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: '12px', fontWeight: 600, color: themeStyles.titleColor }}>
                      Max Pain Strike
                    </span>
                    <span
                      style={{
                        fontSize: '10px',
                        fontWeight: 600,
                        padding: '2px 6px',
                        borderRadius: '4px',
                        backgroundColor: 'rgba(139, 92, 246, 0.15)',
                        color: '#8b5cf6',
                      }}
                    >
                      Options Expiry Anchor
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
                    <span style={{ fontSize: '22px', fontWeight: 600, fontFamily: 'var(--font-ui)', color: '#8b5cf6' }}>
                      {currencySymbol}{data?.maxPainStrike ? formatStrike(data.maxPainStrike) : '---'}
                    </span>
                    {data?.spotPrice && data?.maxPainStrike && (
                      <span style={{ fontSize: '11px', color: themeStyles.subtextColor }}>
                        ({data.maxPainStrike >= data.spotPrice ? '+' : ''}
                        {(((data.maxPainStrike - data.spotPrice) / data.spotPrice) * 100).toFixed(2)}% vs Spot)
                      </span>
                    )}
                  </div>

                  <span style={{ fontSize: '10.5px', color: themeStyles.subtextColor, lineHeight: '14px' }}>
                    Option sellers face minimum combined financial payout at this strike; spot price tends to be drawn toward Max Pain near expiration.
                  </span>
                </div>

                {/* Card 3: Net Open Interest Distribution */}
                <div
                  style={{
                    backgroundColor: isDark ? '#151924' : '#ffffff',
                    borderRadius: '8px',
                    padding: '12px 16px',
                    border: `1px solid ${themeStyles.containerBorder}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: '12px', fontWeight: 600, color: themeStyles.titleColor }}>
                      OI Distribution (Calls vs Puts)
                    </span>
                    <span style={{ fontSize: '11px', fontWeight: 600, color: themeStyles.subtextColor }}>
                      {data?.selectedExpiry}
                    </span>
                  </div>

                  {/* Progress Bar */}
                  <div style={{ height: '8px', borderRadius: '4px', backgroundColor: 'rgba(242, 54, 69, 0.3)', overflow: 'hidden', display: 'flex' }}>
                    <div
                      style={{
                        width: `${callSharePct}%`,
                        backgroundColor: '#089981',
                        transition: 'width 0.3s ease',
                      }}
                      title={`Calls: ${callSharePct.toFixed(1)}%`}
                    />
                    <div
                      style={{
                        width: `${100 - callSharePct}%`,
                        backgroundColor: '#f23645',
                        transition: 'width 0.3s ease',
                      }}
                      title={`Puts: ${(100 - callSharePct).toFixed(1)}%`}
                    />
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', fontFamily: 'var(--font-ui)' }}>
                    <span style={{ color: '#089981', fontWeight: 600 }}>
                      Calls: {callSharePct.toFixed(1)}% ({data?.totalCallOi?.toLocaleString()} {data?.underlying || optionChainUnderlying || 'BTC'})
                    </span>
                    <span style={{ color: '#f23645', fontWeight: 600 }}>
                      Puts: {(100 - callSharePct).toFixed(1)}% ({data?.totalPutOi?.toLocaleString()} {data?.underlying || optionChainUnderlying || 'BTC'})
                    </span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* Option Premium Candlestick Chart View */
            <div
              className="option-chain-premium-container"
              data-testid="option-chain-premium-container"
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                overflowY: 'auto',
                backgroundColor: themeStyles.containerBg,
                padding: '16px 20px',
                gap: '14px',
              }}
            >
              {/* Premium Chart Controls Bar */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '10px',
                  padding: '10px 16px',
                  backgroundColor: isDark ? '#151924' : '#f8fafc',
                  borderRadius: '8px',
                  border: `1px solid ${themeStyles.containerBorder}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '11px', fontWeight: 600, color: themeStyles.subtextColor, textTransform: 'uppercase' }}>
                    Strike:
                  </span>
                  <select
                    data-testid="opt-premium-strike-select"
                    value={selectedContract?.strike ?? (data?.strikes?.find((s) => s.isAtm)?.strike ?? data?.strikes?.[Math.floor(data?.strikes?.length / 2)]?.strike ?? 0)}
                    onChange={(e) => {
                      userManuallySelectedStrikeRef.current = true;
                      const strikeNum = Number(e.target.value);
                      const row = data?.strikes.find((s) => s.strike === strikeNum);
                      if (row) {
                        const isCall = selectedContract ? selectedContract.type === 'CALL' : true;
                        const c = isCall ? row.call : row.put;
                        setSelectedContract({
                          symbol: c.symbol,
                          strike: row.strike,
                          type: isCall ? 'CALL' : 'PUT',
                          side: 'BUY',
                          price: c.ltp,
                          iv: c.iv,
                          delta: c.delta,
                          gamma: c.gamma,
                          theta: c.theta,
                          vega: c.vega,
                        });
                      }
                    }}
                    style={{
                      backgroundColor: isDark ? '#1e2433' : '#ffffff',
                      color: themeStyles.titleColor,
                      border: `1px solid ${themeStyles.containerBorder}`,
                      borderRadius: '5px',
                      padding: '4px 8px',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {data?.strikes.map((s) => (
                      <option key={s.strike} value={s.strike}>
                        {currencySymbol}{formatStrike(s.strike)} {s.isAtm ? '(ATM)' : ''}
                      </option>
                    ))}
                  </select>

                  {/* Side Switcher (CALL / PUT) */}
                  <div
                    style={{
                      display: 'inline-flex',
                      backgroundColor: isDark ? '#1e2433' : '#e2e8f0',
                      borderRadius: '6px',
                      padding: '2px',
                      gap: '2px',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="opt-premium-side-call"
                      onClick={() => {
                        userManuallySelectedStrikeRef.current = true;
                        const curStrike = selectedContract?.strike ?? (data?.strikes?.find((s) => s.isAtm)?.strike ?? data?.strikes?.[Math.floor((data?.strikes?.length || 1) / 2)]?.strike);
                        const row = data?.strikes.find((s) => s.strike === curStrike);
                        if (row) {
                          setSelectedContract({
                            symbol: row.call.symbol,
                            strike: row.strike,
                            type: 'CALL',
                            side: 'BUY',
                            price: row.call.ltp,
                            iv: row.call.iv,
                            delta: row.call.delta,
                            gamma: row.call.gamma,
                            theta: row.call.theta,
                            vega: row.call.vega,
                          });
                        }
                      }}
                      style={{
                        padding: '4px 12px',
                        fontSize: '11px',
                        fontWeight: 600,
                        borderRadius: '4px',
                        border: 'none',
                        cursor: 'pointer',
                        backgroundColor: (selectedContract?.type ?? 'CALL') === 'CALL' ? '#089981' : 'transparent',
                        color: (selectedContract?.type ?? 'CALL') === 'CALL' ? '#ffffff' : themeStyles.subtextColor,
                      }}
                    >
                      CALL
                    </button>
                    <button
                      type="button"
                      data-testid="opt-premium-side-put"
                      onClick={() => {
                        userManuallySelectedStrikeRef.current = true;
                        const curStrike = selectedContract?.strike ?? (data?.strikes?.find((s) => s.isAtm)?.strike ?? data?.strikes?.[Math.floor((data?.strikes?.length || 1) / 2)]?.strike);
                        const row = data?.strikes.find((s) => s.strike === curStrike);
                        if (row) {
                          setSelectedContract({
                            symbol: row.put.symbol,
                            strike: row.strike,
                            type: 'PUT',
                            side: 'BUY',
                            price: row.put.ltp,
                            iv: row.put.iv,
                            delta: row.put.delta,
                            gamma: row.put.gamma,
                            theta: row.put.theta,
                            vega: row.put.vega,
                          });
                        }
                      }}
                      style={{
                        padding: '4px 12px',
                        fontSize: '11px',
                        fontWeight: 600,
                        borderRadius: '4px',
                        border: 'none',
                        cursor: 'pointer',
                        backgroundColor: selectedContract?.type === 'PUT' ? '#f23645' : 'transparent',
                        color: selectedContract?.type === 'PUT' ? '#ffffff' : themeStyles.subtextColor,
                      }}
                    >
                      PUT
                    </button>
                  </div>
                </div>

                {/* Expiry Badge */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span
                    style={{
                      fontSize: '11px',
                      fontWeight: 600,
                      padding: '3px 8px',
                      borderRadius: '4px',
                      backgroundColor: isDark ? '#232936' : '#e2e8f0',
                      color: themeStyles.subtextColor,
                    }}
                  >
                    Expiry: <strong style={{ color: themeStyles.titleColor }}>{optionChainExpiry || data?.selectedExpiry}</strong>
                  </span>
                </div>
              </div>

              {/* Main Premium Candlestick Chart Slot */}
              {(() => {
                const activeContract = selectedContract || (() => {
                  const atm = data?.strikes.find((s) => s.isAtm) || data?.strikes?.[Math.floor((data?.strikes?.length || 1) / 2)];
                  if (!atm) return null;
                  return {
                    symbol: atm.call.symbol,
                    strike: atm.strike,
                    type: 'CALL' as const,
                    side: 'BUY' as const,
                    price: atm.call.ltp,
                    iv: atm.call.iv,
                    delta: atm.call.delta,
                    gamma: atm.call.gamma,
                    theta: atm.call.theta,
                    vega: atm.call.vega,
                  };
                })();

                if (!activeContract) {
                  return (
                    <div style={{ display: 'grid', placeItems: 'center', padding: '60px', color: themeStyles.subtextColor }}>
                      Select a strike to view the Option Premium Candlestick Chart.
                    </div>
                  );
                }

                const resolvedOptProvider = isNseMode ? 'NSE' : 'COINDCX';
                const resolvedOptInstrumentId = buildOptionChartInstrumentId(
                  activeContract.symbol,
                  resolvedOptProvider,
                );
                const resolvedOptExchange = isNseMode ? 'FYERS' : 'COINDCX';

                return (
                  <div style={{ flex: 1, minHeight: '380px' }}>
                    <OptionContractMiniChart
                      contract={activeContract}
                      underlyingPrice={data?.spotPrice}
                      currencySymbol={currencySymbol}
                      instrumentId={resolvedOptInstrumentId}
                      provider={resolvedOptProvider}
                      isDark={isDark}
                      onOpenInMainTab={() => {
                        const rawExp = data?.selectedExpiry || optionChainExpiry || '';
                        const expMeta = data?.availableExpiriesMeta?.find((m) => m.code === rawExp);
                        const resolvedExpiryMs = parseOptionExpiryTimestampMs(
                          expMeta?.formatted || rawExp,
                          { isIndian: isNseMode, fallbackDteDays: data?.dte },
                        );
                        recordOptionContractMeta(resolvedOptInstrumentId, {
                          underlying: normalizeOptionUnderlyingKey(optionChainUnderlying) || optionChainUnderlying,
                          strike: activeContract.strike,
                          optionType: activeContract.type,
                          provider: isNseMode ? 'FYERS' : 'COINDCX',
                          expiryMs: resolvedExpiryMs,
                        });
                        publishOptionTicker(activeContract.symbol, activeContract.price, activeContract.iv, resolvedOptProvider);
                        addChartTab({
                          symbol: activeContract.symbol,
                          instrumentId: resolvedOptInstrumentId,
                          title: activeContract.symbol,
                          timeframe: '1m',
                          chartType: 'candlestick',
                          exchange: resolvedOptExchange,
                        });
                        if (!embedded) {
                          closeOptionChain();
                        } else if (useAppStore.getState().activeWorkspace === 'options') {
                          useAppStore.getState().setActiveWorkspace('chart');
                        }
                      }}
                    />
                  </div>
                );
              })()}
            </div>
          )}

          {/* Right Order Ticket Drawer */}
          {isOrderPanelOpen && selectedContract && (
            <div
              className="option-chain-order-drawer"
              data-testid="option-chain-order-panel"
              style={{
                width: '360px',
                flexShrink: 0,
                borderLeft: `1px solid ${themeStyles.orderPanelBorder}`,
                backgroundColor: themeStyles.orderPanelBg,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'auto',
                padding: '16px',
                boxSizing: 'border-box',
                gap: '14px',
              }}
            >
              {/* Header */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: '13px', fontWeight: 600, color: themeStyles.titleColor, letterSpacing: '0.01em' }}>
                    {selectedContract.symbol}
                  </div>
                  <div style={{ fontSize: '11px', color: themeStyles.subtextColor, marginTop: '2px' }}>
                    Strike: <strong style={{ color: themeStyles.strikeAtmColor }}>{currencySymbol}{formatStrike(selectedContract.strike)}</strong> · {selectedContract.type}
                  </div>
                </div>
                <button
                  type="button"
                  title="Close Order Panel"
                  onClick={() => setIsOrderPanelOpen(false)}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: themeStyles.subtextColor,
                    cursor: 'pointer',
                    padding: '4px',
                  }}
                >
                  <X size={15} />
                </button>
              </div>

              {/* Interactive Option Contract Candlestick Chart & Greeks (skip duplicate mount in Premium viewMode) */}
              {viewMode !== 'premium' && (() => {
                const drawerOptProvider = isNseMode ? 'NSE' : 'COINDCX';
                const drawerOptInstrumentId = buildOptionChartInstrumentId(
                  selectedContract.symbol,
                  drawerOptProvider,
                );
                const drawerOptExchange = isNseMode ? 'FYERS' : 'COINDCX';
                return (
                  <OptionContractMiniChart
                    contract={selectedContract}
                    underlyingPrice={data?.spotPrice}
                    currencySymbol={currencySymbol}
                    instrumentId={drawerOptInstrumentId}
                    provider={drawerOptProvider}
                    isDark={isDark}
                    onOpenInMainTab={() => {
                      const rawExp = data?.selectedExpiry || optionChainExpiry || '';
                      const expMeta = data?.availableExpiriesMeta?.find((m) => m.code === rawExp);
                      const resolvedExpiryMs = parseOptionExpiryTimestampMs(
                        expMeta?.formatted || rawExp,
                        { isIndian: isNseMode, fallbackDteDays: data?.dte },
                      );
                      recordOptionContractMeta(drawerOptInstrumentId, {
                        underlying: normalizeOptionUnderlyingKey(optionChainUnderlying) || optionChainUnderlying,
                        strike: selectedContract.strike,
                        optionType: selectedContract.type,
                        provider: isNseMode ? 'FYERS' : 'COINDCX',
                        expiryMs: resolvedExpiryMs,
                      });
                      publishOptionTicker(
                        selectedContract.symbol,
                        selectedContract.price,
                        selectedContract.iv,
                        drawerOptProvider,
                      );
                      addChartTab({
                        symbol: selectedContract.symbol,
                        instrumentId: drawerOptInstrumentId,
                        title: selectedContract.symbol,
                        timeframe: '1m',
                        chartType: 'candlestick',
                        exchange: drawerOptExchange,
                      });
                      if (!embedded) {
                        closeOptionChain();
                      } else if (useAppStore.getState().activeWorkspace === 'options') {
                        useAppStore.getState().setActiveWorkspace('chart');
                      }
                    }}
                  />
                );
              })()}

              {/* Side Switcher: BUY / SELL */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  backgroundColor: isDark ? '#1a1f2c' : '#e2e8f0',
                  padding: '3px',
                  borderRadius: '8px',
                  gap: '4px',
                }}
              >
                <button
                  type="button"
                  data-testid="opt-ticket-side-buy"
                  onClick={() => setSelectedContract((prev) => (prev ? { ...prev, side: 'BUY' } : prev))}
                  style={{
                    padding: '7px 0',
                    fontSize: '12px',
                    fontWeight: 600,
                    borderRadius: '6px',
                    border: 'none',
                    cursor: 'pointer',
                    backgroundColor: selectedContract.side === 'BUY' ? '#089981' : 'transparent',
                    color: selectedContract.side === 'BUY' ? '#ffffff' : themeStyles.subtextColor,
                    transition: 'all 0.15s ease',
                  }}
                >
                  BUY
                </button>
                <button
                  type="button"
                  data-testid="opt-ticket-side-sell"
                  onClick={() => setSelectedContract((prev) => (prev ? { ...prev, side: 'SELL' } : prev))}
                  style={{
                    padding: '7px 0',
                    fontSize: '12px',
                    fontWeight: 600,
                    borderRadius: '6px',
                    border: 'none',
                    cursor: 'pointer',
                    backgroundColor: selectedContract.side === 'SELL' ? '#f23645' : 'transparent',
                    color: selectedContract.side === 'SELL' ? '#ffffff' : themeStyles.subtextColor,
                    transition: 'all 0.15s ease',
                  }}
                >
                  SELL
                </button>
              </div>

              {/* Type Switcher: CALL / PUT */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  backgroundColor: isDark ? '#1a1f2c' : '#e2e8f0',
                  padding: '3px',
                  borderRadius: '8px',
                  gap: '4px',
                }}
              >
                <button
                  type="button"
                  data-testid="opt-ticket-type-call"
                  onClick={() => {
                    if (selectedContract.type === 'CALL') return;
                    const matchedRow = data?.strikes.find((s) => s.strike === selectedContract.strike);
                    if (matchedRow) {
                      setSelectedContract((prev) =>
                        prev
                          ? {
                              ...prev,
                              type: 'CALL',
                              symbol: matchedRow.call.symbol,
                              price: matchedRow.call.ltp,
                              iv: matchedRow.call.iv,
                              delta: matchedRow.call.delta,
                              gamma: matchedRow.call.gamma,
                              theta: matchedRow.call.theta,
                              vega: matchedRow.call.vega,
                            }
                          : prev
                      );
                      setOrderPrice(matchedRow.call.ltp);
                    }
                  }}
                  style={{
                    padding: '5px 0',
                    fontSize: '11px',
                    fontWeight: 600,
                    borderRadius: '6px',
                    border: 'none',
                    cursor: 'pointer',
                    backgroundColor: selectedContract.type === 'CALL' ? (isDark ? '#2a354b' : '#ffffff') : 'transparent',
                    color: selectedContract.type === 'CALL' ? '#089981' : themeStyles.subtextColor,
                  }}
                >
                  CALL (CE)
                </button>
                <button
                  type="button"
                  data-testid="opt-ticket-type-put"
                  onClick={() => {
                    if (selectedContract.type === 'PUT') return;
                    const matchedRow = data?.strikes.find((s) => s.strike === selectedContract.strike);
                    if (matchedRow) {
                      setSelectedContract((prev) =>
                        prev
                          ? {
                              ...prev,
                              type: 'PUT',
                              symbol: matchedRow.put.symbol,
                              price: matchedRow.put.ltp,
                              iv: matchedRow.put.iv,
                              delta: matchedRow.put.delta,
                              gamma: matchedRow.put.gamma,
                              theta: matchedRow.put.theta,
                              vega: matchedRow.put.vega,
                            }
                          : prev
                      );
                      setOrderPrice(matchedRow.put.ltp);
                    }
                  }}
                  style={{
                    padding: '5px 0',
                    fontSize: '11px',
                    fontWeight: 600,
                    borderRadius: '6px',
                    border: 'none',
                    cursor: 'pointer',
                    backgroundColor: selectedContract.type === 'PUT' ? (isDark ? '#2a354b' : '#ffffff') : 'transparent',
                    color: selectedContract.type === 'PUT' ? '#f23645' : themeStyles.subtextColor,
                  }}
                >
                  PUT (PE)
                </button>
              </div>

              {/* Order Type Toggle: LIMIT / MARKET */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px' }}>
                <span style={{ color: themeStyles.subtextColor }}>Order Type:</span>
                <div
                  style={{
                    display: 'inline-flex',
                    backgroundColor: isDark ? '#1a1f2c' : '#e2e8f0',
                    padding: '2px',
                    borderRadius: '6px',
                    gap: '2px',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setOrderType('LIMIT')}
                    style={{
                      padding: '3px 8px',
                      fontSize: '10.5px',
                      fontWeight: 600,
                      borderRadius: '4px',
                      border: 'none',
                      cursor: 'pointer',
                      backgroundColor: orderType === 'LIMIT' ? '#2962ff' : 'transparent',
                      color: orderType === 'LIMIT' ? '#ffffff' : themeStyles.subtextColor,
                    }}
                  >
                    Limit
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrderType('MARKET')}
                    style={{
                      padding: '3px 8px',
                      fontSize: '10.5px',
                      fontWeight: 600,
                      borderRadius: '4px',
                      border: 'none',
                      cursor: 'pointer',
                      backgroundColor: orderType === 'MARKET' ? '#2962ff' : 'transparent',
                      color: orderType === 'MARKET' ? '#ffffff' : themeStyles.subtextColor,
                    }}
                  >
                    Market
                  </button>
                </div>
              </div>

              {/* Price Input */}
              <div>
                <label style={{ fontSize: '11px', color: themeStyles.subtextColor, display: 'block', marginBottom: '4px' }}>
                  Price ({quoteCurrencyLabel})
                </label>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    backgroundColor: themeStyles.inputBg,
                    border: `1px solid ${themeStyles.inputBorder}`,
                    borderRadius: '6px',
                    padding: '4px 6px',
                  }}
                >
                  <button
                    type="button"
                    disabled={orderType === 'MARKET'}
                    onClick={() =>
                      setOrderPrice((prev) => {
                        const step = prev >= 100 ? 5 : prev >= 10 ? 1 : prev >= 1 ? 0.1 : 0.01;
                        const dec = step < 0.1 ? 4 : 2;
                        return Math.max(step < 0.1 ? 0.0001 : 0.01, Number((prev - step).toFixed(dec)));
                      })
                    }
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: themeStyles.subtextColor,
                      cursor: orderType === 'MARKET' ? 'not-allowed' : 'pointer',
                      padding: '2px 6px',
                    }}
                  >
                    <Minus size={14} />
                  </button>
                  <input
                    type="number"
                    min={0.0001}
                    disabled={orderType === 'MARKET'}
                    value={orderType === 'MARKET' ? selectedContract.price : orderPrice}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v) && v >= 0) setOrderPrice(v);
                    }}
                    style={{
                      flex: 1,
                      backgroundColor: 'transparent',
                      border: 'none',
                      outline: 'none',
                      color: themeStyles.inputText,
                      fontFamily: 'var(--font-ui)',
                      fontSize: '12px',
                      textAlign: 'center',
                      fontWeight: 600,
                    }}
                  />
                  <button
                    type="button"
                    disabled={orderType === 'MARKET'}
                    onClick={() =>
                      setOrderPrice((prev) => {
                        const step = prev >= 100 ? 5 : prev >= 10 ? 1 : prev >= 1 ? 0.1 : 0.01;
                        const dec = step < 0.1 ? 4 : 2;
                        return Number((prev + step).toFixed(dec));
                      })
                    }
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: themeStyles.subtextColor,
                      cursor: orderType === 'MARKET' ? 'not-allowed' : 'pointer',
                      padding: '2px 6px',
                    }}
                  >
                    <Plus size={14} />
                  </button>
                </div>
              </div>

              {/* Lots & Shares / Contract Multiplier Input */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px', gap: '6px' }}>
                  <label style={{ fontSize: '11px', color: themeStyles.subtextColor }}>
                    {lotMeta.isIntegerLots ? 'Lots' : 'Contracts / Lots'} ({optionChainUnderlying})
                  </label>
                  <span
                    data-testid="opt-ticket-lot-size"
                    style={{
                      fontSize: '10px',
                      fontWeight: 600,
                      fontFamily: 'var(--font-ui)',
                      padding: '2px 6px',
                      borderRadius: '4px',
                      backgroundColor: isDark ? 'rgba(41, 98, 255, 0.16)' : 'rgba(41, 98, 255, 0.1)',
                      color: '#60a5fa',
                      border: '1px solid rgba(41, 98, 255, 0.3)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    1 Lot = {formatLotAmount(lotMeta.lotSize)} {lotMeta.unitLabel}
                  </span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    backgroundColor: themeStyles.inputBg,
                    border: `1px solid ${themeStyles.inputBorder}`,
                    borderRadius: '6px',
                    padding: '4px 6px',
                  }}
                >
                  <button
                    type="button"
                    data-testid="opt-ticket-qty-dec"
                    onClick={() =>
                      setOrderQty((prev) =>
                        lotMeta.isIntegerLots
                          ? Math.max(1, Math.round(prev - 1))
                          : Math.max(0.1, Number((prev - 0.1).toFixed(2)))
                      )
                    }
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: themeStyles.subtextColor,
                      cursor: 'pointer',
                      padding: '2px 6px',
                    }}
                  >
                    <Minus size={14} />
                  </button>
                  <input
                    type="number"
                    data-testid="opt-ticket-qty-input"
                    min={lotMeta.minStep}
                    step={lotMeta.minStep}
                    value={orderQty}
                    onChange={(e) => {
                      const raw = Number(e.target.value);
                      if (!Number.isFinite(raw)) return;
                      setOrderQty(
                        lotMeta.isIntegerLots
                          ? Math.max(1, Math.round(raw))
                          : Math.max(0.01, raw)
                      );
                    }}
                    style={{
                      flex: 1,
                      backgroundColor: 'transparent',
                      border: 'none',
                      outline: 'none',
                      color: themeStyles.inputText,
                      fontFamily: 'var(--font-ui)',
                      fontSize: '12px',
                      textAlign: 'center',
                      fontWeight: 600,
                    }}
                  />
                  <button
                    type="button"
                    data-testid="opt-ticket-qty-inc"
                    onClick={() =>
                      setOrderQty((prev) =>
                        lotMeta.isIntegerLots ? Math.round(prev + 1) : Number((prev + 0.1).toFixed(2))
                      )
                    }
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: themeStyles.subtextColor,
                      cursor: 'pointer',
                      padding: '2px 6px',
                    }}
                  >
                    <Plus size={14} />
                  </button>
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginTop: '6px',
                    gap: '6px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', gap: '4px' }}>
                    {(lotMeta.isIntegerLots ? [1, 2, 5, 10] : [0.1, 0.5, 1, 5]).map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setOrderQty(preset)}
                        style={{
                          padding: '2px 6px',
                          fontSize: '10px',
                          fontWeight: 600,
                          fontFamily: 'var(--font-ui)',
                          borderRadius: '4px',
                          border: `1px solid ${orderQty === preset ? '#2962ff' : themeStyles.inputBorder}`,
                          backgroundColor: orderQty === preset ? 'rgba(41, 98, 255, 0.2)' : 'transparent',
                          color: orderQty === preset ? '#60a5fa' : themeStyles.subtextColor,
                          cursor: 'pointer',
                        }}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <span
                    data-testid="opt-ticket-total-units"
                    style={{
                      fontSize: '10.5px',
                      fontWeight: 600,
                      fontFamily: 'var(--font-ui)',
                      color: themeStyles.titleColor,
                    }}
                  >
                    Total: {formatLotAmount(orderQty * lotMeta.lotSize)} {lotMeta.unitLabel}
                  </span>
                </div>
              </div>

              {/* Details Metric Box */}
              <div
                style={{
                  backgroundColor: isDark ? '#1a1f2c' : '#f1f5f9',
                  borderRadius: '6px',
                  padding: '10px',
                  fontSize: '11px',
                  fontFamily: 'var(--font-ui)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: themeStyles.subtextColor }}>Lot Size:</span>
                  <span style={{ fontWeight: 600, color: themeStyles.titleColor }}>
                    1 Lot = {formatLotAmount(lotMeta.lotSize)} {lotMeta.unitLabel}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: themeStyles.subtextColor }}>Total Qty:</span>
                  <span style={{ fontWeight: 600, color: '#00e5ff' }}>
                    {formatLotAmount(orderQty * lotMeta.lotSize)} {lotMeta.unitLabel}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: themeStyles.subtextColor }}>LTP:</span>
                  <span style={{ fontWeight: 600, color: themeStyles.titleColor }}>{currencySymbol}{formatPrice(selectedContract.price)}</span>
                </div>
                {selectedContract.iv !== undefined && (
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: themeStyles.subtextColor }}>IV:</span>
                    <span style={{ fontWeight: 600, color: themeStyles.titleColor }}>{selectedContract.iv}%</span>
                  </div>
                )}
                {selectedContract.delta !== undefined && (
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: themeStyles.subtextColor }}>Delta (Δ):</span>
                    <span style={{ fontWeight: 600, color: selectedContract.type === 'CALL' ? '#089981' : '#f23645' }}>
                      {selectedContract.delta}
                    </span>
                  </div>
                )}
                {selectedContract.gamma !== undefined && (
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: themeStyles.subtextColor }}>Gamma (Γ):</span>
                    <span style={{ fontWeight: 600, color: '#f59e0b' }}>
                      {selectedContract.gamma}
                    </span>
                  </div>
                )}
                {selectedContract.theta !== undefined && (
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: themeStyles.subtextColor }}>Theta (Θ):</span>
                    <span style={{ fontWeight: 600, color: '#f23645' }}>
                      {selectedContract.theta}/day
                    </span>
                  </div>
                )}
                {selectedContract.vega !== undefined && (
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: themeStyles.subtextColor }}>Vega (V):</span>
                    <span style={{ fontWeight: 600, color: '#818cf8' }}>
                      +{currencySymbol}{selectedContract.vega}/1% IV
                    </span>
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: `1px solid ${themeStyles.orderCardBorder}`, paddingTop: '5px' }}>
                  <span style={{ color: themeStyles.subtextColor }}>Est. Total:</span>
                  <span data-testid="opt-ticket-est-total" style={{ fontWeight: 600, color: '#2962ff' }}>
                    {currencySymbol}{(orderQty * lotMeta.lotSize * (orderType === 'MARKET' ? selectedContract.price : (orderPrice || selectedContract.price))).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              {/* Action Submit Button */}
              <button
                type="button"
                data-testid="opt-order-ticket-submit"
                onClick={handlePlaceOrderTicket}
                style={{
                  marginTop: 'auto',
                  padding: '10px 14px',
                  backgroundColor: selectedContract.side === 'BUY' ? '#089981' : '#f23645',
                  color: '#ffffff',
                  fontWeight: 600,
                  fontSize: '13px',
                  borderRadius: '8px',
                  border: 'none',
                  cursor: 'pointer',
                  letterSpacing: '0.02em',
                  boxShadow: selectedContract.side === 'BUY' ? '0 4px 14px rgba(8, 153, 129, 0.35)' : '0 4px 14px rgba(242, 54, 69, 0.35)',
                  transition: 'all 0.15s ease',
                }}
              >
                Place {selectedContract.side} {selectedContract.type} Order
              </button>
            </div>
          )}
        </div>

        {/* Footer info bar */}
        <div
          className="option-chain-footer"
          style={{
            backgroundColor: themeStyles.footerBg,
            borderTop: `1px solid ${themeStyles.footerBorder}`,
            padding: '4px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '10px',
            color: themeStyles.footerText,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  width: '10px',
                  height: '10px',
                  borderRadius: '2px',
                  backgroundColor: 'rgba(8, 153, 129, 0.25)',
                  border: '1px solid #089981',
                  display: 'inline-block',
                }}
              />
              In-The-Money Calls
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  width: '10px',
                  height: '10px',
                  borderRadius: '2px',
                  backgroundColor: 'rgba(242, 54, 69, 0.25)',
                  border: '1px solid #f23645',
                  display: 'inline-block',
                }}
              />
              In-The-Money Puts
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '50%',
                  backgroundColor: themeStyles.strikeAtmColor,
                  boxShadow: `0 0 6px ${themeStyles.strikeAtmColor}`,
                  display: 'inline-block',
                }}
              />
              ATM Strike
            </span>
            <span style={{ width: '1px', height: '12px', backgroundColor: themeStyles.footerBorder }} />
            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ fontSize: '8.5px', fontWeight: 600, padding: '1px 3px', borderRadius: '2px', backgroundColor: '#089981', color: '#ffffff', lineHeight: '10px' }}>RES</span>
              Resistance Wall
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ fontSize: '8.5px', fontWeight: 600, padding: '1px 3px', borderRadius: '2px', backgroundColor: '#f23645', color: '#ffffff', lineHeight: '10px' }}>SUP</span>
              Support Wall
            </span>
            <span style={{ width: '1px', height: '12px', backgroundColor: themeStyles.footerBorder }} />
            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ fontSize: '8.5px', fontWeight: 600, padding: '1px 3px', borderRadius: '2px', backgroundColor: 'rgba(8, 153, 129, 0.16)', color: '#089981', border: '1px solid rgba(8, 153, 129, 0.35)', lineHeight: '10px' }}>LB</span>
              Long Buildup
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ fontSize: '8.5px', fontWeight: 600, padding: '1px 3px', borderRadius: '2px', backgroundColor: 'rgba(242, 54, 69, 0.16)', color: '#f23645', border: '1px solid rgba(242, 54, 69, 0.35)', lineHeight: '10px' }}>SB</span>
              Short Buildup
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ fontSize: '8.5px', fontWeight: 600, padding: '1px 3px', borderRadius: '2px', backgroundColor: 'rgba(0, 229, 255, 0.16)', color: '#00e5ff', border: '1px solid rgba(0, 229, 255, 0.35)', lineHeight: '10px' }}>SC</span>
              Short Covering
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ fontSize: '8.5px', fontWeight: 600, padding: '1px 3px', borderRadius: '2px', backgroundColor: 'rgba(245, 158, 11, 0.16)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.35)', lineHeight: '10px' }}>LU</span>
              Long Unwinding
            </span>
          </div>
          <div style={{ fontSize: '11px', fontFamily: 'var(--font-ui)' }}>
            Feed: {data?.dataProvenance === 'EXCHANGE_REAL' ? 'Real Exchange Feed' : (data?.status === 'UNAVAILABLE' ? 'Unavailable' : 'Modeled')} · Click any Strike or LTP to place order
          </div>
        </div>
      </div>
  );

  if (embedded) {
    return (
      <div
        className="option-chain-workspace-embedded"
        data-testid="option-chain-workspace-embedded"
        style={{
          flex: 1,
          width: '100%',
          height: '100%',
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          backgroundColor: themeStyles.containerBg,
        }}
      >
        {containerContent}
      </div>
    );
  }

  return (
    <div
      className="option-chain-overlay"
      data-testid="option-chain-modal"
      onClick={closeOptionChain}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10000,
        backgroundColor: isFullscreen ? themeStyles.containerBg : themeStyles.overlayBg,
        backdropFilter: isFullscreen ? 'none' : 'blur(5px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: isFullscreen ? 0 : '20px',
        boxSizing: 'border-box',
      }}
    >
      {containerContent}
    </div>
  );
};
