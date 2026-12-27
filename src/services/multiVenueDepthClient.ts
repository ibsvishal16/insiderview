/**
 * Wide-Range Multi-Venue Crypto Order Book Client (Desktop + Web Browser + Mobile).
 *
 * Hardened & Rate-Limit Safe:
 *  1. Prefers edge-cached Cloudflare Worker `/api/market/deep-book` (1 request, zero CORS).
 *  2. Automatic direct 5-venue fallback (Binance 1000/5000 + Coinbase + Kraken + OKX + Bitfinex P2)
 *     for Localhost Dev & Desktop Electron.
 *  3. Per-(venue, asset) 3-minute cooldown after 2 consecutive failures (eliminates repeated CORS
 *     or unlisted-pair console spam in browsers).
 *  4. 9s per-symbol TTL cache + single-flight deduplication (stays far below Binance/Bitfinex rate limits).
 *  5. Strict bid < midpoint < ask separation (zero cross-exchange bar overlap).
 */

import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from './cloudSyncClient';
import type { WideLiquidityBookLevel, WideLiquidityBookSnapshot } from '../types/market';

const WIDE_BOOK_TTL_MS = 9_000;
const MAX_WIDE_BOOK_CACHE_ENTRIES = 64;
const WORKER_FAIL_COOLDOWN_MS = 60_000;
const VENUE_FAIL_COOLDOWN_MS = 180_000;
const MAX_VENUE_FAILURE_KEYS = 256;

const KRAKEN_BASE_ALIAS: Readonly<Record<string, string>> = {
  BTC: 'XBT',
  DOGE: 'XDG',
};

const BITFINEX_BASE_ALIAS: Readonly<Record<string, string>> = {
  DOGE: 'DOGE:',
  MATIC: 'MATIC:',
  SUI: 'SUI:',
  PEPE: 'PEPE:',
  SHIB: 'SHIB:',
  LINK: 'LINK:',
  AVAX: 'AVAX:',
  ATOM: 'ATOM:',
};

const NON_CRYPTO_BASES = new Set([
  'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'XAU', 'XAG', 'XPT', 'XPD',
  'USOIL', 'UKOIL', 'WTI', 'BRENT', 'NGAS', 'NIFTY', 'BANKNIFTY', 'FINNIFTY', 'SENSEX',
]);

interface CachedWideBook {
  snapshot: WideLiquidityBookSnapshot;
  fetchedAtMs: number;
}

const wideBookCache = new Map<string, CachedWideBook>();
const inFlightWideBooks = new Map<string, Promise<WideLiquidityBookSnapshot | null>>();
const venueFailStreak = new Map<string, number>();
const venueCooldownUntilMs = new Map<string, number>();
let workerDeepBookCooldownUntilMs = 0;

export function resetMultiVenueDepthCache(): void {
  wideBookCache.clear();
  inFlightWideBooks.clear();
  venueFailStreak.clear();
  venueCooldownUntilMs.clear();
  workerDeepBookCooldownUntilMs = 0;
}

function putWideBookCache(baseAsset: string, snapshot: WideLiquidityBookSnapshot): void {
  if (wideBookCache.has(baseAsset)) {
    wideBookCache.delete(baseAsset);
  } else if (wideBookCache.size >= MAX_WIDE_BOOK_CACHE_ENTRIES) {
    const oldest = wideBookCache.keys().next().value;
    if (oldest) wideBookCache.delete(oldest);
  }
  wideBookCache.set(baseAsset, { snapshot, fetchedAtMs: Date.now() });
}

function isVenueOnCooldown(venue: string, base: string): boolean {
  const key = `${venue}:${base}`;
  const until = venueCooldownUntilMs.get(key) ?? 0;
  if (until > Date.now()) return true;
  if (until > 0) {
    venueCooldownUntilMs.delete(key);
    venueFailStreak.delete(key);
  }
  return false;
}

