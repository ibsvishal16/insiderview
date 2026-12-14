/**
 * Pure TypeScript CoinDCX Public HTTP REST Market Data Adapter (Zero WebSockets, Zero Python).
 *
 * Supports both:
 *  - CoinDCX Spot (`https://api.coindcx.com` + `https://public.coindcx.com`) — USDT, INR, USDC, BTC pairs
 *  - CoinDCX Futures (`https://api.coindcx.com/exchange/v1/derivatives/futures/...` + `https://public.coindcx.com/market_data/candlesticks?pcode=f`)
 *
 * Fetches:
 *  - Full active Spot + Futures instrument catalog (`markets_details` + `derivatives/futures/data/active_instruments`)
 *  - Historical & live candles (`candles` for Spot, `candlesticks?pcode=f` for Futures)
 *  - Recent executed trades for Time & Sales + Footprint + Whale detection
 *  - L2 Order Book snapshots (`orderbook` for Spot, `v3/orderbook/{pair}-futures/{depth}` for Futures)
 */

import type { StoredCandle, TimeSalesTick } from '../storage/types';
import {
  alignTimeframeBucketOpenMs,
  computeTimeframeBucketCloseMs,
  getTimeframeDurationMs,
  parseCanonicalTimeframe,
} from './timeframe-utils';
import type {
  CatalogInstrument,
  FeedCandleRequest,
  FeedFetchFn,
  FeedOrderBookRequest,
  FeedProviderStatus,
  FeedTradesRequest,
  MarketFeedAdapter,
  OrderBookLevelDTO,
  OrderBookSnapshotDTO,
} from './types';

export interface CoinDcxRestAdapterOptions {
  apiBaseUrl?: string;
  publicBaseUrl?: string;
  timeoutMs?: number;
  fetchFn?: FeedFetchFn;
  maxSpotSymbols?: number;
  maxFuturesSymbols?: number;
}

const DEFAULT_API_BASE_URL = 'https://api.coindcx.com';
const DEFAULT_PUBLIC_BASE_URL = 'https://public.coindcx.com';

// CoinDCX Spot `/market_data/candles` strictly accepts only: 1m, 15m, 1h, 1d (HTTP 422 BFF-SO-004 otherwise)
const COINDCX_SPOT_INTERVAL_MAP: Record<string, string> = {
  '1m': '1m',
  '3m': '1m',
  '5m': '1m',
  '15m': '15m',
  '30m': '15m',
  '1h': '1h',
  '2h': '1h',
  '4h': '1h',
  '6h': '1h',
  '8h': '1h',
  '12h': '1h',
  '1d': '1d',
  '1D': '1d',
  '3d': '1d',
  '3D': '1d',
  '1w': '1d',
  '1W': '1d',
  '1M': '1d',
};

// Verified live against CoinDCX Futures `/market_data/candlesticks`:
// Native resolutions: 1, 5, 15, 30, 60, 240, 480, 1D, 1w (lowercase!), 1M (120 and uppercase 1W return HTTP 400)
const COINDCX_FUTURES_RESOLUTION_MAP: Record<string, string> = {
  '1m': '1',
  '3m': '1',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '2h': '60',
  '4h': '240',
  '6h': '60',
  '8h': '480',
  '12h': '240',
  '1d': '1D',
  '1D': '1D',
  '3d': '1D',
  '3D': '1D',
  '1w': '1w',
  '1W': '1w',
  '1M': '1M',
};

const FUTURES_RESAMPLE_TARGET_MS: Record<string, { bucketMs: number; factor: number }> = {
  '3m': { bucketMs: 180_000, factor: 3 },
  '2h': { bucketMs: 7_200_000, factor: 2 },
  '6h': { bucketMs: 21_600_000, factor: 6 },
  '12h': { bucketMs: 43_200_000, factor: 3 },
  '3d': { bucketMs: 259_200_000, factor: 3 },
  '3D': { bucketMs: 259_200_000, factor: 3 },
};

const INTERVAL_DURATION_MS: Record<string, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '6h': 21_600_000,
  '8h': 28_800_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
  '1D': 86_400_000,
  '3d': 259_200_000,
  '3D': 259_200_000,
  '1w': 604_800_000,
  '1W': 604_800_000,
  '1M': 2_592_000_000,
};

function resolveFuturesResampleRule(timeframe: string): { bucketMs: number; factor: number } | null {
  const clean = timeframe.trim();
  if (FUTURES_RESAMPLE_TARGET_MS[clean]) return FUTURES_RESAMPLE_TARGET_MS[clean];
  const res = toCoinDcxFuturesResolution(clean);
  const resMsMap: Record<string, number> = {
    '1': 60_000,
    '5': 300_000,
    '15': 900_000,
    '30': 1_800_000,
    '60': 3_600_000,
    '240': 14_400_000,
    '480': 28_800_000,
    '1D': 86_400_000,
    '1w': 604_800_000,
    '1M': 2_592_000_000,
  };
  const sourceMs = resMsMap[res] ?? 60_000;
  const targetMs = getTimeframeDurationMs(clean);
  if (targetMs > sourceMs) {
    return { bucketMs: targetMs, factor: Math.max(1, Math.ceil(targetMs / sourceMs)) };
  }
  return null;
}

function alignBucketOpenMs(openTimeMs: number, timeframe: string, bucketMs: number): number {
  return alignTimeframeBucketOpenMs(openTimeMs, timeframe, bucketMs, 0);
}

