import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Layers,
  RefreshCw,
  Star,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { DEFAULT_CLOUD_SYNC_URL } from '../services/cloudSyncClient';
import type { MobileSymbolEntry } from './mobileMarketFeed';
import type { MobilePalette } from './MobileScreens';

export type MobileInstitutionalScannerKind = 'sector' | 'fii-dii' | 'delivery';

interface SectorRotationItem {
  index: string;
  shortName: string;
  last: number;
  pct1d: number;
  pct1w: number;
  pct1m: number;
  activePct: number;
  activeRs: number;
  quadrant: string;
  flowDirection: 'INFLOW' | 'OUTFLOW' | string;
  flowScore: number;
  keyStocks?: string[];
}

interface SectorRotationResponse {
  timeframe: string;
  benchmark?: { index: string; last: number; pct1d: number; pct1w?: number; pct1m?: number } | null;
  indiaVix?: { last: number; pct1d: number } | null;
  summary?: {
    totalSectors: number;
    inflowCount: number;
    outflowCount: number;
    topInflowSector?: string;
    topOutflowSector?: string;
  } | null;
  sectors: SectorRotationItem[];
  dataProvenance?: string;
  statusReason?: string | null;
  updatedAtMs?: number;
}

interface FiiDiiCashSnapshot {
  date?: string;
  label?: string;
  fiiBuyCr: number;
  fiiSellCr: number;
  fiiNetCr: number;
  diiBuyCr: number;
  diiSellCr: number;
  diiNetCr: number;
  combinedNetCr?: number;
}

interface FiiDiiParticipantRow {
  participant: string;
  futIdxLong: number;
  futIdxShort: number;
  futIdxNet: number;
  futIdxLongPct: number;
  futStkNet: number;
  optIdxCallNet: number;
  optIdxPutNet: number;
  totalNet: number;
}

interface FiiDiiHistoryDay {
  date: string;
  label: string;
  cash?: FiiDiiCashSnapshot | null;
  fno?: {
    fiiFutIdxNet: number;
    fiiFutIdxLongPct: number;
    diiFutIdxNet: number;
    diiFutIdxLongPct?: number;
    clientFutIdxNet?: number;
    clientFutIdxLongPct?: number;
    proFutIdxNet?: number;
    fiiOptCallNet?: number;
    fiiOptPutNet?: number;
  } | null;
}

interface FiiDiiResponse {
  days: number;
  latestCashDate?: string | null;
  latestFnoDate?: string | null;
  latestCash?: FiiDiiCashSnapshot | null;
  latestParticipants?: FiiDiiParticipantRow[];
  summary?: {
    cashSessionCount?: number;
    fnoSessionCount?: number;
    fiiIdxFutLongPct?: number;
    fiiIdxFutBias?: string;
    fiiIdxFutNet?: number;
    fiiIdxFutNetChange?: number;
    diiIdxFutNet?: number;
    clientIdxFutLongPct?: number;
    fii5dCashNetCr?: number;
    dii5dCashNetCr?: number;
  } | null;
  history: FiiDiiHistoryDay[];
  dataProvenance?: string;
  statusReason?: string | null;
  updatedAtMs?: number;
}

interface DeliveryScannerItem {
  symbol: string;
  isFo?: boolean;
  closePrice: number;
  priceChgPct: number;
  delivPct: number;
  avg5dDelivPct: number;
  delivDeltaPct: number;
  tradedQty: number;
  delivQty: number;
  volRatio: number;
  delivValueCr: number;
  turnoverCr: number;
  signal: string;
  accumulationScore: number;
}

interface DeliveryScannerResponse {
  universe: string;
  minDelivPct: number;
  tradeDate?: string | null;
  baselineDays?: number;
  summary?: {
    scannedCount: number;
    matchedCount: number;
    strongAccumulationCount: number;
    highDeliveryCount: number;
    distributionCount: number;
    avgDelivPct: number;
  } | null;
  items: DeliveryScannerItem[];
  dataProvenance?: string;
  statusReason?: string | null;
  updatedAtMs?: number;
}

const CACHE_TTL_MS = 60_000;
const panelResponseCache = new Map<string, { ts: number; data: unknown }>();

