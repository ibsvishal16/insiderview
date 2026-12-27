import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Crosshair,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import {
  buildOptionChartInstrumentId,
  parseOptionExpiryTimestampMs,
  recordOptionContractMeta,
  recordOptionStrikeMeta,
} from '../../services/trading/OptionPricingEngine';
import { useAppStore } from '../../store/useAppStore';
import type { OptionChainSnapshot } from '../../types/market';
import {
  rankSmartStrikes,
  type RankedSmartStrike,
  type StrikePickerBias,
  type StrikePickerStyle,
} from './smart-strike-engine';

type PickerMarket = 'NSE' | 'CRYPTO';

interface SearchableUnderlying {
  id: string;
  label: string;
  market: PickerMarket;
}

const NSE_PRESETS: readonly SearchableUnderlying[] = [
  { id: 'NIFTY', label: 'NIFTY 50', market: 'NSE' },
  { id: 'BANKNIFTY', label: 'BANK NIFTY', market: 'NSE' },
  { id: 'FINNIFTY', label: 'FINNIFTY', market: 'NSE' },
  { id: 'RELIANCE', label: 'RELIANCE', market: 'NSE' },
  { id: 'TCS', label: 'TCS', market: 'NSE' },
];

const NSE_DEFAULT_UNIVERSE: readonly string[] = [
  'NIFTY',
  'BANKNIFTY',
  'FINNIFTY',
  'MIDCPNIFTY',
  'NIFTYNXT50',
  'RELIANCE',
  'HDFCBANK',
  'ICICIBANK',
  'SBIN',
  'INFY',
  'TCS',
  'AXISBANK',
  'KOTAKBANK',
  'LT',
  'MARUTI',
  'BAJFINANCE',
  'TATAMOTORS',
  'BHARTIARTL',
  'ITC',
  'HINDUNILVR',
];

const CRYPTO_PRESETS: readonly SearchableUnderlying[] = [
  { id: 'BTC', label: 'BTC', market: 'CRYPTO' },
  { id: 'ETH', label: 'ETH', market: 'CRYPTO' },
  { id: 'SOL', label: 'SOL', market: 'CRYPTO' },
  { id: 'XRP', label: 'XRP', market: 'CRYPTO' },
];

function normalizeSearchUnderlying(raw: string, market: PickerMarket): string {
  let clean = raw.trim().toUpperCase();
  if (clean.includes(':')) {
    clean = clean.split(':').pop() || clean;
  }
  clean = clean.replace(/-(INDEX|EQ|BE|FUT)$/i, '').replace(/\s+/g, '');
  if (market === 'NSE') {
    if (clean === 'NIFTY50' || clean === 'NIFTY50INDEX') return 'NIFTY';
    if (clean === 'NIFTYBANK' || clean === 'NIFTYBANKINDEX') return 'BANKNIFTY';
    return clean;
  }
  return clean.replace(/USDT$|USD$/i, '').replace(/^B-|^1000/, '') || 'BTC';
}

const BIAS_OPTIONS: Array<{
  id: StrikePickerBias;
  label: string;
  color: string;
  icon: React.ComponentType<{ size?: number }>;
}> = [
  { id: 'BULLISH_BUY', label: 'Bullish (Buy CE)', color: '#089981', icon: TrendingUp },
  { id: 'BEARISH_BUY', label: 'Bearish (Buy PE)', color: '#F23645', icon: TrendingDown },
  { id: 'NEUTRAL_SELL', label: 'Seller (OTM Theta)', color: '#F59E0B', icon: ShieldCheck },
];

const STYLE_OPTIONS: Array<{ id: StrikePickerStyle; label: string; hint: string }> = [
  { id: 'SCALP', label: 'Scalp', hint: 'Δ ~0.56 · Tight SL' },
  { id: 'SWING', label: 'Intraday', hint: 'Δ ~0.48 · Balanced' },
  { id: 'SAFE_ITM', label: 'Safe ITM', hint: 'Δ ~0.72 · Low Decay' },
  { id: 'LOTTO', label: 'High Gamma', hint: 'Δ ~0.24 · Small Cost' },
];