function recordVenueOutcome(venue: string, base: string, ok: boolean): void {
  const key = `${venue}:${base}`;
  if (ok) {
    venueFailStreak.delete(key);
    venueCooldownUntilMs.delete(key);
    return;
  }
  if (!venueFailStreak.has(key) && venueFailStreak.size >= MAX_VENUE_FAILURE_KEYS) {
    const oldestStreak = venueFailStreak.keys().next().value;
    if (oldestStreak) venueFailStreak.delete(oldestStreak);
  }
  const streak = (venueFailStreak.get(key) ?? 0) + 1;
  venueFailStreak.set(key, streak);
  if (streak >= 2) {
    if (venueCooldownUntilMs.size >= MAX_VENUE_FAILURE_KEYS) {
      const oldest = venueCooldownUntilMs.keys().next().value;
      if (oldest) venueCooldownUntilMs.delete(oldest);
    }
    venueCooldownUntilMs.set(key, Date.now() + VENUE_FAIL_COOLDOWN_MS);
  }
}

/**
 * Resolves the canonical crypto base asset (`BTC`, `ETH`, `SOL`, etc.) eligible for
 * 5-venue wide-range liquidity aggregation. Returns `null` for non-crypto (Forex, Metals,
 * Oil, NSE/FYERS equities/indices) and CoinDCX INR pairs so non-crypto never receives fake depth.
 */
export function extractCryptoBaseForMultiVenue(params: {
  instrumentId?: string;
  symbol?: string;
  dataProvider?: string;
}): string | null {
  const idUpper = String(params.instrumentId || '').trim().toUpperCase();
  const provUpper = String(params.dataProvider || '').trim().toUpperCase();
  const rawSym = String(params.symbol || '').trim().toUpperCase();

  if (provUpper === 'FYERS' || provUpper === 'NSE' || provUpper === 'BSE') return null;
  if (idUpper.startsWith('FYERS:') || idUpper.startsWith('NSE:') || idUpper.startsWith('BSE:')) {
    return null;
  }

  let clean = rawSym
    .replace(
      /^(?:BINANCE_SPOT:|BINANCE_FUTURES:|BINANCE:|EXNESS:FOREX:|EXNESS:|COINDCX_SPOT:|COINDCX_FUTURES:|COINDCX:SPOT:|COINDCX:FUTURES:|COINDCX:)/,
      '',
    )
    .replace(/^B-/, '')
    .replace(/[^A-Z0-9]/g, '');

  if (!clean && idUpper) {
    const tail = idUpper.split(':').pop() || '';
    clean = tail.replace(/^B-/, '').replace(/[^A-Z0-9]/g, '');
  }
  if (!clean || clean.endsWith('INR')) return null;

  const isExness = provUpper === 'EXNESS' || provUpper === 'EXNESS_API' || idUpper.startsWith('EXNESS:');
  if (isExness && clean !== 'BTCUSD' && clean !== 'ETHUSD') {
    return null;
  }

  let matchedUsdQuote = false;
  for (const quote of ['USDT', 'USDC', 'FDUSD', 'BUSD', 'USD']) {
    if (clean.endsWith(quote) && clean.length > quote.length) {
      clean = clean.slice(0, -quote.length);
      matchedUsdQuote = true;
      break;
    }
  }
  if (!matchedUsdQuote || /^1000[A-Z]/.test(clean)) {
    return null;
  }
  if (!/^[A-Z0-9]{2,10}$/.test(clean) || NON_CRYPTO_BASES.has(clean)) {
    return null;
  }
  return clean;
}

function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0.01;
  const exp = Math.floor(Math.log10(raw));
  const pow10 = Math.pow(10, exp);
  const norm = raw / pow10;
  let m = 1;
  if (norm <= 1.2) m = 1;
  else if (norm <= 2.2) m = 2;
  else if (norm <= 3.5) m = 2.5;
  else if (norm <= 6.5) m = 5;
  else m = 10;
  return Number((m * pow10).toPrecision(6));
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 3_500): Promise<T | null> {
  if (typeof fetch !== 'function') return null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface DirectVenueResult {
  venue: string;
  bids: WideLiquidityBookLevel[];
  asks: WideLiquidityBookLevel[];
  mid: number | null;
}

function parsePairs(rows: unknown): WideLiquidityBookLevel[] {
  if (!Array.isArray(rows)) return [];
  const out: WideLiquidityBookLevel[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length < 2) continue;
    const p = Number(r[0]);
    const q = Number(r[1]);
    if (Number.isFinite(p) && p > 0 && Number.isFinite(q) && q > 0) {
      out.push({ price: p, quantity: q });
    }
  }
  return out;
}

