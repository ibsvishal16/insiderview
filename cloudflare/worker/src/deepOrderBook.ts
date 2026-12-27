/**
 * Multi-Venue Wide-Range Crypto Order Book Aggregator (5 Free Public Exchanges).
 *
 * Hardened & Optimized:
 *  - Isolate-level single-flight deduplication + 8s TTL memory cache (bounded to 64 symbols)
 *    so 1,000 concurrent viewers share 1 upstream burst.
 *  - Rate-limit safe: Binance `limit=1000` (weight 50 vs 250) by default when paired with
 *    Coinbase + Kraken + OKX + Bitfinex P2, auto-upgrading to Binance `limit=5000` ONLY on
 *    altcoins where no other venue responds.
 *  - Single Bitfinex P2 call (avoids 30 req/min Bitfinex HTTP 429).
 *  - Strict bid < midpoint < ask separation after bucketing (zero cross-exchange bar overlap).
 */

import type { FetchLike } from './marketProxy';

export interface DeepOrderBookLevel {
  price: number;
  quantity: number;
}

export interface DeepOrderBookPayload {
  ok: true;
  symbol: string;
  baseAsset: string;
  venues: string[];
  venueCount: number;
  midpoint: number;
  minPrice: number;
  maxPrice: number;
  bids: DeepOrderBookLevel[];
  asks: DeepOrderBookLevel[];
  updatedAtMs: number;
  source: 'WORKER_MULTI_VENUE';
}

const ISOLATE_CACHE_TTL_MS = 8_000;
const ISOLATE_CACHE_MAX_ENTRIES = 64;

const isolateCache = new Map<string, { payload: DeepOrderBookPayload; expiresAtMs: number }>();
const inFlightDeepBooks = new Map<string, Promise<DeepOrderBookPayload | null>>();

export function resetDeepOrderBookIsolateCache(): void {
  isolateCache.clear();
  inFlightDeepBooks.clear();
}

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

export function extractDeepBookBaseAsset(rawSymbol: string): string | null {
  const trimmed = String(rawSymbol || '').trim();
  if (!trimmed || trimmed.length > 48) return null;
  let clean = trimmed
    .toUpperCase()
    .replace(/^(?:BINANCE_SPOT:|BINANCE_FUTURES:|BINANCE:|EXNESS:FOREX:|EXNESS:|COINDCX:SPOT:|COINDCX:FUTURES:|COINDCX:)/, '')
    .replace(/^B-/, '')
    .replace(/[^A-Z0-9]/g, '');

  if (!clean || clean.endsWith('INR')) return null;

  for (const quote of ['USDT', 'USDC', 'FDUSD', 'BUSD', 'USD']) {
    if (clean.endsWith(quote) && clean.length > quote.length) {
      clean = clean.slice(0, -quote.length);
      break;
    }
  }
  if (!/^[A-Z0-9]{2,10}$/.test(clean) || NON_CRYPTO_BASES.has(clean)) return null;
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

async function fetchJsonSafe<T>(
  fetchFn: FetchLike,
  url: string,
  timeoutMs = 3_500,
): Promise<T | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Insiderview-Institutional/1.0',
      },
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

interface VenueBookResult {
  venue: string;
  bids: DeepOrderBookLevel[];
  asks: DeepOrderBookLevel[];
  mid: number | null;
}

function computeBookMid(bids: DeepOrderBookLevel[], asks: DeepOrderBookLevel[]): number | null {
  let maxBid = 0;
  let minAsk = Infinity;
  for (let i = 0; i < bids.length; i++) {
    if (bids[i].price > maxBid) maxBid = bids[i].price;
  }
  for (let i = 0; i < asks.length; i++) {
    if (asks[i].price < minAsk) minAsk = asks[i].price;
  }
  if (maxBid > 0 && Number.isFinite(minAsk) && minAsk > 0) return (maxBid + minAsk) * 0.5;
  if (maxBid > 0) return maxBid;
  if (Number.isFinite(minAsk) && minAsk > 0) return minAsk;
  return null;
}

function parseTupleLevels(rows: unknown): DeepOrderBookLevel[] {
  if (!Array.isArray(rows)) return [];
  const out: DeepOrderBookLevel[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!Array.isArray(row) || row.length < 2) continue;
    const p = Number(row[0]);
    const q = Number(row[1]);
    if (Number.isFinite(p) && p > 0 && Number.isFinite(q) && q > 0) {
      out.push({ price: p, quantity: q });
    }
  }
  return out;
}

