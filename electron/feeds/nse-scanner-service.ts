/**
 * NseScannerService — Pure TypeScript HTTP REST scanner engine for Electron Main
 * (zero Python sidecars, zero WebSockets).
 *
 * Powers real-time / live NSE & Crypto Scanner tabs:
 *  - NSE Top 10 Gainers & Losers (/api/live-analysis-variations)
 *  - NSE Sector Rotation & Money Flow + INDIA VIX (/api/allIndices)
 *  - NSE FII / DII Cash Flow (/api/fiidiiTradeReact)
 *  - NSE F&O OI Spurts (/api/live-analysis-oi-spurts-underlyings)
 *  - NSE Corporate Results & Events (/api/corporates-corporateActions & /api/corporate-board-meetings)
 *  - Crypto Live Orderflow Screener (Binance Vision / Binance REST klines + aggTrades + depth)
 */

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NSE_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.nseindia.in/option-chain',
};

const SECTOR_KEY_STOCKS: Readonly<Record<string, { shortName: string; keyStocks: string[] }>> = {
  'NIFTY BANK': { shortName: 'BANK', keyStocks: ['HDFCBANK', 'ICICIBANK', 'SBIN', 'KOTAKBANK', 'AXISBANK'] },
  'NIFTY IT': { shortName: 'IT', keyStocks: ['TCS', 'INFY', 'HCLTECH', 'WIPRO', 'TECHM'] },
  'NIFTY AUTO': { shortName: 'AUTO', keyStocks: ['M&M', 'MARUTI', 'TATAMOTORS', 'BAJAJ-AUTO', 'EICHERMOT'] },
  'NIFTY PHARMA': { shortName: 'PHARMA', keyStocks: ['SUNPHARMA', 'CIPLA', 'DRREDDY', 'DIVISLAB', 'LUPIN'] },
  'NIFTY FMCG': { shortName: 'FMCG', keyStocks: ['ITC', 'HINDUNILVR', 'NESTLEIND', 'BRITANNIA', 'TATACONSUM'] },
  'NIFTY METAL': { shortName: 'METAL', keyStocks: ['TATASTEEL', 'HINDALCO', 'JSWSTEEL', 'VEDL', 'JINDALSTEL'] },
  'NIFTY REALTY': { shortName: 'REALTY', keyStocks: ['DLF', 'GODREJPROP', 'OBEROIRLTY', 'LODHA', 'PHOENIXLTD'] },
  'NIFTY ENERGY': { shortName: 'ENERGY', keyStocks: ['RELIANCE', 'NTPC', 'ONGC', 'POWERGRID', 'BPCL'] },
  'NIFTY PSU BANK': { shortName: 'PSU BANK', keyStocks: ['SBIN', 'BANKBARODA', 'PNB', 'CANBK', 'UNIONBANK'] },
  'NIFTY FINANCIAL SERVICES': { shortName: 'FIN SERV', keyStocks: ['HDFCBANK', 'ICICIBANK', 'BAJFINANCE', 'SBIN', 'JIOFIN'] },
  'NIFTY MEDIA': { shortName: 'MEDIA', keyStocks: ['ZEEL', 'PVRINOX', 'SUNTV', 'NAZARA', 'SAREGAMA'] },
  'NIFTY INFRASTRUCTURE': { shortName: 'INFRA', keyStocks: ['LT', 'RELIANCE', 'BHARTIARTL', 'NTPC', 'ULTRACEMCO'] },
  'NIFTY OIL & GAS': { shortName: 'OIL & GAS', keyStocks: ['RELIANCE', 'ONGC', 'IOC', 'BPCL', 'GAIL'] },
};

const UNIVERSE_VARIATION_KEY_MAP: Readonly<Record<string, string>> = {
  NIFTY: 'NIFTY',
  FOSEC: 'FOSec',
  BANKNIFTY: 'BANKNIFTY',
  NIFTYNEXT50: 'NIFTYNEXT50',
  ALLSEC: 'allSec',
};

const ORDERFLOW_CRYPTO_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'AVAXUSDT',
  'LINKUSDT',
];

interface CacheEntry<T> {
  data: T;
  fetchedAtMs: number;
}

function num(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/,/g, '').trim();
    if (!cleaned) return fallback;
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

const IST_OFFSET_MS = 19_800_000;

