import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Activity,
  ExternalLink,
  Flame,
  Maximize2,
  Pause,
  Play,
  Radio,
  Search,
  Shield,
  Trash2,
  TrendingDown,
  TrendingUp,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import {
  formatPulseNotional,
  insiderPulseEngine,
  type InsiderPulseEvent,
  type InsiderPulseEventKind,
  type InsiderPulseMarket,
} from '../../services/insiderPulseEngine';
import { useAppStore } from '../../store/useAppStore';
import type { Instrument } from '../../types/market';

export interface InsiderPulsePanelProps {
  variant?: 'dock' | 'full';
}

type KindFilter = 'ALL' | InsiderPulseEventKind;
type MarketFilter = 'ALL' | InsiderPulseMarket;

const MIN_SIZE_OPTIONS: ReadonlyArray<{ label: string; value: number }> = [
  { label: 'All Size', value: 0 },
  { label: '$25K+', value: 25_000 },
  { label: '$50K+', value: 50_000 },
  { label: '$100K+', value: 100_000 },
  { label: '$250K+', value: 250_000 },
  { label: '$500K+', value: 500_000 },
  { label: '$1M+', value: 1_000_000 },
];

const KIND_TABS: ReadonlyArray<{ id: KindFilter; label: string; shortLabel: string }> = [
  { id: 'ALL', label: 'All Flow', shortLabel: 'All' },
  { id: 'WHALE', label: 'Whales', shortLabel: 'Whale' },
  { id: 'SWEEP', label: 'Sweeps', shortLabel: 'Sweep' },
  { id: 'ABSORPTION', label: 'Absorption', shortLabel: 'Absorb' },
  { id: 'LIQUIDATION', label: 'Liquidations', shortLabel: 'Liq' },
  { id: 'TICK_FLOW', label: 'FX / NSE', shortLabel: 'FX/NSE' },
];

function formatPulseTime(tsMs: number): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '--:--:--';
  try {
    const d = new Date(tsMs);
    if (Number.isNaN(d.getTime())) return '--:--:--';
    return d.toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '--:--:--';
  }
}

function formatPulsePrice(price: number): string {
  if (!Number.isFinite(price)) return '--';
  if (price >= 1000) return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (price >= 10) return price.toFixed(3);
  if (price >= 1) return price.toFixed(4);
  return price.toFixed(5);
}

function resolveBadgeMeta(ev: InsiderPulseEvent): {
  label: string;
  bg: string;
  border: string;
  color: string;
} {
  if (ev.kind === 'LIQUIDATION') {
    const isLongLiq = ev.side === 'SELL';
    return {
      label: isLongLiq ? 'LONG LIQ' : 'SHORT LIQ',
      bg: isLongLiq ? 'rgba(249, 115, 22, 0.16)' : 'rgba(168, 85, 247, 0.18)',
      border: isLongLiq ? 'rgba(249, 115, 22, 0.45)' : 'rgba(168, 85, 247, 0.48)',
      color: isLongLiq ? '#FB923C' : '#C084FC',
    };
  }
  if (ev.kind === 'ABSORPTION') {
    const isBull = ev.side === 'BUY';
    return {
      label: isBull ? 'BID ABSORB' : 'ASK ABSORB',
      bg: isBull ? 'rgba(14, 165, 233, 0.16)' : 'rgba(245, 158, 11, 0.16)',
      border: isBull ? 'rgba(14, 165, 233, 0.48)' : 'rgba(245, 158, 11, 0.48)',
      color: isBull ? '#38BDF8' : '#FBBF24',
    };
  }
  if (ev.kind === 'SWEEP') {
    const isBull = ev.side === 'BUY';
    return {
      label: isBull ? 'BUY SWEEP' : 'SELL SWEEP',
      bg: isBull ? 'rgba(8, 153, 129, 0.18)' : 'rgba(242, 54, 69, 0.18)',
      border: isBull ? 'rgba(8, 153, 129, 0.5)' : 'rgba(242, 54, 69, 0.5)',
      color: isBull ? '#34D399' : '#FB7185',
    };
  }
  if (ev.kind === 'TICK_FLOW') {
    const isBull = ev.side === 'BUY';
    return {
      label: ev.market === 'NSE' ? (isBull ? 'NSE SURGE' : 'NSE DROP') : isBull ? 'FX PULSE ↑' : 'FX PULSE ↓',
      bg: isBull ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
      border: isBull ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)',
      color: isBull ? '#34D399' : '#F87171',
    };
  }
  const isBull = ev.side === 'BUY';
  return {
    label: isBull ? 'WHALE BUY' : 'WHALE SELL',
    bg: isBull ? 'rgba(8, 153, 129, 0.18)' : 'rgba(242, 54, 69, 0.18)',
    border: isBull ? 'rgba(8, 153, 129, 0.48)' : 'rgba(242, 54, 69, 0.48)',
    color: isBull ? '#10B981' : '#F23645',
  };
}

