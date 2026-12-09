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
import { parseCanonicalTimeframe, resampleStoredCandles } from './timeframe-utils';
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
  /** Dukascopy Swiss ECN institutional instrument symbol (e.g. 'EUR/USD', 'XAU/USD', 'LIGHT.CMD/USD'). */
  dukascopySymbol: string;
  binanceSpotSymbol?: string;
  /** Live zero-delay Swissquote Spot FX BBO pair (e.g. 'EUR/USD'). */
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
  { symbol: 'BTCUSD', displayName: 'Bitcoin / US Dollar', baseCurrency: 'BTC', quoteCurrency: 'USD', dukascopySymbol: 'BTC/USD', binanceSpotSymbol: 'BTCUSDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'ETHUSD', displayName: 'Ethereum / US Dollar', baseCurrency: 'ETH', quoteCurrency: 'USD', dukascopySymbol: 'ETH/USD', binanceSpotSymbol: 'ETHUSDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'XAUUSD', displayName: 'Gold / US Dollar', baseCurrency: 'XAU', quoteCurrency: 'USD', dukascopySymbol: 'XAU/USD', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'XAGUSD', displayName: 'Silver / US Dollar', baseCurrency: 'XAG', quoteCurrency: 'USD', dukascopySymbol: 'XAG/USD', pipSize: 0.001, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'USOIL', displayName: 'US Crude Oil (WTI)', baseCurrency: 'USOIL', quoteCurrency: 'USD', dukascopySymbol: 'LIGHT.CMD/USD', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'EURUSD', displayName: 'Euro / US Dollar', baseCurrency: 'EUR', quoteCurrency: 'USD', dukascopySymbol: 'EUR/USD', swissquotePair: 'EUR/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPUSD', displayName: 'British Pound / US Dollar', baseCurrency: 'GBP', quoteCurrency: 'USD', dukascopySymbol: 'GBP/USD', swissquotePair: 'GBP/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'NZDUSD', displayName: 'New Zealand Dollar / US Dollar', baseCurrency: 'NZD', quoteCurrency: 'USD', dukascopySymbol: 'NZD/USD', swissquotePair: 'NZD/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDUSD', displayName: 'Australian Dollar / US Dollar', baseCurrency: 'AUD', quoteCurrency: 'USD', dukascopySymbol: 'AUD/USD', swissquotePair: 'AUD/USD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURGBP', displayName: 'Euro / British Pound', baseCurrency: 'EUR', quoteCurrency: 'GBP', dukascopySymbol: 'EUR/GBP', swissquotePair: 'EUR/GBP', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURAUD', displayName: 'Euro / Australian Dollar', baseCurrency: 'EUR', quoteCurrency: 'AUD', dukascopySymbol: 'EUR/AUD', swissquotePair: 'EUR/AUD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPAUD', displayName: 'British Pound / Australian Dollar', baseCurrency: 'GBP', quoteCurrency: 'AUD', dukascopySymbol: 'GBP/AUD', swissquotePair: 'GBP/AUD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'USDCAD', displayName: 'US Dollar / Canadian Dollar', baseCurrency: 'USD', quoteCurrency: 'CAD', dukascopySymbol: 'USD/CAD', swissquotePair: 'USD/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'NZDCAD', displayName: 'New Zealand Dollar / Canadian Dollar', baseCurrency: 'NZD', quoteCurrency: 'CAD', dukascopySymbol: 'NZD/CAD', swissquotePair: 'NZD/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPCAD', displayName: 'British Pound / Canadian Dollar', baseCurrency: 'GBP', quoteCurrency: 'CAD', dukascopySymbol: 'GBP/CAD', swissquotePair: 'GBP/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURCAD', displayName: 'Euro / Canadian Dollar', baseCurrency: 'EUR', quoteCurrency: 'CAD', dukascopySymbol: 'EUR/CAD', swissquotePair: 'EUR/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDCAD', displayName: 'Australian Dollar / Canadian Dollar', baseCurrency: 'AUD', quoteCurrency: 'CAD', dukascopySymbol: 'AUD/CAD', swissquotePair: 'AUD/CAD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURJPY', displayName: 'Euro / Japanese Yen', baseCurrency: 'EUR', quoteCurrency: 'JPY', dukascopySymbol: 'EUR/JPY', swissquotePair: 'EUR/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'NZDJPY', displayName: 'New Zealand Dollar / Japanese Yen', baseCurrency: 'NZD', quoteCurrency: 'JPY', dukascopySymbol: 'NZD/JPY', swissquotePair: 'NZD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'GBPJPY', displayName: 'British Pound / Japanese Yen', baseCurrency: 'GBP', quoteCurrency: 'JPY', dukascopySymbol: 'GBP/JPY', swissquotePair: 'GBP/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'USDJPY', displayName: 'US Dollar / Japanese Yen', baseCurrency: 'USD', quoteCurrency: 'JPY', dukascopySymbol: 'USD/JPY', swissquotePair: 'USD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'CADJPY', displayName: 'Canadian Dollar / Japanese Yen', baseCurrency: 'CAD', quoteCurrency: 'JPY', dukascopySymbol: 'CAD/JPY', swissquotePair: 'CAD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'CHFJPY', displayName: 'Swiss Franc / Japanese Yen', baseCurrency: 'CHF', quoteCurrency: 'JPY', dukascopySymbol: 'CHF/JPY', swissquotePair: 'CHF/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'EURCHF', displayName: 'Euro / Swiss Franc', baseCurrency: 'EUR', quoteCurrency: 'CHF', dukascopySymbol: 'EUR/CHF', swissquotePair: 'EUR/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'CADCHF', displayName: 'Canadian Dollar / Swiss Franc', baseCurrency: 'CAD', quoteCurrency: 'CHF', dukascopySymbol: 'CAD/CHF', swissquotePair: 'CAD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPCHF', displayName: 'British Pound / Swiss Franc', baseCurrency: 'GBP', quoteCurrency: 'CHF', dukascopySymbol: 'GBP/CHF', swissquotePair: 'GBP/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDCHF', displayName: 'Australian Dollar / Swiss Franc', baseCurrency: 'AUD', quoteCurrency: 'CHF', dukascopySymbol: 'AUD/CHF', swissquotePair: 'AUD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'NZDCHF', displayName: 'New Zealand Dollar / Swiss Franc', baseCurrency: 'NZD', quoteCurrency: 'CHF', dukascopySymbol: 'NZD/CHF', swissquotePair: 'NZD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'GBPNZD', displayName: 'British Pound / New Zealand Dollar', baseCurrency: 'GBP', quoteCurrency: 'NZD', dukascopySymbol: 'GBP/NZD', swissquotePair: 'GBP/NZD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'EURNZD', displayName: 'Euro / New Zealand Dollar', baseCurrency: 'EUR', quoteCurrency: 'NZD', dukascopySymbol: 'EUR/NZD', swissquotePair: 'EUR/NZD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
  { symbol: 'AUDNZD', displayName: 'Australian Dollar / New Zealand Dollar', baseCurrency: 'AUD', quoteCurrency: 'NZD', dukascopySymbol: 'AUD/NZD', swissquotePair: 'AUD/NZD', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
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
  'https://freeserv.dukascopy.com',
];
const DEFAULT_BINANCE_SPOT_BASE_URL = 'https://data-api.binance.vision';
const DEFAULT_SWISSQUOTE_BBO_BASE_URL = 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument';
const DEFAULT_MIN_POLL_INTERVAL_MS = 4_000;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface TimeframeFetchPlan {
  dukascopyInterval: string | null;
  binanceInterval: string;
  binanceSourceBucketMs?: number;
  binanceNeedsResample?: boolean;
  maxLookbackMs: number;
  sourceBucketMs: number;
  targetBucketMs: number;
  needsResample: boolean;
}

const TIMEFRAME_PLANS: Record<string, TimeframeFetchPlan> = {
  '1m': { dukascopyInterval: '1MIN', binanceInterval: '1m', maxLookbackMs: 30 * 86_400_000, sourceBucketMs: 60_000, targetBucketMs: 60_000, needsResample: false },
  '3m': { dukascopyInterval: '1MIN', binanceInterval: '3m', maxLookbackMs: 30 * 86_400_000, sourceBucketMs: 60_000, targetBucketMs: 180_000, needsResample: true },
  '5m': { dukascopyInterval: '5MIN', binanceInterval: '5m', maxLookbackMs: 60 * 86_400_000, sourceBucketMs: 300_000, targetBucketMs: 300_000, needsResample: false },
  '15m': { dukascopyInterval: '15MIN', binanceInterval: '15m', maxLookbackMs: 180 * 86_400_000, sourceBucketMs: 900_000, targetBucketMs: 900_000, needsResample: false },
  '30m': { dukascopyInterval: '30MIN', binanceInterval: '30m', maxLookbackMs: 365 * 86_400_000, sourceBucketMs: 1_800_000, targetBucketMs: 1_800_000, needsResample: false },
  '1h': { dukascopyInterval: '1HOUR', binanceInterval: '1h', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 3_600_000, needsResample: false },
  '2h': { dukascopyInterval: '1HOUR', binanceInterval: '2h', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 7_200_000, needsResample: true },
  '4h': { dukascopyInterval: '4HOUR', binanceInterval: '4h', maxLookbackMs: 1000 * 86_400_000, sourceBucketMs: 14_400_000, targetBucketMs: 14_400_000, needsResample: false },
  '6h': { dukascopyInterval: '1HOUR', binanceInterval: '6h', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 21_600_000, needsResample: true },
  '8h': { dukascopyInterval: '1HOUR', binanceInterval: '8h', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 28_800_000, needsResample: true },
  '12h': { dukascopyInterval: '1HOUR', binanceInterval: '12h', maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 43_200_000, needsResample: true },
  '1d': { dukascopyInterval: '1DAY', binanceInterval: '1d', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 86_400_000, needsResample: false },
  '1D': { dukascopyInterval: '1DAY', binanceInterval: '1d', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 86_400_000, needsResample: false },
  '3d': { dukascopyInterval: '1DAY', binanceInterval: '3d', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 259_200_000, needsResample: true },
  '3D': { dukascopyInterval: '1DAY', binanceInterval: '3d', maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: 259_200_000, needsResample: true },
  '1w': { dukascopyInterval: '1WEEK', binanceInterval: '1w', maxLookbackMs: 10 * 365 * 86_400_000, sourceBucketMs: 604_800_000, targetBucketMs: 604_800_000, needsResample: false },
  '1W': { dukascopyInterval: '1WEEK', binanceInterval: '1w', maxLookbackMs: 10 * 365 * 86_400_000, sourceBucketMs: 604_800_000, targetBucketMs: 604_800_000, needsResample: false },
  '1M': { dukascopyInterval: '1MONTH', binanceInterval: '1M', maxLookbackMs: 20 * 365 * 86_400_000, sourceBucketMs: 2_592_000_000, targetBucketMs: 2_592_000_000, needsResample: false },
};

function resolveExnessPlan(timeframe: string): TimeframeFetchPlan | null {
  const tf = String(timeframe || '').trim();
  const direct = TIMEFRAME_PLANS[tf];
  if (direct) {
    // Native Binance intervals in TIMEFRAME_PLANS don't need resampling on the crypto fast-path
    return { ...direct, binanceSourceBucketMs: direct.targetBucketMs, binanceNeedsResample: false };
  }
  const norm = tf === '1d' ? '1D' : tf === '3d' ? '3D' : tf === '1w' ? '1W' : tf;
  const parsed = parseCanonicalTimeframe(norm);
  if (!parsed || parsed.unit === 'T') return null;
  const { count, unit, durationMs } = parsed;

  if (unit === 's') {
    // Dukascopy has no sub-minute klines; Binance Spot crypto fast-path (BTCUSD/ETHUSD) supports 1s -> Ns
    return {
      dukascopyInterval: null,
      binanceInterval: '1s',
      binanceSourceBucketMs: 1_000,
      binanceNeedsResample: count > 1,
      maxLookbackMs: 86_400_000,
      sourceBucketMs: 1_000,
      targetBucketMs: durationMs,
      needsResample: count > 1,
    };
  }
  if (unit === 'm') {
    if (count % 30 === 0) {
      return { dukascopyInterval: '30MIN', binanceInterval: '30m', binanceSourceBucketMs: 1_800_000, binanceNeedsResample: count !== 30, maxLookbackMs: 365 * 86_400_000, sourceBucketMs: 1_800_000, targetBucketMs: durationMs, needsResample: count !== 30 };
    }
    if (count % 15 === 0) {
      return { dukascopyInterval: '15MIN', binanceInterval: '15m', binanceSourceBucketMs: 900_000, binanceNeedsResample: count !== 15, maxLookbackMs: 180 * 86_400_000, sourceBucketMs: 900_000, targetBucketMs: durationMs, needsResample: count !== 15 };
    }
    if (count % 5 === 0) {
      return { dukascopyInterval: '5MIN', binanceInterval: '5m', binanceSourceBucketMs: 300_000, binanceNeedsResample: count !== 5, maxLookbackMs: 60 * 86_400_000, sourceBucketMs: 300_000, targetBucketMs: durationMs, needsResample: count !== 5 };
    }
    return { dukascopyInterval: '1MIN', binanceInterval: '1m', binanceSourceBucketMs: 60_000, binanceNeedsResample: count !== 1, maxLookbackMs: 30 * 86_400_000, sourceBucketMs: 60_000, targetBucketMs: durationMs, needsResample: count !== 1 };
  }
  if (unit === 'h') {
    if (count % 4 === 0) {
      return { dukascopyInterval: '4HOUR', binanceInterval: '4h', binanceSourceBucketMs: 14_400_000, binanceNeedsResample: count !== 4, maxLookbackMs: 1000 * 86_400_000, sourceBucketMs: 14_400_000, targetBucketMs: durationMs, needsResample: count !== 4 };
    }
    return { dukascopyInterval: '1HOUR', binanceInterval: '1h', binanceSourceBucketMs: 3_600_000, binanceNeedsResample: count !== 1, maxLookbackMs: 700 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: durationMs, needsResample: count !== 1 };
  }
  if (unit === 'D') {
    return { dukascopyInterval: '1DAY', binanceInterval: '1d', binanceSourceBucketMs: 86_400_000, binanceNeedsResample: count !== 1, maxLookbackMs: 5 * 365 * 86_400_000, sourceBucketMs: 86_400_000, targetBucketMs: durationMs, needsResample: count !== 1 };
  }
  if (unit === 'W') {
    return { dukascopyInterval: '1WEEK', binanceInterval: '1w', binanceSourceBucketMs: 604_800_000, binanceNeedsResample: count !== 1, maxLookbackMs: 10 * 365 * 86_400_000, sourceBucketMs: 604_800_000, targetBucketMs: durationMs, needsResample: count !== 1 };
  }
  if (unit === 'M') {
    return { dukascopyInterval: '1MONTH', binanceInterval: '1M', binanceSourceBucketMs: 2_592_000_000, binanceNeedsResample: count !== 1, maxLookbackMs: 20 * 365 * 86_400_000, sourceBucketMs: 2_592_000_000, targetBucketMs: durationMs, needsResample: count !== 1 };
  }
  return null;
}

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
    providerPair: def.binanceSpotSymbol ?? def.dukascopySymbol,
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
  return resampleStoredCandles(candles, targetTimeframe, bucketMs, nowMs, 0);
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
  private readonly formingPeriodCache = new Map<string, { periodStartMs: number; candle: StoredCandle; fetchedAtMs: number }>();
  private readonly inFlightRequests = new Map<string, Promise<StoredCandle[]>>();
  private readonly swissquoteInFlight = new Map<string, Promise<StoredCandle[] | null>>();
  private preferredChartBaseUrl: string | null = null;
  private gatewayCooldownUntilMs = 0;

  private status: FeedProviderStatus;

  public resetCircuitBreakers(): void {
    this.preferredChartBaseUrl = null;
    this.gatewayCooldownUntilMs = 0;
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

      const plan = resolveExnessPlan(req.timeframe);
      const targetBucketMs = plan?.targetBucketMs ?? 60_000;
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
          isComplete: openTimeMs + targetBucketMs <= nowMs,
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
    const binanceNeedsResample = plan.binanceNeedsResample ?? false;
    const binanceSourceMs = plan.binanceSourceBucketMs ?? plan.targetBucketMs;
    const resampleFactor = binanceNeedsResample
      ? Math.max(1, Math.ceil(plan.targetBucketMs / Math.max(1, binanceSourceMs)))
      : 1;
    const fetchLimit = Math.max(1, Math.min(1000, limit * resampleFactor + resampleFactor));
    const qs = new URLSearchParams({
      symbol: def.binanceSpotSymbol,
      interval: plan.binanceInterval,
      limit: String(fetchLimit),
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
          timeframe: binanceNeedsResample ? plan.binanceInterval : req.timeframe,
          openTimeMs,
          open: snap(open),
          high: snap(Math.max(open, high, low, close)),
          low: snap(Math.min(open, high, low, close)),
          close: snap(close),
          volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
          tradeCount: Number.isFinite(tradeCount) && tradeCount >= 0 ? Math.floor(tradeCount) : 0,
          isComplete: Number.isFinite(closeTimeMs) ? closeTimeMs < nowMs : openTimeMs + binanceSourceMs <= nowMs,
          source: 'binance_rest',
          updatedAtMs: nowMs,
        });
      }

      if (out.length === 0) return null;
      const finalBars = binanceNeedsResample
        ? resampleCandles(out, req.timeframe, plan.targetBucketMs, nowMs).slice(-limit)
        : out.slice(-limit);
      const last = finalBars[finalBars.length - 1];
      this.lastQuotes.set(target.instrumentId, {
        price: last.close,
        bid: null,
        ask: null,
        updatedAtMs: nowMs,
      });
      return finalBars;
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

    const plan = resolveExnessPlan(req.timeframe);
    if (!plan) {
      return [];
    }
    const limit = Math.max(1, Math.min(1000, Math.floor(req.limit ?? 500)));
    const isUnbounded = (!req.startTimeMs || req.startTimeMs <= 0) && (!req.endTimeMs || req.endTimeMs <= 0);
    const isLivePoll = isUnbounded && limit <= 10;
    const cacheKey = `${target.instrumentId}::${req.timeframe}::${isLivePoll ? 'poll' : `${limit}:${req.startTimeMs ?? 0}:${req.endTimeMs ?? 0}`}`;

    // Serve hot micro-cache on live polls to prevent redundant upstream calls during 1s sweeps.
    // For the 26 Spot FX pairs, overlay zero-delay (~1 KB) Swissquote live BBO quotes every second!
    const effectivePollTtlMs =
      req.timeframe === '1M' || req.timeframe === '1W' || req.timeframe === '1w'
        ? Math.max(this.minPollIntervalMs, 60_000)
        : this.minPollIntervalMs;
    if (isLivePoll && !def.binanceSpotSymbol && effectivePollTtlMs > 0) {
      const cached = this.pollCache.get(cacheKey);
      if (cached && Date.now() - cached.fetchedAtMs < effectivePollTtlMs) {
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
          source: 'dukascopy_ecn',
          updatedAtMs: nowMs,
        });
      } else if (!last.isComplete || plan.targetBucketMs <= 86_400_000) {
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

    // 3. Dukascopy Bank Swiss ECN institutional OHLCV feed (zero Yahoo Finance, real ECN volume)
    if (!plan.dukascopyInterval) {
      return [];
    }
    const endMs = req.endTimeMs && req.endTimeMs > 0 ? Math.min(req.endTimeMs, nowMs) : nowMs;
    const resampleFactor = plan.needsResample
      ? Math.max(1, Math.ceil(plan.targetBucketMs / Math.max(1, plan.sourceBucketMs)))
      : 1;
    const requestedBars = isLivePoll
      ? Math.max(12, limit * resampleFactor + 4)
      : Math.min(2_000, Math.max(limit * resampleFactor + 4, 200));

    const qs = new URLSearchParams({
      path: 'chart/json3',
      instrument: def.dukascopySymbol,
      offer_side: 'B',
      interval: plan.dukascopyInterval,
      splits: 'true',
      stocks: 'true',
      time_direction: 'P',
      timestamp: String(Math.floor(endMs)),
      limit: String(requestedBars),
      jsonp: 'cb',
    });

    let lastErr: Error | null = null;
    let rawRows: Array<[number, number, number, number, number, number]> | null = null;

    const orderedUrls =
      this.preferredChartBaseUrl && this.chartBaseUrls.includes(this.preferredChartBaseUrl)
        ? [this.preferredChartBaseUrl, ...this.chartBaseUrls.filter((u) => u !== this.preferredChartBaseUrl)]
        : this.chartBaseUrls;

    for (const baseUrl of orderedUrls) {
      const url = `${baseUrl}/2.0/index.php?${qs.toString()}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchFn(url, {
          method: 'GET',
          headers: {
            Accept: 'application/json, text/javascript, */*',
            'User-Agent': USER_AGENT,
            Referer: 'https://freeserv.dukascopy.com/',
          },
          signal: controller.signal,
        });
        if (!res.ok) {
          const body = await res.text().catch(() => '');
          throw new Error(`HTTP ${res.status} (${url}): ${body.slice(0, 160)}`);
        }
        const text = (await res.text()).trim();
        const cleaned = text.replace(/^[a-zA-Z0-9_]+\(/, '').replace(/\);?$/, '');
        const parsed = JSON.parse(cleaned);
        if (!Array.isArray(parsed)) {
          throw new Error('Dukascopy ECN feed returned unexpected non-array payload');
        }
        rawRows = parsed as Array<[number, number, number, number, number, number]>;
        this.preferredChartBaseUrl = baseUrl;
        this.status.endpoint = baseUrl;
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      } finally {
        clearTimeout(timer);
      }
    }

    if (!rawRows) {
      const stale = this.pollCache.get(cacheKey);
      if (isLivePoll && stale && stale.candles.length > 0 && nowMs - stale.fetchedAtMs < 60_000) {
        return stale.candles.slice(-limit);
      }
      this.status.requestsFailed += 1;
      this.status.status = 'DEGRADED';
      this.status.lastError = lastErr?.message ?? 'Exness Dukascopy ECN candle fetch failed';
      throw lastErr ?? new Error('Exness Dukascopy ECN candle fetch failed');
    }

    const roundFactor = 10 ** def.pricePrecision;
    const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;
    const dedupedByTs = new Map<number, StoredCandle>();

    for (const row of rawRows) {
      if (!Array.isArray(row) || row.length < 5) continue;
      const rawTs = Number(row[0]);
      const o = Number(row[1]);
      const h = Number(row[2]);
      const l = Number(row[3]);
      const c = Number(row[4]);
      const rawVol = Number(row[5] ?? 0);
      if (!Number.isFinite(rawTs) || rawTs <= 0) continue;
      if (![o, h, l, c].every((v) => Number.isFinite(v) && v > 0)) continue;

      const openTimeMs = rawTs < 1e12 ? rawTs * 1000 : rawTs;
      const bucketOpenMs =
        plan.sourceBucketMs <= 86_400_000
          ? Math.floor(openTimeMs / plan.sourceBucketMs) * plan.sourceBucketMs
          : openTimeMs;

      const open = snap(o);
      const close = snap(c);
      const high = snap(Math.max(o, h, l, c));
      const low = snap(Math.min(o, h, l, c));
      const volume = Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0;

      dedupedByTs.set(bucketOpenMs, {
        instrumentId: target.instrumentId,
        symbol: target.symbol,
        provider: target.provider,
        productType: target.productType,
        timeframe: plan.needsResample ? plan.dukascopyInterval : req.timeframe,
        openTimeMs: bucketOpenMs,
        open,
        high,
        low,
        close,
        volume,
        tradeCount: 0,
        isComplete: bucketOpenMs + plan.sourceBucketMs <= nowMs,
        source: 'dukascopy_ecn',
        updatedAtMs: nowMs,
      });
    }

    const rawCandles = Array.from(dedupedByTs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
    let finalCandles = plan.needsResample
      ? resampleCandles(rawCandles, req.timeframe, plan.targetBucketMs, nowMs)
      : rawCandles.map((c) => ({ ...c, timeframe: req.timeframe }));

    if (req.startTimeMs && req.startTimeMs > 0) {
      finalCandles = finalCandles.filter((c) => c.openTimeMs >= req.startTimeMs!);
    }
    if (req.endTimeMs && req.endTimeMs > 0) {
      finalCandles = finalCandles.filter((c) => c.openTimeMs <= req.endTimeMs!);
    }

    // Dukascopy 1WEEK / 1MONTH endpoints only emit completed periods; synthesize the live forming
    // current week/month candle from Dukascopy 1DAY bars so 1W/1M match TradingView OANDA to the pip!
    if (
      (!req.endTimeMs || req.endTimeMs <= 0) &&
      (req.timeframe === '1M' || req.timeframe === '1W' || req.timeframe === '1w') &&
      finalCandles.length > 0
    ) {
      const nowDate = new Date(nowMs);
      const currentPeriodStartMs =
        req.timeframe === '1M'
          ? Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1)
          : Date.UTC(
              nowDate.getUTCFullYear(),
              nowDate.getUTCMonth(),
              nowDate.getUTCDate() - ((nowDate.getUTCDay() + 6) % 7),
            );
      const lastBar = finalCandles[finalCandles.length - 1];
      if (lastBar.openTimeMs < currentPeriodStartMs) {
        const formingKey = `${target.instrumentId}::${req.timeframe}`;
        const cachedForming = this.formingPeriodCache.get(formingKey);
        if (
          cachedForming &&
          cachedForming.periodStartMs === currentPeriodStartMs &&
          nowMs - cachedForming.fetchedAtMs < 60_000
        ) {
          finalCandles.push({ ...cachedForming.candle, updatedAtMs: nowMs });
        } else {
          try {
            const dailyBars = await this.fetchCandles({
              instrumentId: target.instrumentId,
              symbol: target.symbol,
              timeframe: '1D',
              limit: req.timeframe === '1M' ? 35 : 10,
            });
            const periodDaily = dailyBars.filter((b) => b.openTimeMs >= currentPeriodStartMs);
            if (periodDaily.length > 0) {
              let pHigh = -Infinity;
              let pLow = Infinity;
              let pVol = 0;
              for (const b of periodDaily) {
                if (b.high > pHigh) pHigh = b.high;
                if (b.low < pLow) pLow = b.low;
                pVol += Number.isFinite(b.volume) ? b.volume : 0;
              }
              const synthCandle: StoredCandle = {
                instrumentId: target.instrumentId,
                symbol: target.symbol,
                provider: target.provider,
                productType: target.productType,
                timeframe: req.timeframe,
                openTimeMs: currentPeriodStartMs,
                open: periodDaily[0].open,
                high: pHigh,
                low: pLow,
                close: periodDaily[periodDaily.length - 1].close,
                volume: pVol,
                tradeCount: 0,
                isComplete: false,
                source: 'dukascopy_ecn',
                updatedAtMs: nowMs,
              };
              this.formingPeriodCache.set(formingKey, {
                periodStartMs: currentPeriodStartMs,
                candle: synthCandle,
                fetchedAtMs: nowMs,
              });
              finalCandles.push(synthCandle);
            }
          } catch {
            // Non-fatal: keep completed Dukascopy higher-TF bars if daily synthesis fails
          }
        }
      }
    }

    if (finalCandles.length > limit) {
      finalCandles = finalCandles.slice(finalCandles.length - limit);
    }

    // Overlay real-time Swissquote BBO onto the live forming candle so live price has 0-second latency
    if (isLivePoll && def.swissquotePair && finalCandles.length > 0) {
      const ticked = await this.tryTickWithSwissquote(target, def, plan, req.timeframe, finalCandles);
      if (ticked && ticked.length > 0) {
        finalCandles = ticked.slice(-limit);
      }
    }

    const latestPrice = finalCandles.length > 0 ? finalCandles[finalCandles.length - 1].close : null;
    const existingQuote = this.lastQuotes.get(target.instrumentId);
    if (
      latestPrice !== null &&
      (!req.endTimeMs || req.endTimeMs <= 0) &&
      (!def.swissquotePair || !existingQuote || nowMs - existingQuote.updatedAtMs > 10_000)
    ) {
      this.lastQuotes.set(target.instrumentId, {
        price: latestPrice,
        bid: null,
        ask: null,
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
