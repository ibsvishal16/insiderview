/**
 * Electron Main-Process Wide-Range Multi-Venue Crypto Order Book Aggregator.
 *
 * Brings 100% Web-Browser Heatmap / Liquidity Radar parity (and better!) to Desktop Electron:
 *  - Runs in Electron Main Process via Node.js `fetch()` — ZERO browser CORS blocks (Kraken,
 *    Coinbase, OKX, Bitfinex P2, and Binance all succeed directly) and ZERO renderer CSP expansion.
 *  - Fetches 5 free public exchanges in parallel with 9s per-asset TTL cache (bounded to 64 assets),
 *    single-flight deduplication, and 3-minute per-(venue, asset) failure cooldowns.
 *  - Auto-upgrades to Binance `limit=5000` ONLY when Binance is the sole responding venue (altcoins).
 *  - Falls back to pinned Cloudflare Worker `/api/market/deep-book` if all 5 direct venues fail
 *    (e.g. restricted corporate network).
 *  - Produces the exact 2-zone WideLiquidityBookSnapshot contract consumed by LiquidityRadarCanvasOverlay
 *    and SuperDomLadder (inner ±2.5% fine buckets + outer ±40% macro wings, strict bid < mid < ask).
 */

import { DEFAULT_CLOUD_WORKER_ORIGIN, getPinnedWorkerOrigins } from '../security';
import type { FeedFetchFn } from './types';

export interface WideLiquidityBookLevelDTO {
  price: number;
  quantity: number;
}

export interface WideLiquidityBookSnapshotDTO {
  symbol: string;
  baseAsset: string;
  venues: string[];
  venueCount: number;
  midpoint: number;
  minPrice: number;
  maxPrice: number;
  bids: WideLiquidityBookLevelDTO[];
  asks: WideLiquidityBookLevelDTO[];
  updatedAtMs: number;
  source: 'WORKER_MULTI_VENUE' | 'DIRECT_MULTI_VENUE' | 'BINANCE_DEEP_5000';
}

const WIDE_BOOK_TTL_MS = 9_000;
const MAX_CACHE_ENTRIES = 64;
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

interface DirectVenueResult {
  venue: string;
  bids: WideLiquidityBookLevelDTO[];
  asks: WideLiquidityBookLevelDTO[];
  mid: number | null;
}

interface CachedWideBookEntry {
  snapshot: WideLiquidityBookSnapshotDTO;
  fetchedAtMs: number;
}

/**
 * Resolves the canonical crypto base asset (`BTC`, `ETH`, `SOL`, etc.) eligible for
 * 5-venue wide-range liquidity aggregation. Returns `null` for non-crypto (Forex, Metals,
 * Oil, NSE/FYERS equities/indices) and INR pairs so non-crypto never receives fake depth.
 */
