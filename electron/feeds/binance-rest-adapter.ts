/**
 * Pure TypeScript Binance Public HTTP REST Market Data Adapter (Zero WebSockets, Zero Python).
 *
 * Supports both:
 *  - Binance Spot (`https://api.binance.com` with automatic mirror fallback `https://data-api.binance.vision`)
 *  - Binance USD-M Futures (`https://fapi.binance.com`)
 *
 * Fetches:
 *  - Instrument catalog (`exchangeInfo`)
 *  - Historical & live candles (`klines`)
 *  - Aggregated trade ticks for Time & Sales + Whale detection (`aggTrades`)
 *  - L2 Order Book snapshots (`depth`)
 */

import type { StoredCandle, TimeSalesTick } from '../storage/types';
import {
  getTimeframeDurationMs,
  parseCanonicalTimeframe,
  resampleStoredCandles,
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

export interface BinanceRestAdapterOptions {
  spotBaseUrls?: string[];
  futuresBaseUrls?: string[];
  futuresMirrorBaseUrl?: string;
  timeoutMs?: number;
  hostCooldownMs?: number;
  enableFuturesMirrorFallback?: boolean;
  fetchFn?: FeedFetchFn;
  maxCatalogSymbolsPerProduct?: number;
}

// Prioritize `data-api.binance.vision` (AWS CloudFront CDN — unblocked globally & in India at ~160ms)
const DEFAULT_SPOT_URLS = [
  'https://data-api.binance.vision',
  'https://api.binance.com',
  'https://api1.binance.com',
  'https://api2.binance.com',
  'https://api3.binance.com',
  'https://api4.binance.com',
];
const DEFAULT_FUTURES_URLS = ['https://fapi.binance.com'];
const DEFAULT_FUTURES_MIRROR_URL = 'https://public.coindcx.com';
const HOST_CIRCUIT_BREAKER_MS = 5 * 60_000;
const LIVE_POLL_STALE_GRACE_MS = 20_000;

function toBrokerFuturesPair(symbol: string): string | null {
  const upper = symbol.trim().toUpperCase();
  for (const quote of ['USDT', 'USDC']) {
    if (upper.endsWith(quote) && upper.length > quote.length) {
      const base = upper.slice(0, upper.length - quote.length);
      return `B-${base}_${quote}`;
    }
  }
  return null;
}

function toBrokerFuturesResolution(timeframe: string): { resolution: string; sourceMs: number; targetMs: number } | null {
  const tf = timeframe.trim();
  const normTf = tf === '1d' ? '1D' : tf === '3d' ? '3D' : tf === '1w' ? '1W' : tf;
  const parsed = parseCanonicalTimeframe(normTf);
  if (!parsed || parsed.unit === 's' || parsed.unit === 'T') return null;
  const targetMs = parsed.durationMs;
  const { count, unit } = parsed;

  if (unit === 'm') {
    if (count % 30 === 0) return { resolution: '30', sourceMs: 1_800_000, targetMs };
    if (count % 15 === 0) return { resolution: '15', sourceMs: 900_000, targetMs };
    if (count % 5 === 0) return { resolution: '5', sourceMs: 300_000, targetMs };
    return { resolution: '1', sourceMs: 60_000, targetMs };
  }
  if (unit === 'h') {
    if (count % 8 === 0) return { resolution: '480', sourceMs: 28_800_000, targetMs };
    if (count % 4 === 0) return { resolution: '240', sourceMs: 14_400_000, targetMs };
    return { resolution: '60', sourceMs: 3_600_000, targetMs };
  }
  if (unit === 'D') return { resolution: '1D', sourceMs: 86_400_000, targetMs };
  if (unit === 'W') return { resolution: '1w', sourceMs: 604_800_000, targetMs };
  if (unit === 'M') return { resolution: '1M', sourceMs: 2_592_000_000, targetMs };
  return null;
}

const BINANCE_INTERVAL_MAP: Record<string, string> = {
  '1s': '1s',
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '2h': '2h',
  '4h': '4h',
  '6h': '6h',
  '8h': '8h',
  '12h': '12h',
  '1d': '1d',
  '1D': '1d',
  '3d': '3d',
  '3D': '3d',
  '1w': '1w',
  '1W': '1w',
  '1M': '1M',
};

interface BinanceFetchPlan {
  baseInterval: string;
  sourceMs: number;
  targetMs: number;
  needsResample: boolean;
  useSpotRouteFor1s: boolean;
}

function resolveBinanceFetchPlan(timeframe: string, productType: 'SPOT' | 'FUTURES'): BinanceFetchPlan | null {
  const tf = timeframe.trim();
  const native = BINANCE_INTERVAL_MAP[tf];
  if (native) {
    const ms = getTimeframeDurationMs(tf);
    return {
      baseInterval: native,
      sourceMs: ms,
      targetMs: ms,
      needsResample: false,
      useSpotRouteFor1s: productType === 'FUTURES' && native === '1s',
    };
  }
  const normTf = tf === '1d' ? '1D' : tf === '3d' ? '3D' : tf === '1w' ? '1W' : tf;
  const parsed = parseCanonicalTimeframe(normTf);
  if (!parsed || parsed.unit === 'T') return null;

  const { count, unit, durationMs } = parsed;
  if (unit === 's') {
    return {
      baseInterval: '1s',
      sourceMs: 1_000,
      targetMs: durationMs,
      needsResample: count > 1,
      useSpotRouteFor1s: productType === 'FUTURES',
    };
  }
  if (unit === 'm') {
    const divisors = [30, 15, 5, 3, 1];
    const div = divisors.find((d) => count % d === 0) ?? 1;
    return {
      baseInterval: `${div}m`,
      sourceMs: div * 60_000,
      targetMs: durationMs,
      needsResample: count !== div,
      useSpotRouteFor1s: false,
    };
  }
  if (unit === 'h') {
    const divisors = [12, 8, 6, 4, 2, 1];
    const div = divisors.find((d) => count % d === 0) ?? 1;
    return {
      baseInterval: `${div}h`,
      sourceMs: div * 3_600_000,
      targetMs: durationMs,
      needsResample: count !== div,
      useSpotRouteFor1s: false,
    };
  }
  if (unit === 'D') {
    const use3d = count % 3 === 0;
    return {
      baseInterval: use3d ? '3d' : '1d',
      sourceMs: (use3d ? 3 : 1) * 86_400_000,
      targetMs: durationMs,
      needsResample: !(use3d && count === 3) && count !== 1,
      useSpotRouteFor1s: false,
    };
  }
  if (unit === 'W') {
    return {
      baseInterval: '1w',
      sourceMs: 604_800_000,
      targetMs: durationMs,
      needsResample: count !== 1,
      useSpotRouteFor1s: false,
    };
  }
  return {
    baseInterval: '1M',
    sourceMs: 2_592_000_000,
    targetMs: durationMs,
    needsResample: count !== 1,
    useSpotRouteFor1s: false,
  };
}

const CORE_CRYPTO_SEEDS: Array<{
  symbol: string;
  base: string;
  quote: string;
  pipSize: number;
  pricePrecision: number;
  quantityPrecision: number;
}> = [
  { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 5 },
  { symbol: 'ETHUSDT', base: 'ETH', quote: 'USDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 4 },
  { symbol: 'SOLUSDT', base: 'SOL', quote: 'USDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 3 },
  { symbol: 'BNBUSDT', base: 'BNB', quote: 'USDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 3 },
  { symbol: 'XRPUSDT', base: 'XRP', quote: 'USDT', pipSize: 0.0001, pricePrecision: 4, quantityPrecision: 1 },
  { symbol: 'ADAUSDT', base: 'ADA', quote: 'USDT', pipSize: 0.0001, pricePrecision: 4, quantityPrecision: 1 },
  { symbol: 'DOGEUSDT', base: 'DOGE', quote: 'USDT', pipSize: 0.00001, pricePrecision: 5, quantityPrecision: 0 },
  { symbol: 'AVAXUSDT', base: 'AVAX', quote: 'USDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'LINKUSDT', base: 'LINK', quote: 'USDT', pipSize: 0.001, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'SUIUSDT', base: 'SUI', quote: 'USDT', pipSize: 0.0001, pricePrecision: 4, quantityPrecision: 1 },
];

export function countStepPrecision(stepStr: string | undefined, fallback: number): number {
  if (!stepStr) return fallback;
  const trimmed = stepStr.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx < 0) return 0;
  const frac = trimmed.slice(dotIdx + 1).replace(/0+$/, '');
  return frac.length;
}

export function resolveBinanceTarget(
  instrumentIdOrSymbol: string,
  explicitProductType?: string,
): { productType: 'SPOT' | 'FUTURES'; provider: 'BINANCE_SPOT' | 'BINANCE_FUTURES'; symbol: string; instrumentId: string } {
  const raw = instrumentIdOrSymbol.trim().toUpperCase();
  let productType: 'SPOT' | 'FUTURES' =
    explicitProductType?.toUpperCase() === 'FUTURES' ? 'FUTURES' : 'SPOT';
  let symbol = raw;

  if (raw.startsWith('BINANCE_FUTURES:')) {
    productType = 'FUTURES';
    symbol = raw.slice('BINANCE_FUTURES:'.length);
  } else if (raw.startsWith('BINANCE_SPOT:')) {
    productType = 'SPOT';
    symbol = raw.slice('BINANCE_SPOT:'.length);
  } else if (raw.startsWith('BINANCE:FUTURES:')) {
    productType = 'FUTURES';
    symbol = raw.slice('BINANCE:FUTURES:'.length);
  } else if (raw.startsWith('BINANCE:SPOT:')) {
    productType = 'SPOT';
    symbol = raw.slice('BINANCE:SPOT:'.length);
  } else if (raw.startsWith('BINANCE:')) {
    symbol = raw.slice('BINANCE:'.length);
  } else if (raw.includes(':')) {
    const parts = raw.split(':');
    const prefix = parts.slice(0, -1).join(':');
    if (prefix.includes('FUT')) productType = 'FUTURES';
    symbol = parts[parts.length - 1];
  }

  if (symbol.endsWith('.P') || symbol.endsWith('-PERP') || symbol.endsWith('_PERP')) {
    productType = 'FUTURES';
    symbol = symbol.replace(/(\.P|-PERP|_PERP)$/i, '');
  }

  symbol = symbol.replace(/[/\-\s]/g, '');
  const provider = productType === 'FUTURES' ? 'BINANCE_FUTURES' : 'BINANCE_SPOT';
  const instrumentId = `${provider}:${symbol}`;
  return { productType, provider, symbol, instrumentId };
}

export function toBinanceInterval(timeframe: string, productType: 'SPOT' | 'FUTURES'): string | null {
  const mapped = BINANCE_INTERVAL_MAP[timeframe.trim()];
  if (!mapped) return null;
  // Binance USD-M Futures does not support 1s klines via REST
  if (productType === 'FUTURES' && mapped === '1s') return null;
  return mapped;
}

function aggregateOrderBookLevels(
  rawLevels: Array<[string, string]>,
  side: 'BID' | 'ASK',
  aggregationStep: number,
  maxLevels: number,
): OrderBookLevelDTO[] {
  const buckets = new Map<number, number>();
  const useStep = Number.isFinite(aggregationStep) && aggregationStep > 0;

  for (const [priceStr, qtyStr] of rawLevels) {
    const price = Number(priceStr);
    const qty = Number(qtyStr);
    if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty <= 0) continue;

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
  return sorted.map(([price, quantity]) => {
    cumulative += quantity;
    return { price, quantity, total: cumulative };
  });
}

export class BinanceRestAdapter implements MarketFeedAdapter {
  public readonly id = 'BINANCE';
  private readonly spotBaseUrls: string[];
  private readonly futuresBaseUrls: string[];
  private readonly futuresMirrorBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly hostCooldownMs: number;
  private readonly enableFuturesMirrorFallback: boolean;
  private readonly fetchFn: FeedFetchFn;
  private readonly maxCatalogSymbolsPerProduct: number;
  private readonly deadHostUntilMs = new Map<string, number>();
  private readonly livePollCache = new Map<string, { candles: StoredCandle[]; fetchedAtMs: number }>();
  private preferredSpotUrl: string | null = null;
  private activeFuturesEndpoint: string;

  private spotStats = {
    status: 'READY' as FeedProviderStatus['status'],
    lastSyncAt: null as string | null,
    lastError: null as string | null,
    instrumentCount: CORE_CRYPTO_SEEDS.length,
    requestsSucceeded: 0,
    requestsFailed: 0,
  };
  private futuresStats = {
    status: 'READY' as FeedProviderStatus['status'],
    lastSyncAt: null as string | null,
    lastError: null as string | null,
    instrumentCount: CORE_CRYPTO_SEEDS.length,
    requestsSucceeded: 0,
    requestsFailed: 0,
  };
  private readonly snapshotCounters = new Map<string, number>();

  constructor(options?: BinanceRestAdapterOptions) {
    this.spotBaseUrls = options?.spotBaseUrls?.length ? options.spotBaseUrls : DEFAULT_SPOT_URLS;
    this.futuresBaseUrls = options?.futuresBaseUrls?.length ? options.futuresBaseUrls : DEFAULT_FUTURES_URLS;
    this.futuresMirrorBaseUrl = (options?.futuresMirrorBaseUrl ?? DEFAULT_FUTURES_MIRROR_URL).replace(/\/$/, '');
    this.timeoutMs = Math.max(1500, options?.timeoutMs ?? 5000);
    this.hostCooldownMs = Math.max(5_000, options?.hostCooldownMs ?? HOST_CIRCUIT_BREAKER_MS);
    this.enableFuturesMirrorFallback = options?.enableFuturesMirrorFallback ?? !options?.futuresBaseUrls?.length;
    this.fetchFn = options?.fetchFn ?? ((input, init) => fetch(input, init));
    this.maxCatalogSymbolsPerProduct = Math.max(10, options?.maxCatalogSymbolsPerProduct ?? 150);
    this.activeFuturesEndpoint = this.futuresBaseUrls[0];
  }

  public canHandle(instrumentIdOrSymbol: string, _productType?: string): boolean {
    const upper = instrumentIdOrSymbol.trim().toUpperCase();
    if (!upper) return false;
    if (
      upper.startsWith('BINANCE:') ||
      upper.startsWith('BINANCE_SPOT:') ||
      upper.startsWith('BINANCE_FUTURES:')
    ) {
      return true;
    }
    if (upper.includes(':')) {
      return false;
    }
    // Bare crypto pairs like BTCUSDT, ETHUSDC, SOLFDUSD
    return /(USDT|USDC|BUSD|FDUSD|BTC|ETH)$/.test(upper);
  }

  public getDefaultInstruments(): CatalogInstrument[] {
    const nowIso = new Date().toISOString();
    const out: CatalogInstrument[] = [];

    for (const seed of CORE_CRYPTO_SEEDS) {
      out.push({
        id: `BINANCE_SPOT:${seed.symbol}`,
        symbol: seed.symbol,
        displayName: `${seed.base}/${seed.quote} Spot`,
        assetCategory: 'CRYPTO',
        baseCurrency: seed.base,
        quoteCurrency: seed.quote,
        dataProvider: 'BINANCE_SPOT',
        productType: 'SPOT',
        providerSymbol: seed.symbol,
        providerPair: `${seed.base}/${seed.quote}`,
        marginCurrency: null,
        pipSize: seed.pipSize,
        pricePrecision: seed.pricePrecision,
        quantityPrecision: seed.quantityPrecision,
        isActive: true,
        feedStatus: 'HTTP_REST',
        lastDiscoveredAt: nowIso,
      });

      out.push({
        id: `BINANCE_FUTURES:${seed.symbol}`,
        symbol: seed.symbol,
        displayName: `${seed.base}/${seed.quote} Perp`,
        assetCategory: 'CRYPTO',
        baseCurrency: seed.base,
        quoteCurrency: seed.quote,
        dataProvider: 'BINANCE_FUTURES',
        productType: 'FUTURES',
        providerSymbol: seed.symbol,
        providerPair: `${seed.base}/${seed.quote}`,
        marginCurrency: seed.quote,
        pipSize: seed.pipSize,
        pricePrecision: seed.pricePrecision,
        quantityPrecision: seed.quantityPrecision,
        isActive: true,
        feedStatus: 'HTTP_REST',
        lastDiscoveredAt: nowIso,
      });
    }
    return out;
  }

  private isHostCoolingDown(baseUrl: string): boolean {
    const until = this.deadHostUntilMs.get(baseUrl);
    if (!until) return false;
    if (Date.now() >= until) {
      this.deadHostUntilMs.delete(baseUrl);
      return false;
    }
    return true;
  }

  private markHostDead(baseUrl: string, cooldownMs = this.hostCooldownMs): void {
    this.deadHostUntilMs.set(baseUrl, Date.now() + Math.max(1_000, cooldownMs));
  }

  public resetCircuitBreakers(): void {
    this.deadHostUntilMs.clear();
  }

  private setLivePollCache(key: string, candles: StoredCandle[]): void {
    if (this.livePollCache.size >= 64) {
      const oldest = this.livePollCache.keys().next().value;
      if (oldest !== undefined) this.livePollCache.delete(oldest);
    }
    this.livePollCache.set(key, { candles, fetchedAtMs: Date.now() });
  }

  private async fetchRawJson<T>(url: string, timeoutMs: number): Promise<T> {
    const resp = await this.fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} on ${url}`);
    }
    return (await resp.json()) as T;
  }

  private async requestJson<T>(
    productType: 'SPOT' | 'FUTURES',
    endpointPath: string,
    options?: { timeoutOverrideMs?: number; skipCircuitBreakerOnTimeout?: boolean },
  ): Promise<T> {
    const rawUrls = productType === 'FUTURES' ? this.futuresBaseUrls : this.spotBaseUrls;
    const stats = productType === 'FUTURES' ? this.futuresStats : this.spotStats;
    let lastError: Error | null = null;

    // Order URLs: sticky preferred first, healthy hosts next, cooling-down hosts only if no mirror fallback exists
    const orderedUrls: string[] = [];
    if (productType === 'SPOT' && this.preferredSpotUrl && rawUrls.includes(this.preferredSpotUrl)) {
      if (!this.isHostCoolingDown(this.preferredSpotUrl)) {
        orderedUrls.push(this.preferredSpotUrl);
      }
    }
    for (const u of rawUrls) {
      if (!orderedUrls.includes(u) && !this.isHostCoolingDown(u)) {
        orderedUrls.push(u);
      }
    }
    // If all hosts are cooling down and there is no external mirror fallback, retry the first host
    if (orderedUrls.length === 0 && !(productType === 'FUTURES' && this.enableFuturesMirrorFallback)) {
      orderedUrls.push(rawUrls[0]);
    }

    const baseTimeoutMs =
      productType === 'FUTURES' && this.enableFuturesMirrorFallback
        ? Math.min(2_200, this.timeoutMs)
        : rawUrls.length > 1
          ? Math.min(3_000, this.timeoutMs)
          : this.timeoutMs;
    const perAttemptTimeoutMs =
      typeof options?.timeoutOverrideMs === 'number' && options.timeoutOverrideMs > 0
        ? Math.max(baseTimeoutMs, options.timeoutOverrideMs)
        : baseTimeoutMs;

    const failedHostsThisSweep: string[] = [];

    for (const baseUrl of orderedUrls) {
      const cleanBase = baseUrl.replace(/\/$/, '');
      const url = `${cleanBase}${endpointPath}`;
      try {
        const data = await this.fetchRawJson<T>(url, perAttemptTimeoutMs);
        // Single-host ISP block: other hosts succeeded, so trip full 5m circuit-breaker on failed hosts
        for (const failed of failedHostsThisSweep) {
          this.markHostDead(failed, this.hostCooldownMs);
        }
        this.deadHostUntilMs.delete(baseUrl);
        if (productType === 'SPOT') {
          this.preferredSpotUrl = baseUrl;
        } else {
          this.activeFuturesEndpoint = cleanBase;
        }
        stats.requestsSucceeded += 1;
        stats.status = 'OK';
        stats.lastError = null;
        return data;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const msg = lastError.message.toLowerCase();
        const isTimeoutOrAbort = msg.includes('abort') || msg.includes('timeout');
        // Circuit-break network timeouts, DNS/TCP blocks, and HTTP 451/403 geo-blocks
        // (skip tripping dead-host breaker when a heavy deep-book payload simply timed out)
        if (
          (!options?.skipCircuitBreakerOnTimeout && isTimeoutOrAbort) ||
          msg.includes('fetch failed') ||
          msg.includes('network') ||
          msg.includes('http 451') ||
          msg.includes('http 403')
        ) {
          failedHostsThisSweep.push(baseUrl);
        }
      }
    }

    // All attempted hosts failed in this sweep:
    // - Futures w/ mirror fallback keeps full cooldown so mirrors take over immediately without repeating fapi timeouts
    // - Spot uses short 5s cooldown when ALL hosts fail (likely transient offline / Wi-Fi drop, not single-host geo-block)
    const cooldownOnAllFailed =
      productType === 'FUTURES' && this.enableFuturesMirrorFallback
        ? this.hostCooldownMs
        : Math.min(5_000, this.hostCooldownMs);
    for (const failed of failedHostsThisSweep) {
      this.markHostDead(failed, cooldownOnAllFailed);
    }

    stats.requestsFailed += 1;
    stats.status = 'DEGRADED';
    stats.lastError = lastError?.message ?? `Binance ${productType} primary endpoint unreachable`;
    throw lastError ?? new Error(`Binance ${productType} request failed`);
  }

  public async fetchInstruments(): Promise<CatalogInstrument[]> {
    const discoveredAt = new Date().toISOString();
    const results: CatalogInstrument[] = [];
    const coreRank = new Map(CORE_CRYPTO_SEEDS.map((s, idx) => [s.symbol, idx]));

    const [spotRes, futuresRes] = await Promise.allSettled([
      this.requestJson<{ symbols?: Array<Record<string, unknown>> }>('SPOT', '/api/v3/exchangeInfo'),
      this.requestJson<{ symbols?: Array<Record<string, unknown>> }>('FUTURES', '/fapi/v1/exchangeInfo'),
    ]);

    const parseExchangeInfo = (
      rawSymbols: Array<Record<string, unknown>>,
      productType: 'SPOT' | 'FUTURES',
    ): CatalogInstrument[] => {
      const provider = productType === 'FUTURES' ? 'BINANCE_FUTURES' : 'BINANCE_SPOT';
      const parsed: CatalogInstrument[] = [];

      for (const s of rawSymbols) {
        const status = String(s.status ?? '').toUpperCase();
        const quote = String(s.quoteAsset ?? '').toUpperCase();
        const base = String(s.baseAsset ?? '').toUpperCase();
        const symbol = String(s.symbol ?? '').toUpperCase();
        if (status !== 'TRADING' || !symbol || !base) continue;
        if (quote !== 'USDT' && quote !== 'USDC') continue;
        if (productType === 'FUTURES' && String(s.contractType ?? '').toUpperCase() !== 'PERPETUAL') {
          continue;
        }

        const filters = Array.isArray(s.filters) ? (s.filters as Array<Record<string, unknown>>) : [];
        const priceFilter = filters.find((f) => f.filterType === 'PRICE_FILTER');
        const lotFilter = filters.find((f) => f.filterType === 'LOT_SIZE');
        const tickSizeStr = typeof priceFilter?.tickSize === 'string' ? priceFilter.tickSize : undefined;
        const stepSizeStr = typeof lotFilter?.stepSize === 'string' ? lotFilter.stepSize : undefined;
        const pipSize = tickSizeStr && Number(tickSizeStr) > 0 ? Number(tickSizeStr) : 0.01;
        const pricePrecision = countStepPrecision(tickSizeStr, Number(s.pricePrecision ?? 2));
        const quantityPrecision = countStepPrecision(stepSizeStr, Number(s.quantityPrecision ?? 4));

        parsed.push({
          id: `${provider}:${symbol}`,
          symbol,
          displayName: productType === 'FUTURES' ? `${base}/${quote} Perp` : `${base}/${quote} Spot`,
          assetCategory: 'CRYPTO',
          baseCurrency: base,
          quoteCurrency: quote,
          dataProvider: provider,
          productType,
          providerSymbol: symbol,
          providerPair: `${base}/${quote}`,
          marginCurrency: productType === 'FUTURES' ? String(s.marginAsset ?? quote) : null,
          pipSize,
          pricePrecision,
          quantityPrecision,
          isActive: true,
          feedStatus: 'HTTP_REST',
          lastDiscoveredAt: discoveredAt,
        });
      }

      parsed.sort((a, b) => {
        const ra = coreRank.get(a.symbol) ?? 10_000;
        const rb = coreRank.get(b.symbol) ?? 10_000;
        if (ra !== rb) return ra - rb;
        if (a.quoteCurrency !== b.quoteCurrency) return a.quoteCurrency === 'USDT' ? -1 : 1;
        return a.symbol.localeCompare(b.symbol);
      });

      return parsed.slice(0, this.maxCatalogSymbolsPerProduct);
    };

    if (spotRes.status === 'fulfilled' && Array.isArray(spotRes.value?.symbols)) {
      const spotList = parseExchangeInfo(spotRes.value.symbols, 'SPOT');
      this.spotStats.instrumentCount = spotList.length;
      this.spotStats.lastSyncAt = discoveredAt;
      results.push(...spotList);
    }

    if (futuresRes.status === 'fulfilled' && Array.isArray(futuresRes.value?.symbols)) {
      const futList = parseExchangeInfo(futuresRes.value.symbols, 'FUTURES');
      this.futuresStats.instrumentCount = futList.length;
      this.futuresStats.lastSyncAt = discoveredAt;
      results.push(...futList);
    } else if (spotRes.status === 'fulfilled' && Array.isArray(spotRes.value?.symbols)) {
      // When `fapi.binance.com` is ISP-blocked, synthesize the matching USD-M Perpetual Futures catalog
      // from unblocked Spot USDT/USDC liquidity pairs so BINANCE_FUTURES stays 100% discoverable!
      const spotBasedFutures = parseExchangeInfo(
        spotRes.value.symbols.map((s) => ({ ...s, contractType: 'PERPETUAL', marginAsset: s.quoteAsset })),
        'FUTURES',
      );
      this.futuresStats.instrumentCount = spotBasedFutures.length;
      this.futuresStats.lastSyncAt = discoveredAt;
      this.futuresStats.status = 'OK';
      this.futuresStats.lastError = null;
      results.push(...spotBasedFutures);
    }

    if (results.length === 0) {
      return this.getDefaultInstruments();
    }
    return results;
  }

  private async fetchFuturesCandlesFromMirrors(
    req: FeedCandleRequest,
    target: { productType: 'SPOT' | 'FUTURES'; provider: 'BINANCE_SPOT' | 'BINANCE_FUTURES'; symbol: string; instrumentId: string },
    limit: number,
  ): Promise<StoredCandle[]> {
    const outInstId = req.instrumentId ? req.instrumentId.trim().toUpperCase() : target.instrumentId;
    const nowMs = Date.now();

    // Mirror Tier A: CoinDCX Binance-Broker (`B-{BASE}_{QUOTE}`, `pcode=f`) Perpetual Futures (~100-280ms in India)
    const brokerPair = toBrokerFuturesPair(target.symbol);
    const resPlan = toBrokerFuturesResolution(req.timeframe);
    if (brokerPair && resPlan) {
      try {
        const needsResample = resPlan.targetMs > resPlan.sourceMs;
        const mult = needsResample ? Math.ceil(resPlan.targetMs / resPlan.sourceMs) : 1;
        const rawBarsNeeded = Math.min(1500, Math.max(limit * mult + mult, 10));
        const toSec = Math.floor((req.endTimeMs && req.endTimeMs > 0 ? req.endTimeMs : nowMs) / 1000) + 60;
        const fromSec =
          req.startTimeMs && req.startTimeMs > 0
            ? Math.floor(req.startTimeMs / 1000)
            : Math.max(0, toSec - Math.ceil((rawBarsNeeded * resPlan.sourceMs) / 1000));
        const qs = new URLSearchParams({
          pair: brokerPair,
          from: String(fromSec),
          to: String(toSec),
          resolution: resPlan.resolution,
          pcode: 'f',
        });
        const resp = await this.fetchRawJson<{
          s?: string;
          data?: Array<{ time?: number; open?: number; high?: number; low?: number; close?: number; volume?: number }>;
        }>(`${this.futuresMirrorBaseUrl}/market_data/candlesticks?${qs.toString()}`, this.timeoutMs);

        const rows = Array.isArray(resp?.data) ? resp.data : [];
        if (rows.length > 0) {
          const sorted = [...rows]
            .map((r) => {
              const rawT = Number(r.time ?? 0);
              const openTimeMs = rawT > 0 && rawT < 1e11 ? rawT * 1000 : rawT;
              return {
                openTimeMs,
                open: Number(r.open ?? 0),
                high: Number(r.high ?? 0),
                low: Number(r.low ?? 0),
                close: Number(r.close ?? 0),
                volume: Math.max(0, Number(r.volume ?? 0)),
              };
            })
            .filter((r) => r.openTimeMs > 0 && Number.isFinite(r.open) && Number.isFinite(r.close) && r.close > 0)
            .sort((a, b) => a.openTimeMs - b.openTimeMs);

          const built = resampleStoredCandles(
            sorted.map((r) => ({
              instrumentId: outInstId,
              symbol: target.symbol,
              provider: target.provider,
              productType: 'FUTURES' as const,
              timeframe: req.timeframe,
              openTimeMs: r.openTimeMs,
              open: r.open,
              high: Math.max(r.high, r.open, r.close),
              low: Math.min(r.low, r.open, r.close),
              close: r.close,
              volume: r.volume,
              isComplete: r.openTimeMs + resPlan.targetMs <= nowMs,
              source: 'binance_rest',
              updatedAtMs: nowMs,
            })),
            req.timeframe,
            resPlan.targetMs,
            nowMs,
          ).slice(-limit);
          if (built.length > 0) {
            this.activeFuturesEndpoint = this.futuresMirrorBaseUrl;
            this.futuresStats.requestsSucceeded += 1;
            this.futuresStats.status = 'OK';
            this.futuresStats.lastError = null;
            return built;
          }
        }
      } catch {
        // Fall through to Mirror Tier B (`data-api.binance.vision`)
      }
    }

    // Mirror Tier B: Unblocked Binance CloudFront CDN (`data-api.binance.vision`)
    const spotPlan = resolveBinanceFetchPlan(req.timeframe, 'SPOT');
    if (!spotPlan) return [];
    const parsed = await this.fetchBinanceCandlesWithPlan('SPOT', req, target, spotPlan, limit);
    this.activeFuturesEndpoint = this.preferredSpotUrl ?? this.spotBaseUrls[0];
    this.futuresStats.requestsSucceeded += 1;
    this.futuresStats.status = 'OK';
    this.futuresStats.lastError = null;
    return parsed;
  }

  private async fetchBinanceCandlesWithPlan(
    routeProduct: 'SPOT' | 'FUTURES',
    req: FeedCandleRequest,
    target: { productType: 'SPOT' | 'FUTURES'; provider: 'BINANCE_SPOT' | 'BINANCE_FUTURES'; symbol: string; instrumentId: string },
    plan: BinanceFetchPlan,
    limit: number,
  ): Promise<StoredCandle[]> {
    const endpointPath = routeProduct === 'FUTURES' ? '/fapi/v1/klines' : '/api/v3/klines';
    const mult = plan.needsResample ? Math.max(1, Math.ceil(plan.targetMs / Math.max(1, plan.sourceMs))) : 1;
    const totalRawNeeded = plan.needsResample ? Math.min(4_000, Math.max(limit * mult + mult, 10)) : limit;
    const nowMs = Date.now();

    if (totalRawNeeded <= 1_000) {
      const qs = new URLSearchParams({
        symbol: target.symbol,
        interval: plan.baseInterval,
        limit: String(Math.max(1, Math.min(1000, totalRawNeeded))),
      });
      if (typeof req.startTimeMs === 'number' && Number.isFinite(req.startTimeMs) && req.startTimeMs > 0) {
        qs.set('startTime', String(Math.floor(req.startTimeMs)));
      }
      if (typeof req.endTimeMs === 'number' && Number.isFinite(req.endTimeMs) && req.endTimeMs > 0) {
        qs.set('endTime', String(Math.floor(req.endTimeMs)));
      }
      const rawRows = await this.requestJson<Array<Array<string | number>>>(
        routeProduct,
        `${endpointPath}?${qs}`,
      );
      const parsed = this.parseBinanceKlineRows(rawRows, req, target, nowMs);
      if (!plan.needsResample) return parsed;
      return resampleStoredCandles(parsed, req.timeframe, plan.targetMs, nowMs).slice(-limit);
    }

    const effectiveEndMs =
      typeof req.endTimeMs === 'number' && Number.isFinite(req.endTimeMs) && req.endTimeMs > 0
        ? Math.floor(req.endTimeMs)
        : nowMs;
    const batchCount = Math.min(4, Math.ceil(totalRawNeeded / 1_000));
    const chunkMs = 1_000 * plan.sourceMs;
    let firstBatchErr: unknown = null;
    const reqs: Promise<StoredCandle[]>[] = [];
    let cursorEnd = effectiveEndMs;
    for (let i = 0; i < batchCount; i += 1) {
      if (cursorEnd <= 0) break;
      if (typeof req.startTimeMs === 'number' && req.startTimeMs > 0 && cursorEnd < req.startTimeMs) break;
      const cursorStart = Math.max(req.startTimeMs ?? 0, cursorEnd - chunkMs + plan.sourceMs);
      const qs = new URLSearchParams({
        symbol: target.symbol,
        interval: plan.baseInterval,
        limit: '1000',
        endTime: String(cursorEnd),
      });
      if (cursorStart > 0 && typeof req.startTimeMs === 'number' && req.startTimeMs > 0) {
        qs.set('startTime', String(Math.floor(cursorStart)));
      }
      reqs.push(
        this.requestJson<Array<Array<string | number>>>(routeProduct, `${endpointPath}?${qs}`)
          .then((rows) => this.parseBinanceKlineRows(rows, req, target, nowMs))
          .catch((err: unknown) => {
            if (firstBatchErr === null) firstBatchErr = err;
            return [];
          }),
      );
      cursorEnd = cursorStart - 1;
    }

    const batches = await Promise.all(reqs);
    const byOpen = new Map<number, StoredCandle>();
    for (const batch of batches) {
      for (const c of batch) {
        byOpen.set(c.openTimeMs, c);
      }
    }
    if (byOpen.size === 0 && firstBatchErr !== null) {
      throw firstBatchErr;
    }
    const combined = Array.from(byOpen.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
    return resampleStoredCandles(combined, req.timeframe, plan.targetMs, nowMs).slice(-limit);
  }

  private parseBinanceKlineRows(
    rawRows: Array<Array<string | number>>,
    req: FeedCandleRequest,
    target: { productType: 'SPOT' | 'FUTURES'; provider: 'BINANCE_SPOT' | 'BINANCE_FUTURES'; symbol: string; instrumentId: string },
    nowMs: number,
  ): StoredCandle[] {
    const candles: StoredCandle[] = [];
    for (const row of rawRows) {
      if (!Array.isArray(row) || row.length < 7) continue;
      const openTimeMs = Number(row[0]);
      const open = Number(row[1]);
      const high = Number(row[2]);
      const low = Number(row[3]);
      const close = Number(row[4]);
      const volume = Number(row[5]);
      const closeTimeMs = Number(row[6]);
      const tradeCount = row.length > 8 ? Number(row[8]) : undefined;
      const takerBuyVol = row.length > 9 ? Number(row[9]) : undefined;
      const cleanVol = Number.isFinite(volume) ? volume : 0;
      const buyVolume = takerBuyVol !== undefined && Number.isFinite(takerBuyVol) ? takerBuyVol : undefined;
      const sellVolume = buyVolume !== undefined ? Math.max(0, cleanVol - buyVolume) : undefined;

      if (!Number.isFinite(openTimeMs) || !Number.isFinite(open) || !Number.isFinite(close)) {
        continue;
      }

      candles.push({
        instrumentId: req.instrumentId ? req.instrumentId.trim().toUpperCase() : target.instrumentId,
        symbol: target.symbol,
        provider: target.provider,
        productType: target.productType,
        timeframe: req.timeframe,
        openTimeMs,
        open,
        high: Number.isFinite(high) ? high : open,
        low: Number.isFinite(low) ? low : open,
        close,
        volume: cleanVol,
        buyVolume,
        sellVolume,
        tradeCount: tradeCount !== undefined && Number.isFinite(tradeCount) ? tradeCount : undefined,
        isComplete: Number.isFinite(closeTimeMs) ? closeTimeMs <= nowMs : false,
        source: 'binance_rest',
        updatedAtMs: nowMs,
      });
    }
    return candles;
  }

  public async fetchCandles(req: FeedCandleRequest): Promise<StoredCandle[]> {
    const target = resolveBinanceTarget(req.instrumentId || req.symbol);
    const plan = resolveBinanceFetchPlan(req.timeframe, target.productType);
    if (!plan) {
      return [];
    }

    const limit = Math.max(1, Math.min(1000, Math.floor(req.limit ?? 500)));
    const isLivePoll =
      (!req.startTimeMs || req.startTimeMs <= 0) &&
      (!req.endTimeMs || req.endTimeMs <= 0) &&
      limit <= 10;
    const pollCacheKey = `${target.instrumentId}::${req.timeframe}`;

    const allFuturesCoolingDown =
      target.productType === 'FUTURES' &&
      !plan.useSpotRouteFor1s &&
      this.enableFuturesMirrorFallback &&
      this.futuresBaseUrls.every((u) => this.isHostCoolingDown(u));
    if (allFuturesCoolingDown) {
      const mirrored = await this.fetchFuturesCandlesFromMirrors(req, target, limit);
      if (isLivePoll && mirrored.length > 0) this.setLivePollCache(pollCacheKey, mirrored);
      return mirrored;
    }

    const routeProduct: 'SPOT' | 'FUTURES' = plan.useSpotRouteFor1s ? 'SPOT' : target.productType;
    try {
      const parsed = await this.fetchBinanceCandlesWithPlan(routeProduct, req, target, plan, limit);
      if (isLivePoll && parsed.length > 0) this.setLivePollCache(pollCacheKey, parsed);
      return parsed;
    } catch (err) {
      if (target.productType === 'FUTURES' && this.enableFuturesMirrorFallback) {
        try {
          const mirrored = await this.fetchFuturesCandlesFromMirrors(req, target, limit);
          if (isLivePoll && mirrored.length > 0) this.setLivePollCache(pollCacheKey, mirrored);
          return mirrored;
        } catch (mirrorErr) {
          if (isLivePoll) {
            const stale = this.livePollCache.get(pollCacheKey);
            if (stale && stale.candles.length > 0 && Date.now() - stale.fetchedAtMs < LIVE_POLL_STALE_GRACE_MS) {
              return stale.candles.slice(-limit);
            }
          }
          throw mirrorErr;
        }
      }
      if (isLivePoll) {
        const stale = this.livePollCache.get(pollCacheKey);
        if (stale && stale.candles.length > 0 && Date.now() - stale.fetchedAtMs < LIVE_POLL_STALE_GRACE_MS) {
          return stale.candles.slice(-limit);
        }
      }
      throw err;
    }
  }

  public async fetchRecentTrades(req: FeedTradesRequest): Promise<TimeSalesTick[]> {
    const target = resolveBinanceTarget(req.instrumentId || req.symbol);
    const limit = Math.max(1, Math.min(1000, Math.floor(req.limit ?? 200)));
    const qs = new URLSearchParams({
      symbol: target.symbol,
      limit: String(limit),
    });
    if (typeof req.startTimeMs === 'number' && Number.isFinite(req.startTimeMs) && req.startTimeMs > 0) {
      qs.set('startTime', String(Math.floor(req.startTimeMs)));
    }
    if (typeof req.endTimeMs === 'number' && Number.isFinite(req.endTimeMs) && req.endTimeMs > 0) {
      qs.set('endTime', String(Math.floor(req.endTimeMs)));
    }

    const allFuturesCoolingDown =
      target.productType === 'FUTURES' &&
      this.enableFuturesMirrorFallback &&
      this.futuresBaseUrls.every((u) => this.isHostCoolingDown(u));
    const path = target.productType === 'FUTURES' ? `/fapi/v1/aggTrades?${qs}` : `/api/v3/aggTrades?${qs}`;
    let rawTrades: Array<{ a?: number | string; p: string | number; q: string | number; T: number; m: boolean }>;
    try {
      if (allFuturesCoolingDown) {
        throw new Error('fapi circuit-breaker active');
      }
      rawTrades = await this.requestJson<
        Array<{ a: number; p: string; q: string; T: number; m: boolean }>
      >(target.productType, path);
    } catch (err) {
      if (target.productType === 'FUTURES' && this.enableFuturesMirrorFallback) {
        const brokerPair = toBrokerFuturesPair(target.symbol);
        let mirrorSucceeded = false;
        rawTrades = [];
        if (brokerPair) {
          try {
            const mqs = new URLSearchParams({
              pair: brokerPair,
              pcode: 'f',
              limit: String(Math.min(100, limit)),
            });
            const mRows = await this.fetchRawJson<
              Array<{ id?: string | number; p?: number | string; q?: number | string; T?: number; m?: boolean }>
            >(`${this.futuresMirrorBaseUrl}/market_data/trade_history?${mqs.toString()}`, this.timeoutMs);
            if (Array.isArray(mRows) && mRows.length > 0) {
              // Deterministic synthetic ID when the mirror omits `id`: fingerprint + occurrence count within
              // this batch. Using the array index made the same trade get a different ID on every poll,
              // which persisted duplicate ticks and inflated volume / footprint totals.
              const seenFp = new Map<string, number>();
              rawTrades = mRows.map((r) => {
                const ts = Number(r.T ?? Date.now());
                let id: string | number;
                if (r.id !== undefined && r.id !== null && r.id !== '') {
                  id = r.id;
                } else {
                  const fp = `${ts}-${r.p ?? 0}-${r.q ?? 0}-${r.m ? 'S' : 'B'}`;
                  const occ = seenFp.get(fp) ?? 0;
                  seenFp.set(fp, occ + 1);
                  id = `${fp}-${occ}`;
                }
                return {
                  a: id,
                  p: r.p ?? 0,
                  q: r.q ?? 0,
                  T: ts,
                  m: Boolean(r.m),
                };
              });
              mirrorSucceeded = true;
              this.activeFuturesEndpoint = this.futuresMirrorBaseUrl;
            }
          } catch {
            // Fall through to CloudFront CDN
          }
        }
        if (!mirrorSucceeded) {
          rawTrades = await this.requestJson<
            Array<{ a: number; p: string; q: string; T: number; m: boolean }>
          >('SPOT', `/api/v3/aggTrades?${qs}`);
          this.activeFuturesEndpoint = this.preferredSpotUrl ?? this.spotBaseUrls[0];
        }
        this.futuresStats.requestsSucceeded += 1;
        this.futuresStats.status = 'OK';
        this.futuresStats.lastError = null;
      } else {
        throw err;
      }
    }

    const out: TimeSalesTick[] = [];
    for (const tr of rawTrades) {
      const price = Number(tr.p);
      const qty = Number(tr.q);
      const ts = Number(tr.T);
      if (!Number.isFinite(price) || !Number.isFinite(qty) || !Number.isFinite(ts)) continue;

      // Binance `m === true` means buyer is market maker -> taker/aggressor is SELL
      const side: 'BUY' | 'SELL' = tr.m ? 'SELL' : 'BUY';
      out.push({
        tradeId: String(tr.a),
        instrumentId: req.instrumentId ? req.instrumentId.trim().toUpperCase() : target.instrumentId,
        symbol: target.symbol,
        provider: target.provider,
        timestampMs: ts,
        price,
        qty,
        quoteValue: price * qty,
        side,
        isBuyerMaker: Boolean(tr.m),
      });
    }

    return out;
  }

  public async fetchOrderBook(req: FeedOrderBookRequest): Promise<OrderBookSnapshotDTO> {
    const target = resolveBinanceTarget(req.instrumentId || req.symbol);
    const requestedDepth = Math.max(5, Math.min(5_000, Math.floor(req.depth ?? 50)));
    const binanceLimit =
      target.productType === 'FUTURES'
        ? requestedDepth <= 5
          ? 5
          : requestedDepth <= 10
            ? 10
            : requestedDepth <= 20
              ? 20
              : requestedDepth <= 50
                ? 50
                : requestedDepth <= 100
                  ? 100
                  : requestedDepth <= 500
                    ? 500
                    : 1000
        : Math.min(5_000, requestedDepth);

    const qs = new URLSearchParams({
      symbol: target.symbol,
      limit: String(binanceLimit),
    });
    const allFuturesCoolingDown =
      target.productType === 'FUTURES' &&
      this.enableFuturesMirrorFallback &&
      this.futuresBaseUrls.every((u) => this.isHostCoolingDown(u));
    const path = target.productType === 'FUTURES' ? `/fapi/v1/depth?${qs}` : `/api/v3/depth?${qs}`;
    let raw: {
      lastUpdateId?: number;
      E?: number;
      T?: number;
      bids?: Array<[string, string]>;
      asks?: Array<[string, string]>;
    };
    try {
      if (allFuturesCoolingDown) {
        throw new Error('fapi circuit-breaker active');
      }
      raw = await this.requestJson<{
        lastUpdateId?: number;
        E?: number;
        T?: number;
        bids?: Array<[string, string]>;
        asks?: Array<[string, string]>;
      }>(
        target.productType,
        path,
        binanceLimit > 1_000
          ? { timeoutOverrideMs: 6_500, skipCircuitBreakerOnTimeout: true }
          : undefined,
      );
    } catch (err) {
      if (target.productType === 'SPOT' && binanceLimit > 1_000) {
        // Heavy 5,000-level Spot depth (weight 250, ~500KB) timed out or hit 429:
        // gracefully fall back to 1,000 levels (weight 50, ~5x faster) before failing!
        const fallbackQs = new URLSearchParams({
          symbol: target.symbol,
          limit: '1000',
        });
        try {
          raw = await this.requestJson<{
            lastUpdateId?: number;
            E?: number;
            T?: number;
            bids?: Array<[string, string]>;
            asks?: Array<[string, string]>;
          }>('SPOT', `/api/v3/depth?${fallbackQs}`);
        } catch {
          const lightQs = new URLSearchParams({
            symbol: target.symbol,
            limit: '200',
          });
          raw = await this.requestJson<{
            lastUpdateId?: number;
            E?: number;
            T?: number;
            bids?: Array<[string, string]>;
            asks?: Array<[string, string]>;
          }>('SPOT', `/api/v3/depth?${lightQs}`);
        }
      } else if (target.productType === 'FUTURES' && this.enableFuturesMirrorFallback) {
        const brokerPair = toBrokerFuturesPair(target.symbol);
        let mirrorBook: typeof raw | null = null;
        if (brokerPair && requestedDepth <= 50) {
          try {
            const v3Depth = requestedDepth <= 10 ? 10 : requestedDepth <= 20 ? 20 : 50;
            const mPayload = await this.fetchRawJson<{
              ts?: number;
              vs?: number;
              bids?: Record<string, string | number> | Array<[string | number, string | number]>;
              asks?: Record<string, string | number> | Array<[string | number, string | number]>;
            }>(
              `${this.futuresMirrorBaseUrl}/market_data/v3/orderbook/${encodeURIComponent(brokerPair)}-futures/${v3Depth}`,
              this.timeoutMs,
            );
            const toTuples = (
              sideMap?: Record<string, string | number> | Array<[string | number, string | number]>,
            ): Array<[string, string]> => {
              if (!sideMap) return [];
              if (Array.isArray(sideMap)) return sideMap.map(([p, q]) => [String(p), String(q)]);
              return Object.entries(sideMap).map(([p, q]) => [String(p), String(q)]);
            };
            const mb = toTuples(mPayload?.bids);
            const ma = toTuples(mPayload?.asks);
            if (mb.length > 0 || ma.length > 0) {
              mirrorBook = {
                lastUpdateId: mPayload?.vs,
                T: mPayload?.ts,
                bids: mb,
                asks: ma,
              };
              this.activeFuturesEndpoint = this.futuresMirrorBaseUrl;
            }
          } catch {
            mirrorBook = null;
          }
        }
        if (!mirrorBook) {
          const spotLimit = Math.min(1_000, requestedDepth);
          const spotQs = new URLSearchParams({
            symbol: target.symbol,
            limit: String(spotLimit),
          });
          mirrorBook = await this.requestJson<{
            lastUpdateId?: number;
            E?: number;
            T?: number;
            bids?: Array<[string, string]>;
            asks?: Array<[string, string]>;
          }>('SPOT', `/api/v3/depth?${spotQs}`);
          this.activeFuturesEndpoint = this.preferredSpotUrl ?? this.spotBaseUrls[0];
        }
        raw = mirrorBook;
        this.futuresStats.requestsSucceeded += 1;
        this.futuresStats.status = 'OK';
        this.futuresStats.lastError = null;
      } else {
        throw err;
      }
    }

    const rawBids = Array.isArray(raw.bids) ? raw.bids : [];
    const rawAsks = Array.isArray(raw.asks) ? raw.asks : [];
    const aggStep = req.aggregationStep ?? 0;

    const bids = aggregateOrderBookLevels(rawBids, 'BID', aggStep, requestedDepth);
    const asks = aggregateOrderBookLevels(rawAsks, 'ASK', aggStep, requestedDepth);
    const bestBid = bids.length > 0 ? bids[0].price : null;
    const bestAsk = asks.length > 0 ? asks[0].price : null;
    const spread = bestBid !== null && bestAsk !== null ? Number((bestAsk - bestBid).toFixed(8)) : null;
    const midpoint = bestBid !== null && bestAsk !== null ? Number(((bestAsk + bestBid) / 2).toFixed(8)) : null;
    const spreadPct = spread !== null && midpoint && midpoint > 0 ? Number(((spread / midpoint) * 100).toFixed(6)) : null;
    const totalBidQty = bids.length > 0 ? bids[bids.length - 1].total : 0;
    const totalAskQty = asks.length > 0 ? asks[asks.length - 1].total : 0;

    const key = target.instrumentId;
    const snapCount = (this.snapshotCounters.get(key) ?? 0) + 1;
    this.snapshotCounters.set(key, snapCount);

    const nowMs = Date.now();
    // Infer actual exchange tick size from adjacent levels so sub-dollar coins (DOGE/XRP/SHIB) never collapse into 0.01 buckets
    let inferredTick = aggStep > 0 ? aggStep : 0;
    if (inferredTick <= 0) {
      const samplePrices: number[] = [];
      for (let i = 0; i < Math.min(bids.length, 20); i++) samplePrices.push(bids[i].price);
      for (let i = 0; i < Math.min(asks.length, 20); i++) samplePrices.push(asks[i].price);
      samplePrices.sort((a, b) => a - b);
      let minDiff = Infinity;
      for (let i = 1; i < samplePrices.length; i++) {
        const d = samplePrices[i] - samplePrices[i - 1];
        if (d > 1e-10 && d < minDiff) minDiff = d;
      }
      inferredTick = Number.isFinite(minDiff) && minDiff > 0 ? Number(minDiff.toPrecision(4)) : 0.01;
    }

    return {
      instrumentId: req.instrumentId ? req.instrumentId.trim().toUpperCase() : target.instrumentId,
      symbol: target.symbol,
      provider: target.provider,
      productType: target.productType,
      tickSize: inferredTick,
      status: bids.length > 0 || asks.length > 0 ? 'SYNCHRONIZED' : 'UNAVAILABLE',
      statusReason: null,
      sequence: typeof raw.lastUpdateId === 'number' ? raw.lastUpdateId : null,
      exchangeTimestampMs: typeof raw.T === 'number' ? raw.T : typeof raw.E === 'number' ? raw.E : nowMs,
      updatedAtMs: nowMs,
      requestedDepth,
      supportedMaxDepth: target.productType === 'FUTURES' ? 1_000 : 5_000,
      aggregationStep: aggStep,
      rawBidCount: rawBids.length,
      rawAskCount: rawAsks.length,
      bestBid,
      bestAsk,
      spread,
      spreadPct,
      midpoint,
      totalBidQty,
      totalAskQty,
      bids,
      asks,
      metrics: {
        snapshotCount: snapCount,
        updateCount: snapCount,
        gapResyncCount: 0,
        staleEventsCount: 0,
      },
    };
  }

  public getStatus(): FeedProviderStatus[] {
    return [
      {
        provider: 'BINANCE_SPOT',
        productType: 'SPOT',
        transport: 'HTTP_REST',
        status: this.spotStats.status,
        endpoint: this.preferredSpotUrl ?? this.spotBaseUrls[0],
        instrumentCount: this.spotStats.instrumentCount,
        lastSyncAt: this.spotStats.lastSyncAt,
        lastError: this.spotStats.lastError,
        requestsSucceeded: this.spotStats.requestsSucceeded,
        requestsFailed: this.spotStats.requestsFailed,
      },
      {
        provider: 'BINANCE_FUTURES',
        productType: 'FUTURES',
        transport: 'HTTP_REST',
        status: this.futuresStats.status,
        endpoint: this.activeFuturesEndpoint,
        instrumentCount: this.futuresStats.instrumentCount,
        lastSyncAt: this.futuresStats.lastSyncAt,
        lastError: this.futuresStats.lastError,
        requestsSucceeded: this.futuresStats.requestsSucceeded,
        requestsFailed: this.futuresStats.requestsFailed,
      },
    ];
  }
}