export function clearMobileInstitutionalScannerCache(): void {
  panelResponseCache.clear();
}

function formatSignedPct(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '--';
  return `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;
}

function formatCompactSigned(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '--';
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  return `${sign}${Math.round(abs)}`;
}

function formatCr(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '--';
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}₹${Math.abs(val).toFixed(1)} Cr`;
}

function formatQuadrantLabel(raw: string): { text: string; tone: 'green' | 'amber' | 'red' | 'cyan' } {
  const up = String(raw || '').toUpperCase();
  if (up.includes('LEADING')) return { text: 'LEADING', tone: 'green' };
  if (up.includes('IMPROVING')) return { text: 'IMPROVING', tone: 'cyan' };
  if (up.includes('WEAKENING')) return { text: 'WEAKENING', tone: 'amber' };
  return { text: 'LAGGING', tone: 'red' };
}

function formatDeliverySignal(raw: string): { text: string; tone: 'green' | 'cyan' | 'red' | 'muted' } {
  const up = String(raw || '').toUpperCase();
  if (up.includes('STRONG')) return { text: 'STRONG ACCUM', tone: 'green' };
  if (up.includes('ACCUM') || up.includes('HIGH')) return { text: 'HIGH DELIV', tone: 'cyan' };
  if (up.includes('DIST')) return { text: 'DISTRIBUTION', tone: 'red' };
  return { text: up.replace(/_/g, ' ') || 'NEUTRAL', tone: 'muted' };
}

function resolveNseInstrumentId(
  symbolCode: string,
  symbolLookup: Map<string, MobileSymbolEntry>,
): string {
  const clean = symbolCode.trim().toUpperCase();
  const match = symbolLookup.get(clean);
  if (match) return match.id;
  return `FYERS:STOCK:${clean}`;
}

