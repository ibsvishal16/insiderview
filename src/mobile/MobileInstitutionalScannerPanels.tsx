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
import {
  NSE_DELIVERY_SECTORS,
  getNseStockPrimarySectorLabel,
  matchesNseSector,
  type NseSectorCode,
} from './nseSectorCatalog';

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
  trendRs?: number;
  momentumRs?: number;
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
const EMPTY_DELIVERY_ITEMS: DeliveryScannerItem[] = [];
const MAX_SCANNER_CACHE_ENTRIES = 24;
const panelResponseCache = new Map<string, { ts: number; data: unknown }>();

function setScannerCacheEntry(key: string, data: unknown, nowMs = Date.now()): void {
  if (panelResponseCache.has(key)) {
    panelResponseCache.delete(key);
  }
  panelResponseCache.set(key, { ts: nowMs, data });
  if (panelResponseCache.size > MAX_SCANNER_CACHE_ENTRIES) {
    for (const [k, entry] of panelResponseCache.entries()) {
      if (nowMs - entry.ts >= CACHE_TTL_MS || panelResponseCache.size > MAX_SCANNER_CACHE_ENTRIES) {
        panelResponseCache.delete(k);
        if (panelResponseCache.size <= MAX_SCANNER_CACHE_ENTRIES) break;
      }
    }
  }
}

export function clearMobileInstitutionalScannerCache(): void {
  panelResponseCache.clear();
}

export function getMobileInstitutionalScannerCacheSize(): number {
  return panelResponseCache.size;
}

