/**
 * LiveQuotesService — Pure TypeScript HTTP REST real-time batch quote engine
 * running in Electron Main (bypasses renderer CSP, zero Python sidecars, zero WebSockets).
 *
 * Supplies sub-2s real-time quotes with genuine daily / 24h % change for:
 *  - Crypto: BTCUSDT, ETHUSDT (Binance Vision / Binance REST 24hr ticker)
 *  - Forex:  EURUSD (Swissquote zero-delay BBO + Yahoo daily prevClose reference)
 *  - NSE:    NIFTY50, BANKNIFTY, INDIAVIX (FYERS v3 Quotes -> NSE allIndices -> Yahoo Finance v8)
 */

export interface LiveQuotesFyersCredentials {
  appId: string;
  accessToken: string;
  fyersId?: string;
  secretKey?: string;
}

export type LiveQuotesFyersCredentialsProvider = () => LiveQuotesFyersCredentials | null;

export interface LiveBannerQuoteItem {
  key: string;
  instrumentId: string;
  symbol: string;
  lastPrice: number;
  changeAbs: number;
  changePercent: number;
  volume: number;
  source: string;
  updatedAtMs: number;
}

export interface LiveQuotesServiceOptions {
  getFyersCredentials?: LiveQuotesFyersCredentialsProvider;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 4500;
const CRYPTO_TTL_MS = 1500;
const FOREX_TTL_MS = 1500;
const FOREX_PREV_CLOSE_TTL_MS = 10 * 60_000;
const NSE_FYERS_TTL_MS = 1500;
const NSE_PUBLIC_TTL_MS = 2500;
const YAHOO_FALLBACK_TTL_MS = 3500;

const NSE_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.nseindia.in/option-chain',
};

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface CacheSlot<T> {
  data: T;
  fetchedAtMs: number;
}

function normalizeQuoteKey(raw: string): string {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^BINANCE[_:]SPOT:/, '')
    .replace(/^EXNESS:FOREX:/, '')
    .replace(/^FYERS:INDEX:/, '')
    .replace(/^NSE:/, '')
    .replace(/-INDEX$/, '')
    .replace(/\s+/g, '');

  if (clean === 'NIFTY' || clean === 'NIFTY50') return 'NIFTY50';
  if (clean === 'BANKNIFTY' || clean === 'NIFTYBANK') return 'BANKNIFTY';
  if (clean === 'INDIAVIX' || clean === 'VIX') return 'INDIAVIX';
  if (clean === 'BTCUSD' || clean === 'BTCUSDT' || clean === 'BTC') return 'BTCUSDT';
  if (clean === 'ETHUSD' || clean === 'ETHUSDT' || clean === 'ETH') return 'ETHUSDT';
  if (clean === 'EURUSD' || clean === 'EUR/USD') return 'EURUSD';
  return clean;
}

export class LiveQuotesService {
  private readonly getFyersCredentials?: LiveQuotesFyersCredentialsProvider;
  private readonly timeoutMs: number;

  private cryptoCache: CacheSlot<Record<string, LiveBannerQuoteItem>> | null = null;
  private cryptoInFlight: Promise<Record<string, LiveBannerQuoteItem>> | null = null;

  private forexCache: CacheSlot<LiveBannerQuoteItem> | null = null;
  private forexInFlight: Promise<LiveBannerQuoteItem | null> | null = null;
  private eurusdPrevCloseCache: CacheSlot<number> | null = null;

  private nseCache: CacheSlot<Record<string, LiveBannerQuoteItem>> | null = null;
  private nseInFlight: Promise<Record<string, LiveBannerQuoteItem>> | null = null;

  private nseCookieHeader = '';
  private nseCookieFetchedAtMs = 0;
  private preferredCryptoUrl: string | null = null;