export const MobileInstitutionalScannerPanels: React.FC<{
  mode: MobileInstitutionalScannerKind;
  palette: MobilePalette;
  serverUrl?: string;
  symbols: readonly MobileSymbolEntry[];
  favorites: string[];
  onToggleFavorite: (instrumentId: string) => void;
  onSelectSymbol: (instrumentId: string) => void;
  refreshSignal?: number;
}> = memo(({
  mode,
  palette: P,
  serverUrl,
  symbols,
  favorites,
  onToggleFavorite,
  onSelectSymbol,
  refreshSignal = 0,
}) => {
  const baseUrl = (serverUrl || DEFAULT_CLOUD_SYNC_URL).replace(/\/+$/, '');

  // Per-tab lightweight filters
  const [sectorTf, setSectorTf] = useState<'1D' | '1W' | '1M'>('1D');
  const [fiiDays, setFiiDays] = useState<10 | 20 | 30>(10);
  const [minDelivPct, setMinDelivPct] = useState<40 | 50 | 60>(40);
  const [delivSignalFilter, setDelivSignalFilter] = useState<'ALL' | 'ACCUMULATION' | 'DISTRIBUTION'>('ALL');
  const [delivVisible, setDelivVisible] = useState(40);
  const [manualNonce, setManualNonce] = useState(0);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sectorData, setSectorData] = useState<SectorRotationResponse | null>(null);
  const [fiiData, setFiiData] = useState<FiiDiiResponse | null>(null);
  const [deliveryData, setDeliveryData] = useState<DeliveryScannerResponse | null>(null);

  const prevRefreshSignalRef = useRef(refreshSignal);

  const favSet = useMemo(() => new Set(favorites), [favorites]);
  const symbolLookup = useMemo(() => {
    const map = new Map<string, MobileSymbolEntry>();
    for (const s of symbols) {
      const key = s.symbol.toUpperCase();
      if (!map.has(key) || s.category === 'INDIAN') {
        map.set(key, s);
      }
    }
    return map;
  }, [symbols]);

  const requestPath = useMemo(() => {
    if (mode === 'sector') {
      return `/api/scanner/sector-rotation?timeframe=${sectorTf}`;
    }
    if (mode === 'fii-dii') {
      return `/api/scanner/fii-dii?days=${fiiDays}`;
    }
    const sigParam = delivSignalFilter === 'ALL' ? '' : `&signalFilter=${delivSignalFilter}`;
    return `/api/scanner/delivery?universe=FO&minDelivPct=${minDelivPct}${sigParam}`;
  }, [mode, sectorTf, fiiDays, minDelivPct, delivSignalFilter]);

  const forceRefresh = useCallback(() => {
    setManualNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const bypassFromParent = refreshSignal !== prevRefreshSignalRef.current;
    prevRefreshSignalRef.current = refreshSignal;
    const bypassCache = bypassFromParent || manualNonce > 0;
    const cacheKey = `${baseUrl}|${requestPath}`;

    if (!bypassCache) {
      const cached = panelResponseCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
        if (mode === 'sector') setSectorData(cached.data as SectorRotationResponse);
        else if (mode === 'fii-dii') setFiiData(cached.data as FiiDiiResponse);
        else setDeliveryData(cached.data as DeliveryScannerResponse);
        setError(null);
        setLoading(false);
        return;
      }
    }

    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    const url = `${baseUrl}${requestPath}${bypassCache ? '&refresh=true' : ''}`;
    fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Scanner feed returned HTTP ${res.status}`);
        return res.json();
      })
      .then((json) => {
        if (!active) return;
        panelResponseCache.set(cacheKey, { ts: Date.now(), data: json });
        if (mode === 'sector') setSectorData(json as SectorRotationResponse);
        else if (mode === 'fii-dii') setFiiData(json as FiiDiiResponse);
        else setDeliveryData(json as DeliveryScannerResponse);
        setError(null);
      })
      .catch((err) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        setError(
          offline
            ? 'No internet connection — connect to refresh NSE scanner data.'
            : err instanceof Error
              ? err.message
              : 'Unable to load scanner data',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [baseUrl, requestPath, mode, refreshSignal, manualNonce]);

  const toneColors = (tone: 'green' | 'cyan' | 'amber' | 'red' | 'muted') => {
    if (tone === 'green') return { bg: 'rgba(16, 185, 129, 0.14)', fg: P.green };
    if (tone === 'cyan') return { bg: 'rgba(56, 189, 248, 0.14)', fg: '#38BDF8' };
    if (tone === 'amber') return { bg: 'rgba(245, 158, 11, 0.16)', fg: '#F59E0B' };
    if (tone === 'red') return { bg: 'rgba(242, 54, 69, 0.15)', fg: P.red };
    return { bg: P.surfaceAlt, fg: P.muted };
  };

  const renderSkeletonOrError = (hasData: boolean) => {
    if (error && !hasData) {
      return (
        <div
          style={{
            margin: 12,
            padding: 16,
            borderRadius: 12,
            backgroundColor: P.surface,
            border: `1px solid ${P.border}`,
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 12.5, color: P.muted }}>{error}</div>
          <button
            type="button"
            onClick={forceRefresh}
            style={{
              padding: '7px 14px',
              borderRadius: 8,
              border: `1px solid ${P.accent}`,
              backgroundColor: P.accentSoft,
              color: P.accentText,
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <RefreshCw size={13} />
            Retry
          </button>
        </div>
      );
    }
    if (loading && !hasData) {
      return (
        <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {[0, 1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              style={{
                height: 68,
                borderRadius: 12,
                backgroundColor: P.surface,
                border: `1px solid ${P.border}`,
                opacity: 0.65,
              }}
            />
          ))}
        </div>
      );
    }
    return null;
  };

  // ---------------------------------------------------------------------------
  // 1. SECTOR ROTATION & MONEY FLOW + INDIA VIX
  // ---------------------------------------------------------------------------
  if (mode === 'sector') {
    const sectors = sectorData?.sectors ?? [];
    const bench = sectorData?.benchmark;
    const vix = sectorData?.indiaVix;
    const sum = sectorData?.summary;
    const fallback = renderSkeletonOrError(sectors.length > 0);

    return (
      <div
        data-testid="mobile-scanner-sector-panel"
        style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}
      >
        {/* Filter strip */}
        <div
          style={{
            padding: '8px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            borderBottom: `1px solid ${P.border}`,
            backgroundColor: P.surface,
          }}
        >
          <div style={{ display: 'flex', gap: 6 }}>
            {(['1D', '1W', '1M'] as const).map((tf) => {
              const active = sectorTf === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setSectorTf(tf)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 7,
                    border: `1px solid ${active ? P.accent : P.border}`,
                    backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                    color: active ? P.accentText : P.text,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {tf}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 10.5, color: P.muted, fontWeight: 600 }}>
            {loading ? 'Updating…' : `NSE ${sum?.totalSectors ?? sectors.length} Sectors`}
          </div>
        </div>

        {fallback || (
          <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 9 }}>
            {/* Top Benchmark + VIX + Flow Breadth */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 7 }}>
              <div
                style={{
                  padding: '9px 9px',
                  borderRadius: 10,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.border}`,
                }}
              >
                <div style={{ fontSize: 10, color: P.muted, fontWeight: 700 }}>NIFTY 50</div>
                <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
                  {bench?.last ? bench.last.toLocaleString('en-IN', { maximumFractionDigits: 1 }) : '--'}
                </div>
                <div style={{ fontSize: 11, fontWeight: 700, color: (bench?.pct1d ?? 0) >= 0 ? P.green : P.red }}>
                  {formatSignedPct(sectorTf === '1W' ? bench?.pct1w : sectorTf === '1M' ? bench?.pct1m : bench?.pct1d)}
                </div>
              </div>

              <div
                style={{
                  padding: '9px 9px',
                  borderRadius: 10,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.border}`,
                }}
              >
                <div style={{ fontSize: 10, color: P.muted, fontWeight: 700 }}>INDIA VIX</div>
                <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
                  {vix?.last ? vix.last.toFixed(2) : '--'}
                </div>
                <div style={{ fontSize: 11, fontWeight: 700, color: (vix?.pct1d ?? 0) > 0 ? '#F59E0B' : P.green }}>
                  {formatSignedPct(vix?.pct1d)}
                </div>
              </div>

              <div
                style={{
                  padding: '9px 9px',
                  borderRadius: 10,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.border}`,
                }}
              >
                <div style={{ fontSize: 10, color: P.muted, fontWeight: 700 }}>MONEY FLOW</div>
                <div style={{ fontSize: 12.5, fontWeight: 800, marginTop: 2, display: 'flex', gap: 5 }}>
                  <span style={{ color: P.green }}>▲{sum?.inflowCount ?? 0}</span>
                  <span style={{ color: P.red }}>▼{sum?.outflowCount ?? 0}</span>
                </div>
                <div
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    color: P.accentText,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {sum?.topInflowSector || '--'}
                </div>
              </div>
            </div>

            {/* Sector Cards */}
            {sectors.map((sec) => {
              const isInflow = sec.flowDirection === 'INFLOW';
              const isUp = sec.activePct >= 0;
              const quad = formatQuadrantLabel(sec.quadrant);
              const qColor = toneColors(quad.tone);
              const barPct = Math.min(100, Math.max(8, Math.round(Math.abs(sec.flowScore))));
              return (
                <div
                  key={sec.index}
                  style={{
                    padding: '11px 12px',
                    borderRadius: 12,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 7,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                      <div
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: 8,
                          backgroundColor: isInflow ? 'rgba(16, 185, 129, 0.14)' : 'rgba(242, 54, 69, 0.14)',
                          color: isInflow ? P.green : P.red,
                          display: 'grid',
                          placeItems: 'center',
                          flexShrink: 0,
                        }}
                      >
                        {isInflow ? <TrendingUp size={15} /> : <TrendingDown size={15} />}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>
                            {sec.shortName}
                          </span>
                          <span
                            style={{
                              fontSize: 9.5,
                              fontWeight: 800,
                              padding: '2px 6px',
                              borderRadius: 5,
                              backgroundColor: qColor.bg,
                              color: qColor.fg,
                            }}
                          >
                            {quad.text}
                          </span>
                        </div>
                        <div style={{ fontSize: 10.5, color: P.muted, fontVariantNumeric: 'tabular-nums' }}>
                          {sec.last > 0 ? sec.last.toLocaleString('en-IN', { maximumFractionDigits: 1 }) : '--'} · RS{' '}
                          <span style={{ color: sec.activeRs >= 0 ? P.green : P.red, fontWeight: 700 }}>
                            {formatSignedPct(sec.activeRs)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 800,
                          color: isUp ? P.green : P.red,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 2,
                        }}
                      >
                        {isUp ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
                        {formatSignedPct(sec.activePct)}
                      </div>
                      <div style={{ fontSize: 10, color: P.muted, fontWeight: 700 }}>
                        Flow {sec.flowScore >= 0 ? '+' : ''}
                        {sec.flowScore.toFixed(0)}
                      </div>
                    </div>
                  </div>

                  {/* Flow bar */}
                  <div style={{ height: 4, borderRadius: 999, backgroundColor: P.surfaceAlt, overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${barPct}%`,
                        height: '100%',
                        backgroundColor: isInflow ? P.green : P.red,
                        borderRadius: 999,
                      }}
                    />
                  </div>

                  {/* Tappable Sector Leader Stocks -> 1-tap Chart */}
                  {Array.isArray(sec.keyStocks) && sec.keyStocks.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {sec.keyStocks.slice(0, 5).map((sym) => (
                        <button
                          key={sym}
                          type="button"
                          onClick={() => onSelectSymbol(resolveNseInstrumentId(sym, symbolLookup))}
                          style={{
                            padding: '3px 7px',
                            borderRadius: 6,
                            border: `1px solid ${P.border}`,
                            backgroundColor: P.inputBg,
                            color: P.text,
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {sym}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 2. FII / DII CASH & PARTICIPANT F&O OI FLOW
  // ---------------------------------------------------------------------------
  if (mode === 'fii-dii') {
    const sum = fiiData?.summary;
    const cash = fiiData?.latestCash;
    const participants = fiiData?.latestParticipants ?? [];
    const history = [...(fiiData?.history ?? [])].reverse();
    const hasAny = Boolean(sum || cash || participants.length > 0 || history.length > 0);
    const fallback = renderSkeletonOrError(hasAny);

    const fiiLongPct = Math.max(0, Math.min(100, Number(sum?.fiiIdxFutLongPct ?? 50)));
    const fiiBias = String(sum?.fiiIdxFutBias || 'NEUTRAL').toUpperCase();
    const biasTone = fiiBias.includes('BULL') ? 'green' : fiiBias.includes('BEAR') ? 'red' : 'amber';
    const biasStyle = toneColors(biasTone);

    return (
      <div
        data-testid="mobile-scanner-fii-dii-panel"
        style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}
      >
        <div
          style={{
            padding: '8px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            borderBottom: `1px solid ${P.border}`,
            backgroundColor: P.surface,
          }}
        >
          <div style={{ display: 'flex', gap: 6 }}>
            {([10, 20, 30] as const).map((d) => {
              const active = fiiDays === d;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => setFiiDays(d)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 7,
                    border: `1px solid ${active ? P.accent : P.border}`,
                    backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                    color: active ? P.accentText : P.text,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {d}D
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 10.5, color: P.muted, fontWeight: 600 }}>
            {loading ? 'Updating…' : fiiData?.latestFnoDate ? `OI: ${fiiData.latestFnoDate}` : 'NSE Institutional'}
          </div>
        </div>

        {fallback || (
          <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* FII Index Futures Positioning Gauge */}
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
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Activity size={15} color={P.accentText} />
                  <span style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>FII Index Futures Bias</span>
                </div>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 800,
                    padding: '3px 8px',
                    borderRadius: 999,
                    backgroundColor: biasStyle.bg,
                    color: biasStyle.fg,
                  }}
                >
                  {fiiBias} · {fiiLongPct.toFixed(1)}% LONG
                </span>
              </div>

              <div style={{ height: 7, borderRadius: 999, backgroundColor: 'rgba(242, 54, 69, 0.35)', overflow: 'hidden' }}>
                <div style={{ width: `${fiiLongPct}%`, height: '100%', backgroundColor: P.green }} />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6, fontVariantNumeric: 'tabular-nums' }}>
                <div style={{ padding: '7px 8px', borderRadius: 8, backgroundColor: P.inputBg }}>
                  <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>FII IDX NET</div>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: (sum?.fiiIdxFutNet ?? 0) >= 0 ? P.green : P.red }}>
                    {formatCompactSigned(sum?.fiiIdxFutNet)}
                  </div>
                  <div style={{ fontSize: 9.5, color: (sum?.fiiIdxFutNetChange ?? 0) >= 0 ? P.green : P.red }}>
                    Δ {formatCompactSigned(sum?.fiiIdxFutNetChange)}
                  </div>
                </div>
                <div style={{ padding: '7px 8px', borderRadius: 8, backgroundColor: P.inputBg }}>
                  <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>DII IDX NET</div>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: (sum?.diiIdxFutNet ?? 0) >= 0 ? P.green : P.red }}>
                    {formatCompactSigned(sum?.diiIdxFutNet)}
                  </div>
                  <div style={{ fontSize: 9.5, color: P.muted }}>Contracts</div>
                </div>
                <div style={{ padding: '7px 8px', borderRadius: 8, backgroundColor: P.inputBg }}>
                  <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>CLIENT LONG</div>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>
                    {typeof sum?.clientIdxFutLongPct === 'number' ? `${sum.clientIdxFutLongPct.toFixed(1)}%` : '--'}
                  </div>
                  <div style={{ fontSize: 9.5, color: P.muted }}>Retail OI</div>
                </div>
              </div>
            </div>

            {/* Cash Market Flow Card (when NSE cash data is live) */}
            {cash && (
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
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>Cash Market Flow</span>
                  <span style={{ fontSize: 10.5, color: P.muted }}>{cash.date || fiiData?.latestCashDate}</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6, fontVariantNumeric: 'tabular-nums' }}>
                  <div style={{ padding: '7px 8px', borderRadius: 8, backgroundColor: P.inputBg }}>
                    <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>FII NET</div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: cash.fiiNetCr >= 0 ? P.green : P.red }}>
                      {formatCr(cash.fiiNetCr)}
                    </div>
                  </div>
                  <div style={{ padding: '7px 8px', borderRadius: 8, backgroundColor: P.inputBg }}>
                    <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>DII NET</div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: cash.diiNetCr >= 0 ? P.green : P.red }}>
                      {formatCr(cash.diiNetCr)}
                    </div>
                  </div>
                  <div style={{ padding: '7px 8px', borderRadius: 8, backgroundColor: P.inputBg }}>
                    <div style={{ fontSize: 9.5, color: P.muted, fontWeight: 700 }}>COMBINED</div>
                    <div
                      style={{
                        fontSize: 12,
                        fontWeight: 800,
                        color: (cash.combinedNetCr ?? cash.fiiNetCr + cash.diiNetCr) >= 0 ? P.green : P.red,
                      }}
                    >
                      {formatCr(cash.combinedNetCr ?? cash.fiiNetCr + cash.diiNetCr)}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Participant OI Matrix */}
            {participants.length > 0 && (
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
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <BarChart3 size={14} color={P.accentText} />
                  <span style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>Participant F&amp;O OI</span>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '64px repeat(3, minmax(0, 1fr))',
                    fontSize: 10,
                    fontWeight: 700,
                    color: P.muted,
                    paddingBottom: 4,
                    borderBottom: `1px solid ${P.border}`,
                  }}
                >
                  <span>Entity</span>
                  <span style={{ textAlign: 'right' }}>Idx Fut</span>
                  <span style={{ textAlign: 'right' }}>Calls Net</span>
                  <span style={{ textAlign: 'right' }}>Puts Net</span>
                </div>
                {participants.map((p) => (
                  <div
                    key={p.participant}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '64px repeat(3, minmax(0, 1fr))',
                      alignItems: 'center',
                      fontSize: 11.5,
                      fontVariantNumeric: 'tabular-nums',
                      padding: '4px 0',
                      borderBottom: `1px solid ${P.border}`,
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 800, color: P.textStrong }}>{p.participant}</div>
                      <div style={{ fontSize: 9.5, color: P.muted }}>{p.futIdxLongPct.toFixed(0)}% L</div>
                    </div>
                    <div style={{ textAlign: 'right', fontWeight: 700, color: p.futIdxNet >= 0 ? P.green : P.red }}>
                      {formatCompactSigned(p.futIdxNet)}
                    </div>
                    <div style={{ textAlign: 'right', fontWeight: 700, color: p.optIdxCallNet >= 0 ? P.green : P.red }}>
                      {formatCompactSigned(p.optIdxCallNet)}
                    </div>
                    <div style={{ textAlign: 'right', fontWeight: 700, color: p.optIdxPutNet >= 0 ? P.green : P.red }}>
                      {formatCompactSigned(p.optIdxPutNet)}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Session History */}
            {history.length > 0 && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 12,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>Daily Session Trend</div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '68px repeat(3, minmax(0, 1fr))',
                    fontSize: 10,
                    fontWeight: 700,
                    color: P.muted,
                    paddingBottom: 4,
                    borderBottom: `1px solid ${P.border}`,
                  }}
                >
                  <span>Date</span>
                  <span style={{ textAlign: 'right' }}>FII Idx</span>
                  <span style={{ textAlign: 'right' }}>FII L%</span>
                  <span style={{ textAlign: 'right' }}>DII Idx</span>
                </div>
                {history.slice(0, 20).map((day) => (
                  <div
                    key={day.date}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '68px repeat(3, minmax(0, 1fr))',
                      fontSize: 11.5,
                      fontVariantNumeric: 'tabular-nums',
                      padding: '4px 0',
                      borderBottom: `1px solid ${P.border}`,
                    }}
                  >
                    <span style={{ fontWeight: 700, color: P.text }}>{day.label || day.date}</span>
                    <span
                      style={{
                        textAlign: 'right',
                        fontWeight: 700,
                        color: (day.fno?.fiiFutIdxNet ?? 0) >= 0 ? P.green : P.red,
                      }}
                    >
                      {formatCompactSigned(day.fno?.fiiFutIdxNet)}
                    </span>
                    <span style={{ textAlign: 'right', fontWeight: 700, color: P.textStrong }}>
                      {typeof day.fno?.fiiFutIdxLongPct === 'number' ? `${day.fno.fiiFutIdxLongPct.toFixed(1)}%` : '--'}
                    </span>
                    <span
                      style={{
                        textAlign: 'right',
                        fontWeight: 700,
                        color: (day.fno?.diiFutIdxNet ?? 0) >= 0 ? P.green : P.red,
                      }}
                    >
                      {formatCompactSigned(day.fno?.diiFutIdxNet)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 3. NSE EOD DELIVERY ACCUMULATION SCANNER
  // ---------------------------------------------------------------------------
  const items = deliveryData?.items ?? [];
  const delivSum = deliveryData?.summary;
  const fallback = renderSkeletonOrError(items.length > 0);
  const visibleItems = items.slice(0, delivVisible);

  return (
    <div
      data-testid="mobile-scanner-delivery-panel"
      style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}
    >
      {/* Filters */}
      <div
        style={{
          padding: '8px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          borderBottom: `1px solid ${P.border}`,
          backgroundColor: P.surface,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ display: 'flex', gap: 5 }}>
            {([40, 50, 60] as const).map((pct) => {
              const active = minDelivPct === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  onClick={() => {
                    setMinDelivPct(pct);
                    setDelivVisible(40);
                  }}
                  style={{
                    padding: '4px 8px',
                    borderRadius: 7,
                    border: `1px solid ${active ? P.accent : P.border}`,
                    backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                    color: active ? P.accentText : P.text,
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  ≥{pct}%
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', gap: 5 }}>
            {(
              [
                { id: 'ALL', label: 'All' },
                { id: 'ACCUMULATION', label: 'Accum' },
                { id: 'DISTRIBUTION', label: 'Dist' },
              ] as const
            ).map((s) => {
              const active = delivSignalFilter === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setDelivSignalFilter(s.id);
                    setDelivVisible(40);
                  }}
                  style={{
                    padding: '4px 8px',
                    borderRadius: 7,
                    border: `1px solid ${active ? P.accent : P.border}`,
                    backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                    color: active ? P.accentText : P.text,
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Compact Summary Row */}
        {delivSum && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 10.5,
              color: P.muted,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <span>
              <Layers size={11} style={{ verticalAlign: '-1px', marginRight: 4 }} />
              {delivSum.matchedCount}/{delivSum.scannedCount} F&amp;O · Avg {delivSum.avgDelivPct.toFixed(1)}%
            </span>
            <span style={{ color: P.green, fontWeight: 700 }}>
              Strong: {delivSum.strongAccumulationCount}
              {deliveryData?.tradeDate ? ` · ${deliveryData.tradeDate}` : ''}
            </span>
          </div>
        )}
      </div>

      {fallback || (
        <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {visibleItems.length === 0 && (
            <div style={{ padding: 24, textAlign: 'center', fontSize: 12.5, color: P.muted }}>
              No NSE stocks matched the selected Delivery % filter.
            </div>
          )}
          {visibleItems.map((item) => {
            const instId = resolveNseInstrumentId(item.symbol, symbolLookup);
            const isFav = favSet.has(instId);
            const isUp = item.priceChgPct >= 0;
            const sig = formatDeliverySignal(item.signal);
            const sigStyle = toneColors(sig.tone);
            const barWidth = Math.min(100, Math.max(8, Math.round(item.delivPct)));
            return (
              <div
                key={item.symbol}
                role="button"
                tabIndex={0}
                onClick={() => onSelectSymbol(instId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') onSelectSymbol(instId);
                }}
                style={{
                  padding: '11px 12px',
                  borderRadius: 12,
                  backgroundColor: P.surface,
                  border: `1px solid ${P.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7,
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 13.5, fontWeight: 800, color: P.textStrong }}>{item.symbol}</span>
                      <span
                        style={{
                          fontSize: 9.5,
                          fontWeight: 800,
                          padding: '2px 6px',
                          borderRadius: 5,
                          backgroundColor: sigStyle.bg,
                          color: sigStyle.fg,
                        }}
                      >
                        {sig.text}
                      </span>
                    </div>
                    <div style={{ fontSize: 10.5, color: P.muted, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
                      Deliv <strong style={{ color: P.textStrong }}>{item.delivPct.toFixed(1)}%</strong> (5D{' '}
                      {item.avg5dDelivPct.toFixed(1)}%,{' '}
                      <span style={{ color: item.delivDeltaPct >= 0 ? P.green : P.red, fontWeight: 700 }}>
                        {item.delivDeltaPct >= 0 ? '+' : ''}
                        {item.delivDeltaPct.toFixed(1)}%
                      </span>
                      )
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
                    <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                      <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>
                        ₹{item.closePrice.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                      </div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: isUp ? P.green : P.red }}>
                        {formatSignedPct(item.priceChgPct)}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={`Toggle favorite ${item.symbol}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(instId);
                      }}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 8,
                        border: `1px solid ${P.border}`,
                        backgroundColor: P.inputBg,
                        color: isFav ? '#F59E0B' : P.muted,
                        display: 'grid',
                        placeItems: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      <Star size={13} fill={isFav ? '#F59E0B' : 'none'} />
                    </button>
                  </div>
                </div>

                {/* Delivery % Bar */}
                <div style={{ height: 4, borderRadius: 999, backgroundColor: P.surfaceAlt, overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${barWidth}%`,
                      height: '100%',
                      backgroundColor: sigStyle.fg,
                      borderRadius: 999,
                    }}
                  />
                </div>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 10.5,
                    color: P.muted,
                    fontVariantNumeric: 'tabular-nums',
                    fontWeight: 600,
                  }}
                >
                  <span>Vol {item.volRatio.toFixed(2)}x</span>
                  <span>Deliv ₹{item.delivValueCr.toFixed(1)} Cr</span>
                  <span style={{ color: P.accentText, fontWeight: 800 }}>Score {Math.round(item.accumulationScore)}</span>
                </div>
              </div>
            );
          })}

          {items.length > delivVisible && (
            <button
              type="button"
              onClick={() => setDelivVisible((n) => n + 40)}
              style={{
                padding: '9px 12px',
                borderRadius: 10,
                border: `1px solid ${P.borderStrong}`,
                backgroundColor: P.surfaceAlt,
                color: P.textStrong,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Show More ({items.length - delivVisible} remaining)
            </button>
          )}
        </div>
      )}
    </div>
  );
});

MobileInstitutionalScannerPanels.displayName = 'MobileInstitutionalScannerPanels';
export default MobileInstitutionalScannerPanels;
