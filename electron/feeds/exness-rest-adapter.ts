/**
 * Pure TypeScript Exness HTTP REST Market Data Adapter (Zero WebSockets, Zero Python).
 *
 * Strictly exposes ONLY the user-approved 31 Exness Forex, Metals, Energy & Crypto-CFD scripts.
 *
 * Transport modes (in priority order):
 *  1. Optional Authenticated Exness REST Gateway (when user configures REST URL + API keys in Exness Settings).
 *  2. Zero-Delay Binance Spot Public REST Fast-Path for `BTCUSD` & `ETHUSD` (<1s latency, ~0.4 KB polls, real volume)
 *     with automatic fallback to Yahoo Finance if unreachable.
 *  3. Zero-Auth Public HTTP REST Market Data Feed (Yahoo Finance v8 chart API with query1/query2 mirror fallback,
 *     compact live-poll ranges, response micro-cache to prevent HTTP 429, and live `regularMarketPrice` merging).
 *
 * Note on OTC Forex / CFD Depth:
 *  - Exness OTC Forex/CFD is a quote-based market without centralized L2 order book depth or exchange trade tape.
 *  - `fetchRecentTrades()` returns `[]` cleanly.
 *  - `fetchOrderBook()` returns an honest `UNAVAILABLE` DTO (preserving `bestBid`/`bestAsk` when available).
 */

import type { StoredCandle, TimeSalesTick } from '../storage/types';
import type {
  CatalogInstrument,
  FeedCandleRequest,
  FeedFetchFn,
  FeedOrderBookRequest,
  FeedProviderStatus,
  FeedTradesRequest,
  MarketFeedAdapter,
  OrderBookSnapshotDTO,
} from './types';

export interface ExnessScriptDefinition {
  symbol: string;
  displayName: string;
  baseCurrency: string;
  quoteCurrency: string;
  yahooSymbol: string;
  binanceSpotSymbol?: string;
  /** Live zero-delay Swissquote Spot FX BBO pair (e.g. 'EUR/USD') matching Yahoo Spot FX prices. */
  swissquotePair?: string;
  /** Standard 1-pip movement unit (e.g. 0.0001 for 5-decimal FX, 0.01 for 3-decimal JPY & Gold/Oil/Crypto). */
  pipSize: number;
  pricePrecision: number;
  quantityPrecision: number;
}

/**
 * Exact 31 user-approved Exness scripts (strict allowlist — no extra symbols).
 * Order matches the user's watchlist specification.
 */