export function extractCryptoBaseForWideBook(params: {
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

  const stripPrefix = (val: string): string =>
    val
      .replace(
        /^(?:BINANCE_SPOT:|BINANCE_FUTURES:|BINANCE:|EXNESS:FOREX:|EXNESS:|COINDCX_SPOT:|COINDCX_FUTURES:|COINDCX:SPOT:|COINDCX:FUTURES:|COINDCX:)/,
        '',
      )
      .replace(/^B-/, '')
      .replace(/[^A-Z0-9]/g, '');

  let clean = stripPrefix(rawSym);
  if (!clean && idUpper) {
    const tail = idUpper.split(':').pop() || '';
    clean = tail.replace(/^B-/, '').replace(/[^A-Z0-9]/g, '');
  }
  if (!clean || clean.endsWith('INR')) return null;

  const isExness =
    provUpper === 'EXNESS' || provUpper === 'EXNESS_API' || idUpper.startsWith('EXNESS:');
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
  // Reject non-USD pairs (BTCEUR, ETHBTC, EURGBP), perpetual suffixes, and 1000-prefixed Futures
  // (raw Spot 5-venue prices would be 1,000x off on 1000PEPEUSDT/1000SHIBUSDT charts).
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

function parsePairs(rows: unknown): WideLiquidityBookLevelDTO[] {
  if (!Array.isArray(rows)) return [];
  const out: WideLiquidityBookLevelDTO[] = [];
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

function bookMid(
  bids: WideLiquidityBookLevelDTO[],
  asks: WideLiquidityBookLevelDTO[],
): number | null {
  let maxBid = 0;
  let minAsk = Infinity;
  for (let i = 0; i < bids.length; i++) if (bids[i].price > maxBid) maxBid = bids[i].price;
  for (let i = 0; i < asks.length; i++) if (asks[i].price < minAsk) minAsk = asks[i].price;
  if (maxBid > 0 && Number.isFinite(minAsk) && minAsk > 0) return (maxBid + minAsk) * 0.5;
  if (maxBid > 0) return maxBid;
  if (Number.isFinite(minAsk) && minAsk > 0) return minAsk;
  return null;
}

export function mergeWideVenueBooks(
  baseAsset: string,
  symbol: string,
  results: ReadonlyArray<DirectVenueResult>,
  options?: { binanceUpgraded5000?: boolean },
): WideLiquidityBookSnapshotDTO | null {
  const valid = results.filter(
    (v) => (v.bids.length > 0 || v.asks.length > 0) && v.mid && v.mid > 0,
  );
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

export class MultiVenueWideBookService {
  private readonly fetchFn: FeedFetchFn;
  private readonly cache = new Map<string, CachedWideBookEntry>();
  private readonly inFlight = new Map<string, Promise<WideLiquidityBookSnapshotDTO | null>>();
  private readonly venueFailStreak = new Map<string, number>();
  private readonly venueCooldownUntilMs = new Map<string, number>();
  private workerCooldownUntilMs = 0;

  constructor(options?: { fetchFn?: FeedFetchFn }) {
    this.fetchFn = options?.fetchFn ?? ((input, init) => fetch(input, init));
  }

  public resetCache(): void {
    this.cache.clear();
    this.inFlight.clear();
    this.venueFailStreak.clear();
    this.venueCooldownUntilMs.clear();
    this.workerCooldownUntilMs = 0;
  }

  public resetCooldowns(): void {
    this.venueFailStreak.clear();
    this.venueCooldownUntilMs.clear();
    this.workerCooldownUntilMs = 0;
  }

  private putCache(baseAsset: string, snapshot: WideLiquidityBookSnapshotDTO): void {
    if (this.cache.has(baseAsset)) {
      this.cache.delete(baseAsset);
    } else if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    this.cache.set(baseAsset, { snapshot, fetchedAtMs: Date.now() });
  }

  private isVenueOnCooldown(venue: string, base: string): boolean {
    const key = `${venue}:${base}`;
    const until = this.venueCooldownUntilMs.get(key) ?? 0;
    if (until > Date.now()) return true;
    if (until > 0) {
      this.venueCooldownUntilMs.delete(key);
      this.venueFailStreak.delete(key);
    }
    return false;
  }

  private recordVenueOutcome(venue: string, base: string, ok: boolean): void {
    const key = `${venue}:${base}`;
    if (ok) {
      this.venueFailStreak.delete(key);
      this.venueCooldownUntilMs.delete(key);
      return;
    }
    if (!this.venueFailStreak.has(key) && this.venueFailStreak.size >= MAX_VENUE_FAILURE_KEYS) {
      const oldestStreak = this.venueFailStreak.keys().next().value;
      if (oldestStreak) this.venueFailStreak.delete(oldestStreak);
    }
    const streak = (this.venueFailStreak.get(key) ?? 0) + 1;
    this.venueFailStreak.set(key, streak);
    if (streak >= 2) {
      if (this.venueCooldownUntilMs.size >= MAX_VENUE_FAILURE_KEYS) {
        const oldest = this.venueCooldownUntilMs.keys().next().value;
        if (oldest) this.venueCooldownUntilMs.delete(oldest);
      }
      this.venueCooldownUntilMs.set(key, Date.now() + VENUE_FAIL_COOLDOWN_MS);
    }
  }

  private async fetchJson<T>(url: string, timeoutMs = 3_500): Promise<T | null> {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          // Required by Coinbase Exchange public API when called from Node.js / Electron Main Process
          'User-Agent': 'Insiderview-Desktop/1.0',
        },
        signal: controller?.signal,
      });
      if (!res || !res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async fetchBinance(base: string, limit: 1000 | 5000): Promise<DirectVenueResult | null> {
    if (this.isVenueOnCooldown('Binance', base)) return null;
    const timeoutMs = limit > 1000 ? 4_800 : 3_200;
    const sym = encodeURIComponent(`${base}USDT`);
    let raw = await this.fetchJson<{ bids?: unknown; asks?: unknown }>(
      `https://data-api.binance.vision/api/v3/depth?symbol=${sym}&limit=${limit}`,
      timeoutMs,
    );
    if (!raw) {
      raw = await this.fetchJson<{ bids?: unknown; asks?: unknown }>(
        `https://api.binance.com/api/v3/depth?symbol=${sym}&limit=${limit}`,
        timeoutMs,
      );
    }
    if (!raw) {
      this.recordVenueOutcome('Binance', base, false);
      return null;
    }
    const bids = parsePairs(raw.bids);
    const asks = parsePairs(raw.asks);
    const ok = bids.length > 0 || asks.length > 0;
    this.recordVenueOutcome('Binance', base, ok);
    return ok ? { venue: 'Binance', bids, asks, mid: bookMid(bids, asks) } : null;
  }

  private async fetchCoinbase(base: string): Promise<DirectVenueResult | null> {
    if (this.isVenueOnCooldown('Coinbase', base)) return null;
    const raw = await this.fetchJson<{ bids?: unknown; asks?: unknown }>(
      `https://api.exchange.coinbase.com/products/${encodeURIComponent(`${base}-USD`)}/book?level=2`,
      3_200,
    );
    if (!raw) {
      this.recordVenueOutcome('Coinbase', base, false);
      return null;
    }
    const bids = parsePairs(raw.bids);
    const asks = parsePairs(raw.asks);
    const ok = bids.length > 0 || asks.length > 0;
    this.recordVenueOutcome('Coinbase', base, ok);
    return ok ? { venue: 'Coinbase', bids, asks, mid: bookMid(bids, asks) } : null;
  }

  private async fetchKraken(base: string): Promise<DirectVenueResult | null> {
    if (this.isVenueOnCooldown('Kraken', base)) return null;
    const kr = KRAKEN_BASE_ALIAS[base] ?? base;
    const raw = await this.fetchJson<{
      result?: Record<string, { bids?: unknown; asks?: unknown }>;
    }>(
      `https://api.kraken.com/0/public/Depth?pair=${encodeURIComponent(`${kr}USD`)}&count=500`,
      3_200,
    );
    const k = raw?.result ? Object.keys(raw.result)[0] : undefined;
    const bids = k ? parsePairs(raw!.result![k]?.bids) : [];
    const asks = k ? parsePairs(raw!.result![k]?.asks) : [];
    const ok = bids.length > 0 || asks.length > 0;
    this.recordVenueOutcome('Kraken', base, ok);
    return ok ? { venue: 'Kraken', bids, asks, mid: bookMid(bids, asks) } : null;
  }

  private async fetchOkx(base: string): Promise<DirectVenueResult | null> {
    if (this.isVenueOnCooldown('OKX', base)) return null;
    const raw = await this.fetchJson<{ data?: Array<{ bids?: unknown; asks?: unknown }> }>(
      `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(`${base}-USDT`)}&sz=400`,
      3_200,
    );
    const b = Array.isArray(raw?.data) ? raw!.data[0] : null;
    const bids = b ? parsePairs(b.bids) : [];
    const asks = b ? parsePairs(b.asks) : [];
    const ok = bids.length > 0 || asks.length > 0;
    this.recordVenueOutcome('OKX', base, ok);
    return ok ? { venue: 'OKX', bids, asks, mid: bookMid(bids, asks) } : null;
  }

  private async fetchBitfinex(base: string): Promise<DirectVenueResult | null> {
    if (this.isVenueOnCooldown('Bitfinex', base)) return null;
    const bfx = BITFINEX_BASE_ALIAS[base] ?? base;
    const pair = `t${bfx}USD`;
    const p2 = await this.fetchJson<Array<[number, number, number]>>(
      `https://api-pub.bitfinex.com/v2/book/${encodeURIComponent(pair)}/P2?len=100`,
      3_200,
    );
    if (!Array.isArray(p2) || p2.length === 0) {
      this.recordVenueOutcome('Bitfinex', base, false);
      return null;
    }
    const bids: WideLiquidityBookLevelDTO[] = [];
    const asks: WideLiquidityBookLevelDTO[] = [];
    for (let i = 0; i < p2.length; i++) {
      const r = p2[i];
      if (!Array.isArray(r) || r.length < 3) continue;
      const p = Number(r[0]);
      const cnt = Number(r[1]);
      const amt = Number(r[2]);
      if (!Number.isFinite(p) || p <= 0 || cnt <= 0 || !Number.isFinite(amt) || amt === 0) {
        continue;
      }
      if (amt > 0) bids.push({ price: p, quantity: amt });
      else asks.push({ price: p, quantity: Math.abs(amt) });
    }
    const ok = bids.length > 0 || asks.length > 0;
    this.recordVenueOutcome('Bitfinex', base, ok);
    return ok ? { venue: 'Bitfinex', bids, asks, mid: bookMid(bids, asks) } : null;
  }

  private async fetchFromWorkerFallback(
    baseAsset: string,
  ): Promise<WideLiquidityBookSnapshotDTO | null> {
    if (Date.now() < this.workerCooldownUntilMs) return null;
    const workerOrigin = (getPinnedWorkerOrigins()[0] || DEFAULT_CLOUD_WORKER_ORIGIN).replace(
      /\/+$/,
      '',
    );
    const url = `${workerOrigin}/api/market/deep-book?symbol=${encodeURIComponent(`${baseAsset}USDT`)}`;
    const raw = await this.fetchJson<Partial<WideLiquidityBookSnapshotDTO> & { ok?: boolean }>(
      url,
      3_200,
    );
    if (
      raw?.ok &&
      Array.isArray(raw.bids) &&
      Array.isArray(raw.asks) &&
      typeof raw.midpoint === 'number' &&
      Number.isFinite(raw.midpoint) &&
      raw.midpoint > 0
    ) {
      const sanitizeSide = (rows: unknown[]): WideLiquidityBookLevelDTO[] => {
        const out: WideLiquidityBookLevelDTO[] = [];
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i] as Partial<WideLiquidityBookLevelDTO> | null;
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
        const safeMin =
          typeof raw.minPrice === 'number' && Number.isFinite(raw.minPrice) && raw.minPrice > 0
            ? raw.minPrice
            : bids.length > 0
              ? bids[bids.length - 1].price
              : raw.midpoint;
        const safeMax =
          typeof raw.maxPrice === 'number' && Number.isFinite(raw.maxPrice) && raw.maxPrice > 0
            ? raw.maxPrice
            : asks.length > 0
              ? asks[asks.length - 1].price
              : raw.midpoint;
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
          minPrice: safeMin,
          maxPrice: safeMax,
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
    this.workerCooldownUntilMs = Date.now() + WORKER_FAIL_COOLDOWN_MS;
    return null;
  }

  public async getWideBook(params: {
    instrumentId?: string;
    symbol?: string;
    dataProvider?: string;
    forceRefresh?: boolean;
  }): Promise<WideLiquidityBookSnapshotDTO | null> {
    const baseAsset = extractCryptoBaseForWideBook(params);
    if (!baseAsset) return null;

    const nowMs = Date.now();
    const cached = this.cache.get(baseAsset);
    if (!params.forceRefresh && cached && nowMs - cached.fetchedAtMs < WIDE_BOOK_TTL_MS) {
      return cached.snapshot;
    }

    const inflight = this.inFlight.get(baseAsset);
    if (inflight) return inflight;

    const task = (async (): Promise<WideLiquidityBookSnapshotDTO | null> => {
      try {
        // 1. Direct 5-venue parallel fetch from Electron Main Process (zero CORS, zero Worker hop,
        //    zero shared Worker IP rate limits, full 5/5 venues including Kraken & Coinbase!)
        const settled = await Promise.allSettled([
          this.fetchBinance(baseAsset, 1000),
          this.fetchCoinbase(baseAsset),
          this.fetchKraken(baseAsset),
          this.fetchOkx(baseAsset),
          this.fetchBitfinex(baseAsset),
        ]);
        const directBooks: DirectVenueResult[] = [];
        for (const s of settled) {
          if (s.status === 'fulfilled' && s.value) {
            directBooks.push(s.value);
          }
        }

        // Upgrade to Binance 5000 ONLY when 0 other venues responded (altcoin deep coverage)
        let binanceUpgraded5000 = false;
        if (directBooks.length === 1 && directBooks[0].venue === 'Binance') {
          const deepBin = await this.fetchBinance(baseAsset, 5000);
          if (deepBin) {
            directBooks[0] = deepBin;
            binanceUpgraded5000 = true;
          }
        }

        const merged = mergeWideVenueBooks(
          baseAsset,
          params.symbol || `${baseAsset}USDT`,
          directBooks,
          { binanceUpgraded5000 },
        );
        if (merged) {
          this.putCache(baseAsset, merged);
          return merged;
        }

        // 2. Fallback to pinned Cloudflare Worker if corporate firewall blocks direct exchanges
        const workerSnap = await this.fetchFromWorkerFallback(baseAsset);
        if (workerSnap) {
          this.putCache(baseAsset, workerSnap);
          return workerSnap;
        }

        return cached?.snapshot ?? null;
      } finally {
        this.inFlight.delete(baseAsset);
      }
    })();

    this.inFlight.set(baseAsset, task);
    return task;
  }
}