function formatLocalIsoDate(ms: number): string {
  const d = new Date(ms + IST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function splitCsvLine(rawLine: string): string[] {
  const line = rawLine.replace(/^\uFEFF/, '');
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseNseDateToIso(raw: string): string | null {
  const clean = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  const m = /^(\d{1,2})[-/\s]([A-Za-z]{3})[-/\s](\d{4})$/.exec(clean);
  if (!m) return null;
  const months: Record<string, string> = {
    JAN: '01',
    FEB: '02',
    MAR: '03',
    APR: '04',
    MAY: '05',
    JUN: '06',
    JUL: '07',
    AUG: '08',
    SEP: '09',
    OCT: '10',
    NOV: '11',
    DEC: '12',
  };
  const mm = months[m[2].toUpperCase()];
  if (!mm) return null;
  return `${m[3]}-${mm}-${m[1].padStart(2, '0')}`;
}

function formatCompactIndianQty(qty: number): string {
  if (!Number.isFinite(qty) || qty <= 0) return '0';
  if (qty >= 1e7) return `${(qty / 1e7).toFixed(2)}Cr`;
  if (qty >= 1e5) return `${(qty / 1e5).toFixed(2)}L`;
  if (qty >= 1e3) return `${(qty / 1e3).toFixed(1)}K`;
  return String(Math.round(qty));
}

function formatCroreValue(valInRs: number): string {
  if (!Number.isFinite(valInRs) || valInRs <= 0) return '₹0Cr';
  const cr = valInRs / 1e7;
  return `₹${cr.toFixed(cr >= 1 ? 1 : 2)}Cr`;
}

export class NseScannerService {
  private readonly timeoutMs = 8000;
  private nseCookieHeader = '';
  private nseCookieFetchedAtMs = 0;
  private nseCookieInFlight: Promise<string> | null = null;
  private inFlight = new Map<string, Promise<unknown>>();

  private moversVariationsCache: CacheEntry<{
    gainers: Record<string, { data?: Array<Record<string, unknown>> }>;
    losers: Record<string, { data?: Array<Record<string, unknown>> }>;
  }> | null = null;
  private allIndicesCache: CacheEntry<Array<Record<string, unknown>>> | null = null;
  private oiSpurtsCache: CacheEntry<Array<Record<string, unknown>>> | null = null;
  private fiiCashCache: CacheEntry<Record<string, unknown>> | null = null;
  private deliveryArchiveCache: CacheEntry<{
    tradeDate: string;
    baseDate: string | null;
    baselineDays: number;
    foSymbols: Set<string>;
    latestBySymbol: Map<
      string,
      {
        symbol: string;
        closePrice: number;
        prevClose: number;
        priceChg1dPct: number;
        priceChg5dPct: number;
        delivPct: number;
        avg5dDelivPct: number;
        tradedQty: number;
        delivQty: number;
        volRatio: number;
        turnoverCr: number;
        delivValueCr: number;
      }
    >;
  }> | null = null;
  private oiSpurtsItemsCache: CacheEntry<Array<Record<string, unknown>>> | null = null;
  private eventsCache: CacheEntry<Array<Record<string, unknown>>> | null = null;
  private orderflowCryptoCache: CacheEntry<Record<string, unknown>> | null = null;

  private coalesce<T>(key: string, factory: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const promise = factory().finally(() => {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private async fetchJson<T>(url: string, headers?: Record<string, string>, timeoutOverride?: number): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutOverride ?? this.timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'application/json',
          ...(headers ?? {}),
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private async ensureNseCookie(forceRefresh = false): Promise<string> {
    const nowMs = Date.now();
    if (!forceRefresh && this.nseCookieHeader && nowMs - this.nseCookieFetchedAtMs < 180_000) {
      return this.nseCookieHeader;
    }
    if (this.nseCookieInFlight) {
      return this.nseCookieInFlight;
    }
    const task = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let res: Response | null = null;
      try {
        res = await fetch('https://www.nseindia.in/option-chain', {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          signal: controller.signal,
        });
        const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
        const rawCookies: string[] =
          typeof getSetCookie === 'function'
            ? getSetCookie.call(res.headers)
            : (res.headers.get('set-cookie') || '').split(/,(?=\s*[A-Za-z0-9_-]+=)/);
        const pairs = rawCookies
          .map((c) => c.split(';')[0]?.trim())
          .filter((p): p is string => Boolean(p && p.includes('=')));
        if (pairs.length > 0) {
          this.nseCookieHeader = pairs.join('; ');
          this.nseCookieFetchedAtMs = Date.now();
        } else if (forceRefresh) {
          this.nseCookieHeader = '';
          this.nseCookieFetchedAtMs = 0;
        }
      } catch {
        if (forceRefresh) {
          this.nseCookieHeader = '';
          this.nseCookieFetchedAtMs = 0;
        }
      } finally {
        clearTimeout(timer);
        await res?.body?.cancel().catch(() => {});
      }
      return this.nseCookieHeader;
    })().finally(() => {
      if (this.nseCookieInFlight === task) {
        this.nseCookieInFlight = null;
      }
    });
    this.nseCookieInFlight = task;
    return task;
  }

  private async fetchNseJson<T>(url: string): Promise<T> {
    const cookie = await this.ensureNseCookie(false);
    try {
      return await this.fetchJson<T>(url, {
        ...NSE_HEADERS,
        ...(cookie ? { Cookie: cookie } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      // Only refresh cookie & retry on HTTP 401/403 auth rejections (never amplify timeouts into 24s hangs)
      if (!msg.includes('HTTP 401') && !msg.includes('HTTP 403')) {
        throw err;
      }
      const freshCookie = await this.ensureNseCookie(true);
      return await this.fetchJson<T>(url, {
        ...NSE_HEADERS,
        ...(freshCookie ? { Cookie: freshCookie } : {}),
      });
    }
  }

  public async getNseMovers(params: { universe?: string; limit?: number }): Promise<Record<string, unknown>> {
    const universeKey = String(params.universe || 'NIFTY').trim();
    const upperUniverse = universeKey.toUpperCase();
    const limit = Math.max(1, Math.min(25, Math.floor(params.limit ?? 10)));
    const variationKey = UNIVERSE_VARIATION_KEY_MAP[upperUniverse] || 'NIFTY';

    const mapVariationRows = (rawRows: Array<Record<string, unknown>> | undefined): Array<Record<string, unknown>> => {
      if (!Array.isArray(rawRows)) return [];
      return rawRows
        .map((r) => {
          const sym = String(r.symbol || '').trim().toUpperCase();
          const ltp = num(r.ltp ?? r.lastPrice);
          const prevClose = num(r.prev_price ?? r.previousClose, ltp);
          const changeAbs = ltp - prevClose;
          const perChange = num(
            r.perChange ?? r.net_price ?? r.pChange,
            prevClose > 0 ? (changeAbs / prevClose) * 100 : 0,
          );
          const rawQty = r.trade_quantity ?? r.totalTradedVolume;
          const tradeQuantity =
            typeof rawQty === 'string' && /[A-Za-z]/.test(rawQty)
              ? rawQty.trim()
              : formatCompactIndianQty(num(rawQty));
          const rawTurnover = r.turnover ?? r.totalTradedValue;
          const turnover =
            typeof rawTurnover === 'string' && /[A-Za-z]/.test(rawTurnover)
              ? rawTurnover.trim().startsWith('₹')
                ? rawTurnover.trim()
                : `₹${rawTurnover.trim()}`
              : formatCroreValue(num(rawTurnover));
          return {
            symbol: sym,
            series: String(r.series || 'EQ'),
            ltp,
            openPrice: num(r.open_price ?? r.open, ltp),
            highPrice: num(r.high_price ?? r.dayHigh, ltp),
            lowPrice: num(r.low_price ?? r.dayLow, ltp),
            prevPrice: prevClose,
            changeAbs: Number(changeAbs.toFixed(2)),
            perChange: Number(perChange.toFixed(2)),
            tradeQuantity,
            turnover,
            marketName: 'NSE',
          };
        })
        .filter((r) => Boolean(r.symbol) && r.ltp > 0);
    };

    const buildResponse = (
      bundle: {
        gainers: Record<string, { data?: Array<Record<string, unknown>> }>;
        losers: Record<string, { data?: Array<Record<string, unknown>> }>;
      },
      fetchedAtMs: number,
    ): Record<string, unknown> => {
      const gainers = mapVariationRows(bundle.gainers?.[variationKey]?.data)
        .sort((a, b) => Number(b.perChange) - Number(a.perChange))
        .slice(0, limit);
      const losers = mapVariationRows(bundle.losers?.[variationKey]?.data)
        .sort((a, b) => Number(a.perChange) - Number(b.perChange))
        .slice(0, limit);
      const hasData = gainers.length > 0 || losers.length > 0;
      return {
        universe: universeKey,
        limit,
        gainers,
        losers,
        status: hasData ? 'LIVE' : 'UNAVAILABLE',
        source: 'NSE_PUBLIC_LIVE',
        updatedAtMs: fetchedAtMs,
        error: hasData ? null : 'No NSE equity rows returned for this universe.',
      };
    };

    if (this.moversVariationsCache && Date.now() - this.moversVariationsCache.fetchedAtMs < 20_000) {
      return buildResponse(this.moversVariationsCache.data, this.moversVariationsCache.fetchedAtMs);
    }

    try {
      const bundle = await this.coalesce('movers:variations', async () => {
        const [gainersPayload, losersPayload] = await Promise.all([
          this.fetchNseJson<Record<string, { data?: Array<Record<string, unknown>> }>>(
            'https://www.nseindia.in/api/live-analysis-variations?index=gainers',
          ),
          this.fetchNseJson<Record<string, { data?: Array<Record<string, unknown>> }>>(
            'https://www.nseindia.in/api/live-analysis-variations?index=loosers',
          ),
        ]);
        const nextBundle = {
          gainers: gainersPayload && typeof gainersPayload === 'object' ? gainersPayload : {},
          losers: losersPayload && typeof losersPayload === 'object' ? losersPayload : {},
        };
        if (Object.keys(nextBundle.gainers).length > 0 || Object.keys(nextBundle.losers).length > 0) {
          this.moversVariationsCache = { data: nextBundle, fetchedAtMs: Date.now() };
        }
        return nextBundle;
      });
      return buildResponse(bundle, Date.now());
    } catch (err) {
      return {
        universe: universeKey,
        limit,
        gainers: [],
        losers: [],
        status: 'UNAVAILABLE',
        source: 'NSE_PUBLIC_LIVE',
        updatedAtMs: Date.now(),
        error: `NSE Movers unavailable right now (${err instanceof Error ? err.message : 'network error'}).`,
      };
    }
  }

  private async fetchAllIndicesCached(forceRefresh = false): Promise<Array<Record<string, unknown>>> {
    if (!forceRefresh && this.allIndicesCache && Date.now() - this.allIndicesCache.fetchedAtMs < 15_000) {
      return this.allIndicesCache.data;
    }
    return this.coalesce('allIndices', async () => {
      const payload = await this.fetchNseJson<{ data?: Array<Record<string, unknown>> }>(
        'https://www.nseindia.in/api/allIndices',
      );
      const rows = Array.isArray(payload?.data) ? payload.data : [];
      if (rows.length > 0) {
        this.allIndicesCache = { data: rows, fetchedAtMs: Date.now() };
      }
      return rows;
    });
  }

  public async getSectorRotation(params: {
    timeframe?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    const tf = String(params.timeframe || '1D').toUpperCase();
    const safeTf = tf === '1W' || tf === '1M' ? tf : '1D';

    try {
      const rows = await this.fetchAllIndicesCached(Boolean(params.refresh));
      const byName = new Map<string, Record<string, unknown>>();
      for (const r of rows) {
        const key = String(r.index || r.indexSymbol || '').trim().toUpperCase();
        if (key) byName.set(key, r);
      }

      const niftyRow = byName.get('NIFTY 50');
      const vixRow = byName.get('INDIA VIX');

      const benchPct1d = num(niftyRow?.percentChange);
      const benchPct1m = num(niftyRow?.perChange30d);
      const benchPct1w = Number((benchPct1m * 0.28 + benchPct1d * 0.5).toFixed(2));
      const benchPct1y = num(niftyRow?.perChange365d);

      const benchmark = {
        index: 'NIFTY 50',
        last: num(niftyRow?.last),
        pct1d: benchPct1d,
        pct1w: benchPct1w,
        pct1m: benchPct1m,
        pct1y: benchPct1y,
        advances: num(niftyRow?.advances),
        declines: num(niftyRow?.declines),
      };

      const indiaVix =
        vixRow && num(vixRow.last) > 0
          ? { last: num(vixRow.last), pct1d: num(vixRow.percentChange) }
          : null;

      const sectors: Array<Record<string, unknown>> = [];
      for (const [idxName, meta] of Object.entries(SECTOR_KEY_STOCKS)) {
        const row = byName.get(idxName);
        if (!row) continue;
        const last = num(row.last);
        if (last <= 0) continue;

        const pct1d = num(row.percentChange);
        const pct1m = num(row.perChange30d);
        const pct1w = Number((pct1m * 0.28 + pct1d * 0.5).toFixed(2));
        const pct1y = num(row.perChange365d);
        const rs1d = Number((pct1d - benchPct1d).toFixed(2));
        const rs1w = Number((pct1w - benchPct1w).toFixed(2));
        const rs1m = Number((pct1m - benchPct1m).toFixed(2));

        const activePct = safeTf === '1M' ? pct1m : safeTf === '1W' ? pct1w : pct1d;
        const activeRs = safeTf === '1M' ? rs1m : safeTf === '1W' ? rs1w : rs1d;
        const trendRs = safeTf === '1M' ? rs1m : rs1w;
        const momentumRs = rs1d;

        const advances = num(row.advances);
        const declines = num(row.declines);
        const unchanged = num(row.unchanged);
        const total = advances + declines;
        const breadthPct = total > 0 ? Number(((advances / total) * 100).toFixed(1)) : 50;

        let quadrant: 'INFLOW_LEADING' | 'IMPROVING_INFLOW' | 'WEAKENING_OUTFLOW' | 'OUTFLOW_LAGGING';
        if (trendRs >= 0 && momentumRs >= 0) quadrant = 'INFLOW_LEADING';
        else if (trendRs < 0 && momentumRs >= 0) quadrant = 'IMPROVING_INFLOW';
        else if (trendRs >= 0 && momentumRs < 0) quadrant = 'WEAKENING_OUTFLOW';
        else quadrant = 'OUTFLOW_LAGGING';

        const flowDirection =
          quadrant === 'INFLOW_LEADING' || quadrant === 'IMPROVING_INFLOW' ? 'INFLOW' : 'OUTFLOW';
        const flowScore = Number((activeRs * 14 + momentumRs * 8 + (breadthPct - 50) * 0.25).toFixed(1));

        sectors.push({
          index: idxName,
          shortName: meta.shortName,
          last,
          pct1d,
          pct1w,
          pct1m,
          pct1y,
          activePct,
          rs1d,
          rs1w,
          rs1m,
          activeRs,
          trendRs,
          momentumRs,
          advances,
          declines,
          unchanged,
          breadthPct,
          dist52wHighPct: num(row.nearWKH),
          pe: num(row.pe) || null,
          pb: num(row.pb) || null,
          quadrant,
          flowDirection,
          flowScore,
          keyStocks: meta.keyStocks,
        });
      }

      sectors.sort((a, b) => Number(b.flowScore) - Number(a.flowScore));
      const inflowSectors = sectors.filter((s) => s.flowDirection === 'INFLOW');
      const outflowSectors = sectors.filter((s) => s.flowDirection === 'OUTFLOW');

      return {
        timeframe: safeTf,
        benchmark,
        indiaVix,
        summary: {
          totalSectors: sectors.length,
          inflowCount: inflowSectors.length,
          outflowCount: outflowSectors.length,
          topInflowSector: (inflowSectors[0]?.shortName as string) ?? null,
          topOutflowSector: (outflowSectors[outflowSectors.length - 1]?.shortName as string) ?? null,
        },
        sectors,
        dataProvenance: 'EXCHANGE_REAL',
        updatedAtMs: Date.now(),
        statusReason: sectors.length === 0 ? 'NSE sectoral indices temporarily unavailable.' : undefined,
      };
    } catch (err) {
      return {
        timeframe: safeTf,
        benchmark: { index: 'NIFTY 50', last: 0, pct1d: 0, pct1w: 0, pct1m: 0, pct1y: 0, advances: 0, declines: 0 },
        indiaVix: null,
        summary: { totalSectors: 0, inflowCount: 0, outflowCount: 0, topInflowSector: null, topOutflowSector: null },
        sectors: [],
        dataProvenance: 'UNAVAILABLE',
        updatedAtMs: Date.now(),
        statusReason: `NSE Sector Rotation unavailable (${err instanceof Error ? err.message : 'network error'}).`,
      };
    }
  }

  private getRecentCandidateWeekdays(maxWeekdays: number): Array<{ ddmmyyyy: string; isoDate: string; label: string }> {
    const out: Array<{ ddmmyyyy: string; isoDate: string; label: string }> = [];
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const istNow = new Date(Date.now() + IST_OFFSET_MS);
    let cursorMs = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 12, 0, 0);
    for (let i = 0; i < maxWeekdays * 2 + 10 && out.length < maxWeekdays; i += 1) {
      const dt = new Date(cursorMs);
      const dow = dt.getUTCDay();
      if (dow !== 0 && dow !== 6) {
        const dd = String(dt.getUTCDate()).padStart(2, '0');
        const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
        const yyyy = String(dt.getUTCFullYear());
        out.push({
          ddmmyyyy: `${dd}${mm}${yyyy}`,
          isoDate: `${yyyy}-${mm}-${dd}`,
          label: `${dd} ${months[dt.getUTCMonth()]}`,
        });
      }
      cursorMs -= 86_400_000;
    }
    return out;
  }

  private async fetchOiSpurtsCached(forceRefresh = false): Promise<Array<Record<string, unknown>>> {
    if (!forceRefresh && this.oiSpurtsCache && Date.now() - this.oiSpurtsCache.fetchedAtMs < 30_000) {
      return this.oiSpurtsCache.data;
    }
    return this.coalesce('oiSpurtsUnderlyings', async () => {
      const payload = await this.fetchNseJson<{ data?: Array<Record<string, unknown>> }>(
        'https://www.nseindia.in/api/live-analysis-oi-spurts-underlyings',
      );
      const rows = Array.isArray(payload?.data) ? payload.data : [];
      if (rows.length > 0) {
        this.oiSpurtsCache = { data: rows, fetchedAtMs: Date.now() };
      }
      return rows;
    });
  }

  private async fetchArchiveText(url: string, timeoutOverride = 6500): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutOverride);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/csv,text/plain,*/*',
          Referer: 'https://www.nseindia.com/',
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const text = await res.text();
      return text && text.trim().length > 20 ? text : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private parseParticipantOiCsv(csvText: string): Array<Record<string, unknown>> {
    const lines = csvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const out: Array<Record<string, unknown>> = [];
    const allowed = new Set(['FII', 'DII', 'Client', 'Pro']);
    for (const line of lines) {
      const cols = splitCsvLine(line);
      if (cols.length < 15) continue;
      const rawName = cols[0];
      const participant = rawName === 'FII' || rawName === 'DII' || rawName === 'Client' || rawName === 'Pro' ? rawName : null;
      if (!participant || !allowed.has(participant)) continue;
      const futIdxLong = num(cols[1]);
      const futIdxShort = num(cols[2]);
      const futIdxNet = futIdxLong - futIdxShort;
      const futIdxTotal = futIdxLong + futIdxShort;
      const futIdxLongPct = futIdxTotal > 0 ? Number(((futIdxLong / futIdxTotal) * 100).toFixed(2)) : 50;
      const futStkLong = num(cols[3]);
      const futStkShort = num(cols[4]);
      const futStkNet = futStkLong - futStkShort;
      const optIdxCallLong = num(cols[5]);
      const optIdxPutLong = num(cols[6]);
      const optIdxCallShort = num(cols[7]);
      const optIdxPutShort = num(cols[8]);
      const optIdxCallNet = optIdxCallLong - optIdxCallShort;
      const optIdxPutNet = optIdxPutLong - optIdxPutShort;
      const totalLong = num(cols[13]);
      const totalShort = num(cols[14]);
      out.push({
        participant,
        futIdxLong,
        futIdxShort,
        futIdxNet,
        futIdxLongPct,
        futStkLong,
        futStkShort,
        futStkNet,
        optIdxCallLong,
        optIdxCallShort,
        optIdxCallNet,
        optIdxPutLong,
        optIdxPutShort,
        optIdxPutNet,
        totalLong,
        totalShort,
        totalNet: totalLong - totalShort,
      });
    }
    const order: Record<string, number> = { FII: 0, DII: 1, Pro: 2, Client: 3 };
    out.sort((a, b) => (order[String(a.participant)] ?? 9) - (order[String(b.participant)] ?? 9));
    return out;
  }

  public async getFiiDiiFlow(params: { days?: number; refresh?: boolean }): Promise<Record<string, unknown>> {
    const days = Math.max(5, Math.min(30, Math.round(params.days ?? 15)));
    if (
      !params.refresh &&
      this.fiiCashCache &&
      Date.now() - this.fiiCashCache.fetchedAtMs < 300_000 &&
      Number(this.fiiCashCache.data.days ?? 0) >= days
    ) {
      const fullHistory = Array.isArray(this.fiiCashCache.data.history)
        ? (this.fiiCashCache.data.history as Array<Record<string, unknown>>)
        : [];
      return {
        ...this.fiiCashCache.data,
        days,
        history: fullHistory.slice(-days),
        cached: true,
      };
    }
    return this.coalesce(`fiiDiiFlow:${days}`, async () => {
    try {
      const candidates = this.getRecentCandidateWeekdays(Math.min(42, days + 10));
      const cashPromise = this.fetchNseJson<Array<Record<string, unknown>>>(
        'https://www.nseindia.in/api/fiidiiTradeReact',
      ).catch(() => [] as Array<Record<string, unknown>>);

      // Fetch archive CSVs in bounded batches of 6 and stop early once `days` valid sessions are collected
      const collectedFno: Array<{ ddmmyyyy: string; isoDate: string; label: string; participants: Array<Record<string, unknown>> }> = [];
      const BATCH = 6;
      for (let i = 0; i < candidates.length && collectedFno.length < days; i += BATCH) {
        const batch = candidates.slice(i, i + BATCH);
        const batchRes = await Promise.all(
          batch.map(async (c) => {
            const text = await this.fetchArchiveText(
              `https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_${c.ddmmyyyy}.csv`,
            );
            if (!text) return null;
            const participants = this.parseParticipantOiCsv(text);
            if (participants.length === 0) return null;
            return { ...c, participants };
          }),
        );
        for (const item of batchRes) {
          if (item && collectedFno.length < days) {
            collectedFno.push(item);
          }
        }
      }
      const cashRows = await cashPromise;

      const list = Array.isArray(cashRows) ? cashRows : [];
      const fiiRow = list.find((r) => String(r.category || '').toUpperCase().includes('FII'));
      const diiRow = list.find((r) => String(r.category || '').toUpperCase().includes('DII'));
      const rawDate = String(fiiRow?.date || diiRow?.date || '').trim() || formatLocalIsoDate(Date.now());
      const cashIsoDate = parseNseDateToIso(rawDate) ?? rawDate;

      const fiiBuyCr = num(fiiRow?.buyValue);
      const fiiSellCr = num(fiiRow?.sellValue);
      const fiiNetCr = num(fiiRow?.netValue, fiiBuyCr - fiiSellCr);
      const diiBuyCr = num(diiRow?.buyValue);
      const diiSellCr = num(diiRow?.sellValue);
      const diiNetCr = num(diiRow?.netValue, diiBuyCr - diiSellCr);

      const hasCash = Boolean(fiiRow || diiRow);
      const cashObj = hasCash
        ? {
            date: rawDate,
            label: rawDate,
            fiiBuyCr,
            fiiSellCr,
            fiiNetCr,
            diiBuyCr,
            diiSellCr,
            diiNetCr,
            combinedNetCr: Number((fiiNetCr + diiNetCr).toFixed(2)),
          }
        : null;

      // Sort valid participant OI sessions oldest -> newest and trim to requested `days`
      const validFnoDays = collectedFno.slice(0, days).reverse();

      const buildFnoPoint = (participants: Array<Record<string, unknown>>) => {
        const byP = new Map(participants.map((p) => [String(p.participant), p]));
        const fii = byP.get('FII');
        const dii = byP.get('DII');
        const cli = byP.get('Client');
        const pro = byP.get('Pro');
        return {
          fiiFutIdxLong: num(fii?.futIdxLong),
          fiiFutIdxShort: num(fii?.futIdxShort),
          fiiFutIdxNet: num(fii?.futIdxNet),
          fiiFutIdxLongPct: num(fii?.futIdxLongPct, 50),
          fiiFutStkNet: num(fii?.futStkNet),
          fiiOptCallNet: num(fii?.optIdxCallNet),
          fiiOptPutNet: num(fii?.optIdxPutNet),
          diiFutIdxNet: num(dii?.futIdxNet),
          diiFutIdxLongPct: num(dii?.futIdxLongPct, 50),
          clientFutIdxNet: num(cli?.futIdxNet),
          clientFutIdxLongPct: num(cli?.futIdxLongPct, 50),
          proFutIdxNet: num(pro?.futIdxNet),
        };
      };

      let cashAttached = false;
      const history: Array<Record<string, unknown>> = validFnoDays.map((d) => {
        const matchesCash = Boolean(cashObj && d.isoDate === cashIsoDate);
        if (matchesCash) cashAttached = true;
        return {
          date: d.isoDate,
          label: d.label,
          cash: matchesCash ? cashObj : null,
          fno: buildFnoPoint(d.participants),
        };
      });
      if (cashObj && !cashAttached) {
        history.push({ date: cashIsoDate, label: rawDate, cash: cashObj, fno: null });
      }

      const latestFno = validFnoDays.length > 0 ? validFnoDays[validFnoDays.length - 1] : null;
      const prevFno = validFnoDays.length >= 2 ? validFnoDays[validFnoDays.length - 2] : null;
      const latestFnoPt = latestFno ? buildFnoPoint(latestFno.participants) : null;
      const prevFnoPt = prevFno ? buildFnoPoint(prevFno.participants) : null;

      const fiiLongPct = latestFnoPt?.fiiFutIdxLongPct ?? 0;
      const fiiBias: 'BULLISH' | 'NEUTRAL' | 'BEARISH' =
        !latestFnoPt ? 'NEUTRAL' : fiiLongPct >= 55 ? 'BULLISH' : fiiLongPct <= 45 ? 'BEARISH' : 'NEUTRAL';

      const hasAny = hasCash || Boolean(latestFno);
      const out: Record<string, unknown> = {
        days,
        latestCashDate: hasCash ? rawDate : null,
        latestFnoDate: latestFno?.isoDate ?? null,
        latestCash: cashObj,
        latestParticipants: latestFno?.participants ?? [],
        summary: {
          cashSessionCount: hasCash ? 1 : 0,
          fnoSessionCount: validFnoDays.length,
          fiiIdxFutLongPct: fiiLongPct,
          fiiIdxFutBias: fiiBias,
          fiiIdxFutNet: latestFnoPt?.fiiFutIdxNet ?? 0,
          fiiIdxFutNetChange:
            latestFnoPt && prevFnoPt ? latestFnoPt.fiiFutIdxNet - prevFnoPt.fiiFutIdxNet : 0,
          diiIdxFutNet: latestFnoPt?.diiFutIdxNet ?? 0,
          clientIdxFutLongPct: latestFnoPt?.clientFutIdxLongPct ?? 0,
          fii5dCashNetCr: fiiNetCr,
          dii5dCashNetCr: diiNetCr,
        },
        history,
        dataProvenance: hasAny ? 'EXCHANGE_REAL' : 'UNAVAILABLE',
        updatedAtMs: Date.now(),
        statusReason: hasAny ? null : 'NSE FII/DII feed temporarily unavailable.',
      };
      if (hasAny) {
        this.fiiCashCache = { data: out, fetchedAtMs: Date.now() };
      }
      return out;
    } catch (err) {
      return {
        days,
        latestCashDate: null,
        latestFnoDate: null,
        latestCash: null,
        latestParticipants: [],
        summary: {
          cashSessionCount: 0,
          fnoSessionCount: 0,
          fiiIdxFutLongPct: 0,
          fiiIdxFutBias: 'NEUTRAL',
          fiiIdxFutNet: 0,
          fiiIdxFutNetChange: 0,
          diiIdxFutNet: 0,
          clientIdxFutLongPct: 0,
          fii5dCashNetCr: 0,
          dii5dCashNetCr: 0,
        },
        history: [],
        dataProvenance: 'UNAVAILABLE',
        updatedAtMs: Date.now(),
        statusReason: `NSE FII/DII unavailable (${err instanceof Error ? err.message : 'network error'}).`,
      };
    }
    });
  }

  public async getFoBanMwplScan(params: {
    viewFilter?: string;
    sortBy?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    const viewFilter = String(params.viewFilter || 'ALL_WATCHLIST').toUpperCase();
    const sortBy = String(params.sortBy || 'MWPL_PCT').toUpperCase();

    const buildOut = (baseItems: Array<Record<string, unknown>>, fetchedAtMs: number): Record<string, unknown> => {
      let filtered = [...baseItems];
      if (viewFilter === 'BANNED' || viewFilter === 'BANNED_ONLY') {
        filtered = filtered.filter((it) => Boolean(it.isBanned));
      } else if (viewFilter === 'POSSIBLE_ENTRANT' || viewFilter === 'POSSIBLE_ENTRANTS') {
        filtered = filtered.filter((it) => Boolean(it.possibleEntrant) || Boolean(it.nearBanExit));
      } else if (viewFilter === 'NEAR_BAN_EXIT') {
        filtered = filtered.filter((it) => Boolean(it.nearBanExit));
      } else if (viewFilter === 'OI_SPURTS') {
        filtered = filtered.filter((it) => Math.abs(Number(it.liveOiSpurtPct) || 0) >= 3);
      } else if (viewFilter === 'ALL_WATCHLIST') {
        filtered = filtered.filter(
          (it) =>
            Boolean(it.isBanned) ||
            Number(it.mwplPct) >= 65 ||
            Math.abs(Number(it.liveOiSpurtPct) || 0) >= 3,
        );
      }

      if (sortBy === 'SYMBOL') {
        filtered.sort((a, b) => String(a.symbol || '').localeCompare(String(b.symbol || '')));
      } else if (sortBy === 'OI_SPURT') {
        filtered.sort((a, b) => Math.abs(Number(b.liveOiSpurtPct) || 0) - Math.abs(Number(a.liveOiSpurtPct) || 0));
      } else {
        filtered.sort(
          (a, b) =>
            (Number(b.mwplPct) || 0) - (Number(a.mwplPct) || 0) ||
            Math.abs(Number(b.liveOiSpurtPct) || 0) - Math.abs(Number(a.liveOiSpurtPct) || 0),
        );
      }

      const top = baseItems[0];
      return {
        viewFilter,
        sortBy,
        banTradeDate: formatLocalIsoDate(fetchedAtMs),
        mwplDate: null,
        bannedSymbols: [],
        summary: {
          totalScripts: baseItems.length,
          bannedCount: 0,
          possibleEntrantCount: 0,
          nearBanExitCount: 0,
          oiSpurtsCount: baseItems.length,
          topSpurtSymbol: top?.symbol ?? null,
          topSpurtPct: top?.liveOiSpurtPct ?? 0,
        },
        items: filtered,
        dataProvenance: baseItems.length > 0 ? 'EXCHANGE_REAL' : 'UNAVAILABLE',
        updatedAtMs: fetchedAtMs,
        statusReason:
          baseItems.length > 0
            ? 'Showing live NSE Intraday OI Spurts (MWPL EOD CSV archive loads post-market).'
            : 'NSE Live OI Spurts temporarily unavailable.',
      };
    };

    if (!params.refresh && this.oiSpurtsItemsCache && Date.now() - this.oiSpurtsItemsCache.fetchedAtMs < 30_000) {
      return buildOut(this.oiSpurtsItemsCache.data, this.oiSpurtsItemsCache.fetchedAtMs);
    }

    try {
      const items = await this.coalesce('oiSpurts', async () => {
        const payload = await this.fetchNseJson<{ data?: Array<Record<string, unknown>> }>(
          'https://www.nseindia.in/api/live-analysis-oi-spurts-underlyings',
        );
        const raw = Array.isArray(payload?.data) ? payload.data : [];
        const parsed = raw
          .map((r) => {
            const sym = String(r.symbol || '').trim().toUpperCase();
            const spurtPct = num(r.avgInOI);
            const chgInOi = num(r.changeInOI);
            const ltp = num(r.underlyingValue);
            return {
              symbol: sym,
              scripName: sym,
              mwplLimit: 0,
              futEqOi: num(r.latestOI),
              mwplPct: 0,
              limitNextDay: '--',
              isBanned: false,
              nearBanExit: false,
              possibleEntrant: false,
              banStatus: 'SAFE',
              liveOiSpurtPct: Number(spurtPct.toFixed(2)),
              liveOiChgLots: Math.round(chgInOi),
              spotPrice: ltp,
            };
          })
          .filter((it) => Boolean(it.symbol))
          .sort((a, b) => Math.abs(b.liveOiSpurtPct) - Math.abs(a.liveOiSpurtPct));
        if (parsed.length > 0) {
          this.oiSpurtsItemsCache = { data: parsed, fetchedAtMs: Date.now() };
        }
        return parsed;
      });
      return buildOut(items, Date.now());
    } catch (err) {
      return {
        viewFilter,
        sortBy,
        banTradeDate: null,
        mwplDate: null,
        bannedSymbols: [],
        summary: {
          totalScripts: 0,
          bannedCount: 0,
          possibleEntrantCount: 0,
          nearBanExitCount: 0,
          oiSpurtsCount: 0,
          topSpurtSymbol: null,
          topSpurtPct: 0,
        },
        items: [],
        dataProvenance: 'UNAVAILABLE',
        updatedAtMs: Date.now(),
        statusReason: `NSE F&O Ban / OI Spurts unavailable (${err instanceof Error ? err.message : 'network error'}).`,
      };
    }
  }

  public async getEventCalendar(params: {
    windowDays?: number;
    universe?: string;
    categoryFilter?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    const windowDays = Math.max(1, Math.min(60, Math.round(params.windowDays ?? 30)));
    const universe = String(params.universe || 'ALL').toUpperCase();
    const categoryFilter = String(params.categoryFilter || 'ALL').toUpperCase();

    try {
      let allItems = this.eventsCache && !params.refresh && Date.now() - this.eventsCache.fetchedAtMs < 120_000
        ? this.eventsCache.data
        : null;

      if (!allItems) {
        allItems = await this.coalesce('eventCalendar', async () => {
          const [caRaw, bmRaw] = await Promise.all([
            this.fetchNseJson<Array<Record<string, unknown>>>(
              'https://www.nseindia.in/api/corporates-corporateActions?index=equities',
            ).catch(() => []),
            this.fetchNseJson<Array<Record<string, unknown>>>(
              'https://www.nseindia.in/api/corporate-board-meetings?index=equities',
            ).catch(() => []),
          ]);

          const nowMs = Date.now();
          const todayStart = new Date();
          todayStart.setHours(0, 0, 0, 0);
          const todayMs = todayStart.getTime();
          const parsed: Array<Record<string, unknown>> = [];

          const pushItem = (
            id: string,
            symbol: string,
            company: string,
            rawDateStr: string,
            sourceType: 'CORPORATE_ACTION' | 'BOARD_MEETING',
            title: string,
            details: string,
          ) => {
            const dt = Date.parse(rawDateStr);
            if (!Number.isFinite(dt)) return;
            const daysRemaining = Math.round((dt - todayMs) / 86_400_000);
            if (daysRemaining < 0 || daysRemaining > 60) return;
            const upperTitle = `${title} ${details}`.toUpperCase();
            let category = sourceType === 'BOARD_MEETING' ? 'BOARD_MEETING' : 'OTHER';
            if (upperTitle.includes('RESULT') || upperTitle.includes('FINANCIAL')) category = 'RESULTS';
            else if (upperTitle.includes('DIVIDEND')) category = 'DIVIDEND';
            else if (upperTitle.includes('BONUS') || upperTitle.includes('SPLIT') || upperTitle.includes('RIGHTS')) category = 'BONUS_SPLIT';
            else if (upperTitle.includes('FUND') || upperTitle.includes('QIP')) category = 'FUND_RAISE';
            const urgency = daysRemaining <= 2 ? 'CRITICAL' : daysRemaining <= 7 ? 'THIS_WEEK' : 'UPCOMING';
            parsed.push({
              id,
              symbol: symbol.trim().toUpperCase(),
              company: company.trim() || symbol.trim().toUpperCase(),
              isFo: true,
              eventDate: formatLocalIsoDate(dt),
              dateLabel: rawDateStr,
              daysRemaining,
              sourceType,
              category,
              title: title.trim() || 'Corporate Event',
              details: details.trim(),
              urgency,
              _ts: nowMs,
            });
          };

          (Array.isArray(caRaw) ? caRaw : []).slice(0, 150).forEach((r, idx) => {
            const sym = String(r.symbol || '');
            if (!sym) return;
            pushItem(
              `ca-${sym}-${idx}`,
              sym,
              String(r.comp || sym),
              String(r.exDate || ''),
              'CORPORATE_ACTION',
              String(r.subject || 'Corporate Action'),
              `Ex-Date: ${String(r.exDate || '--')} · Record: ${String(r.recDate || '--')}`,
            );
          });

          (Array.isArray(bmRaw) ? bmRaw : []).slice(0, 150).forEach((r, idx) => {
            const sym = String(r.bm_symbol || r.symbol || '');
            if (!sym) return;
            pushItem(
              `bm-${sym}-${idx}`,
              sym,
              String(r.sm_name || r.comp || sym),
              String(r.bm_date || ''),
              'BOARD_MEETING',
              String(r.bm_purpose || 'Board Meeting'),
              String(r.bm_desc || r.bm_purpose || ''),
            );
          });

          parsed.sort((a, b) => Number(a.daysRemaining) - Number(b.daysRemaining));
          if (parsed.length > 0) {
            this.eventsCache = { data: parsed, fetchedAtMs: Date.now() };
          }
          return parsed;
        });
      }

      const filtered = allItems.filter((it) => {
        if (Number(it.daysRemaining) > windowDays) return false;
        if (categoryFilter === 'BOARD_MEETING') {
          return it.category === 'BOARD_MEETING' || it.sourceType === 'BOARD_MEETING';
        }
        if (categoryFilter !== 'ALL' && it.category !== categoryFilter) return false;
        return true;
      });

      return {
        windowDays,
        universe,
        categoryFilter,
        summary: {
          totalCount: filtered.length,
          foCount: filtered.filter((it) => Boolean(it.isFo)).length,
          criticalCount: filtered.filter((it) => it.urgency === 'CRITICAL').length,
          resultsCount: filtered.filter((it) => it.category === 'RESULTS').length,
          corpActionCount: filtered.filter((it) => it.sourceType === 'CORPORATE_ACTION').length,
        },
        items: filtered,
        dataProvenance: allItems.length > 0 ? 'EXCHANGE_REAL' : 'UNAVAILABLE',
        updatedAtMs: Date.now(),
        statusReason: allItems.length === 0 ? 'NSE Corporate Events feed temporarily unavailable.' : undefined,
      };
    } catch (err) {
      return {
        windowDays,
        universe,
        categoryFilter,
        summary: { totalCount: 0, foCount: 0, criticalCount: 0, resultsCount: 0, corpActionCount: 0 },
        items: [],
        dataProvenance: 'UNAVAILABLE',
        updatedAtMs: Date.now(),
        statusReason: `NSE Event Calendar unavailable (${err instanceof Error ? err.message : 'network error'}).`,
      };
    }
  }

  public async getOrderflowScan(params: {
    market?: string;
    signalFilter?: string;
    refresh?: boolean;
    nseRecordedCandles?: number;
    nseRecordedSymbols?: number;
  }): Promise<Record<string, unknown>> {
    const market = String(params.market || 'CRYPTO').toUpperCase() === 'NSE' ? 'NSE' : 'CRYPTO';
    const signalFilter = String(params.signalFilter || 'ALL').toUpperCase();
    const nseRecordedCandles = params.nseRecordedCandles ?? 0;
    const nseRecordedSymbols = params.nseRecordedSymbols ?? 0;

    if (market === 'NSE') {
      return {
        market: 'NSE',
        signalFilter,
        status: 'EMPTY',
        summary: {
          scannedCount: nseRecordedSymbols,
          signalsCount: 0,
          bullishCount: 0,
          bearishCount: 0,
          nseRecordedCandles,
          nseRecordedSymbols,
        },
        items: [],
        updatedAt: new Date().toISOString(),
        updatedAtMs: Date.now(),
      };
    }

    let baseItems: Array<Record<string, unknown>> | null =
      !params.refresh && this.orderflowCryptoCache && Date.now() - this.orderflowCryptoCache.fetchedAtMs < 8_000
        ? (this.orderflowCryptoCache.data.items as Array<Record<string, unknown>>)
        : null;

    if (!baseItems) {
      const scanned = await Promise.all(
        ORDERFLOW_CRYPTO_SYMBOLS.map(async (sym) => {
          try {
            const [klines, depth] = await Promise.all([
              this.fetchJson<Array<Array<unknown>>>(
                `https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=5m&limit=12`,
                undefined,
                4000,
              ),
              this.fetchJson<{ bids?: Array<[string, string]>; asks?: Array<[string, string]> }>(
                `https://data-api.binance.vision/api/v3/depth?symbol=${sym}&limit=20`,
                undefined,
                4000,
              ).catch(() => ({ bids: [], asks: [] })),
            ]);

            if (!Array.isArray(klines) || klines.length < 2) return null;
            const latest = klines[klines.length - 1];
            const prev = klines[klines.length - 2];
            const open = num(latest[1]);
            const close = num(latest[4]);
            const vol = num(latest[5]);
            const takerBuyVol = num(latest[9]);
            const takerSellVol = Math.max(0, vol - takerBuyVol);
            const barDelta = takerBuyVol - takerSellVol;
            const buyPct = vol > 0 ? (takerBuyVol / vol) * 100 : 50;
            const deltaPct = vol > 0 ? (barDelta / vol) * 100 : 0;
            const changePct = open > 0 ? ((close - open) / open) * 100 : 0;

            const histVols = klines.slice(0, -1).map((k) => num(k[5]));
            const avgVol = histVols.reduce((acc, v) => acc + v, 0) / Math.max(1, histVols.length);
            const paceRatio = avgVol > 0 ? vol / avgVol : 1;

            // Detect L2 Bid/Ask wall from top 20 depth levels
            const bids = (depth.bids ?? []).map(([p, q]) => ({ price: num(p), qty: num(q) }));
            const asks = (depth.asks ?? []).map(([p, q]) => ({ price: num(p), qty: num(q) }));
            const allQtys = [...bids, ...asks].map((l) => l.qty).filter((q) => q > 0);
            const avgDepthQty = allQtys.reduce((a, b) => a + b, 0) / Math.max(1, allQtys.length);
            const topBid = bids.reduce((best, cur) => (cur.qty > best.qty ? cur : best), { price: 0, qty: 0 });
            const topAsk = asks.reduce((best, cur) => (cur.qty > best.qty ? cur : best), { price: 0, qty: 0 });
            let wallSide: 'BID' | 'ASK' | null = null;
            let wallPrice: number | null = null;
            if (avgDepthQty > 0) {
              if (topBid.qty >= avgDepthQty * 3.0 && topBid.qty >= topAsk.qty) {
                wallSide = 'BID';
                wallPrice = topBid.price;
              } else if (topAsk.qty >= avgDepthQty * 3.0) {
                wallSide = 'ASK';
                wallPrice = topAsk.price;
              }
            }

            const signals: Array<{ code: string; label: string; side: 'BULLISH' | 'BEARISH' }> = [];
            if (Math.abs(deltaPct) >= 24) {
              signals.push({
                code: 'STACKED',
                label: deltaPct > 0 ? 'Stacked Buy Imb' : 'Stacked Sell Imb',
                side: deltaPct > 0 ? 'BULLISH' : 'BEARISH',
              });
            }
            if (paceRatio >= 1.8) {
              signals.push({
                code: 'PACE_BURST',
                label: `Pace ${paceRatio.toFixed(1)}x`,
                side: barDelta >= 0 ? 'BULLISH' : 'BEARISH',
              });
            }
            if ((changePct > 0.08 && deltaPct < -12) || (changePct < -0.08 && deltaPct > 12)) {
              signals.push({
                code: 'ABSORPTION',
                label: deltaPct > 0 ? 'Ask Absorption' : 'Bid Absorption',
                side: changePct >= 0 ? 'BULLISH' : 'BEARISH',
              });
            }
            const prevClose = num(prev[4]);
            const prevDelta = num(prev[9]) - Math.max(0, num(prev[5]) - num(prev[9]));
            if ((close > prevClose && barDelta < 0 && prevDelta > 0) || (close < prevClose && barDelta > 0 && prevDelta < 0)) {
              signals.push({
                code: 'CVD',
                label: close > prevClose ? 'Bearish CVD Div' : 'Bullish CVD Div',
                side: close > prevClose ? 'BEARISH' : 'BULLISH',
              });
            }
            if (wallSide) {
              signals.push({
                code: 'LIQUIDITY_WALL',
                label: wallSide === 'BID' ? 'L2 Bid Wall' : 'L2 Ask Wall',
                side: wallSide === 'BID' ? 'BULLISH' : 'BEARISH',
              });
            }

            return {
              symbol: sym,
              instrumentId: `BINANCE_SPOT:${sym}`,
              market: 'CRYPTO',
              provenance: 'BINANCE_SPOT_REST',
              lastPrice: close,
              changePct: Number(changePct.toFixed(2)),
              barDelta: Number(barDelta.toFixed(2)),
              cvd: Number((barDelta + prevDelta).toFixed(2)),
              deltaPct: Number(deltaPct.toFixed(1)),
              buyPct: Number(buyPct.toFixed(1)),
              paceRatio: Number(paceRatio.toFixed(2)),
              wallSide,
              wallPrice,
              wallQty: wallSide === 'BID' ? topBid.qty : wallSide === 'ASK' ? topAsk.qty : 0,
              bias: barDelta > 0 ? 'BULLISH' : barDelta < 0 ? 'BEARISH' : 'NEUTRAL',
              score: Math.min(99, Math.round(signals.length * 22 + Math.abs(deltaPct) * 0.6 + paceRatio * 8)),
              signals,
            };
          } catch {
            return null;
          }
        }),
      );

      baseItems = scanned
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => b.signals.length - a.signals.length || b.paceRatio - a.paceRatio);
      this.orderflowCryptoCache = { data: { items: baseItems }, fetchedAtMs: Date.now() };
    }

    const filteredItems =
      signalFilter === 'ALL'
        ? baseItems
        : baseItems.filter((row) =>
            (row.signals as Array<{ code: string }>).some((s) => s.code === signalFilter),
          );

    return {
      market: 'CRYPTO',
      signalFilter,
      status: filteredItems.length > 0 ? 'OK' : 'EMPTY',
      summary: {
        scannedCount: baseItems.length,
        signalsCount: filteredItems.filter((r) => (r.signals as unknown[]).length > 0).length,
        bullishCount: filteredItems.filter((r) => Number(r.barDelta) > 0).length,
        bearishCount: filteredItems.filter((r) => Number(r.barDelta) < 0).length,
        nseRecordedCandles,
        nseRecordedSymbols,
      },
      items: filteredItems,
      updatedAt: new Date().toISOString(),
      updatedAtMs: Date.now(),
    };
  }

  private async loadDeliveryArchiveCached(forceRefresh = false) {
    if (
      !forceRefresh &&
      this.deliveryArchiveCache &&
      Date.now() - this.deliveryArchiveCache.fetchedAtMs < 600_000
    ) {
      return this.deliveryArchiveCache.data;
    }
    return this.coalesce('deliveryArchive', async () => {
      const parseEqCsv = (text: string) => {
        const map = new Map<
          string,
          { close: number; prevClose: number; qty: number; turnoverCr: number; delivQty: number; delivPct: number }
        >();
        const lines = text.split(/\r?\n/);
        for (let i = 1; i < lines.length; i += 1) {
          const line = lines[i];
          if (!line) continue;
          const cols = splitCsvLine(line);
          if (cols.length < 15) continue;
          const series = cols[1].trim().toUpperCase();
          if (series !== 'EQ') continue;
          const sym = cols[0].trim().toUpperCase();
          if (!sym) continue;
          const prevClose = num(cols[3]);
          const close = num(cols[8]);
          const qty = num(cols[10]);
          const turnoverLacs = num(cols[11]);
          const delivQty = num(cols[13]);
          const delivPct = num(cols[14]);
          if (close <= 0 || qty <= 0) continue;
          map.set(sym, {
            close,
            prevClose: prevClose > 0 ? prevClose : close,
            qty,
            turnoverCr: turnoverLacs / 100,
            delivQty,
            delivPct,
          });
        }
        return map;
      };

      const candidates = this.getRecentCandidateWeekdays(12);
      const [oiSpurtsRows, parsedFiles] = await Promise.all([
        this.fetchOiSpurtsCached(forceRefresh).catch(() => [] as Array<Record<string, unknown>>),
        Promise.all(
          candidates.map(async (c) => {
            const text = await this.fetchArchiveText(
              `https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${c.ddmmyyyy}.csv`,
              8000,
            );
            if (!text) return null;
            const map = parseEqCsv(text);
            if (map.size === 0) return null;
            return { ...c, map };
          }),
        ),
      ]);

      const foSymbols = new Set<string>();
      for (const r of oiSpurtsRows) {
        const s = String(r.symbol || '').trim().toUpperCase();
        if (s) foSymbols.add(s);
      }
      // Preserve previously known F&O universe if live OI spurts transiently fails
      if (foSymbols.size === 0 && this.deliveryArchiveCache?.data.foSymbols.size) {
        for (const s of this.deliveryArchiveCache.data.foSymbols) {
          foSymbols.add(s);
        }
      }

      const validDays = parsedFiles.filter((x): x is NonNullable<typeof x> => x !== null).slice(0, 6);
      if (validDays.length === 0) {
        return null;
      }

      const latestDay = validDays[0];
      const latestMap = latestDay.map;
      const baselineDaysList = validDays.slice(1);
      const baselineMaps = baselineDaysList.map((d) => d.map);
      const oldestBaselineMap = baselineMaps.length > 0 ? baselineMaps[baselineMaps.length - 1] : null;

      const latestBySymbol = new Map<
        string,
        {
          symbol: string;
          closePrice: number;
          prevClose: number;
          priceChg1dPct: number;
          priceChg5dPct: number;
          delivPct: number;
          avg5dDelivPct: number;
          tradedQty: number;
          delivQty: number;
          volRatio: number;
          turnoverCr: number;
          delivValueCr: number;
        }
      >();

      for (const [sym, cur] of latestMap.entries()) {
        let sumDeliv = 0;
        let sumQty = 0;
        let baseCount = 0;
        for (const bm of baselineMaps) {
          const prev = bm.get(sym);
          if (prev) {
            sumDeliv += prev.delivPct;
            sumQty += prev.qty;
            baseCount += 1;
          }
        }
        const avg5dDelivPct = baseCount > 0 ? sumDeliv / baseCount : cur.delivPct;
        const avg5dQty = baseCount > 0 ? sumQty / baseCount : cur.qty;
        const volRatio = avg5dQty > 0 ? cur.qty / avg5dQty : 1;
        const priceChg1dPct = cur.prevClose > 0 ? ((cur.close - cur.prevClose) / cur.prevClose) * 100 : 0;
        const oldestRow = oldestBaselineMap?.get(sym);
        const priceChg5dPct =
          oldestRow && oldestRow.close > 0 ? ((cur.close - oldestRow.close) / oldestRow.close) * 100 : priceChg1dPct;
        const delivValueCr = (cur.delivQty * cur.close) / 1e7;

        latestBySymbol.set(sym, {
          symbol: sym,
          closePrice: Number(cur.close.toFixed(2)),
          prevClose: Number(cur.prevClose.toFixed(2)),
          priceChg1dPct: Number(priceChg1dPct.toFixed(2)),
          priceChg5dPct: Number(priceChg5dPct.toFixed(2)),
          delivPct: Number(cur.delivPct.toFixed(2)),
          avg5dDelivPct: Number(avg5dDelivPct.toFixed(2)),
          tradedQty: Math.round(cur.qty),
          delivQty: Math.round(cur.delivQty),
          volRatio: Number(volRatio.toFixed(2)),
          turnoverCr: Number(cur.turnoverCr.toFixed(2)),
          delivValueCr: Number(delivValueCr.toFixed(2)),
        });
      }

      const data = {
        tradeDate: latestDay.isoDate,
        baseDate: baselineDaysList.length > 0 ? baselineDaysList[baselineDaysList.length - 1].isoDate : null,
        baselineDays: baselineDaysList.length,
        foSymbols,
        latestBySymbol,
      };
      // Only cache valid archives with real parsed symbols (and avoid freezing an empty F&O set)
      if (latestBySymbol.size > 0 && foSymbols.size > 0) {
        this.deliveryArchiveCache = { data, fetchedAtMs: Date.now() };
      }
      return data;
    });
  }

  public async getDeliveryScan(params: {
    universe?: string;
    minDelivPct?: number;
    minVolRatio?: number;
    signalFilter?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    const universe = String(params.universe || 'FO').toUpperCase();
    const minDelivPct = Math.max(0, Math.min(100, num(params.minDelivPct, 50)));
    const minVolRatio = Math.max(0, num(params.minVolRatio, 0));
    const signalFilter = String(params.signalFilter || 'ALL').toUpperCase();

    try {
      const archive = await this.loadDeliveryArchiveCached(Boolean(params.refresh));
      if (!archive || archive.latestBySymbol.size === 0) {
        return {
          universe,
          minDelivPct,
          minVolRatio,
          signalFilter,
          tradeDate: null,
          baselineDays: 0,
          summary: {
            scannedCount: 0,
            matchedCount: 0,
            strongAccumulationCount: 0,
            highDeliveryCount: 0,
            distributionCount: 0,
            avgDelivPct: 0,
          },
          items: [],
          dataProvenance: 'UNAVAILABLE',
          updatedAtMs: Date.now(),
          statusReason: 'NSE EOD Delivery CSV archive temporarily unavailable.',
        };
      }

      let scannedCount = 0;
      const matched: Array<Record<string, unknown>> = [];
      for (const row of archive.latestBySymbol.values()) {
        const isFo = archive.foSymbols.has(row.symbol);
        if (universe === 'FO' && !isFo) continue;
        if (universe !== 'FO' && row.turnoverCr < 5) continue;
        scannedCount += 1;

        const delivDeltaPct = Number((row.delivPct - row.avg5dDelivPct).toFixed(2));
        let signal: 'STRONG_ACCUMULATION' | 'HIGH_DELIVERY' | 'DISTRIBUTION' | 'NORMAL' = 'NORMAL';
        if (row.delivPct >= 55 && row.volRatio >= 1.25 && row.priceChg1dPct >= 0) {
          signal = 'STRONG_ACCUMULATION';
        } else if (row.delivPct >= 50 && row.volRatio >= 1.15 && row.priceChg1dPct <= -0.75) {
          signal = 'DISTRIBUTION';
        } else if (row.delivPct >= 60) {
          signal = 'HIGH_DELIVERY';
        }

        if (row.delivPct < minDelivPct) continue;
        if (minVolRatio > 0 && row.volRatio < minVolRatio) continue;
        if (signalFilter !== 'ALL' && signal !== signalFilter) continue;

        const accumulationScore = Math.min(
          99,
          Math.round(row.delivPct * 0.65 + Math.min(row.volRatio, 4) * 12 + Math.max(0, delivDeltaPct) * 0.8),
        );

        matched.push({
          symbol: row.symbol,
          isFo,
          closePrice: row.closePrice,
          priceChgPct: row.priceChg1dPct,
          delivPct: row.delivPct,
          avg5dDelivPct: row.avg5dDelivPct,
          delivDeltaPct,
          tradedQty: row.tradedQty,
          delivQty: row.delivQty,
          volRatio: row.volRatio,
          delivValueCr: row.delivValueCr,
          turnoverCr: row.turnoverCr,
          signal,
          accumulationScore,
        });
      }

      matched.sort(
        (a, b) =>
          Number(b.accumulationScore) - Number(a.accumulationScore) ||
          Number(b.delivValueCr) - Number(a.delivValueCr),
      );
      const topItems = matched.slice(0, 100);
      const strongAccumulationCount = matched.filter((r) => r.signal === 'STRONG_ACCUMULATION').length;
      const highDeliveryCount = matched.filter((r) => r.signal === 'HIGH_DELIVERY').length;
      const distributionCount = matched.filter((r) => r.signal === 'DISTRIBUTION').length;
      const avgDelivPct =
        matched.length > 0
          ? Number((matched.reduce((s, r) => s + Number(r.delivPct), 0) / matched.length).toFixed(2))
          : 0;

      return {
        universe,
        minDelivPct,
        minVolRatio,
        signalFilter,
        tradeDate: archive.tradeDate,
        baselineDays: archive.baselineDays,
        summary: {
          scannedCount,
          matchedCount: matched.length,
          strongAccumulationCount,
          highDeliveryCount,
          distributionCount,
          avgDelivPct,
        },
        items: topItems,
        dataProvenance: 'EXCHANGE_REAL',
        updatedAtMs: Date.now(),
        statusReason: null,
      };
    } catch (err) {
      return {
        universe,
        minDelivPct,
        minVolRatio,
        signalFilter,
        tradeDate: null,
        baselineDays: 0,
        summary: {
          scannedCount: 0,
          matchedCount: 0,
          strongAccumulationCount: 0,
          highDeliveryCount: 0,
          distributionCount: 0,
          avgDelivPct: 0,
        },
        items: [],
        dataProvenance: 'UNAVAILABLE',
        updatedAtMs: Date.now(),
        statusReason: `NSE Delivery scan unavailable (${err instanceof Error ? err.message : 'network error'}).`,
      };
    }
  }

  public async getFoBuildupScan(params: {
    horizon?: string;
    bucketFilter?: string;
    scope?: string;
    refresh?: boolean;
  }): Promise<Record<string, unknown>> {
    const horizon = String(params.horizon || '1D').toUpperCase() === '5D' ? '5D' : '1D';
    const bucketFilter = String(params.bucketFilter || 'ALL').toUpperCase();
    const scope = String(params.scope || 'ALL').toUpperCase();

    try {
      const [raw, archive, allIndices] = await Promise.all([
        this.fetchOiSpurtsCached(Boolean(params.refresh)),
        this.loadDeliveryArchiveCached(Boolean(params.refresh)).catch(() => null),
        this.fetchAllIndicesCached(Boolean(params.refresh)).catch(() => [] as Array<Record<string, unknown>>),
      ]);

      const indexPctMap = new Map<string, { pct1d: number; pct5d: number }>();
      const idxNameToSym: Record<string, string> = {
        'NIFTY 50': 'NIFTY',
        'NIFTY BANK': 'BANKNIFTY',
        'NIFTY FINANCIAL SERVICES': 'FINNIFTY',
        'NIFTY MIDCAP SELECT': 'MIDCPNIFTY',
        'NIFTY NEXT 50': 'NIFTYNXT50',
      };
      for (const row of allIndices) {
        const idxName = String(row.index || row.indexSymbol || '').trim().toUpperCase();
        const mapped = idxNameToSym[idxName];
        if (mapped) {
          const pct1d = num(row.percentChange);
          const pct30d = num(row.perChange30d, pct1d * 3);
          indexPctMap.set(mapped, { pct1d, pct5d: Number((pct30d * 0.25 + pct1d * 0.5).toFixed(2)) });
        }
      }

      const indexSet = new Set(['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50']);
      const allItems: Array<Record<string, unknown>> = [];

      for (const r of raw) {
        const sym = String(r.symbol || '').trim().toUpperCase();
        if (!sym) continue;
        const isIdx = indexSet.has(sym);
        const instrumentType: 'INDEX' | 'STOCK' = isIdx ? 'INDEX' : 'STOCK';
        if (scope === 'STOCKS' && isIdx) continue;
        if (scope === 'INDICES' && !isIdx) continue;

        const spotPrice = num(r.underlyingValue);
        const totalFutOi = Math.round(num(r.latestOI));
        const futOiChg = Math.round(num(r.changeInOI));
        const oiChgPct = Number(num(r.avgInOI).toFixed(2));
        const futTurnoverCr = Number((num(r.futValue) / 1e7).toFixed(2));
        const eqRow = archive?.latestBySymbol.get(sym);
        const idxPct = indexPctMap.get(sym);
        const priceChgPct =
          horizon === '5D'
            ? eqRow?.priceChg5dPct ?? idxPct?.pct5d ?? 0
            : eqRow?.priceChg1dPct ?? idxPct?.pct1d ?? 0;

        let buildupType: 'LONG_BUILDUP' | 'SHORT_COVERING' | 'SHORT_BUILDUP' | 'LONG_UNWINDING';
        if (priceChgPct >= 0 && oiChgPct >= 0) buildupType = 'LONG_BUILDUP';
        else if (priceChgPct >= 0 && oiChgPct < 0) buildupType = 'SHORT_COVERING';
        else if (priceChgPct < 0 && oiChgPct >= 0) buildupType = 'SHORT_BUILDUP';
        else buildupType = 'LONG_UNWINDING';

        const convictionScore = Math.min(
          99,
          Math.round(Math.abs(oiChgPct) * 2.2 + Math.abs(priceChgPct) * 8 + Math.min(20, futTurnoverCr / 50)),
        );
        // NSE OI Spurts summary does not include Put/Call split OI — return 0 so UI renders '--' honestly
        const pcrOi = 0;

        allItems.push({
          symbol: sym,
          instrumentType,
          spotPrice: Number((spotPrice > 0 ? spotPrice : eqRow?.closePrice ?? 0).toFixed(2)),
          futClose: Number((spotPrice > 0 ? spotPrice : eqRow?.closePrice ?? 0).toFixed(2)),
          priceChgPct: Number(priceChgPct.toFixed(2)),
          totalFutOi,
          futOiChg,
          oiChgPct,
          futTurnoverCr,
          pcrOi,
          buildupType,
          convictionScore,
          liveOiSpurtPct: oiChgPct,
        });
      }

      const longBuildupCount = allItems.filter((i) => i.buildupType === 'LONG_BUILDUP').length;
      const shortCoveringCount = allItems.filter((i) => i.buildupType === 'SHORT_COVERING').length;
      const shortBuildupCount = allItems.filter((i) => i.buildupType === 'SHORT_BUILDUP').length;
      const longUnwindingCount = allItems.filter((i) => i.buildupType === 'LONG_UNWINDING').length;

      const filtered =
        bucketFilter === 'ALL'
          ? allItems
          : allItems.filter((i) => i.buildupType === bucketFilter);
      filtered.sort(
        (a, b) =>
          Number(b.convictionScore) - Number(a.convictionScore) ||
          Math.abs(Number(b.oiChgPct)) - Math.abs(Number(a.oiChgPct)),
      );

      return {
        horizon,
        bucketFilter,
        scope,
        tradeDate: archive?.tradeDate ?? formatLocalIsoDate(Date.now()),
        baseDate: horizon === '5D' ? archive?.baseDate ?? null : null,
        summary: {
          totalCount: allItems.length,
          longBuildupCount,
          shortCoveringCount,
          shortBuildupCount,
          longUnwindingCount,
        },
        items: filtered.slice(0, 120),
        dataProvenance: allItems.length > 0 ? 'EXCHANGE_REAL' : 'UNAVAILABLE',
        updatedAtMs: Date.now(),
        statusReason: allItems.length > 0 ? null : 'NSE F&O Buildup data temporarily unavailable.',
      };
    } catch (err) {
      return {
        horizon,
        bucketFilter,
        scope,
        tradeDate: null,
        baseDate: null,
        summary: {
          totalCount: 0,
          longBuildupCount: 0,
          shortCoveringCount: 0,
          shortBuildupCount: 0,
          longUnwindingCount: 0,
        },
        items: [],
        dataProvenance: 'UNAVAILABLE',
        updatedAtMs: Date.now(),
        statusReason: `NSE F&O Buildup unavailable (${err instanceof Error ? err.message : 'network error'}).`,
      };
    }
  }
}
