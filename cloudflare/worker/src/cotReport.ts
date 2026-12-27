import type { FetchLike } from './marketProxy';

export interface EdgeCotMarketDef {
  id: string;
  cftcCode: string;
  name: string;
  shortLabel: string;
  defaultChartSymbol: string;
  exchange: string;
  category: 'COMMODITIES' | 'FOREX' | 'CRYPTO' | 'INDICES';
  instModel: 'disaggregated' | 'tff';
}

export interface EdgeCotWeeklyPoint {
  date: string;
  timeMs: number;
  openInterest: number;
  nonCommLong: number;
  nonCommShort: number;
  nonCommNet: number;
  commLong: number;
  commShort: number;
  commNet: number;
  nonReptLong: number;
  nonReptShort: number;
  nonReptNet: number;
  instModel?: 'disaggregated' | 'tff';
  fundLong?: number;
  fundShort?: number;
  fundNet?: number;
  assetOrProdLong?: number;
  assetOrProdShort?: number;
  assetOrProdNet?: number;
  dealerOrSwapLong?: number;
  dealerOrSwapShort?: number;
  dealerOrSwapNet?: number;
}

export interface EdgeCotMarketData {
  market: EdgeCotMarketDef;
  weeks: EdgeCotWeeklyPoint[];
}

export interface EdgeCotReportResponse {
  markets: EdgeCotMarketData[];
  latestReportDate: string | null;
  source: 'CFTC_LIVE' | 'UNAVAILABLE';
  updatedAtMs: number;
}

const CFTC_BASE = 'https://publicreporting.cftc.gov';
const LIVE_TTL_MS = 60 * 60_000; // CFTC updates weekly; 1h edge cache is super fresh & fast
const EMPTY_TTL_MS = 20_000;

const MARKETS: readonly EdgeCotMarketDef[] = [
  { id: 'GOLD', cftcCode: '088691', name: 'Gold (COMEX)', shortLabel: 'GOLD', defaultChartSymbol: 'XAUUSD', exchange: 'COMEX', category: 'COMMODITIES', instModel: 'disaggregated' },
  { id: 'SILVER', cftcCode: '084691', name: 'Silver (COMEX)', shortLabel: 'SILVER', defaultChartSymbol: 'XAGUSD', exchange: 'COMEX', category: 'COMMODITIES', instModel: 'disaggregated' },
  { id: 'WTI', cftcCode: '067651', name: 'WTI Crude Oil (NYMEX)', shortLabel: 'USOIL', defaultChartSymbol: 'USOIL', exchange: 'NYMEX', category: 'COMMODITIES', instModel: 'disaggregated' },
  { id: 'USD', cftcCode: '098662', name: 'US Dollar Index (ICE)', shortLabel: 'DXY', defaultChartSymbol: 'DXY', exchange: 'ICE US', category: 'FOREX', instModel: 'tff' },
  { id: 'EUR', cftcCode: '099741', name: 'Euro FX (CME)', shortLabel: 'EUR', defaultChartSymbol: 'EURUSD', exchange: 'CME', category: 'FOREX', instModel: 'tff' },
  { id: 'GBP', cftcCode: '096742', name: 'British Pound (CME)', shortLabel: 'GBP', defaultChartSymbol: 'GBPUSD', exchange: 'CME', category: 'FOREX', instModel: 'tff' },
  { id: 'JPY', cftcCode: '097741', name: 'Japanese Yen (CME)', shortLabel: 'JPY', defaultChartSymbol: 'USDJPY', exchange: 'CME', category: 'FOREX', instModel: 'tff' },
  { id: 'AUD', cftcCode: '232741', name: 'Australian Dollar (CME)', shortLabel: 'AUD', defaultChartSymbol: 'AUDUSD', exchange: 'CME', category: 'FOREX', instModel: 'tff' },
  { id: 'CAD', cftcCode: '090741', name: 'Canadian Dollar (CME)', shortLabel: 'CAD', defaultChartSymbol: 'USDCAD', exchange: 'CME', category: 'FOREX', instModel: 'tff' },
  { id: 'CHF', cftcCode: '092741', name: 'Swiss Franc (CME)', shortLabel: 'CHF', defaultChartSymbol: 'USDCHF', exchange: 'CME', category: 'FOREX', instModel: 'tff' },
  { id: 'NZD', cftcCode: '112741', name: 'New Zealand Dollar (CME)', shortLabel: 'NZD', defaultChartSymbol: 'NZDUSD', exchange: 'CME', category: 'FOREX', instModel: 'tff' },
  { id: 'BTC', cftcCode: '133741', name: 'Bitcoin Futures (CME)', shortLabel: 'BTC', defaultChartSymbol: 'BTCUSDT', exchange: 'CME', category: 'CRYPTO', instModel: 'tff' },
  { id: 'ETH', cftcCode: '146021', name: 'Ether Futures (CME)', shortLabel: 'ETH', defaultChartSymbol: 'ETHUSDT', exchange: 'CME', category: 'CRYPTO', instModel: 'tff' },
  { id: 'SP500', cftcCode: '13874A', name: 'E-Mini S&P 500 (CME)', shortLabel: 'US500', defaultChartSymbol: 'US500', exchange: 'CME', category: 'INDICES', instModel: 'tff' },
  { id: 'NASDAQ', cftcCode: '209742', name: 'E-Mini Nasdaq 100 (CME)', shortLabel: 'USTEC', defaultChartSymbol: 'USTEC', exchange: 'CME', category: 'INDICES', instModel: 'tff' },
];