function formatMoney(val: number, currency: string): string {
  if (!Number.isFinite(val)) return '--';
  const digits = val >= 100 ? 2 : val >= 1 ? 2 : 4;
  return `${currency}${val.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function formatCompact(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return val.toFixed(0);
}

export interface SmartStrikeTargetOverride {
  market?: PickerMarket;
  underlying?: string;
  bias?: StrikePickerBias;
  requestId: number;
}

export interface SmartStrikePickerProps {
  externalTarget?: SmartStrikeTargetOverride | null;
}

export const SmartStrikePicker: React.FC<SmartStrikePickerProps> = ({ externalTarget }) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const instruments = useAppStore((s) => s.instruments);
  const addChartTab = useAppStore((s) => s.addChartTab);
  const setActiveWorkspace = useAppStore((s) => s.setActiveWorkspace);
  const setOptionChainUnderlying = useAppStore((s) => s.setOptionChainUnderlying);
  const setOptionChainProvider = useAppStore((s) => s.setOptionChainProvider);
  const setOptionChainExpiry = useAppStore((s) => s.setOptionChainExpiry);
  const { market, underlying, selectedExpiry, bias, style, maxCapital } = useAppStore(
    (s) => s.scannerPreferences.strikePicker,
  );
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [searchInput, setSearchInput] = useState<string>(underlying);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [supportedApiUnderlyings, setSupportedApiUnderlyings] = useState<string[]>([]);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const selectedExpiryRef = useRef<string>(selectedExpiry);
  selectedExpiryRef.current = selectedExpiry;

  const [chain, setChain] = useState<OptionChainSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const underlyingMeta = useMemo(
    () => ({
      id: underlying,
      label: underlying === 'NIFTY' ? 'NIFTY 50' : underlying === 'BANKNIFTY' ? 'BANK NIFTY' : underlying,
      provider: market === 'NSE' ? ('NSE' as const) : ('COINDCX' as const),
      currency: market === 'NSE' ? '₹' : '$',
    }),
    [market, underlying],
  );

  // Close search autocomplete dropdown when clicking outside
  useEffect(() => {
    const handleOutside = (ev: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(ev.target as Node)) {
        setIsSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  // Discover supported option underlyings for active market (NSE / CRYPTO)
  useEffect(() => {
    let cancelled = false;
    const provider = market === 'NSE' ? 'NSE' : 'COINDCX';
    void backendClient
      .fetchSupportedOptionsUnderlyings(provider)
      .then((res) => {
        if (!cancelled && Array.isArray(res?.supportedUnderlyings)) {
          setSupportedApiUnderlyings(res.supportedUnderlyings);
        }
      })
      .catch(() => {
        if (!cancelled) setSupportedApiUnderlyings([]);
      });
    return () => {
      cancelled = true;
    };
  }, [market]);

  const searchableSymbols = useMemo(() => {
    const seen = new Set<string>();
    const results: SearchableUnderlying[] = [];
    const addSym = (rawId: string, label?: string) => {
      const id = normalizeSearchUnderlying(rawId, market);
      if (!id || seen.has(id)) return;
      if (market === 'NSE' && (id === 'SENSEX' || id === 'BANKEX')) return;
      seen.add(id);
      results.push({ id, label: label || id, market });
    };

    if (market === 'NSE') {
      NSE_PRESETS.forEach((p) => addSym(p.id, p.label));
      supportedApiUnderlyings.forEach((s) => addSym(s));
      NSE_DEFAULT_UNIVERSE.forEach((s) => addSym(s));
      for (const inst of instruments) {
        const prov = (inst.dataProvider || '').toUpperCase();
        const combined = `${inst.id} ${inst.symbol} ${inst.providerSymbol || ''}`.toUpperCase();
        const symUpper = (inst.symbol || '').trim().toUpperCase();
        const isOptionContract =
          inst.assetCategory === 'OPTIONS' ||
          /\d+(?:CE|PE)$/.test(symUpper) ||
          /-(?:C|P)$/.test(symUpper);
        if (
          (prov === 'FYERS' || prov === 'NSE' || combined.includes('NSE:')) &&
          !combined.includes('BSE:') &&
          !isOptionContract
        ) {
          addSym(inst.baseCurrency || inst.symbol);
        }
      }
    } else {
      CRYPTO_PRESETS.forEach((p) => addSym(p.id, p.label));
      supportedApiUnderlyings.forEach((s) => addSym(s));
      for (const inst of instruments) {
        if (inst.assetCategory === 'CRYPTO' || inst.dataProvider === 'BINANCE') {
          addSym(inst.baseCurrency || inst.symbol);
        }
      }
    }

    return results;
  }, [instruments, market, supportedApiUnderlyings]);

  const filteredSearchOptions = useMemo(() => {
    const q = searchInput.trim().toUpperCase();
    const currentClean = underlying.toUpperCase();
    if (!q || q === currentClean) {
      return searchableSymbols.slice(0, 14);
    }
    return searchableSymbols
      .filter((s) => s.id.includes(q) || s.label.toUpperCase().includes(q))
      .slice(0, 14);
  }, [searchInput, searchableSymbols, underlying]);

  const colors = useMemo(
    () => ({
      bg: isDark ? '#0F131D' : '#FFFFFF',
      cardBg: isDark ? '#151A28' : '#F8FAFC',
      highlightBg: isDark ? 'rgba(41, 98, 255, 0.12)' : 'rgba(41, 98, 255, 0.06)',
      border: isDark ? 'rgba(255, 255, 255, 0.09)' : '#E2E8F0',
      text: isDark ? '#E1E3E6' : '#0F172A',
      subText: isDark ? '#848E9C' : '#64748B',
      inputBg: isDark ? '#0B0E14' : '#FFFFFF',
      headerBg: isDark ? 'rgba(0, 0, 0, 0.18)' : '#F1F5F9',
    }),
    [isDark],
  );

  const loadReqIdRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadChain = useCallback(
    async (targetMarket: PickerMarket, targetUnderlying: string, expiryOverride?: string) => {
      const reqId = ++loadReqIdRef.current;
      const provider = targetMarket === 'NSE' ? 'NSE' : 'COINDCX';
      setIsLoading(true);
      setErrorMsg(null);
      try {
        const snap = await backendClient.fetchOptionChain({
          underlying: targetUnderlying,
          provider,
          ...(expiryOverride ? { expiry: expiryOverride } : {}),
        });
        if (!isMountedRef.current || reqId !== loadReqIdRef.current) return;
        setChain(snap);
        if (
          snap?.selectedExpiry &&
          snap.selectedExpiry !==
            useAppStore.getState().scannerPreferences.strikePicker.selectedExpiry
        ) {
          updateScannerPreferences({
            strikePicker: { selectedExpiry: snap.selectedExpiry },
          });
        }
        if (snap && snap.coverageStatus === 'UNAVAILABLE' && snap.statusReason) {
          setErrorMsg(snap.statusReason);
        }
      } catch (err) {
        if (!isMountedRef.current || reqId !== loadReqIdRef.current) return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load option chain data.');
      } finally {
        if (isMountedRef.current && reqId === loadReqIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [updateScannerPreferences],
  );

  useEffect(() => {
    setSearchInput(underlying);
  }, [underlying]);

  useEffect(() => {
    void loadChain(market, underlying, selectedExpiryRef.current || undefined);
  }, [market, underlying, loadChain]);

  useEffect(() => {
    if (!externalTarget || !externalTarget.underlying) return;
    const targetMarket: PickerMarket = externalTarget.market || 'NSE';
    const nextUnd = normalizeSearchUnderlying(externalTarget.underlying, targetMarket);
    if (!nextUnd) return;
    const marketOrUndChanged = targetMarket !== market || nextUnd !== underlying;
    setSearchInput(nextUnd);
    setIsSearchOpen(false);
    if (marketOrUndChanged) {
      selectedExpiryRef.current = '';
      setChain(null);
    }
    updateScannerPreferences({
      strikePicker: {
        market: targetMarket,
        underlying: nextUnd,
        ...(marketOrUndChanged ? { selectedExpiry: '' } : {}),
        ...(externalTarget.bias ? { bias: externalTarget.bias } : {}),
      },
    });
  }, [externalTarget, market, underlying, updateScannerPreferences]);

  const handleMarketSwitch = (nextMarket: PickerMarket) => {
    if (nextMarket === market) return;
    const defaultUnd = nextMarket === 'NSE' ? 'NIFTY' : 'BTC';
    selectedExpiryRef.current = '';
    setChain(null);
    setSearchInput(defaultUnd);
    setIsSearchOpen(false);
    updateScannerPreferences({
      strikePicker: {
        market: nextMarket,
        underlying: defaultUnd,
        selectedExpiry: '',
      },
    });
  };

  const handleSelectAndScan = (rawSymbol: string) => {
    const normalized = normalizeSearchUnderlying(rawSymbol, market);
    if (!normalized) return;
    setIsSearchOpen(false);
    setSearchInput(normalized);
    if (normalized === underlying) {
      void loadChain(market, normalized, selectedExpiry || undefined);
    } else {
      selectedExpiryRef.current = '';
      setChain(null);
      updateScannerPreferences({
        strikePicker: {
          underlying: normalized,
          selectedExpiry: '',
        },
      });
    }
  };

  const parsedBudget = useMemo(() => {
    const n = Number(maxCapital);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [maxCapital]);

  const rankedStrikes = useMemo(
    () => rankSmartStrikes(chain, { bias, style, maxCapitalPerLot: parsedBudget }, 6),
    [chain, bias, style, parsedBudget],
  );

  const topPick = rankedStrikes[0] ?? null;

  const handleOpenStrikeChart = (pick: RankedSmartStrike) => {
    const exchange = market === 'NSE' ? 'FYERS' : 'COINDCX';
    const provider = market === 'NSE' ? 'NSE' : 'COINDCX';
    const instrumentId = buildOptionChartInstrumentId(pick.symbol, provider);
    const expMeta = chain?.availableExpiriesMeta?.find((m) => m.code === chain.selectedExpiry);
    const expiryMs = parseOptionExpiryTimestampMs(
      expMeta?.formatted || chain?.selectedExpiry || '',
      { isIndian: market === 'NSE', fallbackDteDays: chain?.dte },
    );
    recordOptionContractMeta(instrumentId, {
      underlying: underlyingMeta.id,
      strike: pick.strike,
      optionType: pick.side,
      expiryMs,
      provider,
    });
    recordOptionStrikeMeta(instrumentId, pick.iv, pick.ltp);
    const snap = {
      instrumentId,
      lastPrice: pick.ltp,
      changeAbs: 0,
      changePercent: 0,
      volume: pick.volume,
      isPartial: false,
      updatedAtMs: Date.now(),
    };
    const storeState = useAppStore.getState();
    storeState.setTickerSnapshot(pick.symbol, snap);
    storeState.setTickerSnapshot(instrumentId, snap);
    addChartTab({
      symbol: pick.symbol,
      instrumentId,
      title: pick.symbol,
      timeframe: '1m',
      chartType: 'candlestick',
      exchange,
    });
    setActiveWorkspace('chart');
  };

  const handleOpenOptionChain = () => {
    setOptionChainProvider(underlyingMeta.provider);
    setOptionChainUnderlying(underlyingMeta.id);
    setOptionChainExpiry(selectedExpiry || '');
    setActiveWorkspace('options');
  };

  return (
    <div
      data-testid="smart-strike-picker"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        background: colors.bg,
        overflow: 'hidden',
      }}
    >
      {/* Header & Controls Bar */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: '12px 16px',
          borderBottom: `1px solid ${colors.border}`,
          background: colors.headerBg,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Crosshair size={16} color="#2962FF" />
            <span style={{ fontSize: 13.5, fontWeight: 700, color: colors.text }}>
              Smart Strike Picker
            </span>
            <span style={{ fontSize: 11, color: colors.subText }}>
              Auto-ranks best Delta, Liquidity & Theta strikes
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              data-testid="ssp-open-chain-btn"
              onClick={handleOpenOptionChain}
              style={{
                padding: '5px 10px',
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: colors.inputBg,
                color: colors.text,
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Full Option Chain
            </button>
            <button
              type="button"
              data-testid="ssp-refresh-btn"
              onClick={() => void loadChain(market, underlying, selectedExpiry || undefined)}
              disabled={isLoading}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 10px',
                borderRadius: 6,
                border: 'none',
                background: '#2962FF',
                color: '#FFFFFF',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: isLoading ? 'wait' : 'pointer',
                opacity: isLoading ? 0.7 : 1,
              }}
            >
              <RefreshCw size={12} />
              <span>{isLoading ? 'Scanning...' : 'Scan Now'}</span>
            </button>
          </div>
        </div>

        {/* Market (NSE / Crypto) + Stock Search + Presets Row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          {/* NSE / Crypto Toggle */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: 2,
              borderRadius: 7,
              border: `1px solid ${colors.border}`,
              background: colors.inputBg,
              gap: 2,
            }}
          >
            {(['NSE', 'CRYPTO'] as const).map((m) => {
              const active = market === m;
              return (
                <button
                  key={m}
                  type="button"
                  data-testid={`ssp-market-${m}`}
                  onClick={() => handleMarketSwitch(m)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 5,
                    border: 'none',
                    background: active ? '#2962FF' : 'transparent',
                    color: active ? '#FFFFFF' : colors.subText,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {m === 'NSE' ? 'NSE' : 'Crypto'}
                </button>
              );
            })}
          </div>

          {/* Search Stock / Asset Input + Search Button */}
          <div
            ref={searchWrapRef}
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 8px',
                borderRadius: 6,
                border: `1px solid ${isSearchOpen ? '#2962FF' : colors.border}`,
                background: colors.inputBg,
              }}
            >
              <Search size={13} color={colors.subText} />
              <input
                type="text"
                data-testid="ssp-search-input"
                value={searchInput}
                onFocus={() => setIsSearchOpen(true)}
                onChange={(e) => {
                  setSearchInput(e.target.value.toUpperCase());
                  setIsSearchOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSelectAndScan(searchInput);
                  } else if (e.key === 'Escape') {
                    setIsSearchOpen(false);
                  }
                }}
                placeholder={
                  market === 'NSE'
                    ? 'Search NSE stock (RELIANCE, TCS, NIFTY)...'
                    : 'Search Crypto (BTC, ETH, SOL)...'
                }
                style={{
                  width: 215,
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: colors.text,
                  fontSize: 11.5,
                  fontWeight: 600,
                }}
              />
              {searchInput && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearchInput('');
                    setIsSearchOpen(true);
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: colors.subText,
                    cursor: 'pointer',
                    padding: 0,
                    display: 'inline-flex',
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <button
              type="button"
              data-testid="ssp-search-btn"
              onClick={() => handleSelectAndScan(searchInput)}
              disabled={isLoading || !searchInput.trim()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '5px 11px',
                borderRadius: 6,
                border: 'none',
                background: '#089981',
                color: '#FFFFFF',
                fontSize: 11.5,
                fontWeight: 700,
                cursor: isLoading || !searchInput.trim() ? 'not-allowed' : 'pointer',
                opacity: !searchInput.trim() ? 0.6 : 1,
              }}
            >
              <Search size={12} />
              <span>Search</span>
            </button>

            {isSearchOpen && filteredSearchOptions.length > 0 && (
              <div
                data-testid="ssp-search-dropdown"
                style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  marginTop: 4,
                  width: 265,
                  maxHeight: 240,
                  overflowY: 'auto',
                  borderRadius: 8,
                  border: `1px solid ${colors.border}`,
                  background: colors.cardBg,
                  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.25)',
                  zIndex: 40,
                  padding: 4,
                }}
              >
                {filteredSearchOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`ssp-search-option-${opt.id}`}
                    onClick={() => handleSelectAndScan(opt.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: '100%',
                      padding: '6px 9px',
                      borderRadius: 5,
                      border: 'none',
                      background: opt.id === underlying ? colors.highlightBg : 'transparent',
                      color: opt.id === underlying ? '#2962FF' : colors.text,
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span>{opt.label}</span>
                    <span style={{ fontSize: 10, color: colors.subText }}>{opt.market}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Quick Market Presets */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {(market === 'NSE' ? NSE_PRESETS : CRYPTO_PRESETS).map((u) => {
              const active = underlying === u.id;
              return (
                <button
                  key={u.id}
                  type="button"
                  data-testid={`ssp-underlying-${u.id}`}
                  onClick={() => handleSelectAndScan(u.id)}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 6,
                    border: `1px solid ${active ? '#2962FF' : colors.border}`,
                    background: active ? '#2962FF' : colors.inputBg,
                    color: active ? '#FFFFFF' : colors.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {u.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Filter Controls Row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          {/* Expiry Select */}
          <select
            aria-label="Expiry"
            data-testid="ssp-expiry-select"
            value={selectedExpiry}
            onChange={(e) => {
              const nextExp = e.target.value;
              updateScannerPreferences({ strikePicker: { selectedExpiry: nextExp } });
              void loadChain(market, underlying, nextExp);
            }}
            style={{
              padding: '5px 8px',
              borderRadius: 6,
              border: `1px solid ${colors.border}`,
              background: colors.inputBg,
              color: colors.text,
              fontSize: 11.5,
              fontWeight: 600,
            }}
          >
            {(chain?.availableExpiries ?? []).length === 0 ? (
              <option value="">Nearest Expiry</option>
            ) : (
              chain!.availableExpiries.map((exp) => (
                <option key={exp} value={exp}>
                  {exp}
                </option>
              ))
            )}
          </select>

          {/* Bias Switcher */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {BIAS_OPTIONS.map((b) => {
              const active = bias === b.id;
              const Icon = b.icon;
              return (
                <button
                  key={b.id}
                  type="button"
                  data-testid={`ssp-bias-${b.id}`}
                  onClick={() => updateScannerPreferences({ strikePicker: { bias: b.id } })}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '5px 10px',
                    borderRadius: 6,
                    border: `1px solid ${active ? b.color : colors.border}`,
                    background: active ? `${b.color}22` : colors.inputBg,
                    color: active ? b.color : colors.text,
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Icon size={12} />
                  <span>{b.label}</span>
                </button>
              );
            })}
          </div>

          {/* Style Switcher */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {STYLE_OPTIONS.map((s) => {
              const active = style === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  data-testid={`ssp-style-${s.id}`}
                  title={s.hint}
                  onClick={() => updateScannerPreferences({ strikePicker: { style: s.id } })}
                  style={{
                    padding: '5px 9px',
                    borderRadius: 6,
                    border: `1px solid ${active ? '#2962FF' : colors.border}`,
                    background: active ? colors.highlightBg : colors.inputBg,
                    color: active ? '#2962FF' : colors.text,
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {s.label}
                </button>
              );
            })}
          </div>

          {/* Max Capital / Lot */}
          <input
            type="number"
            min={0}
            data-testid="ssp-budget-input"
            value={maxCapital}
            onChange={(e) =>
              updateScannerPreferences({ strikePicker: { maxCapital: e.target.value } })
            }
            placeholder={`Max / Lot (${underlyingMeta.currency})`}
            style={{
              width: 132,
              padding: '5px 9px',
              borderRadius: 6,
              border: `1px solid ${colors.border}`,
              background: colors.inputBg,
              color: colors.text,
              fontSize: 11.5,
            }}
          />
        </div>

        {/* Underlying Telemetry Strip */}
        {chain && (
          <div
            data-testid="ssp-telemetry-strip"
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 16,
              fontSize: 11.5,
              color: colors.subText,
            }}
          >
            <span
              data-testid="ssp-active-underlying-badge"
              style={{
                padding: '2px 7px',
                borderRadius: 4,
                background: colors.highlightBg,
                color: '#2962FF',
                fontWeight: 700,
              }}
            >
              {underlyingMeta.label} ({market === 'NSE' ? 'NSE' : 'Crypto'})
            </span>
            <span>
              Spot:{' '}
              <strong style={{ color: colors.text }}>
                {formatMoney(chain.spotPrice, underlyingMeta.currency)}
              </strong>
            </span>
            <span>
              PCR:{' '}
              <strong style={{ color: colors.text }}>
                {typeof chain.pcrRatio === 'number' && Number.isFinite(chain.pcrRatio)
                  ? chain.pcrRatio.toFixed(2)
                  : '--'}
              </strong>
            </span>
            {chain.callGammaWallStrike && (
              <span>
                Call Wall:{' '}
                <strong style={{ color: '#F23645' }}>{chain.callGammaWallStrike}</strong>
              </span>
            )}
            {chain.putGammaWallStrike && (
              <span>
                Put Wall:{' '}
                <strong style={{ color: '#089981' }}>{chain.putGammaWallStrike}</strong>
              </span>
            )}
            {chain.maxPainStrike && (
              <span>
                Max Pain: <strong style={{ color: colors.text }}>{chain.maxPainStrike}</strong>
              </span>
            )}
            <span>
              DTE:{' '}
              <strong style={{ color: colors.text }}>
                {typeof chain.dte === 'number' && Number.isFinite(chain.dte) ? `${chain.dte}d` : '--'}
              </strong>
            </span>
          </div>
        )}
      </div>

      {/* Results Body */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '16px 16px 22px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
        {errorMsg && (
          <div
            data-testid="ssp-error"
            style={{
              padding: '10px 14px',
              borderRadius: 8,
              border: '1px solid #F23645',
              background: 'rgba(242, 54, 69, 0.12)',
              color: isDark ? '#FF8A80' : '#B91C1C',
              fontSize: 12,
            }}
          >
            {errorMsg}
          </div>
        )}

        {/* Spotlight #1 Best Pick */}
        {topPick && (
          <div
            data-testid="ssp-best-pick-card"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 14,
              padding: '14px 16px',
              borderRadius: 10,
              border: '1px solid #2962FF',
              background: colors.highlightBg,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 8px',
                    borderRadius: 4,
                    background: '#2962FF',
                    color: '#FFFFFF',
                    fontSize: 10.5,
                    fontWeight: 700,
                  }}
                >
                  <Sparkles size={11} />
                  #1 BEST PICK ({topPick.score}/100)
                </span>
                <span style={{ fontSize: 15, fontWeight: 700, color: colors.text }}>
                  {topPick.strike} {topPick.side === 'CALL' ? 'CE' : 'PE'}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '2px 6px',
                    borderRadius: 4,
                    background: colors.cardBg,
                    color: colors.subText,
                    border: `1px solid ${colors.border}`,
                  }}
                >
                  {topPick.moneyness}
                </span>
              </div>
              <div style={{ fontSize: 12, color: colors.subText }}>{topPick.reason}</div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 10, color: colors.subText }}>LTP</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: colors.text }}>
                  {formatMoney(topPick.ltp, underlyingMeta.currency)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10, color: colors.subText }}>DELTA / IV</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: colors.text }}>
                  Δ {Number.isFinite(topPick.delta) ? topPick.delta.toFixed(2) : '--'} ·{' '}
                  {Number.isFinite(topPick.iv) ? `${topPick.iv.toFixed(1)}%` : '--'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10, color: colors.subText }}>
                  {bias === 'NEUTRAL_SELL' ? '1-LOT CREDIT' : '1-LOT COST'} ({topPick.lotSize}x)
                </div>
                <div style={{ fontSize: 13, fontWeight: 700, color: colors.text }}>
                  {formatMoney(topPick.capitalPerLot, underlyingMeta.currency)}
                </div>
              </div>
              <button
                type="button"
                data-testid="ssp-best-open-chart-btn"
                onClick={() => handleOpenStrikeChart(topPick)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '7px 12px',
                  borderRadius: 7,
                  border: 'none',
                  background: '#089981',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <span>Open Chart</span>
                <ArrowUpRight size={14} />
              </button>
            </div>
          </div>
        )}

        {/* Ranked Strikes Table */}
        {rankedStrikes.length === 0 ? (
          <div
            data-testid="ssp-empty-state"
            style={{
              padding: '36px 20px',
              textAlign: 'center',
              borderRadius: 10,
              border: `1px dashed ${colors.border}`,
              color: colors.subText,
              fontSize: 12.5,
            }}
          >
            {isLoading
              ? `Scanning ${underlyingMeta.label} option contracts...`
              : 'No liquid strikes match the current filters. Try increasing Max / Lot budget or switching Style.'}
          </div>
        ) : (
          <div
            data-testid="ssp-results-table"
            style={{
              borderRadius: 10,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '52px 1.4fr 95px 110px 105px 125px 105px',
                gap: 8,
                padding: '9px 14px',
                fontSize: 10.5,
                fontWeight: 700,
                color: colors.subText,
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
                borderBottom: `1px solid ${colors.border}`,
                background: colors.headerBg,
              }}
            >
              <span>Rank</span>
              <span>Strike / Tags</span>
              <span>LTP</span>
              <span>{bias === 'NEUTRAL_SELL' ? '1-Lot Credit' : '1-Lot Cost'}</span>
              <span>Delta / IV</span>
              <span>Liquidity / OI</span>
              <span style={{ textAlign: 'right' }}>Action</span>
            </div>

            {rankedStrikes.map((row) => (
              <div
                key={row.symbol}
                data-testid={`ssp-row-${row.strike}-${row.side}`}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '52px 1.4fr 95px 110px 105px 125px 105px',
                  gap: 8,
                  alignItems: 'center',
                  padding: '10px 14px',
                  fontSize: 12,
                  borderBottom: `1px solid ${colors.border}`,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <div>
                  <span
                    style={{
                      display: 'inline-block',
                      padding: '2px 7px',
                      borderRadius: 4,
                      fontSize: 11,
                      fontWeight: 700,
                      background: row.rank === 1 ? '#2962FF' : colors.headerBg,
                      color: row.rank === 1 ? '#FFFFFF' : colors.text,
                    }}
                  >
                    #{row.rank}
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <strong style={{ color: colors.text }}>
                      {row.strike} {row.side === 'CALL' ? 'CE' : 'PE'}
                    </strong>
                    <span style={{ fontSize: 10, color: colors.subText }}>{row.moneyness}</span>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        color: row.score >= 75 ? '#089981' : '#2962FF',
                      }}
                    >
                      {row.score} pts
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {row.tags.map((t) => (
                      <span
                        key={t}
                        style={{
                          fontSize: 9.5,
                          fontWeight: 600,
                          padding: '1px 5px',
                          borderRadius: 3,
                          background: colors.headerBg,
                          color: colors.subText,
                        }}
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                </div>

                <div style={{ fontWeight: 700, color: colors.text }}>
                  {formatMoney(row.ltp, underlyingMeta.currency)}
                </div>

                <div style={{ color: colors.text, fontWeight: 600 }}>
                  {formatMoney(row.capitalPerLot, underlyingMeta.currency)}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', fontSize: 11 }}>
                  <span style={{ color: colors.text, fontWeight: 600 }}>
                    Δ {Number.isFinite(row.delta) ? row.delta.toFixed(2) : '--'}
                  </span>
                  <span style={{ color: colors.subText }}>
                    IV {Number.isFinite(row.iv) ? `${row.iv.toFixed(1)}%` : '--'}
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', fontSize: 11 }}>
                  <span
                    style={{
                      color:
                        row.liquidityLabel === 'TIGHT'
                          ? '#089981'
                          : row.liquidityLabel === 'WIDE'
                            ? '#F23645'
                            : colors.text,
                      fontWeight: 600,
                    }}
                  >
                    {typeof row.spreadPct === 'number' && Number.isFinite(row.spreadPct)
                      ? `${row.spreadPct.toFixed(2)}% spr`
                      : row.liquidityLabel}
                  </span>
                  <span style={{ color: colors.subText }}>OI {formatCompact(row.oi)}</span>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <button
                    type="button"
                    data-testid={`ssp-open-chart-${row.strike}-${row.side}`}
                    onClick={() => handleOpenStrikeChart(row)}
                    style={{
                      padding: '5px 9px',
                      borderRadius: 5,
                      border: `1px solid ${colors.border}`,
                      background: colors.inputBg,
                      color: colors.text,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Chart ↗
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        </div>
      </div>
    </div>
  );
};