function bookMid(bids: WideLiquidityBookLevel[], asks: WideLiquidityBookLevel[]): number | null {
  let maxBid = 0;
  let minAsk = Infinity;
  for (let i = 0; i < bids.length; i++) if (bids[i].price > maxBid) maxBid = bids[i].price;
  for (let i = 0; i < asks.length; i++) if (asks[i].price < minAsk) minAsk = asks[i].price;
  if (maxBid > 0 && Number.isFinite(minAsk) && minAsk > 0) return (maxBid + minAsk) * 0.5;
  if (maxBid > 0) return maxBid;
  if (Number.isFinite(minAsk) && minAsk > 0) return minAsk;
  return null;
}

async function fetchDirectBinance(base: string, limit: 1000 | 5000): Promise<DirectVenueResult | null> {
  if (isVenueOnCooldown('Binance', base)) return null;
  const raw = await fetchJsonWithTimeout<{ bids?: unknown; asks?: unknown }>(
    `https://data-api.binance.vision/api/v3/depth?symbol=${encodeURIComponent(`${base}USDT`)}&limit=${limit}`,
    limit > 1000 ? 4_500 : 3_200,
  );
  if (!raw) {
    recordVenueOutcome('Binance', base, false);
    return null;
  }
  const bids = parsePairs(raw.bids);
  const asks = parsePairs(raw.asks);
  if (bids.length === 0 && asks.length === 0) {
    recordVenueOutcome('Binance', base, false);
    return null;
  }
  recordVenueOutcome('Binance', base, true);
  return { venue: 'Binance', bids, asks, mid: bookMid(bids, asks) };
}

async function fetchDirectCoinbase(base: string): Promise<DirectVenueResult | null> {
  if (isVenueOnCooldown('Coinbase', base)) return null;
  const raw = await fetchJsonWithTimeout<{ bids?: unknown; asks?: unknown }>(
    `https://api.exchange.coinbase.com/products/${encodeURIComponent(`${base}-USD`)}/book?level=2`,
    3_200,
  );
  if (!raw) {
    recordVenueOutcome('Coinbase', base, false);
    return null;
  }
  const bids = parsePairs(raw.bids);
  const asks = parsePairs(raw.asks);
  const ok = bids.length > 0 || asks.length > 0;
  recordVenueOutcome('Coinbase', base, ok);
  return ok ? { venue: 'Coinbase', bids, asks, mid: bookMid(bids, asks) } : null;
}

async function fetchDirectKraken(base: string): Promise<DirectVenueResult | null> {
  if (isVenueOnCooldown('Kraken', base)) return null;
  const kr = KRAKEN_BASE_ALIAS[base] ?? base;
  const raw = await fetchJsonWithTimeout<{ result?: Record<string, { bids?: unknown; asks?: unknown }> }>(
    `https://api.kraken.com/0/public/Depth?pair=${encodeURIComponent(`${kr}USD`)}&count=500`,
    3_200,
  );
  const k = raw?.result ? Object.keys(raw.result)[0] : undefined;
  const bids = k ? parsePairs(raw!.result![k]?.bids) : [];
  const asks = k ? parsePairs(raw!.result![k]?.asks) : [];
  const ok = bids.length > 0 || asks.length > 0;
  recordVenueOutcome('Kraken', base, ok);
  return ok ? { venue: 'Kraken', bids, asks, mid: bookMid(bids, asks) } : null;
}

async function fetchDirectOkx(base: string): Promise<DirectVenueResult | null> {
  if (isVenueOnCooldown('OKX', base)) return null;
  const raw = await fetchJsonWithTimeout<{ data?: Array<{ bids?: unknown; asks?: unknown }> }>(
    `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(`${base}-USDT`)}&sz=400`,
    3_200,
  );
  const b = Array.isArray(raw?.data) ? raw!.data[0] : null;
  const bids = b ? parsePairs(b.bids) : [];
  const asks = b ? parsePairs(b.asks) : [];
  const ok = bids.length > 0 || asks.length > 0;
  recordVenueOutcome('OKX', base, ok);
  return ok ? { venue: 'OKX', bids, asks, mid: bookMid(bids, asks) } : null;
}