const CORE_COINDCX_SEEDS: Array<{
  symbol: string;
  base: string;
  quote: string;
  spotPair: string;
  futuresPair?: string;
  pipSize: number;
  pricePrecision: number;
  quantityPrecision: number;
  futuresPipSize?: number;
  futuresPricePrecision?: number;
  futuresQuantityPrecision?: number;
}> = [
  { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', spotPair: 'B-BTC_USDT', futuresPair: 'B-BTC_USDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 5, futuresPipSize: 0.1, futuresPricePrecision: 1, futuresQuantityPrecision: 3 },
  { symbol: 'ETHUSDT', base: 'ETH', quote: 'USDT', spotPair: 'B-ETH_USDT', futuresPair: 'B-ETH_USDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 4, futuresPipSize: 0.01, futuresPricePrecision: 2, futuresQuantityPrecision: 3 },
  { symbol: 'SOLUSDT', base: 'SOL', quote: 'USDT', spotPair: 'B-SOL_USDT', futuresPair: 'B-SOL_USDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 3, futuresPipSize: 0.01, futuresPricePrecision: 2, futuresQuantityPrecision: 2 },
  { symbol: 'XRPUSDT', base: 'XRP', quote: 'USDT', spotPair: 'B-XRP_USDT', futuresPair: 'B-XRP_USDT', pipSize: 0.0001, pricePrecision: 4, quantityPrecision: 1 },
  { symbol: 'BNBUSDT', base: 'BNB', quote: 'USDT', spotPair: 'B-BNB_USDT', futuresPair: 'B-BNB_USDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 3, futuresPipSize: 0.01, futuresPricePrecision: 2, futuresQuantityPrecision: 2 },
  { symbol: 'DOGEUSDT', base: 'DOGE', quote: 'USDT', spotPair: 'B-DOGE_USDT', futuresPair: 'B-DOGE_USDT', pipSize: 0.00001, pricePrecision: 5, quantityPrecision: 0 },
  { symbol: 'ADAUSDT', base: 'ADA', quote: 'USDT', spotPair: 'B-ADA_USDT', futuresPair: 'B-ADA_USDT', pipSize: 0.0001, pricePrecision: 4, quantityPrecision: 1, futuresPipSize: 0.0001, futuresPricePrecision: 4, futuresQuantityPrecision: 0 },
  { symbol: 'SUIUSDT', base: 'SUI', quote: 'USDT', spotPair: 'B-SUI_USDT', futuresPair: 'B-SUI_USDT', pipSize: 0.0001, pricePrecision: 4, quantityPrecision: 1 },
  { symbol: 'AVAXUSDT', base: 'AVAX', quote: 'USDT', spotPair: 'B-AVAX_USDT', futuresPair: 'B-AVAX_USDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2, futuresPipSize: 0.001, futuresPricePrecision: 3, futuresQuantityPrecision: 0 },
  { symbol: 'LINKUSDT', base: 'LINK', quote: 'USDT', spotPair: 'B-LINK_USDT', futuresPair: 'B-LINK_USDT', pipSize: 0.001, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'BTCINR', base: 'BTC', quote: 'INR', spotPair: 'I-BTC_INR', pipSize: 1, pricePrecision: 0, quantityPrecision: 5 },
  { symbol: 'ETHINR', base: 'ETH', quote: 'INR', spotPair: 'I-ETH_INR', pipSize: 0.1, pricePrecision: 1, quantityPrecision: 4 },
  { symbol: 'SOLINR', base: 'SOL', quote: 'INR', spotPair: 'I-SOL_INR', pipSize: 0.1, pricePrecision: 1, quantityPrecision: 3 },
  { symbol: 'USDTINR', base: 'USDT', quote: 'INR', spotPair: 'I-USDT_INR', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
];

export interface ResolvedCoinDcxTarget {
  productType: 'SPOT' | 'FUTURES';
  provider: 'COINDCX_SPOT' | 'COINDCX_FUTURES';
  symbol: string;
  pair: string;
  instrumentId: string;
}

function inferPairFromSymbol(symbol: string, productType: 'SPOT' | 'FUTURES'): string {
  const clean = symbol.trim().toUpperCase().replace(/(\.P|-PERP|_PERP)$/i, '');
  if (/^[A-Z]{1,3}-[A-Z0-9]+_[A-Z0-9]+$/.test(clean)) {
    return clean;
  }
  const quotes = ['USDT', 'INR', 'USDC', 'BTC', 'ETH'];
  for (const q of quotes) {
    if (clean.endsWith(q) && clean.length > q.length) {
      const base = clean.slice(0, -q.length).replace(/[_/-]+$/, '');
      const prefix = q === 'INR' && productType === 'SPOT' ? 'I' : 'B';
      return `${prefix}-${base}_${q}`;
    }
  }
  return `B-${clean}_USDT`;
}

function parsePairToSymbol(pair: string): { symbol: string; base: string; quote: string } {
  const clean = pair.trim().toUpperCase();
  const withoutPrefix = clean.includes('-') ? clean.slice(clean.indexOf('-') + 1) : clean;
  if (withoutPrefix.includes('_')) {
    const [base, quote] = withoutPrefix.split('_');
    return {
      symbol: `${base}${quote}`,
      base: base || withoutPrefix,
      quote: quote || 'USDT',
    };
  }
  const quotes = ['USDT', 'INR', 'USDC', 'BTC', 'ETH'];
  for (const q of quotes) {
    if (withoutPrefix.endsWith(q) && withoutPrefix.length > q.length) {
      return {
        symbol: withoutPrefix,
        base: withoutPrefix.slice(0, -q.length),
        quote: q,
      };
    }
  }
  return { symbol: withoutPrefix, base: withoutPrefix, quote: 'USDT' };
}

export function resolveCoinDcxTarget(
  instrumentIdOrSymbol: string,
  explicitProductType?: string,
  knownPair?: string,
): ResolvedCoinDcxTarget {
  const raw = instrumentIdOrSymbol.trim().toUpperCase();
  let productType: 'SPOT' | 'FUTURES' =
    explicitProductType?.toUpperCase() === 'FUTURES' ? 'FUTURES' : 'SPOT';
  let tail = raw;

  if (raw.startsWith('COINDCX_FUTURES:')) {
    productType = 'FUTURES';
    tail = raw.slice('COINDCX_FUTURES:'.length);
  } else if (raw.startsWith('COINDCX_SPOT:')) {
    productType = 'SPOT';
    tail = raw.slice('COINDCX_SPOT:'.length);
  } else if (raw.startsWith('COINDCX:FUTURES:')) {
    productType = 'FUTURES';
    tail = raw.slice('COINDCX:FUTURES:'.length);
  } else if (raw.startsWith('COINDCX:SPOT:')) {
    productType = 'SPOT';
    tail = raw.slice('COINDCX:SPOT:'.length);
  } else if (raw.startsWith('COINDCX:')) {
    tail = raw.slice('COINDCX:'.length);
  }

  if (tail.endsWith('.P') || tail.endsWith('-PERP') || tail.endsWith('_PERP')) {
    productType = 'FUTURES';
    tail = tail.replace(/(\.P|-PERP|_PERP)$/i, '');
  }

  let pair = knownPair ? knownPair.trim().toUpperCase() : '';
  let symbol: string;
  if (/^[A-Z]{1,3}-[A-Z0-9]+_[A-Z0-9]+$/.test(tail)) {
    pair = pair || tail;
    symbol = parsePairToSymbol(tail).symbol;
  } else {
    symbol = tail.replace(/[/\-\s_]/g, '');
    pair = pair || inferPairFromSymbol(symbol, productType);
  }

  const provider = productType === 'FUTURES' ? 'COINDCX_FUTURES' : 'COINDCX_SPOT';
  const instrumentId = `${provider}:${symbol}`;
  return { productType, provider, symbol, pair, instrumentId };
}

export function toCoinDcxSpotInterval(timeframe: string): string {
  const clean = timeframe.trim();
  if (COINDCX_SPOT_INTERVAL_MAP[clean]) return COINDCX_SPOT_INTERVAL_MAP[clean];
  const norm = clean === '1d' ? '1D' : clean === '3d' ? '3D' : clean === '1w' ? '1W' : clean;
  const parsed = parseCanonicalTimeframe(norm);
  if (!parsed) return '1m';
  if (parsed.unit === 'D' || parsed.unit === 'W' || parsed.unit === 'M') return '1d';
  if (parsed.unit === 'h') return '1h';
  if (parsed.unit === 'm') {
    if (parsed.count % 60 === 0) return '1h';
    if (parsed.count % 15 === 0) return '15m';
    return '1m';
  }
  return '1m';
}

export function toCoinDcxFuturesResolution(timeframe: string): string {
  const clean = timeframe.trim();
  if (COINDCX_FUTURES_RESOLUTION_MAP[clean]) return COINDCX_FUTURES_RESOLUTION_MAP[clean];
  const norm = clean === '1d' ? '1D' : clean === '3d' ? '3D' : clean === '1w' ? '1W' : clean;
  const parsed = parseCanonicalTimeframe(norm);
  if (!parsed) return '1';
  if (parsed.unit === 'M') return '1M';
  if (parsed.unit === 'W') return '1w';
  if (parsed.unit === 'D') return '1D';
  if (parsed.unit === 'h') {
    if (parsed.count % 8 === 0) return '480';
    if (parsed.count % 4 === 0) return '240';
    return '60';
  }
  if (parsed.unit === 'm') {
    if (parsed.count % 60 === 0) return '60';
    if (parsed.count % 30 === 0) return '30';
    if (parsed.count % 15 === 0) return '15';
    if (parsed.count % 5 === 0) return '5';
    return '1';
  }
  return '1';
}

function normalizeEpochMs(ts: number): number {
  if (!Number.isFinite(ts) || ts <= 0) return 0;
  return ts < 1e12 ? Math.round(ts * 1000) : Math.round(ts);
}

function aggregateOrderBookMapOrTuples(
  rawSide: Record<string, string | number> | Array<[string | number, string | number]> | undefined,
  side: 'BID' | 'ASK',
  aggregationStep: number,
  maxLevels: number,
): { levels: OrderBookLevelDTO[]; rawCount: number } {
  const entries: Array<[number, number]> = [];
  if (Array.isArray(rawSide)) {
    for (const row of rawSide) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const p = Number(row[0]);
      const q = Number(row[1]);
      if (Number.isFinite(p) && Number.isFinite(q) && p > 0 && q > 0) {
        entries.push([p, q]);
      }
    }
  } else if (rawSide && typeof rawSide === 'object') {
    for (const [priceKey, qtyVal] of Object.entries(rawSide)) {
      const p = Number(priceKey);
      const q = Number(qtyVal);
      if (Number.isFinite(p) && Number.isFinite(q) && p > 0 && q > 0) {
        entries.push([p, q]);
      }
    }
  }

  const buckets = new Map<number, number>();
  const useStep = Number.isFinite(aggregationStep) && aggregationStep > 0;
  for (const [price, qty] of entries) {
    const bucketPrice = useStep
      ? side === 'BID'
        ? Math.floor(price / aggregationStep) * aggregationStep
        : Math.ceil(price / aggregationStep) * aggregationStep
      : price;
    const rounded = Number(bucketPrice.toFixed(8));
    buckets.set(rounded, (buckets.get(rounded) ?? 0) + qty);
  }

  const sorted = Array.from(buckets.entries())
    .sort((a, b) => (side === 'BID' ? b[0] - a[0] : a[0] - b[0]))
    .slice(0, maxLevels);

  let cumulative = 0;
  const levels = sorted.map(([price, quantity]) => {
    cumulative += quantity;
    return { price, quantity, total: cumulative };
  });
  return { levels, rawCount: entries.length };
}

export class CoinDcxRestAdapter implements MarketFeedAdapter {
  public readonly id = 'COINDCX';
  private readonly apiBaseUrl: string;
  private readonly publicBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: FeedFetchFn;
  private readonly maxSpotSymbols: number;
  private readonly maxFuturesSymbols: number;

  private readonly pairLookup = new Map<string, string>();
  private readonly snapshotCounters = new Map<string, number>();
  private readonly pollCache = new Map<string, { candles: StoredCandle[]; fetchedAtMs: number }>();
  private readonly inFlightCandles = new Map<string, Promise<StoredCandle[]>>();

  public resetCircuitBreakers(): void {
    // CoinDCX uses single gateway + automatic fast retry; method clears nothing destructive while satisfying adapter contract
  }

  private spotStats = {
    status: 'READY' as FeedProviderStatus['status'],
    lastSyncAt: null as string | null,
    lastError: null as string | null,
    instrumentCount: CORE_COINDCX_SEEDS.length,
    requestsSucceeded: 0,
    requestsFailed: 0,
  };
  private futuresStats = {
    status: 'READY' as FeedProviderStatus['status'],
    lastSyncAt: null as string | null,
    lastError: null as string | null,
    instrumentCount: CORE_COINDCX_SEEDS.filter((s) => Boolean(s.futuresPair)).length,
    requestsSucceeded: 0,
    requestsFailed: 0,
  };

  constructor(options?: CoinDcxRestAdapterOptions) {
    this.apiBaseUrl = (options?.apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
    this.publicBaseUrl = (options?.publicBaseUrl || DEFAULT_PUBLIC_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = Math.max(1_500, options?.timeoutMs ?? 5_000);
    this.fetchFn = options?.fetchFn ?? ((input, init) => fetch(input, init));
    this.maxSpotSymbols = Math.max(20, options?.maxSpotSymbols ?? 1_500);
    this.maxFuturesSymbols = Math.max(20, options?.maxFuturesSymbols ?? 600);

    for (const seed of CORE_COINDCX_SEEDS) {
      this.pairLookup.set(`COINDCX_SPOT:${seed.symbol}`, seed.spotPair);
      if (seed.futuresPair) {
        this.pairLookup.set(`COINDCX_FUTURES:${seed.symbol}`, seed.futuresPair);
      }
    }
  }

  /**
   * Hydrate exact exchange `providerPair` mappings (e.g. `KC-PEPE_USDT`, `I-CELO_INR`)
   * from SQLite catalog on cold start so non-`B-` pairs work immediately before remote refresh.
   */
  public hydratePairs(instruments: readonly Pick<CatalogInstrument, 'id' | 'providerPair'>[]): void {
    for (const inst of instruments) {
      if (inst.id && inst.providerPair) {
        this.pairLookup.set(inst.id.trim().toUpperCase(), inst.providerPair.trim().toUpperCase());
      }
    }
  }

  public canHandle(instrumentIdOrSymbol: string): boolean {
    const raw = instrumentIdOrSymbol.trim().toUpperCase();
    if (!raw) return false;
    return (
      raw.startsWith('COINDCX:') ||
      raw.startsWith('COINDCX_SPOT:') ||
      raw.startsWith('COINDCX_FUTURES:')
    );
  }

  public getDefaultInstruments(): CatalogInstrument[] {
    const nowIso = new Date().toISOString();
    const items: CatalogInstrument[] = [];

    for (const seed of CORE_COINDCX_SEEDS) {
      items.push({
        id: `COINDCX_SPOT:${seed.symbol}`,
        symbol: seed.symbol,
        displayName: `${seed.base}/${seed.quote} Spot (CoinDCX)`,
        assetCategory: 'CRYPTO',
        baseCurrency: seed.base,
        quoteCurrency: seed.quote,
        dataProvider: 'COINDCX_SPOT',
        productType: 'SPOT',
        providerSymbol: seed.symbol,
        providerPair: seed.spotPair,
        marginCurrency: null,
        pipSize: seed.pipSize,
        pricePrecision: seed.pricePrecision,
        quantityPrecision: seed.quantityPrecision,
        isActive: true,
        feedStatus: 'READY',
        lastDiscoveredAt: nowIso,
      });

      if (seed.futuresPair) {
        items.push({
          id: `COINDCX_FUTURES:${seed.symbol}`,
          symbol: seed.symbol,
          displayName: `${seed.base}/${seed.quote} Perp (CoinDCX)`,
          assetCategory: 'CRYPTO',
          baseCurrency: seed.base,
          quoteCurrency: seed.quote,
          dataProvider: 'COINDCX_FUTURES',
          productType: 'FUTURES',
          providerSymbol: seed.symbol,
          providerPair: seed.futuresPair,
          marginCurrency: seed.quote,
          pipSize: seed.futuresPipSize ?? seed.pipSize,
          pricePrecision: seed.futuresPricePrecision ?? seed.pricePrecision,
          quantityPrecision: seed.futuresQuantityPrecision ?? seed.quantityPrecision,
          isActive: true,
          feedStatus: 'READY',
          lastDiscoveredAt: nowIso,
        });
      }
    }
    return items;
  }

  private async fetchJson<T>(url: string, stats: typeof this.spotStats): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const resp = await this.fetchFn(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (!resp.ok) {
          const httpErr = new Error(`HTTP ${resp.status} ${resp.statusText}`);
          if (resp.status === 400 || resp.status === 401 || resp.status === 403 || resp.status === 404) {
            clearTimeout(timer);
            stats.requestsFailed += 1;
            stats.status = 'DEGRADED';
            stats.lastError = httpErr.message;
            throw httpErr;
          }
          throw httpErr;
        }
        const data = (await resp.json()) as T;
        stats.requestsSucceeded += 1;
        stats.status = 'OK';
        stats.lastError = null;
        return data;
      } catch (err) {
        lastErr = err;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
      } finally {
        clearTimeout(timer);
      }
    }
    stats.requestsFailed += 1;
    stats.status = 'DEGRADED';
    stats.lastError = lastErr instanceof Error ? lastErr.message : String(lastErr);
    throw lastErr;
  }

  public async fetchInstruments(): Promise<CatalogInstrument[]> {
    const [spotRes, futRes] = await Promise.allSettled([
      this.fetchSpotInstruments(),
      this.fetchFuturesInstruments(),
    ]);

    const merged: CatalogInstrument[] = [];
    if (spotRes.status === 'fulfilled') merged.push(...spotRes.value);
    if (futRes.status === 'fulfilled') merged.push(...futRes.value);

    if (merged.length === 0) {
      return this.getDefaultInstruments();
    }
    return merged;
  }

  private async fetchSpotInstruments(): Promise<CatalogInstrument[]> {
    type MarketDetailRow = {
      coindcx_name?: string;
      base_currency_short_name?: string;
      target_currency_short_name?: string;
      target_currency_name?: string;
      pair?: string;
      status?: string;
      base_currency_precision?: number;
      target_currency_precision?: number;
      step?: number;
    };

    const rows = await this.fetchJson<MarketDetailRow[]>(
      `${this.apiBaseUrl}/exchange/v1/markets_details`,
      this.spotStats,
    );
    const nowIso = new Date().toISOString();
    const out: CatalogInstrument[] = [];
    const seen = new Set<string>();

    const allowedQuotes = new Set(['USDT', 'INR', 'USDC', 'BTC']);
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row.status && row.status.toLowerCase() !== 'active') continue;
      const symbol = (row.coindcx_name || '').trim().toUpperCase();
      const pair = (row.pair || '').trim().toUpperCase();
      if (!symbol || !pair || seen.has(symbol)) continue;

      // CoinDCX convention: target_currency is the asset (BTC), base_currency is the quote (USDT / INR)
      const baseCurrency = (row.target_currency_short_name || parsePairToSymbol(pair).base).trim().toUpperCase();
      const quoteCurrency = (row.base_currency_short_name || parsePairToSymbol(pair).quote).trim().toUpperCase();
      if (!allowedQuotes.has(quoteCurrency)) continue;

      const pricePrecision =
        typeof row.base_currency_precision === 'number' && Number.isFinite(row.base_currency_precision)
          ? Math.max(0, Math.min(8, Math.round(row.base_currency_precision)))
          : quoteCurrency === 'INR'
            ? 2
            : 4;
      const quantityPrecision =
        typeof row.target_currency_precision === 'number' && Number.isFinite(row.target_currency_precision)
          ? Math.max(0, Math.min(8, Math.round(row.target_currency_precision)))
          : 4;
      const pipSize = Number((10 ** -pricePrecision).toFixed(pricePrecision));

      seen.add(symbol);
      const id = `COINDCX_SPOT:${symbol}`;
      this.pairLookup.set(id, pair);
      out.push({
        id,
        symbol,
        displayName: `${baseCurrency}/${quoteCurrency} Spot (CoinDCX)`,
        assetCategory: 'CRYPTO',
        baseCurrency,
        quoteCurrency,
        dataProvider: 'COINDCX_SPOT',
        productType: 'SPOT',
        providerSymbol: symbol,
        providerPair: pair,
        marginCurrency: null,
        pipSize,
        pricePrecision,
        quantityPrecision,
        isActive: true,
        feedStatus: 'LIVE',
        lastDiscoveredAt: nowIso,
      });
    }

    // Prioritize USDT & INR popular coins first so catalog cap preserves all top pairs
    const quoteOrder: Record<string, number> = { USDT: 0, INR: 1, USDC: 2, BTC: 3 };
    out.sort((a, b) => {
      const qa = quoteOrder[a.quoteCurrency] ?? 9;
      const qb = quoteOrder[b.quoteCurrency] ?? 9;
      if (qa !== qb) return qa - qb;
      return a.symbol.localeCompare(b.symbol);
    });

    const capped = out.slice(0, this.maxSpotSymbols);
    this.spotStats.instrumentCount = capped.length;
    this.spotStats.lastSyncAt = nowIso;
    return capped;
  }

  private async fetchFuturesInstruments(): Promise<CatalogInstrument[]> {
    // Verified live: bare `/active_instruments` returns HTTP 200 with all ~506 active perpetuals
    // (multiple `margin_currency_short_name[]` query params trigger Cloudflare WAF HTTP 403).
    const url = `${this.apiBaseUrl}/exchange/v1/derivatives/futures/data/active_instruments`;
    const payload = await this.fetchJson<Array<string | { pair?: string; instrument?: string; symbol?: string }>>(
      url,
      this.futuresStats,
    );
    const nowIso = new Date().toISOString();
    const out: CatalogInstrument[] = [];
    const seen = new Set<string>();

    for (const entry of Array.isArray(payload) ? payload : []) {
      const rawPair =
        typeof entry === 'string'
          ? entry
          : entry?.pair || entry?.instrument || entry?.symbol || '';
      const pair = rawPair.trim().toUpperCase();
      if (!pair) continue;

      const parsed = parsePairToSymbol(pair);
      if (!parsed.symbol || seen.has(parsed.symbol)) continue;
      seen.add(parsed.symbol);

      const id = `COINDCX_FUTURES:${parsed.symbol}`;
      this.pairLookup.set(id, pair);
      const seedMatch = CORE_COINDCX_SEEDS.find((s) => s.symbol === parsed.symbol);
      const pricePrecision =
        seedMatch?.futuresPricePrecision ??
        seedMatch?.pricePrecision ??
        (parsed.quote === 'INR' ? 2 : 4);
      const pipSize =
        seedMatch?.futuresPipSize ??
        seedMatch?.pipSize ??
        Number((10 ** -pricePrecision).toFixed(pricePrecision));

      out.push({
        id,
        symbol: parsed.symbol,
        displayName: `${parsed.base}/${parsed.quote} Perp (CoinDCX)`,
        assetCategory: 'CRYPTO',
        baseCurrency: parsed.base,
        quoteCurrency: parsed.quote,
        dataProvider: 'COINDCX_FUTURES',
        productType: 'FUTURES',
        providerSymbol: parsed.symbol,
        providerPair: pair,
        marginCurrency: parsed.quote,
        pipSize,
        pricePrecision,
        quantityPrecision: seedMatch?.futuresQuantityPrecision ?? seedMatch?.quantityPrecision ?? 3,
        isActive: true,
        feedStatus: 'LIVE',
        lastDiscoveredAt: nowIso,
      });
    }

    const priorityMap = new Map(CORE_COINDCX_SEEDS.map((s, idx) => [s.symbol, idx]));
    out.sort((a, b) => {
      const pa = priorityMap.get(a.symbol) ?? 999;
      const pb = priorityMap.get(b.symbol) ?? 999;
      if (pa !== pb) return pa - pb;
      return a.symbol.localeCompare(b.symbol);
    });

    const capped = out.slice(0, this.maxFuturesSymbols);
    this.futuresStats.instrumentCount = capped.length;
    this.futuresStats.lastSyncAt = nowIso;
    return capped;
  }

  private resolveRequestTarget(instrumentId: string, symbol: string): ResolvedCoinDcxTarget {
    const initial = resolveCoinDcxTarget(instrumentId || symbol);
    const knownPair = this.pairLookup.get(initial.instrumentId);
    if (knownPair && knownPair !== initial.pair) {
      return { ...initial, pair: knownPair };
    }
    return initial;
  }

  public async fetchCandles(req: FeedCandleRequest): Promise<StoredCandle[]> {
    const target = this.resolveRequestTarget(req.instrumentId, req.symbol);
    const maxPerRequest = target.productType === 'FUTURES' ? 15_000 : 1_000;
    const limit = Math.max(1, Math.min(maxPerRequest, Math.floor(req.limit ?? 500)));
    const isLivePoll =
      (!req.startTimeMs || req.startTimeMs <= 0) &&
      (!req.endTimeMs || req.endTimeMs <= 0) &&
      limit <= 10;
    const pollCacheKey = `${target.instrumentId}::${req.timeframe}`;
    const flightKey = `${pollCacheKey}::${isLivePoll ? 'poll' : `${limit}:${req.startTimeMs ?? 0}:${req.endTimeMs ?? 0}`}`;

    const existingFlight = this.inFlightCandles.get(flightKey);
    if (existingFlight) {
      const res = await existingFlight;
      return res.slice(-limit);
    }

    const promise = (async (): Promise<StoredCandle[]> => {
      try {
        const result = await this.executeFetchCandles(req, target, limit);
        if (isLivePoll && result.length > 0) {
          if (this.pollCache.size >= 64) {
            const oldest = this.pollCache.keys().next().value;
            if (oldest !== undefined) this.pollCache.delete(oldest);
          }
          this.pollCache.set(pollCacheKey, { candles: result, fetchedAtMs: Date.now() });
        }
        return result;
      } catch (err) {
        if (isLivePoll) {
          const stale = this.pollCache.get(pollCacheKey);
          if (stale && stale.candles.length > 0 && Date.now() - stale.fetchedAtMs < 30_000) {
            return stale.candles.slice(-limit);
          }
        }
        throw err;
      }
    })().finally(() => {
      this.inFlightCandles.delete(flightKey);
    });

    this.inFlightCandles.set(flightKey, promise);
    return await promise;
  }

  private async executeFetchCandles(
    req: FeedCandleRequest,
    target: ReturnType<CoinDcxRestAdapter['resolveRequestTarget']>,
    limit: number,
  ): Promise<StoredCandle[]> {
    const cleanTf = req.timeframe.trim();
    const parsedTf = parseCanonicalTimeframe(
      cleanTf === '1d' ? '1D' : cleanTf === '3d' ? '3D' : cleanTf === '1w' ? '1W' : cleanTf,
    );
    // CoinDCX REST API only provides >= 1m candles (no tick or sub-minute 1s klines)
    if (parsedTf && (parsedTf.unit === 'T' || parsedTf.unit === 's')) {
      return [];
    }
    const futuresResampleRule = resolveFuturesResampleRule(cleanTf);
    const stats = target.productType === 'FUTURES' ? this.futuresStats : this.spotStats;
    const nowMs = Date.now();
    const spotInterval = toCoinDcxSpotInterval(cleanTf);
    const spotSourceBarMs = INTERVAL_DURATION_MS[spotInterval] ?? getTimeframeDurationMs(spotInterval);
    const targetBarMs = INTERVAL_DURATION_MS[cleanTf] ?? getTimeframeDurationMs(cleanTf);
    const spotResampleFactor = Math.max(1, Math.ceil(targetBarMs / Math.max(1, spotSourceBarMs)));
    const futuresResampleFactor = futuresResampleRule ? futuresResampleRule.factor : 1;
    const futuresSourceBarMs = futuresResampleRule
      ? Math.max(60_000, Math.round(futuresResampleRule.bucketMs / futuresResampleRule.factor))
      : targetBarMs;

    let rawRows: Array<{
      time: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
    }> = [];
    let fetchedFromFutures = false;

    if (target.productType === 'FUTURES') {
      const resolution = toCoinDcxFuturesResolution(cleanTf);
      const futuresFetchLimit = Math.min(15_500, limit * futuresResampleFactor + futuresResampleFactor + 2);
      const toSec = Math.floor((req.endTimeMs && req.endTimeMs > 0 ? req.endTimeMs : nowMs) / 1000);
      const defaultFromSec = Math.max(0, toSec - Math.ceil((futuresSourceBarMs * (futuresFetchLimit + 2)) / 1000));
      const fromSec =
        req.startTimeMs && req.startTimeMs > 0
          ? Math.max(defaultFromSec, Math.floor(req.startTimeMs / 1000))
          : defaultFromSec;

      const qs = new URLSearchParams({
        pair: target.pair,
        from: String(fromSec),
        to: String(toSec),
        resolution,
        pcode: 'f',
      });

      try {
        const resp = await this.fetchJson<
          | Array<Record<string, unknown>>
          | { data?: Array<Record<string, unknown>>; t?: number[]; o?: number[]; h?: number[]; l?: number[]; c?: number[]; v?: number[] }
        >(`${this.publicBaseUrl}/market_data/candlesticks?${qs.toString()}`, stats);
        rawRows = this.parseCandlePayload(resp);
        if (rawRows.length > 0) {
          fetchedFromFutures = true;
        }
      } catch {
        rawRows = [];
      }
    }

    // Spot endpoint (also used as fallback if futures candlesticks returned empty)
    if (rawRows.length === 0) {
      const totalSpotNeeded = Math.min(4_000, limit * spotResampleFactor + spotResampleFactor + 2);
      const hasEnd = typeof req.endTimeMs === 'number' && Number.isFinite(req.endTimeMs) && req.endTimeMs > 0;
      const hasStart = typeof req.startTimeMs === 'number' && Number.isFinite(req.startTimeMs) && req.startTimeMs > 0;
      if (totalSpotNeeded <= 1_000) {
        const spotFetchLimit = Math.min(1_000, totalSpotNeeded);
        const qs = new URLSearchParams({
          pair: target.pair,
          interval: spotInterval,
          limit: String(spotFetchLimit),
        });
        if (hasEnd) {
          const endMs = Math.floor(req.endTimeMs!);
          // CoinDCX Spot `/market_data/candles` ignores `endTime` unless `startTime` is also supplied!
          const startMs = hasStart
            ? Math.floor(req.startTimeMs!)
            : Math.max(0, endMs - spotSourceBarMs * (spotFetchLimit + 4));
          qs.set('startTime', String(startMs));
          qs.set('endTime', String(endMs));
        } else if (hasStart) {
          qs.set('startTime', String(Math.floor(req.startTimeMs!)));
        }
        const resp = await this.fetchJson<Array<Record<string, unknown>>>(
          `${this.publicBaseUrl}/market_data/candles?${qs.toString()}`,
          stats,
        );
        rawRows = this.parseCandlePayload(resp);
      } else {
        const pageCount = Math.min(4, Math.ceil(totalSpotNeeded / 1_000));
        let cursorEndMs = hasEnd ? Math.floor(req.endTimeMs!) : nowMs;
        const minBoundMs = hasStart ? Math.floor(req.startTimeMs!) : 0;
        let firstSpotErr: unknown = null;
        const pagePromises: Promise<typeof rawRows>[] = [];
        for (let p = 0; p < pageCount; p += 1) {
          if (cursorEndMs <= 0 || (hasStart && cursorEndMs < minBoundMs)) break;
          const cursorStartMs = Math.max(minBoundMs, cursorEndMs - spotSourceBarMs * 1_000);
          const qs = new URLSearchParams({
            pair: target.pair,
            interval: spotInterval,
            limit: '1000',
            startTime: String(cursorStartMs),
            endTime: String(cursorEndMs),
          });
          pagePromises.push(
            this.fetchJson<Array<Record<string, unknown>>>(
              `${this.publicBaseUrl}/market_data/candles?${qs.toString()}`,
              stats,
            )
              .then((r) => this.parseCandlePayload(r))
              .catch((err: unknown) => {
                if (firstSpotErr === null) firstSpotErr = err;
                return [];
              }),
          );
          cursorEndMs = cursorStartMs - 1;
        }
        const pages = await Promise.all(pagePromises);
        rawRows = pages.flat();
        if (rawRows.length === 0 && firstSpotErr !== null) {
          throw firstSpotErr;
        }
      }
    }

    const needsResample = fetchedFromFutures
      ? Boolean(futuresResampleRule && futuresResampleRule.factor > 1)
      : targetBarMs > spotSourceBarMs || spotResampleFactor > 1;

    // Deduplicate overlapping timestamps across Spot multi-page windows before resampling so volume is never double-counted
    const dedupRawByOpenMs = new Map<
      number,
      { time: number; open: number; high: number; low: number; close: number; volume: number; openTimeMs: number }
    >();
    for (const row of rawRows) {
      const openTimeMs = normalizeEpochMs(row.time);
      if (
        openTimeMs > 0 &&
        Number.isFinite(row.open) &&
        Number.isFinite(row.high) &&
        Number.isFinite(row.low) &&
        Number.isFinite(row.close) &&
        row.close > 0
      ) {
        dedupRawByOpenMs.set(openTimeMs, { ...row, openTimeMs });
      }
    }
    const normalizedRows = Array.from(dedupRawByOpenMs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
    const byOpenMs = new Map<number, StoredCandle>();

    for (const row of normalizedRows) {
      const bucketOpenMs = needsResample
        ? alignBucketOpenMs(row.openTimeMs, cleanTf, targetBarMs)
        : row.openTimeMs;
      const closeTimeMs = computeTimeframeBucketCloseMs(bucketOpenMs, cleanTf, targetBarMs);
      const existing = byOpenMs.get(bucketOpenMs);
      if (!existing || !needsResample) {
        byOpenMs.set(bucketOpenMs, {
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: target.provider,
          productType: target.productType,
          timeframe: req.timeframe,
          openTimeMs: bucketOpenMs,
          open: row.open,
          high: Math.max(row.high, row.open, row.close),
          low: Math.min(row.low, row.open, row.close),
          close: row.close,
          volume: Math.max(0, Number.isFinite(row.volume) ? row.volume : 0),
          isComplete: closeTimeMs <= nowMs,
          source: 'coindcx_rest',
          updatedAtMs: nowMs,
        });
      } else {
        existing.high = Math.max(existing.high, row.high, row.open, row.close);
        existing.low = Math.min(existing.low, row.low, row.open, row.close);
        existing.close = row.close;
        existing.volume += Math.max(0, Number.isFinite(row.volume) ? row.volume : 0);
        existing.isComplete = closeTimeMs <= nowMs;
      }
    }

    return Array.from(byOpenMs.values())
      .sort((a, b) => a.openTimeMs - b.openTimeMs)
      .slice(-limit);
  }

  private parseCandlePayload(
    payload:
      | Array<Record<string, unknown>>
      | {
          data?: Array<Record<string, unknown>>;
          t?: number[];
          o?: number[];
          h?: number[];
          l?: number[];
          c?: number[];
          v?: number[];
        }
      | null
      | undefined,
  ): Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }> {
    if (!payload) return [];
    if (!Array.isArray(payload) && Array.isArray(payload.t) && Array.isArray(payload.c)) {
      const out = [];
      for (let i = 0; i < payload.t.length; i++) {
        out.push({
          time: Number(payload.t[i]),
          open: Number(payload.o?.[i] ?? payload.c[i]),
          high: Number(payload.h?.[i] ?? payload.c[i]),
          low: Number(payload.l?.[i] ?? payload.c[i]),
          close: Number(payload.c[i]),
          volume: Number(payload.v?.[i] ?? 0),
        });
      }
      return out;
    }

    const list = Array.isArray(payload) ? payload : Array.isArray(payload.data) ? payload.data : [];
    return list.map((item) => ({
      time: Number(item.time ?? item.t ?? item.openTime ?? 0),
      open: Number(item.open ?? item.o ?? 0),
      high: Number(item.high ?? item.h ?? 0),
      low: Number(item.low ?? item.l ?? 0),
      close: Number(item.close ?? item.c ?? 0),
      volume: Number(item.volume ?? item.v ?? 0),
    }));
  }

  public async fetchRecentTrades(req: FeedTradesRequest): Promise<TimeSalesTick[]> {
    const target = this.resolveRequestTarget(req.instrumentId, req.symbol);
    const limit = Math.max(1, Math.min(100, Math.floor(req.limit ?? 50)));
    const stats = target.productType === 'FUTURES' ? this.futuresStats : this.spotStats;

    type RawTrade = {
      p?: number | string;
      q?: number | string;
      T?: number | string;
      m?: boolean;
      price?: number | string;
      quantity?: number | string;
      timestamp?: number | string;
      is_maker?: boolean;
      id?: number | string;
    };

    let rows: RawTrade[] = [];
    if (target.productType === 'FUTURES') {
      try {
        const qs = new URLSearchParams({
          pair: target.pair,
          pcode: 'f',
          limit: String(limit),
        });
        const resp = await this.fetchJson<RawTrade[]>(
          `${this.publicBaseUrl}/market_data/trade_history?${qs.toString()}`,
          stats,
        );
        rows = Array.isArray(resp) ? resp : [];
      } catch {
        rows = [];
      }
    }

    if (rows.length === 0) {
      const qs = new URLSearchParams({
        pair: target.pair,
        limit: String(limit),
      });
      const resp = await this.fetchJson<RawTrade[]>(
        `${this.publicBaseUrl}/market_data/trade_history?${qs.toString()}`,
        stats,
      );
      rows = Array.isArray(resp) ? resp : [];
    }

    const ticks: TimeSalesTick[] = [];
    // Deterministic synthetic ID when the API omits `id`: fingerprint + occurrence count within this batch.
    // The old `${ts}-${idx}-${price}` used the array index, so every poll re-saved the same trade under a new ID.
    const seenFp = new Map<string, number>();
    rows.slice(0, limit).forEach((t) => {
      const price = Number(t.p ?? t.price);
      const qty = Number(t.q ?? t.quantity);
      const timestampMs = normalizeEpochMs(Number(t.T ?? t.timestamp));
      if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty <= 0 || timestampMs <= 0) {
        return;
      }
      const isBuyerMaker = typeof t.m === 'boolean' ? t.m : Boolean(t.is_maker);
      const side: 'BUY' | 'SELL' = isBuyerMaker ? 'SELL' : 'BUY';
      let tradeId: string;
      if (t.id !== undefined && t.id !== null && String(t.id) !== '') {
        tradeId = String(t.id);
      } else {
        const fp = `${timestampMs}-${price}-${qty}-${side === 'SELL' ? 'S' : 'B'}`;
        const occ = seenFp.get(fp) ?? 0;
        seenFp.set(fp, occ + 1);
        tradeId = `${fp}-${occ}`;
      }
      ticks.push({
        tradeId,
        instrumentId: target.instrumentId,
        symbol: target.symbol,
        provider: target.provider,
        timestampMs,
        price,
        qty,
        quoteValue: price * qty,
        side,
      });
    });

    ticks.sort((a, b) => a.timestampMs - b.timestampMs);
    return ticks;
  }

  public async fetchOrderBook(req: FeedOrderBookRequest): Promise<OrderBookSnapshotDTO> {
    const target = this.resolveRequestTarget(req.instrumentId, req.symbol);
    const requestedDepth = Math.max(5, Math.min(50, Math.floor(req.depth ?? 25)));
    const aggregationStep = req.aggregationStep && req.aggregationStep > 0 ? req.aggregationStep : 0;
    const stats = target.productType === 'FUTURES' ? this.futuresStats : this.spotStats;

    type RawBookPayload = {
      ts?: number;
      timestamp?: number;
      vs?: number;
      bids?: Record<string, string | number> | Array<[string | number, string | number]>;
      asks?: Record<string, string | number> | Array<[string | number, string | number]>;
    };

    let payload: RawBookPayload | null = null;
    if (target.productType === 'FUTURES') {
      const v3Depth = requestedDepth <= 10 ? 10 : requestedDepth <= 20 ? 20 : 50;
      try {
        payload = await this.fetchJson<RawBookPayload>(
          `${this.publicBaseUrl}/market_data/v3/orderbook/${encodeURIComponent(target.pair)}-futures/${v3Depth}`,
          stats,
        );
      } catch {
        payload = null;
      }
    }

    if (!payload) {
      const qs = new URLSearchParams({ pair: target.pair });
      payload = await this.fetchJson<RawBookPayload>(
        `${this.publicBaseUrl}/market_data/orderbook?${qs.toString()}`,
        stats,
      );
    }

    const bidAgg = aggregateOrderBookMapOrTuples(payload?.bids, 'BID', aggregationStep, requestedDepth);
    const askAgg = aggregateOrderBookMapOrTuples(payload?.asks, 'ASK', aggregationStep, requestedDepth);

    const bestBid = bidAgg.levels.length > 0 ? bidAgg.levels[0].price : null;
    const bestAsk = askAgg.levels.length > 0 ? askAgg.levels[0].price : null;
    const spread = bestBid !== null && bestAsk !== null ? Number((bestAsk - bestBid).toFixed(8)) : null;
    const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) * 0.5 : null;
    const spreadPct =
      spread !== null && midpoint !== null && midpoint > 0 ? (spread / midpoint) * 100 : null;

    const totalBidQty = bidAgg.levels.reduce((acc, l) => acc + l.quantity, 0);
    const totalAskQty = askAgg.levels.reduce((acc, l) => acc + l.quantity, 0);
    const nextCount = (this.snapshotCounters.get(target.instrumentId) ?? 0) + 1;
    this.snapshotCounters.set(target.instrumentId, nextCount);
    const nowMs = Date.now();

    const rawExchangeTs =
      typeof payload?.ts === 'number'
        ? payload.ts
        : typeof payload?.timestamp === 'number'
          ? payload.timestamp
          : null;

    return {
      instrumentId: target.instrumentId,
      symbol: target.symbol,
      provider: target.provider,
      productType: target.productType,
      tickSize: aggregationStep > 0 ? aggregationStep : 0.01,
      status: bidAgg.levels.length > 0 || askAgg.levels.length > 0 ? 'SYNCHRONIZED' : 'UNAVAILABLE',
      statusReason: null,
      sequence: typeof payload?.vs === 'number' ? payload.vs : nextCount,
      exchangeTimestampMs: rawExchangeTs !== null ? normalizeEpochMs(rawExchangeTs) : nowMs,
      updatedAtMs: nowMs,
      requestedDepth,
      supportedMaxDepth: 50,
      aggregationStep,
      rawBidCount: bidAgg.rawCount,
      rawAskCount: askAgg.rawCount,
      bestBid,
      bestAsk,
      spread,
      spreadPct,
      midpoint,
      totalBidQty,
      totalAskQty,
      bids: bidAgg.levels,
      asks: askAgg.levels,
      metrics: {
        snapshotCount: nextCount,
        updateCount: nextCount,
        gapResyncCount: 0,
        staleEventsCount: 0,
      },
    };
  }

  public getStatus(): FeedProviderStatus[] {
    return [
      {
        provider: 'COINDCX_SPOT',
        productType: 'SPOT',
        transport: 'HTTP_REST',
        status: this.spotStats.status,
        endpoint: this.publicBaseUrl,
        instrumentCount: this.spotStats.instrumentCount,
        lastSyncAt: this.spotStats.lastSyncAt,
        lastError: this.spotStats.lastError,
        requestsSucceeded: this.spotStats.requestsSucceeded,
        requestsFailed: this.spotStats.requestsFailed,
      },
      {
        provider: 'COINDCX_FUTURES',
        productType: 'FUTURES',
        transport: 'HTTP_REST',
        status: this.futuresStats.status,
        endpoint: this.apiBaseUrl,
        instrumentCount: this.futuresStats.instrumentCount,
        lastSyncAt: this.futuresStats.lastSyncAt,
        lastError: this.futuresStats.lastError,
        requestsSucceeded: this.futuresStats.requestsSucceeded,
        requestsFailed: this.futuresStats.requestsFailed,
      },
    ];
  }
}