  constructor(options?: LiveQuotesServiceOptions) {
    this.getFyersCredentials = options?.getFyersCredentials;
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  public async getBatchQuotes(rawKeys?: string[]): Promise<Record<string, LiveBannerQuoteItem>> {
    const requestedKeys =
      Array.isArray(rawKeys) && rawKeys.length > 0
        ? Array.from(new Set(rawKeys.map(normalizeQuoteKey).filter(Boolean)))
        : ['NIFTY50', 'BANKNIFTY', 'INDIAVIX', 'BTCUSDT', 'ETHUSDT', 'EURUSD'];

    const needCrypto = requestedKeys.some((k) => k === 'BTCUSDT' || k === 'ETHUSDT');
    const needForex = requestedKeys.includes('EURUSD');
    const needNse = requestedKeys.some((k) => k === 'NIFTY50' || k === 'BANKNIFTY' || k === 'INDIAVIX');

    const [cryptoMap, forexItem, nseMap] = await Promise.all([
      needCrypto ? this.fetchCryptoQuotes() : Promise.resolve({} as Record<string, LiveBannerQuoteItem>),
      needForex ? this.fetchEurUsdQuote() : Promise.resolve(null),
      needNse ? this.fetchNseIndicesQuotes() : Promise.resolve({} as Record<string, LiveBannerQuoteItem>),
    ]);

    const merged: Record<string, LiveBannerQuoteItem> = {
      ...nseMap,
      ...cryptoMap,
    };
    if (forexItem) {
      merged.EURUSD = forexItem;
    }

    const result: Record<string, LiveBannerQuoteItem> = {};
    for (const k of requestedKeys) {
      if (merged[k]) {
        result[k] = merged[k];
      }
    }
    return result;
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
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchCryptoQuotes(): Promise<Record<string, LiveBannerQuoteItem>> {
    const nowMs = Date.now();
    if (this.cryptoCache && nowMs - this.cryptoCache.fetchedAtMs < CRYPTO_TTL_MS) {
      return this.cryptoCache.data;
    }
    if (this.cryptoInFlight) return this.cryptoInFlight;

    this.cryptoInFlight = (async () => {
      const baseUrls = [
        'https://data-api.binance.vision/api/v3/ticker/24hr?symbols=%5B%22BTCUSDT%22%2C%22ETHUSDT%22%5D',
        'https://api.binance.com/api/v3/ticker/24hr?symbols=%5B%22BTCUSDT%22%2C%22ETHUSDT%22%5D',
      ];
      const urls =
        this.preferredCryptoUrl && baseUrls.includes(this.preferredCryptoUrl)
          ? [this.preferredCryptoUrl, ...baseUrls.filter((u) => u !== this.preferredCryptoUrl)]
          : baseUrls;
      for (const url of urls) {
        try {
          const rows = await this.fetchJson<
            Array<{
              symbol?: string;
              lastPrice?: string;
              priceChange?: string;
              priceChangePercent?: string;
              volume?: string;
              closeTime?: number;
            }>
          >(url);
          if (!Array.isArray(rows) || rows.length === 0) continue;
          const out: Record<string, LiveBannerQuoteItem> = {};
          const ts = Date.now();
          for (const r of rows) {
            const sym = String(r.symbol || '').toUpperCase();
            if (sym !== 'BTCUSDT' && sym !== 'ETHUSDT') continue;
            const lastPrice = Number(r.lastPrice);
            if (!Number.isFinite(lastPrice) || lastPrice <= 0) continue;
            out[sym] = {
              key: sym,
              instrumentId: `BINANCE_SPOT:${sym}`,
              symbol: sym,
              lastPrice,
              changeAbs: Number(r.priceChange) || 0,
              changePercent: Number(r.priceChangePercent) || 0,
              volume: Number(r.volume) || 0,
              source: 'BINANCE_24HR_REST',
              updatedAtMs: ts,
            };
          }
          if (Object.keys(out).length > 0) {
            this.preferredCryptoUrl = url;
            this.cryptoCache = { data: out, fetchedAtMs: ts };
            return out;
          }
        } catch {
          // Try next endpoint
        }
      }
      return this.cryptoCache?.data ?? {};
    })().finally(() => {
      this.cryptoInFlight = null;
    });

    return this.cryptoInFlight;
  }

  private async getEurUsdPrevClose(): Promise<number | null> {
    const nowMs = Date.now();
    if (this.eurusdPrevCloseCache && nowMs - this.eurusdPrevCloseCache.fetchedAtMs < FOREX_PREV_CLOSE_TTL_MS) {
      return this.eurusdPrevCloseCache.data;
    }
    try {
      const payload = await this.fetchJson<{
        chart?: {
          result?: Array<{
            meta?: { chartPreviousClose?: number; previousClose?: number; regularMarketPrice?: number };
          }>;
        };
      }>('https://query1.finance.yahoo.com/v8/finance/chart/EURUSD=X?range=5d&interval=1d');
      const meta = payload?.chart?.result?.[0]?.meta;
      const prev =
        typeof meta?.previousClose === 'number' && Number.isFinite(meta.previousClose) && meta.previousClose > 0
          ? meta.previousClose
          : typeof meta?.chartPreviousClose === 'number' &&
              Number.isFinite(meta.chartPreviousClose) &&
              meta.chartPreviousClose > 0
            ? meta.chartPreviousClose
            : null;
      if (prev !== null) {
        this.eurusdPrevCloseCache = { data: prev, fetchedAtMs: nowMs };
        return prev;
      }
    } catch {
      // Non-fatal
    }
    return this.eurusdPrevCloseCache?.data ?? null;
  }

  private async fetchEurUsdQuote(): Promise<LiveBannerQuoteItem | null> {
    const nowMs = Date.now();
    if (this.forexCache && nowMs - this.forexCache.fetchedAtMs < FOREX_TTL_MS) {
      return this.forexCache.data;
    }
    if (this.forexInFlight) return this.forexInFlight;

    this.forexInFlight = (async () => {
      const prevClosePromise = this.getEurUsdPrevClose();

      // Tier 1: Swissquote zero-delay live FX BBO
      try {
        const rows = await this.fetchJson<
          Array<{
            spreadProfilePrices?: Array<{ bid?: number; ask?: number }>;
            ts?: number;
          }>
        >('https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/EUR/USD');
        if (Array.isArray(rows) && rows.length > 0) {
          let bid = 0;
          let ask = 0;
          for (const entry of rows) {
            const tier = entry.spreadProfilePrices?.[0];
            if (tier && typeof tier.bid === 'number' && typeof tier.ask === 'number' && tier.bid > 0 && tier.ask > 0) {
              bid = tier.bid;
              ask = tier.ask;
              break;
            }
          }
          if (bid > 0 && ask > 0) {
            const mid = Number(((bid + ask) / 2).toFixed(5));
            const prevClose = await prevClosePromise;
            const ref = prevClose && prevClose > 0 ? prevClose : mid;
            const changeAbs = mid - ref;
            const changePercent = ref > 0 ? (changeAbs / ref) * 100 : 0;
            const item: LiveBannerQuoteItem = {
              key: 'EURUSD',
              instrumentId: 'EXNESS:FOREX:EURUSD',
              symbol: 'EURUSD',
              lastPrice: mid,
              changeAbs,
              changePercent,
              volume: 0,
              source: 'SWISSQUOTE_BBO_LIVE',
              updatedAtMs: Date.now(),
            };
            this.forexCache = { data: item, fetchedAtMs: item.updatedAtMs };
            return item;
          }
        }
      } catch {
        // Fallback to Yahoo
      }

      // Tier 2: Yahoo Finance live EURUSD=X meta
      try {
        const payload = await this.fetchJson<{
          chart?: {
            result?: Array<{
              meta?: { regularMarketPrice?: number; chartPreviousClose?: number; previousClose?: number };
            }>;
          };
        }>('https://query1.finance.yahoo.com/v8/finance/chart/EURUSD=X?range=1d&interval=1m');
        const meta = payload?.chart?.result?.[0]?.meta;
        const lp = meta?.regularMarketPrice;
        if (typeof lp === 'number' && Number.isFinite(lp) && lp > 0) {
          const prev = meta?.previousClose ?? meta?.chartPreviousClose ?? lp;
          const changeAbs = lp - prev;
          const changePercent = prev > 0 ? (changeAbs / prev) * 100 : 0;
          const item: LiveBannerQuoteItem = {
            key: 'EURUSD',
            instrumentId: 'EXNESS:FOREX:EURUSD',
            symbol: 'EURUSD',
            lastPrice: Number(lp.toFixed(5)),
            changeAbs,
            changePercent,
            volume: 0,
            source: 'YAHOO_FX_REST',
            updatedAtMs: Date.now(),
          };
          this.forexCache = { data: item, fetchedAtMs: item.updatedAtMs };
          return item;
        }
      } catch {
        // Fallback to stale cache
      }

      return this.forexCache?.data ?? null;
    })().finally(() => {
      this.forexInFlight = null;
    });

    return this.forexInFlight;
  }

  private async ensureNseCookie(forceRefresh = false): Promise<string> {
    const nowMs = Date.now();
    if (!forceRefresh && this.nseCookieHeader && nowMs - this.nseCookieFetchedAtMs < 180_000) {
      return this.nseCookieHeader;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch('https://www.nseindia.in/option-chain', {
        method: 'GET',
        headers: {
          'User-Agent': NSE_HEADERS['User-Agent'],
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
      }
    } catch {
      // Keep existing cookie if any
    } finally {
      clearTimeout(timer);
    }
    return this.nseCookieHeader;
  }

  private async fetchNseViaFyers(): Promise<Record<string, LiveBannerQuoteItem>> {
    const creds = this.getFyersCredentials?.();
    if (!creds?.appId || !creds?.accessToken) return {};
    const authHeader = creds.accessToken.includes(':')
      ? creds.accessToken
      : `${creds.appId}:${creds.accessToken}`;
    const url =
      'https://api-t1.fyers.in/data/quotes?symbols=NSE:NIFTY50-INDEX,NSE:NIFTYBANK-INDEX,NSE:INDIAVIX-INDEX';
    const payload = await this.fetchJson<{
      s?: string;
      d?: Array<{
        n?: string;
        v?: { lp?: number; ch?: number; chp?: number; volume?: number };
      }>;
    }>(url, { Authorization: authHeader });

    if (!payload || payload.s !== 'ok' || !Array.isArray(payload.d)) return {};
    const out: Record<string, LiveBannerQuoteItem> = {};
    const ts = Date.now();
    for (const row of payload.d) {
      const n = String(row.n || '').toUpperCase();
      const v = row.v;
      if (!v || typeof v.lp !== 'number' || !Number.isFinite(v.lp) || v.lp <= 0) continue;
      if (n.includes('NIFTY50')) {
        out.NIFTY50 = {
          key: 'NIFTY50',
          instrumentId: 'FYERS:INDEX:NIFTY50',
          symbol: 'NIFTY 50',
          lastPrice: v.lp,
          changeAbs: Number(v.ch) || 0,
          changePercent: Number(v.chp) || 0,
          volume: Number(v.volume) || 0,
          source: 'FYERS_V3_QUOTES',
          updatedAtMs: ts,
        };
      } else if (n.includes('NIFTYBANK')) {
        out.BANKNIFTY = {
          key: 'BANKNIFTY',
          instrumentId: 'FYERS:INDEX:BANKNIFTY',
          symbol: 'BANKNIFTY',
          lastPrice: v.lp,
          changeAbs: Number(v.ch) || 0,
          changePercent: Number(v.chp) || 0,
          volume: Number(v.volume) || 0,
          source: 'FYERS_V3_QUOTES',
          updatedAtMs: ts,
        };
      } else if (n.includes('INDIAVIX')) {
        out.INDIAVIX = {
          key: 'INDIAVIX',
          instrumentId: 'FYERS:INDEX:INDIAVIX',
          symbol: 'INDIAVIX',
          lastPrice: v.lp,
          changeAbs: Number(v.ch) || 0,
          changePercent: Number(v.chp) || 0,
          volume: 0,
          source: 'FYERS_V3_QUOTES',
          updatedAtMs: ts,
        };
      }
    }
    return out;
  }

  private async fetchNseViaPublicAllIndices(): Promise<Record<string, LiveBannerQuoteItem>> {
    const cookie = await this.ensureNseCookie(false);
    const attempt = async (hdrCookie: string) =>
      this.fetchJson<{
        data?: Array<{
          index?: string;
          indexSymbol?: string;
          last?: number;
          variation?: number;
          percentChange?: number;
        }>;
      }>('https://www.nseindia.in/api/allIndices', {
        ...NSE_HEADERS,
        ...(hdrCookie ? { Cookie: hdrCookie } : {}),
      });

    let payload;
    try {
      payload = await attempt(cookie);
    } catch {
      const freshCookie = await this.ensureNseCookie(true);
      payload = await attempt(freshCookie);
    }

    const rows = payload?.data;
    if (!Array.isArray(rows) || rows.length === 0) return {};

    const out: Record<string, LiveBannerQuoteItem> = {};
    const ts = Date.now();
    for (const row of rows) {
      const name = String(row.index || row.indexSymbol || '')
        .trim()
        .toUpperCase();
      const lp = Number(row.last);
      if (!Number.isFinite(lp) || lp <= 0) continue;
      const ch = Number(row.variation) || 0;
      const chp = Number(row.percentChange) || 0;

      if (name === 'NIFTY 50') {
        out.NIFTY50 = {
          key: 'NIFTY50',
          instrumentId: 'FYERS:INDEX:NIFTY50',
          symbol: 'NIFTY 50',
          lastPrice: lp,
          changeAbs: ch,
          changePercent: chp,
          volume: 0,
          source: 'NSE_ALL_INDICES_LIVE',
          updatedAtMs: ts,
        };
      } else if (name === 'NIFTY BANK') {
        out.BANKNIFTY = {
          key: 'BANKNIFTY',
          instrumentId: 'FYERS:INDEX:BANKNIFTY',
          symbol: 'BANKNIFTY',
          lastPrice: lp,
          changeAbs: ch,
          changePercent: chp,
          volume: 0,
          source: 'NSE_ALL_INDICES_LIVE',
          updatedAtMs: ts,
        };
      } else if (name === 'INDIA VIX') {
        out.INDIAVIX = {
          key: 'INDIAVIX',
          instrumentId: 'FYERS:INDEX:INDIAVIX',
          symbol: 'INDIAVIX',
          lastPrice: lp,
          changeAbs: ch,
          changePercent: chp,
          volume: 0,
          source: 'NSE_ALL_INDICES_LIVE',
          updatedAtMs: ts,
        };
      }
    }
    return out;
  }

  private async fetchNseViaYahooFallback(missingKeys: string[]): Promise<Record<string, LiveBannerQuoteItem>> {
    const yahooDefs: Record<string, { yahooSym: string; instrumentId: string; symbol: string }> = {
      NIFTY50: { yahooSym: '^NSEI', instrumentId: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY 50' },
      BANKNIFTY: { yahooSym: '^NSEBANK', instrumentId: 'FYERS:INDEX:BANKNIFTY', symbol: 'BANKNIFTY' },
      INDIAVIX: { yahooSym: '^INDIAVIX', instrumentId: 'FYERS:INDEX:INDIAVIX', symbol: 'INDIAVIX' },
    };
    const out: Record<string, LiveBannerQuoteItem> = {};
    await Promise.all(
      missingKeys.map(async (k) => {
        const def = yahooDefs[k];
        if (!def) return;
        try {
          const payload = await this.fetchJson<{
            chart?: {
              result?: Array<{
                meta?: { regularMarketPrice?: number; chartPreviousClose?: number; previousClose?: number };
              }>;
            };
          }>(
            `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(def.yahooSym)}?range=1d&interval=1m`,
          );
          const meta = payload?.chart?.result?.[0]?.meta;
          const lp = meta?.regularMarketPrice;
          if (typeof lp === 'number' && Number.isFinite(lp) && lp > 0) {
            const prev = meta?.previousClose ?? meta?.chartPreviousClose ?? lp;
            const changeAbs = lp - prev;
            const changePercent = prev > 0 ? (changeAbs / prev) * 100 : 0;
            out[k] = {
              key: k,
              instrumentId: def.instrumentId,
              symbol: def.symbol,
              lastPrice: Number(lp.toFixed(2)),
              changeAbs,
              changePercent,
              volume: 0,
              source: 'YAHOO_NSE_REST',
              updatedAtMs: Date.now(),
            };
          }
        } catch {
          // Non-fatal
        }
      }),
    );
    return out;
  }

  private async fetchNseIndicesQuotes(): Promise<Record<string, LiveBannerQuoteItem>> {
    const nowMs = Date.now();
    const hasFyers = Boolean(this.getFyersCredentials?.()?.accessToken);
    const ttl = hasFyers ? NSE_FYERS_TTL_MS : NSE_PUBLIC_TTL_MS;
    if (this.nseCache && nowMs - this.nseCache.fetchedAtMs < ttl) {
      return this.nseCache.data;
    }
    if (this.nseInFlight) return this.nseInFlight;

    this.nseInFlight = (async () => {
      let out: Record<string, LiveBannerQuoteItem> = {};

      // Tier 1: FYERS v3 Batch Quotes (when logged in)
      if (hasFyers) {
        try {
          out = await this.fetchNseViaFyers();
        } catch {
          // Fall through to NSE public
        }
      }

      // Tier 2: NSE allIndices (zero-auth, single request for NIFTY 50 + BANK NIFTY + INDIA VIX)
      const missingAfterFyers = ['NIFTY50', 'BANKNIFTY', 'INDIAVIX'].filter((k) => !out[k]);
      if (missingAfterFyers.length > 0) {
        try {
          const nsePublic = await this.fetchNseViaPublicAllIndices();
          for (const k of missingAfterFyers) {
            if (nsePublic[k]) out[k] = nsePublic[k];
          }
        } catch {
          // Fall through to Yahoo
        }
      }

      // Tier 3: Yahoo Finance v8 for any remaining missing index
      const missingAfterNse = ['NIFTY50', 'BANKNIFTY', 'INDIAVIX'].filter((k) => !out[k]);
      if (missingAfterNse.length > 0) {
        const yahooFallback = await this.fetchNseViaYahooFallback(missingAfterNse);
        for (const k of missingAfterNse) {
          if (yahooFallback[k]) out[k] = yahooFallback[k];
        }
      }

      if (Object.keys(out).length > 0) {
        this.nseCache = {
          data: { ...(this.nseCache?.data ?? {}), ...out },
          fetchedAtMs: Date.now() - (Object.keys(out).length < 3 ? ttl - YAHOO_FALLBACK_TTL_MS : 0),
        };
        return this.nseCache.data;
      }
      return this.nseCache?.data ?? {};
    })().finally(() => {
      this.nseInFlight = null;
    });

    return this.nseInFlight;
  }
}