async function fetchDirectBitfinex(base: string): Promise<DirectVenueResult | null> {
  if (isVenueOnCooldown('Bitfinex', base)) return null;
  const bfx = BITFINEX_BASE_ALIAS[base] ?? base;
  const pair = `t${bfx}USD`;
  // Single P2 request (~2 KB) gives ±15–25% macro wings without risking Bitfinex 30 req/min 429s
  const p2 = await fetchJsonWithTimeout<Array<[number, number, number]>>(
    `https://api-pub.bitfinex.com/v2/book/${encodeURIComponent(pair)}/P2?len=100`,
    3_200,
  );
  if (!Array.isArray(p2) || p2.length === 0) {
    recordVenueOutcome('Bitfinex', base, false);
    return null;
  }
  const bids: WideLiquidityBookLevel[] = [];
  const asks: WideLiquidityBookLevel[] = [];
  for (let i = 0; i < p2.length; i++) {
    const r = p2[i];
    if (!Array.isArray(r) || r.length < 3) continue;
    const p = Number(r[0]);
    const cnt = Number(r[1]);
    const amt = Number(r[2]);
    if (!Number.isFinite(p) || p <= 0 || cnt <= 0 || !Number.isFinite(amt) || amt === 0) continue;
    if (amt > 0) bids.push({ price: p, quantity: amt });
    else asks.push({ price: p, quantity: Math.abs(amt) });
  }
  const ok = bids.length > 0 || asks.length > 0;
  recordVenueOutcome('Bitfinex', base, ok);
  return ok ? { venue: 'Bitfinex', bids, asks, mid: bookMid(bids, asks) } : null;
}

export function mergeDirectVenueBooks(
  baseAsset: string,
  symbol: string,
  results: ReadonlyArray<DirectVenueResult>,
  options?: { binanceUpgraded5000?: boolean },
): WideLiquidityBookSnapshot | null {
  const valid = results.filter((v) => (v.bids.length > 0 || v.asks.length > 0) && v.mid && v.mid > 0);
  if (valid.length === 0) return null;

  const mids = valid.map((v) => v.mid as number).sort((a, b) => a - b);
  const midpoint = mids[Math.floor(mids.length / 2)];
  const minBound = midpoint * 0.6;
  const maxBound = midpoint * 1.45;
  const innerStep = niceStep(midpoint * 0.0002);
  const outerStep = niceStep(midpoint * 0.002);
  const innerHalf = midpoint * 0.025;

  const bidMap = new Map<number, number>();
  const askMap = new Map<number, number>();

  const qPrice = (p: number, side: 'BID' | 'ASK'): number => {
    const step = Math.abs(p - midpoint) <= innerHalf ? innerStep : outerStep;
    const idx = side === 'BID' ? Math.floor(p / step + 1e-9) : Math.ceil(p / step - 1e-9);
    return Number((idx * step).toPrecision(8));
  };

  const acceptedVenues: string[] = [];
  for (const v of valid) {
    if (v.mid && Math.abs(v.mid - midpoint) / midpoint > 0.025) continue;
    acceptedVenues.push(v.venue);
    for (let i = 0; i < v.bids.length; i++) {
      const lv = v.bids[i];
      if (lv.price < minBound || lv.price >= midpoint || lv.quantity <= 0) continue;
      const qp = qPrice(lv.price, 'BID');
      if (qp < midpoint) {
        bidMap.set(qp, (bidMap.get(qp) ?? 0) + lv.quantity);
      }
    }
    for (let i = 0; i < v.asks.length; i++) {
      const lv = v.asks[i];
      if (lv.price > maxBound || lv.price <= midpoint || lv.quantity <= 0) continue;
      const qp = qPrice(lv.price, 'ASK');
      if (qp > midpoint) {
        askMap.set(qp, (askMap.get(qp) ?? 0) + lv.quantity);
      }
    }
  }

  const bids = Array.from(bidMap.entries())
    .map(([price, quantity]) => ({ price, quantity: Number(quantity.toFixed(6)) }))
    .sort((a, b) => b.price - a.price)
    .slice(0, 450);

  const asks = Array.from(askMap.entries())
    .map(([price, quantity]) => ({ price, quantity: Number(quantity.toFixed(6)) }))
    .sort((a, b) => a.price - b.price)
    .slice(0, 450);

  if (bids.length === 0 && asks.length === 0) return null;

  return {
    symbol: symbol.toUpperCase(),
    baseAsset,
    venues: acceptedVenues,
    venueCount: acceptedVenues.length,
    midpoint: Number(midpoint.toPrecision(8)),
    minPrice: bids.length > 0 ? bids[bids.length - 1].price : midpoint,
    maxPrice: asks.length > 0 ? asks[asks.length - 1].price : midpoint,
    bids,
    asks,
    updatedAtMs: Date.now(),
    source:
      options?.binanceUpgraded5000 && acceptedVenues.length === 1 && acceptedVenues[0] === 'Binance'
        ? 'BINANCE_DEEP_5000'
        : 'DIRECT_MULTI_VENUE',
  };
}