async function fetchBinanceDepth(
  base: string,
  limit: 1000 | 5000,
  fetchFn: FetchLike,
): Promise<VenueBookResult | null> {
  const url = `https://data-api.binance.vision/api/v3/depth?symbol=${encodeURIComponent(`${base}USDT`)}&limit=${limit}`;
  const raw = await fetchJsonSafe<{ bids?: unknown; asks?: unknown }>(
    fetchFn,
    url,
    limit > 1000 ? 4_500 : 3_200,
  );
  if (!raw) return null;
  const bids = parseTupleLevels(raw.bids);
  const asks = parseTupleLevels(raw.asks);
  if (bids.length === 0 && asks.length === 0) return null;
  return { venue: 'Binance', bids, asks, mid: computeBookMid(bids, asks) };
}

async function fetchCoinbaseDeep(base: string, fetchFn: FetchLike): Promise<VenueBookResult | null> {
  const raw = await fetchJsonSafe<{ bids?: unknown; asks?: unknown }>(
    fetchFn,
    `https://api.exchange.coinbase.com/products/${encodeURIComponent(`${base}-USD`)}/book?level=2`,
    3_200,
  );
  if (!raw) return null;
  const bids = parseTupleLevels(raw.bids);
  const asks = parseTupleLevels(raw.asks);
  if (bids.length === 0 && asks.length === 0) return null;
  return { venue: 'Coinbase', bids, asks, mid: computeBookMid(bids, asks) };
}

async function fetchKrakenDeep(base: string, fetchFn: FetchLike): Promise<VenueBookResult | null> {
  const krBase = KRAKEN_BASE_ALIAS[base] ?? base;
  const raw = await fetchJsonSafe<{ result?: Record<string, { bids?: unknown; asks?: unknown }> }>(
    fetchFn,
    `https://api.kraken.com/0/public/Depth?pair=${encodeURIComponent(`${krBase}USD`)}&count=500`,
    3_200,
  );
  if (!raw?.result || typeof raw.result !== 'object') return null;
  const firstKey = Object.keys(raw.result)[0];
  if (!firstKey) return null;
  const book = raw.result[firstKey];
  const bids = parseTupleLevels(book?.bids);
  const asks = parseTupleLevels(book?.asks);
  if (bids.length === 0 && asks.length === 0) return null;
  return { venue: 'Kraken', bids, asks, mid: computeBookMid(bids, asks) };
}

async function fetchOkxDeep(base: string, fetchFn: FetchLike): Promise<VenueBookResult | null> {
  const raw = await fetchJsonSafe<{ data?: Array<{ bids?: unknown; asks?: unknown }> }>(
    fetchFn,
    `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(`${base}-USDT`)}&sz=400`,
    3_200,
  );
  const book = Array.isArray(raw?.data) ? raw!.data[0] : null;
  if (!book) return null;
  const bids = parseTupleLevels(book.bids);
  const asks = parseTupleLevels(book.asks);
  if (bids.length === 0 && asks.length === 0) return null;
  return { venue: 'OKX', bids, asks, mid: computeBookMid(bids, asks) };
}

async function fetchBitfinexWide(base: string, fetchFn: FetchLike): Promise<VenueBookResult | null> {
  const bfxBase = BITFINEX_BASE_ALIAS[base] ?? base;
  const pair = `t${bfxBase}USD`;
  // Single P2 request (~2 KB) captures ±15–25% macro liquidity wings without triggering Bitfinex 30 req/min 429s
  const p2 = await fetchJsonSafe<Array<[number, number, number]>>(
    fetchFn,
    `https://api-pub.bitfinex.com/v2/book/${encodeURIComponent(pair)}/P2?len=100`,
    3_200,
  );
  if (!Array.isArray(p2) || p2.length === 0) return null;
  const bids: DeepOrderBookLevel[] = [];
  const asks: DeepOrderBookLevel[] = [];
  for (let i = 0; i < p2.length; i++) {
    const r = p2[i];
    if (!Array.isArray(r) || r.length < 3) continue;
    const price = Number(r[0]);
    const count = Number(r[1]);
    const amount = Number(r[2]);
    if (!Number.isFinite(price) || price <= 0 || count <= 0 || !Number.isFinite(amount) || amount === 0) continue;
    if (amount > 0) bids.push({ price, quantity: amount });
    else asks.push({ price, quantity: Math.abs(amount) });
  }
  if (bids.length === 0 && asks.length === 0) return null;
  return { venue: 'Bitfinex', bids, asks, mid: computeBookMid(bids, asks) };
}

/**
 * Merges multi-venue order books into a compact 2-zone wide-range representation:
 *  - Inner zone (±2.5% from mid): fine ~0.02% buckets
 *  - Outer macro wings (±2.5% .. ±40%): clean ~0.2% buckets
 *  - Strictly enforces bidPrice < midpoint < askPrice so cross-exchange spread jitter
 *    never produces colliding bid/ask bars on the same price level.
 */