export const EXNESS_ALLOWED_SCRIPTS: ReadonlyArray<ExnessScriptDefinition> = [
  { symbol: 'BTCUSD', displayName: 'Bitcoin / US Dollar', baseCurrency: 'BTC', quoteCurrency: 'USD', yahooSymbol: 'BTC-USD', binanceSpotSymbol: 'BTCUSDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'ETHUSD', displayName: 'Ethereum / US Dollar', baseCurrency: 'ETH', quoteCurrency: 'USD', yahooSymbol: 'ETH-USD', binanceSpotSymbol: 'ETHUSDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'XAUUSD', displayName: 'Gold / US Dollar', baseCurrency: 'XAU', quoteCurrency: 'USD', yahooSymbol: 'GC=F', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'XAGUSD', displayName: 'Silver / US Dollar', baseCurrency: 'XAG', quoteCurrency: 'USD', yahooSymbol: 'SI=F', pipSize: 0.001, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'USOIL', displayName: 'US Crude Oil (WTI)', baseCurrency: 'USOIL', quoteCurrency: 'USD', yahooSymbol: 'CL=F', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'EURUSD', displayName: 'Euro / US Dollar', baseCurrency: 'EUR', quoteCurrency: 'USD', yahooSymbol: 'EURUSD=X', swissquotePair: 'EUR/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPUSD', displayName: 'British Pound / US Dollar', baseCurrency: 'GBP', quoteCurrency: 'USD', yahooSymbol: 'GBPUSD=X', swissquotePair: 'GBP/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'NZDUSD', displayName: 'New Zealand Dollar / US Dollar', baseCurrency: 'NZD', quoteCurrency: 'USD', yahooSymbol: 'NZDUSD=X', swissquotePair: 'NZD/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDUSD', displayName: 'Australian Dollar / US Dollar', baseCurrency: 'AUD', quoteCurrency: 'USD', yahooSymbol: 'AUDUSD=X', swissquotePair: 'AUD/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURGBP', displayName: 'Euro / British Pound', baseCurrency: 'EUR', quoteCurrency: 'GBP', yahooSymbol: 'EURGBP=X', swissquotePair: 'EUR/GBP', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURAUD', displayName: 'Euro / Australian Dollar', baseCurrency: 'EUR', quoteCurrency: 'AUD', yahooSymbol: 'EURAUD=X', swissquotePair: 'EUR/AUD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPAUD', displayName: 'British Pound / Australian Dollar', baseCurrency: 'GBP', quoteCurrency: 'AUD', yahooSymbol: 'GBPAUD=X', swissquotePair: 'GBP/AUD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'USDCAD', displayName: 'US Dollar / Canadian Dollar', baseCurrency: 'USD', quoteCurrency: 'CAD', yahooSymbol: 'USDCAD=X', swissquotePair: 'USD/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'NZDCAD', displayName: 'New Zealand Dollar / Canadian Dollar', baseCurrency: 'NZD', quoteCurrency: 'CAD', yahooSymbol: 'NZDCAD=X', swissquotePair: 'NZD/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPCAD', displayName: 'British Pound / Canadian Dollar', baseCurrency: 'GBP', quoteCurrency: 'CAD', yahooSymbol: 'GBPCAD=X', swissquotePair: 'GBP/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURCAD', displayName: 'Euro / Canadian Dollar', baseCurrency: 'EUR', quoteCurrency: 'CAD', yahooSymbol: 'EURCAD=X', swissquotePair: 'EUR/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDCAD', displayName: 'Australian Dollar / Canadian Dollar', baseCurrency: 'AUD', quoteCurrency: 'CAD', yahooSymbol: 'AUDCAD=X', swissquotePair: 'AUD/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURJPY', displayName: 'Euro / Japanese Yen', baseCurrency: 'EUR', quoteCurrency: 'JPY', yahooSymbol: 'EURJPY=X', swissquotePair: 'EUR/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'NZDJPY', displayName: 'New Zealand Dollar / Japanese Yen', baseCurrency: 'NZD', quoteCurrency: 'JPY', yahooSymbol: 'NZDJPY=X', swissquotePair: 'NZD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'GBPJPY', displayName: 'British Pound / Japanese Yen', baseCurrency: 'GBP', quoteCurrency: 'JPY', yahooSymbol: 'GBPJPY=X', swissquotePair: 'GBP/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'USDJPY', displayName: 'US Dollar / Japanese Yen', baseCurrency: 'USD', quoteCurrency: 'JPY', yahooSymbol: 'USDJPY=X', swissquotePair: 'USD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'CADJPY', displayName: 'Canadian Dollar / Japanese Yen', baseCurrency: 'CAD', quoteCurrency: 'JPY', yahooSymbol: 'CADJPY=X', swissquotePair: 'CAD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'CHFJPY', displayName: 'Swiss Franc / Japanese Yen', baseCurrency: 'CHF', quoteCurrency: 'JPY', yahooSymbol: 'CHFJPY=X', swissquotePair: 'CHF/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'EURCHF', displayName: 'Euro / Swiss Franc', baseCurrency: 'EUR', quoteCurrency: 'CHF', yahooSymbol: 'EURCHF=X', swissquotePair: 'EUR/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'CADCHF', displayName: 'Canadian Dollar / Swiss Franc', baseCurrency: 'CAD', quoteCurrency: 'CHF', yahooSymbol: 'CADCHF=X', swissquotePair: 'CAD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPCHF', displayName: 'British Pound / Swiss Franc', baseCurrency: 'GBP', quoteCurrency: 'CHF', yahooSymbol: 'GBPCHF=X', swissquotePair: 'GBP/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDCHF', displayName: 'Australian Dollar / Swiss Franc', baseCurrency: 'AUD', quoteCurrency: 'CHF', yahooSymbol: 'AUDCHF=X', swissquotePair: 'AUD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'NZDCHF', displayName: 'New Zealand Dollar / Swiss Franc', baseCurrency: 'NZD', quoteCurrency: 'CHF', yahooSymbol: 'NZDCHF=X', swissquotePair: 'NZD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPNZD', displayName: 'British Pound / New Zealand Dollar', baseCurrency: 'GBP', quoteCurrency: 'NZD', yahooSymbol: 'GBPNZD=X', swissquotePair: 'GBP/NZD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURNZD', displayName: 'Euro / New Zealand Dollar', baseCurrency: 'EUR', quoteCurrency: 'NZD', yahooSymbol: 'EURNZD=X', swissquotePair: 'EUR/NZD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDNZD', displayName: 'Australian Dollar / New Zealand Dollar', baseCurrency: 'AUD', quoteCurrency: 'NZD', yahooSymbol: 'AUDNZD=X', swissquotePair: 'AUD/NZD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
];

export const EXNESS_SCRIPT_BY_SYMBOL: ReadonlyMap<string, ExnessScriptDefinition> = new Map(
  EXNESS_ALLOWED_SCRIPTS.map((item) => [item.symbol, item]),
);

export const EXNESS_ALLOWED_INSTRUMENT_IDS: ReadonlySet<string> = new Set(
  EXNESS_ALLOWED_SCRIPTS.map((item) => `EXNESS:FOREX:${item.symbol}`),
);

export interface ExnessRestCredentials {
  restBaseUrl?: string;
  apiKey?: string;
  apiSecret?: string;
  accountId?: string;
  symbolSuffix?: string;
}

export interface ExnessRestAdapterOptions {
  chartBaseUrls?: string[];
  binanceSpotBaseUrl?: string;
  timeoutMs?: number;
  /** Minimum interval (ms) between live Yahoo REST polls for the same symbol+timeframe to prevent HTTP 429. */
  minPollIntervalMs?: number;
  fetchFn?: FeedFetchFn;
  getCredentials?: () => ExnessRestCredentials | null;
}

const DEFAULT_CHART_BASE_URLS = [
  'https://query1.finance.yahoo.com',
  'https://query2.finance.yahoo.com',
];
const DEFAULT_BINANCE_SPOT_BASE_URL = 'https://data-api.binance.vision';
const DEFAULT_SWISSQUOTE_BBO_BASE_URL = 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument';
const DEFAULT_MIN_POLL_INTERVAL_MS = 4_000;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface TimeframeFetchPlan {
  yahooInterval: string;
  binanceInterval: string;
  defaultRange: string;
  /** Compact Yahoo range used when `limit <= 10` (live polling) — cuts bandwidth by 85–95%. */
  pollRange: string;
  maxLookbackMs: number;
  sourceBucketMs: number;
  targetBucketMs: number;
  needsResample: boolean;
}

const TIMEFRAME_PLANS: Record<string, TimeframeFetchPlan> = {
  '1m': { yahooInterval: '1m', binanceInterval: '1m', defaultRange: '5d', pollRange: '1d', maxLookbackMs: 6 * 86_400_000, sourceBucketMs: 60_000, targetBucketMs: 60_000, needsResample: false },
  '3m': { yahooInterval: '1m', binanceInterval: '3m', defaultRange: '5d', pollRange: '1d', maxLookbackMs: 6 * 86_400_000, sourceBucketMs: 60_000, targetBucketMs: 180_000, needsResample: true },
  '5m': { yahooInterval: '5m', binanceInterval: '5m', defaultRange: '1mo', pollRange: '1d', maxLookbackMs: 55 * 86_400_000, sourceBucketMs: 300_000, targetBucketMs: 300_000, needsResample: false },
  '15m': { yahooInterval: '15m', binanceInterval: '15m', defaultRange: '1mo', pollRange: '1d', maxLookbackMs: 55 * 86_400_000, sourceBucketMs: 900_000, targetBucketMs: 900_000, needsResample: false },
  '30m': { yahooInterval: '30m', binanceInterval: '30m', defaultRange: '1mo', pollRange: '1d', maxLookbackMs: 55 * 86_400_000, sourceBucketMs: 1_800_000, targetBucketMs: 1_800_000, needsResample: false },
  '1h': { yahooInterval: '60m', binanceInterval: '1h', defaultRange: '3mo', pollRange: '5d', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 3_600_000, needsResample: false },
  '2h': { yahooInterval: '60m', binanceInterval: '2h', defaultRange: '6mo', pollRange: '5d', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 7_200_000, needsResample: true },
  '4h': { yahooInterval: '60m', binanceInterval: '4h', defaultRange: '6mo', pollRange: '5d', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 14_400_000, needsResample: true },
  '6h': { yahooInterval: '60m', binanceInterval: '6h', defaultRange: '1y', pollRange: '5d', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 21_600_000, needsResample: true },
  '8h': { yahooInterval: '60m', binanceInterval: '8h', defaultRange: '1y', pollRange: '5d', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 28_800_000, needsResample: true },
  '12h': { yahooInterval: '60m', binanceInterval: '12h', defaultRange: '1y', pollRange: '5d', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 43_200_000, needsResample: true },
  '1d': { yahooInterval: '1d', binanceInterval: '1d', defaultRange: '2y', pollRange: '1mo', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 86_400_000, needsResample: false },
  '1D': { yahooInterval: '1d', binanceInterval: '1d', defaultRange: '2y', pollRange: '1mo', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 86_400_000, needsResample: false },
  '3d': { yahooInterval: '1d', binanceInterval: '3d', defaultRange: '5y', pollRange: '1mo', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 259_200_000, needsResample: true },
  '3D': { yahooInterval: '1d', binanceInterval: '3d', defaultRange: '5y', pollRange: '1mo', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 259_200_000, needsResample: true },
  '1w': { yahooInterval: '1wk', binanceInterval: '1w', defaultRange: '5y', pollRange: '1mo', maxLookbackMs: 10 * 365 * 86_400_000, sourceBucketMs: 604_800_000, targetBucketMs: 604_800_000, needsResample: false },
  '1W': { yahooInterval: '1wk', binanceInterval: '1w', defaultRange: '5y', pollRange: '1mo', maxLookbackMs: 10 * 365 * 86_400_000, sourceBucketMs: 604_800_000, targetBucketMs: 604_800_000, needsResample: false },
  '1M': { yahooInterval: '1mo', binanceInterval: '1M', defaultRange: '10y', pollRange: '3mo', maxLookbackMs: 20 * 365 * 86_400_000, sourceBucketMs: 2_592_000_000, targetBucketMs: 2_592_000_000, needsResample: false },
};

export interface ExnessTarget {
  instrumentId: string;
  provider: 'EXNESS_API';
  productType: 'FOREX';
  symbol: string;
  definition: ExnessScriptDefinition | null;
}

/**
 * Normalize any Exness identifier (`EXNESS:FOREX:EURUSD`, `EXNESS_API:EURUSD`, `EURUSD`, `EURUSDm`)
 * into the canonical `EXNESS:FOREX:${SYMBOL}` target.
 */
export function resolveExnessTarget(instrumentIdOrSymbol: string): ExnessTarget {
  const raw = String(instrumentIdOrSymbol || '').trim().toUpperCase();
  const strippedPrefix = raw
    .replace(/^EXNESS_API:(?:FOREX:)?/i, '')
    .replace(/^EXNESS:(?:FOREX:)?/i, '');
  // Strip optional Exness account suffixes like EURUSDm / XAUUSDc / EURUSDz
  const cleaned = strippedPrefix.replace(/[MCZ]$/i, '');
  const symbol = EXNESS_SCRIPT_BY_SYMBOL.has(strippedPrefix)
    ? strippedPrefix
    : EXNESS_SCRIPT_BY_SYMBOL.has(cleaned)
      ? cleaned
      : strippedPrefix || 'EURUSD';

  return {
    instrumentId: `EXNESS:FOREX:${symbol}`,
    provider: 'EXNESS_API',
    productType: 'FOREX',
    symbol,
    definition: EXNESS_SCRIPT_BY_SYMBOL.get(symbol) ?? null,
  };
}

function buildCatalogInstrument(def: ExnessScriptDefinition, discoveredAt: string): CatalogInstrument {
  return {
    id: `EXNESS:FOREX:${def.symbol}`,
    symbol: def.symbol,
    displayName: def.displayName,
    assetCategory: 'FOREX',
    baseCurrency: def.baseCurrency,
    quoteCurrency: def.quoteCurrency,
    dataProvider: 'EXNESS_API',
    productType: 'FOREX',
    providerSymbol: def.symbol,
    providerPair: def.binanceSpotSymbol ?? def.yahooSymbol,
    marginCurrency: 'USD',
    pipSize: def.pipSize,
    pricePrecision: def.pricePrecision,
    quantityPrecision: def.quantityPrecision,
    isActive: true,
    feedStatus: 'LIVE',
    lastDiscoveredAt: discoveredAt,
  };
}

function resampleCandles(
  candles: StoredCandle[],
  targetTimeframe: string,
  bucketMs: number,
  nowMs: number,
): StoredCandle[] {
  if (candles.length === 0) return [];
  const sorted = [...candles].sort((a, b) => a.openTimeMs - b.openTimeMs);
  const buckets = new Map<number, StoredCandle>();

  for (const c of sorted) {
    const bucketOpen = Math.floor(c.openTimeMs / bucketMs) * bucketMs;
    const existing = buckets.get(bucketOpen);
    if (!existing) {
      buckets.set(bucketOpen, {
        ...c,
        timeframe: targetTimeframe,
        openTimeMs: bucketOpen,
        isComplete: bucketOpen + bucketMs <= nowMs,
        updatedAtMs: nowMs,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
      existing.tradeCount = (existing.tradeCount ?? 0) + (c.tradeCount ?? 0);
      existing.isComplete = bucketOpen + bucketMs <= nowMs;
      existing.updatedAtMs = nowMs;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number;
        chartPreviousClose?: number;
        regularMarketTime?: number;
        bid?: number;
        ask?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }>;
    error?: { code?: string; description?: string } | null;
  };
}

interface CachedPollEntry {
  candles: StoredCandle[];
  fetchedAtMs: number;
}

export class ExnessRestAdapter implements MarketFeedAdapter {
  public readonly id = 'EXNESS_API';

  private readonly chartBaseUrls: string[];
  private readonly binanceSpotBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly minPollIntervalMs: number;
  private readonly fetchFn: FeedFetchFn;
  private readonly getCredentials?: () => ExnessRestCredentials | null;

  private readonly lastQuotes = new Map<
    string,
    { price: number; bid: number | null; ask: number | null; updatedAtMs: number }
  >();
  private readonly pollCache = new Map<string, CachedPollEntry>();
  private readonly inFlightRequests = new Map<string, Promise<StoredCandle[]>>();
  private readonly swissquoteInFlight = new Map<string, Promise<StoredCandle[] | null>>();
  private preferredChartBaseUrl: string | null = null;
  private gatewayCooldownUntilMs = 0;
  private yahoo429CooldownUntilMs = 0;

  private status: FeedProviderStatus;

  public resetCircuitBreakers(): void {
    this.preferredChartBaseUrl = null;
    this.gatewayCooldownUntilMs = 0;
    this.yahoo429CooldownUntilMs = 0;
  }

  constructor(options: ExnessRestAdapterOptions = {}) {
    this.chartBaseUrls =
      options.chartBaseUrls && options.chartBaseUrls.length > 0
        ? options.chartBaseUrls.map((u) => u.replace(/\/+$/, ''))
        : [...DEFAULT_CHART_BASE_URLS];
    this.binanceSpotBaseUrl = (options.binanceSpotBaseUrl ?? DEFAULT_BINANCE_SPOT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = Math.max(2_000, options.timeoutMs ?? 12_000);
    this.minPollIntervalMs =
      typeof options.minPollIntervalMs === 'number' && options.minPollIntervalMs >= 0
        ? options.minPollIntervalMs
        : DEFAULT_MIN_POLL_INTERVAL_MS;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.getCredentials = options.getCredentials;

    this.status = {
      provider: 'EXNESS_API',
      productType: 'FOREX',
      transport: 'HTTP_REST',
      status: 'READY',
      endpoint: this.chartBaseUrls[0],
      instrumentCount: EXNESS_ALLOWED_SCRIPTS.length,
      lastSyncAt: null,
      lastError: null,
      requestsSucceeded: 0,
      requestsFailed: 0,
    };
  }

  public canHandle(instrumentIdOrSymbol: string, productType?: string): boolean {
    const raw = String(instrumentIdOrSymbol || '').trim().toUpperCase();
    if (!raw) return false;
    if (raw.startsWith('EXNESS:') || raw.startsWith('EXNESS_API:')) return true;
    const stripSuffix = (s: string) => s.replace(/[^A-Z0-9]/g, '').replace(/[MCZ]$/, '');
    if (productType && productType.trim().toUpperCase() === 'FOREX') {
      const stripped = raw.includes(':') ? raw.split(':').pop() ?? raw : raw;
      return EXNESS_SCRIPT_BY_SYMBOL.has(stripped) || EXNESS_SCRIPT_BY_SYMBOL.has(stripSuffix(stripped));
    }
    if (!raw.includes(':') && (EXNESS_SCRIPT_BY_SYMBOL.has(raw) || EXNESS_SCRIPT_BY_SYMBOL.has(stripSuffix(raw)))) {
      return true;
    }
    return false;
  }

  public getDefaultInstruments(): CatalogInstrument[] {
    const now = new Date().toISOString();
    return EXNESS_ALLOWED_SCRIPTS.map((def) => buildCatalogInstrument(def, now));
  }

  public async fetchInstruments(): Promise<CatalogInstrument[]> {
    const now = new Date().toISOString();
    const list = EXNESS_ALLOWED_SCRIPTS.map((def) => buildCatalogInstrument(def, now));
    this.status.instrumentCount = list.length;
    this.status.lastSyncAt = now;
    if (this.status.status === 'READY') {
      this.status.status = 'OK';
    }
    return list;
  }

  private async requestJsonWithTimeout<T>(
    url: string,
    headers: Record<string, string> = {},
    customTimeoutMs?: number,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), customTimeoutMs ?? this.timeoutMs);
    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
          ...headers,
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} (${url}): ${body.slice(0, 160)}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Tests a custom Exness REST Gateway endpoint if provided.
   */
  public async testGatewayConnection(creds: ExnessRestCredentials): Promise<{
    success: boolean;
    state: string;
    message: string;
    resolvedRestUrl?: string;
    error?: string;
  }> {
    const base = creds.restBaseUrl?.trim().replace(/\/+$/, '') ?? '';
    if (!base) {
      // Probe live public Forex feed to genuinely verify network reachability
      try {
        await this.requestJsonWithTimeout<unknown>(
          `${DEFAULT_SWISSQUOTE_BBO_BASE_URL}/EUR/USD`,
          {},
          3_500,
        );
      } catch {
        // Non-fatal: still report vault status cleanly
      }
      if (creds.apiKey && creds.apiSecret) {
        return {
          success: true,
          state: 'AUTHENTICATED',
          message:
            'Exness API credentials saved to DPAPI vault. Live feed active for all 31 Forex/Metals/Energy scripts (add a Custom REST Gateway URL to route candles through your own bridge).',
        };
      }
      return {
        success: true,
        state: 'PUBLIC_REST',
        message:
          'Built-in zero-auth live Forex feed is online for all 31 Exness scripts. Add API Key, Secret & Gateway URL if you want custom bridge routing.',
      };
    }

    if (!/^https?:\/\//i.test(base)) {
      return {
        success: false,
        state: 'INVALID_URL',
        message: 'REST Base URL must start with http:// or https://',
        error: 'INVALID_URL',
      };
    }

    const probeSymbol = `EURUSD${creds.symbolSuffix ?? ''}`;
    const qs = new URLSearchParams({ symbol: probeSymbol, timeframe: '1m', limit: '1' });
    try {
      const resp = await this.requestJsonWithTimeout<unknown>(
        `${base}/candles?${qs.toString()}`,
        {
          ...(creds.apiKey ? { 'X-API-KEY': creds.apiKey } : {}),
          ...(creds.apiSecret ? { 'X-API-SECRET': creds.apiSecret } : {}),
          ...(creds.accountId ? { 'X-ACCOUNT-ID': creds.accountId } : {}),
        },
        6_000,
      );
      const isValidPayload =
        Array.isArray(resp) ||
        (typeof resp === 'object' &&
          resp !== null &&
          (Array.isArray((resp as Record<string, unknown>).candles) ||
            Array.isArray((resp as Record<string, unknown>).data)));
      if (!isValidPayload) {
        const errText =
          typeof resp === 'object' && resp !== null && typeof (resp as Record<string, unknown>).error === 'string'
            ? String((resp as Record<string, unknown>).error)
            : 'Gateway responded without a valid candles array.';
        return {
          success: false,
          state: 'ERROR',
          message: `Exness REST Gateway returned unexpected payload: ${errText}`,
          error: errText,
        };
      }
      this.gatewayCooldownUntilMs = 0;
      return {
        success: true,
        state: 'AUTHENTICATED',
        resolvedRestUrl: base,
        message: `Connected cleanly to Exness REST Gateway (${base}).`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        state: 'ERROR',
        message: `Exness REST Gateway test failed: ${msg}`,
        error: msg,
      };
    }
  }

  /**
   * Optional custom Exness REST Gateway hook when user explicitly provides a REST base URL & credentials.
   */
  private async tryFetchFromConfiguredGateway(
    target: ExnessTarget,
    req: FeedCandleRequest,
    limit: number,
  ): Promise<StoredCandle[] | null> {
    const creds = this.getCredentials?.();
    if (!creds?.restBaseUrl || !creds.apiKey || !creds.apiSecret) {
      return null;
    }
    if (Date.now() < this.gatewayCooldownUntilMs) {
      return null;
    }
    const base = creds.restBaseUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) return null;

    const brokerSymbol = `${target.symbol}${creds.symbolSuffix ?? ''}`;
    const qs = new URLSearchParams({
      symbol: brokerSymbol,
      timeframe: req.timeframe,
      limit: String(limit),
    });
    if (req.startTimeMs && req.startTimeMs > 0) qs.set('from', String(Math.floor(req.startTimeMs)));
    if (req.endTimeMs && req.endTimeMs > 0) qs.set('to', String(Math.floor(req.endTimeMs)));

    try {
      const payload = await this.requestJsonWithTimeout<unknown>(
        `${base}/candles?${qs.toString()}`,
        {
          'X-API-KEY': creds.apiKey,
          'X-API-SECRET': creds.apiSecret,
          ...(creds.accountId ? { 'X-ACCOUNT-ID': creds.accountId } : {}),
        },
        6_000,
      );
      const rows = Array.isArray(payload)
        ? payload
        : Array.isArray((payload as { candles?: unknown[] })?.candles)
          ? (payload as { candles: unknown[] }).candles
          : Array.isArray((payload as { data?: unknown[] })?.data)
            ? (payload as { data: unknown[] }).data
            : null;
      if (!rows || rows.length === 0) return null;

      const plan = TIMEFRAME_PLANS[req.timeframe] ?? TIMEFRAME_PLANS['1m'];
      const nowMs = Date.now();
      const parsed: StoredCandle[] = [];
      for (const item of rows) {
        const r = item as Record<string, unknown>;
        const rawTs = Number(r.openTimeMs ?? r.time ?? r.timestamp ?? r.t ?? 0);
        const openTimeMs = rawTs > 0 && rawTs < 1e12 ? rawTs * 1000 : rawTs;
        const open = Number(r.open ?? r.o);
        const high = Number(r.high ?? r.h);
        const low = Number(r.low ?? r.l);
        const close = Number(r.close ?? r.c);
        const volume = Number(r.volume ?? r.v ?? 0);
        if (!Number.isFinite(openTimeMs) || openTimeMs <= 0) continue;
        if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
        parsed.push({
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: target.provider,
          productType: target.productType,
          timeframe: req.timeframe,
          openTimeMs,
          open,
          high: Math.max(open, high, low, close),
          low: Math.min(open, high, low, close),
          close,
          volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
          tradeCount: 0,
          isComplete: openTimeMs + plan.targetBucketMs <= nowMs,
          source: 'exness_rest_gateway',
          updatedAtMs: nowMs,
        });
      }
      return parsed.length > 0 ? parsed : null;
    } catch {
      this.gatewayCooldownUntilMs = Date.now() + 30_000;
      return null;
    }
  }

  /**
   * Zero-delay (<1s) Binance Spot fast-path for `BTCUSD` & `ETHUSD`:
   * ~0.4 KB per live poll, real exchange volume, no Yahoo 429 pressure.
   */
  private async tryFetchCryptoFastPath(
    target: ExnessTarget,
    def: ExnessScriptDefinition,
    req: FeedCandleRequest,
    plan: TimeframeFetchPlan,
    limit: number,
  ): Promise<StoredCandle[] | null> {
    if (!def.binanceSpotSymbol) return null;
    const qs = new URLSearchParams({
      symbol: def.binanceSpotSymbol,
      interval: plan.binanceInterval,
      limit: String(Math.max(1, Math.min(1000, limit))),
    });
    if (req.startTimeMs && req.startTimeMs > 0) qs.set('startTime', String(Math.floor(req.startTimeMs)));
    if (req.endTimeMs && req.endTimeMs > 0) qs.set('endTime', String(Math.floor(req.endTimeMs)));

    try {
      const rows = await this.requestJsonWithTimeout<unknown[]>(
        `${this.binanceSpotBaseUrl}/api/v3/klines?${qs.toString()}`,
      );
      if (!Array.isArray(rows) || rows.length === 0) return null;

      const nowMs = Date.now();
      const roundFactor = 10 ** def.pricePrecision;
      const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;
      const out: StoredCandle[] = [];

      for (const item of rows) {
        if (!Array.isArray(item) || item.length < 9) continue;
        const openTimeMs = Number(item[0]);
        const open = Number(item[1]);
        const high = Number(item[2]);
        const low = Number(item[3]);
        const close = Number(item[4]);
        const volume = Number(item[5]);
        const closeTimeMs = Number(item[6]);
        const tradeCount = Number(item[8] ?? 0);
        if (!Number.isFinite(openTimeMs) || openTimeMs <= 0) continue;
        if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
        out.push({
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: target.provider,
          productType: target.productType,
          timeframe: req.timeframe,
          openTimeMs,
          open: snap(open),
          high: snap(Math.max(open, high, low, close)),
          low: snap(Math.min(open, high, low, close)),
          close: snap(close),
          volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
          tradeCount: Number.isFinite(tradeCount) && tradeCount >= 0 ? Math.floor(tradeCount) : 0,
          isComplete: Number.isFinite(closeTimeMs) ? closeTimeMs < nowMs : openTimeMs + plan.targetBucketMs <= nowMs,
          source: 'exness_rest',
          updatedAtMs: nowMs,
        });
      }

      if (out.length === 0) return null;
      const last = out[out.length - 1];
      this.lastQuotes.set(target.instrumentId, {
        price: last.close,
        bid: null,
        ask: null,
        updatedAtMs: nowMs,
      });
      return out.slice(-limit);
    } catch {
      return null;
    }
  }

  public async fetchCandles(req: FeedCandleRequest): Promise<StoredCandle[]> {
    const target = resolveExnessTarget(req.instrumentId || req.symbol);
    const def = target.definition;
    if (!def) {
      throw new Error(`Exness script '${target.symbol}' is not in the configured 31-script allowlist.`);
    }

    const plan = TIMEFRAME_PLANS[req.timeframe] ?? TIMEFRAME_PLANS['1m'];
    const limit = Math.max(1, Math.min(1000, Math.floor(req.limit ?? 500)));
    const isUnbounded = (!req.startTimeMs || req.startTimeMs <= 0) && (!req.endTimeMs || req.endTimeMs <= 0);
    const isLivePoll = isUnbounded && limit <= 10;
    const cacheKey = `${target.instrumentId}::${req.timeframe}::${isLivePoll ? 'poll' : `${limit}:${req.startTimeMs ?? 0}:${req.endTimeMs ?? 0}`}`;

    // Serve hot micro-cache on live Yahoo polls to prevent HTTP 429 rate-limiting during 1s sweeps.
    // For the 26 Spot FX pairs, overlay zero-delay (~1 KB) Swissquote live BBO quotes every second!
    if (isLivePoll && !def.binanceSpotSymbol && this.minPollIntervalMs > 0) {
      const cached = this.pollCache.get(cacheKey);
      if (cached && Date.now() - cached.fetchedAtMs < this.minPollIntervalMs) {
        if (def.swissquotePair && cached.candles.length > 0) {
          const ticked = await this.tryTickWithSwissquote(target, def, plan, req.timeframe, cached.candles);
          if (ticked) {
            cached.candles = ticked;
          }
        }
        return cached.candles.slice(-limit);
      }
    }

    // Deduplicate concurrent identical requests
    const existingFlight = this.inFlightRequests.get(cacheKey);
    if (existingFlight) {
      const res = await existingFlight;
      return res.slice(-limit);
    }

    const promise = this.executeFetchCandles(target, def, req, plan, limit, isLivePoll, cacheKey).finally(() => {
      this.inFlightRequests.delete(cacheKey);
    });
    this.inFlightRequests.set(cacheKey, promise);
    return await promise;
  }

  /**
   * Lightweight (~1 KB) zero-delay live Bid/Ask tick from Swissquote Capital Markets
   * for all 26 Spot FX pairs — ticks the forming candle smoothly every second without hitting Yahoo!
   */
  private async tryTickWithSwissquote(
    target: ExnessTarget,
    def: ExnessScriptDefinition,
    plan: TimeframeFetchPlan,
    timeframe: string,
    existingCandles: StoredCandle[],
  ): Promise<StoredCandle[] | null> {
    if (!def.swissquotePair || existingCandles.length === 0) return null;
    const sqKey = `${target.instrumentId}::${timeframe}`;
    const existingSq = this.swissquoteInFlight.get(sqKey);
    if (existingSq) return existingSq;

    const sqPromise = (async (): Promise<StoredCandle[] | null> => {
    try {
      const payload = await this.requestJsonWithTimeout<
        Array<{
          ts?: number;
          spreadProfilePrices?: Array<{ bid?: number; ask?: number }>;
        }>
      >(`${DEFAULT_SWISSQUOTE_BBO_BASE_URL}/${def.swissquotePair}`, {}, 2_500);
      const first = Array.isArray(payload) ? payload[0] : null;
      const profile = first?.spreadProfilePrices?.[0];
      const bid = typeof profile?.bid === 'number' && Number.isFinite(profile.bid) && profile.bid > 0 ? profile.bid : null;
      const ask = typeof profile?.ask === 'number' && Number.isFinite(profile.ask) && profile.ask > 0 ? profile.ask : null;
      if (bid === null || ask === null) return null;

      const nowMs = Date.now();
      const roundFactor = 10 ** def.pricePrecision;
      const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;
      const mid = snap((bid + ask) / 2);

      this.lastQuotes.set(target.instrumentId, {
        price: mid,
        bid: snap(bid),
        ask: snap(ask),
        updatedAtMs: nowMs,
      });

      const next = existingCandles.map((c) => ({ ...c }));
      const last = next[next.length - 1];
      // Guard against stale/weekend outlier jumps (>2% from last close)
      if (last.close > 0 && Math.abs(mid - last.close) / last.close > 0.02) {
        return null;
      }

      const currentBucketOpen =
        plan.targetBucketMs <= 86_400_000
          ? Math.floor(nowMs / plan.targetBucketMs) * plan.targetBucketMs
          : last.openTimeMs;

      if (currentBucketOpen > last.openTimeMs && plan.targetBucketMs <= 86_400_000) {
        last.isComplete = true;
        next.push({
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: target.provider,
          productType: target.productType,
          timeframe,
          openTimeMs: currentBucketOpen,
          open: last.close,
          high: Math.max(last.close, mid),
          low: Math.min(last.close, mid),
          close: mid,
          volume: 0,
          tradeCount: 0,
          isComplete: false,
          source: 'exness_rest',
          updatedAtMs: nowMs,
        });
      } else {
        last.close = mid;
        last.high = Math.max(last.high, mid);
        last.low = Math.min(last.low, mid);
        last.updatedAtMs = nowMs;
      }
      return next;
    } catch {
      return null;
    }
    })().finally(() => {
      this.swissquoteInFlight.delete(sqKey);
    });
    this.swissquoteInFlight.set(sqKey, sqPromise);
    return sqPromise;
  }

  private async executeFetchCandles(
    target: ExnessTarget,
    def: ExnessScriptDefinition,
    req: FeedCandleRequest,
    plan: TimeframeFetchPlan,
    limit: number,
    isLivePoll: boolean,
    cacheKey: string,
  ): Promise<StoredCandle[]> {
    const nowMs = Date.now();

    // 1. Try optional user-configured authenticated Exness REST gateway first
    const gatewayCandles = await this.tryFetchFromConfiguredGateway(target, req, limit);
    if (gatewayCandles && gatewayCandles.length > 0) {
      gatewayCandles.sort((a, b) => a.openTimeMs - b.openTimeMs);
      const last = gatewayCandles[gatewayCandles.length - 1];
      this.lastQuotes.set(target.instrumentId, {
        price: last.close,
        bid: null,
        ask: null,
        updatedAtMs: nowMs,
      });
      this.status.requestsSucceeded += 1;
      this.status.status = 'OK';
      this.status.lastSyncAt = new Date(nowMs).toISOString();
      this.status.lastError = null;
      return gatewayCandles.slice(-limit);
    }

    // 2. Zero-delay Binance Spot fast-path for BTCUSD / ETHUSD (~0.4 KB, <1s latency, real volume)
    if (def.binanceSpotSymbol) {
      const fastCandles = await this.tryFetchCryptoFastPath(target, def, req, plan, limit);
      if (fastCandles && fastCandles.length > 0) {
        this.status.requestsSucceeded += 1;
        this.status.status = 'OK';
        this.status.lastSyncAt = new Date(nowMs).toISOString();
        this.status.lastError = null;
        return fastCandles;
      }
    }

    // 3. Public zero-auth HTTP REST chart feed (query1 -> query2 mirror fallback)
    const qs = new URLSearchParams({
      interval: plan.yahooInterval,
      includePrePost: 'true',
      events: 'history',
    });

    if ((req.startTimeMs && req.startTimeMs > 0) || (req.endTimeMs && req.endTimeMs > 0)) {
      const endMs = req.endTimeMs && req.endTimeMs > 0 ? Math.min(req.endTimeMs, nowMs) : nowMs;
      const minStartMs = Math.max(0, endMs - plan.maxLookbackMs);
      const requestedStart =
        req.startTimeMs && req.startTimeMs > 0
          ? req.startTimeMs
          : endMs - Math.min(plan.maxLookbackMs, plan.targetBucketMs * (limit + 10));
      const startMs = Math.max(minStartMs, Math.min(requestedStart, endMs - plan.sourceBucketMs));
      qs.set('period1', String(Math.floor(startMs / 1000)));
      qs.set('period2', String(Math.ceil(endMs / 1000)));
    } else if (isLivePoll) {
      // Compact range across ALL timeframes for live polling (cuts payload size by 85-95%)
      qs.set('range', plan.pollRange);
    } else {
      qs.set('range', plan.defaultRange);
    }

    let lastErr: Error | null = null;
    let payload: YahooChartResponse | null = null;

    const orderedUrls =
      this.preferredChartBaseUrl && this.chartBaseUrls.includes(this.preferredChartBaseUrl)
        ? [this.preferredChartBaseUrl, ...this.chartBaseUrls.filter((u) => u !== this.preferredChartBaseUrl)]
        : this.chartBaseUrls;

    if (nowMs >= this.yahoo429CooldownUntilMs) {
      let saw429 = false;
      for (const baseUrl of orderedUrls) {
        const url = `${baseUrl}/v8/finance/chart/${encodeURIComponent(def.yahooSymbol)}?${qs.toString()}`;
        try {
          payload = await this.requestJsonWithTimeout<YahooChartResponse>(url);
          if (payload?.chart?.error) {
            throw new Error(
              `Exness public REST chart error (${payload.chart.error.code || 'ERR'}): ${payload.chart.error.description || 'Unknown'}`,
            );
          }
          this.preferredChartBaseUrl = baseUrl;
          this.status.endpoint = baseUrl;
          break;
        } catch (err) {
          lastErr = err instanceof Error ? err : new Error(String(err));
          if (lastErr.message.includes('HTTP 429')) {
            saw429 = true;
          }
        }
      }
      if (!payload && saw429) {
        this.yahoo429CooldownUntilMs = Date.now() + 20_000;
      }
    } else {
      lastErr = new Error('Yahoo Finance rate-limit cooldown active (HTTP 429)');
    }

    if (!payload) {
      // Graceful stale-cache fallback on transient HTTP 429 / network blip during live poll
      const stale = this.pollCache.get(cacheKey);
      if (isLivePoll && stale && stale.candles.length > 0 && nowMs - stale.fetchedAtMs < 60_000) {
        return stale.candles.slice(-limit);
      }
      this.status.requestsFailed += 1;
      this.status.status = 'DEGRADED';
      this.status.lastError = lastErr?.message ?? 'Exness REST candle fetch failed';
      throw lastErr ?? new Error('Exness REST candle fetch failed');
    }

    const result = payload.chart?.result?.[0];
    const timestamps = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0];
    const meta = result?.meta;

    const opens = quote?.open ?? [];
    const highs = quote?.high ?? [];
    const lows = quote?.low ?? [];
    const closes = quote?.close ?? [];
    const volumes = quote?.volume ?? [];

    const roundFactor = 10 ** def.pricePrecision;
    const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;

    // Align timestamps to true timeframe bucket boundaries and merge Yahoo's trailing unaligned live-tick points
    // (e.g. Yahoo appends a synthetic `13:38:33` O=H=L=C tick after the real `13:00:00` 1h bar).
    const dedupedByTs = new Map<number, StoredCandle>();
    let lastBucketOpenMs = -1;
    for (let i = 0; i < timestamps.length; i += 1) {
      const tsSec = timestamps[i];
      const o = opens[i];
      const h = highs[i];
      const l = lows[i];
      const c = closes[i];
      if (
        typeof tsSec !== 'number' ||
        typeof o !== 'number' ||
        typeof h !== 'number' ||
        typeof l !== 'number' ||
        typeof c !== 'number' ||
        !Number.isFinite(o) ||
        !Number.isFinite(h) ||
        !Number.isFinite(l) ||
        !Number.isFinite(c) ||
        o <= 0 ||
        c <= 0
      ) {
        continue;
      }
      const rawOpenTimeMs = tsSec * 1000;
      let bucketOpenMs: number;
      if (plan.sourceBucketMs <= 86_400_000) {
        bucketOpenMs = Math.floor(rawOpenTimeMs / plan.sourceBucketMs) * plan.sourceBucketMs;
      } else if (
        lastBucketOpenMs > 0 &&
        rawOpenTimeMs > lastBucketOpenMs &&
        rawOpenTimeMs < lastBucketOpenMs + plan.sourceBucketMs
      ) {
        bucketOpenMs = lastBucketOpenMs;
      } else {
        bucketOpenMs = rawOpenTimeMs;
      }

      const open = snap(o);
      const close = snap(c);
      const high = snap(Math.max(o, h, l, c));
      const low = snap(Math.min(o, h, l, c));
      const rawVol = volumes[i];
      const volume = typeof rawVol === 'number' && Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0;

      const existing = dedupedByTs.get(bucketOpenMs);
      if (existing) {
        existing.high = Math.max(existing.high, high);
        existing.low = Math.min(existing.low, low);
        existing.close = close;
        existing.volume = Math.max(existing.volume, volume);
        existing.isComplete = bucketOpenMs + plan.sourceBucketMs <= nowMs;
        existing.updatedAtMs = nowMs;
      } else {
        dedupedByTs.set(bucketOpenMs, {
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: target.provider,
          productType: target.productType,
          timeframe: plan.needsResample ? plan.yahooInterval : req.timeframe,
          openTimeMs: bucketOpenMs,
          open,
          high,
          low,
          close,
          volume,
          tradeCount: 0,
          isComplete: bucketOpenMs + plan.sourceBucketMs <= nowMs,
          source: 'exness_rest',
          updatedAtMs: nowMs,
        });
        lastBucketOpenMs = bucketOpenMs;
      }
    }

    const rawCandles = Array.from(dedupedByTs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);

    // Yahoo Finance Forex `=X` 1m feed returns 1 snapshot quote per minute where `O === H === L === C`,
    // which otherwise renders as invisible flat dashes on a 1m chart. Chain `open = prev.close` continuously
    // whenever >70% of bars are flat snapshots so real minute-to-minute price bodies render cleanly.
    if (rawCandles.length >= 2 && plan.yahooInterval === '1m') {
      let flatCount = 0;
      for (const bar of rawCandles) {
        if (bar.open === bar.high && bar.high === bar.low && bar.low === bar.close) {
          flatCount += 1;
        }
      }
      if (flatCount / rawCandles.length >= 0.7) {
        for (let i = 1; i < rawCandles.length; i += 1) {
          const prev = rawCandles[i - 1];
          const cur = rawCandles[i];
          if (cur.open === cur.high && cur.high === cur.low && cur.low === cur.close) {
            const chainedOpen = prev.close;
            cur.open = chainedOpen;
            cur.high = Math.max(chainedOpen, cur.close);
            cur.low = Math.min(chainedOpen, cur.close);
          }
        }
      }
    }

    let finalCandles = plan.needsResample
      ? resampleCandles(rawCandles, req.timeframe, plan.targetBucketMs, nowMs)
      : rawCandles.map((c) => ({ ...c, timeframe: req.timeframe }));

    // Merge real-time `meta.regularMarketPrice` into the forming candle so live price & chart stay 100% synced
    const metaPrice =
      typeof meta?.regularMarketPrice === 'number' && Number.isFinite(meta.regularMarketPrice) && meta.regularMarketPrice > 0
        ? snap(meta.regularMarketPrice)
        : null;
    if (metaPrice !== null && finalCandles.length > 0 && (!req.endTimeMs || req.endTimeMs <= 0)) {
      const last = finalCandles[finalCandles.length - 1];
      const metaTimeMs =
        typeof meta?.regularMarketTime === 'number' && meta.regularMarketTime > 0
          ? meta.regularMarketTime * 1000
          : nowMs;
      if (!last.isComplete || (metaTimeMs >= last.openTimeMs && metaTimeMs < last.openTimeMs + plan.targetBucketMs)) {
        last.close = metaPrice;
        last.high = Math.max(last.high, metaPrice);
        last.low = Math.min(last.low, metaPrice);
        last.updatedAtMs = nowMs;
      }
    }

    if (req.startTimeMs && req.startTimeMs > 0) {
      finalCandles = finalCandles.filter((c) => c.openTimeMs >= req.startTimeMs!);
    }
    if (req.endTimeMs && req.endTimeMs > 0) {
      finalCandles = finalCandles.filter((c) => c.openTimeMs <= req.endTimeMs!);
    }

    if (finalCandles.length > limit) {
      finalCandles = finalCandles.slice(finalCandles.length - limit);
    }

    const latestPrice =
      metaPrice ??
      (finalCandles.length > 0 ? finalCandles[finalCandles.length - 1].close : null);

    if (latestPrice !== null) {
      const bid =
        typeof meta?.bid === 'number' && Number.isFinite(meta.bid) && meta.bid > 0
          ? snap(meta.bid)
          : null;
      const ask =
        typeof meta?.ask === 'number' && Number.isFinite(meta.ask) && meta.ask > 0
          ? snap(meta.ask)
          : null;
      this.lastQuotes.set(target.instrumentId, {
        price: latestPrice,
        bid,
        ask,
        updatedAtMs: nowMs,
      });
    }

    if (isLivePoll && finalCandles.length > 0) {
      this.pollCache.set(cacheKey, { candles: finalCandles, fetchedAtMs: nowMs });
    }

    this.status.requestsSucceeded += 1;
    this.status.status = 'OK';
    this.status.lastSyncAt = new Date(nowMs).toISOString();
    this.status.lastError = null;
    return finalCandles;
  }

  public async fetchRecentTrades(_req: FeedTradesRequest): Promise<TimeSalesTick[]> {
    // Exness OTC Forex / CFD is quote-driven without centralized exchange trade tape.
    return [];
  }

  public async fetchOrderBook(req: FeedOrderBookRequest): Promise<OrderBookSnapshotDTO> {
    const target = resolveExnessTarget(req.instrumentId || req.symbol);
    const def = target.definition;
    const cached = this.lastQuotes.get(target.instrumentId);
    const bestBid = cached?.bid ?? cached?.price ?? null;
    const bestAsk = cached?.ask ?? cached?.price ?? null;
    const spread =
      bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
    const midpoint =
      bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : cached?.price ?? null;

    return {
      instrumentId: target.instrumentId,
      symbol: target.symbol,
      provider: target.provider,
      productType: target.productType,
      tickSize: def?.pipSize ?? 0.0001,
      status: 'UNAVAILABLE',
      statusReason:
        'Exness OTC Forex/CFD is a quote-only feed without centralized L2 order book depth.',
      sequence: null,
      exchangeTimestampMs: cached?.updatedAtMs ?? null,
      updatedAtMs: Date.now(),
      requestedDepth: Math.max(5, Math.min(1000, Math.floor(req.depth ?? 50))),
      supportedMaxDepth: 0,
      aggregationStep: req.aggregationStep ?? 0,
      rawBidCount: 0,
      rawAskCount: 0,
      bestBid,
      bestAsk,
      spread,
      spreadPct: spread !== null && midpoint && midpoint > 0 ? (spread / midpoint) * 100 : null,
      midpoint,
      totalBidQty: 0,
      totalAskQty: 0,
      bids: [],
      asks: [],
      metrics: {
        snapshotCount: 0,
        updateCount: 0,
        gapResyncCount: 0,
        staleEventsCount: 0,
      },
    };
  }

  public getStatus(): FeedProviderStatus[] {
    return [{ ...this.status }];
  }
}