let sharedPulseAudioCtx: AudioContext | null = null;
let lastPulsePingAtMs = 0;

function playSubtlePulsePing(isBullish: boolean): void {
  try {
    if (typeof window === 'undefined') return;
    const now = Date.now();
    if (now - lastPulsePingAtMs < 1_500) return;
    lastPulsePingAtMs = now;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedPulseAudioCtx || sharedPulseAudioCtx.state === 'closed') {
      sharedPulseAudioCtx = new AudioCtx();
    }
    if (sharedPulseAudioCtx.state === 'suspended') {
      void sharedPulseAudioCtx.resume().catch(() => {});
    }
    const ctx = sharedPulseAudioCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isBullish ? 740 : 480, ctx.currentTime);
    gain.gain.setValueAtTime(0.04, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
  } catch {
    // Ignore autoplay/WebAudio blocks
  }
}

function findInstrumentForPulseEvent(
  ev: Pick<InsiderPulseEvent, 'symbol' | 'instrumentId' | 'market'>,
  instruments: readonly Instrument[],
): Instrument | null {
  const symUp = ev.symbol.trim().toUpperCase();
  const idUp = (ev.instrumentId || '').trim().toUpperCase();
  if (idUp) {
    const exactId = instruments.find((i) => i.id.toUpperCase() === idUp);
    if (exactId) return exactId;
  }
  // Prefer market-appropriate provider match first
  const marketMatch = instruments.find((i) => {
    if (i.symbol.toUpperCase() !== symUp) return false;
    const prov = (i.dataProvider || '').toUpperCase();
    if (ev.market === 'CRYPTO') return prov.includes('BINANCE') || prov.includes('COINDCX');
    if (ev.market === 'NSE') return prov === 'FYERS' || i.id.toUpperCase().startsWith('FYERS:');
    return prov.includes('EXNESS') || prov.includes('SWISSQUOTE') || prov.includes('DUKASCOPY');
  });
  if (marketMatch) return marketMatch;
  return instruments.find((i) => i.symbol.toUpperCase() === symUp) ?? null;
}

const subscribeInsiderPulse = (cb: () => void): (() => void) =>
  insiderPulseEngine.subscribe(cb);
const getInsiderPulseSnapshot = () => insiderPulseEngine.getSnapshot();