function getWorkerBaseUrl(): string {
  try {
    const url = sharedCloudSyncClient.getState().serverUrl;
    if (url && /^https?:\/\//i.test(url)) return url.replace(/\/+$/, '');
  } catch {
    // Fallback to default URL
  }
  return DEFAULT_CLOUD_SYNC_URL.replace(/\/+$/, '');
}

async function fetchFromWorkerDeepBook(baseAsset: string): Promise<WideLiquidityBookSnapshot | null> {
  if (Date.now() < workerDeepBookCooldownUntilMs) return null;
  const url = `${getWorkerBaseUrl()}/api/market/deep-book?symbol=${encodeURIComponent(`${baseAsset}USDT`)}`;
  const raw = await fetchJsonWithTimeout<Partial<WideLiquidityBookSnapshot> & { ok?: boolean }>(url, 3_200);
  if (
    raw?.ok &&
    Array.isArray(raw.bids) &&
    Array.isArray(raw.asks) &&
    typeof raw.midpoint === 'number' &&
    Number.isFinite(raw.midpoint) &&
    raw.midpoint > 0
  ) {
    const sanitizeSide = (rows: unknown[]): WideLiquidityBookLevel[] => {
      const out: WideLiquidityBookLevel[] = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] as Partial<WideLiquidityBookLevel> | null;
        if (!r || typeof r !== 'object') continue;
        const p = Number(r.price);
        const q = Number(r.quantity);
        if (Number.isFinite(p) && p > 0 && Number.isFinite(q) && q > 0) {
          out.push({ price: p, quantity: q });
        }
      }
      return out;
    };
    const bids = sanitizeSide(raw.bids);
    const asks = sanitizeSide(raw.asks);
    if (bids.length > 0 || asks.length > 0) {
      const safeVenues = Array.isArray(raw.venues)
        ? raw.venues.filter((v): v is string => typeof v === 'string' && v.length > 0)
        : ['Binance'];
      return {
        symbol: raw.symbol || `${baseAsset}USDT`,
        baseAsset: raw.baseAsset || baseAsset,
        venues: safeVenues.length > 0 ? safeVenues : ['Binance'],
        venueCount:
          typeof raw.venueCount === 'number' && Number.isFinite(raw.venueCount) && raw.venueCount > 0
            ? Math.trunc(raw.venueCount)
            : Math.max(1, safeVenues.length),
        midpoint: raw.midpoint,
        minPrice:
          typeof raw.minPrice === 'number' && Number.isFinite(raw.minPrice) && raw.minPrice > 0
            ? raw.minPrice
            : bids.length > 0
              ? bids[bids.length - 1].price
              : raw.midpoint,
        maxPrice:
          typeof raw.maxPrice === 'number' && Number.isFinite(raw.maxPrice) && raw.maxPrice > 0
            ? raw.maxPrice
            : asks.length > 0
              ? asks[asks.length - 1].price
              : raw.midpoint,
        bids,
        asks,
        updatedAtMs:
          typeof raw.updatedAtMs === 'number' && Number.isFinite(raw.updatedAtMs) && raw.updatedAtMs > 0
            ? raw.updatedAtMs
            : Date.now(),
        source: 'WORKER_MULTI_VENUE',
      };
    }
  }
  workerDeepBookCooldownUntilMs = Date.now() + WORKER_FAIL_COOLDOWN_MS;
  return null;
}

