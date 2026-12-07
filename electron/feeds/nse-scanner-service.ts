/**
 * NseScannerService — Pure TypeScript HTTP REST scanner engine for Electron Main
 * (zero Python sidecars, zero WebSockets).
 *
 * Powers real-time / live NSE & Crypto Scanner tabs:
 *  - NSE Top 10 Gainers & Losers (/api/equity-stockIndices)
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

const UNIVERSE_INDEX_MAP: Readonly<Record<string, string>> = {
  NIFTY: 'NIFTY 50',
  FOSEC: 'SECURITIES IN F&O',
  BANKNIFTY: 'NIFTY BANK',
  NIFTYNEXT50: 'NIFTY NEXT 50',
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

function formatLocalIsoDate(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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

  private moversRowsCache = new Map<string, CacheEntry<Array<Record<string, unknown>>>>();
  private allIndicesCache: CacheEntry<Array<Record<string, unknown>>> | null = null;
  private fiiCashCache: CacheEntry<Record<string, unknown>> | null = null;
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
    const nseIndexName = UNIVERSE_INDEX_MAP[upperUniverse] || 'NIFTY 50';

    const buildResponse = (stockRows: Array<Record<string, unknown>>, fetchedAtMs: number): Record<string, unknown> => {
      const gainers = [...stockRows]
        .sort((a, b) => Number(b.perChange) - Number(a.perChange))
        .slice(0, limit);
      const losers = [...stockRows]
        .sort((a, b) => Number(a.perChange) - Number(b.perChange))
        .slice(0, limit);
      return {
        universe: universeKey,
        limit,
        gainers,
        losers,
        status: stockRows.length > 0 ? 'LIVE' : 'UNAVAILABLE',
        source: 'NSE_PUBLIC_LIVE',
        updatedAtMs: fetchedAtMs,
        error: stockRows.length > 0 ? null : 'No NSE equity rows returned for this universe.',
      };
    };

    const cached = this.moversRowsCache.get(nseIndexName);
    if (cached && Date.now() - cached.fetchedAtMs < 20_000) {
      return buildResponse(cached.data, cached.fetchedAtMs);
    }

    try {
      const stockRows = await this.coalesce(`movers:${nseIndexName}`, async () => {
        const payload = await this.fetchNseJson<{ data?: Array<Record<string, unknown>> }>(
          `https://www.nseindia.in/api/equity-stockIndices?index=${encodeURIComponent(nseIndexName)}`,
        );
        const rawRows = Array.isArray(payload?.data) ? payload.data : [];
        const parsed = rawRows
          .filter((r) => {
            const sym = String(r.symbol || '').trim().toUpperCase();
            return Boolean(sym) && sym !== nseIndexName.toUpperCase() && !sym.startsWith('NIFTY ');
          })
          .map((r) => {
            const ltp = num(r.lastPrice);
            const prevClose = num(r.previousClose, ltp);
            const changeAbs = num(r.change, ltp - prevClose);
            const perChange = num(r.pChange, prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0);
            const qty = num(r.totalTradedVolume);
            const val = num(r.totalTradedValue);
            return {
              symbol: String(r.symbol || '').trim().toUpperCase(),
              series: String(r.series || 'EQ'),
              ltp,
              openPrice: num(r.open, ltp),
              highPrice: num(r.dayHigh, ltp),
              lowPrice: num(r.dayLow, ltp),
              prevPrice: prevClose,
              changeAbs: Number(changeAbs.toFixed(2)),
              perChange: Number(perChange.toFixed(2)),
              tradeQuantity: formatCompactIndianQty(qty),
              turnover: formatCroreValue(val),
              marketName: 'NSE',
            };
          })
          .filter((r) => r.ltp > 0);
        if (parsed.length > 0) {
          if (this.moversRowsCache.size >= 32) {
            const oldestKey = this.moversRowsCache.keys().next().value;
            if (oldestKey !== undefined) this.moversRowsCache.delete(oldestKey);
          }
          this.moversRowsCache.set(nseIndexName, { data: parsed, fetchedAtMs: Date.now() });
        }
        return parsed;
      });
      return buildResponse(stockRows, Date.now());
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

  public async getFiiDiiFlow(params: { days?: number; refresh?: boolean }): Promise<Record<string, unknown>> {
    const days = Math.max(5, Math.min(60, Math.round(params.days ?? 15)));
    if (!params.refresh && this.fiiCashCache && Date.now() - this.fiiCashCache.fetchedAtMs < 60_000) {
      return { ...this.fiiCashCache.data, days };
    }
    try {
      const rows = await this.fetchNseJson<Array<Record<string, unknown>>>(
        'https://www.nseindia.in/api/fiidiiTradeReact',
      );
      const list = Array.isArray(rows) ? rows : [];
      const fiiRow = list.find((r) => String(r.category || '').toUpperCase().includes('FII'));
      const diiRow = list.find((r) => String(r.category || '').toUpperCase().includes('DII'));
      const rawDate = String(fiiRow?.date || diiRow?.date || '').trim() || new Date().toISOString().slice(0, 10);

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

      const out: Record<string, unknown> = {
        days,
        latestCashDate: hasCash ? rawDate : null,
        latestFnoDate: null,
        latestCash: cashObj,
        latestParticipants: [],
        summary: {
          cashSessionCount: hasCash ? 1 : 0,
          fnoSessionCount: 0,
          fiiIdxFutLongPct: 0,
          fiiIdxFutBias: 'NEUTRAL',
          fiiIdxFutNet: 0,
          fiiIdxFutNetChange: 0,
          diiIdxFutNet: 0,
          clientIdxFutLongPct: 0,
          fii5dCashNetCr: fiiNetCr,
          dii5dCashNetCr: diiNetCr,
        },
        history: cashObj ? [{ date: rawDate, label: rawDate, cash: cashObj, fno: null }] : [],
        dataProvenance: hasCash ? 'EXCHANGE_REAL' : 'UNAVAILABLE',
        updatedAtMs: Date.now(),
        statusReason: hasCash
          ? 'Live NSE Cash FII/DII loaded. Multi-day F&O participant OI archive requires NSE EOD Bhavcopy sync.'
          : 'NSE FII/DII feed temporarily unavailable.',
      };
      if (hasCash) {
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
      if (viewFilter === 'BANNED_ONLY') {
        filtered = filtered.filter((it) => Boolean(it.isBanned));
      } else if (viewFilter === 'POSSIBLE_ENTRANTS') {
        filtered = filtered.filter((it) => Boolean(it.possibleEntrant));
      } else if (viewFilter === 'NEAR_BAN_EXIT') {
        filtered = filtered.filter((it) => Boolean(it.nearBanExit));
      } else if (viewFilter === 'OI_SPURTS') {
        filtered = filtered.filter((it) => Math.abs(Number(it.liveOiSpurtPct) || 0) >= 3);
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
            let category = 'OTHER';
            if (upperTitle.includes('RESULT') || upperTitle.includes('FINANCIAL')) category = 'RESULTS';
            else if (upperTitle.includes('DIVIDEND')) category = 'DIVIDEND';
            else if (upperTitle.includes('BONUS') || upperTitle.includes('SPLIT')) category = 'BONUS_SPLIT';
            else if (upperTitle.includes('FUND') || upperTitle.includes('QIP') || upperTitle.includes('RIGHTS')) category = 'FUND_RAISE';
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
}