export const InsiderPulsePanel: React.FC<InsiderPulsePanelProps> = ({ variant = 'dock' }) => {
  const isFull = variant === 'full';
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';

  const snapshot = useSyncExternalStore(
    subscribeInsiderPulse,
    getInsiderPulseSnapshot,
    getInsiderPulseSnapshot,
  );

  const [kindFilter, setKindFilter] = useState<KindFilter>('ALL');
  const [marketFilter, setMarketFilter] = useState<MarketFilter>('ALL');
  const [minSizeUsd, setMinSizeUsd] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [soundEnabled, setSoundEnabled] = useState(false);
  const lastPingEventIdRef = useRef<string | null>(null);

  // Play optional subtle audio chime only for fresh Mega Events ($250K+) when user enables Sound
  useEffect(() => {
    if (!soundEnabled || snapshot.events.length === 0) return;
    const newest = snapshot.events[0];
    const isFresh = Number.isFinite(newest?.timestampMs) && Date.now() - newest.timestampMs <= 15_000;
    if (
      newest &&
      isFresh &&
      newest.id !== lastPingEventIdRef.current &&
      (newest.notionalUsd >= 250_000 || newest.intensity >= 75)
    ) {
      lastPingEventIdRef.current = newest.id;
      playSubtlePulsePing(newest.side === 'BUY');
    }
  }, [soundEnabled, snapshot.events]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    return snapshot.events.filter((ev) => {
      if (kindFilter !== 'ALL' && ev.kind !== kindFilter) return false;
      if (marketFilter !== 'ALL' && ev.market !== marketFilter) return false;
      if (minSizeUsd > 0 && ev.kind !== 'TICK_FLOW' && ev.notionalUsd < minSizeUsd) return false;
      if (q && !ev.symbol.toUpperCase().includes(q) && !ev.summary.toUpperCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [snapshot.events, kindFilter, marketFilter, minSizeUsd, searchQuery]);

  const handleOpenChart = useCallback(
    (ev: Pick<InsiderPulseEvent, 'symbol' | 'instrumentId' | 'market'>) => {
      const store = useAppStore.getState();
      const matched = findInstrumentForPulseEvent(ev, store.instruments);
      const isSpecialTab = (tabType?: string) =>
        tabType === 'option-chain' ||
        tabType === 'scanner' ||
        tabType === 'journal' ||
        tabType === 'calendar' ||
        tabType === 'cot';

      const activeTab = store.chartTabs.find((t) => t.id === store.activeTabId);
      if (!activeTab || isSpecialTab(activeTab.tabType)) {
        const existingChartTab = store.chartTabs.find((t) => !isSpecialTab(t.tabType));
        if (existingChartTab) {
          store.setActiveChartTab(existingChartTab.id);
        } else {
          store.addChartTab({ tabType: 'chart' });
        }
      }

      if (matched) {
        store.setSelectedInstrument(matched);
      } else {
        const fallbackId =
          ev.instrumentId ||
          (ev.market === 'CRYPTO'
            ? `BINANCE:FUTURES:${ev.symbol}`
            : ev.market === 'NSE'
              ? `FYERS:NSE:${ev.symbol}`
              : `EXNESS:FOREX:${ev.symbol}`);
        store.setSelectedInstrument({
          id: fallbackId,
          symbol: ev.symbol,
          displayName: ev.symbol,
          assetCategory: ev.market === 'CRYPTO' ? 'CRYPTO' : ev.market === 'NSE' ? 'STOCK' : 'FOREX',
          baseCurrency: ev.symbol.replace(/USDT|USD$/i, '') || ev.symbol,
          quoteCurrency: ev.market === 'NSE' ? 'INR' : 'USDT',
          dataProvider: ev.market === 'CRYPTO' ? 'BINANCE' : ev.market === 'NSE' ? 'FYERS' : 'EXNESS_API',
          productType: ev.market === 'CRYPTO' ? 'FUTURES' : 'SPOT',
          pricePrecision: ev.market === 'FOREX' ? 5 : 2,
          pipSize: ev.market === 'FOREX' ? 0.0001 : 0.01,
          isActive: true,
          feedStatus: 'ACTIVE',
        });
      }
      store.setActiveWorkspace('chart');
    },
    [],
  );

  const handleOpenFullScannerView = useCallback(() => {
    const store = useAppStore.getState();
    store.updateScannerPreferences({ activeTool: 'insider-pulse' });
    store.setActiveWorkspace('scanner');
  }, []);

  const { stats } = snapshot;
  const totalFlow = stats.buyFlowUsd + stats.sellFlowUsd;
  const buyPct = totalFlow > 0 ? Math.round((stats.buyFlowUsd / totalFlow) * 100) : 50;
  const totalLiq = stats.longLiqUsd + stats.shortLiqUsd;
  const longLiqPct = totalLiq > 0 ? Math.round((stats.longLiqUsd / totalLiq) * 100) : 50;

  const statusColor =
    snapshot.status === 'LIVE'
      ? '#10B981'
      : snapshot.status === 'PAUSED'
        ? '#F59E0B'
        : '#60A5FA';

  const cardBg = isDark ? 'rgba(255,255,255,0.025)' : '#F8FAFC';
  const borderCol = isDark ? 'rgba(255,255,255,0.07)' : '#E2E8F0';
  const mutedText = isDark ? '#787B86' : '#64748B';
  const brightText = isDark ? '#E3E6EE' : '#0F172A';

  return (
    <div
      data-testid={isFull ? 'insider-pulse-full-panel' : 'insider-pulse-dock-panel'}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        overflow: 'hidden',
        background: isFull ? 'var(--bg-canvas)' : 'var(--bg-panel)',
        color: brightText,
      }}
    >
      {/* Header Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: isFull ? '10px 16px' : '7px 10px',
          borderBottom: `1px solid ${borderCol}`,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <Radio size={isFull ? 16 : 14} color="#2962FF" />
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: isFull ? 14 : 12, fontWeight: 700, letterSpacing: '0.01em' }}>
                Insider Pulse
              </span>
              <span
                data-testid="insider-pulse-status-badge"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '1px 6px',
                  borderRadius: 999,
                  fontSize: 9.5,
                  fontWeight: 700,
                  background: `${statusColor}22`,
                  color: statusColor,
                  border: `1px solid ${statusColor}55`,
                }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: statusColor,
                  }}
                />
                {snapshot.status}
              </span>
              {isFull && snapshot.feedLabel && (
                <span
                  data-testid="insider-pulse-feed-label"
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    color: mutedText,
                    padding: '1px 6px',
                    borderRadius: 4,
                    border: `1px solid ${borderCol}`,
                  }}
                >
                  {snapshot.feedLabel}
                </span>
              )}
            </div>
            {isFull && (
              <span style={{ fontSize: 11, color: mutedText }}>
                Real-Time Smart Money Radar · Whales, Sweeps, Iceberg Absorption, Liquidations &amp; FX/NSE Velocity
              </span>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <button
            type="button"
            data-testid="insider-pulse-pause-btn"
            onClick={() => insiderPulseEngine.setPaused(!snapshot.paused)}
            title={snapshot.paused ? 'Resume live pulse feed' : 'Pause live pulse feed'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              height: 24,
              padding: isFull ? '0 8px' : '0 6px',
              borderRadius: 5,
              border: `1px solid ${borderCol}`,
              background: snapshot.paused ? 'rgba(245, 158, 11, 0.16)' : 'transparent',
              color: snapshot.paused ? '#FBBF24' : brightText,
              cursor: 'pointer',
              fontSize: 11,
              fontWeight: 600,
            }}
          >
            {snapshot.paused ? <Play size={11} /> : <Pause size={11} />}
            {isFull && <span>{snapshot.paused ? 'Resume' : 'Pause'}</span>}
          </button>

          <button
            type="button"
            data-testid="insider-pulse-sound-btn"
            onClick={() => setSoundEnabled((v) => !v)}
            title={soundEnabled ? 'Mute Mega-Event sound ping' : 'Enable Mega-Event sound ping ($250K+)'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: 24,
              width: 24,
              borderRadius: 5,
              border: `1px solid ${soundEnabled ? 'rgba(41, 98, 255, 0.5)' : borderCol}`,
              background: soundEnabled ? 'rgba(41, 98, 255, 0.16)' : 'transparent',
              color: soundEnabled ? '#60A5FA' : mutedText,
              cursor: 'pointer',
            }}
          >
            {soundEnabled ? <Volume2 size={12} /> : <VolumeX size={12} />}
          </button>

          <button
            type="button"
            data-testid="insider-pulse-clear-btn"
            onClick={() => insiderPulseEngine.clearEvents()}
            title="Clear pulse feed"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: 24,
              width: 24,
              borderRadius: 5,
              border: `1px solid ${borderCol}`,
              background: 'transparent',
              color: mutedText,
              cursor: 'pointer',
            }}
          >
            <Trash2 size={12} />
          </button>

          {!isFull && (
            <button
              type="button"
              data-testid="insider-pulse-expand-full-btn"
              onClick={handleOpenFullScannerView}
              title="Open full-screen Insider Pulse command view"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                height: 24,
                width: 24,
                borderRadius: 5,
                border: `1px solid ${borderCol}`,
                background: 'transparent',
                color: mutedText,
                cursor: 'pointer',
              }}
            >
              <Maximize2 size={11} />
            </button>
          )}
        </div>
      </div>

      {/* Institutional Flow & Liquidation Summary Strip */}
      {isFull ? (
        <div
          data-testid="insider-pulse-kpi-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            gap: 10,
            padding: '10px 16px',
            borderBottom: `1px solid ${borderCol}`,
            flexShrink: 0,
          }}
        >
          {/* Card 1: Whale & Sweep Flow */}
          <div style={{ padding: '10px 12px', borderRadius: 8, background: cardBg, border: `1px solid ${borderCol}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: mutedText, fontWeight: 600 }}>
              <span>INSTITUTIONAL FLOW</span>
              <span>{stats.whaleCount + stats.sweepCount} prints</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, fontSize: 12.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
              <span style={{ color: '#10B981' }}>Buy {formatPulseNotional(stats.buyFlowUsd)}</span>
              <span style={{ color: '#F23645' }}>Sell {formatPulseNotional(stats.sellFlowUsd)}</span>
            </div>
            <div style={{ height: 5, borderRadius: 999, background: '#F2364555', overflow: 'hidden', marginTop: 6 }}>
              <div style={{ width: `${buyPct}%`, height: '100%', background: '#10B981', transition: 'width 200ms ease' }} />
            </div>
          </div>

          {/* Card 2: Forced Liquidations */}
          <div style={{ padding: '10px 12px', borderRadius: 8, background: cardBg, border: `1px solid ${borderCol}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: mutedText, fontWeight: 600 }}>
              <span>FORCED LIQUIDATIONS</span>
              <span>{stats.liquidationCount} events</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, fontSize: 12.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
              <span style={{ color: '#FB923C' }}>Longs {formatPulseNotional(stats.longLiqUsd)}</span>
              <span style={{ color: '#C084FC' }}>Shorts {formatPulseNotional(stats.shortLiqUsd)}</span>
            </div>
            <div style={{ height: 5, borderRadius: 999, background: '#C084FC55', overflow: 'hidden', marginTop: 6 }}>
              <div style={{ width: `${longLiqPct}%`, height: '100%', background: '#FB923C', transition: 'width 200ms ease' }} />
            </div>
          </div>

          {/* Card 3: Absorption & Sweeps */}
          <div style={{ padding: '10px 12px', borderRadius: 8, background: cardBg, border: `1px solid ${borderCol}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: mutedText, fontWeight: 600 }}>
              <span>SWEEPS &amp; ABSORPTION</span>
              <Shield size={12} color="#38BDF8" />
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginTop: 6 }}>
              <span style={{ fontSize: 15, fontWeight: 700, color: '#38BDF8', fontVariantNumeric: 'tabular-nums' }}>
                {stats.absorptionCount} <span style={{ fontSize: 10.5, fontWeight: 500, color: mutedText }}>Absorb</span>
              </span>
              <span style={{ fontSize: 15, fontWeight: 700, color: '#34D399', fontVariantNumeric: 'tabular-nums' }}>
                {stats.sweepCount} <span style={{ fontSize: 10.5, fontWeight: 500, color: mutedText }}>Sweeps</span>
              </span>
            </div>
            <div style={{ fontSize: 10.5, color: mutedText, marginTop: 4 }}>
              FX/NSE Velocity Events: <strong style={{ color: brightText }}>{stats.tickFlowCount}</strong>
            </div>
          </div>

          {/* Card 4: Hot Symbols */}
          <div style={{ padding: '10px 12px', borderRadius: 8, background: cardBg, border: `1px solid ${borderCol}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: mutedText, fontWeight: 600, marginBottom: 6 }}>
              <span>HOT SYMBOLS</span>
              <Flame size={12} color="#F59E0B" />
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {stats.hotSymbols.length === 0 ? (
                <span style={{ fontSize: 11, color: mutedText }}>Listening to live feeds…</span>
              ) : (
                stats.hotSymbols.slice(0, 4).map((h) => {
                  const isBull = h.netUsd >= 0;
                  return (
                    <button
                      key={h.symbol}
                      type="button"
                      data-testid={`pulse-hot-symbol-${h.symbol}`}
                      onClick={() => setSearchQuery((cur) => (cur.toUpperCase() === h.symbol ? '' : h.symbol))}
                      title={`Filter by ${h.symbol} (${h.eventCount} events)`}
                      style={{
                        padding: '2px 6px',
                        borderRadius: 4,
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                        border: `1px solid ${isBull ? 'rgba(16,185,129,0.4)' : 'rgba(242,54,69,0.4)'}`,
                        background: isBull ? 'rgba(16,185,129,0.14)' : 'rgba(242,54,69,0.14)',
                        color: isBull ? '#34D399' : '#FB7185',
                      }}
                    >
                      {h.symbol.replace(/USDT$/, '')} · {h.eventCount}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      ) : (
        <div
          style={{
            padding: '6px 10px',
            borderBottom: `1px solid ${borderCol}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
            <span style={{ color: '#10B981' }}>Buy {formatPulseNotional(stats.buyFlowUsd)} ({buyPct}%)</span>
            <span style={{ color: '#F23645' }}>Sell {formatPulseNotional(stats.sellFlowUsd)}</span>
          </div>
          <div style={{ height: 4, borderRadius: 999, background: '#F2364555', overflow: 'hidden' }}>
            <div style={{ width: `${buyPct}%`, height: '100%', background: '#10B981', transition: 'width 200ms ease' }} />
          </div>
          {totalLiq > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: mutedText, fontVariantNumeric: 'tabular-nums' }}>
              <span style={{ color: '#FB923C' }}>Long Liq: {formatPulseNotional(stats.longLiqUsd)}</span>
              <span style={{ color: '#C084FC' }}>Short Liq: {formatPulseNotional(stats.shortLiqUsd)}</span>
            </div>
          )}
        </div>
      )}

      {/* Filter Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 5,
          padding: isFull ? '8px 16px' : '6px 10px',
          borderBottom: `1px solid ${borderCol}`,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap' }}>
          {KIND_TABS.map((tab) => {
            const active = kindFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`insider-pulse-filter-${tab.id.toLowerCase()}`}
                onClick={() => setKindFilter(tab.id)}
                style={{
                  padding: isFull ? '3px 9px' : '2px 6px',
                  borderRadius: 4,
                  fontSize: isFull ? 11 : 10,
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: active ? '1px solid #2962FF' : `1px solid ${borderCol}`,
                  background: active ? 'rgba(41, 98, 255, 0.2)' : 'transparent',
                  color: active ? '#60A5FA' : mutedText,
                }}
              >
                {isFull ? tab.label : tab.shortLabel}
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: isFull ? 'auto' : 0, width: isFull ? 'auto' : '100%' }}>
          <div
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              flex: isFull ? '0 0 150px' : 1,
            }}
          >
            <Search size={11} color={mutedText} style={{ position: 'absolute', left: 7, pointerEvents: 'none' }} />
            <input
              type="text"
              data-testid="insider-pulse-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter symbol..."
              style={{
                width: '100%',
                height: 23,
                padding: '0 6px 0 22px',
                borderRadius: 4,
                border: `1px solid ${borderCol}`,
                background: isDark ? 'rgba(0,0,0,0.22)' : '#FFFFFF',
                color: brightText,
                fontSize: 11,
                outline: 'none',
              }}
            />
          </div>

          <select
            data-testid="insider-pulse-market-select"
            aria-label="Filter by market"
            value={marketFilter}
            onChange={(e) => setMarketFilter(e.target.value as MarketFilter)}
            style={{
              height: 23,
              borderRadius: 4,
              border: `1px solid ${borderCol}`,
              background: isDark ? '#151A26' : '#FFFFFF',
              color: brightText,
              fontSize: 10.5,
              padding: '0 4px',
              cursor: 'pointer',
            }}
          >
            <option value="ALL">All Mkts</option>
            <option value="CRYPTO">Crypto</option>
            <option value="FOREX">Forex</option>
            <option value="NSE">NSE</option>
          </select>

          <select
            data-testid="insider-pulse-size-select"
            aria-label="Minimum notional size"
            value={minSizeUsd}
            onChange={(e) => setMinSizeUsd(Number(e.target.value))}
            style={{
              height: 23,
              borderRadius: 4,
              border: `1px solid ${borderCol}`,
              background: isDark ? '#151A26' : '#FFFFFF',
              color: brightText,
              fontSize: 10.5,
              padding: '0 4px',
              cursor: 'pointer',
            }}
          >
            {MIN_SIZE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Live Events Stream */}
      <div
        data-testid="insider-pulse-events-list"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: isFull ? '8px 16px 14px' : '6px 8px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: isFull ? 5 : 6,
        }}
      >
        {filteredEvents.length === 0 ? (
          <div
            data-testid="insider-pulse-empty-state"
            style={{
              margin: 'auto',
              textAlign: 'center',
              padding: '28px 16px',
              maxWidth: 320,
              color: mutedText,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Activity size={24} color="#2962FF" style={{ opacity: 0.7 }} />
            <div style={{ fontSize: 12.5, fontWeight: 700, color: brightText }}>
              {snapshot.events.length === 0
                ? 'Scanning Live Institutional Orderflow…'
                : 'No pulse events match current filters'}
            </div>
            <div style={{ fontSize: 11, lineHeight: 1.45 }}>
              {snapshot.events.length === 0
                ? `Monitoring ${snapshot.trackedCryptoCount} top Crypto Futures pairs + global forced liquidations + live Forex/NSE velocity in real time.`
                : 'Try lowering the minimum size or switching back to All Flow.'}
            </div>
          </div>
        ) : isFull ? (
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              fontSize: 12,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <thead>
              <tr style={{ color: mutedText, fontSize: 10.5, textTransform: 'uppercase', borderBottom: `1px solid ${borderCol}` }}>
                <th style={{ textAlign: 'left', padding: '6px 8px' }}>Time</th>
                <th style={{ textAlign: 'left', padding: '6px 8px' }}>Symbol</th>
                <th style={{ textAlign: 'left', padding: '6px 8px' }}>Signal</th>
                <th style={{ textAlign: 'right', padding: '6px 8px' }}>Price</th>
                <th style={{ textAlign: 'right', padding: '6px 8px' }}>Size / Move</th>
                <th style={{ textAlign: 'left', padding: '6px 8px' }}>Details</th>
                <th style={{ textAlign: 'right', padding: '6px 8px' }}>Chart</th>
              </tr>
            </thead>
            <tbody>
              {filteredEvents.map((ev) => {
                const badge = resolveBadgeMeta(ev);
                return (
                  <tr
                    key={ev.id}
                    data-testid={`insider-pulse-row-${ev.id}`}
                    onClick={() => handleOpenChart(ev)}
                    style={{
                      borderBottom: `1px solid ${borderCol}`,
                      cursor: 'pointer',
                      background: `linear-gradient(90deg, ${badge.bg} 0%, transparent ${Math.min(85, ev.intensity)}%)`,
                    }}
                  >
                    <td style={{ padding: '7px 8px', color: mutedText, whiteSpace: 'nowrap' }}>
                      {formatPulseTime(ev.timestampMs)}
                    </td>
                    <td style={{ padding: '7px 8px', fontWeight: 700, whiteSpace: 'nowrap' }}>
                      <span>{ev.symbol}</span>
                      <span style={{ marginLeft: 5, fontSize: 9.5, color: mutedText, fontWeight: 600 }}>
                        {ev.market}
                      </span>
                    </td>
                    <td style={{ padding: '7px 8px', whiteSpace: 'nowrap' }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 7px',
                          borderRadius: 4,
                          fontSize: 10,
                          fontWeight: 700,
                          background: badge.bg,
                          border: `1px solid ${badge.border}`,
                          color: badge.color,
                        }}
                      >
                        {ev.side === 'BUY' ? <TrendingUp size={10} /> : <TrendingDown size={10} />}
                        {badge.label}
                      </span>
                    </td>
                    <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 600 }}>
                      {formatPulsePrice(ev.price)}
                    </td>
                    <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 700, color: badge.color }}>
                      {ev.kind === 'TICK_FLOW' && typeof ev.priceMovePct === 'number'
                        ? `${ev.priceMovePct >= 0 ? '+' : ''}${ev.priceMovePct.toFixed(2)}%`
                        : formatPulseNotional(ev.notionalUsd, ev.market)}
                    </td>
                    <td style={{ padding: '7px 8px', color: mutedText, fontSize: 11.5 }}>
                      {ev.summary}
                    </td>
                    <td style={{ padding: '7px 8px', textAlign: 'right' }}>
                      <button
                        type="button"
                        data-testid={`insider-pulse-open-chart-${ev.symbol}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenChart(ev);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '3px 8px',
                          borderRadius: 4,
                          border: '1px solid rgba(41, 98, 255, 0.45)',
                          background: 'rgba(41, 98, 255, 0.14)',
                          color: '#60A5FA',
                          fontSize: 10.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        <span>Chart</span>
                        <ExternalLink size={10} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          filteredEvents.map((ev) => {
            const badge = resolveBadgeMeta(ev);
            return (
              <div
                key={ev.id}
                role="button"
                tabIndex={0}
                data-testid={`insider-pulse-row-${ev.id}`}
                onClick={() => handleOpenChart(ev)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenChart(ev);
                  }
                }}
                style={{
                  position: 'relative',
                  padding: '7px 9px',
                  borderRadius: 6,
                  border: `1px solid ${borderCol}`,
                  background: `linear-gradient(90deg, ${badge.bg} 0%, ${cardBg} ${Math.min(92, ev.intensity)}%)`,
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                        padding: '1px 5px',
                        borderRadius: 3,
                        fontSize: 9.5,
                        fontWeight: 700,
                        background: badge.bg,
                        border: `1px solid ${badge.border}`,
                        color: badge.color,
                        flexShrink: 0,
                      }}
                    >
                      <Zap size={9} />
                      {badge.label}
                    </span>
                    <span style={{ fontSize: 12, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ev.symbol}
                    </span>
                  </div>
                  <span style={{ fontSize: 12, fontWeight: 700, color: badge.color, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                    {ev.kind === 'TICK_FLOW' && typeof ev.priceMovePct === 'number'
                      ? `${ev.priceMovePct >= 0 ? '+' : ''}${ev.priceMovePct.toFixed(2)}%`
                      : formatPulseNotional(ev.notionalUsd, ev.market)}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 10.5, color: mutedText }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    @ <strong style={{ color: brightText, fontVariantNumeric: 'tabular-nums' }}>{formatPulsePrice(ev.price)}</strong> · {ev.summary}
                  </span>
                  <span style={{ flexShrink: 0, fontSize: 9.5, fontVariantNumeric: 'tabular-nums' }}>
                    {formatPulseTime(ev.timestampMs)}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