function isValidWideSnapshot(raw: unknown): raw is WideLiquidityBookSnapshot {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Partial<WideLiquidityBookSnapshot>;
  return (
    Array.isArray(r.bids) &&
    Array.isArray(r.asks) &&
    (r.bids.length > 0 || r.asks.length > 0) &&
    typeof r.midpoint === 'number' &&
    Number.isFinite(r.midpoint) &&
    r.midpoint > 0
  );
}

export async function fetchMultiVenueWideBook(params: {
  instrumentId?: string;
  symbol?: string;
  dataProvider?: string;
  forceRefresh?: boolean;
  allowInTest?: boolean;
}): Promise<WideLiquidityBookSnapshot | null> {
  const isTestEnv =
    typeof process !== 'undefined' && (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');
  if (isTestEnv && !params.allowInTest) return null;

  const baseAsset = extractCryptoBaseForMultiVenue(params);
  if (!baseAsset) return null;

  const nowMs = Date.now();
  const cached = wideBookCache.get(baseAsset);
  if (!params.forceRefresh && cached && nowMs - cached.fetchedAtMs < WIDE_BOOK_TTL_MS) {
    return cached.snapshot;
  }

  const inflight = inFlightWideBooks.get(baseAsset);
  if (inflight) return inflight;

  const task = (async (): Promise<WideLiquidityBookSnapshot | null> => {
    try {
      // 0. Desktop Electron Native Main-Process 5-Venue Fetcher (ZERO CSP/CORS blocks, full 5/5 venues!)
      const bridge =
        typeof window !== 'undefined'
          ? (window.insiderview as (typeof window.insiderview & { __isWebRuntime?: boolean }) | undefined)
          : undefined;
      if (bridge && !bridge.__isWebRuntime && typeof bridge.orderbook?.wideBook === 'function') {
        try {
          const desktopSnap = await bridge.orderbook.wideBook({
            instrumentId: params.instrumentId,
            symbol: params.symbol,
            dataProvider: params.dataProvider,
            forceRefresh: params.forceRefresh,
          });
          if (isValidWideSnapshot(desktopSnap)) {
            putWideBookCache(baseAsset, desktopSnap);
            return desktopSnap;
          }
          // Main Process already tried all 5 venues + pinned Worker fallback; never fall through
          // to CSP-blocked direct renderer fetches on Desktop Electron.
          return cached?.snapshot ?? null;
        } catch {
          // IPC error only: return cached snapshot cleanly without CSP spam
          return cached?.snapshot ?? null;
        }
      }

      // 1. Prefer edge-cached Cloudflare Worker 5-venue aggregator (zero CORS, shared across users)
      const workerSnap = await fetchFromWorkerDeepBook(baseAsset);
      if (workerSnap) {
        putWideBookCache(baseAsset, workerSnap);
        return workerSnap;
      }

      // 2. Direct 5-venue public fallback (Web Browser localhost dev / Worker fallback)
      const settled = await Promise.allSettled([
        fetchDirectBinance(baseAsset, 1000),
        fetchDirectCoinbase(baseAsset),
        fetchDirectKraken(baseAsset),
        fetchDirectOkx(baseAsset),
        fetchDirectBitfinex(baseAsset),
      ]);
      const directBooks: DirectVenueResult[] = [];
      for (const s of settled) {
        if (s.status === 'fulfilled' && s.value) {
          directBooks.push(s.value);
        }
      }

      // Upgrade to Binance 5000 ONLY when 0 other venues responded (altcoin deep coverage without 429 risk on majors)
      let binanceUpgraded5000 = false;
      if (directBooks.length === 1 && directBooks[0].venue === 'Binance') {
        const deepBin = await fetchDirectBinance(baseAsset, 5000);
        if (deepBin) {
          directBooks[0] = deepBin;
          binanceUpgraded5000 = true;
        }
      }

      const merged = mergeDirectVenueBooks(baseAsset, params.symbol || `${baseAsset}USDT`, directBooks, {
        binanceUpgraded5000,
      });
      if (merged) {
        putWideBookCache(baseAsset, merged);
        return merged;
      }
      return cached?.snapshot ?? null;
    } finally {
      inFlightWideBooks.delete(baseAsset);
    }
  })();

  inFlightWideBooks.set(baseAsset, task);
  return task;
}