const MARKET_BY_CODE = new Map(MARKETS.map((m) => [m.cftcCode, m]));

function toNum(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const n = Number(v.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function normDate(raw: unknown): { date: string; timeMs: number } | null {
  if (typeof raw !== 'string') return null;
  const iso = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const timeMs = Date.parse(`${iso}T00:00:00.000Z`);
  return Number.isFinite(timeMs) ? { date: iso, timeMs } : null;
}

async function fetchJsonSafe(fetchFn: FetchLike, url: string, timeoutMs: number): Promise<unknown | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      signal: ctrl.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'InsiderviewEdge/0.2',
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function mergeRows(legacyRows: unknown, disaggRows: unknown, tffRows: unknown): EdgeCotReportResponse {
  const byCodeAndDate = new Map<string, Map<string, EdgeCotWeeklyPoint>>();
  const getMap = (code: string) => {
    let m = byCodeAndDate.get(code);
    if (!m) {
      m = new Map();
      byCodeAndDate.set(code, m);
    }
    return m;
  };

  if (Array.isArray(legacyRows)) {
    for (const item of legacyRows) {
      const row = item as Record<string, unknown> | null;
      if (!row || typeof row !== 'object') continue;
      const code = typeof row.cftc_contract_market_code === 'string' ? row.cftc_contract_market_code.trim() : '';
      if (!MARKET_BY_CODE.has(code)) continue;
      const dt = normDate(row.report_date_as_yyyy_mm_dd);
      if (!dt) continue;
      const ncL = toNum(row.noncomm_positions_long_all);
      const ncS = toNum(row.noncomm_positions_short_all);
      const cL = toNum(row.comm_positions_long_all);
      const cS = toNum(row.comm_positions_short_all);
      const nrL = toNum(row.nonrept_positions_long_all);
      const nrS = toNum(row.nonrept_positions_short_all);
      const oi = toNum(row.open_interest_all);
      const map = getMap(code);
      map.set(dt.date, {
        ...(map.get(dt.date) || {}),
        date: dt.date,
        timeMs: dt.timeMs,
        openInterest: oi,
        nonCommLong: ncL,
        nonCommShort: ncS,
        nonCommNet: ncL - ncS,
        commLong: cL,
        commShort: cS,
        commNet: cL - cS,
        nonReptLong: nrL,
        nonReptShort: nrS,
        nonReptNet: nrL - nrS,
      });
    }
  }

  if (Array.isArray(disaggRows)) {
    for (const item of disaggRows) {
      const row = item as Record<string, unknown> | null;
      if (!row || typeof row !== 'object') continue;
      const code = typeof row.cftc_contract_market_code === 'string' ? row.cftc_contract_market_code.trim() : '';
      if (!MARKET_BY_CODE.has(code)) continue;
      const dt = normDate(row.report_date_as_yyyy_mm_dd);
      if (!dt) continue;
      const fL = toNum(row.m_money_positions_long_all);
      const fS = toNum(row.m_money_positions_short_all);
      const aL = toNum(row.prod_merc_positions_long);
      const aS = toNum(row.prod_merc_positions_short);
      const dL = toNum(row.swap_positions_long_all);
      const dS = toNum(row.swap__positions_short_all ?? row.swap_positions_short_all);
      const oi = toNum(row.open_interest_all);
      const map = getMap(code);
      const ex = map.get(dt.date);
      map.set(dt.date, {
        date: dt.date,
        timeMs: dt.timeMs,
        openInterest: ex?.openInterest || oi,
        nonCommLong: ex?.nonCommLong ?? fL,
        nonCommShort: ex?.nonCommShort ?? fS,
        nonCommNet: ex?.nonCommNet ?? fL - fS,
        commLong: ex?.commLong ?? aL,
        commShort: ex?.commShort ?? aS,
        commNet: ex?.commNet ?? aL - aS,
        nonReptLong: ex?.nonReptLong ?? 0,
        nonReptShort: ex?.nonReptShort ?? 0,
        nonReptNet: ex?.nonReptNet ?? 0,
        instModel: 'disaggregated',
        fundLong: fL,
        fundShort: fS,
        fundNet: fL - fS,
        assetOrProdLong: aL,
        assetOrProdShort: aS,
        assetOrProdNet: aL - aS,
        dealerOrSwapLong: dL,
        dealerOrSwapShort: dS,
        dealerOrSwapNet: dL - dS,
      });
    }
  }

  if (Array.isArray(tffRows)) {
    for (const item of tffRows) {
      const row = item as Record<string, unknown> | null;
      if (!row || typeof row !== 'object') continue;
      const code = typeof row.cftc_contract_market_code === 'string' ? row.cftc_contract_market_code.trim() : '';
      if (!MARKET_BY_CODE.has(code)) continue;
      const dt = normDate(row.report_date_as_yyyy_mm_dd);
      if (!dt) continue;
      const fL = toNum(row.lev_money_positions_long);
      const fS = toNum(row.lev_money_positions_short);
      const aL = toNum(row.asset_mgr_positions_long);
      const aS = toNum(row.asset_mgr_positions_short);
      const dL = toNum(row.dealer_positions_long_all);
      const dS = toNum(row.dealer_positions_short_all);
      const oi = toNum(row.open_interest_all);
      const map = getMap(code);
      const ex = map.get(dt.date);
      map.set(dt.date, {
        date: dt.date,
        timeMs: dt.timeMs,
        openInterest: ex?.openInterest || oi,
        nonCommLong: ex?.nonCommLong ?? fL,
        nonCommShort: ex?.nonCommShort ?? fS,
        nonCommNet: ex?.nonCommNet ?? fL - fS,
        commLong: ex?.commLong ?? aL,
        commShort: ex?.commShort ?? aS,
        commNet: ex?.commNet ?? aL - aS,
        nonReptLong: ex?.nonReptLong ?? 0,
        nonReptShort: ex?.nonReptShort ?? 0,
        nonReptNet: ex?.nonReptNet ?? 0,
        instModel: 'tff',
        fundLong: fL,
        fundShort: fS,
        fundNet: fL - fS,
        assetOrProdLong: aL,
        assetOrProdShort: aS,
        assetOrProdNet: aL - aS,
        dealerOrSwapLong: dL,
        dealerOrSwapShort: dS,
        dealerOrSwapNet: dL - dS,
      });
    }
  }

  let latestReportDate: string | null = null;
  const markets: EdgeCotMarketData[] = [];
  for (const m of MARKETS) {
    const wm = byCodeAndDate.get(m.cftcCode);
    if (!wm || wm.size === 0) continue;
    const weeks = Array.from(wm.values()).sort((a, b) => a.timeMs - b.timeMs);
    const last = weeks[weeks.length - 1]?.date ?? null;
    if (last && (!latestReportDate || last > latestReportDate)) latestReportDate = last;
    markets.push({ market: m, weeks });
  }

  return {
    markets,
    latestReportDate,
    source: markets.length > 0 ? 'CFTC_LIVE' : 'UNAVAILABLE',
    updatedAtMs: Date.now(),
  };
}

interface CotCacheEntry {
  data: EdgeCotReportResponse | null;
  inflight: Promise<EdgeCotReportResponse> | null;
}

const cotCacheByFetch = new WeakMap<FetchLike, CotCacheEntry>();

export async function fetchEdgeCotReport(
  fetchFn: FetchLike,
  options?: { refresh?: boolean },
): Promise<EdgeCotReportResponse> {
  const forceRefresh = Boolean(options?.refresh);
  let entry = cotCacheByFetch.get(fetchFn);
  if (!entry) {
    entry = { data: null, inflight: null };
    cotCacheByFetch.set(fetchFn, entry);
  }

  if (!forceRefresh && entry.data) {
    const ttl = entry.data.markets.length > 0 ? LIVE_TTL_MS : EMPTY_TTL_MS;
    if (Date.now() - entry.data.updatedAtMs < ttl) {
      return entry.data;
    }
  }
  if (!forceRefresh && entry.inflight) {
    return entry.inflight;
  }

  const req = (async (): Promise<EdgeCotReportResponse> => {
    const cutoffIso = new Date(Date.now() - 1150 * 86_400_000).toISOString().slice(0, 10);
    const allCodes = MARKETS.map((m) => `'${m.cftcCode}'`).join(',');
    const disaggCodes = MARKETS.filter((m) => m.instModel === 'disaggregated')
      .map((m) => `'${m.cftcCode}'`)
      .join(',');
    const tffCodes = MARKETS.filter((m) => m.instModel === 'tff')
      .map((m) => `'${m.cftcCode}'`)
      .join(',');

    const legacySel =
      'cftc_contract_market_code,report_date_as_yyyy_mm_dd,open_interest_all,noncomm_positions_long_all,noncomm_positions_short_all,comm_positions_long_all,comm_positions_short_all,nonrept_positions_long_all,nonrept_positions_short_all';
    const disaggSel =
      'cftc_contract_market_code,report_date_as_yyyy_mm_dd,open_interest_all,m_money_positions_long_all,m_money_positions_short_all,prod_merc_positions_long,prod_merc_positions_short,swap_positions_long_all,swap__positions_short_all';
    const tffSel =
      'cftc_contract_market_code,report_date_as_yyyy_mm_dd,open_interest_all,lev_money_positions_long,lev_money_positions_short,asset_mgr_positions_long,asset_mgr_positions_short,dealer_positions_long_all,dealer_positions_short_all';

    const legacyUrl = `${CFTC_BASE}/resource/6dca-aqww.json?$select=${legacySel}&$where=${encodeURIComponent(`cftc_contract_market_code in(${allCodes}) AND report_date_as_yyyy_mm_dd >= '${cutoffIso}'`)}&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=4000`;
    const disaggUrl = `${CFTC_BASE}/resource/72hh-3qpy.json?$select=${disaggSel}&$where=${encodeURIComponent(`cftc_contract_market_code in(${disaggCodes}) AND report_date_as_yyyy_mm_dd >= '${cutoffIso}'`)}&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=1000`;
    const tffUrl = `${CFTC_BASE}/resource/gpe5-46if.json?$select=${tffSel}&$where=${encodeURIComponent(`cftc_contract_market_code in(${tffCodes}) AND report_date_as_yyyy_mm_dd >= '${cutoffIso}'`)}&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=3500`;

    const [legacyRaw, disaggRaw, tffRaw] = await Promise.all([
      fetchJsonSafe(fetchFn, legacyUrl, 9000),
      fetchJsonSafe(fetchFn, disaggUrl, 9000),
      fetchJsonSafe(fetchFn, tffUrl, 9000),
    ]);

    const merged = mergeRows(legacyRaw, disaggRaw, tffRaw);
    entry.data = merged;
    return merged;
  })();

  entry.inflight = req;
  try {
    return await req;
  } finally {
    if (entry.inflight === req) entry.inflight = null;
  }
}