function safeNum(val: number | null | undefined, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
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

  // Per-tab lightweight filters & interactive chart selection
  const [sectorTf, setSectorTf] = useState<'1D' | '1W' | '1M'>('1D');
  const [selectedSectorIndex, setSelectedSectorIndex] = useState<string | null>(null);
  const [fiiDays, setFiiDays] = useState<10 | 20 | 30>(10);
  const [fiiChartMetric, setFiiChartMetric] = useState<'idx-fut' | 'long-pct' | 'options' | 'cash'>('idx-fut');
  const [selectedFiiDayIdx, setSelectedFiiDayIdx] = useState<number | null>(null);
  const [minDelivPct, setMinDelivPct] = useState<40 | 50 | 60>(40);
  const [delivSectorFilter, setDelivSectorFilter] = useState<NseSectorCode>('ALL');
  const [delivSignalFilter, setDelivSignalFilter] = useState<
    'ALL' | 'STRONG_ACCUMULATION' | 'HIGH_DELIVERY' | 'DISTRIBUTION'
  >('ALL');
  const [delivVisible, setDelivVisible] = useState(40);
  const [manualNonce, setManualNonce] = useState(0);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sectorData, setSectorData] = useState<SectorRotationResponse | null>(null);
  const [fiiData, setFiiData] = useState<FiiDiiResponse | null>(null);
  const [deliveryData, setDeliveryData] = useState<DeliveryScannerResponse | null>(null);

  const prevRefreshSignalRef = useRef(refreshSignal);
  const prevManualNonceRef = useRef(manualNonce);

  // Hoist Delivery sector filtering hooks above mode early returns (Rules of Hooks safe!)
  const allDeliveryItems = deliveryData?.items ?? EMPTY_DELIVERY_ITEMS;
  const deliverySectorMatchCounts = useMemo(() => {
    const counts: Partial<Record<NseSectorCode, number>> = { ALL: allDeliveryItems.length };
    for (const sec of NSE_DELIVERY_SECTORS) {
      if (sec.id === 'ALL') continue;
      let c = 0;
      for (const it of allDeliveryItems) {
        if (matchesNseSector(it.symbol, sec.id)) c += 1;
      }
      counts[sec.id] = c;
    }
    return counts;
  }, [allDeliveryItems]);
  const filteredDeliveryItems = useMemo(
    () =>
      delivSectorFilter === 'ALL'
        ? allDeliveryItems
        : allDeliveryItems.filter((it) => matchesNseSector(it.symbol, delivSectorFilter)),
    [allDeliveryItems, delivSectorFilter],
  );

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
    return `/api/scanner/delivery?universe=FO&minDelivPct=${minDelivPct}&minVolRatio=0${sigParam}`;
  }, [mode, sectorTf, fiiDays, minDelivPct, delivSignalFilter]);

  const forceRefresh = useCallback(() => {
    setManualNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const bypassFromParent = refreshSignal !== prevRefreshSignalRef.current;
    prevRefreshSignalRef.current = refreshSignal;
    const bypassFromManual = manualNonce !== prevManualNonceRef.current;
    prevManualNonceRef.current = manualNonce;
    const bypassCache = bypassFromParent || bypassFromManual;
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
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15_000);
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
        const prov = String((json as { dataProvenance?: string } | null)?.dataProvenance ?? '').toUpperCase();
        if (prov !== 'UNAVAILABLE') {
          setScannerCacheEntry(cacheKey, json);
        }
        if (mode === 'sector') setSectorData(json as SectorRotationResponse);
        else if (mode === 'fii-dii') setFiiData(json as FiiDiiResponse);
        else setDeliveryData(json as DeliveryScannerResponse);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        if (!timedOut && err instanceof Error && err.name === 'AbortError') return;
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        setError(
          offline
            ? 'No internet connection — connect to refresh NSE scanner data.'
            : timedOut
              ? 'Scanner request timed out (15s). Tap Retry to refresh.'
              : err instanceof Error
                ? err.message
                : 'Unable to load scanner data',
        );
      })
      .finally(() => {
        clearTimeout(timeoutId);
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, [baseUrl, requestPath, mode, refreshSignal, manualNonce]);

  const toneColors = (tone: 'green' | 'cyan' | 'amber' | 'red' | 'muted') => {
    if (tone === 'green') return { bg: 'rgba(16, 185, 129, 0.14)', fg: P.green };
    if (tone === 'cyan') return { bg: 'rgba(56, 189, 248, 0.14)', fg: P.infoIcon ?? '#38BDF8' };
    if (tone === 'amber') return { bg: 'rgba(245, 158, 11, 0.16)', fg: P.warningText ?? '#F59E0B' };
    if (tone === 'red') return { bg: 'rgba(242, 54, 69, 0.15)', fg: P.red };
    return { bg: P.surfaceAlt, fg: P.muted };
  };

  const renderInlineStatusBanner = (
    statusReason?: string | null,
    dataProvenance?: string,
  ) => {
    const notice =
      error ||
      (String(dataProvenance || '').toUpperCase() === 'UNAVAILABLE'
        ? statusReason || 'Live NSE feed temporarily unavailable — showing last available snapshot.'
        : statusReason || null);
    if (!notice) return null;
    const isErr = Boolean(error) || String(dataProvenance || '').toUpperCase() === 'UNAVAILABLE';
    return (
      <div
        data-testid="mobile-scanner-inline-status"
        style={{
          margin: '8px 12px 0',
          padding: '7px 10px',
          borderRadius: 9,
          backgroundColor: isErr ? 'rgba(245, 158, 11, 0.12)' : P.surfaceAlt,
          border: `1px solid ${isErr ? 'rgba(245, 158, 11, 0.35)' : P.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          fontSize: 11,
          color: isErr ? '#F59E0B' : P.muted,
          fontWeight: 600,
        }}
      >
        <span style={{ flex: 1, minWidth: 0 }}>{notice}</span>
        <button
          type="button"
          onClick={forceRefresh}
          style={{
            padding: '4px 8px',
            borderRadius: 6,
            border: `1px solid ${P.accent}`,
            backgroundColor: P.accentSoft,
            color: P.accentText,
            fontSize: 10.5,
            fontWeight: 700,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          Retry
        </button>
      </div>
    );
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

        {sectors.length > 0 && renderInlineStatusBanner(sectorData?.statusReason, sectorData?.dataProvenance)}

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
                  {typeof bench?.last === 'number' && Number.isFinite(bench.last)
                    ? bench.last.toLocaleString('en-IN', { maximumFractionDigits: 1 })
                    : '--'}
                </div>
                {(() => {
                  const activeBenchPct =
                    sectorTf === '1W' ? bench?.pct1w : sectorTf === '1M' ? bench?.pct1m : bench?.pct1d;
                  return (
                    <div style={{ fontSize: 11, fontWeight: 700, color: safeNum(activeBenchPct, 0) >= 0 ? P.green : P.red }}>
                      {formatSignedPct(activeBenchPct)}
                    </div>
                  );
                })()}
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
                  {typeof vix?.last === 'number' && Number.isFinite(vix.last) ? vix.last.toFixed(2) : '--'}
                </div>
                <div style={{ fontSize: 11, fontWeight: 700, color: safeNum(vix?.pct1d, 0) > 0 ? '#F59E0B' : P.green }}>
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

            {/* 4-Quadrant Rotation Map (vs NIFTY 50) — Matches Desktop Institutional RRG */}
            {sectors.length > 0 && (() => {
              const W = 340;
              const H = 205;
              const padL = 14;
              const padR = 14;
              const padT = 16;
              const padB = 16;
              const plotW = W - padL - padR;
              const plotH = H - padT - padB;

              const getTrend = (s: SectorRotationItem) =>
                typeof s.trendRs === 'number' && Number.isFinite(s.trendRs)
                  ? s.trendRs
                  : safeNum(s.activeRs, 0);
              const getMom = (s: SectorRotationItem) =>
                typeof s.momentumRs === 'number' && Number.isFinite(s.momentumRs)
                  ? s.momentumRs
                  : Number.isFinite(s.pct1d)
                    ? s.pct1d - (Number.isFinite(s.pct1w) ? s.pct1w * 0.2 : 0)
                    : safeNum(s.activeRs, 0);

              let maxAbsX = 2.0;
              let maxAbsY = 1.8;
              for (const s of sectors) {
                maxAbsX = Math.max(maxAbsX, Math.abs(getTrend(s)) * 1.2);
                maxAbsY = Math.max(maxAbsY, Math.abs(getMom(s)) * 1.25);
              }
              const toX = (v: number) => padL + ((safeNum(v, 0) + maxAbsX) / (2 * maxAbsX)) * plotW;
              const toY = (v: number) => padT + (1 - (safeNum(v, 0) + maxAbsY) / (2 * maxAbsY)) * plotH;
              const midX = toX(0);
              const midY = toY(0);

              const activeSec =
                sectors.find((s) => s.index === selectedSectorIndex) ?? sectors[0] ?? null;
              const dotColor = (quad: string) => {
                const u = String(quad || '').toUpperCase();
                if (u.includes('LEAD')) return '#10B981';
                if (u.includes('IMPROV')) return '#3B82F6';
                if (u.includes('WEAK')) return '#F59E0B';
                return '#F23645';
              };

              const sortedByRs = [...sectors].sort((a, b) => safeNum(b.activeRs, 0) - safeNum(a.activeRs, 0));
              let maxAbsRs = 0.5;
              for (const s of sortedByRs) {
                if (Number.isFinite(s.activeRs)) {
                  maxAbsRs = Math.max(maxAbsRs, Math.abs(s.activeRs));
                }
              }

              return (
                <>
                  <div
                    data-testid="mobile-sector-quadrant-map"
                    style={{
                      padding: '10px 10px 8px',
                      borderRadius: 12,
                      backgroundColor: P.surface,
                      border: `1px solid ${P.border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 800, color: P.textStrong }}>
                        4-Quadrant Rotation Map (vs NIFTY 50)
                      </span>
                      <span style={{ fontSize: 9.5, color: P.muted, fontWeight: 600 }}>
                        X: Trend RS · Y: Momentum
                      </span>
                    </div>

                    <svg
                      viewBox={`0 0 ${W} ${H}`}
                      style={{ width: '100%', height: 205, display: 'block', userSelect: 'none' }}
                    >
                      {/* Top-Left: Improving */}
                      <rect x={padL} y={padT} width={midX - padL} height={midY - padT} fill="rgba(59, 130, 246, 0.10)" />
                      {/* Top-Right: Leading */}
                      <rect x={midX} y={padT} width={W - padR - midX} height={midY - padT} fill="rgba(16, 185, 129, 0.12)" />
                      {/* Bottom-Left: Lagging */}
                      <rect x={padL} y={midY} width={midX - padL} height={H - padB - midY} fill="rgba(242, 54, 69, 0.11)" />
                      {/* Bottom-Right: Weakening */}
                      <rect x={midX} y={midY} width={W - padR - midX} height={H - padB - midY} fill="rgba(245, 158, 11, 0.10)" />

                      {/* Crosshair Axes */}
                      <line x1={padL} y1={midY} x2={W - padR} y2={midY} stroke={P.borderStrong} strokeDasharray="3 3" strokeWidth="1" />
                      <line x1={midX} y1={padT} x2={midX} y2={H - padB} stroke={P.borderStrong} strokeDasharray="3 3" strokeWidth="1" />

                      {/* Quadrant Labels */}
                      <text x={padL + 5} y={padT + 11} fill={P.infoIcon ?? '#60A5FA'} fontSize="8" fontWeight="700">IMPROVING (Inflow)</text>
                      <text x={W - padR - 5} y={padT + 11} textAnchor="end" fill={P.green} fontSize="8" fontWeight="700">LEADING (Strong)</text>
                      <text x={padL + 5} y={H - padB - 5} fill={P.red} fontSize="8" fontWeight="700">LAGGING (Outflow)</text>
                      <text x={W - padR - 5} y={H - padB - 5} textAnchor="end" fill={P.warningText ?? '#F59E0B'} fontSize="8" fontWeight="700">WEAKENING</text>

                      {/* Sector Dots */}
                      {sectors.map((s) => {
                        const cx = Math.max(padL + 8, Math.min(W - padR - 8, toX(getTrend(s))));
                        const cy = Math.max(padT + 16, Math.min(H - padB - 14, toY(getMom(s))));
                        const isSel = activeSec?.index === s.index;
                        const fill = dotColor(s.quadrant);
                        const labelAnchor = cx > W - 68 ? 'end' : 'start';
                        const labelDx = labelAnchor === 'end' ? -7 : 7;
                        return (
                          <g
                            key={s.index}
                            style={{ cursor: 'pointer' }}
                            onClick={() => setSelectedSectorIndex(s.index)}
                          >
                            {isSel && (
                              <circle
                                cx={cx}
                                cy={cy}
                                r={8}
                                fill="none"
                                stroke="#FFFFFF"
                                strokeWidth="1.6"
                                opacity="0.9"
                              />
                            )}
                            <circle cx={cx} cy={cy} r={isSel ? 5 : 3.8} fill={fill} />
                            <text
                              x={cx + labelDx}
                              y={cy + 3}
                              textAnchor={labelAnchor}
                              fill={isSel ? P.textStrong : P.text}
                              fontSize={isSel ? '8.5' : '7.5'}
                              fontWeight={isSel ? '800' : '600'}
                            >
                              {s.shortName}
                            </text>
                          </g>
                        );
                      })}
                    </svg>

                    {activeSec && (
                      <div
                        style={{
                          padding: '6px 8px',
                          borderRadius: 8,
                          backgroundColor: P.inputBg,
                          border: `1px solid ${P.border}`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          fontSize: 10.5,
                        }}
                      >
                        <span style={{ fontWeight: 800, color: P.textStrong }}>
                          {activeSec.index}
                        </span>
                        <span style={{ fontWeight: 700, color: activeSec.activeRs >= 0 ? P.green : P.red, fontVariantNumeric: 'tabular-nums' }}>
                          {formatSignedPct(activeSec.activePct)} · RS {formatSignedPct(activeSec.activeRs)}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Relative Strength Diverging Horizontal Bar Chart */}
                  <div
                    data-testid="mobile-sector-rs-bars"
                    style={{
                      padding: '10px 11px',
                      borderRadius: 12,
                      backgroundColor: P.surface,
                      border: `1px solid ${P.border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 800, color: P.textStrong }}>
                        Relative Strength ({sectorTf}) vs NIFTY 50
                      </span>
                      <span style={{ fontSize: 9.5, color: P.muted, fontWeight: 600 }}>
                        Inflow ↑ / Outflow ↓
                      </span>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {sortedByRs.slice(0, 12).map((sec) => {
                        const rsVal = safeNum(sec.activeRs, 0);
                        const isPos = rsVal >= 0;
                        const halfPct = Math.min(48, Math.max(3, (Math.abs(rsVal) / maxAbsRs) * 48));
                        const isSel = activeSec?.index === sec.index;
                        return (
                          <button
                            key={`rs-${sec.index}`}
                            type="button"
                            onClick={() => setSelectedSectorIndex(sec.index)}
                            style={{
                              width: '100%',
                              display: 'grid',
                              gridTemplateColumns: '76px 1fr 52px',
                              alignItems: 'center',
                              gap: 6,
                              padding: '3px 4px',
                              borderRadius: 6,
                              border: 'none',
                              backgroundColor: isSel ? P.surfaceAlt : 'transparent',
                              cursor: 'pointer',
                              textAlign: 'left',
                            }}
                          >
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 700,
                                color: P.textStrong,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {sec.shortName}
                            </span>
                            <div
                              style={{
                                position: 'relative',
                                height: 8,
                                borderRadius: 99,
                                backgroundColor: P.inputBg,
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  position: 'absolute',
                                  left: '50%',
                                  top: 0,
                                  bottom: 0,
                                  width: 1,
                                  backgroundColor: P.borderStrong,
                                }}
                              />
                              <div
                                style={{
                                  position: 'absolute',
                                  top: 1,
                                  bottom: 1,
                                  left: isPos ? '50%' : `${50 - halfPct}%`,
                                  width: `${halfPct}%`,
                                  borderRadius: 99,
                                  backgroundColor: isPos ? P.green : P.red,
                                }}
                              />
                            </div>
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 800,
                                textAlign: 'right',
                                fontVariantNumeric: 'tabular-nums',
                                color: isPos ? P.green : P.red,
                              }}
                            >
                              {formatSignedPct(sec.activeRs)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              );
            })()}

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
                        Flow {safeNum(sec.flowScore) >= 0 ? '+' : ''}
                        {safeNum(sec.flowScore).toFixed(0)}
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

    const fiiLongPct = Math.max(0, Math.min(100, safeNum(sum?.fiiIdxFutLongPct, 50)));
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
                  data-testid={`mobile-fii-days-${d}`}
                  onClick={() => {
                    setSelectedFiiDayIdx(null);
                    setFiiDays(d);
                  }}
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
            {loading
              ? `Loading ${fiiDays}D…`
              : fiiData?.latestFnoDate
                ? `${history.length}D · OI ${fiiData.latestFnoDate}`
                : 'NSE Institutional'}
          </div>
        </div>

        {hasAny && renderInlineStatusBanner(fiiData?.statusReason, fiiData?.dataProvenance)}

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

            {/* Multi-Line FII / DII Institutional Positioning Trend Graph (Matches Desktop) */}
            {history.length > 0 && (() => {
              const chrono = [...history].reverse(); // oldest -> newest left-to-right
              const W = 340;
              const H = 164;
              const padL = 42;
              const padR = 12;
              const padT = 14;
              const padB = 24;
              const plotW = W - padL - padR;
              const plotH = H - padT - padB;

              type ChartSeries = { key: string; label: string; color: string; values: Array<number | null> };
              let series: ChartSeries[] = [];
              let unitFmt = (v: number) => formatCompactSigned(v);
              let refValue: number | null = 0;

              const finiteOrNull = (val: unknown): number | null =>
                typeof val === 'number' && Number.isFinite(val) ? val : null;
              if (fiiChartMetric === 'idx-fut') {
                series = [
                  {
                    key: 'fii',
                    label: 'FII Idx Fut',
                    color: '#3B82F6',
                    values: chrono.map((d) => finiteOrNull(d.fno?.fiiFutIdxNet)),
                  },
                  {
                    key: 'dii',
                    label: 'DII Idx Fut',
                    color: '#10B981',
                    values: chrono.map((d) => finiteOrNull(d.fno?.diiFutIdxNet)),
                  },
                  {
                    key: 'client',
                    label: 'Client Idx Fut',
                    color: '#F59E0B',
                    values: chrono.map((d) => finiteOrNull(d.fno?.clientFutIdxNet)),
                  },
                ];
              } else if (fiiChartMetric === 'long-pct') {
                refValue = 50;
                unitFmt = (v: number) => `${v.toFixed(0)}%`;
                series = [
                  {
                    key: 'fiiLong',
                    label: 'FII Long %',
                    color: P.infoIcon ?? '#38BDF8',
                    values: chrono.map((d) => finiteOrNull(d.fno?.fiiFutIdxLongPct)),
                  },
                  {
                    key: 'clientLong',
                    label: 'Client Long %',
                    color: P.warningText ?? '#F59E0B',
                    values: chrono.map((d) => finiteOrNull(d.fno?.clientFutIdxLongPct)),
                  },
                ];
              } else if (fiiChartMetric === 'options') {
                series = [
                  {
                    key: 'fiiCall',
                    label: 'FII Call Net',
                    color: '#10B981',
                    values: chrono.map((d) => finiteOrNull(d.fno?.fiiOptCallNet)),
                  },
                  {
                    key: 'fiiPut',
                    label: 'FII Put Net',
                    color: '#F23645',
                    values: chrono.map((d) => finiteOrNull(d.fno?.fiiOptPutNet)),
                  },
                ];
              } else {
                unitFmt = (v: number) => `${v >= 0 ? '+' : ''}${Math.round(v)}Cr`;
                series = [
                  {
                    key: 'fiiCash',
                    label: 'FII Cash',
                    color: '#3B82F6',
                    values: chrono.map((d) => finiteOrNull(d.cash?.fiiNetCr)),
                  },
                  {
                    key: 'diiCash',
                    label: 'DII Cash',
                    color: '#10B981',
                    values: chrono.map((d) => finiteOrNull(d.cash?.diiNetCr)),
                  },
                ];
              }

              const activeSeries = series.filter((s) => s.values.some((v) => v !== null));
              const allNums = activeSeries.flatMap((s) => s.values.filter((v): v is number => v !== null && Number.isFinite(v)));
              let minV = fiiChartMetric === 'long-pct' ? 0 : -10;
              let maxV = fiiChartMetric === 'long-pct' ? 100 : 10;
              if (allNums.length > 0 && fiiChartMetric !== 'long-pct') {
                const rawMin = Math.min(...allNums, 0);
                const rawMax = Math.max(...allNums, 0);
                const maxMag = Math.max(Math.abs(rawMin), Math.abs(rawMax), 1) * 1.12;
                minV = -maxMag;
                maxV = maxMag;
              }
              const spanV = Math.max(1e-6, maxV - minV);
              const xFor = (idx: number) =>
                chrono.length <= 1 ? padL + plotW / 2 : padL + (idx / (chrono.length - 1)) * plotW;
              const yFor = (val: number) => padT + (1 - (val - minV) / spanV) * plotH;

              const yTicks = [maxV, (maxV + minV) / 2, minV];
              const xLabelIndices =
                chrono.length <= 3
                  ? chrono.map((_, i) => i)
                  : [0, Math.floor((chrono.length - 1) / 2), chrono.length - 1];
              let latestValidIdx = chrono.length - 1;
              for (let idx = chrono.length - 1; idx >= 0; idx -= 1) {
                if (activeSeries.some((s) => s.values[idx] !== null)) {
                  latestValidIdx = idx;
                  break;
                }
              }
              const focusedIdx =
                selectedFiiDayIdx !== null && selectedFiiDayIdx >= 0 && selectedFiiDayIdx < chrono.length
                  ? selectedFiiDayIdx
                  : latestValidIdx;
              const focusedDay = chrono[focusedIdx];

              return (
                <div
                  data-testid="mobile-fii-dii-trend-chart"
                  style={{
                    padding: '10px 10px 9px',
                    borderRadius: 12,
                    backgroundColor: P.surface,
                    border: `1px solid ${P.border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  {/* Metric Switcher Pills */}
                  <div style={{ display: 'flex', gap: 5, overflowX: 'auto', scrollbarWidth: 'none' }}>
                    {(
                      [
                        { id: 'idx-fut', label: 'FII & DII Idx Fut Net' },
                        { id: 'long-pct', label: 'FII Idx Long %' },
                        { id: 'options', label: 'FII Idx Options Net' },
                        { id: 'cash', label: 'Cash Net (₹ Cr)' },
                      ] as const
                    ).map((m) => {
                      const active = fiiChartMetric === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          data-testid={`mobile-fii-metric-${m.id}`}
                          onClick={() => setFiiChartMetric(m.id)}
                          style={{
                            padding: '4px 9px',
                            borderRadius: 7,
                            border: `1px solid ${active ? P.accent : P.border}`,
                            backgroundColor: active ? P.accent : P.inputBg,
                            color: active ? '#FFFFFF' : P.muted,
                            fontSize: 10,
                            fontWeight: 700,
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                            cursor: 'pointer',
                          }}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Legend Chips */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 10, fontWeight: 700 }}>
                    {activeSeries.map((s) => (
                      <span key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: P.text }}>
                        <span style={{ width: 7, height: 7, borderRadius: 99, backgroundColor: s.color }} />
                        {s.label}
                      </span>
                    ))}
                  </div>

                  {/* Responsive Multi-Line SVG */}
                  {activeSeries.length === 0 ? (
                    <div style={{ padding: '18px 8px', textAlign: 'center', fontSize: 11, color: P.muted }}>
                      No session history available for this metric yet.
                    </div>
                  ) : (
                    <svg
                      viewBox={`0 0 ${W} ${H}`}
                      style={{ width: '100%', height: 164, display: 'block', userSelect: 'none' }}
                    >
                      {/* Horizontal gridlines & Y ticks */}
                      {yTicks.map((tv, idx) => {
                        const y = yFor(tv);
                        return (
                          <g key={`yt-${idx}`}>
                            <line x1={padL} y1={y} x2={W - padR} y2={y} stroke={P.border} strokeWidth="1" />
                            <text x={padL - 5} y={y + 3} textAnchor="end" fill={P.muted} fontSize="8" fontWeight="600">
                              {unitFmt(tv)}
                            </text>
                          </g>
                        );
                      })}

                      {/* Reference zero / 50% dashed axis */}
                      {refValue !== null && refValue >= minV && refValue <= maxV && (
                        <line
                          x1={padL}
                          y1={yFor(refValue)}
                          x2={W - padR}
                          y2={yFor(refValue)}
                          stroke={P.borderStrong}
                          strokeDasharray="3 3"
                          strokeWidth="1"
                        />
                      )}

                      {/* Focused day vertical highlight */}
                      <line
                        x1={xFor(focusedIdx)}
                        y1={padT}
                        x2={xFor(focusedIdx)}
                        y2={H - padB}
                        stroke={P.accent}
                        strokeOpacity="0.45"
                        strokeDasharray="2 2"
                        strokeWidth="1"
                      />

                      {/* Series polylines + points */}
                      {activeSeries.map((s) => {
                        const pts = s.values
                          .map((v, idx) => (v !== null ? `${xFor(idx).toFixed(1)},${yFor(v).toFixed(1)}` : null))
                          .filter((p): p is string => p !== null);
                        return (
                          <g key={s.key}>
                            {pts.length >= 2 && (
                              <polyline
                                fill="none"
                                stroke={s.color}
                                strokeWidth="2"
                                strokeLinejoin="round"
                                strokeLinecap="round"
                                points={pts.join(' ')}
                              />
                            )}
                            {s.values.map((v, idx) => {
                              if (v === null) return null;
                              const isSel = idx === focusedIdx;
                              return (
                                <circle
                                  key={`${s.key}-${idx}`}
                                  cx={xFor(idx)}
                                  cy={yFor(v)}
                                  r={isSel ? 4.2 : 2.6}
                                  fill={s.color}
                                  stroke={isSel ? '#FFFFFF' : 'none'}
                                  strokeWidth={isSel ? 1.4 : 0}
                                  style={{ cursor: 'pointer' }}
                                  onClick={() => setSelectedFiiDayIdx(idx)}
                                />
                              );
                            })}
                          </g>
                        );
                      })}

                      {/* X-axis session dates */}
                      {xLabelIndices.map((idx) => (
                        <text
                          key={`xt-${idx}`}
                          x={xFor(idx)}
                          y={H - 6}
                          textAnchor={idx === 0 ? 'start' : idx === chrono.length - 1 ? 'end' : 'middle'}
                          fill={P.muted}
                          fontSize="8.5"
                          fontWeight="600"
                        >
                          {chrono[idx]?.label || chrono[idx]?.date}
                        </text>
                      ))}
                    </svg>
                  )}

                  {/* Interactive Tap Readout Pill */}
                  {focusedDay && activeSeries.length > 0 && (
                    <div
                      style={{
                        padding: '6px 8px',
                        borderRadius: 8,
                        backgroundColor: P.inputBg,
                        border: `1px solid ${P.border}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 6,
                        fontSize: 10,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      <span style={{ fontWeight: 800, color: P.textStrong }}>
                        {focusedDay.label || focusedDay.date}
                      </span>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {activeSeries.map((s) => {
                          const v = s.values[focusedIdx];
                          if (v === null) return null;
                          return (
                            <span key={s.key} style={{ color: s.color, fontWeight: 700 }}>
                              {s.label.split(' ')[0]}: {unitFmt(v)}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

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
                      <div style={{ fontSize: 9.5, color: P.muted }}>{safeNum(p.futIdxLongPct).toFixed(0)}% L</div>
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
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 800, color: P.textStrong }}>Daily Session Trend</span>
                  <span style={{ fontSize: 10.5, fontWeight: 700, color: P.muted }}>
                    {Math.min(history.length, fiiDays)} / {fiiDays}D
                  </span>
                </div>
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
                {history.filter((day) => day.fno != null).slice(0, fiiDays).map((day) => (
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
                      {typeof day.fno?.fiiFutIdxLongPct === 'number' && Number.isFinite(day.fno.fiiFutIdxLongPct)
                        ? `${day.fno.fiiFutIdxLongPct.toFixed(1)}%`
                        : '--'}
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
  const allItems = allDeliveryItems;
  const delivSum = deliveryData?.summary;
  const sectorMatchCounts = deliverySectorMatchCounts;
  const items = filteredDeliveryItems;
  const activeSectorLabel =
    NSE_DELIVERY_SECTORS.find((s) => s.id === delivSectorFilter)?.shortLabel ?? 'All';
  const fallback = renderSkeletonOrError(allItems.length > 0);
  const visibleItems = items.slice(0, delivVisible);

  return (
    <div
      data-testid="mobile-scanner-delivery-panel"
      style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}
    >
      {/* Filters: Row 1 = Delivery % Dropdown + Sector Dropdown; Row 2 = Signal Filter Pills */}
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
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(108px, 0.9fr) minmax(0, 1.35fr)', gap: 7 }}>
          <select
            aria-label="Minimum Delivery Percentage"
            data-testid="mobile-delivery-minpct-select"
            value={minDelivPct}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (next === 40 || next === 50 || next === 60) {
                setMinDelivPct(next);
                setDelivVisible(40);
              }
            }}
            style={{
              width: '100%',
              padding: '6px 8px',
              borderRadius: 8,
              border: `1px solid ${P.borderStrong}`,
              backgroundColor: P.inputBg,
              color: P.textStrong,
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
              outline: 'none',
            }}
          >
            <option value={40} style={{ backgroundColor: P.surface, color: P.textStrong }}>Deliv ≥ 40%</option>
            <option value={50} style={{ backgroundColor: P.surface, color: P.textStrong }}>Deliv ≥ 50%</option>
            <option value={60} style={{ backgroundColor: P.surface, color: P.textStrong }}>Deliv ≥ 60%</option>
          </select>

          <select
            aria-label="Filter by NSE Sector"
            data-testid="mobile-delivery-sector-select"
            value={delivSectorFilter}
            onChange={(e) => {
              setDelivSectorFilter(e.target.value as NseSectorCode);
              setDelivVisible(40);
            }}
            style={{
              width: '100%',
              padding: '6px 8px',
              borderRadius: 8,
              border: `1px solid ${delivSectorFilter !== 'ALL' ? P.accent : P.borderStrong}`,
              backgroundColor: delivSectorFilter !== 'ALL' ? P.accentSoft : P.inputBg,
              color: delivSectorFilter !== 'ALL' ? P.accentText : P.textStrong,
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
              outline: 'none',
            }}
          >
            {NSE_DELIVERY_SECTORS.map((sec) => {
              const cnt = sectorMatchCounts[sec.id] ?? 0;
              return (
                <option key={sec.id} value={sec.id} style={{ backgroundColor: P.surface, color: P.textStrong }}>
                  {allItems.length > 0 ? `${sec.label} (${cnt})` : sec.label}
                </option>
              );
            })}
          </select>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5 }}>
          {(
            [
              { id: 'ALL', label: 'All' },
              { id: 'STRONG_ACCUMULATION', label: 'Strong' },
              { id: 'HIGH_DELIVERY', label: 'High Deliv' },
              { id: 'DISTRIBUTION', label: 'Dist' },
            ] as const
          ).map((s) => {
            const active = delivSignalFilter === s.id;
            return (
              <button
                key={s.id}
                type="button"
                data-testid={`mobile-delivery-filter-${s.id.toLowerCase()}`}
                onClick={() => {
                  setDelivSignalFilter(s.id);
                  setDelivVisible(40);
                }}
                style={{
                  padding: '5px 4px',
                  borderRadius: 7,
                  border: `1px solid ${active ? P.accent : P.border}`,
                  backgroundColor: active ? P.accentSoft : P.surfaceAlt,
                  color: active ? P.accentText : P.text,
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {s.label}
              </button>
            );
          })}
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
              {delivSectorFilter === 'ALL'
                ? `${safeNum(delivSum.matchedCount, 0)}/${safeNum(delivSum.scannedCount, 0)} F&O · Avg ${safeNum(delivSum.avgDelivPct, 0).toFixed(1)}%`
                : `${items.length}/${allItems.length} in ${activeSectorLabel}`}
            </span>
            <span style={{ color: P.green, fontWeight: 700 }}>
              Strong: {delivSectorFilter === 'ALL' ? safeNum(delivSum.strongAccumulationCount, 0) : items.filter((it) => String(it.signal || '').toUpperCase().includes('STRONG')).length}
              {deliveryData?.tradeDate ? ` · ${deliveryData.tradeDate}` : ''}
            </span>
          </div>
        )}
      </div>

      {allItems.length > 0 && renderInlineStatusBanner(deliveryData?.statusReason, deliveryData?.dataProvenance)}

      {fallback || (
        <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {visibleItems.length === 0 && (
            <div style={{ padding: 24, textAlign: 'center', fontSize: 12.5, color: P.muted }}>
              {delivSectorFilter !== 'ALL'
                ? `No ${activeSectorLabel} stocks matched ≥${minDelivPct}% delivery filter.`
                : deliveryData?.statusReason || 'No NSE stocks matched the selected Delivery % filter.'}
            </div>
          )}
          {visibleItems.map((item) => {
            const instId = resolveNseInstrumentId(item.symbol, symbolLookup);
            const isFav = favSet.has(instId);
            const priceChgPct = safeNum(item.priceChgPct, 0);
            const delivPct = safeNum(item.delivPct, 0);
            const avg5dDelivPct = safeNum(item.avg5dDelivPct, 0);
            const delivDeltaPct = safeNum(item.delivDeltaPct, 0);
            const closePrice = safeNum(item.closePrice, 0);
            const volRatio = safeNum(item.volRatio, 0);
            const delivValueCr = safeNum(item.delivValueCr, 0);
            const accumulationScore = safeNum(item.accumulationScore, 0);
            const isUp = priceChgPct >= 0;
            const sig = formatDeliverySignal(item.signal);
            const sigStyle = toneColors(sig.tone);
            const secBadge = getNseStockPrimarySectorLabel(item.symbol);
            const barWidth = Math.min(100, Math.max(8, Math.round(delivPct)));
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
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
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
                      {secBadge && (
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 700,
                            padding: '2px 5px',
                            borderRadius: 5,
                            backgroundColor: P.surfaceAlt,
                            color: P.muted,
                          }}
                        >
                          {secBadge}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 10.5, color: P.muted, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
                      Deliv <strong style={{ color: P.textStrong }}>{delivPct.toFixed(1)}%</strong> (5D{' '}
                      {avg5dDelivPct.toFixed(1)}%,{' '}
                      <span style={{ color: delivDeltaPct >= 0 ? P.green : P.red, fontWeight: 700 }}>
                        {delivDeltaPct >= 0 ? '+' : ''}
                        {delivDeltaPct.toFixed(1)}%
                      </span>
                      )
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
                    <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                      <div style={{ fontSize: 13, fontWeight: 800, color: P.textStrong }}>
                        ₹{closePrice.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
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
                  <span>Vol {volRatio.toFixed(2)}x</span>
                  <span>Deliv ₹{delivValueCr.toFixed(1)} Cr</span>
                  <span style={{ color: P.accentText, fontWeight: 800 }}>Score {Math.round(accumulationScore)}</span>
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
