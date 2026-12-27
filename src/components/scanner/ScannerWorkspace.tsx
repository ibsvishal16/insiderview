import React, { useCallback, useEffect, useMemo } from 'react';
import {
  Activity,
  Ban,
  CalendarClock,
  Compass,
  Crosshair,
  Layers,
  LineChart,
  PackageCheck,
  Radio,
  Shield,
  TrendingUp,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type { Instrument, InstrumentTickerSnapshot, ScannerToolId } from '../../types/market';
import { DeliveryScannerPanel } from './DeliveryScannerPanel';
import { EventCalendarPanel } from './EventCalendarPanel';
import { FiiDiiFlowPanel } from './FiiDiiFlowPanel';
import { FoBanMwplPanel } from './FoBanMwplPanel';
import { FoBuildupPanel } from './FoBuildupPanel';
import { InsiderPulsePanel } from '../pulse/InsiderPulsePanel';
import { NseTopMoversPanel } from './NseTopMoversPanel';
import { OptionWallScannerPanel } from './OptionWallScannerPanel';
import { SectorRotationPanel } from './SectorRotationPanel';
import { SmartStrikePicker } from './SmartStrikePicker';
import { StrategyPayoffPanel } from './StrategyPayoffPanel';
import { openNseSpotChart } from './nse-chart-helper';
import type { StrikePickerBias } from './smart-strike-engine';

interface BannerTickerDef {
  id: string;
  label: string;
  tag: string;
  precision: number;
  accent: string;
  glyph: string;
  currencyPrefix: string;
  candidateIds: string[];
  candidateSymbols: string[];
}

const SCANNER_TOP_BANNER_TICKERS: readonly BannerTickerDef[] = [
  {
    id: 'nifty50',
    label: 'NIFTY 50',
    tag: 'NSE · INDEX',
    precision: 2,
    accent: '#2962FF',
    glyph: 'N50',
    currencyPrefix: '₹',
    candidateIds: ['FYERS:INDEX:NIFTY50', 'NIFTY 50', 'NIFTY50'],
    candidateSymbols: ['NIFTY 50', 'NIFTY50', 'NIFTY'],
  },
  {
    id: 'banknifty',
    label: 'BANK NIFTY',
    tag: 'NSE · INDEX',
    precision: 2,
    accent: '#7C3AED',
    glyph: 'BNF',
    currencyPrefix: '₹',
    candidateIds: ['FYERS:INDEX:BANKNIFTY', 'FYERS:INDEX:NIFTYBANK', 'BANKNIFTY', 'NIFTYBANK'],
    candidateSymbols: ['BANKNIFTY', 'NIFTY BANK', 'NIFTYBANK'],
  },
  {
    id: 'indiavix',
    label: 'INDIA VIX',
    tag: 'VOLATILITY',
    precision: 2,
    accent: '#F59E0B',
    glyph: 'VIX',
    currencyPrefix: '',
    candidateIds: ['FYERS:INDEX:INDIAVIX', 'NSE:INDIAVIX-INDEX', 'INDIAVIX'],
    candidateSymbols: ['INDIAVIX', 'INDIA VIX'],
  },
  {
    id: 'btcusd',
    label: 'BTCUSD',
    tag: 'CRYPTO',
    precision: 2,
    accent: '#F7931A',
    glyph: '₿',
    currencyPrefix: '$',
    candidateIds: ['BINANCE_SPOT:BTCUSDT', 'BINANCE:SPOT:BTCUSDT', 'BINANCE:SPOT:BTCUSD', 'EXNESS:FOREX:BTCUSD', 'crypto-btcusdt'],
    candidateSymbols: ['BTCUSD', 'BTCUSDT'],
  },
  {
    id: 'ethusd',
    label: 'ETHUSD',
    tag: 'CRYPTO',
    precision: 2,
    accent: '#627EEA',
    glyph: 'Ξ',
    currencyPrefix: '$',
    candidateIds: ['BINANCE_SPOT:ETHUSDT', 'BINANCE:SPOT:ETHUSDT', 'BINANCE:SPOT:ETHUSD', 'EXNESS:FOREX:ETHUSD', 'crypto-ethusdt'],
    candidateSymbols: ['ETHUSD', 'ETHUSDT'],
  },
  {
    id: 'eurusd',
    label: 'EURUSD',
    tag: 'FOREX',
    precision: 5,
    accent: '#089981',
    glyph: '€',
    currencyPrefix: '',
    candidateIds: ['EXNESS:FOREX:EURUSD', 'fx-eurusd', 'EURUSD'],
    candidateSymbols: ['EURUSD', 'EUR/USD'],
  },
];

function resolveBannerInstrument(
  def: BannerTickerDef,
  instruments: Instrument[],
): Instrument | null {
  for (const candId of def.candidateIds) {
    const found = instruments.find((i) => i.id.toUpperCase() === candId.toUpperCase());
    if (found) return found;
  }
  for (const candSym of def.candidateSymbols) {
    const found = instruments.find((i) => i.symbol.toUpperCase() === candSym.toUpperCase());
    if (found) return found;
  }
  return null;
}

function formatBannerPrice(
  value: number | undefined,
  precision: number,
  prefix: string,
): string {
  if (value === undefined || !Number.isFinite(value)) return '--';
  const formatted = value.toLocaleString('en-US', {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
  return `${prefix}${formatted}`;
}

const BANNER_LIVE_QUOTE_KEYS: Readonly<Record<string, string>> = {
  nifty50: 'NIFTY50',
  banknifty: 'BANKNIFTY',
  indiavix: 'INDIAVIX',
  btcusd: 'BTCUSDT',
  ethusd: 'ETHUSDT',
  eurusd: 'EURUSD',
};

interface ScannerBannerCardProps {
  def: BannerTickerDef;
  matchedInst: Instrument | null;
  onOpen: (def: BannerTickerDef, matchedInst: Instrument | null) => void;
}

const ScannerBannerCard: React.FC<ScannerBannerCardProps> = React.memo(({ def, matchedInst, onOpen }) => {
  const lookupKeys = useMemo(() => {
    const keys: string[] = [];
    if (matchedInst) {
      keys.push(matchedInst.id, matchedInst.symbol);
    }
    keys.push(...def.candidateIds, ...def.candidateSymbols);
    return Array.from(new Set(keys));
  }, [def, matchedInst]);

  const snap = useAppStore((s) => {
    const map = s.tickerSnapshots;
    for (const k of lookupKeys) {
      if (map[k]) return map[k];
    }
    return undefined;
  });

  const price = snap?.lastPrice;
  const pct = snap?.changePercent;
  const hasPct = pct !== undefined && Number.isFinite(pct);
  const isUp = hasPct ? pct >= 0 : true;
  const pctColor = hasPct ? (isUp ? '#089981' : '#F23645') : 'var(--text-secondary, #848E9C)';
  const pctBg = hasPct
    ? isUp
      ? 'rgba(8, 153, 129, 0.14)'
      : 'rgba(242, 54, 69, 0.14)'
    : 'var(--bg-panel-elevated, rgba(128, 128, 128, 0.12))';

  return (
    <button
      type="button"
      data-testid={`scanner-banner-card-${def.id}`}
      onClick={() => onOpen(def, matchedInst)}
      title={`Open ${def.label} chart`}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        padding: '9px 12px',
        borderRadius: '8px',
        border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.09))',
        background: 'var(--bg-panel-elevated, rgba(255, 255, 255, 0.03))',
        cursor: 'pointer',
        textAlign: 'left',
        minWidth: 0,
        transition: 'border-color 0.15s ease, transform 0.12s ease',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0 }}>
        <span
          aria-hidden="true"
          style={{
            width: '28px',
            height: '28px',
            borderRadius: '7px',
            background: `${def.accent}20`,
            color: def.accent,
            border: `1px solid ${def.accent}44`,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: def.glyph.length > 1 ? '10px' : '13px',
            fontWeight: 700,
            flexShrink: 0,
          }}
        >
          {def.glyph}
        </span>
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <span
            style={{
              fontSize: '12px',
              fontWeight: 700,
              color: 'var(--text-primary, #E1E3E6)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {def.label}
          </span>
          <span
            style={{
              fontSize: '10px',
              fontWeight: 600,
              color:
                def.id === 'indiavix' && price !== undefined && Number.isFinite(price) && price > 0
                  ? price >= 18
                    ? '#F23645'
                    : price < 13
                      ? '#089981'
                      : '#F59E0B'
                  : 'var(--text-secondary, #848E9C)',
              letterSpacing: '0.02em',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {def.id === 'indiavix' && price !== undefined && Number.isFinite(price) && price > 0
              ? `${price >= 18 ? 'HIGH' : price < 13 ? 'LOW' : 'NORMAL'} · ±${(price / 15.8745).toFixed(2)}%/D`
              : def.tag}
          </span>
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          gap: '2px',
          flexShrink: 0,
        }}
      >
        <span
          data-testid={`scanner-banner-price-${def.id}`}
          style={{
            fontSize: '13px',
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
            color: 'var(--text-primary, #E1E3E6)',
          }}
        >
          {formatBannerPrice(price, def.precision, def.currencyPrefix)}
        </span>
        <span
          data-testid={`scanner-banner-pct-${def.id}`}
          style={{
            fontSize: '10px',
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
            padding: '1px 6px',
            borderRadius: '4px',
            background: pctBg,
            color: pctColor,
          }}
        >
          {hasPct ? `${isUp ? '+' : ''}${pct.toFixed(2)}%` : '--'}
        </span>
      </div>
    </button>
  );
});

export const ScannerWorkspace: React.FC = () => {
  const instruments = useAppStore((s) => s.instruments);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const activeTool = useAppStore((s) => s.scannerPreferences.activeTool);
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);

  const launchSmartStrikePicker = useCallback(
    (targetMarket: 'NSE' | 'CRYPTO', symbol: string, bias: StrikePickerBias) => {
      const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9&-]/g, '');
      const mapped =
        clean === 'NIFTY50' ? 'NIFTY' : clean === 'NIFTYBANK' ? 'BANKNIFTY' : clean;
      if (!mapped) return;
      updateScannerPreferences({
        activeTool: 'smart-strike-picker',
        strikePicker: {
          market: targetMarket,
          underlying: mapped,
          selectedExpiry: '',
          bias,
        },
      });
    },
    [updateScannerPreferences],
  );

  const handlePickNseStrikes = useCallback(
    (sym: string, bias: StrikePickerBias) => {
      launchSmartStrikePicker('NSE', sym, bias);
    },
    [launchSmartStrikePicker],
  );

  const handlePickScriptStrikes = useCallback(
    (mkt: 'NSE' | 'CRYPTO', sym: string, bias: StrikePickerBias) => {
      launchSmartStrikePicker(mkt, sym, bias);
    },
    [launchSmartStrikePicker],
  );

  const themeColors = useMemo(
    () => ({
      canvasBg: isDark ? '#0C0E14' : '#F8FAFC',
      sidebarBg: isDark ? '#111520' : '#F8FAFC',
      outputBg: isDark ? '#0F131D' : '#FFFFFF',
      border: isDark ? 'rgba(255, 255, 255, 0.08)' : '#E2E8F0',
    }),
    [isDark],
  );

  // Real-time 2s live quotes polling via Electron Main (bypasses CSP, zero Python, genuine 24h/daily % change)
  // with graceful candle/NSE fallback when running outside Electron IPC (e.g. unit tests)
  useEffect(() => {
    let isCancelled = false;
    let livePollInFlight = false;
    let fallbackInFlight = false;
    let pollFailStreak = 0;
    let nextPollAllowedMs = 0;
    const lastLiveQuoteAtByBanner = new Map<string, number>();

    const commitBannerSnapshot = (
      def: BannerTickerDef,
      matched: Instrument | null,
      snap: InstrumentTickerSnapshot,
    ) => {
      const batch: Record<string, InstrumentTickerSnapshot> = {};
      if (matched) {
        batch[matched.id] = snap;
        batch[matched.symbol] = snap;
      }
      for (const cid of def.candidateIds) {
        batch[cid] = { ...snap, instrumentId: cid };
      }
      for (const csym of def.candidateSymbols) {
        batch[csym] = snap;
      }
      useAppStore.getState().setBatchTickerSnapshots(batch);
    };

    let cachedInstrumentsRef: Instrument[] | null = null;
    let resolvedBannerMap = new Map<string, Instrument | null>();
    const bannerAliasMap = new Map<string, BannerTickerDef>();
    for (const def of SCANNER_TOP_BANNER_TICKERS) {
      for (const cid of def.candidateIds) bannerAliasMap.set(cid.toUpperCase(), def);
      for (const csym of def.candidateSymbols) bannerAliasMap.set(csym.toUpperCase(), def);
    }

    const getResolvedBannerInstrument = (def: BannerTickerDef, list: Instrument[]): Instrument | null => {
      if (cachedInstrumentsRef !== list) {
        cachedInstrumentsRef = list;
        resolvedBannerMap = new Map();
        for (const d of SCANNER_TOP_BANNER_TICKERS) {
          const inst = resolveBannerInstrument(d, list);
          resolvedBannerMap.set(d.id, inst);
          if (inst) {
            bannerAliasMap.set(inst.id.toUpperCase(), d);
            bannerAliasMap.set(inst.symbol.toUpperCase(), d);
          }
        }
      }
      return resolvedBannerMap.get(def.id) ?? null;
    };

    const pollMainLiveQuotes = async (): Promise<Set<string>> => {
      const filled = new Set<string>();
      if (isCancelled || livePollInFlight) return filled;
      livePollInFlight = true;
      try {
        const quotes = await backendClient.fetchLiveQuotes([
          'NIFTY50',
          'BANKNIFTY',
          'INDIAVIX',
          'BTCUSDT',
          'ETHUSDT',
          'EURUSD',
        ]);
        if (isCancelled || !quotes || typeof quotes !== 'object') return filled;
        const state = useAppStore.getState();
        const batch: Record<string, InstrumentTickerSnapshot> = {};

        for (const def of SCANNER_TOP_BANNER_TICKERS) {
          const qKey = BANNER_LIVE_QUOTE_KEYS[def.id];
          const q = qKey ? quotes[qKey] : undefined;
          if (!q || !Number.isFinite(q.lastPrice) || q.lastPrice <= 0) continue;
          const matched = getResolvedBannerInstrument(def, state.instruments);
          const targetId = matched?.id ?? q.instrumentId ?? def.candidateIds[0];
          const snap: InstrumentTickerSnapshot = {
            instrumentId: targetId,
            lastPrice: q.lastPrice,
            changeAbs: Number.isFinite(q.changeAbs) ? q.changeAbs : 0,
            changePercent: Number.isFinite(q.changePercent) ? q.changePercent : 0,
            volume: Number.isFinite(q.volume) ? q.volume : 0,
            isPartial: false,
            updatedAtMs: q.updatedAtMs || Date.now(),
          };
          if (matched) {
            batch[matched.id] = snap;
            batch[matched.symbol] = snap;
          }
          for (const cid of def.candidateIds) {
            batch[cid] = { ...snap, instrumentId: cid };
          }
          for (const csym of def.candidateSymbols) {
            batch[csym] = snap;
          }
          filled.add(def.id);
          lastLiveQuoteAtByBanner.set(def.id, Date.now());
        }

        if (Object.keys(batch).length > 0 && !isCancelled) {
          useAppStore.getState().setBatchTickerSnapshots(batch);
          pollFailStreak = 0;
          nextPollAllowedMs = 0;
        } else if (!isCancelled) {
          pollFailStreak = Math.min(5, pollFailStreak + 1);
          nextPollAllowedMs = Date.now() + Math.min(30_000, 2_000 * Math.pow(2, pollFailStreak));
        }
      } catch {
        // Exponential backoff on network/rate-limit failure
        pollFailStreak = Math.min(5, pollFailStreak + 1);
        nextPollAllowedMs = Date.now() + Math.min(30_000, 2_000 * Math.pow(2, pollFailStreak));
      } finally {
        livePollInFlight = false;
      }
      return filled;
    };

    const fallbackBackoffByBanner = new Map<string, { fails: number; nextAllowedMs: number }>();

    const hydrateTickerFallback = async (def: BannerTickerDef, forceLive: boolean) => {
      // Never overwrite a fresh main-process live quote with stale candle bars
      const nowStart = Date.now();
      const lastLiveMs = lastLiveQuoteAtByBanner.get(def.id) ?? 0;
      if (nowStart - lastLiveMs < 15_000) return;
      const bo = fallbackBackoffByBanner.get(def.id);
      if (forceLive && bo && nowStart < bo.nextAllowedMs) return;

      const state = useAppStore.getState();
      const matched = getResolvedBannerInstrument(def, state.instruments);
      const targetId = matched?.id ?? def.candidateIds[0];
      const targetSym = matched?.symbol ?? def.candidateSymbols[0];
      const isFyers =
        matched?.dataProvider === 'FYERS' ||
        def.id === 'nifty50' ||
        def.id === 'banknifty' ||
        def.id === 'indiavix';

      const tryFetch = async (timeframe: '1D' | '1h') =>
        backendClient.fetchCandles({
          instrumentId: targetId,
          symbol: targetSym,
          timeframe,
          limit: 2,
          ...(forceLive ? { bypassCache: true, forceRefresh: true } : {}),
        });

      const markMiss = () => {
        const prev = fallbackBackoffByBanner.get(def.id)?.fails ?? 0;
        const fails = Math.min(4, prev + 1);
        const delayMs = Math.min(120_000, 30_000 * Math.pow(2, fails - 1));
        fallbackBackoffByBanner.set(def.id, { fails, nextAllowedMs: Date.now() + delayMs });
      };

      try {
        let resp = await tryFetch('1D');
        if (!resp?.candles || resp.candles.length === 0) {
          resp = await tryFetch('1h');
        }
        if (isCancelled) return;
        if (Date.now() - (lastLiveQuoteAtByBanner.get(def.id) ?? 0) < 15_000) return;

        if (!resp?.candles || resp.candles.length === 0) {
          if (def.id === 'indiavix' && typeof backendClient.fetchSectorRotation === 'function') {
            try {
              const sr = await backendClient.fetchSectorRotation({ timeframe: '1D' });
              const vix = sr?.indiaVix;
              if (
                !isCancelled &&
                Date.now() - (lastLiveQuoteAtByBanner.get(def.id) ?? 0) >= 15_000 &&
                vix &&
                Number.isFinite(vix.last) &&
                vix.last > 0
              ) {
                const pct = Number.isFinite(vix.pct1d) ? vix.pct1d : 0;
                const denom = 1 + pct / 100;
                const changeAbs = pct !== 0 && denom > 0 ? vix.last - vix.last / denom : 0;
                fallbackBackoffByBanner.delete(def.id);
                commitBannerSnapshot(def, matched, {
                  instrumentId: targetId,
                  lastPrice: vix.last,
                  changeAbs,
                  changePercent: pct,
                  volume: 0,
                  isPartial: false,
                  updatedAtMs: sr.updatedAtMs || Date.now(),
                });
                return;
              }
            } catch {
              // Ignore if NSE feed temporarily unavailable
            }
            markMiss();
            return;
          }
          if (isFyers && (def.id === 'nifty50' || def.id === 'banknifty')) {
            try {
              const chain = await backendClient.fetchOptionChain({
                underlying: def.id === 'nifty50' ? 'NIFTY' : 'BANKNIFTY',
                provider: 'NSE',
              });
              if (
                !isCancelled &&
                Date.now() - (lastLiveQuoteAtByBanner.get(def.id) ?? 0) >= 15_000 &&
                chain &&
                Number.isFinite(chain.spotPrice) &&
                chain.spotPrice > 0
              ) {
                const pct = Number.isFinite(chain.spotChange24hPct) ? chain.spotChange24hPct : 0;
                const denom = 1 + pct / 100;
                const changeAbs =
                  pct !== 0 && denom > 0 ? chain.spotPrice - chain.spotPrice / denom : 0;
                fallbackBackoffByBanner.delete(def.id);
                commitBannerSnapshot(def, matched, {
                  instrumentId: targetId,
                  lastPrice: chain.spotPrice,
                  changeAbs,
                  changePercent: pct,
                  volume: 0,
                  isPartial: false,
                  updatedAtMs: chain.updatedAtMs || Date.now(),
                });
                return;
              }
            } catch {
              // Ignore if NSE feed temporarily unavailable
            }
          }
          markMiss();
          return;
        }

        const latest = resp.candles[resp.candles.length - 1];
        if (!Number.isFinite(latest.close) || latest.close <= 0) {
          markMiss();
          return;
        }
        const prevBar = resp.candles.length >= 2 ? resp.candles[resp.candles.length - 2] : null;
        const refOpen =
          prevBar && Number.isFinite(prevBar.close) && prevBar.close > 0
            ? prevBar.close
            : Number.isFinite(latest.open) && latest.open > 0
              ? latest.open
              : latest.close;
        const changeAbs = latest.close - refOpen;
        const changePercent = refOpen > 0 ? (changeAbs / refOpen) * 100 : 0;

        fallbackBackoffByBanner.delete(def.id);
        commitBannerSnapshot(def, matched, {
          instrumentId: targetId,
          lastPrice: latest.close,
          changeAbs,
          changePercent,
          volume: latest.volume ?? 0,
          isPartial: false,
          updatedAtMs: latest.openTimeMs || Date.now(),
        });
      } catch {
        markMiss();
      }
    };

    const runInitialHydration = async () => {
      const filled = await pollMainLiveQuotes();
      if (isCancelled) return;
      const missing = SCANNER_TOP_BANNER_TICKERS.filter((d) => !filled.has(d.id));
      if (missing.length > 0 && !fallbackInFlight) {
        fallbackInFlight = true;
        try {
          await Promise.all(missing.map((def) => hydrateTickerFallback(def, false)));
        } finally {
          fallbackInFlight = false;
        }
      }
    };

    void runInitialHydration();

    // Reflect incoming Main-process quote/trade stream events ONLY for the 6 banner tickers across aliases
    const unsubscribeStream = window.insiderview?.stream?.onEvent?.((event) => {
      if (isCancelled || !event?.payload) return;
      const p = event.payload as Record<string, unknown>;
      const instId = String(p.instrumentId || '').trim();
      const rawSym = String(p.symbol || '').trim();
      const matchedDef =
        (instId ? bannerAliasMap.get(instId.toUpperCase()) : undefined) ??
        (rawSym ? bannerAliasMap.get(rawSym.toUpperCase()) : undefined);
      if (!matchedDef) return;

      let nextPrice = NaN;
      if (event.type === 'live_quote_update') {
        const bid = Number(p.bid);
        const ask = Number(p.ask);
        const fallbackMid = Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0 ? (bid + ask) / 2 : NaN;
        nextPrice = Number(p.mid ?? p.lastPrice ?? p.ltp ?? fallbackMid);
      } else if (event.type === 'live_trade_update' || event.type === 'live_trade') {
        nextPrice = Number(p.price);
      } else {
        return;
      }

      if (!Number.isFinite(nextPrice) || nextPrice <= 0) return;
      const state = useAppStore.getState();
      const matchedInst = getResolvedBannerInstrument(matchedDef, state.instruments);
      const targetId = matchedInst?.id || instId || matchedDef.candidateIds[0];
      const prevSnap =
        state.tickerSnapshots[targetId] ??
        (instId ? state.tickerSnapshots[instId] : undefined) ??
        state.tickerSnapshots[matchedDef.candidateIds[0]];
      const refOpen =
        prevSnap &&
        Number.isFinite(prevSnap.lastPrice) &&
        typeof prevSnap.changeAbs === 'number' &&
        Number.isFinite(prevSnap.changeAbs)
          ? prevSnap.lastPrice - prevSnap.changeAbs
          : nextPrice;
      const changeAbs = nextPrice - refOpen;
      const changePercent = refOpen > 0 ? (changeAbs / refOpen) * 100 : 0;
      const snap: InstrumentTickerSnapshot = {
        instrumentId: targetId,
        lastPrice: nextPrice,
        changeAbs,
        changePercent,
        volume: prevSnap?.volume ?? Number(p.quantity || 0),
        isPartial: false,
        updatedAtMs: Number(p.timestampMs || Date.now()),
      };
      commitBannerSnapshot(matchedDef, matchedInst, snap);
      lastLiveQuoteAtByBanner.set(matchedDef.id, Date.now());
    });

    // Real-time 2-second live quote refresh loop (pauses when hidden or outside Scanner workspace, backoff-guarded)
    const livePollTimer = window.setInterval(() => {
      if (isCancelled || (typeof document !== 'undefined' && document.hidden)) return;
      if (useAppStore.getState().activeWorkspace !== 'scanner') return;
      if (nextPollAllowedMs > 0 && Date.now() < nextPollAllowedMs) return;
      void pollMainLiveQuotes();
    }, 2_000);

    // Backup fallback refresh every 15s ONLY for any card whose live quote is stale
    const fallbackTimer = window.setInterval(() => {
      if (isCancelled || fallbackInFlight || (typeof document !== 'undefined' && document.hidden)) return;
      if (useAppStore.getState().activeWorkspace !== 'scanner') return;
      const nowMs = Date.now();
      const staleDefs = SCANNER_TOP_BANNER_TICKERS.filter(
        (d) => nowMs - (lastLiveQuoteAtByBanner.get(d.id) ?? 0) >= 15_000,
      );
      if (staleDefs.length === 0) return;
      fallbackInFlight = true;
      void Promise.all(staleDefs.map((def) => hydrateTickerFallback(def, true))).finally(() => {
        fallbackInFlight = false;
      });
    }, 15_000);

    return () => {
      isCancelled = true;
      window.clearInterval(livePollTimer);
      window.clearInterval(fallbackTimer);
      unsubscribeStream?.();
    };
  }, []);

  const bannerCards = useMemo(
    () =>
      SCANNER_TOP_BANNER_TICKERS.map((def) => ({
        def,
        matchedInst: resolveBannerInstrument(def, instruments),
      })),
    [instruments],
  );

  const handleOpenTickerChart = useCallback((def: BannerTickerDef, matchedInst: Instrument | null) => {
    const store = useAppStore.getState();
    if (!matchedInst) {
      if (def.id === 'nifty50' || def.id === 'banknifty' || def.id === 'indiavix') {
        openNseSpotChart(def.candidateSymbols[0], { isIndex: true, timeframe: '5m' });
        return;
      }
      const fallbackSym = BANNER_LIVE_QUOTE_KEYS[def.id] ?? def.candidateSymbols[0];
      store.addChartTab({
        symbol: fallbackSym,
        instrumentId: def.candidateIds[0],
        title: `${def.label} · 5m`,
        timeframe: '5m',
        chartType: 'candlestick',
      });
      store.setActiveWorkspace('chart');
      return;
    }
    const chartTab = store.chartTabs.find(
      (t) =>
        t.tabType !== 'option-chain' &&
        t.tabType !== 'scanner' &&
        t.tabType !== 'journal' &&
        t.tabType !== 'calendar' &&
        t.tabType !== 'cot',
    );
    if (chartTab) {
      store.setActiveChartTab(chartTab.id);
    } else {
      store.addChartTab({ tabType: 'chart' });
    }
    store.setSelectedInstrument(matchedInst);
    store.setActiveWorkspace('chart');
  }, []);

  return (
    <div
      className="scanner-workspace-root"
      data-testid="scanner-workspace"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        background: 'var(--bg-canvas, #0C0E14)',
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      <div
        className="scanner-top-banner"
        data-testid="scanner-top-banner"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
          gap: '10px',
          padding: '10px 14px',
          background: 'var(--bg-panel, #131722)',
          borderBottom: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.08))',
          flexShrink: 0,
        }}
      >
        {bannerCards.map(({ def, matchedInst }) => (
          <ScannerBannerCard
            key={def.id}
            def={def}
            matchedInst={matchedInst}
            onOpen={handleOpenTickerChart}
          />
        ))}
      </div>

      {/* Split Workspace Body (IndicatorsModal-style Left Titles | Vertical Divider | Right Output) */}
      <div
        data-testid="scanner-split-body"
        style={{
          display: 'flex',
          flexDirection: 'row',
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          overflow: 'hidden',
          background: themeColors.canvasBg,
        }}
      >
        {/* Left Sidebar (Vertical Divider between Title Side & Output Side) */}
        <aside
          data-testid="scanner-sidebar"
          aria-label="Scanner Tools"
          style={{
            width: 215,
            minWidth: 215,
            background: themeColors.sidebarBg,
            borderRight: `1px solid ${themeColors.border}`,
            padding: '12px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            overflowY: 'auto',
          }}
        >
          {[
            {
              id: 'insider-pulse' as const,
              label: 'Insider Pulse',
              icon: Radio,
            },
            {
              id: 'smart-strike-picker' as const,
              label: 'Smart Strike Picker',
              icon: Crosshair,
            },
            {
              id: 'strategy-payoff' as const,
              label: 'Strategy Payoff',
              icon: LineChart,
            },
            {
              id: 'nse-movers' as const,
              label: 'NSE Top 10 Movers',
              icon: TrendingUp,
            },
            {
              id: 'option-walls' as const,
              label: 'OI & GEX Wall Scanner',
              icon: Shield,
            },
            {
              id: 'fii-dii' as const,
              label: 'FII / DII Flow',
              icon: Activity,
            },
            {
              id: 'sector-rotation' as const,
              label: 'Sector Rotation',
              icon: Compass,
            },
            {
              id: 'fo-buildup' as const,
              label: 'F&O Buildup',
              icon: Layers,
            },
            {
              id: 'delivery-scanner' as const,
              label: 'Delivery % + Vol',
              icon: PackageCheck,
            },
            {
              id: 'fo-ban' as const,
              label: 'F&O Ban & MWPL',
              icon: Ban,
            },
            {
              id: 'event-calendar' as const,
              label: 'Results & Events',
              icon: CalendarClock,
            },
          ].map((tool) => {
            const active = activeTool === tool.id;
            const Icon = tool.icon;
            return (
              <button
                key={tool.id}
                type="button"
                data-testid={`scanner-title-item-${tool.id}`}
                onClick={() => updateScannerPreferences({ activeTool: tool.id as ScannerToolId })}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  width: '100%',
                  padding: '8px 10px',
                  borderRadius: 6,
                  border: 'none',
                  background: active ? '#2962FF' : 'transparent',
                  color: active ? '#FFFFFF' : isDark ? '#E1E3E6' : '#0F172A',
                  cursor: 'pointer',
                  fontSize: 12.5,
                  fontWeight: 600,
                  textAlign: 'left',
                }}
              >
                <Icon size={14} strokeWidth={2} />
                <span>{tool.label}</span>
              </button>
            );
          })}
        </aside>

        {/* Right Output Area */}
        <main
          data-testid="scanner-output-pane"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            minHeight: 0,
            overflow: 'hidden',
            background: themeColors.outputBg,
          }}
        >
          {activeTool === 'insider-pulse' ? (
            <InsiderPulsePanel variant="full" />
          ) : activeTool === 'smart-strike-picker' ? (
            <SmartStrikePicker />
          ) : activeTool === 'strategy-payoff' ? (
            <StrategyPayoffPanel />
          ) : activeTool === 'nse-movers' ? (
            <NseTopMoversPanel onPickStrikesForSymbol={handlePickNseStrikes} />
          ) : activeTool === 'option-walls' ? (
            <OptionWallScannerPanel onPickStrikesForScript={handlePickScriptStrikes} />
          ) : activeTool === 'fii-dii' ? (
            <FiiDiiFlowPanel />
          ) : activeTool === 'sector-rotation' ? (
            <SectorRotationPanel onPickStrikesForSymbol={handlePickNseStrikes} />
          ) : activeTool === 'fo-buildup' ? (
            <FoBuildupPanel onPickStrikesForSymbol={handlePickNseStrikes} />
          ) : activeTool === 'delivery-scanner' ? (
            <DeliveryScannerPanel onPickStrikesForSymbol={handlePickNseStrikes} />
          ) : activeTool === 'fo-ban' ? (
            <FoBanMwplPanel onPickStrikesForSymbol={handlePickNseStrikes} />
          ) : (
            <EventCalendarPanel onPickStrikesForSymbol={handlePickNseStrikes} />
          )}
        </main>
      </div>
    </div>
  );
};
