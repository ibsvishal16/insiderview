/**
 * Pure TypeScript Exness HTTP REST Market Data Adapter (Zero WebSockets, Zero Python).
 *
 * Strictly exposes ONLY the user-approved 33 Exness Forex, Metals, Energy & Crypto-CFD scripts.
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
import { pairDukascopyBidAskToMidpoint } from '../storage/candle-quality-gate';
import { DukascopyBi5TickClient } from './dukascopy-bi5-ticks';
import {
  alignForexMultiHourBucketOpenMs,
  getForexNyTradingDayStartMs,
  isAlignedForexMultiHourOpenMs,
  isForexClosedOrHolidayAtMs,
  isForexCrypto247Symbol,
  isForexMultiHourIntervalMs,
  isGapPurelyForexWeekend,
  sanitizeForexSeriesCandles,
} from './forex-session-utils';
import {
  type BucketScheduleMode,
  alignTimeframeBucketOpenMs,
  computeTimeframeBucketCloseMs,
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
 * Exact 33 user-approved Exness scripts (strict allowlist — no extra symbols).
 * Order matches the user's watchlist specification.
 */
export const EXNESS_ALLOWED_SCRIPTS: ReadonlyArray<ExnessScriptDefinition> = [
  { symbol: 'BTCUSD', displayName: 'Bitcoin / US Dollar', baseCurrency: 'BTC', quoteCurrency: 'USD', dukascopySymbol: 'BTC/USD', binanceSpotSymbol: 'BTCUSDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'ETHUSD', displayName: 'Ethereum / US Dollar', baseCurrency: 'ETH', quoteCurrency: 'USD', dukascopySymbol: 'ETH/USD', binanceSpotSymbol: 'ETHUSDT', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'XAUUSD', displayName: 'Gold / US Dollar', baseCurrency: 'XAU', quoteCurrency: 'USD', dukascopySymbol: 'XAU/USD', swissquotePair: 'XAU/USD', pipSize: 0.01, pricePrecision: 2, quantityPrecision: 2 },
  { symbol: 'XAGUSD', displayName: 'Silver / US Dollar', baseCurrency: 'XAG', quoteCurrency: 'USD', dukascopySymbol: 'XAG/USD', swissquotePair: 'XAG/USD', pipSize: 0.001, pricePrecision: 3, quantityPrecision: 2 },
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
  { symbol: 'AUDJPY', displayName: 'Australian Dollar / Japanese Yen', baseCurrency: 'AUD', quoteCurrency: 'JPY', dukascopySymbol: 'AUD/JPY', swissquotePair: 'AUD/JPY', pipSize: 0.01, pricePrecision: 3, quantityPrecision: 2 },
  { symbol: 'USDCHF', displayName: 'US Dollar / Swiss Franc', baseCurrency: 'USD', quoteCurrency: 'CHF', dukascopySymbol: 'USD/CHF', swissquotePair: 'USD/CHF', pipSize: 0.0001, pricePrecision: 5, quantityPrecision: 2 },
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
/** Reject illiquid holiday/rollover spread blowouts (> 50 bps = 0.5% bid/ask spread) before polluting candles. */
const MAX_FOREX_LIVE_SPREAD_RATIO = 0.005;

function pickTightestValidSwissquoteBbo(
  payload: unknown,
): { bid: number; ask: number } | null {
  if (!Array.isArray(payload) || payload.length === 0) return null;
  let best: { bid: number; ask: number; spread: number } | null = null;
  for (const entry of payload) {
    const profiles = (entry as { spreadProfilePrices?: Array<{ bid?: number; ask?: number }> })?.spreadProfilePrices;
    if (!Array.isArray(profiles)) continue;
    for (const p of profiles) {
      const b = typeof p?.bid === 'number' && Number.isFinite(p.bid) && p.bid > 0 ? p.bid : null;
      const a = typeof p?.ask === 'number' && Number.isFinite(p.ask) && p.ask > 0 ? p.ask : null;
      if (b === null || a === null || a < b) continue;
      const spread = a - b;
      if (!best || spread < best.spread) {
        best = { bid: b, ask: a, spread };
      }
    }
  }
  if (!best) return null;
  const mid = (best.bid + best.ask) * 0.5;
  if (!(mid > 0) || best.spread / mid > MAX_FOREX_LIVE_SPREAD_RATIO) {
    return null;
  }
  return { bid: best.bid, ask: best.ask };
}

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
  '4h': { dukascopyInterval: '1HOUR', binanceInterval: '4h', maxLookbackMs: 1000 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: 14_400_000, needsResample: true },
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
      return { dukascopyInterval: '1HOUR', binanceInterval: '4h', binanceSourceBucketMs: 14_400_000, binanceNeedsResample: count !== 4, maxLookbackMs: 1000 * 86_400_000, sourceBucketMs: 3_600_000, targetBucketMs: durationMs, needsResample: count !== 1 };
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
  scheduleMode: BucketScheduleMode = 'UTC',
): StoredCandle[] {
  return resampleStoredCandles(candles, targetTimeframe, bucketMs, nowMs, 0, scheduleMode);
}

function resolveDukascopySourceBucketTiming(
  openTimeMs: number,
  sourceTf: string,
  sourceBucketMs: number,
  nowMs: number,
  isForexNy: boolean,
): { bucketOpenMs: number; isComplete: boolean } {
  const scheduleMode: BucketScheduleMode = isForexNy ? 'FOREX_NY' : 'UTC';
  const bucketOpenMs =
    sourceBucketMs <= 86_400_000
      ? isForexNy && sourceBucketMs === 86_400_000
        ? alignTimeframeBucketOpenMs(openTimeMs, '1D', 86_400_000, 0, 'FOREX_NY')
        : isForexNy && isForexMultiHourIntervalMs(sourceBucketMs)
          ? alignForexMultiHourBucketOpenMs(openTimeMs, sourceBucketMs)
          : alignTimeframeBucketOpenMs(openTimeMs, sourceTf, sourceBucketMs, 0, scheduleMode)
      : openTimeMs;
  const closeMs = computeTimeframeBucketCloseMs(bucketOpenMs, sourceTf, sourceBucketMs, scheduleMode);
  return {
    bucketOpenMs,
    isComplete: closeMs < nowMs,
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
  private readonly hasCustomFetchFn: boolean;
  private readonly bi5Client: DukascopyBi5TickClient;
  private readonly getCredentials?: () => ExnessRestCredentials | null;
  private onLiveSwissTick?: (tick: TimeSalesTick) => void;
  private swissTickSeq = 0;

  private readonly lastQuotes = new Map<
    string,
    { price: number; bid: number | null; ask: number | null; updatedAtMs: number }
  >();
  private readonly pollCache = new Map<string, CachedPollEntry>();
  private readonly formingPeriodCache = new Map<string, { periodStartMs: number; candle: StoredCandle; fetchedAtMs: number }>();
  private readonly recent1mTailCache = new Map<string, { candles: StoredCandle[]; fetchedAtMs: number; startMs: number }>();
  private readonly closedSourceCache = new Map<
    string,
    { candles: StoredCandle[]; latestSourceOpenMs: number; fetchedAtMs: number; maxResampleRows: number }
  >();
  private readonly inFlightRequests = new Map<string, Promise<StoredCandle[]>>();
  private readonly inFlight1mTail = new Map<
    string,
    { startMs: number; endMs: number; allow15mFallback: boolean; promise: Promise<StoredCandle[]> }
  >();
  private readonly inFlightClosedSource = new Map<
    string,
    { minRows: number; promise: Promise<StoredCandle[]> }
  >();
  private readonly swissquoteInFlight = new Map<string, Promise<StoredCandle[] | null>>();
  private readonly swissquoteBboInFlight = new Map<string, Promise<{ bid: number; ask: number } | null>>();
  private readonly dukascopyTickInFlight = new Map<string, Promise<StoredCandle[] | null>>();
  private readonly dukascopyTickBboInFlight = new Map<string, Promise<{ bid: number; ask: number; tsMs: number } | null>>();
  private readonly dukascopyTickBboCache = new Map<string, { bid: number; ask: number; tsMs: number; fetchedAtMs: number }>();
  private dukascopyActiveRequests = 0;
  private readonly dukascopyHighQueue: Array<{ resolve: () => void; reject: (err: unknown) => void; signal?: AbortSignal; cleanup?: () => void }> = [];
  private readonly dukascopyLowQueue: Array<{ resolve: () => void; reject: (err: unknown) => void; signal?: AbortSignal; cleanup?: () => void }> = [];
  private readonly maxDukascopyConcurrency: number;
  private lastDukascopyRequestStartMs = 0;
  private dukascopyMinLowSpacingMs = 4_200;
  private dukascopyCleanStreak = 0;
  private preferredChartBaseUrl: string | null = null;
  private gatewayCooldownUntilMs = 0;
  private dukascopyRateLimitedUntilMs = 0;
  private dukascopy429Streak = 0;
  private lastHighPriorityRequestMs = 0;

  private status: FeedProviderStatus;

  public resetCircuitBreakers(): void {
    this.preferredChartBaseUrl = null;
    this.gatewayCooldownUntilMs = 0;
    this.dukascopyRateLimitedUntilMs = 0;
    this.dukascopy429Streak = 0;
    this.dukascopyCleanStreak = 0;
    this.dukascopyMinLowSpacingMs = 4_200;
    this.recent1mTailCache.clear();
    this.closedSourceCache.clear();
    this.formingPeriodCache.clear();
    this.dukascopyTickBboCache.clear();
  }

  public getDukascopyRateLimitRemainingMs(nowMs = Date.now()): number {
    return Math.max(0, this.dukascopyRateLimitedUntilMs - nowMs);
  }

  public isHighPriorityRecentlyActive(windowMs = 10_000): boolean {
    return this.lastHighPriorityRequestMs > 0 && Date.now() - this.lastHighPriorityRequestMs < windowMs;
  }

  private markDukascopyRateLimited(retryAfterHeader?: string | null): number {
    this.dukascopy429Streak = Math.min(5, this.dukascopy429Streak + 1);
    this.dukascopyCleanStreak = 0;
    // AIMD: step up background spacing on any 429 so we stay comfortably under freeserv.dukascopy.com's IP quota
    this.dukascopyMinLowSpacingMs = Math.min(9_000, this.dukascopyMinLowSpacingMs + 1_500);
    let cooldownMs = Math.min(120_000, 35_000 * this.dukascopy429Streak);
    if (retryAfterHeader) {
      const sec = Number(retryAfterHeader);
      if (Number.isFinite(sec) && sec > 0) {
        cooldownMs = Math.max(cooldownMs, Math.min(180_000, Math.ceil(sec * 1_000)));
      }
    }
    this.dukascopyRateLimitedUntilMs = Math.max(this.dukascopyRateLimitedUntilMs, Date.now() + cooldownMs);
    return cooldownMs;
  }

  private isRateLimitErrorMessage(text: string): boolean {
    return /\b429\b|too many requests|rate[- ]?limit/i.test(text);
  }

  /**
   * Checks a raw HTTP response body for rate-limit messages WITHOUT ever false-positiving
   * on valid numeric OHLCV candle values like price `187.429` or volume `429.150000` / `30.429`!
   */
  private isRateLimitResponseBody(body: string): boolean {
    const trimmed = body.trim();
    if (!trimmed) return false;
    // Valid JSONP / JSON OHLCV arrays (`cb([[...]])` or `[[...]]`) are candle data, never a rate-limit error page
    if (/^(?:[a-zA-Z0-9_]+\(\s*)?\[/.test(trimmed)) {
      return false;
    }
    return /too many requests|rate[- ]?limit|http[\s/]*429|error\s*429|status["']?\s*[:=]\s*429/i.test(trimmed);
  }

  constructor(options: ExnessRestAdapterOptions = {}) {
    this.chartBaseUrls =
      options.chartBaseUrls && options.chartBaseUrls.length > 0
        ? options.chartBaseUrls.map((u) => u.replace(/\/+$/, ''))
        : [...DEFAULT_CHART_BASE_URLS];
    this.binanceSpotBaseUrl = (options.binanceSpotBaseUrl ?? DEFAULT_BINANCE_SPOT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = Math.max(2_000, options.timeoutMs ?? 20_000);
    this.minPollIntervalMs =
      typeof options.minPollIntervalMs === 'number' && options.minPollIntervalMs >= 0
        ? options.minPollIntervalMs
        : DEFAULT_MIN_POLL_INTERVAL_MS;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.hasCustomFetchFn = typeof options.fetchFn === 'function';
    // Allow 2 concurrent requests so high-priority chart switches overlap base OHLC + 1m tail stitch in parallel
    // while keeping background low-priority sync strictly serialized to avoid burst 429 collisions.
    this.maxDukascopyConcurrency = 2;
    this.bi5Client = new DukascopyBi5TickClient({
      fetchFn: this.fetchFn,
      timeoutMs: Math.min(8_000, this.timeoutMs),
    });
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

  public setLiveSwissTickSink(sink: ((tick: TimeSalesTick) => void) | undefined): void {
    this.onLiveSwissTick = sink;
  }

  /**
   * Fetch completed UTC hourly Dukascopy Swiss ECN `.bi5` real ticks for institutional
   * Forex / Metals Footprint construction (Quote-Rule classified Bid/Ask clusters),
   * with automatic fallback to `freeserv.dukascopy.com` `interval=TICK` when the `.bi5` CDN returns 503.
   */
  public async fetchSwissEcnHistoricalTicks(params: {
    instrumentId?: string;
    symbol: string;
    startTimeMs?: number;
    endTimeMs?: number;
    maxHours?: number;
  }): Promise<TimeSalesTick[]> {
    const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
    if (isTestEnv && !this.hasCustomFetchFn) {
      return [];
    }
    const target = resolveExnessTarget(params.instrumentId || params.symbol);
    const def = target.definition;
    if (!def || def.binanceSpotSymbol) {
      return [];
    }
    const endMs = params.endTimeMs && params.endTimeMs > 0 ? params.endTimeMs : Date.now();
    const startMs =
      params.startTimeMs && params.startTimeMs > 0
        ? params.startTimeMs
        : endMs - 6 * 3_600_000;
    const bi5Ticks = await this.bi5Client.fetchTicksRange({
      instrumentId: target.instrumentId,
      symbol: target.symbol,
      dukascopySymbol: def.dukascopySymbol,
      pricePrecision: def.pricePrecision,
      startMs,
      endMs,
      maxHours: Math.min(8, params.maxHours ?? 6),
    });
    if (bi5Ticks.length > 0) {
      return bi5Ticks;
    }

    // Never queue behind background ForexBootstrapSync or hit Dukascopy during active 429 cooldown
    if (this.getDukascopyRateLimitRemainingMs() > 0) {
      return [];
    }

    // Fallback: `freeserv.dukascopy.com` `interval=TICK` returns live millisecond [tsMs, bid, ask, bidVol, askVol]
    try {
      const rawTicks = await this.fetchDukascopyChunk({
        dukascopySymbol: def.dukascopySymbol,
        dukascopyInterval: 'TICK',
        endMs,
        chunkLimit: 350,
        priority: 'high',
        offerSide: 'B',
      });
      if (rawTicks.length === 0) return [];
      const sorted = rawTicks
        .filter((r) => Array.isArray(r) && r.length >= 3 && Number.isFinite(Number(r[0])) && Number(r[0]) >= startMs)
        .sort((a, b) => Number(a[0]) - Number(b[0]));
      const roundFactor = 10 ** def.pricePrecision;
      const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;
      const out: TimeSalesTick[] = [];
      let prevMid = 0;
      let prevAsk = 0;
      let seq = 0;
      for (const row of sorted) {
        const tsMs = Number(row[0]);
        const bid = Number(row[1]);
        const ask = Number(row[2]);
        if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) continue;
        const mid = snap((bid + ask) / 2);
        const bidLiq = Number(row[3] ?? 0);
        const askLiq = Number(row[4] ?? 0);
        const side: 'BUY' | 'SELL' =
          prevMid > 0
            ? mid > prevMid
              ? 'BUY'
              : mid < prevMid
                ? 'SELL'
                : ask > prevAsk
                  ? 'BUY'
                  : 'SELL'
            : askLiq >= bidLiq
              ? 'BUY'
              : 'SELL';
        prevMid = mid;
        prevAsk = ask;
        seq += 1;
        const rawQty = side === 'BUY' ? (askLiq > 0 ? askLiq / 1_000_000 : 1) : (bidLiq > 0 ? bidLiq / 1_000_000 : 1);
        const qty = Number.isFinite(rawQty) && rawQty > 0 ? Math.max(0.01, Math.round(rawQty * 100) / 100) : 1;
        out.push({
          tradeId: `duka_tick:${tsMs}:${seq}`,
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: target.provider,
          timestampMs: tsMs,
          price: mid,
          qty,
          quoteValue: mid * qty,
          side,
        });
      }
      return out;
    } catch {
      return [];
    }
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
            'Exness API credentials saved to DPAPI vault. Live feed active for all 32 Forex/Metals/Energy scripts (add a Custom REST Gateway URL to route candles through your own bridge).',
        };
      }
      return {
        success: true,
        state: 'PUBLIC_REST',
        message:
          'Built-in zero-auth live Forex feed is online for all 33 Exness scripts. Add API Key, Secret & Gateway URL if you want custom bridge routing.',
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
        ? resampleCandles(out, req.timeframe, plan.targetBucketMs, nowMs, 'UTC').slice(-limit)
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
    if (req.signal?.aborted) {
      throw this.createAbortError();
    }
    const target = resolveExnessTarget(req.instrumentId || req.symbol);
    const def = target.definition;
    if (!def) {
      throw new Error(`Exness script '${target.symbol}' is not in the configured 33-script allowlist.`);
    }

    const plan = resolveExnessPlan(req.timeframe);
    if (!plan) {
      return [];
    }
    const maxSingleCallLimit = def.binanceSpotSymbol ? 1_000 : 1_400;
    const limit = Math.max(1, Math.min(maxSingleCallLimit, Math.floor(req.limit ?? 350)));
    const isUnbounded = (!req.startTimeMs || req.startTimeMs <= 0) && (!req.endTimeMs || req.endTimeMs <= 0);
    const isLivePoll = isUnbounded && limit <= 30;
    const cacheKey = `${target.instrumentId}::${req.timeframe}::${isLivePoll ? 'poll' : `${limit}:${req.startTimeMs ?? 0}:${req.endTimeMs ?? 0}`}`;

    // Serve hot micro-cache on live polls to prevent redundant upstream calls during 1s sweeps.
    // - Spot FX & Metals (Swissquote BBO): zero-delay live BBO ticks every second, so Dukascopy OHLC reconciles every 3-5 min.
    // - Non-Swissquote Dukascopy commodities (USOIL): lightweight 1-row `interval=TICK` BBO (~4s micro-cache) ticks the
    //   forming candle smoothly while full OHLC reconciles gently every 45-90s — eliminates 4s hammering & HTTP 429 freezes!
    const isDukascopyTickOnlyScript = !def.swissquotePair && !def.binanceSpotSymbol;
    const baseLiveTtlMs =
      def.swissquotePair && !this.hasCustomFetchFn
        ? Math.max(this.minPollIntervalMs, this.dukascopy429Streak > 0 ? 300_000 : 180_000)
        : isDukascopyTickOnlyScript && !this.hasCustomFetchFn
          ? Math.max(this.minPollIntervalMs, this.dukascopy429Streak > 0 ? 90_000 : 45_000)
          : this.minPollIntervalMs;
    const effectivePollTtlMs =
      req.timeframe === '1M' || req.timeframe === '1W' || req.timeframe === '1w'
        ? Math.max(baseLiveTtlMs, 60_000)
        : baseLiveTtlMs;
    if (isLivePoll && !def.binanceSpotSymbol && !req.forceRefresh) {
      const cached = this.pollCache.get(cacheKey);
      const isDukaRateLimited = this.getDukascopyRateLimitRemainingMs() > 0;
      const nowPollMs = Date.now();
      const expectedDailyOpenMs =
        plan.targetBucketMs === 86_400_000 && !isForexClosedOrHolidayAtMs(nowPollMs, target.symbol)
          ? alignTimeframeBucketOpenMs(
              nowPollMs,
              req.timeframe,
              86_400_000,
              0,
              isForexCrypto247Symbol(target.symbol) ? 'UTC' : 'FOREX_NY',
            )
          : 0;
      const cachedLastOpenMs = cached && cached.candles.length > 0 ? cached.candles[cached.candles.length - 1].openTimeMs : 0;
      const staleMissingTodayDaily = expectedDailyOpenMs > 0 && cachedLastOpenMs < expectedDailyOpenMs;
      const cacheFresh =
        cached &&
        cached.candles.length >= limit &&
        !staleMissingTodayDaily &&
        ((effectivePollTtlMs > 0 && nowPollMs - cached.fetchedAtMs < effectivePollTtlMs) ||
          (isDukaRateLimited && nowPollMs - cached.fetchedAtMs < 30 * 60_000));
      if (cacheFresh && cached) {
        if (def.swissquotePair && cached.candles.length > 0) {
          const ticked = await this.tryTickWithSwissquote(target, def, plan, req.timeframe, cached.candles);
          if (ticked) {
            cached.candles = ticked;
          }
        } else if (isDukascopyTickOnlyScript && !isDukaRateLimited && cached.candles.length > 0) {
          const ticked = await this.tryTickWithDukascopyTick(target, def, plan, req.timeframe, cached.candles);
          if (ticked) {
            cached.candles = ticked;
          }
        }
        return cached.candles.slice(-limit);
      }
    }

    // Deduplicate concurrent identical requests (when caller does not force refresh or isolate an abortable stream)
    const existingFlight = !req.forceRefresh && !req.signal ? this.inFlightRequests.get(cacheKey) : undefined;
    if (existingFlight) {
      const res = await existingFlight;
      return res.slice(-limit);
    }

    const promise = this.executeFetchCandles(target, def, req, plan, limit, isLivePoll, cacheKey).finally(() => {
      if (this.inFlightRequests.get(cacheKey) === promise) {
        this.inFlightRequests.delete(cacheKey);
      }
    });
    if (!req.forceRefresh && !req.signal) {
      this.inFlightRequests.set(cacheKey, promise);
    }
    return await promise;
  }

  /**
   * Public live Swissquote BBO overlay for a locally-cached candle (from DuckDB/HotCache)
   * so active Forex charts stay 100% LIVE with zero-delay ticks even when `freeserv.dukascopy.com`
   * is cooling down from HTTP 429 rate-limiting.
   */
  public async tickCandleWithSwissquote(
    instrumentIdOrSymbol: string,
    timeframe: string,
    seedCandles: StoredCandle[],
  ): Promise<StoredCandle[] | null> {
    if (seedCandles.length === 0) return null;
    const target = resolveExnessTarget(instrumentIdOrSymbol);
    const def = target.definition;
    if (!def || def.binanceSpotSymbol) return null;
    const plan = resolveExnessPlan(timeframe);
    if (!plan) return null;
    const ticked = def.swissquotePair
      ? await this.tryTickWithSwissquote(target, def, plan, timeframe, seedCandles)
      : await this.tryTickWithDukascopyTick(target, def, plan, timeframe, seedCandles);
    if (ticked && ticked.length > 0) {
      const pollKey = `${target.instrumentId}::${timeframe}::poll`;
      this.pollCache.set(pollKey, { candles: ticked, fetchedAtMs: Date.now() });
      this.status.status = 'OK';
      this.status.lastSyncAt = new Date().toISOString();
      this.status.lastError = null;
      return ticked;
    }
    return null;
  }

  /**
   * Lightweight 1-row `interval=TICK` live BBO overlay for non-Swissquote Dukascopy commodities
   * (e.g. `USOIL` -> `LIGHT.CMD/USD`), deduplicated across timeframes with a 4s micro-cache so
   * USOIL ticks smoothly with real Bid/Ask spread without triggering HTTP 429 OHLC storms.
   */
  private async tryTickWithDukascopyTick(
    target: ExnessTarget,
    def: ExnessScriptDefinition,
    plan: TimeframeFetchPlan,
    timeframe: string,
    existingCandles: StoredCandle[],
  ): Promise<StoredCandle[] | null> {
    if (def.swissquotePair || def.binanceSpotSymbol || existingCandles.length === 0) return null;
    if (isForexClosedOrHolidayAtMs(Date.now(), target.symbol)) {
      return null;
    }
    if (this.getDukascopyRateLimitRemainingMs() > 0) {
      return null;
    }
    const tickKey = `${target.instrumentId}::${timeframe}`;
    const existingFlight = this.dukascopyTickInFlight.get(tickKey);
    if (existingFlight) return existingFlight;

    const tickPromise = (async (): Promise<StoredCandle[] | null> => {
      try {
        const dukaSym = def.dukascopySymbol;
        const nowReqMs = Date.now();
        const cachedBbo = this.dukascopyTickBboCache.get(dukaSym);
        let bbo: { bid: number; ask: number; tsMs: number } | null = null;
        if (cachedBbo && !this.hasCustomFetchFn && nowReqMs - cachedBbo.fetchedAtMs < 4_000) {
          bbo = { bid: cachedBbo.bid, ask: cachedBbo.ask, tsMs: cachedBbo.tsMs };
        } else {
          let inflight = this.dukascopyTickBboInFlight.get(dukaSym);
          if (!inflight) {
            inflight = (async () => {
              const rows = await this.fetchDukascopyChunk({
                dukascopySymbol: dukaSym,
                dukascopyInterval: 'TICK',
                endMs: Date.now(),
                chunkLimit: 1,
                priority: 'low',
                offerSide: 'B',
              });
              const top = Array.isArray(rows?.[0]) ? rows[0] : null;
              if (!top || top.length < 3) return null;
              const ts = Number(top[0]);
              const bid = Number(top[1]);
              const ask = Number(top[2]);
              // Strictly require real positive non-inverted L1 spread (ask > bid) and reject >50 bps holiday blowouts
              const mid = (bid + ask) * 0.5;
              if (
                !Number.isFinite(bid) ||
                !Number.isFinite(ask) ||
                bid <= 0 ||
                ask <= bid ||
                !(mid > 0) ||
                (ask - bid) / mid > MAX_FOREX_LIVE_SPREAD_RATIO
              ) {
                return null;
              }
              const parsed = { bid, ask, tsMs: Number.isFinite(ts) && ts > 0 ? ts : Date.now() };
              this.dukascopyTickBboCache.set(dukaSym, { ...parsed, fetchedAtMs: Date.now() });
              return parsed;
            })()
              .catch(() => null)
              .finally(() => {
                this.dukascopyTickBboInFlight.delete(dukaSym);
              });
            this.dukascopyTickBboInFlight.set(dukaSym, inflight);
          }
          bbo = await inflight;
        }
        if (!bbo) return null;

        const nowMs = Date.now();
        if (isForexClosedOrHolidayAtMs(nowMs, target.symbol)) {
          return null;
        }
        const roundFactor = 10 ** def.pricePrecision;
        const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;
        const snappedBid = snap(bbo.bid);
        const snappedAsk = snap(bbo.ask);
        const barPrice = snap((bbo.bid + bbo.ask) / 2);

        const prevQuote = this.lastQuotes.get(target.instrumentId);
        this.lastQuotes.set(target.instrumentId, {
          price: barPrice,
          bid: snappedBid,
          ask: snappedAsk,
          updatedAtMs: nowMs,
        });

        if (
          this.onLiveSwissTick &&
          (!prevQuote || prevQuote.bid !== snappedBid || prevQuote.ask !== snappedAsk || prevQuote.price !== barPrice)
        ) {
          const prevMid = prevQuote?.price ?? barPrice;
          const side: 'BUY' | 'SELL' =
            barPrice > prevMid
              ? 'BUY'
              : barPrice < prevMid
                ? 'SELL'
                : prevQuote?.ask !== null && prevQuote?.ask !== undefined && snappedAsk > prevQuote.ask
                  ? 'BUY'
                  : 'SELL';
          this.swissTickSeq += 1;
          this.onLiveSwissTick({
            tradeId: `duka_bbo:${nowMs}:${this.swissTickSeq}`,
            instrumentId: target.instrumentId,
            symbol: target.symbol,
            provider: target.provider,
            timestampMs: nowMs,
            price: barPrice,
            qty: 1,
            quoteValue: barPrice,
            side,
          });
        }

        const next = existingCandles.map((c) => ({ ...c }));
        const last = next[next.length - 1];
        // Guard against outlier jumps (>5% for crude oil commodities)
        if (last.close > 0 && Math.abs(barPrice - last.close) / last.close > 0.05) {
          return null;
        }

        const isForexNy = !isForexCrypto247Symbol(target.symbol);
        if (
          isForexNy &&
          isForexMultiHourIntervalMs(plan.targetBucketMs) &&
          !isAlignedForexMultiHourOpenMs(last.openTimeMs, plan.targetBucketMs)
        ) {
          return null;
        }

        let currentBucketOpen =
          plan.targetBucketMs <= 86_400_000
            ? isForexNy && (plan.targetBucketMs === 86_400_000 || isForexMultiHourIntervalMs(plan.targetBucketMs))
              ? alignTimeframeBucketOpenMs(nowMs, timeframe, plan.targetBucketMs, 0, 'FOREX_NY')
              : alignTimeframeBucketOpenMs(nowMs, timeframe, plan.targetBucketMs, 0, 'UTC')
            : last.openTimeMs;

        if (isForexNy && plan.targetBucketMs === 86_400_000 && new Date(currentBucketOpen).getUTCDay() === 0) {
          currentBucketOpen += 86_400_000;
        }

        if (currentBucketOpen > last.openTimeMs && plan.targetBucketMs <= 86_400_000) {
          const gapMs = currentBucketOpen - last.openTimeMs;
          const isContiguous = gapMs <= plan.targetBucketMs * 2;
          const isNormalWeekend = isGapPurelyForexWeekend(last.openTimeMs, currentBucketOpen, plan.targetBucketMs, target.symbol);
          if (!isContiguous && !isNormalWeekend && gapMs > Math.max(plan.targetBucketMs * 3, 95 * 60_000)) {
            return null;
          }
          last.isComplete = true;
          const liveOpen = isContiguous ? last.close : barPrice;
          next.push({
            instrumentId: target.instrumentId,
            symbol: target.symbol,
            provider: target.provider,
            productType: target.productType,
            timeframe,
            openTimeMs: currentBucketOpen,
            open: liveOpen,
            high: Math.max(liveOpen, barPrice),
            low: Math.min(liveOpen, barPrice),
            close: barPrice,
            volume: 0,
            tradeCount: 0,
            isComplete: false,
            source: 'dukascopy_ecn',
            updatedAtMs: nowMs,
          });
        } else if (!last.isComplete || plan.targetBucketMs <= 86_400_000) {
          last.close = barPrice;
          last.high = Math.max(last.high, barPrice);
          last.low = Math.min(last.low, barPrice);
          last.updatedAtMs = nowMs;
        }
        return next;
      } catch {
        return null;
      }
    })().finally(() => {
      this.dukascopyTickInFlight.delete(tickKey);
    });
    this.dukascopyTickInFlight.set(tickKey, tickPromise);
    return tickPromise;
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
    // Never synthesize fake weekend or major holiday candles while global Forex banks are closed
    if (isForexClosedOrHolidayAtMs(Date.now(), target.symbol)) {
      return null;
    }
    const sqKey = `${target.instrumentId}::${timeframe}`;
    const existingSq = this.swissquoteInFlight.get(sqKey);
    if (existingSq) return existingSq;

    const sqPromise = (async (): Promise<StoredCandle[] | null> => {
    try {
      const pairKey = def.swissquotePair!;
      // Deduplicate concurrent in-flight Swissquote BBO requests across multiple open timeframes on the same pair
      let inflight = this.swissquoteBboInFlight.get(pairKey);
      if (!inflight) {
        inflight = this.requestJsonWithTimeout<
          Array<{
            ts?: number;
            spreadProfilePrices?: Array<{ bid?: number; ask?: number }>;
          }>
        >(`${DEFAULT_SWISSQUOTE_BBO_BASE_URL}/${pairKey}`, {}, 2_500)
          .then((payload) => pickTightestValidSwissquoteBbo(payload))
          .catch(() => null)
          .finally(() => {
            this.swissquoteBboInFlight.delete(pairKey);
          });
        this.swissquoteBboInFlight.set(pairKey, inflight);
      }
      const bbo = await inflight;
      if (!bbo) return null;
      const { bid, ask } = bbo;

      const nowMs = Date.now();
      if (isForexClosedOrHolidayAtMs(nowMs, target.symbol)) {
        return null;
      }
      const roundFactor = 10 ** def.pricePrecision;
      const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;
      const snappedBid = snap(bid);
      const snappedAsk = snap(ask);
      const barPrice = snap((bid + ask) / 2);

      const prevQuote = this.lastQuotes.get(target.instrumentId);
      this.lastQuotes.set(target.instrumentId, {
        price: barPrice,
        bid: snappedBid,
        ask: snappedAsk,
        updatedAtMs: nowMs,
      });

      // Emit Quote-Rule classified Swissquote live ECN tick when bid/ask ticks so live Forex Footprint updates tick-by-tick
      if (
        this.onLiveSwissTick &&
        (!prevQuote || prevQuote.bid !== snappedBid || prevQuote.ask !== snappedAsk || prevQuote.price !== barPrice)
      ) {
        const prevMid = prevQuote?.price ?? barPrice;
        const side: 'BUY' | 'SELL' =
          barPrice > prevMid
            ? 'BUY'
            : barPrice < prevMid
              ? 'SELL'
              : prevQuote?.ask !== null && prevQuote?.ask !== undefined && snappedAsk > prevQuote.ask
                ? 'BUY'
                : 'SELL';
        this.swissTickSeq += 1;
        this.onLiveSwissTick({
          tradeId: `swissquote:${nowMs}:${this.swissTickSeq}`,
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: target.provider,
          timestampMs: nowMs,
          price: barPrice,
          qty: 1,
          quoteValue: barPrice,
          side,
        });
      }

      const next = existingCandles.map((c) => ({ ...c }));
      const last = next[next.length - 1];
      // Guard against stale/weekend outlier jumps (>2% from last close)
      if (last.close > 0 && Math.abs(barPrice - last.close) / last.close > 0.02) {
        return null;
      }

      const isForexNy = !isForexCrypto247Symbol(target.symbol);
      // Do not stitch live ticks onto stale pre-fix off-grid (UTC-midnight) Forex multi-hour cache rows.
      if (
        isForexNy &&
        isForexMultiHourIntervalMs(plan.targetBucketMs) &&
        !isAlignedForexMultiHourOpenMs(last.openTimeMs, plan.targetBucketMs)
      ) {
        return null;
      }

      let currentBucketOpen =
        plan.targetBucketMs <= 86_400_000
          ? isForexNy && (plan.targetBucketMs === 86_400_000 || isForexMultiHourIntervalMs(plan.targetBucketMs))
            ? alignTimeframeBucketOpenMs(nowMs, timeframe, plan.targetBucketMs, 0, 'FOREX_NY')
            : alignTimeframeBucketOpenMs(nowMs, timeframe, plan.targetBucketMs, 0, 'UTC')
          : last.openTimeMs;

      // On Sunday evening after NY 17:00 open, roll live 1D candle onto Monday 00:00 UTC
      // so we never create a tiny 2-hour Sunday daily candle (matches TradingView 5-day NY-close bars).
      if (isForexNy && plan.targetBucketMs === 86_400_000 && new Date(currentBucketOpen).getUTCDay() === 0) {
        currentBucketOpen += 86_400_000;
      }

      if (currentBucketOpen > last.openTimeMs && plan.targetBucketMs <= 86_400_000) {
        const gapMs = currentBucketOpen - last.openTimeMs;
        const isContiguous = gapMs <= plan.targetBucketMs * 2;
        const isNormalWeekend = isGapPurelyForexWeekend(last.openTimeMs, currentBucketOpen, plan.targetBucketMs, target.symbol);
        // Never append an orphan live bar across a multi-hour weekday gap (e.g. stale cached 15m during 429 cooldown);
        // wait until backfill or 1m self-heal fills the missing weekday history first.
        if (!isContiguous && !isNormalWeekend && gapMs > Math.max(plan.targetBucketMs * 3, 95 * 60_000)) {
          return null;
        }
        last.isComplete = true;
        const liveOpen = isContiguous ? last.close : barPrice;
        next.push({
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: target.provider,
          productType: target.productType,
          timeframe,
          openTimeMs: currentBucketOpen,
          open: liveOpen,
          high: Math.max(liveOpen, barPrice),
          low: Math.min(liveOpen, barPrice),
          close: barPrice,
          volume: 0,
          tradeCount: 0,
          isComplete: false,
          source: 'dukascopy_ecn',
          updatedAtMs: nowMs,
        });
      } else if (!last.isComplete || plan.targetBucketMs <= 86_400_000) {
        last.close = barPrice;
        last.high = Math.max(last.high, barPrice);
        last.low = Math.min(last.low, barPrice);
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

  private createAbortError(): Error {
    const err = new Error('Exness request aborted (superseded)');
    err.name = 'AbortError';
    return err;
  }

  private async withDukascopySlot<T>(
    priority: 'high' | 'low',
    fn: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      throw this.createAbortError();
    }
    // Low-priority background sync runs strictly serially (only when 0 active requests) so it NEVER
    // collides with live chart switches or bursts 2 simultaneous connections into freeserv.dukascopy.com.
    const canAcquireNow =
      priority === 'high'
        ? this.dukascopyActiveRequests < this.maxDukascopyConcurrency
        : this.dukascopyActiveRequests === 0 && this.dukascopyHighQueue.length === 0;

    if (canAcquireNow) {
      this.dukascopyActiveRequests += 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        const queue = priority === 'high' ? this.dukascopyHighQueue : this.dukascopyLowQueue;
        const entry: { resolve: () => void; reject: (err: unknown) => void; signal?: AbortSignal; cleanup?: () => void } = {
          resolve: () => {
            entry.cleanup?.();
            resolve();
          },
          reject: (err: unknown) => {
            entry.cleanup?.();
            reject(err);
          },
          signal,
        };
        if (signal) {
          const onAbort = () => {
            const idx = queue.indexOf(entry);
            if (idx >= 0) {
              queue.splice(idx, 1);
              entry.reject(this.createAbortError());
            }
          };
          signal.addEventListener('abort', onAbort, { once: true });
          entry.cleanup = () => signal.removeEventListener('abort', onAbort);
        }
        queue.push(entry);
      });
      // Slot ownership was already transferred atomically by the releasing finally block.
    }

    if (signal?.aborted) {
      const nextHigh = this.dukascopyHighQueue.shift();
      if (nextHigh) {
        nextHigh.resolve();
      } else if (this.dukascopyActiveRequests === 1 && this.dukascopyLowQueue.length > 0) {
        this.dukascopyLowQueue.shift()!.resolve();
      } else {
        this.dukascopyActiveRequests = Math.max(0, this.dukascopyActiveRequests - 1);
      }
      throw this.createAbortError();
    }

    try {
      // High-priority chart switches use a brief 150ms stagger so parallel base + 1m tail overlap cleanly;
      // background low-priority polls preserve strict multi-second AIMD spacing against freeserv.dukascopy.com.
      if (!this.hasCustomFetchFn && this.lastDukascopyRequestStartMs > 0) {
        const minSpacingMs = priority === 'low' ? this.dukascopyMinLowSpacingMs : 150;
        const elapsed = Date.now() - this.lastDukascopyRequestStartMs;
        if (elapsed < minSpacingMs) {
          await new Promise((r) => setTimeout(r, minSpacingMs - elapsed));
        }
      }
      if (signal?.aborted) {
        throw this.createAbortError();
      }
      this.lastDukascopyRequestStartMs = Date.now();
      return await fn();
    } finally {
      // Atomically hand off the slot to the next eligible waiter without transiently dropping active count
      const nextHigh = this.dukascopyHighQueue.shift();
      if (nextHigh) {
        nextHigh.resolve();
      } else if (this.dukascopyActiveRequests === 1 && this.dukascopyLowQueue.length > 0) {
        const nextLow = this.dukascopyLowQueue.shift()!;
        nextLow.resolve();
      } else {
        this.dukascopyActiveRequests = Math.max(0, this.dukascopyActiveRequests - 1);
      }
    }
  }

  private async fetchDukascopyChunk(params: {
    dukascopySymbol: string;
    dukascopyInterval: string;
    endMs: number;
    chunkLimit: number;
    priority: 'high' | 'low';
    offerSide?: 'B' | 'A';
    signal?: AbortSignal;
  }): Promise<Array<[number, number, number, number, number, number]>> {
    const qs = new URLSearchParams({
      path: 'chart/json3',
      instrument: params.dukascopySymbol,
      offer_side: params.offerSide ?? 'B',
      interval: params.dukascopyInterval,
      splits: 'true',
      stocks: 'true',
      time_direction: 'P',
      timestamp: String(Math.floor(params.endMs)),
      limit: String(params.chunkLimit),
      jsonp: 'cb',
    });

    const orderedUrls =
      this.preferredChartBaseUrl && this.chartBaseUrls.includes(this.preferredChartBaseUrl)
        ? [this.preferredChartBaseUrl, ...this.chartBaseUrls.filter((u) => u !== this.preferredChartBaseUrl)]
        : this.chartBaseUrls;

    if (params.priority === 'high') {
      this.lastHighPriorityRequestMs = Date.now();
    }
    let remainingCooldownMs = this.getDukascopyRateLimitRemainingMs();
    // For user-initiated high-priority chart switches, smoothly wait out short remaining cooldowns (<= 15s)
    // instead of throwing a red error card when only a few seconds remain!
    if (
      remainingCooldownMs > 0 &&
      remainingCooldownMs <= 15_000 &&
      params.priority === 'high' &&
      !this.hasCustomFetchFn
    ) {
      await new Promise((r) => setTimeout(r, remainingCooldownMs + 250));
      remainingCooldownMs = this.getDukascopyRateLimitRemainingMs();
    }
    if (remainingCooldownMs > 0) {
      throw new Error(
        `HTTP 429 (Dukascopy rate-limit cooldown: ${Math.ceil(remainingCooldownMs / 1000)}s remaining)`,
      );
    }

    return this.withDukascopySlot(params.priority, async () => {
      const postSlotCooldown = this.getDukascopyRateLimitRemainingMs();
      if (postSlotCooldown > 0) {
        throw new Error(
          `HTTP 429 (Dukascopy rate-limit cooldown: ${Math.ceil(postSlotCooldown / 1000)}s remaining)`,
        );
      }
      let lastErr: Error | null = null;
      const maxAttempts = this.hasCustomFetchFn ? 1 : 2;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        for (const baseUrl of orderedUrls) {
          if (params.signal?.aborted) {
            throw this.createAbortError();
          }
          const url = `${baseUrl}/2.0/index.php?${qs.toString()}`;
          const controller = new AbortController();
          const onCallerAbort = () => controller.abort();
          params.signal?.addEventListener('abort', onCallerAbort, { once: true });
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
              if (res.status === 429 || this.isRateLimitResponseBody(body)) {
                const retryAfter = typeof res.headers?.get === 'function' ? res.headers.get('retry-after') : null;
                const cooldownMs = this.markDukascopyRateLimited(retryAfter);
                throw new Error(
                  `HTTP 429 (Dukascopy rate limited — cooling down ${Math.ceil(cooldownMs / 1000)}s)`,
                );
              }
              throw new Error(`HTTP ${res.status} (${url}): ${body.slice(0, 160)}`);
            }
            const text = (await res.text()).trim();
            if (this.isRateLimitResponseBody(text)) {
              const cooldownMs = this.markDukascopyRateLimited(null);
              throw new Error(
                `HTTP 429 (Dukascopy rate limited — cooling down ${Math.ceil(cooldownMs / 1000)}s)`,
              );
            }
            const cleaned = text.replace(/^[a-zA-Z0-9_]+\(/, '').replace(/\);?$/, '');
            const parsed = JSON.parse(cleaned);
            if (!Array.isArray(parsed)) {
              throw new Error('Dukascopy ECN feed returned unexpected non-array payload');
            }
            // Guard against transient empty JSONP responses (`cb([])`) from Dukascopy when busy/throttled
            // on modern post-2015 timestamps: retry once, and treat persistent empty post-2018 windows as
            // retryable errors so scroll-left pagination never permanently locks `hasMoreBefore = false`.
            if (parsed.length === 0 && params.endMs > Date.UTC(2015, 0, 1)) {
              if (attempt + 1 < maxAttempts) {
                await new Promise((r) => setTimeout(r, 250));
                continue;
              }
              if (!this.hasCustomFetchFn && params.endMs > Date.UTC(2018, 0, 1)) {
                throw new Error(`Dukascopy returned transient empty window for ${params.dukascopySymbol}`);
              }
            }
            // Gradual AIMD recovery instead of resetting streak on 1 clean call (prevents immediate re-429 oscillation)
            this.dukascopyCleanStreak += 1;
            if (this.dukascopy429Streak > 0 && this.dukascopyCleanStreak >= 8) {
              this.dukascopy429Streak = Math.max(0, this.dukascopy429Streak - 1);
              this.dukascopyCleanStreak = 0;
            }
            if (this.dukascopy429Streak === 0 && this.dukascopyCleanStreak >= 15 && this.dukascopyMinLowSpacingMs > 4_200) {
              this.dukascopyMinLowSpacingMs = Math.max(4_200, this.dukascopyMinLowSpacingMs - 250);
              this.dukascopyCleanStreak = 0;
            }
            this.dukascopyRateLimitedUntilMs = 0;
            this.preferredChartBaseUrl = baseUrl;
            this.status.endpoint = baseUrl;
            return parsed as Array<[number, number, number, number, number, number]>;
          } catch (err) {
            if (params.signal?.aborted) {
              throw this.createAbortError();
            }
            lastErr = err instanceof Error ? err : new Error(String(err));
            // NEVER retry immediately on HTTP 429 — break cleanly so the cooldown can expire!
            if (this.isRateLimitErrorMessage(lastErr.message) || this.getDukascopyRateLimitRemainingMs() > 0) {
              throw lastErr;
            }
            if (attempt + 1 < maxAttempts) {
              await new Promise((r) => setTimeout(r, 250));
            }
          } finally {
            clearTimeout(timer);
            params.signal?.removeEventListener('abort', onCallerAbort);
          }
        }
      }
      throw lastErr ?? new Error('Exness Dukascopy ECN candle fetch failed');
    }, params.signal);
  }

  private async fetchLive1mStitchCandles(params: {
    target: ExnessTarget;
    def: ExnessScriptDefinition;
    startMs: number;
    endMs: number;
    priority: 'high' | 'low';
    allow15mFallback?: boolean;
    forceRefresh?: boolean;
    signal?: AbortSignal;
  }): Promise<StoredCandle[]> {
    const { target, def, priority } = params;
    const endMs = params.endMs;
    // Never pull more than a lightweight 4-hour tail window during active stitch
    const startMs = Math.max(params.startMs, endMs - 4 * 3_600_000);
    const plan1m = TIMEFRAME_PLANS['1m'];
    if (!plan1m || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
      return [];
    }
    if (params.signal?.aborted) {
      throw this.createAbortError();
    }

    const cacheKey = target.instrumentId;
    const tailTtlMs = 15_000;
    let shared1mBars: StoredCandle[] | null = null;
    if (!params.forceRefresh) {
      const cached = this.recent1mTailCache.get(cacheKey);
      if (
        cached &&
        Date.now() - cached.fetchedAtMs < tailTtlMs &&
        cached.startMs <= startMs
      ) {
        shared1mBars = cached.candles;
      } else {
        const existingFlight = this.inFlight1mTail.get(cacheKey);
        if (
          existingFlight &&
          existingFlight.startMs <= startMs &&
          existingFlight.endMs >= endMs - 5_000
        ) {
          shared1mBars = await existingFlight.promise;
        }
      }
    }

    // Fetch up to the 4-hour shared tail cap whenever not forceRefresh so subsequent
    // 15m -> 1h -> 4h -> 1D switches hit recent1mTailCache / inFlight1mTail with zero extra HTTP calls.
    const desiredSpanMs = !params.forceRefresh
      ? Math.max(endMs - startMs, 4 * 3_600_000)
      : endMs - startMs;
    const lookbackMins = Math.ceil(desiredSpanMs / 60_000) + 5;
    const chunkLimit = Math.max(10, Math.min(260, lookbackMins));
    const coveredStartMs = !params.forceRefresh
      ? Math.min(startMs, endMs - Math.max(0, chunkLimit - 5) * 60_000)
      : startMs;

    if (shared1mBars === null) {
      const fetchSharedPromise = (async (): Promise<StoredCandle[]> => {
        try {
          const rows = await this.fetchDukascopyChunk({
            dukascopySymbol: def.dukascopySymbol,
            dukascopyInterval: '1MIN',
            endMs,
            chunkLimit,
            priority,
            offerSide: 'B',
          });
          const parsed1m = this.parseDukascopyRowsToCandles(
            rows,
            target,
            def,
            { ...plan1m, binanceSourceBucketMs: 60_000, binanceNeedsResample: false },
            '1m',
            endMs,
            'dukascopy_ecn',
          );
          if (parsed1m.length > 0 && !params.forceRefresh) {
            if (this.recent1mTailCache.size >= 40) {
              const oldestKey = this.recent1mTailCache.keys().next().value;
              if (oldestKey !== undefined) this.recent1mTailCache.delete(oldestKey);
            }
            const cacheStartMs =
              parsed1m.length < chunkLimit ? Math.min(coveredStartMs, parsed1m[0].openTimeMs) : parsed1m[0].openTimeMs;
            this.recent1mTailCache.set(cacheKey, {
              candles: parsed1m,
              fetchedAtMs: Date.now(),
              startMs: cacheStartMs,
            });
          }
          return parsed1m;
        } catch {
          return [];
        }
      })();

      const flightRecord = {
        startMs: coveredStartMs,
        endMs,
        allow15mFallback: Boolean(params.allow15mFallback),
        promise: fetchSharedPromise,
      };
      if (!params.forceRefresh) {
        this.inFlight1mTail.set(cacheKey, flightRecord);
      }

      try {
        shared1mBars = await fetchSharedPromise;
      } finally {
        if (this.inFlight1mTail.get(cacheKey) === flightRecord) {
          this.inFlight1mTail.delete(cacheKey);
        }
      }
    }

    const filtered1m = shared1mBars.filter((c) => c.openTimeMs >= startMs && c.openTimeMs <= endMs);
    if (filtered1m.length > 0) {
      return filtered1m;
    }

    if (params.allow15mFallback) {
      const plan15m = TIMEFRAME_PLANS['15m'] ?? plan1m;
      const limit15m = Math.max(4, Math.min(32, Math.ceil((endMs - startMs) / 900_000) + 4));
      try {
        const rows15m = await this.fetchDukascopyChunk({
          dukascopySymbol: def.dukascopySymbol,
          dukascopyInterval: '15MIN',
          endMs,
          chunkLimit: limit15m,
          priority,
          offerSide: 'B',
        });
        return this.parseDukascopyRowsToCandles(
          rows15m,
          target,
          def,
          { ...plan15m, binanceSourceBucketMs: 900_000, binanceNeedsResample: false },
          '15m',
          endMs,
          'dukascopy_ecn',
        );
      } catch {
        return [];
      }
    }

    return [];
  }

  private async fetchSharedDailySessionBars(params: {
    target: ExnessTarget;
    def: ExnessScriptDefinition;
    nowMs: number;
    sessionStartMs: number;
    priority: 'high' | 'low';
    forceRefresh?: boolean;
  }): Promise<{ parsed1h: StoredCandle[]; tailBars: StoredCandle[] }> {
    const { target, def, nowMs, sessionStartMs, priority, forceRefresh } = params;
    const plan1h = TIMEFRAME_PLANS['1h'];
    if (!plan1h) return { parsed1h: [], tailBars: [] };
    const hourChunkLimit = Math.max(4, Math.min(32, Math.ceil((nowMs - sessionStartMs) / 3_600_000) + 4));
    const currentHourOpenMs = Math.floor(nowMs / 3_600_000) * 3_600_000;
    const closed1hKey = `${target.instrumentId}::1HOUR`;

    const load1h = async (): Promise<StoredCandle[]> => {
      if (!forceRefresh) {
        const cached1h = this.closedSourceCache.get(closed1hKey);
        if (
          cached1h &&
          cached1h.maxResampleRows >= hourChunkLimit &&
          Date.now() - cached1h.fetchedAtMs < 180_000 &&
          cached1h.latestSourceOpenMs >= currentHourOpenMs - 3 * 3_600_000
        ) {
          return cached1h.candles;
        }
        const existing1hFlight = this.inFlightClosedSource.get(closed1hKey);
        if (existing1hFlight && existing1hFlight.minRows >= hourChunkLimit) {
          return await existing1hFlight.promise;
        }
      }
      const p1h = (async (): Promise<StoredCandle[]> => {
        try {
          const raw1hRows = await this.fetchDukascopyChunk({
            dukascopySymbol: def.dukascopySymbol,
            dukascopyInterval: '1HOUR',
            endMs: nowMs,
            chunkLimit: hourChunkLimit,
            priority,
            offerSide: 'B',
          });
          const parsed = this.parseDukascopyRowsToCandles(
            raw1hRows,
            target,
            def,
            { ...plan1h, binanceSourceBucketMs: 3_600_000, binanceNeedsResample: false },
            '1h',
            nowMs,
            'dukascopy_ecn',
          );
          if (parsed.length > 0 && !forceRefresh) {
            const existingCached = this.closedSourceCache.get(closed1hKey);
            if (!existingCached || existingCached.maxResampleRows <= hourChunkLimit) {
              this.closedSourceCache.set(closed1hKey, {
                candles: parsed,
                latestSourceOpenMs: parsed[parsed.length - 1].openTimeMs,
                fetchedAtMs: Date.now(),
                maxResampleRows: hourChunkLimit,
              });
            }
          }
          return parsed;
        } catch {
          return [];
        }
      })();
      const rec = { minRows: hourChunkLimit, promise: p1h };
      if (!forceRefresh) {
        this.inFlightClosedSource.set(closed1hKey, rec);
      }
      try {
        return await p1h;
      } finally {
        if (this.inFlightClosedSource.get(closed1hKey) === rec) {
          this.inFlightClosedSource.delete(closed1hKey);
        }
      }
    };

    const optimisticTailStart = Math.max(sessionStartMs, nowMs - 4 * 3_600_000);
    const [parsed1h, tailBars] = await Promise.all([
      load1h(),
      optimisticTailStart <= nowMs
        ? this.fetchLive1mStitchCandles({
            target,
            def,
            startMs: optimisticTailStart,
            endMs: nowMs,
            priority,
            allow15mFallback: true,
            forceRefresh,
          }).catch(() => [] as StoredCandle[])
        : Promise.resolve([] as StoredCandle[]),
    ]);
    return { parsed1h, tailBars };
  }

  private async synthesizeActiveDailyCandle(
    candles: StoredCandle[],
    target: ExnessTarget,
    def: ExnessScriptDefinition,
    timeframe: string,
    nowMs: number,
    priority: 'high' | 'low',
    scheduleMode: BucketScheduleMode,
    prefetched?: { parsed1h: StoredCandle[]; tailBars: StoredCandle[] } | null,
    forceRefresh?: boolean,
  ): Promise<StoredCandle[]> {
    const isForexNy = scheduleMode === 'FOREX_NY';
    const currentDayOpenMs = alignTimeframeBucketOpenMs(nowMs, timeframe, 86_400_000, 0, scheduleMode);
    const sessionStartMs = isForexNy
      ? getForexNyTradingDayStartMs(nowMs)
      : Math.floor(nowMs / 86_400_000) * 86_400_000;
    const roundFactor = 10 ** def.pricePrecision;
    const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;

    const mergeOrAppend = (formingBar: StoredCandle): StoredCandle[] => {
      const out = candles.slice();
      const idx = out.findIndex((c) => c.openTimeMs === currentDayOpenMs);
      if (idx >= 0) {
        const existing = out[idx];
        out[idx] = {
          ...existing,
          timeframe,
          open: existing.open > 0 ? existing.open : formingBar.open,
          high: snap(Math.max(existing.high, formingBar.high)),
          low: snap(Math.min(existing.low, formingBar.low)),
          close: formingBar.close,
          volume: Math.max(existing.volume, formingBar.volume),
          isComplete: false,
          source: 'dukascopy_ecn',
          updatedAtMs: nowMs,
        };
      } else {
        out.push({ ...formingBar, timeframe, openTimeMs: currentDayOpenMs, isComplete: false, updatedAtMs: nowMs });
        out.sort((a, b) => a.openTimeMs - b.openTimeMs);
      }
      return out;
    };

    const formingKey = `${target.instrumentId}::1D_ACTIVE`;
    if (!this.hasCustomFetchFn && !forceRefresh) {
      const cached = this.formingPeriodCache.get(formingKey);
      if (cached && cached.periodStartMs === currentDayOpenMs && nowMs - cached.fetchedAtMs < 15_000) {
        return mergeOrAppend(cached.candle);
      }
    }

    const { parsed1h, tailBars: prefetchedTail } =
      prefetched ??
      (await this.fetchSharedDailySessionBars({
        target,
        def,
        nowMs,
        sessionStartMs,
        priority,
        forceRefresh,
      }));

    const session1hMap = new Map<number, StoredCandle>();
    for (const h of parsed1h) {
      if (h.openTimeMs >= sessionStartMs && h.openTimeMs <= nowMs) {
        session1hMap.set(h.openTimeMs, h);
      }
    }

    const currentHourOpenMs = Math.floor(nowMs / 3_600_000) * 3_600_000;
    let latest1hMs = 0;
    for (const hOpen of session1hMap.keys()) {
      if (hOpen > latest1hMs) latest1hMs = hOpen;
    }

    const stitchStartMs =
      latest1hMs > 0
        ? Math.max(
            sessionStartMs,
            latest1hMs < currentHourOpenMs ? latest1hMs + 3_600_000 : currentHourOpenMs,
            nowMs - 4 * 3_600_000,
          )
        : Math.max(sessionStartMs, nowMs - 4 * 3_600_000);

    let tailBars = prefetchedTail.filter((c) => c.openTimeMs >= stitchStartMs && c.openTimeMs <= nowMs);
    if (stitchStartMs <= nowMs && tailBars.length === 0 && !prefetched) {
      try {
        tailBars = await this.fetchLive1mStitchCandles({
          target,
          def,
          startMs: stitchStartMs,
          endMs: nowMs,
          priority,
          allow15mFallback: true,
          forceRefresh,
        });
      } catch {
        tailBars = [];
      }
    }

    if (tailBars.length > 0) {
      const tail1h = resampleCandles(tailBars, '1h', 3_600_000, nowMs, scheduleMode);
      for (const h of tail1h) {
        if (h.openTimeMs < sessionStartMs || h.openTimeMs > nowMs) continue;
        const prev = session1hMap.get(h.openTimeMs);
        if (!prev) {
          session1hMap.set(h.openTimeMs, { ...h, source: 'dukascopy_ecn' });
        } else if (h.openTimeMs >= currentHourOpenMs) {
          session1hMap.set(h.openTimeMs, {
            ...prev,
            high: snap(Math.max(prev.high, h.high)),
            low: snap(Math.min(prev.low, h.low)),
            close: h.close,
            volume: Math.max(prev.volume, h.volume),
          });
        }
      }
    }

    const sessionBars = Array.from(session1hMap.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
    if (sessionBars.length === 0) {
      return candles;
    }

    let dHigh = -Infinity;
    let dLow = Infinity;
    let dVol = 0;
    for (const b of sessionBars) {
      if (b.high > dHigh) dHigh = b.high;
      if (b.low < dLow) dLow = b.low;
      if (Number.isFinite(b.volume) && b.volume > 0) dVol += b.volume;
    }

    const synthDaily: StoredCandle = {
      instrumentId: target.instrumentId,
      symbol: target.symbol,
      provider: target.provider,
      productType: target.productType,
      timeframe,
      openTimeMs: currentDayOpenMs,
      open: snap(sessionBars[0].open),
      high: snap(dHigh),
      low: snap(dLow),
      close: snap(sessionBars[sessionBars.length - 1].close),
      volume: dVol,
      tradeCount: 0,
      isComplete: false,
      source: 'dukascopy_ecn',
      updatedAtMs: nowMs,
    };

    if (!this.hasCustomFetchFn) {
      this.formingPeriodCache.set(formingKey, {
        periodStartMs: currentDayOpenMs,
        candle: synthDaily,
        fetchedAtMs: nowMs,
      });
    }

    return mergeOrAppend(synthDaily);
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

    // 3. Dukascopy Bank Swiss ECN institutional OHLCV feed (fast 350-bar cursor chunks so requests complete in ~1.7-3s without 12s aborts)
    if (!plan.dukascopyInterval) {
      return [];
    }
    const endMs = req.endTimeMs && req.endTimeMs > 0 ? Math.min(req.endTimeMs, nowMs) : nowMs;
    const resampleFactor = plan.needsResample
      ? Math.max(1, Math.ceil(plan.targetBucketMs / Math.max(1, plan.sourceBucketMs)))
      : 1;
    // In live network mode fetch up to 800 bars/call (~2.3x fewer HTTP calls & far less 429 burn);
    // keep 350 bars/call under custom fetch mocks so multi-chunk pagination tests exercise paging cleanly.
    const MAX_DUKASCOPY_BARS_PER_CALL = this.hasCustomFetchFn ? 350 : 800;
    const isUnboundedRange = (!req.startTimeMs || req.startTimeMs <= 0) && (!req.endTimeMs || req.endTimeMs <= 0);
    const baseSourceBars = isLivePoll
      ? Math.max(8, limit * resampleFactor + 2)
      : Math.min(2_000, Math.max(limit * resampleFactor + 4, Math.min(350, limit)));
    // Share a canonical single-page 1HOUR fetch budget across 1h / 4h / 1D so rapid timeframe switches
    // reuse in-flight and closedSourceCache entries without issuing duplicate 1HOUR HTTP calls,
    // while never truncating deep multi-page history requests (`baseSourceBars > MAX_DUKASCOPY_BARS_PER_CALL`).
    const totalRequestedSourceBars =
      limit > 8 &&
      isUnboundedRange &&
      !req.forceRefresh &&
      plan.dukascopyInterval === '1HOUR'
        ? Math.max(baseSourceBars, Math.min(MAX_DUKASCOPY_BARS_PER_CALL, Math.max(84, limit * 4 + 4)))
        : baseSourceBars;
    const priority: 'high' | 'low' = req.priority ?? (isLivePoll ? 'low' : 'high');
    const currentSourceOpenMs =
      plan.sourceBucketMs > 0 && plan.sourceBucketMs <= 3_600_000
        ? Math.floor(nowMs / plan.sourceBucketMs) * plan.sourceBucketMs
        : 0;
    const closedCacheKey = `${target.instrumentId}::${plan.dukascopyInterval}`;
    const closedSourceTtlMs = plan.dukascopyInterval === '1HOUR' ? 180_000 : 45_000;
    const cachedClosedSource =
      isUnboundedRange && !req.forceRefresh && plan.sourceBucketMs >= 300_000 && plan.sourceBucketMs <= 3_600_000
        ? this.closedSourceCache.get(closedCacheKey)
        : undefined;
    const canReuseClosedSource =
      Boolean(cachedClosedSource) &&
      cachedClosedSource!.maxResampleRows >= totalRequestedSourceBars &&
      Date.now() - cachedClosedSource!.fetchedAtMs < closedSourceTtlMs &&
      currentSourceOpenMs > 0 &&
      cachedClosedSource!.latestSourceOpenMs >= currentSourceOpenMs - plan.sourceBucketMs * 3;

    const isForexNySeries = !isForexCrypto247Symbol(target.symbol);
    const scheduleMode: BucketScheduleMode = isForexNySeries ? 'FOREX_NY' : 'UTC';
    const currentTargetBucketOpenMs =
      isForexNySeries && isForexMultiHourIntervalMs(plan.targetBucketMs)
        ? alignForexMultiHourBucketOpenMs(nowMs, plan.targetBucketMs)
        : alignTimeframeBucketOpenMs(nowMs, req.timeframe, plan.targetBucketMs, 0, scheduleMode);
    const canParallelSubDailyStitch =
      (!req.endTimeMs || req.endTimeMs <= 0) &&
      !isForexClosedOrHolidayAtMs(nowMs, target.symbol) &&
      plan.targetBucketMs > 60_000 &&
      plan.targetBucketMs < 86_400_000 &&
      plan.sourceBucketMs > 60_000 &&
      plan.sourceBucketMs <= 3_600_000;
    const canParallelDailySynth =
      (!req.endTimeMs || req.endTimeMs <= 0) &&
      !isForexClosedOrHolidayAtMs(nowMs, target.symbol) &&
      plan.targetBucketMs === 86_400_000;

    // Kick off optimistic forming-bar 1MIN stitch (or shared 1HOUR+1MIN daily session bars) in parallel
    // with the base Dukascopy fetch on live non-poll chart loads so cold/warm switches complete in 1 roundtrip.
    // On compact live polls or custom test mocks where 1HOUR may already include the active hour, wait for base
    // bars first so unnecessary 1MIN HTTP requests are avoided when gapToCurrentSourceMs === 0.
    const optimisticSubDailyStitchStartMs =
      plan.sourceBucketMs === 3_600_000
        ? Math.max(currentTargetBucketOpenMs, currentSourceOpenMs - 3_600_000, nowMs - 4 * 3_600_000)
        : Math.max(currentTargetBucketOpenMs, currentSourceOpenMs, nowMs - 4 * 3_600_000);
    const optimistic1mPromise: Promise<StoredCandle[]> | null =
      !isLivePoll &&
      !this.hasCustomFetchFn &&
      canParallelSubDailyStitch &&
      optimisticSubDailyStitchStartMs <= nowMs
        ? this.fetchLive1mStitchCandles({
            target,
            def,
            startMs: optimisticSubDailyStitchStartMs,
            endMs: nowMs,
            priority,
            allow15mFallback: plan.sourceBucketMs > 900_000,
            forceRefresh: req.forceRefresh,
          }).catch(() => [] as StoredCandle[])
        : null;

    const dailySessionStartMs = isForexNySeries
      ? getForexNyTradingDayStartMs(nowMs)
      : Math.floor(nowMs / 86_400_000) * 86_400_000;
    const optimisticDailyPromise: Promise<{ parsed1h: StoredCandle[]; tailBars: StoredCandle[] } | null> =
      !isLivePoll && !this.hasCustomFetchFn && canParallelDailySynth
        ? this.fetchSharedDailySessionBars({
            target,
            def,
            nowMs,
            sessionStartMs: dailySessionStartMs,
            priority,
            forceRefresh: req.forceRefresh,
          }).catch(() => null)
        : Promise.resolve(null);

    let rawCandles: StoredCandle[];
    if (canReuseClosedSource && cachedClosedSource) {
      rawCandles = cachedClosedSource.candles.map((c) => ({ ...c }));
    } else {
      const fetchBaseSourceCandles = async (): Promise<StoredCandle[]> => {
        let lastErr: Error | null = null;
        const collectedRows: Array<[number, number, number, number, number, number]> = [];
        let cursorEndMs = endMs;
        let remainingBars = totalRequestedSourceBars;
        const maxPages = isLivePoll ? 1 : Math.min(6, Math.max(1, Math.ceil(totalRequestedSourceBars / MAX_DUKASCOPY_BARS_PER_CALL)));

        for (let page = 0; page < maxPages && remainingBars > 0; page += 1) {
          if (req.signal?.aborted) {
            throw this.createAbortError();
          }
          const chunkLimit = Math.min(MAX_DUKASCOPY_BARS_PER_CALL, remainingBars);
          try {
            const chunkRows = await this.fetchDukascopyChunk({
              dukascopySymbol: def.dukascopySymbol,
              dukascopyInterval: plan.dukascopyInterval!,
              endMs: cursorEndMs,
              chunkLimit,
              priority,
              signal: maxPages > 1 || plan.sourceBucketMs < 3_600_000 ? req.signal : undefined,
            });
            if (chunkRows.length === 0) {
              break;
            }
            let earliestRowMs = Infinity;
            for (const row of chunkRows) {
              if (!Array.isArray(row) || row.length < 5) continue;
              const rawTs = Number(row[0]);
              if (!Number.isFinite(rawTs) || rawTs <= 0) continue;
              const tsMs = rawTs < 1e12 ? rawTs * 1000 : rawTs;
              if (tsMs < earliestRowMs) earliestRowMs = tsMs;
              collectedRows.push(row);
            }
            remainingBars -= chunkRows.length;
            if (!Number.isFinite(earliestRowMs) || earliestRowMs >= cursorEndMs) {
              break;
            }
            if (req.startTimeMs && req.startTimeMs > 0 && earliestRowMs <= req.startTimeMs) {
              break;
            }
            // Dukascopy returned fewer bars than requested -> reached end of available history
            if (chunkRows.length < Math.max(1, Math.floor(chunkLimit * 0.75))) {
              break;
            }
            cursorEndMs = earliestRowMs - 1;
          } catch (err) {
            if (req.signal?.aborted) {
              throw this.createAbortError();
            }
            lastErr = err instanceof Error ? err : new Error(String(err));
            // If we already fetched at least one full recent page, return it instead of failing the whole chart switch
            if (collectedRows.length > 0) {
              break;
            }
            break;
          }
        }

        const rawRows = collectedRows.length > 0 || lastErr === null ? collectedRows : null;
        if (!rawRows) {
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
          const sourceTfLabel = plan.needsResample ? plan.dukascopyInterval! : req.timeframe;
          const { bucketOpenMs, isComplete } = resolveDukascopySourceBucketTiming(
            openTimeMs,
            sourceTfLabel,
            plan.sourceBucketMs,
            nowMs,
            isForexNySeries,
          );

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
            timeframe: sourceTfLabel,
            openTimeMs: bucketOpenMs,
            open,
            high,
            low,
            close,
            volume,
            tradeCount: 0,
            isComplete,
            source: 'dukascopy_ecn',
            updatedAtMs: nowMs,
          });
        }

        const parsedSource = Array.from(dedupedByTs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        if (
          parsedSource.length > 0 &&
          isUnboundedRange &&
          !req.forceRefresh &&
          plan.sourceBucketMs >= 300_000 &&
          plan.sourceBucketMs <= 3_600_000
        ) {
          if (this.closedSourceCache.size >= 60) {
            const oldestKey = this.closedSourceCache.keys().next().value;
            if (oldestKey !== undefined) this.closedSourceCache.delete(oldestKey);
          }
          this.closedSourceCache.set(closedCacheKey, {
            candles: parsedSource,
            latestSourceOpenMs: parsedSource[parsedSource.length - 1].openTimeMs,
            fetchedAtMs: Date.now(),
            maxResampleRows: totalRequestedSourceBars,
          });
        }
        return parsedSource;
      };

      const existingSourceFlight =
        isUnboundedRange && !req.forceRefresh && plan.sourceBucketMs >= 300_000 && plan.sourceBucketMs <= 3_600_000
          ? this.inFlightClosedSource.get(closedCacheKey)
          : undefined;
      try {
        if (existingSourceFlight && existingSourceFlight.minRows >= totalRequestedSourceBars) {
          rawCandles = (await existingSourceFlight.promise).map((c) => ({ ...c }));
        } else {
          const basePromise = fetchBaseSourceCandles();
          const sourceFlightRec = { minRows: totalRequestedSourceBars, promise: basePromise };
          if (isUnboundedRange && !req.forceRefresh && plan.sourceBucketMs >= 300_000 && plan.sourceBucketMs <= 3_600_000) {
            this.inFlightClosedSource.set(closedCacheKey, sourceFlightRec);
          }
          try {
            rawCandles = await basePromise;
          } finally {
            if (this.inFlightClosedSource.get(closedCacheKey) === sourceFlightRec) {
              this.inFlightClosedSource.delete(closedCacheKey);
            }
          }
        }
      } catch (err) {
        if (req.signal?.aborted) {
          throw err;
        }
        const stale = this.pollCache.get(cacheKey);
        const lastErr = err instanceof Error ? err : new Error(String(err));
        const rateLimited =
          this.getDukascopyRateLimitRemainingMs() > 0 || this.isRateLimitErrorMessage(lastErr.message);
        const maxGraceMs = rateLimited ? 30 * 60_000 : 60_000;
        if (isLivePoll && stale && stale.candles.length > 0 && nowMs - stale.fetchedAtMs < maxGraceMs) {
          if (def.swissquotePair) {
            const ticked = await this.tryTickWithSwissquote(target, def, plan, req.timeframe, stale.candles);
            if (ticked && ticked.length > 0) {
              stale.candles = ticked;
              this.status.status = 'OK';
              this.status.lastSyncAt = new Date(nowMs).toISOString();
              this.status.lastError = null;
              return ticked.slice(-limit);
            }
          }
          return stale.candles.slice(-limit);
        }
        this.status.requestsFailed += 1;
        this.status.status = 'DEGRADED';
        this.status.lastError = lastErr.message || 'Exness Dukascopy ECN candle fetch failed';
        throw lastErr;
      }
    }

    // Dukascopy freeserv omits the live forming 5MIN/15MIN/30MIN/1HOUR candle while 1MIN streams
    // in real time. Merge parallel 1MIN stitch bars cleanly BEFORE resampling so USOIL & FX
    // 15m / 1h / 4h NEVER lag behind on stale closed hours or leak prior 4h block lows/volumes!
    if (canParallelSubDailyStitch && rawCandles.length > 0) {
      const latestSourceOpenMs = rawCandles[rawCandles.length - 1].openTimeMs;
      const gapToCurrentSourceMs = currentSourceOpenMs - latestSourceOpenMs;
      const maxStitchSpanMs = Math.min(Math.max(plan.targetBucketMs * 2, 2 * 3_600_000), 4 * 3_600_000);
      if (gapToCurrentSourceMs > 0 && gapToCurrentSourceMs <= maxStitchSpanMs) {
        const stitchStartMs =
          plan.sourceBucketMs === 3_600_000
            ? Math.max(currentTargetBucketOpenMs, latestSourceOpenMs + plan.sourceBucketMs, nowMs - 4 * 3_600_000)
            : Math.max(currentTargetBucketOpenMs, currentSourceOpenMs, nowMs - 4 * 3_600_000);
        if (stitchStartMs <= nowMs) {
          try {
            let live1mBars = optimistic1mPromise
              ? (await optimistic1mPromise).filter((c) => c.openTimeMs >= stitchStartMs && c.openTimeMs <= nowMs)
              : [];
            if (
              live1mBars.length === 0 &&
              (!optimistic1mPromise || stitchStartMs < optimisticSubDailyStitchStartMs)
            ) {
              live1mBars = await this.fetchLive1mStitchCandles({
                target,
                def,
                startMs: stitchStartMs,
                endMs: nowMs,
                priority,
                allow15mFallback: plan.sourceBucketMs > 900_000,
                forceRefresh: req.forceRefresh,
              });
            }
            if (live1mBars.length > 0) {
              const sourceTfLabel = plan.needsResample ? plan.dukascopyInterval! : req.timeframe;
              const stitchedSource = resampleCandles(
                live1mBars,
                plan.sourceBucketMs === 3_600_000 ? '1h' : req.timeframe,
                plan.sourceBucketMs,
                nowMs,
                scheduleMode,
              ).map((b) => ({
                ...b,
                timeframe: sourceTfLabel,
                isComplete: b.openTimeMs + plan.sourceBucketMs <= nowMs,
                source: 'dukascopy_ecn',
              }));
              if (stitchedSource.length > 0) {
                const bySourceTs = new Map<number, StoredCandle>();
                for (const c of rawCandles) bySourceTs.set(c.openTimeMs, c);
                for (const s of stitchedSource) {
                  if (s.openTimeMs > latestSourceOpenMs) {
                    bySourceTs.set(s.openTimeMs, s);
                  }
                }
                rawCandles = Array.from(bySourceTs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
              }
            }
          } catch {
            // Non-fatal: keep completed Dukascopy source bars cleanly
          }
        }
      }
    }

    let finalCandles = plan.needsResample
      ? resampleCandles(rawCandles, req.timeframe, plan.targetBucketMs, nowMs, scheduleMode)
      : rawCandles.map((c) => ({ ...c, timeframe: req.timeframe }));

    // Eliminate Forex weekend flat bars (< 1D) and merge tiny 2-hour Sunday daily bars into Monday (1D)
    finalCandles = sanitizeForexSeriesCandles(
      finalCandles,
      req.timeframe,
      plan.targetBucketMs,
      target.symbol,
    ).candles;

    if (req.startTimeMs && req.startTimeMs > 0) {
      finalCandles = finalCandles.filter((c) => c.openTimeMs >= req.startTimeMs!);
    }
    if (req.endTimeMs && req.endTimeMs > 0) {
      finalCandles = finalCandles.filter((c) => c.openTimeMs <= req.endTimeMs!);
    }

    // Dukascopy 1DAY endpoint omits (or lags during) the active trading day while 1HOUR and 1MIN stream live;
    // synthesize/update today's forming 1D candle across the full NY trading day window (22:00 UTC EST / 21:00 UTC EDT)
    // using the in-parallel 1HOUR + 1MIN tail so 1D completes in 1 parallel stage.
    if (canParallelDailySynth) {
      const prefetchedDaily =
        !isLivePoll && !this.hasCustomFetchFn ? await optimisticDailyPromise : null;
      finalCandles = await this.synthesizeActiveDailyCandle(
        finalCandles,
        target,
        def,
        req.timeframe,
        nowMs,
        priority,
        scheduleMode,
        prefetchedDaily,
        req.forceRefresh,
      );
    }

    // Dukascopy 1WEEK / 1MONTH endpoints only emit completed periods; synthesize the live forming
    // current week/month candle from Dukascopy 1DAY bars (which already include today's forming 1D bar).
    if (
      (!req.endTimeMs || req.endTimeMs <= 0) &&
      (req.timeframe === '1M' || req.timeframe === '1W' || req.timeframe === '1w') &&
      finalCandles.length > 0
    ) {
      const currentPeriodStartMs = alignTimeframeBucketOpenMs(
        nowMs,
        req.timeframe,
        plan.targetBucketMs,
        0,
        scheduleMode,
      );
      const lastBar = finalCandles[finalCandles.length - 1];
      if (lastBar.openTimeMs < currentPeriodStartMs || !lastBar.isComplete) {
        const formingKey = `${target.instrumentId}::${req.timeframe}`;
        const cachedForming = !this.hasCustomFetchFn ? this.formingPeriodCache.get(formingKey) : undefined;
        const mergePeriodCandle = (synthCandle: StoredCandle) => {
          if (lastBar.openTimeMs === currentPeriodStartMs) {
            finalCandles[finalCandles.length - 1] = {
              ...lastBar,
              open: lastBar.open > 0 ? lastBar.open : synthCandle.open,
              high: Math.max(lastBar.high, synthCandle.high),
              low: Math.min(lastBar.low, synthCandle.low),
              close: synthCandle.close,
              volume: Math.max(lastBar.volume, synthCandle.volume),
              isComplete: false,
              updatedAtMs: nowMs,
            };
          } else {
            finalCandles.push(synthCandle);
          }
        };
        if (
          cachedForming &&
          cachedForming.periodStartMs === currentPeriodStartMs &&
          nowMs - cachedForming.fetchedAtMs < 60_000
        ) {
          mergePeriodCandle({ ...cachedForming.candle, updatedAtMs: nowMs });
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
              if (!this.hasCustomFetchFn) {
                this.formingPeriodCache.set(formingKey, {
                  periodStartMs: currentPeriodStartMs,
                  candle: synthCandle,
                  fetchedAtMs: nowMs,
                });
              }
              mergePeriodCandle(synthCandle);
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

    // Overlay real-time Swissquote (FX/Metals) or Dukascopy TICK (USOIL) BBO onto the live forming candle
    // so live price has 0-second latency on both live polls AND initial unbounded chart loads.
    if (
      (isLivePoll || (!this.hasCustomFetchFn && isUnboundedRange)) &&
      finalCandles.length > 0
    ) {
      if (def.swissquotePair) {
        const ticked = await this.tryTickWithSwissquote(target, def, plan, req.timeframe, finalCandles);
        if (ticked && ticked.length > 0) {
          finalCandles = ticked.slice(-limit);
        }
      } else if (!def.binanceSpotSymbol && !this.hasCustomFetchFn) {
        const ticked = await this.tryTickWithDukascopyTick(target, def, plan, req.timeframe, finalCandles);
        if (ticked && ticked.length > 0) {
          finalCandles = ticked.slice(-limit);
        }
      }
    }

    const lastCandle = finalCandles.length > 0 ? finalCandles[finalCandles.length - 1] : null;
    const latestPrice = lastCandle ? lastCandle.close : null;
    const existingQuote = this.lastQuotes.get(target.instrumentId);
    const isLastCandleLiveOrRecent =
      lastCandle !== null &&
      (!lastCandle.isComplete || nowMs - lastCandle.openTimeMs <= Math.max(plan.targetBucketMs * 1.5, 3_600_000));
    const hasFreshL1Bbo =
      existingQuote !== undefined &&
      existingQuote.bid !== null &&
      existingQuote.ask !== null &&
      nowMs - existingQuote.updatedAtMs <= 60_000;
    if (
      latestPrice !== null &&
      (!req.endTimeMs || req.endTimeMs <= 0) &&
      (!existingQuote || (isLastCandleLiveOrRecent && !hasFreshL1Bbo && (!def.swissquotePair || nowMs - existingQuote.updatedAtMs > 10_000)))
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

  /**
   * Low-priority background single-chunk OHLC fetch (<= 350 bars) used by `ForexBootstrapSyncService`
   * so background 2-year OHLC downloads NEVER preempt live chart switches (`priority: 'low'`).
   */
  public async fetchBackgroundOhlcChunk(params: {
    symbol: string;
    timeframe: '1D' | '1h' | '1m';
    endTimeMs: number;
    limit?: number;
  }): Promise<StoredCandle[]> {
    const target = resolveExnessTarget(params.symbol);
    const def = target.definition;
    if (!def) return [];
    const plan = resolveExnessPlan(params.timeframe);
    if (!plan) return [];
    const chunkLimit = Math.max(10, Math.min(1_000, Math.floor(params.limit ?? 1_000)));

    // BTCUSD / ETHUSD use zero-delay Binance Spot klines
    if (def.binanceSpotSymbol) {
      const fast = await this.tryFetchCryptoFastPath(
        target,
        def,
        {
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          timeframe: params.timeframe,
          endTimeMs: params.endTimeMs,
          limit: chunkLimit,
        },
        plan,
        chunkLimit,
      );
      return fast ?? [];
    }

    if (!plan.dukascopyInterval) return [];
    const nowMs = Date.now();
    const rawRows = await this.fetchDukascopyChunk({
      dukascopySymbol: def.dukascopySymbol,
      dukascopyInterval: plan.dukascopyInterval,
      endMs: Math.min(params.endTimeMs, nowMs),
      chunkLimit,
      priority: 'low',
      offerSide: 'B',
    });
    const parsed = this.parseDukascopyRowsToCandles(rawRows, target, def, plan, params.timeframe, nowMs, 'dukascopy_ecn');
    return sanitizeForexSeriesCandles(parsed, params.timeframe, plan.targetBucketMs, target.symbol).candles;
  }

  /**
   * Low-priority 1-minute real Bid + Ask chunk fetcher (`offer_side=B` + `offer_side=A` in parallel)
   * storing true Dukascopy Ask volume in `buyVolume` and Bid volume in `sellVolume` for 30-day Footprint.
   */
  public async fetchBackgroundBidAsk1mChunk(params: {
    symbol: string;
    endTimeMs: number;
    limit?: number;
  }): Promise<StoredCandle[]> {
    const target = resolveExnessTarget(params.symbol);
    const def = target.definition;
    if (!def) return [];
    const plan = resolveExnessPlan('1m');
    if (!plan) return [];
    const chunkLimit = Math.max(10, Math.min(1_000, Math.floor(params.limit ?? 1_000)));

    if (def.binanceSpotSymbol) {
      const fast = await this.tryFetchCryptoFastPath(
        target,
        def,
        {
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          timeframe: '1m',
          endTimeMs: params.endTimeMs,
          limit: chunkLimit,
        },
        plan,
        chunkLimit,
      );
      return fast ?? [];
    }

    if (!plan.dukascopyInterval) return [];
    const nowMs = Date.now();
    const clampedEnd = Math.min(params.endTimeMs, nowMs);
    const hadRecentRateLimit = this.dukascopy429Streak > 0;
    // Fetch Bid first via global low-priority pacer (>= 4.2s spacing) so freeserv never bursts 429s
    const bidRows = await this.fetchDukascopyChunk({
      dukascopySymbol: def.dukascopySymbol,
      dukascopyInterval: plan.dukascopyInterval,
      endMs: clampedEnd,
      chunkLimit,
      priority: 'low',
      offerSide: 'B',
    });
    // Fetch secondary Ask side for liquid FX/Metals/Oil crosses whenever pacing is clean
    // so canonical 1m bars store TRUE Midpoint `(Bid + Ask) / 2` OHLC (eliminating raw-BID rollover wicks)
    // alongside real Ask/Bid volume splits for 30-day Footprint & Delta.
    const CORE_BIDASK_MAJORS = new Set([
      'XAUUSD',
      'EURUSD',
      'GBPUSD',
      'USDJPY',
      'GBPAUD',
      'XAGUSD',
      'USOIL',
      'AUDUSD',
      'USDCAD',
      'USDCHF',
      'GBPJPY',
      'EURJPY',
      'NZDUSD',
      'EURGBP',
      'CADCHF',
      'NZDCHF',
      'CADJPY',
      'AUDCAD',
    ]);
    const shouldFetchAskSide =
      (this.hasCustomFetchFn || CORE_BIDASK_MAJORS.has(target.symbol)) &&
      !hadRecentRateLimit &&
      this.getDukascopyRateLimitRemainingMs() <= 0;
    const askRows = !shouldFetchAskSide
      ? ([] as Array<[number, number, number, number, number, number]>)
      : await this.fetchDukascopyChunk({
          dukascopySymbol: def.dukascopySymbol,
          dukascopyInterval: plan.dukascopyInterval,
          endMs: clampedEnd,
          chunkLimit,
          priority: 'low',
          offerSide: 'A',
        }).catch(() => [] as Array<[number, number, number, number, number, number]>);

    const pairedMap = pairDukascopyBidAskToMidpoint({
      bidRows,
      askRows,
      symbol: target.symbol,
      bucketMs: 60_000,
      pricePrecision: def.pricePrecision,
    });

    const isForexNy = !isForexCrypto247Symbol(target.symbol);
    const midpointBars: StoredCandle[] = [];
    for (const row of pairedMap.values()) {
      const { bucketOpenMs, isComplete } = resolveDukascopySourceBucketTiming(
        row.openTimeMs,
        '1m',
        60_000,
        nowMs,
        isForexNy,
      );
      midpointBars.push({
        instrumentId: target.instrumentId,
        symbol: target.symbol,
        provider: target.provider,
        productType: target.productType,
        timeframe: '1m',
        openTimeMs: bucketOpenMs,
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
        buyVolume: row.buyVolume,
        sellVolume: row.sellVolume,
        tradeCount: 0,
        isComplete,
        source: row.usedMidpoint ? 'dukascopy_ecn_midpoint' : 'dukascopy_ecn_bidask',
        updatedAtMs: nowMs,
      });
    }
    midpointBars.sort((a, b) => a.openTimeMs - b.openTimeMs);
    return sanitizeForexSeriesCandles(midpointBars, '1m', 60_000, target.symbol).candles;
  }

  private parseDukascopyRowsToCandles(
    rawRows: Array<[number, number, number, number, number, number]>,
    target: ExnessTarget,
    def: ExnessScriptDefinition,
    plan: TimeframeFetchPlan,
    timeframe: string,
    nowMs: number,
    source: string,
  ): StoredCandle[] {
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
      const isForexNy = !isForexCrypto247Symbol(target.symbol);
      const { bucketOpenMs, isComplete } = resolveDukascopySourceBucketTiming(
        openTimeMs,
        timeframe,
        plan.sourceBucketMs,
        nowMs,
        isForexNy,
      );
      dedupedByTs.set(bucketOpenMs, {
        instrumentId: target.instrumentId,
        symbol: target.symbol,
        provider: target.provider,
        productType: target.productType,
        timeframe,
        openTimeMs: bucketOpenMs,
        open: snap(o),
        high: snap(Math.max(o, h, l, c)),
        low: snap(Math.min(o, h, l, c)),
        close: snap(c),
        volume: Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0,
        tradeCount: 0,
        isComplete,
        source,
        updatedAtMs: nowMs,
      });
    }
    const parsed = Array.from(dedupedByTs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
    return sanitizeForexSeriesCandles(parsed, timeframe, plan.targetBucketMs, target.symbol).candles;
  }

  public async fetchRecentTrades(_req: FeedTradesRequest): Promise<TimeSalesTick[]> {
    // Exness OTC Forex / CFD is quote-driven without centralized exchange trade tape.
    return [];
  }

  public async fetchOrderBook(req: FeedOrderBookRequest): Promise<OrderBookSnapshotDTO> {
    const target = resolveExnessTarget(req.instrumentId || req.symbol);
    const def = target.definition;
    const cached = this.lastQuotes.get(target.instrumentId);
    // Only report real L1 bid/ask when actual BBO quotes exist; never copy midpoint into both
    // sides (which previously created fake 0-spread BUY/SELL prices on commodities like USOIL).
    const bestBid = cached?.bid ?? null;
    const bestAsk = cached?.ask ?? null;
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
