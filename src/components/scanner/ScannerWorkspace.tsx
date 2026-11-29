import React, { useEffect, useMemo } from 'react';
import {
  Activity,
  Ban,
  CalendarClock,
  Compass,
  Crosshair,
  Layers,
  LineChart,
  PackageCheck,
  Shield,
  TrendingUp,
  Zap,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type { Instrument, InstrumentTickerSnapshot, ScannerToolId } from '../../types/market';
import { DeliveryScannerPanel } from './DeliveryScannerPanel';
import { EventCalendarPanel } from './EventCalendarPanel';
import { FiiDiiFlowPanel } from './FiiDiiFlowPanel';
import { FoBanMwplPanel } from './FoBanMwplPanel';
import { FoBuildupPanel } from './FoBuildupPanel';
import { NseTopMoversPanel } from './NseTopMoversPanel';
import { OptionWallScannerPanel } from './OptionWallScannerPanel';
import { SectorRotationPanel } from './SectorRotationPanel';
import { SmartStrikePicker } from './SmartStrikePicker';
import { StrategyPayoffPanel } from './StrategyPayoffPanel';
import { OrderflowScannerPanel } from './OrderflowScannerPanel';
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
    candidateIds: ['BINANCE:SPOT:BTCUSD', 'EXNESS:FOREX:BTCUSD', 'BINANCE:SPOT:BTCUSDT', 'BINANCE:FUTURES:BTCUSDT', 'crypto-btcusdt'],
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
    candidateIds: ['BINANCE:SPOT:ETHUSD', 'EXNESS:FOREX:ETHUSD', 'BINANCE:SPOT:ETHUSDT', 'BINANCE:FUTURES:ETHUSDT', 'crypto-ethusdt'],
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

function resolveBannerSnapshot(
  def: BannerTickerDef,
  matchedInst: Instrument | null,
  tickerSnapshots: Record<string, InstrumentTickerSnapshot>,
): InstrumentTickerSnapshot | undefined {
  const lookupKeys: string[] = [];
  if (matchedInst) {
    lookupKeys.push(matchedInst.id, matchedInst.symbol);
  }
  lookupKeys.push(...def.candidateIds, ...def.candidateSymbols);

  for (const key of lookupKeys) {
    if (tickerSnapshots[key]) {
      return tickerSnapshots[key];
    }
  }
  const upperSet = new Set(lookupKeys.map((k) => k.toUpperCase()));
  for (const [k, snap] of Object.entries(tickerSnapshots)) {
    if (upperSet.has(k.toUpperCase())) {
      return snap;
    }
  }
  return undefined;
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

export const ScannerWorkspace: React.FC = () => {
  const instruments = useAppStore((s) => s.instruments);
  const tickerSnapshots = useAppStore((s) => s.tickerSnapshots);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const activeTool = useAppStore((s) => s.scannerPreferences.activeTool);
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);

  const launchSmartStrikePicker = (
    targetMarket: 'NSE' | 'CRYPTO',
    symbol: string,
    bias: StrikePickerBias,
  ) => {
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
  };

  const themeColors = useMemo(
    () => ({
      canvasBg: isDark ? '#0C0E14' : '#F8FAFC',
      sidebarBg: isDark ? '#111520' : '#F8FAFC',
      outputBg: isDark ? '#0F131D' : '#FFFFFF',
      border: isDark ? 'rgba(255, 255, 255, 0.08)' : '#E2E8F0',
    }),
    [isDark],
  );

  // Hydrate initial quotes from cached/historical candles and stream live updates for the 5 banner cards
  useEffect(() => {
    let isCancelled = false;
    const lastFetchByBannerMs = new Map<string, number>();

    const hydrateTicker = async (def: BannerTickerDef, forceLive: boolean) => {
      const state = useAppStore.getState();
      const matched = resolveBannerInstrument(def, state.instruments);
      const targetId = matched?.id ?? def.candidateIds[0];
      const targetSym = matched?.symbol ?? def.candidateSymbols[0];
      const isFyers =
        matched?.dataProvider === 'FYERS' ||
        def.id === 'nifty50' ||
        def.id === 'banknifty' ||
        def.id === 'indiavix';
      const isExness = matched?.dataProvider === 'EXNESS_API' || def.id === 'eurusd';
      const nowMs = Date.now();
      const minInterval = isFyers ? 60_000 : isExness ? 45_000 : 8_000;
      if (forceLive && nowMs - (lastFetchByBannerMs.get(def.id) ?? 0) < minInterval) {
        return;
      }
      lastFetchByBannerMs.set(def.id, nowMs);

      const tryFetch = async (timeframe: '1D' | '1h', allowBackfill: boolean) =>
        backendClient.fetchCandles({
          instrumentId: targetId,
          symbol: targetSym,
          timeframe,
          limit: 2,
          ...(allowBackfill ? {} : { autoBackfill: false }),
          ...(forceLive && !isFyers ? { bypassCache: true, forceRefresh: true } : {}),
        });

      try {
        let resp = await tryFetch('1h', !isFyers);
        if ((!resp?.candles || resp.candles.length === 0) && isFyers && !forceLive) {
          resp = await tryFetch('1h', true);
        }
        if (!resp?.candles || resp.candles.length === 0) {
          resp = await tryFetch('1D', true);
        }
        if (isCancelled) return;

        if (!resp?.candles || resp.candles.length === 0) {
          // Fallback for INDIA VIX from NSE allIndices (already cached via Sector Rotation endpoint)
          if (def.id === 'indiavix' && typeof backendClient.fetchSectorRotation === 'function') {
            try {
              const sr = await backendClient.fetchSectorRotation({ timeframe: '1D' });
              const vix = sr?.indiaVix;
              if (!isCancelled && vix && Number.isFinite(vix.last) && vix.last > 0) {
                const pct = Number.isFinite(vix.pct1d) ? vix.pct1d : 0;
                const changeAbs = pct !== 0 ? vix.last - vix.last / (1 + pct / 100) : 0;
                const snap: InstrumentTickerSnapshot = {
                  instrumentId: targetId,
                  lastPrice: vix.last,
                  changeAbs,
                  changePercent: pct,
                  volume: 0,
                  isPartial: false,
                  updatedAtMs: sr.updatedAtMs || Date.now(),
                };
                useAppStore.getState().setBatchTickerSnapshots({
                  [targetId]: snap,
                  [def.candidateIds[0]]: snap,
                  [def.candidateSymbols[0]]: snap,
                  ...(matched?.symbol ? { [matched.symbol]: snap } : {}),
                });
              }
            } catch {
              // Ignore if NSE feed temporarily unavailable
            }
            return;
          }
          // Fallback for NIFTY 50 / BANK NIFTY when FYERS historical candles aren't cached/connected:
          // NSE public option chain exposes genuine spotPrice via existing IPC without FYERS login.
          if (def.id === 'nifty50' || def.id === 'banknifty') {
            try {
              const chain = await backendClient.fetchOptionChain({
                underlying: def.id === 'nifty50' ? 'NIFTY' : 'BANKNIFTY',
                provider: 'NSE',
              });
              if (!isCancelled && chain && Number.isFinite(chain.spotPrice) && chain.spotPrice > 0) {
                const pct = Number.isFinite(chain.spotChange24hPct) ? chain.spotChange24hPct : 0;
                const changeAbs = pct !== 0 ? chain.spotPrice - chain.spotPrice / (1 + pct / 100) : 0;
                const snap: InstrumentTickerSnapshot = {
                  instrumentId: targetId,
                  lastPrice: chain.spotPrice,
                  changeAbs,
                  changePercent: pct,
                  volume: 0,
                  isPartial: false,
                  updatedAtMs: chain.updatedAtMs || Date.now(),
                };
                useAppStore.getState().setBatchTickerSnapshots({
                  [targetId]: snap,
                  [def.candidateIds[0]]: snap,
                  [def.candidateSymbols[0]]: snap,
                  ...(matched?.symbol ? { [matched.symbol]: snap } : {}),
                });
              }
            } catch {
              // Ignore if NSE feed temporarily unavailable
            }
          }
          return;
        }

        const latest = resp.candles[resp.candles.length - 1];
        if (!Number.isFinite(latest.close) || latest.close <= 0) return;
        const prevBar = resp.candles.length >= 2 ? resp.candles[resp.candles.length - 2] : null;
        const refOpen =
          prevBar && Number.isFinite(prevBar.close) && prevBar.close > 0
            ? prevBar.close
            : Number.isFinite(latest.open) && latest.open > 0
              ? latest.open
              : latest.close;
        const changeAbs = latest.close - refOpen;
        const changePercent = refOpen > 0 ? (changeAbs / refOpen) * 100 : 0;

        const snap: InstrumentTickerSnapshot = {
          instrumentId: targetId,
          lastPrice: latest.close,
          changeAbs,
          changePercent,
          volume: latest.volume ?? 0,
          isPartial: false,
          updatedAtMs: latest.openTimeMs || Date.now(),
        };
        const batch: Record<string, InstrumentTickerSnapshot> = {
          [targetId]: snap,
          [def.candidateIds[0]]: snap,
          [def.candidateSymbols[0]]: snap,
        };
        if (matched?.symbol) {
          batch[matched.symbol] = snap;
        }
        useAppStore.getState().setBatchTickerSnapshots(batch);
      } catch {
        // Ignore transient offline errors; existing cached or WS values remain visible
      }
    };

    void Promise.all(SCANNER_TOP_BANNER_TICKERS.map((def) => hydrateTicker(def, false)));

    // Listen to backend/Electron stream events (Forex quotes, Index/Crypto trades & candles)
    const unsubscribeStream = window.insiderview?.stream?.onEvent?.((event) => {
      if (isCancelled || !event?.payload) return;
      const p = event.payload as Record<string, unknown>;
      const instId = String(p.instrumentId || '').trim();
      if (!instId) return;

      if (event.type === 'live_quote_update') {
        const midPrice = Number(p.mid ?? ((Number(p.bid) + Number(p.ask)) / 2));
        if (!Number.isFinite(midPrice) || midPrice <= 0) return;
        const prevSnap = useAppStore.getState().tickerSnapshots[instId];
        const refOpen =
          prevSnap &&
          Number.isFinite(prevSnap.lastPrice) &&
          typeof prevSnap.changeAbs === 'number' &&
          Number.isFinite(prevSnap.changeAbs)
            ? prevSnap.lastPrice - prevSnap.changeAbs
            : midPrice;
        const changeAbs = midPrice - refOpen;
        const changePercent = refOpen > 0 ? (changeAbs / refOpen) * 100 : 0;
        useAppStore.getState().setTickerSnapshot(instId, {
          instrumentId: instId,
          lastPrice: midPrice,
          changeAbs,
          changePercent,
          volume: prevSnap?.volume ?? 0,
          isPartial: false,
          updatedAtMs: Number(p.timestampMs || Date.now()),
        });
      } else if (event.type === 'live_trade') {
        const price = Number(p.price);
        if (!Number.isFinite(price) || price <= 0) return;
        const prevSnap = useAppStore.getState().tickerSnapshots[instId];
        const refOpen =
          prevSnap &&
          Number.isFinite(prevSnap.lastPrice) &&
          typeof prevSnap.changeAbs === 'number' &&
          Number.isFinite(prevSnap.changeAbs)
            ? prevSnap.lastPrice - prevSnap.changeAbs
            : price;
        const changeAbs = price - refOpen;
        const changePercent = refOpen > 0 ? (changeAbs / refOpen) * 100 : 0;
        useAppStore.getState().setTickerSnapshot(instId, {
          instrumentId: instId,
          lastPrice: price,
          changeAbs,
          changePercent,
          volume: prevSnap?.volume ?? Number(p.quantity || 0),
          isPartial: false,
          updatedAtMs: Number(p.timestampMs || Date.now()),
        });
      }
    });

    // Live sub-second public Spot WebSocket ticker for BTCUSD & ETHUSD via Binance Vision
    // (`data-stream.binance.vision` resolves cleanly without ISP DNS hijacking & uses zero REST weight)
    let binanceTickerWs: WebSocket | null = null;
    let wsReconnectTimer: number | null = null;
    const applyCryptoPairTick = (
      sym: string,
      lastPrice: number,
      changeAbs: number,
      changePercent: number,
      volume: number,
      updatedAtMs: number,
    ) => {
      if (!Number.isFinite(lastPrice) || lastPrice <= 0) return;
      const snap: InstrumentTickerSnapshot = {
        instrumentId: `BINANCE:SPOT:${sym}`,
        lastPrice,
        changeAbs,
        changePercent,
        volume,
        isPartial: false,
        updatedAtMs,
      };
      if (sym === 'BTCUSDT') {
        useAppStore.getState().setBatchTickerSnapshots({
          'BINANCE:SPOT:BTCUSDT': snap,
          'BINANCE:SPOT:BTCUSD': { ...snap, instrumentId: 'BINANCE:SPOT:BTCUSD' },
          BTCUSD: snap,
          BTCUSDT: snap,
        });
      } else if (sym === 'ETHUSDT') {
        useAppStore.getState().setBatchTickerSnapshots({
          'BINANCE:SPOT:ETHUSDT': snap,
          'BINANCE:SPOT:ETHUSD': { ...snap, instrumentId: 'BINANCE:SPOT:ETHUSD' },
          ETHUSD: snap,
          ETHUSDT: snap,
        });
      }
    };

    const pollCryptoVisionRest = async () => {
      if (isCancelled || typeof fetch === 'undefined') return;
      try {
        const res = await fetch(
          'https://data-api.binance.vision/api/v3/ticker/24hr?symbols=%5B%22BTCUSDT%22%2C%22ETHUSDT%22%5D',
        );
        if (!res.ok || isCancelled) return;
        const rows = (await res.json()) as Array<{
          symbol?: string;
          lastPrice?: string;
          priceChange?: string;
          priceChangePercent?: string;
          volume?: string;
          closeTime?: number;
        }>;
        if (!Array.isArray(rows)) return;
        for (const r of rows) {
          const sym = r.symbol?.toUpperCase();
          if (sym !== 'BTCUSDT' && sym !== 'ETHUSDT') continue;
          const lastPrice = Number(r.lastPrice);
          const changeAbs = Number(r.priceChange) || 0;
          const changePercent = Number(r.priceChangePercent) || 0;
          applyCryptoPairTick(
            sym,
            lastPrice,
            changeAbs,
            changePercent,
            Number(r.volume) || 0,
            Number(r.closeTime) || Date.now(),
          );
        }
      } catch {
        // Silent fallback when offline or inside unit tests
      }
    };

    const connectBannerWs = () => {
      if (isCancelled || typeof WebSocket === 'undefined') return;
      try {
        const ws = new WebSocket(
          'wss://data-stream.binance.vision:9443/stream?streams=btcusdt@miniTicker/ethusdt@miniTicker',
        );
        binanceTickerWs = ws;
        ws.onmessage = (msg) => {
          if (isCancelled) return;
          try {
            const parsed = JSON.parse(String(msg.data)) as {
              data?: { s?: string; c?: string; o?: string; v?: string; E?: number };
            };
            const d = parsed?.data;
            const sym = d?.s?.toUpperCase();
            if (sym !== 'BTCUSDT' && sym !== 'ETHUSDT') return;
            const lastPrice = Number(d?.c);
            const open24h = Number(d?.o);
            if (!Number.isFinite(lastPrice) || lastPrice <= 0) return;
            const changeAbs = Number.isFinite(open24h) && open24h > 0 ? lastPrice - open24h : 0;
            const changePercent =
              Number.isFinite(open24h) && open24h > 0 ? (changeAbs / open24h) * 100 : 0;
            applyCryptoPairTick(
              sym,
              lastPrice,
              changeAbs,
              changePercent,
              Number(d?.v) || 0,
              Number(d?.E) || Date.now(),
            );
          } catch {
            // Ignore malformed ticker frames
          }
        };
        ws.onclose = () => {
          binanceTickerWs = null;
          if (!isCancelled) {
            wsReconnectTimer = window.setTimeout(connectBannerWs, 3000);
          }
        };
        ws.onerror = () => {
          try {
            ws.close();
          } catch {}
        };
      } catch {
        // Fallback to Vision REST polling
      }
    };
    connectBannerWs();
    void pollCryptoVisionRest();

    const cryptoPollTimer = window.setInterval(() => {
      if (isCancelled) return;
      void pollCryptoVisionRest();
    }, 3_000);

    const refreshTimer = window.setInterval(() => {
      if (isCancelled) return;
      void Promise.all(SCANNER_TOP_BANNER_TICKERS.map((def) => hydrateTicker(def, true)));
    }, 10_000);

    return () => {
      isCancelled = true;
      window.clearInterval(cryptoPollTimer);
      window.clearInterval(refreshTimer);
      if (wsReconnectTimer !== null) {
        window.clearTimeout(wsReconnectTimer);
      }
      if (binanceTickerWs) {
        try {
          binanceTickerWs.onclose = null;
          binanceTickerWs.close();
        } catch {}
      }
      unsubscribeStream?.();
    };
  }, []);

  const cards = useMemo(
    () =>
      SCANNER_TOP_BANNER_TICKERS.map((def) => {
        const matchedInst = resolveBannerInstrument(def, instruments);
        const snap = resolveBannerSnapshot(def, matchedInst, tickerSnapshots);
        return { def, matchedInst, snap };
      }),
    [instruments, tickerSnapshots],
  );

  const handleOpenTickerChart = (def: BannerTickerDef, matchedInst: Instrument | null) => {
    const store = useAppStore.getState();
    const chartTab = store.chartTabs.find(
      (t) => t.tabType !== 'option-chain' && t.tabType !== 'scanner',
    );
    if (chartTab) {
      store.setActiveChartTab(chartTab.id);
    } else {
      store.addChartTab({ tabType: 'chart' });
    }
    if (matchedInst) {
      store.setSelectedInstrument(matchedInst);
    } else {
      store.setSelectedSymbol(def.candidateSymbols[0]);
    }
    store.setActiveWorkspace('chart');
  };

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
        {cards.map(({ def, matchedInst, snap }) => {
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
              key={def.id}
              type="button"
              data-testid={`scanner-banner-card-${def.id}`}
              onClick={() => handleOpenTickerChart(def, matchedInst)}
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
        })}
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
            {
              id: 'orderflow-scanner' as const,
              label: 'Orderflow Screener',
              icon: Zap,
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
          {activeTool === 'smart-strike-picker' ? (
            <SmartStrikePicker />
          ) : activeTool === 'strategy-payoff' ? (
            <StrategyPayoffPanel />
          ) : activeTool === 'nse-movers' ? (
            <NseTopMoversPanel
              onPickStrikesForSymbol={(sym: string, bias: StrikePickerBias) => {
                launchSmartStrikePicker('NSE', sym, bias);
              }}
            />
          ) : activeTool === 'option-walls' ? (
            <OptionWallScannerPanel
              onPickStrikesForScript={(mkt, sym, bias) => {
                launchSmartStrikePicker(mkt, sym, bias);
              }}
            />
          ) : activeTool === 'fii-dii' ? (
            <FiiDiiFlowPanel />
          ) : activeTool === 'sector-rotation' ? (
            <SectorRotationPanel
              onPickStrikesForSymbol={(sym, bias) => {
                launchSmartStrikePicker('NSE', sym, bias);
              }}
            />
          ) : activeTool === 'fo-buildup' ? (
            <FoBuildupPanel
              onPickStrikesForSymbol={(sym, bias) => {
                launchSmartStrikePicker('NSE', sym, bias);
              }}
            />
          ) : activeTool === 'delivery-scanner' ? (
            <DeliveryScannerPanel
              onPickStrikesForSymbol={(sym, bias) => {
                launchSmartStrikePicker('NSE', sym, bias);
              }}
            />
          ) : activeTool === 'fo-ban' ? (
            <FoBanMwplPanel
              onPickStrikesForSymbol={(sym, bias) => {
                launchSmartStrikePicker('NSE', sym, bias);
              }}
            />
          ) : activeTool === 'orderflow-scanner' ? (
            <OrderflowScannerPanel
              onOpenSymbolChart={(sym, instId) => {
                const store = useAppStore.getState();
                const matched = store.instruments.find(
                  (i) =>
                    (instId && i.id === instId) ||
                    i.symbol.toUpperCase() === sym.toUpperCase(),
                );
                if (matched) {
                  store.setSelectedInstrument(matched);
                } else {
                  store.setSelectedSymbol(sym);
                }
                store.setActiveWorkspace('chart');
              }}
            />
          ) : (
            <EventCalendarPanel
              onPickStrikesForSymbol={(sym, bias) => {
                launchSmartStrikePicker('NSE', sym, bias);
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
};