export function mergeMultiVenueBooks(
  baseAsset: string,
  symbol: string,
  venueResults: ReadonlyArray<VenueBookResult>,
): DeepOrderBookPayload | null {
  const valid = venueResults.filter((v) => (v.bids.length > 0 || v.asks.length > 0) && v.mid && v.mid > 0);
  if (valid.length === 0) return null;

  const mids = valid.map((v) => v.mid as number).sort((a, b) => a - b);
  const midpoint = mids[Math.floor(mids.length / 2)];
  const minBound = midpoint * 0.6;
  const maxBound = midpoint * 1.45;

  const innerStep = niceStep(midpoint * 0.0002);
  const outerStep = niceStep(midpoint * 0.002);
  const innerHalfSpan = midpoint * 0.025;

  const bidMap = new Map<number, number>();
  const askMap = new Map<number, number>();

  const quantizePrice = (price: number, side: 'BID' | 'ASK'): number => {
    const step = Math.abs(price - midpoint) <= innerHalfSpan ? innerStep : outerStep;
    const idx =
      side === 'BID'
        ? Math.floor(price / step + 1e-9)
        : Math.ceil(price / step - 1e-9);
    return Number((idx * step).toPrecision(8));
  };

  const acceptedVenues: string[] = [];
  for (const v of valid) {
    if (v.mid && Math.abs(v.mid - midpoint) / midpoint > 0.025) continue;
    acceptedVenues.push(v.venue);

    for (let i = 0; i < v.bids.length; i++) {
      const lv = v.bids[i];
      if (lv.price < minBound || lv.price >= midpoint || lv.quantity <= 0) continue;
      const qp = quantizePrice(lv.price, 'BID');
      if (qp < midpoint) {
        bidMap.set(qp, (bidMap.get(qp) ?? 0) + lv.quantity);
      }
    }
    for (let i = 0; i < v.asks.length; i++) {
      const lv = v.asks[i];
      if (lv.price > maxBound || lv.price <= midpoint || lv.quantity <= 0) continue;
      const qp = quantizePrice(lv.price, 'ASK');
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

  const minPrice = bids.length > 0 ? bids[bids.length - 1].price : midpoint;
  const maxPrice = asks.length > 0 ? asks[asks.length - 1].price : midpoint;

  return {
    ok: true,
    symbol: symbol.toUpperCase(),
    baseAsset,
    venues: acceptedVenues,
    venueCount: acceptedVenues.length,
    midpoint: Number(midpoint.toPrecision(8)),
    minPrice,
    maxPrice,
    bids,
    asks,
    updatedAtMs: Date.now(),
    source: 'WORKER_MULTI_VENUE',
  };
}

export async function fetchMultiVenueDeepOrderBook(
  rawSymbol: string,
  fetchFn: FetchLike,
): Promise<DeepOrderBookPayload | null> {
  const baseAsset = extractDeepBookBaseAsset(rawSymbol);
  if (!baseAsset) return null;

  const nowMs = Date.now();
  const cached = isolateCache.get(baseAsset);
  if (cached && nowMs < cached.expiresAtMs) {
    return cached.payload;
  }

  const existingFlight = inFlightDeepBooks.get(baseAsset);
  if (existingFlight) {
    return existingFlight;
  }

  const task = (async (): Promise<DeepOrderBookPayload | null> => {
    try {
      // Rate-limit safe: use Binance limit=1000 (weight 50) in parallel with Coinbase, Kraken, OKX, Bitfinex P2
      const settled = await Promise.allSettled([
        fetchBinanceDepth(baseAsset, 1000, fetchFn),
        fetchCoinbaseDeep(baseAsset, fetchFn),
        fetchKrakenDeep(baseAsset, fetchFn),
        fetchOkxDeep(baseAsset, fetchFn),
        fetchBitfinexWide(baseAsset, fetchFn),
      ]);

      const books: VenueBookResult[] = [];
      for (const s of settled) {
        if (s.status === 'fulfilled' && s.value) {
          books.push(s.value);
        }
      }

      // If ONLY Binance responded (altcoin absent from other 4 venues), upgrade once to limit=5000 for deep single-venue range
      if (books.length === 1 && books[0].venue === 'Binance') {
        const deepBin = await fetchBinanceDepth(baseAsset, 5000, fetchFn);
        if (deepBin) {
          books[0] = deepBin;
        }
      }

      const merged = mergeMultiVenueBooks(baseAsset, `${baseAsset}USDT`, books);
      if (merged) {
        if (isolateCache.size >= ISOLATE_CACHE_MAX_ENTRIES) {
          const oldestKey = isolateCache.keys().next().value;
          if (oldestKey) isolateCache.delete(oldestKey);
        }
        isolateCache.set(baseAsset, {
          payload: merged,
          expiresAtMs: Date.now() + ISOLATE_CACHE_TTL_MS,
        });
      }
      return merged;
    } finally {
      inFlightDeepBooks.delete(baseAsset);
    }
  })();

  inFlightDeepBooks.set(baseAsset, task);
  return task;
}
