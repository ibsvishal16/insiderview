/**
 * CORS-free OHLC & Live BBO Market Data Edge Proxy for Mobile App & Web Browser.
 * Supports:
 *  - Binance Spot (`data-api.binance.vision` / `api.binance.com`)
 *  - Binance USD-M Futures (`fapi.binance.com`)
 *  - CoinDCX Spot (`public.coindcx.com`)
 *  - Forex & Metals (`Dukascopy ECN` + `Swissquote Live BBO` — with weekend/Sunday filtering & safe JSONP)
 */

import type { CloudOhlcCandle, CloudQuoteResponse, WorkerEnv } from './types';
import {
  fetchFyersCentralBulkQuotes,
  fetchFyersCentralCandles,
  fetchFyersCentralQuote,
  resolveFyersSymbolFromCloud,
} from './fyersCentral';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_UPSTREAM_429_COOLDOWN_MS = 60_000;
const DEFAULT_UPSTREAM_429_COOLDOWN_MS = 15_000;

const upstreamCooldownUntilMs = new Map<string, number>();

export function resetCloudUpstreamCooldowns(): void {
  upstreamCooldownUntilMs.clear();
}

function resolveUpstreamKey(url: string, explicitKey?: string): string {
  if (explicitKey) return explicitKey;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return 'unknown';
  }
}

function parseRetryAfterMs(headerVal: string | null | undefined): number {
  if (!headerVal) return DEFAULT_UPSTREAM_429_COOLDOWN_MS;
  const trimmed = headerVal.trim();
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(MAX_UPSTREAM_429_COOLDOWN_MS, Math.max(1_000, Math.ceil(sec * 1_000)));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) {
      return Math.min(MAX_UPSTREAM_429_COOLDOWN_MS, Math.max(1_000, delta));
    }
  }
  return DEFAULT_UPSTREAM_429_COOLDOWN_MS;
}

async function fetchWithTimeout(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit = {},
  options?: { timeoutMs?: number; upstreamKey?: string },
): Promise<Response> {
  const upstreamKey = resolveUpstreamKey(url, options?.upstreamKey);
  const nowMs = Date.now();
  const blockedUntil = upstreamCooldownUntilMs.get(upstreamKey) ?? 0;
  if (blockedUntil > nowMs) {
    const waitSec = Math.max(1, Math.ceil((blockedUntil - nowMs) / 1_000));
    throw new Error(`${upstreamKey} HTTP 429 rate-limit cooldown active (${waitSec}s remaining)`);
  } else if (blockedUntil > 0) {
    upstreamCooldownUntilMs.delete(upstreamKey);
  }

  const timeoutMs = Math.max(500, options?.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS);
  const externalSignal = init.signal;
  if (externalSignal?.aborted) {
    throw new Error(`${upstreamKey} fetch aborted`);
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let onExternalAbort: (() => void) | null = null;
  if (controller && externalSignal) {
    onExternalAbort = () => controller.abort();
    if (typeof externalSignal.addEventListener === 'function') {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  if (timer && typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
    (timer as unknown as { unref: () => void }).unref();
  }

  try {
    const res = await fetchFn(url, {
      ...init,
      signal: controller ? controller.signal : externalSignal,
    });
    if (res.status === 429) {
      const retryMs = parseRetryAfterMs(res.headers?.get?.('Retry-After'));
      upstreamCooldownUntilMs.set(upstreamKey, Date.now() + retryMs);
      if (upstreamCooldownUntilMs.size > 64) {
        const firstKey = upstreamCooldownUntilMs.keys().next().value;
        if (firstKey) upstreamCooldownUntilMs.delete(firstKey);
      }
    }
    return res;
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal && onExternalAbort && typeof externalSignal.removeEventListener === 'function') {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export interface CloudCatalogEntry {
  id: string;
  symbol: string;
  displayName: string;
  provider: 'BINANCE_SPOT' | 'BINANCE_FUTURES' | 'COINDCX_SPOT' | 'COINDCX_FUTURES' | 'EXNESS_API';
  category: 'CRYPTO' | 'FOREX' | 'METALS';
  pricePrecision: number;
  pipSize: number;
  baseCurrency?: string;
  quoteCurrency?: string;
  dukascopySymbol?: string;
  swissquotePair?: string;
  binanceSpotSymbol?: string;
  coindcxPair?: string;
}

export const EXNESS_FOREX_CATALOG: readonly CloudCatalogEntry[] = [
  { id: 'EXNESS:FOREX:BTCUSD', symbol: 'BTCUSD', displayName: 'Bitcoin / US Dollar', provider: 'EXNESS_API', category: 'CRYPTO', baseCurrency: 'BTC', quoteCurrency: 'USD', pricePrecision: 2, pipSize: 0.01, dukascopySymbol: 'BTC/USD', binanceSpotSymbol: 'BTCUSDT' },
  { id: 'EXNESS:FOREX:ETHUSD', symbol: 'ETHUSD', displayName: 'Ethereum / US Dollar', provider: 'EXNESS_API', category: 'CRYPTO', baseCurrency: 'ETH', quoteCurrency: 'USD', pricePrecision: 2, pipSize: 0.01, dukascopySymbol: 'ETH/USD', binanceSpotSymbol: 'ETHUSDT' },
  { id: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', displayName: 'Gold / US Dollar', provider: 'EXNESS_API', category: 'METALS', baseCurrency: 'XAU', quoteCurrency: 'USD', pricePrecision: 2, pipSize: 0.01, dukascopySymbol: 'XAU/USD', swissquotePair: 'XAU/USD' },
  { id: 'EXNESS:FOREX:XAGUSD', symbol: 'XAGUSD', displayName: 'Silver / US Dollar', provider: 'EXNESS_API', category: 'METALS', baseCurrency: 'XAG', quoteCurrency: 'USD', pricePrecision: 3, pipSize: 0.001, dukascopySymbol: 'XAG/USD', swissquotePair: 'XAG/USD' },
  { id: 'EXNESS:FOREX:USOIL', symbol: 'USOIL', displayName: 'US Crude Oil (WTI)', provider: 'EXNESS_API', category: 'METALS', baseCurrency: 'USOIL', quoteCurrency: 'USD', pricePrecision: 2, pipSize: 0.01, dukascopySymbol: 'LIGHT.CMD/USD' },
  { id: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', displayName: 'Euro / US Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'EUR', quoteCurrency: 'USD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'EUR/USD', swissquotePair: 'EUR/USD' },
  { id: 'EXNESS:FOREX:GBPUSD', symbol: 'GBPUSD', displayName: 'British Pound / US Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'GBP', quoteCurrency: 'USD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'GBP/USD', swissquotePair: 'GBP/USD' },
  { id: 'EXNESS:FOREX:NZDUSD', symbol: 'NZDUSD', displayName: 'New Zealand Dollar / US Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'NZD', quoteCurrency: 'USD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'NZD/USD', swissquotePair: 'NZD/USD' },
  { id: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', displayName: 'Australian Dollar / US Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'AUD', quoteCurrency: 'USD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'AUD/USD', swissquotePair: 'AUD/USD' },
  { id: 'EXNESS:FOREX:EURGBP', symbol: 'EURGBP', displayName: 'Euro / British Pound', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'EUR', quoteCurrency: 'GBP', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'EUR/GBP', swissquotePair: 'EUR/GBP' },
  { id: 'EXNESS:FOREX:EURAUD', symbol: 'EURAUD', displayName: 'Euro / Australian Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'EUR', quoteCurrency: 'AUD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'EUR/AUD', swissquotePair: 'EUR/AUD' },
  { id: 'EXNESS:FOREX:GBPAUD', symbol: 'GBPAUD', displayName: 'British Pound / Australian Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'GBP', quoteCurrency: 'AUD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'GBP/AUD', swissquotePair: 'GBP/AUD' },
  { id: 'EXNESS:FOREX:USDCAD', symbol: 'USDCAD', displayName: 'US Dollar / Canadian Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'USD', quoteCurrency: 'CAD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'USD/CAD', swissquotePair: 'USD/CAD' },
  { id: 'EXNESS:FOREX:NZDCAD', symbol: 'NZDCAD', displayName: 'New Zealand Dollar / Canadian Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'NZD', quoteCurrency: 'CAD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'NZD/CAD', swissquotePair: 'NZD/CAD' },
  { id: 'EXNESS:FOREX:GBPCAD', symbol: 'GBPCAD', displayName: 'British Pound / Canadian Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'GBP', quoteCurrency: 'CAD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'GBP/CAD', swissquotePair: 'GBP/CAD' },
  { id: 'EXNESS:FOREX:EURCAD', symbol: 'EURCAD', displayName: 'Euro / Canadian Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'EUR', quoteCurrency: 'CAD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'EUR/CAD', swissquotePair: 'EUR/CAD' },
  { id: 'EXNESS:FOREX:AUDCAD', symbol: 'AUDCAD', displayName: 'Australian Dollar / Canadian Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'AUD', quoteCurrency: 'CAD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'AUD/CAD', swissquotePair: 'AUD/CAD' },
  { id: 'EXNESS:FOREX:EURJPY', symbol: 'EURJPY', displayName: 'Euro / Japanese Yen', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'EUR', quoteCurrency: 'JPY', pricePrecision: 3, pipSize: 0.01, dukascopySymbol: 'EUR/JPY', swissquotePair: 'EUR/JPY' },
  { id: 'EXNESS:FOREX:NZDJPY', symbol: 'NZDJPY', displayName: 'New Zealand Dollar / Japanese Yen', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'NZD', quoteCurrency: 'JPY', pricePrecision: 3, pipSize: 0.01, dukascopySymbol: 'NZD/JPY', swissquotePair: 'NZD/JPY' },
  { id: 'EXNESS:FOREX:GBPJPY', symbol: 'GBPJPY', displayName: 'British Pound / Japanese Yen', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'GBP', quoteCurrency: 'JPY', pricePrecision: 3, pipSize: 0.01, dukascopySymbol: 'GBP/JPY', swissquotePair: 'GBP/JPY' },
  { id: 'EXNESS:FOREX:USDJPY', symbol: 'USDJPY', displayName: 'US Dollar / Japanese Yen', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'USD', quoteCurrency: 'JPY', pricePrecision: 3, pipSize: 0.01, dukascopySymbol: 'USD/JPY', swissquotePair: 'USD/JPY' },
  { id: 'EXNESS:FOREX:CADJPY', symbol: 'CADJPY', displayName: 'Canadian Dollar / Japanese Yen', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'CAD', quoteCurrency: 'JPY', pricePrecision: 3, pipSize: 0.01, dukascopySymbol: 'CAD/JPY', swissquotePair: 'CAD/JPY' },
  { id: 'EXNESS:FOREX:CHFJPY', symbol: 'CHFJPY', displayName: 'Swiss Franc / Japanese Yen', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'CHF', quoteCurrency: 'JPY', pricePrecision: 3, pipSize: 0.01, dukascopySymbol: 'CHF/JPY', swissquotePair: 'CHF/JPY' },
  { id: 'EXNESS:FOREX:AUDJPY', symbol: 'AUDJPY', displayName: 'Australian Dollar / Japanese Yen', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'AUD', quoteCurrency: 'JPY', pricePrecision: 3, pipSize: 0.01, dukascopySymbol: 'AUD/JPY', swissquotePair: 'AUD/JPY' },
  { id: 'EXNESS:FOREX:USDCHF', symbol: 'USDCHF', displayName: 'US Dollar / Swiss Franc', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'USD', quoteCurrency: 'CHF', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'USD/CHF', swissquotePair: 'USD/CHF' },
  { id: 'EXNESS:FOREX:EURCHF', symbol: 'EURCHF', displayName: 'Euro / Swiss Franc', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'EUR', quoteCurrency: 'CHF', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'EUR/CHF', swissquotePair: 'EUR/CHF' },
  { id: 'EXNESS:FOREX:CADCHF', symbol: 'CADCHF', displayName: 'Canadian Dollar / Swiss Franc', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'CAD', quoteCurrency: 'CHF', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'CAD/CHF', swissquotePair: 'CAD/CHF' },
  { id: 'EXNESS:FOREX:GBPCHF', symbol: 'GBPCHF', displayName: 'British Pound / Swiss Franc', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'GBP', quoteCurrency: 'CHF', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'GBP/CHF', swissquotePair: 'GBP/CHF' },
  { id: 'EXNESS:FOREX:AUDCHF', symbol: 'AUDCHF', displayName: 'Australian Dollar / Swiss Franc', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'AUD', quoteCurrency: 'CHF', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'AUD/CHF', swissquotePair: 'AUD/CHF' },
  { id: 'EXNESS:FOREX:NZDCHF', symbol: 'NZDCHF', displayName: 'New Zealand Dollar / Swiss Franc', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'NZD', quoteCurrency: 'CHF', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'NZD/CHF', swissquotePair: 'NZD/CHF' },
  { id: 'EXNESS:FOREX:GBPNZD', symbol: 'GBPNZD', displayName: 'British Pound / New Zealand Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'GBP', quoteCurrency: 'NZD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'GBP/NZD', swissquotePair: 'GBP/NZD' },
  { id: 'EXNESS:FOREX:EURNZD', symbol: 'EURNZD', displayName: 'Euro / New Zealand Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'EUR', quoteCurrency: 'NZD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'EUR/NZD', swissquotePair: 'EUR/NZD' },
  { id: 'EXNESS:FOREX:AUDNZD', symbol: 'AUDNZD', displayName: 'Australian Dollar / New Zealand Dollar', provider: 'EXNESS_API', category: 'FOREX', baseCurrency: 'AUD', quoteCurrency: 'NZD', pricePrecision: 5, pipSize: 0.0001, dukascopySymbol: 'AUD/NZD', swissquotePair: 'AUD/NZD' },
];

export const CLOUD_MARKET_CATALOG: readonly CloudCatalogEntry[] = [
  // Crypto Spot (Binance)
  { id: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', displayName: 'Bitcoin / Tether (Spot)', provider: 'BINANCE_SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:ETHUSDT', symbol: 'ETHUSDT', displayName: 'Ethereum / Tether (Spot)', provider: 'BINANCE_SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:SOLUSDT', symbol: 'SOLUSDT', displayName: 'Solana / Tether (Spot)', provider: 'BINANCE_SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:BNBUSDT', symbol: 'BNBUSDT', displayName: 'BNB / Tether (Spot)', provider: 'BINANCE_SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:XRPUSDT', symbol: 'XRPUSDT', displayName: 'XRP / Tether (Spot)', provider: 'BINANCE_SPOT', category: 'CRYPTO', pricePrecision: 4, pipSize: 0.0001 },
  { id: 'BINANCE_SPOT:DOGEUSDT', symbol: 'DOGEUSDT', displayName: 'Dogecoin / Tether (Spot)', provider: 'BINANCE_SPOT', category: 'CRYPTO', pricePrecision: 5, pipSize: 0.00001 },
  // Crypto Futures (Binance USD-M)
  { id: 'BINANCE_FUTURES:BTCUSDT', symbol: 'BTCUSDT', displayName: 'Bitcoin / USDT Perp', provider: 'BINANCE_FUTURES', category: 'CRYPTO', pricePrecision: 1, pipSize: 0.1 },
  { id: 'BINANCE_FUTURES:ETHUSDT', symbol: 'ETHUSDT', displayName: 'Ethereum / USDT Perp', provider: 'BINANCE_FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_FUTURES:SOLUSDT', symbol: 'SOLUSDT', displayName: 'Solana / USDT Perp', provider: 'BINANCE_FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  // CoinDCX Futures & Spot
  { id: 'COINDCX_FUTURES:BTCUSDT', symbol: 'BTCUSDT', displayName: 'BTC / USDT Perp (CoinDCX)', provider: 'COINDCX_FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, coindcxPair: 'B-BTC_USDT' },
  { id: 'COINDCX_FUTURES:ETHUSDT', symbol: 'ETHUSDT', displayName: 'ETH / USDT Perp (CoinDCX)', provider: 'COINDCX_FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, coindcxPair: 'B-ETH_USDT' },
  { id: 'COINDCX_FUTURES:SOLUSDT', symbol: 'SOLUSDT', displayName: 'SOL / USDT Perp (CoinDCX)', provider: 'COINDCX_FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, coindcxPair: 'B-SOL_USDT' },
  { id: 'COINDCX_SPOT:BTCUSDT', symbol: 'BTCUSDT', displayName: 'BTC / USDT Spot (CoinDCX)', provider: 'COINDCX_SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, coindcxPair: 'B-BTC_USDT' },
  { id: 'COINDCX_SPOT:ETHUSDT', symbol: 'ETHUSDT', displayName: 'ETH / USDT Spot (CoinDCX)', provider: 'COINDCX_SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, coindcxPair: 'B-ETH_USDT' },
  // All 32 Forex, Metals, Energy & Crypto-CFD (Swissquote · Dukascopy)
  ...EXNESS_FOREX_CATALOG,
];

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
  '1D': '1d',
  '1d': '1d',
  '1W': '1w',
  '1w': '1w',
  '1M': '1M',
};

const DUKASCOPY_INTERVAL_MAP: Record<string, { interval: string; tfMs: number; aggregateMs?: number }> = {
  '1m': { interval: '1MIN', tfMs: 60_000 },
  '3m': { interval: '1MIN', tfMs: 60_000, aggregateMs: 180_000 },
  '5m': { interval: '5MIN', tfMs: 300_000 },
  '15m': { interval: '15MIN', tfMs: 900_000 },
  '30m': { interval: '30MIN', tfMs: 1_800_000 },
  '1h': { interval: '1HOUR', tfMs: 3_600_000 },
  '2h': { interval: '1HOUR', tfMs: 3_600_000, aggregateMs: 7_200_000 },
  '4h': { interval: '1HOUR', tfMs: 3_600_000, aggregateMs: 14_400_000 },
  '6h': { interval: '1HOUR', tfMs: 3_600_000, aggregateMs: 21_600_000 },
  '8h': { interval: '1HOUR', tfMs: 3_600_000, aggregateMs: 28_800_000 },
  '12h': { interval: '1HOUR', tfMs: 3_600_000, aggregateMs: 43_200_000 },
  '1D': { interval: '1DAY', tfMs: 86_400_000 },
  '1d': { interval: '1DAY', tfMs: 86_400_000 },
  '1W': { interval: '1WEEK', tfMs: 604_800_000 },
  '1w': { interval: '1WEEK', tfMs: 604_800_000 },
  '1M': { interval: '1MONTH', tfMs: 2_592_000_000 },
};

function aggregateCloudCandles(candles: CloudOhlcCandle[], bucketMs: number, nowMs: number): CloudOhlcCandle[] {
  const buckets = new Map<number, CloudOhlcCandle>();
  for (const c of candles) {
    const key = Math.floor(c.openTimeMs / bucketMs) * bucketMs;
    const prev = buckets.get(key);
    const hasSplit =
      typeof c.buyVolume === 'number' &&
      typeof c.sellVolume === 'number' &&
      Number.isFinite(c.buyVolume) &&
      Number.isFinite(c.sellVolume);
    if (!prev) {
      buckets.set(key, {
        openTimeMs: key,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        ...(hasSplit ? { buyVolume: c.buyVolume, sellVolume: c.sellVolume } : {}),
        isComplete: key + bucketMs <= nowMs,
      });
    } else {
      prev.high = Math.max(prev.high, c.high);
      prev.low = Math.min(prev.low, c.low);
      prev.close = c.close;
      prev.volume += c.volume;
      if (hasSplit) {
        prev.buyVolume = (prev.buyVolume ?? 0) + (c.buyVolume ?? 0);
        prev.sellVolume = (prev.sellVolume ?? 0) + (c.sellVolume ?? 0);
      }
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

const IST_OFFSET_MS = 19_800_000;
const MONDAY_EPOCH_MS = Date.UTC(1970, 0, 5, 0, 0, 0);

function getNthSunOfMonthUtcMs(year: number, monthZeroBased: number, nth: number, utcHour: number): number {
  const firstDow = new Date(Date.UTC(year, monthZeroBased, 1)).getUTCDay();
  const firstSun = 1 + ((7 - firstDow) % 7);
  return Date.UTC(year, monthZeroBased, firstSun + (nth - 1) * 7, utcHour, 0, 0, 0);
}

function getMobileForexNyRolloverHour(tsMs: number): 21 | 22 {
  const yr = new Date(tsMs).getUTCFullYear();
  const dstStart = getNthSunOfMonthUtcMs(yr, 2, 2, 7);
  const dstEnd = getNthSunOfMonthUtcMs(yr, 10, 1, 6);
  return tsMs >= dstStart && tsMs < dstEnd ? 21 : 22;
}

function getMobileForexNyDayStartMs(tsMs: number): number {
  const d = new Date(tsMs);
  const todayMid = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const rollToday = todayMid + getMobileForexNyRolloverHour(todayMid + 12 * 3_600_000) * 3_600_000;
  if (tsMs >= rollToday) return rollToday;
  const prevMid = todayMid - 86_400_000;
  return prevMid + getMobileForexNyRolloverHour(prevMid + 12 * 3_600_000) * 3_600_000;
}

function getMobileForexNyTradingDateMs(tsMs: number): number {
  const d = new Date(tsMs);
  const todayMid = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const rollToday = todayMid + getMobileForexNyRolloverHour(tsMs) * 3_600_000;
  if (tsMs >= rollToday) {
    const nextMid = todayMid + 86_400_000;
    return new Date(nextMid).getUTCDay() === 6 ? nextMid + 2 * 86_400_000 : nextMid;
  }
  return todayMid;
}

function snapToMondayUtcMs(midnightUtcMs: number): number {
  const d = new Date(midnightUtcMs);
  const dow = d.getUTCDay();
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + diffToMon);
}

const CLOUD_NATIVE_TFS = new Set<string>([
  '1s',
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '6h',
  '8h',
  '12h',
  '1D',
  '1d',
  '1W',
  '1w',
  '1M',
  '12M',
]);

function parseCloudCustomTf(tf: string): { count: number; unit: 's' | 'm' | 'h' | 'D' | 'W' | 'M' } | null {
  const m = /^([1-9][0-9]{0,3})([smhDWMd])$/.exec(tf.trim());
  if (!m) return null;
  const count = Number(m[1]);
  const rawUnit = m[2];
  const unit = rawUnit === 'd' ? 'D' : (rawUnit as 's' | 'm' | 'h' | 'D' | 'W' | 'M');
  const maxByUnit: Record<string, number> = { s: 300, m: 1440, h: 168, D: 365, W: 52, M: 60 };
  if (!Number.isInteger(count) || count < 1 || count > maxByUnit[unit]) return null;
  return { count, unit };
}

function resolveCloudBaseTfPlan(tf: string): { baseTf: string; needsResample: boolean; multiplier: number } {
  const norm = tf.trim();
  if (CLOUD_NATIVE_TFS.has(norm)) {
    return { baseTf: norm, needsResample: false, multiplier: 1 };
  }
  const parsed = parseCloudCustomTf(norm);
  if (!parsed) return { baseTf: '1h', needsResample: false, multiplier: 1 };
  if (parsed.unit === 's') {
    return { baseTf: '1s', needsResample: parsed.count > 1, multiplier: parsed.count };
  }
  if (parsed.unit === 'm') {
    if (parsed.count % 30 === 0) return { baseTf: '30m', needsResample: true, multiplier: parsed.count / 30 };
    if (parsed.count % 15 === 0) return { baseTf: '15m', needsResample: true, multiplier: parsed.count / 15 };
    if (parsed.count % 5 === 0) return { baseTf: '5m', needsResample: true, multiplier: parsed.count / 5 };
    return { baseTf: '1m', needsResample: true, multiplier: parsed.count };
  }
  if (parsed.unit === 'h') return { baseTf: '1h', needsResample: true, multiplier: parsed.count };
  if (parsed.unit === 'D') return { baseTf: '1D', needsResample: true, multiplier: parsed.count };
  if (parsed.unit === 'W') return { baseTf: '1W', needsResample: true, multiplier: parsed.count };
  return { baseTf: '1M', needsResample: true, multiplier: parsed.count };
}

function cloudTfToMs(tf: string): number {
  const norm = tf.trim();
  switch (norm) {
    case '1s': return 1_000;
    case '5s': return 5_000;
    case '10s': return 10_000;
    case '15s': return 15_000;
    case '30s': return 30_000;
    case '45s': return 45_000;
    case '1m': return 60_000;
    case '3m': return 180_000;
    case '5m': return 300_000;
    case '15m': return 900_000;
    case '30m': return 1_800_000;
    case '1h': return 3_600_000;
    case '2h': return 7_200_000;
    case '4h': return 14_400_000;
    case '6h': return 21_600_000;
    case '8h': return 28_800_000;
    case '12h': return 43_200_000;
    case '1D':
    case '1d': return 86_400_000;
    case '1W':
    case '1w': return 604_800_000;
    case '1M': return 2_592_000_000;
    case '12M': return 31_536_000_000;
    default: {
      const parsed = parseCloudCustomTf(norm);
      if (!parsed) return 3_600_000;
      if (parsed.unit === 'm') return parsed.count * 60_000;
      if (parsed.unit === 'h') return parsed.count * 3_600_000;
      if (parsed.unit === 'D') return parsed.count * 86_400_000;
      if (parsed.unit === 'W') return parsed.count * 604_800_000;
      return parsed.count * 2_592_000_000;
    }
  }
}

function alignMobileBucketMs(
  tsMs: number,
  tf: string,
  kind: 'CRYPTO_UTC' | 'FOREX_NY' | 'NSE_IST',
): number {
  const norm = tf.trim();
  const parsed = parseCloudCustomTf(norm);
  const tfMs = cloudTfToMs(norm);
  const isMonth = parsed?.unit === 'M';
  const monthCount = isMonth ? parsed.count : 1;
  const isWeek = parsed?.unit === 'W' || norm === '1w';
  const weekCount = parsed?.unit === 'W' ? parsed.count : 1;
  const isDay = parsed?.unit === 'D' || norm === '1d';
  const dayCount = parsed?.unit === 'D' ? parsed.count : 1;
  const isMultiHour = parsed?.unit === 'h' && tfMs > 3_600_000 && tfMs < 86_400_000;

  if (kind === 'NSE_IST') {
    const ist = new Date(tsMs + IST_OFFSET_MS);
    const istMid = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
    const openUtc = istMid - IST_OFFSET_MS + (9 * 60 + 15) * 60_000;
    const closeUtc = istMid - IST_OFFSET_MS + (15 * 60 + 30) * 60_000;
    if (isMonth) {
      const bm = Math.floor(ist.getUTCMonth() / monthCount) * monthCount;
      return Date.UTC(ist.getUTCFullYear(), bm, 1);
    }
    if (isWeek) {
      const mon = snapToMondayUtcMs(istMid);
      if (weekCount === 1) return mon;
      const span = weekCount * 604_800_000;
      return Math.floor((mon - MONDAY_EPOCH_MS) / span) * span + MONDAY_EPOCH_MS;
    }
    if (isDay) {
      if (dayCount === 1) return istMid;
      const span = dayCount * 86_400_000;
      return Math.floor(istMid / span) * span;
    }
    if (tfMs >= 7 * 3_600_000 && tfMs < 86_400_000) return openUtc;
    if (tsMs <= openUtc) return openUtc;
    const clampedTs = tsMs >= closeUtc ? closeUtc - 1 : tsMs;
    return openUtc + Math.floor((clampedTs - openUtc) / tfMs) * tfMs;
  }

  if (kind === 'FOREX_NY') {
    if (isMonth) {
      const td = new Date(getMobileForexNyTradingDateMs(tsMs));
      const bm = Math.floor(td.getUTCMonth() / monthCount) * monthCount;
      return Date.UTC(td.getUTCFullYear(), bm, 1);
    }
    if (isWeek) {
      const mon = snapToMondayUtcMs(getMobileForexNyTradingDateMs(tsMs));
      if (weekCount === 1) return mon;
      const span = weekCount * 604_800_000;
      return Math.floor((mon - MONDAY_EPOCH_MS) / span) * span + MONDAY_EPOCH_MS;
    }
    if (isDay) {
      const td = getMobileForexNyTradingDateMs(tsMs);
      if (dayCount === 1) return td;
      const span = dayCount * 86_400_000;
      return Math.floor(td / span) * span;
    }
    if (isMultiHour) {
      const s = getMobileForexNyDayStartMs(tsMs);
      return s + Math.floor(Math.max(0, tsMs - s) / tfMs) * tfMs;
    }
    return Math.floor(tsMs / tfMs) * tfMs;
  }

  if (isMonth) {
    const d = new Date(tsMs);
    const bm = Math.floor(d.getUTCMonth() / monthCount) * monthCount;
    return Date.UTC(d.getUTCFullYear(), bm, 1);
  }
  if (isWeek) {
    const span = weekCount * 604_800_000;
    return Math.floor((tsMs - MONDAY_EPOCH_MS) / span) * span + MONDAY_EPOCH_MS;
  }
  if (isMultiHour) {
    const utcDayStartMs = Math.floor(tsMs / 86_400_000) * 86_400_000;
    return utcDayStartMs + Math.floor((tsMs - utcDayStartMs) / tfMs) * tfMs;
  }
  return Math.floor(tsMs / tfMs) * tfMs;
}

function getMobileBucketCloseMs(
  bucketOpenMs: number,
  tf: string,
  kind: 'CRYPTO_UTC' | 'FOREX_NY' | 'NSE_IST',
): number {
  const norm = tf.trim();
  const parsed = parseCloudCustomTf(norm);
  const tfMs = cloudTfToMs(norm);
  const isMonth = parsed?.unit === 'M';
  const monthCount = isMonth ? parsed.count : 1;
  const isWeek = parsed?.unit === 'W' || norm === '1w';
  const weekCount = parsed?.unit === 'W' ? parsed.count : 1;
  const isDay = parsed?.unit === 'D' || norm === '1d';
  const dayCount = parsed?.unit === 'D' ? parsed.count : 1;
  const isMultiHour = parsed?.unit === 'h' && tfMs > 3_600_000 && tfMs < 86_400_000;
  if (isMonth) {
    const d = new Date(bucketOpenMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + monthCount, 1);
  }
  if (isWeek) return bucketOpenMs + weekCount * 604_800_000;
  if (kind === 'FOREX_NY' && isDay) {
    const lastDayMid = bucketOpenMs + (dayCount - 1) * 86_400_000;
    return lastDayMid + getMobileForexNyRolloverHour(lastDayMid + 12 * 3_600_000) * 3_600_000;
  }
  if (kind === 'FOREX_NY' && isMultiHour && 86_400_000 % tfMs !== 0) {
    const nextDayStart = getMobileForexNyDayStartMs(bucketOpenMs + 26 * 3_600_000);
    const nominalEnd = bucketOpenMs + tfMs;
    if (nextDayStart > bucketOpenMs && nextDayStart < nominalEnd && nominalEnd - nextDayStart <= tfMs) {
      return nextDayStart;
    }
    return nominalEnd;
  }
  if (kind === 'NSE_IST') {
    const ist = new Date(isDay ? bucketOpenMs + (dayCount - 1) * 86_400_000 : bucketOpenMs + IST_OFFSET_MS);
    const istMid = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
    const closeUtc = istMid - IST_OFFSET_MS + (15 * 60 + 30) * 60_000;
    if (isDay || (tfMs >= 7 * 3_600_000 && tfMs < 86_400_000)) return closeUtc;
    return Math.min(bucketOpenMs + tfMs, closeUtc > bucketOpenMs ? closeUtc : bucketOpenMs + tfMs);
  }
  if (kind === 'CRYPTO_UTC' && isMultiHour && 86_400_000 % tfMs !== 0) {
    const nextUtcDayStartMs = Math.floor(bucketOpenMs / 86_400_000) * 86_400_000 + 86_400_000;
    return Math.min(bucketOpenMs + tfMs, nextUtcDayStartMs);
  }
  return bucketOpenMs + tfMs;
}

function aggregateCloudCandlesAligned(
  candles: CloudOhlcCandle[],
  tf: string,
  kind: 'CRYPTO_UTC' | 'FOREX_NY' | 'NSE_IST',
  nowMs: number,
  options?: { minConstituentBars?: number; sourceBarMs?: number },
): CloudOhlcCandle[] {
  const rawSorted = [...candles].sort((a, b) => a.openTimeMs - b.openTimeMs);
  const sourceBarMs = options?.sourceBarMs ?? 0;
  let sorted = rawSorted;
  if (sourceBarMs > 0) {
    const deduped = new Map<number, CloudOhlcCandle>();
    for (const c of rawSorted) {
      deduped.set(Math.floor(c.openTimeMs / sourceBarMs) * sourceBarMs, c);
    }
    sorted = Array.from(deduped.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
  }

  const minBars = options?.minConstituentBars ?? 0;
  const buckets = new Map<
    number,
    { candle: CloudOhlcCandle; count: number; allChildrenComplete: boolean; closeMs: number; bucketMinBars: number }
  >();
  for (const c of sorted) {
    const key = alignMobileBucketMs(c.openTimeMs, tf, kind);
    const closeMs = getMobileBucketCloseMs(key, tf, kind);
    const bucketMinBars =
      minBars > 1 && sourceBarMs > 0
        ? Math.min(minBars, Math.max(1, Math.round((closeMs - key) / sourceBarMs)))
        : minBars;
    const prev = buckets.get(key);
    const hasSplit =
      typeof c.buyVolume === 'number' &&
      typeof c.sellVolume === 'number' &&
      Number.isFinite(c.buyVolume) &&
      Number.isFinite(c.sellVolume);
    if (!prev) {
      const allComplete = c.isComplete !== false;
      buckets.set(key, {
        candle: {
          openTimeMs: key,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
          ...(hasSplit ? { buyVolume: c.buyVolume, sellVolume: c.sellVolume } : {}),
          isComplete: closeMs <= nowMs && allComplete && (bucketMinBars <= 1 || 1 >= bucketMinBars),
        },
        count: 1,
        allChildrenComplete: allComplete,
        closeMs,
        bucketMinBars,
      });
    } else {
      prev.count += 1;
      prev.allChildrenComplete = prev.allChildrenComplete && c.isComplete !== false;
      prev.candle.high = Math.max(prev.candle.high, c.high);
      prev.candle.low = Math.min(prev.candle.low, c.low);
      prev.candle.close = c.close;
      prev.candle.volume += c.volume;
      if (hasSplit) {
        prev.candle.buyVolume = (prev.candle.buyVolume ?? 0) + (c.buyVolume ?? 0);
        prev.candle.sellVolume = (prev.candle.sellVolume ?? 0) + (c.sellVolume ?? 0);
      }
      prev.candle.isComplete =
        prev.closeMs <= nowMs && prev.allChildrenComplete && (bucketMinBars <= 1 || prev.count >= bucketMinBars);
    }
  }
  const orderedEntries = Array.from(buckets.values()).sort((a, b) => a.candle.openTimeMs - b.candle.openTimeMs);
  for (let i = 0; i < orderedEntries.length; i += 1) {
    const entry = orderedEntries[i];
    if (!entry.candle.isComplete && entry.closeMs <= nowMs && entry.allChildrenComplete) {
      // Metals & Energy (USOIL / XAUUSD) observe a 1-hour daily CME maintenance break, so the first
      // multi-hour bar of each trading day naturally contains (mult - 1) hourly bars. Once a newer
      // bucket has opened or the bucket closed >1h ago, mark that historical bar complete.
      const hasSubsequentBucket = i < orderedEntries.length - 1;
      const closedLongAgo = entry.closeMs <= nowMs - 3_600_000;
      if (hasSubsequentBucket || closedLongAgo) {
        entry.candle.isComplete = true;
      }
    }
  }
  return orderedEntries.map((entry) => entry.candle);
}

function aggregateYearlyCandles(candles: CloudOhlcCandle[], nowMs: number): CloudOhlcCandle[] {
  const buckets = new Map<number, CloudOhlcCandle>();
  const currentYear = new Date(nowMs).getUTCFullYear();
  for (const c of candles) {
    const yr = new Date(c.openTimeMs).getUTCFullYear();
    const key = Date.UTC(yr, 0, 1);
    const prev = buckets.get(key);
    if (!prev) {
      buckets.set(key, {
        openTimeMs: key,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        isComplete: yr < currentYear,
      });
    } else {
      prev.high = Math.max(prev.high, c.high);
      prev.low = Math.min(prev.low, c.low);
      prev.close = c.close;
      prev.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

const FOREX_CATALOG_BY_SYMBOL = new Map<string, CloudCatalogEntry>(
  CLOUD_MARKET_CATALOG.filter((c) => c.provider === 'EXNESS_API').map((c) => [c.symbol, c]),
);

function isForexHolidayClosedUtc(tsMs: number): boolean {
  const d = new Date(tsMs);
  const todayMidUtcMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const rolloverHour = getMobileForexNyRolloverHour(tsMs);
  const tradingDateMs =
    tsMs >= todayMidUtcMs + rolloverHour * 3_600_000
      ? todayMidUtcMs + 86_400_000
      : todayMidUtcMs;
  const td = new Date(tradingDateMs);
  const m = td.getUTCMonth() + 1;
  const day = td.getUTCDate();
  return (m === 12 && day === 25) || (m === 1 && day === 1);
}

function isForexWeekendClosedUtc(tsMs: number): boolean {
  const d = new Date(tsMs);
  const dow = d.getUTCDay();
  const hr = d.getUTCHours();
  const rolloverHour = getMobileForexNyRolloverHour(tsMs);
  // Exact DST-aware NY 17:00 weekend gate (Fri 21/22 UTC -> Sun 21/22 UTC) + major global FX holidays (Christmas / New Year)
  return (
    dow === 6 ||
    (dow === 5 && hr >= rolloverHour) ||
    (dow === 0 && hr < rolloverHour) ||
    isForexHolidayClosedUtc(tsMs)
  );
}

function isForexSubDailyBarWeekendClosed(bar: CloudOhlcCandle, tfMs: number): boolean {
  if (tfMs <= 0 || tfMs >= 86_400_000) return false;
  if (!isForexWeekendClosedUtc(bar.openTimeMs)) return false;
  // Keep multi-hour bars (e.g. Sun 20:00 4h, Sun 16:00 8h) that straddle into live Sunday open,
  // unless they are flat zero-volume weekend stubs.
  const endMinus1 = bar.openTimeMs + tfMs - 1;
  if (isForexWeekendClosedUtc(endMinus1)) return true;
  return (
    bar.open === bar.high &&
    bar.high === bar.low &&
    bar.low === bar.close &&
    (!Number.isFinite(bar.volume) || bar.volume <= 0)
  );
}

const CLOUD_METALS_ENERGY_RE = /^(XAU|XAG|XPT|XPD|USOIL|UKOIL|WTI|BRENT|XNG|NGAS|USTEC|US500|US30|DE40|UK100|JP225)/i;

function getCloudMaxHealthySpreadRatio(symbol: string): number {
  const clean = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return CLOUD_METALS_ENERGY_RE.test(clean) ? 0.008 : 0.005;
}

/**
 * Pairs Dukascopy `offer_side=B` (Bid) + `offer_side=A` (Ask) bars into canonical Midpoint
 * `(Bid + Ask) / 2` OHLC with Ask/Bid volume split, matching Desktop & TradingView to the pip
 * while neutralizing one-sided NY rollover spread blowouts (> 50 bps FX / > 80 bps metals & oil).
 */
function pairCloudDukascopyBidAskToMidpoint(
  bidBars: readonly CloudOhlcCandle[],
  askBars: readonly CloudOhlcCandle[],
  symbol: string,
  pricePrecision: number,
): CloudOhlcCandle[] {
  if (bidBars.length === 0 || askBars.length === 0) {
    return [...bidBars];
  }
  const roundFactor = 10 ** Math.max(0, Math.min(8, pricePrecision));
  const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;
  const maxSpreadRatio = getCloudMaxHealthySpreadRatio(symbol);

  const askByTs = new Map<number, CloudOhlcCandle>();
  for (const a of askBars) {
    askByTs.set(a.openTimeMs, a);
  }

  return bidBars.map((b) => {
    const a = askByTs.get(b.openTimeMs);
    if (!a) return b;
    const midOpen = (b.open + a.open) / 2;
    const midClose = (b.close + a.close) / 2;
    const closeSpreadRatio = midClose > 0 ? Math.abs(a.close - b.close) / midClose : Infinity;
    const openSpreadRatio = midOpen > 0 ? Math.abs(a.open - b.open) / midOpen : Infinity;
    const bodySpreadBlowout =
      closeSpreadRatio > maxSpreadRatio || openSpreadRatio > maxSpreadRatio || a.close < b.close * 0.995;

    const askVol = Number.isFinite(a.volume) && a.volume > 0 ? a.volume : 0;
    const bidVol = Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0;
    const totalVol = askVol + bidVol;

    if (bodySpreadBlowout) {
      const safeOpen = snap(b.open);
      const safeClose = snap(b.close);
      return {
        ...b,
        open: safeOpen,
        high: snap(Math.max(safeOpen, safeClose)),
        low: snap(Math.min(safeOpen, safeClose)),
        close: safeClose,
        volume: totalVol > 0 ? totalVol : b.volume,
        buyVolume: askVol,
        sellVolume: bidVol,
      };
    }

    const safeOpen = snap(midOpen);
    const safeClose = snap(midClose);
    const lowSpreadRatio = midClose > 0 ? Math.abs(a.low - b.low) / midClose : Infinity;
    const highSpreadRatio = midClose > 0 ? Math.abs(a.high - b.high) / midClose : Infinity;
    const rawMidLow =
      lowSpreadRatio > maxSpreadRatio && midClose > 0
        ? Math.min(safeOpen, safeClose, a.low - (a.close - b.close) / 2)
        : (b.low + a.low) / 2;
    const rawMidHigh =
      highSpreadRatio > maxSpreadRatio && midClose > 0
        ? Math.max(safeOpen, safeClose, b.high + (a.close - b.close) / 2)
        : (b.high + a.high) / 2;

    return {
      ...b,
      open: safeOpen,
      high: snap(Math.max(safeOpen, safeClose, rawMidHigh)),
      low: snap(Math.min(safeOpen, safeClose, rawMidLow)),
      close: safeClose,
      volume: totalVol > 0 ? totalVol : b.volume,
      buyVolume: askVol,
      sellVolume: bidVol,
    };
  });
}

function isInCloudForexRolloverWindowMs(tsMs: number, tfMs: number): boolean {
  if (!Number.isFinite(tsMs) || tsMs <= 0 || tfMs <= 0 || tfMs > 4 * 3_600_000) return false;
  const rolloverHour = getMobileForexNyRolloverHour(tsMs);
  const dt = new Date(tsMs);
  const dayUtcMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
  const rolloverMs = dayUtcMs + rolloverHour * 3_600_000;
  const barEndMs = tsMs + tfMs;
  if (barEndMs >= rolloverMs - 60 * 60_000 && tsMs <= rolloverMs + 75 * 60_000) return true;
  const prevRolloverMs = rolloverMs - 86_400_000;
  return tsMs <= prevRolloverMs + 75 * 60_000;
}

/**
 * Fallback NY 17:00 rollover downward-wick repair matching Desktop & Mobile identically
 * when Dukascopy `offer_side=A` is temporarily unavailable or rate-limited.
 */
function repairForexCloudRolloverSpikes(
  candles: readonly CloudOhlcCandle[],
  tfMs: number,
): CloudOhlcCandle[] {
  if (candles.length < 5 || tfMs <= 0 || tfMs > 4 * 3_600_000) {
    return candles.slice();
  }
  const out = candles.map((c) => ({ ...c }));
  const inRollover = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i += 1) {
    if (isInCloudForexRolloverWindowMs(out[i].openTimeMs, tfMs)) {
      inRollover[i] = 1;
    }
  }
  const maxAnchorLook = Math.max(4, Math.min(24, Math.ceil((270 * 60_000) / tfMs)));

  for (let i = 1; i < out.length - 1; i += 1) {
    if (!inRollover[i]) continue;
    let prevIdx = -1;
    for (let k = i - 1; k >= Math.max(0, i - maxAnchorLook); k -= 1) {
      if (!inRollover[k]) {
        prevIdx = k;
        break;
      }
    }
    let nextIdx = -1;
    for (let k = i + 1; k <= Math.min(out.length - 1, i + maxAnchorLook); k += 1) {
      if (!inRollover[k]) {
        nextIdx = k;
        break;
      }
    }
    if (prevIdx < 0 || nextIdx < 0) continue;

    const localRanges: number[] = [];
    for (let k = Math.max(0, i - 16); k <= Math.min(out.length - 1, i + 16); k += 1) {
      if (inRollover[k]) continue;
      const r = out[k].high - out[k].low;
      if (Number.isFinite(r) && r > 0) localRanges.push(r);
    }
    if (localRanges.length < 3) continue;
    localRanges.sort((a, b) => a - b);
    const medRange = localRanges[Math.floor(localRanges.length * 0.5)];
    if (!Number.isFinite(medRange) || medRange <= 0) continue;

    const prevBar = out[prevIdx];
    const nextBar = out[nextIdx];
    const bar = out[i];
    const bridgeRefLow = Math.min(prevBar.close, nextBar.open, nextBar.close);
    const bridgeMid = (prevBar.close + nextBar.close) * 0.5;
    if (!(bridgeMid > 0)) continue;

    const downExcursion = bridgeRefLow - bar.low;
    const bodySize = Math.abs(bar.close - bar.open);
    const bodyBottom = Math.min(bar.open, bar.close);
    const lowerWick = bodyBottom - bar.low;
    const neighborLowFloor = Math.min(prevBar.low, nextBar.low);
    const isClassicHourlyRolloverWick =
      tfMs >= 3_600_000 &&
      bodySize <= medRange * 1.15 &&
      bar.low < neighborLowFloor - medRange * 0.55 &&
      lowerWick > Math.max(medRange * 1.5, bridgeMid * 0.0012);
    const minSpikeThreshold = isClassicHourlyRolloverWick
      ? Math.max(medRange * 1.5, bridgeMid * 0.0012)
      : Math.max(medRange * 2.8, bridgeMid * 0.001);
    if (downExcursion <= minSpikeThreshold) continue;

    const netDirectionalMove = Math.abs(nextBar.close - prevBar.close);
    if (netDirectionalMove > downExcursion * 0.45) continue;

    const floorLow = neighborLowFloor - medRange * (isClassicHourlyRolloverWick ? 0.35 : 0.45);
    const clampedLow = Math.max(bar.low, floorLow);
    const clampedOpen = bar.open < floorLow ? Math.max(bar.open, bridgeRefLow - medRange * 0.25) : bar.open;
    const clampedClose = bar.close < floorLow ? Math.max(bar.close, bridgeRefLow - medRange * 0.25) : bar.close;
    bar.open = clampedOpen;
    bar.close = clampedClose;
    bar.low = Math.min(clampedLow, clampedOpen, clampedClose);
    bar.high = Math.max(bar.high, clampedOpen, clampedClose);
  }
  return out;
}

function sanitizeForexCloudCandles(candles: CloudOhlcCandle[], timeframe: string): CloudOhlcCandle[] {
  if (timeframe === '1W' || timeframe === '1w' || timeframe === '1M' || timeframe === '12M') {
    return candles;
  }
  const isDaily = timeframe === '1D' || timeframe === '1d';
  if (!isDaily) {
    const tfMs = cloudTfToMs(timeframe);
    const filtered = candles.filter((c) => !isForexSubDailyBarWeekendClosed(c, tfMs));
    return tfMs > 0 && tfMs <= 4 * 3_600_000
      ? repairForexCloudRolloverSpikes(filtered, tfMs)
      : filtered;
  }
  const byDay = new Map<number, CloudOhlcCandle>();
  const sundays: CloudOhlcCandle[] = [];
  for (const bar of candles) {
    // Dukascopy 1DAY bars open at 21:00/22:00 UTC (previous calendar evening) or 00:00 UTC.
    // Snap 21:00/22:00 NY-rollover timestamps cleanly to their trading date via NY rollover rule.
    const dayMs = getMobileForexNyTradingDateMs(bar.openTimeMs);
    const dow = new Date(dayMs).getUTCDay();
    if (dow === 6) continue;
    if (isForexHolidayClosedUtc(dayMs + 12 * 3_600_000)) continue;
    if (dow === 0) {
      sundays.push({ ...bar, openTimeMs: dayMs });
      continue;
    }
    const existing = byDay.get(dayMs);
    if (!existing) {
      byDay.set(dayMs, { ...bar, openTimeMs: dayMs });
    } else {
      existing.high = Math.max(existing.high, bar.high);
      existing.low = Math.min(existing.low, bar.low);
      existing.close = bar.close;
      existing.volume += bar.volume;
    }
  }
  for (const sun of sundays) {
    const isFlatZeroVol =
      sun.open === sun.high &&
      sun.high === sun.low &&
      sun.low === sun.close &&
      (!Number.isFinite(sun.volume) || sun.volume <= 0);
    if (isFlatZeroVol) continue;
    const monMs = sun.openTimeMs + 86_400_000;
    const mon = byDay.get(monMs);
    if (mon) {
      mon.open = sun.open;
      mon.high = Math.max(mon.high, sun.high);
      mon.low = Math.min(mon.low, sun.low);
      mon.volume += sun.volume;
    } else {
      byDay.set(monMs, { ...sun, openTimeMs: monMs, isComplete: false });
    }
  }
  return Array.from(byDay.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

/**
 * Eliminates artificial intra-session candle-to-candle open gaps caused by thin-book trades
 * (CoinDCX INR), daily NY 17:00 Bid-spread widening (Dukascopy FX/Gold), and Yahoo intraday
 * micro-gaps — while STRICTLY preserving genuine market-closed session gaps (NSE overnight/daily
 * gaps, Forex Friday->Monday weekend gaps, and shock moves above threshold).
 */
function normalizeCloudCandleContinuity(
  candles: CloudOhlcCandle[],
  tf: string,
  kind: 'CRYPTO_UTC' | 'FOREX_NY' | 'NSE_IST',
): CloudOhlcCandle[] {
  if (candles.length < 2) return candles;
  const norm = tf.trim();
  const tfMs = cloudTfToMs(norm);
  const isMonthlyOrYearly = norm === '1M' || norm === '12M';
  const out: CloudOhlcCandle[] = [{ ...candles[0] }];

  for (let i = 1; i < candles.length; i += 1) {
    const prev = out[out.length - 1];
    const cur = { ...candles[i] };
    const diffMs = cur.openTimeMs - prev.openTimeMs;
    const prevClose = prev.close;

    if (prevClose > 0 && cur.open > 0 && cur.open !== prevClose && diffMs > 0) {
      const gapRatio = Math.abs(cur.open - prevClose) / prevClose;
      let shouldChain = false;

      if (kind === 'CRYPTO_UTC') {
        const maxContigMs = isMonthlyOrYearly ? 375 * 86_400_000 : tfMs * 1.5;
        shouldChain = diffMs <= maxContigMs && gapRatio <= 0.025;
      } else if (kind === 'FOREX_NY') {
        if (tfMs < 86_400_000) {
          // Intra-week continuous bars (including 1h daily Gold/Oil maintenance break & NY rollover);
          // strictly skips ~48h Fri->Sun weekend gaps!
          const maxIntraWeekMs = Math.max(tfMs * 1.5, 4 * 3_600_000);
          shouldChain = diffMs <= maxIntraWeekMs && gapRatio <= 0.006;
        } else if (norm === '1D' || norm === '1d') {
          // Mon->Tue->Wed->Thu->Fri daily rollover (~24h); strictly preserves Fri->Mon (72h) weekend gaps!
          shouldChain = diffMs <= 36 * 3_600_000 && gapRatio <= 0.006;
        }
      } else if (kind === 'NSE_IST') {
        // Only same-IST-day contiguous intraday bars; strictly preserves ALL overnight & daily/weekly gaps!
        if (tfMs < 86_400_000 && diffMs <= tfMs * 1.5) {
          const prevDay = Math.floor((prev.openTimeMs + IST_OFFSET_MS) / 86_400_000);
          const curDay = Math.floor((cur.openTimeMs + IST_OFFSET_MS) / 86_400_000);
          shouldChain = prevDay === curDay && gapRatio <= 0.008;
        }
      }

      if (shouldChain) {
        cur.open = prevClose;
        cur.high = Math.max(cur.high, prevClose, cur.close);
        cur.low = Math.min(cur.low, prevClose, cur.close);
      }
    }

    out.push(cur);
  }
  return out;
}

const OKX_INTERVAL_MAP: Record<string, string> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1H',
  '2h': '2H',
  '4h': '4H',
  '6h': '6H',
  '8h': '4H',
  '12h': '12H',
  '1D': '1D',
  '1d': '1D',
  '1W': '1W',
  '1w': '1W',
  '1M': '1M',
};

const BYBIT_INTERVAL_MAP: Record<string, string> = {
  '1m': '1',
  '3m': '3',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '2h': '120',
  '4h': '240',
  '6h': '360',
  '8h': '240',
  '12h': '720',
  '1D': 'D',
  '1d': 'D',
  '1W': 'W',
  '1w': 'W',
  '1M': 'M',
};

const KUCOIN_INTERVAL_MAP: Record<string, { type: string; tfMs: number }> = {
  '1m': { type: '1min', tfMs: 60_000 },
  '3m': { type: '3min', tfMs: 180_000 },
  '5m': { type: '5min', tfMs: 300_000 },
  '15m': { type: '15min', tfMs: 900_000 },
  '30m': { type: '30min', tfMs: 1_800_000 },
  '1h': { type: '1hour', tfMs: 3_600_000 },
  '2h': { type: '2hour', tfMs: 7_200_000 },
  '4h': { type: '4hour', tfMs: 14_400_000 },
  '6h': { type: '6hour', tfMs: 21_600_000 },
  '8h': { type: '8hour', tfMs: 28_800_000 },
  '12h': { type: '12hour', tfMs: 43_200_000 },
  '1D': { type: '1day', tfMs: 86_400_000 },
  '1d': { type: '1day', tfMs: 86_400_000 },
  '1W': { type: '1week', tfMs: 604_800_000 },
  '1w': { type: '1week', tfMs: 604_800_000 },
  '1M': { type: '1month', tfMs: 2_592_000_000 },
};

const COINDCX_SPOT_TF_MAP: Record<string, { iv: string; aggregateMs?: number }> = {
  '1m': { iv: '1m' },
  '3m': { iv: '1m', aggregateMs: 180_000 },
  '5m': { iv: '1m', aggregateMs: 300_000 },
  '15m': { iv: '15m' },
  '30m': { iv: '15m', aggregateMs: 1_800_000 },
  '1h': { iv: '1h' },
  '2h': { iv: '1h', aggregateMs: 7_200_000 },
  '4h': { iv: '1h', aggregateMs: 14_400_000 },
  '6h': { iv: '1h', aggregateMs: 21_600_000 },
  '8h': { iv: '1h', aggregateMs: 28_800_000 },
  '12h': { iv: '1h', aggregateMs: 43_200_000 },
  '1D': { iv: '1d' },
  '1d': { iv: '1d' },
  '1W': { iv: '1d', aggregateMs: 604_800_000 },
  '1w': { iv: '1d', aggregateMs: 604_800_000 },
  '1M': { iv: '1d', aggregateMs: 2_592_000_000 },
};

const COINDCX_FUTURES_TF_MAP: Record<string, { res: string; tfMs: number; aggregateMs?: number }> = {
  '1m': { res: '1', tfMs: 60_000 },
  '3m': { res: '1', tfMs: 60_000, aggregateMs: 180_000 },
  '5m': { res: '5', tfMs: 300_000 },
  '15m': { res: '15', tfMs: 900_000 },
  '30m': { res: '30', tfMs: 1_800_000 },
  '1h': { res: '60', tfMs: 3_600_000 },
  '2h': { res: '60', tfMs: 3_600_000, aggregateMs: 7_200_000 },
  '4h': { res: '240', tfMs: 14_400_000 },
  '6h': { res: '60', tfMs: 3_600_000, aggregateMs: 21_600_000 },
  '8h': { res: '480', tfMs: 28_800_000 },
  '12h': { res: '240', tfMs: 14_400_000, aggregateMs: 43_200_000 },
  '1D': { res: '1D', tfMs: 86_400_000 },
  '1d': { res: '1D', tfMs: 86_400_000 },
  '1W': { res: '1w', tfMs: 604_800_000 },
  '1w': { res: '1w', tfMs: 604_800_000 },
  '1M': { res: '1M', tfMs: 2_592_000_000 },
};

function toCoinDcxPair(symbol: string, explicitPair?: string): string {
  const cleanExplicit = String(explicitPair || '').trim().toUpperCase();
  if (/^[A-Z]{1,3}-[A-Z0-9]+_[A-Z0-9]+$/.test(cleanExplicit)) return cleanExplicit;
  const clean = symbol.trim().toUpperCase();
  if (/^[A-Z]{1,3}-[A-Z0-9]+_[A-Z0-9]+$/.test(clean)) return clean;
  if (clean.endsWith('USDT') && clean.length > 4) return `B-${clean.slice(0, -4)}_USDT`;
  if (clean.endsWith('INR') && clean.length > 3) return `I-${clean.slice(0, -3)}_INR`;
  if (clean.endsWith('USDC') && clean.length > 4) return `B-${clean.slice(0, -4)}_USDC`;
  if (clean.endsWith('BTC') && clean.length > 3) return `B-${clean.slice(0, -3)}_BTC`;
  return `B-${clean}`;
}

function toOkxInstId(symbol: string, isFutures: boolean): string {
  const clean = symbol.replace(/^B-/, '').replace(/_/g, '');
  const base = clean.endsWith('USDT') ? `${clean.slice(0, -4)}-USDT` : clean;
  return isFutures ? `${base}-SWAP` : base;
}

async function fetchBybitCandles(
  symbol: string,
  tf: string,
  limit: number,
  isFutures: boolean,
  fetchFn: FetchLike,
  endTimeMs?: number,
): Promise<CloudOhlcCandle[]> {
  const iv = BYBIT_INTERVAL_MAP[tf] ?? '60';
  const cleanSym = symbol.replace(/^B-/, '').replace(/_/g, '');
  const category = isFutures ? 'linear' : 'spot';
  const endQ = endTimeMs && Number.isFinite(endTimeMs) ? `&end=${Math.floor(endTimeMs)}` : '';
  const reqLimit = tf === '8h' ? Math.min(1_000, limit * 2) : Math.min(1_000, limit);
  const url = `https://api.bybit.com/v5/market/kline?category=${category}&symbol=${encodeURIComponent(cleanSym)}&interval=${iv}&limit=${reqLimit}${endQ}`;
  const res = await fetchWithTimeout(fetchFn, url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Bybit HTTP ${res.status}`);
  const payload = (await res.json()) as { retCode?: number; result?: { list?: string[][] } };
  const list = payload?.result?.list;
  if (!Array.isArray(list)) return [];
  const capMs = endTimeMs && Number.isFinite(endTimeMs) ? Math.floor(endTimeMs) : null;
  const parsed = list
    .filter((r) => Array.isArray(r) && r.length >= 6)
    .map((r) => ({
      openTimeMs: Number(r[0]),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[5] ?? 0),
      isComplete: true,
    }))
    .filter(
      (c) =>
        Number.isFinite(c.openTimeMs) &&
        Number.isFinite(c.close) &&
        c.close > 0 &&
        (capMs === null || c.openTimeMs <= capMs),
    )
    .sort((a, b) => a.openTimeMs - b.openTimeMs);
  return tf === '8h' ? aggregateCloudCandles(parsed, 28_800_000, Date.now()).slice(-limit) : parsed;
}

async function fetchKuCoinCandles(
  symbol: string,
  tf: string,
  limit: number,
  fetchFn: FetchLike,
  endTimeMs?: number,
): Promise<CloudOhlcCandle[]> {
  const plan = KUCOIN_INTERVAL_MAP[tf] ?? KUCOIN_INTERVAL_MAP['1h'];
  const cleanSym = symbol.replace(/^B-/, '').replace(/_/g, '');
  const pair = cleanSym.endsWith('USDT') ? `${cleanSym.slice(0, -4)}-USDT` : cleanSym;
  const endSec = Math.floor((endTimeMs && Number.isFinite(endTimeMs) ? endTimeMs : Date.now()) / 1000);
  const startSec = Math.max(0, endSec - Math.floor((plan.tfMs * Math.min(1_200, limit)) / 1000));
  const url = `https://api.kucoin.com/api/v1/market/candles?type=${plan.type}&symbol=${encodeURIComponent(pair)}&startAt=${startSec}&endAt=${endSec}`;
  const res = await fetchWithTimeout(fetchFn, url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`KuCoin HTTP ${res.status}`);
  const payload = (await res.json()) as { data?: string[][] };
  if (!Array.isArray(payload?.data)) return [];
  const capMs = endTimeMs && Number.isFinite(endTimeMs) ? Math.floor(endTimeMs) : null;
  // KuCoin row format: [timeSec, open, close, high, low, volume, turnover]
  return payload.data
    .filter((r) => Array.isArray(r) && r.length >= 6)
    .map((r) => ({
      openTimeMs: Number(r[0]) * 1000,
      open: Number(r[1]),
      close: Number(r[2]),
      high: Number(r[3]),
      low: Number(r[4]),
      volume: Number(r[5] ?? 0),
      isComplete: true,
    }))
    .filter(
      (c) =>
        Number.isFinite(c.openTimeMs) &&
        Number.isFinite(c.close) &&
        c.close > 0 &&
        (capMs === null || c.openTimeMs <= capMs),
    )
    .sort((a, b) => a.openTimeMs - b.openTimeMs)
    .slice(-limit);
}

async function fetchCoinDcxCandles(
  symbol: string,
  tf: string,
  limit: number,
  fetchFn: FetchLike,
  endTimeMs?: number,
  explicitPair?: string,
  alignMode: 'default' | 'mobile' = 'default',
): Promise<CloudOhlcCandle[]> {
  const plan = COINDCX_SPOT_TF_MAP[tf] ?? { iv: '1h' };
  const pair = toCoinDcxPair(symbol, explicitPair);
  const rawLimit = plan.aggregateMs ? Math.min(1_000, limit * 5) : Math.min(1_000, limit);
  const endQ = endTimeMs && Number.isFinite(endTimeMs) ? `&endTime=${Math.floor(endTimeMs)}` : '';
  const url = `https://public.coindcx.com/market_data/candles?pair=${encodeURIComponent(pair)}&interval=${plan.iv}&limit=${rawLimit}${endQ}`;
  const res = await fetchWithTimeout(fetchFn, url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`CoinDCX HTTP ${res.status}`);
  const rows = (await res.json()) as Array<{
    time?: number;
    open?: number | string;
    high?: number | string;
    low?: number | string;
    close?: number | string;
    volume?: number | string;
  }>;
  if (!Array.isArray(rows)) return [];
  const capMs = endTimeMs && Number.isFinite(endTimeMs) ? Math.floor(endTimeMs) : null;
  const nowMs = Date.now();
  const parsed = rows
    .map((r) => ({
      openTimeMs: Number(r.time),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      volume: Number(r.volume ?? 0),
      isComplete: true,
    }))
    .filter(
      (c) =>
        Number.isFinite(c.openTimeMs) &&
        Number.isFinite(c.close) &&
        c.close > 0 &&
        (capMs === null || c.openTimeMs <= capMs),
    )
    .sort((a, b) => a.openTimeMs - b.openTimeMs);
  if (alignMode === 'mobile') {
    const aligned = aggregateCloudCandlesAligned(parsed, tf, 'CRYPTO_UTC', nowMs);
    return aligned.slice(-limit);
  }
  const finalBars = plan.aggregateMs ? aggregateCloudCandles(parsed, plan.aggregateMs, nowMs) : parsed;
  return finalBars.slice(-limit);
}

async function fetchCoinDcxFuturesCandles(
  symbol: string,
  tf: string,
  limit: number,
  fetchFn: FetchLike,
  endTimeMs?: number,
  explicitPair?: string,
  alignMode: 'default' | 'mobile' = 'default',
): Promise<CloudOhlcCandle[]> {
  const plan = COINDCX_FUTURES_TF_MAP[tf] ?? COINDCX_FUTURES_TF_MAP['1h'];
  const pair = toCoinDcxPair(symbol, explicitPair);
  const endMs = endTimeMs && Number.isFinite(endTimeMs) ? Math.floor(endTimeMs) : Date.now();
  const rawBars = plan.aggregateMs ? Math.min(1_000, Math.ceil(limit * (plan.aggregateMs / plan.tfMs))) : Math.min(1_000, limit);
  const fromSec = Math.max(0, Math.floor((endMs - plan.tfMs * Math.max(rawBars, 20)) / 1000));
  const toSec = Math.floor(endMs / 1000);
  const url = `https://public.coindcx.com/market_data/candlesticks?pair=${encodeURIComponent(pair)}&from=${fromSec}&to=${toSec}&resolution=${encodeURIComponent(plan.res)}&pcode=f`;
  const res = await fetchWithTimeout(fetchFn, url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`CoinDCX Futures HTTP ${res.status}`);
  const payload = (await res.json()) as {
    data?: Array<{ time?: number; open?: number | string; high?: number | string; low?: number | string; close?: number | string; volume?: number | string }>;
  };
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const parsed = rows
    .map((r) => {
      const ts = Number(r.time);
      const openTimeMs = ts < 1e12 ? ts * 1000 : ts;
      return {
        openTimeMs,
        open: Number(r.open),
        high: Number(r.high),
        low: Number(r.low),
        close: Number(r.close),
        volume: Number(r.volume ?? 0),
        isComplete: openTimeMs + plan.tfMs <= Date.now(),
      };
    })
    .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0 && c.openTimeMs <= endMs)
    .sort((a, b) => a.openTimeMs - b.openTimeMs);
  if (alignMode === 'mobile') {
    return aggregateCloudCandlesAligned(parsed, tf, 'CRYPTO_UTC', Date.now()).slice(-limit);
  }
  const finalBars = plan.aggregateMs ? aggregateCloudCandles(parsed, plan.aggregateMs, Date.now()) : parsed;
  return finalBars.slice(-limit);
}

async function fetchOkxCandles(
  symbol: string,
  tf: string,
  limit: number,
  isFutures: boolean,
  fetchFn: FetchLike,
  endTimeMs?: number,
): Promise<CloudOhlcCandle[]> {
  const bar = OKX_INTERVAL_MAP[tf] ?? '1H';
  const instId = toOkxInstId(symbol, isFutures);
  const hasEnd = Boolean(endTimeMs && Number.isFinite(endTimeMs));
  const endpoint = hasEnd
    ? 'https://www.okx.com/api/v5/market/history-candles'
    : 'https://www.okx.com/api/v5/market/candles';
  const afterQ = hasEnd ? `&after=${Math.floor(endTimeMs!)}` : '';
  const reqLimit = tf === '8h' ? Math.min(300, limit * 2) : Math.min(300, limit);
  const url = `${endpoint}?instId=${encodeURIComponent(instId)}&bar=${encodeURIComponent(bar)}&limit=${reqLimit}${afterQ}`;
  const res = await fetchWithTimeout(fetchFn, url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`OKX HTTP ${res.status}`);
  const payload = (await res.json()) as { data?: string[][] };
  if (!Array.isArray(payload?.data)) return [];
  const capMs = hasEnd ? Math.floor(endTimeMs!) : null;
  const parsed = payload.data
    .filter((r) => Array.isArray(r) && r.length >= 6)
    .map((r) => ({
      openTimeMs: Number(r[0]),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[5] ?? 0),
      isComplete: r[8] !== '0',
    }))
    .filter(
      (c) =>
        Number.isFinite(c.openTimeMs) &&
        Number.isFinite(c.close) &&
        c.close > 0 &&
        (capMs === null || c.openTimeMs < capMs),
    )
    .sort((a, b) => a.openTimeMs - b.openTimeMs);
  return tf === '8h' ? aggregateCloudCandles(parsed, 28_800_000, Date.now()).slice(-limit) : parsed;
}

const YAHOO_NSE_SYMBOL_MAP: Readonly<Record<string, string>> = {
  NIFTY: '^NSEI',
  NIFTY50: '^NSEI',
  'NIFTY 50': '^NSEI',
  BANKNIFTY: '^NSEBANK',
  NIFTYBANK: '^NSEBANK',
  'NIFTY BANK': '^NSEBANK',
  INDIAVIX: '^INDIAVIX',
  'INDIA VIX': '^INDIAVIX',
  FINNIFTY: 'NIFTY_FIN_SERVICE.NS',
  'NIFTY FINANCIAL SERVICES': 'NIFTY_FIN_SERVICE.NS',
  MIDCPNIFTY: 'NIFTY_MID_SELECT.NS',
  'NIFTY MIDCAP SELECT': 'NIFTY_MID_SELECT.NS',
  NIFTYNXT50: '^NSMIDCP',
  'NIFTY NEXT 50': '^NSMIDCP',
  'NIFTY IT': '^CNXIT',
  'NIFTY AUTO': '^CNXAUTO',
  'NIFTY PHARMA': '^CNXPHARMA',
  'NIFTY FMCG': '^CNXFMCG',
  'NIFTY METAL': '^CNXMETAL',
  'NIFTY REALTY': '^CNXREALTY',
  'NIFTY ENERGY': '^CNXENERGY',
  'NIFTY PSU BANK': '^CNXPSUBANK',
  'NIFTY MEDIA': '^CNXMEDIA',
  'NIFTY INFRASTRUCTURE': '^CNXINFRA',
  'NIFTY OIL & GAS': 'NIFTY_OIL_AND_GAS.NS',
  SENSEX: '^BSESN',
};

export function resolveYahooNseSymbol(rawSymbol: string): string {
  const clean = String(rawSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/^(?:FYERS|NSE|BSE):(?:INDEX|STOCK|EQUITY|SPOT):/i, '')
    .replace(/^(?:FYERS|NSE|BSE):/i, '')
    .replace(/-(?:EQ|INDEX)$/i, '');
  if (!clean) return '^NSEI';
  if (clean.startsWith('^') || clean.endsWith('.NS') || clean.endsWith('.BO')) return clean;
  if (YAHOO_NSE_SYMBOL_MAP[clean]) return YAHOO_NSE_SYMBOL_MAP[clean];
  const compact = clean.replace(/\s+/g, '');
  if (YAHOO_NSE_SYMBOL_MAP[compact]) return YAHOO_NSE_SYMBOL_MAP[compact];
  return `${compact}.NS`;
}

export interface YahooChartResultRaw {
  meta: {
    regularMarketPrice?: number;
    previousClose?: number;
    chartPreviousClose?: number;
    regularMarketDayHigh?: number;
    regularMarketDayLow?: number;
    regularMarketVolume?: number;
    fiftyTwoWeekHigh?: number;
    fiftyTwoWeekLow?: number;
    regularMarketTime?: number;
  };
  timestamp: number[];
  open: Array<number | null>;
  high: Array<number | null>;
  low: Array<number | null>;
  close: Array<number | null>;
  volume: Array<number | null>;
}

export async function fetchYahooChartRaw(
  yahooSymbol: string,
  interval: string,
  range: string,
  fetchFn: FetchLike,
  period1Sec?: number,
  period2Sec?: number,
): Promise<YahooChartResultRaw | null> {
  const qs = new URLSearchParams({ interval });
  if (typeof period1Sec === 'number' && typeof period2Sec === 'number' && period2Sec > period1Sec) {
    qs.set('period1', String(Math.floor(period1Sec)));
    qs.set('period2', String(Math.floor(period2Sec)));
  } else {
    qs.set('range', range);
  }
  const encodedSym = encodeURIComponent(yahooSymbol);
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodedSym}?${qs.toString()}`;
      const res = await fetchWithTimeout(fetchFn, url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        chart?: {
          result?: Array<{
            meta?: YahooChartResultRaw['meta'];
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
        };
      };
      const item = json?.chart?.result?.[0];
      if (!item?.meta) continue;
      const q = item.indicators?.quote?.[0];
      return {
        meta: item.meta,
        timestamp: Array.isArray(item.timestamp) ? item.timestamp : [],
        open: Array.isArray(q?.open) ? q!.open : [],
        high: Array.isArray(q?.high) ? q!.high : [],
        low: Array.isArray(q?.low) ? q!.low : [],
        close: Array.isArray(q?.close) ? q!.close : [],
        volume: Array.isArray(q?.volume) ? q!.volume : [],
      };
    } catch {
      // Try next Yahoo host
    }
  }
  return null;
}

const YAHOO_TF_MAP: Record<string, { interval: string; range: string; tfMs: number; aggregateMs?: number }> = {
  '1m': { interval: '1m', range: '5d', tfMs: 60_000 },
  '3m': { interval: '1m', range: '5d', tfMs: 60_000, aggregateMs: 180_000 },
  '5m': { interval: '5m', range: '1mo', tfMs: 300_000 },
  '15m': { interval: '15m', range: '1mo', tfMs: 900_000 },
  '30m': { interval: '30m', range: '1mo', tfMs: 1_800_000 },
  '1h': { interval: '60m', range: '6mo', tfMs: 3_600_000 },
  '2h': { interval: '60m', range: '6mo', tfMs: 3_600_000, aggregateMs: 7_200_000 },
  '4h': { interval: '60m', range: '1y', tfMs: 3_600_000, aggregateMs: 14_400_000 },
  '6h': { interval: '60m', range: '1y', tfMs: 3_600_000, aggregateMs: 21_600_000 },
  '8h': { interval: '60m', range: '1y', tfMs: 3_600_000, aggregateMs: 28_800_000 },
  '12h': { interval: '60m', range: '1y', tfMs: 3_600_000, aggregateMs: 43_200_000 },
  '1D': { interval: '1d', range: '5y', tfMs: 86_400_000 },
  '1d': { interval: '1d', range: '5y', tfMs: 86_400_000 },
  '1W': { interval: '1wk', range: '10y', tfMs: 604_800_000 },
  '1w': { interval: '1wk', range: '10y', tfMs: 604_800_000 },
  '1M': { interval: '1mo', range: 'max', tfMs: 2_592_000_000 },
};

const DERIBIT_TV_RES_MAP: Record<string, { res: string; tfMs: number }> = {
  '1m': { res: '1', tfMs: 60_000 },
  '3m': { res: '3', tfMs: 180_000 },
  '5m': { res: '5', tfMs: 300_000 },
  '15m': { res: '15', tfMs: 900_000 },
  '30m': { res: '30', tfMs: 1_800_000 },
  '1h': { res: '60', tfMs: 3_600_000 },
  '2h': { res: '120', tfMs: 7_200_000 },
  '4h': { res: '240', tfMs: 14_400_000 },
  '1D': { res: '1D', tfMs: 86_400_000 },
};

export async function fetchCloudCandles(
  params: {
    provider: string;
    symbol: string;
    timeframe: string;
    limit: number;
    endTimeMs?: number;
    pair?: string;
    alignMode?: 'default' | 'mobile';
    skipQuoteOverlay?: boolean;
  },
  fetchFn: FetchLike = (input, init) => fetch(input, init),
  env?: WorkerEnv,
): Promise<CloudOhlcCandle[]> {
  const provider = params.provider.trim().toUpperCase();
  const alignMode: 'default' | 'mobile' = params.alignMode === 'mobile' ? 'mobile' : 'default';
  const isNseLike = provider === 'FYERS' || provider === 'NSE';
  const symbol = isNseLike
    ? params.symbol.trim().toUpperCase().replace(/[^A-Z0-9 :._^&-]/g, '')
    : params.symbol.trim().toUpperCase().replace(/[^A-Z0-9._/-]/g, '');
  const explicitPair = params.pair ? params.pair.trim().toUpperCase().replace(/[^A-Z0-9._/-]/g, '') : undefined;
  const tf = params.timeframe.trim() || '1h';
  const limit = Math.max(10, Math.min(1_000, Math.floor(params.limit || 300)));
  const endTimeMs =
    typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0
      ? Math.floor(params.endTimeMs)
      : undefined;

  // 12M (Yearly) candle synthesis from native 1M monthly candles across EVERY market provider
  if (tf === '12M') {
    const monthly = await fetchCloudCandles(
      { ...params, timeframe: '1M', limit: Math.min(1_000, Math.max(limit * 12, 240)) },
      fetchFn,
      env,
    );
    return aggregateYearlyCandles(monthly, Date.now()).slice(-limit);
  }

  // Custom timeframe synthesis (e.g. 2m, 7m, 10m, 45m, 3h, 5h, 2D, 2W) from coarsest clean base interval
  const customPlan = resolveCloudBaseTfPlan(tf);
  if (customPlan.needsResample) {
    const baseLimit = Math.min(1_000, Math.max(limit, Math.ceil(limit * customPlan.multiplier) + customPlan.multiplier));
    const baseBars = await fetchCloudCandles(
      { ...params, timeframe: customPlan.baseTf, limit: baseLimit },
      fetchFn,
      env,
    );
    const kind: 'CRYPTO_UTC' | 'FOREX_NY' | 'NSE_IST' = isNseLike
      ? 'NSE_IST'
      : provider === 'EXNESS_API' || provider === 'FOREX'
        ? FOREX_CATALOG_BY_SYMBOL.get(symbol)?.binanceSpotSymbol
          ? 'CRYPTO_UTC'
          : 'FOREX_NY'
        : 'CRYPTO_UTC';
    const aggregated = aggregateCloudCandlesAligned(baseBars, tf, kind, Date.now(), {
      sourceBarMs: cloudTfToMs(customPlan.baseTf),
    });
    return normalizeCloudCandleContinuity(aggregated, tf, kind).slice(-limit);
  }

  if (isNseLike) {
    // Priority 1: Centralized auto-refreshing FYERS API v3 Hub (real exchange OHLC for NSE Indices, Equities, Futures & Options!)
    if (env) {
      try {
        const fyersBars = await fetchFyersCentralCandles(
          env,
          { symbol, timeframe: tf, limit, endTimeMs },
          fetchFn,
        );
        if (fyersBars && fyersBars.length > 0) {
          const nowMs = Date.now();
          const needsAlign =
            alignMode === 'mobile' ||
            tf === '6h' ||
            tf === '8h' ||
            tf === '12h' ||
            tf === '1W' ||
            tf === '1w' ||
            tf === '1M' ||
            cloudTfToMs(tf) < 86_400_000;
          const alignedFyers = needsAlign
            ? aggregateCloudCandlesAligned(fyersBars, tf, 'NSE_IST', nowMs)
            : fyersBars;
          return normalizeCloudCandleContinuity(alignedFyers, tf, 'NSE_IST').slice(-limit);
        }
      } catch {
        // Gracefully fall back to Yahoo NSE below
      }
    }

    const yahooSym = resolveYahooNseSymbol(symbol);
    const plan = YAHOO_TF_MAP[tf] ?? YAHOO_TF_MAP['1h'];
    const endSec = endTimeMs ? Math.floor(endTimeMs / 1000) : undefined;
    const rawSpanSec = Math.ceil(((plan.aggregateMs ?? plan.tfMs) * Math.max(limit, 80) * 1.8) / 1000);
    const startSec = endSec ? Math.max(0, endSec - rawSpanSec) : undefined;
    const raw = await fetchYahooChartRaw(yahooSym, plan.interval, plan.range, fetchFn, startSec, endSec);
    if (!raw) throw new Error(`Yahoo NSE OHLC unavailable for ${yahooSym}`);
    const nowMs = Date.now();
    const bars: CloudOhlcCandle[] = [];
    for (let i = 0; i < raw.timestamp.length; i += 1) {
      const tsSec = raw.timestamp[i];
      const o = raw.open[i];
      const h = raw.high[i];
      const l = raw.low[i];
      const c = raw.close[i];
      const v = raw.volume[i];
      if (
        typeof tsSec !== 'number' ||
        typeof o !== 'number' ||
        typeof h !== 'number' ||
        typeof l !== 'number' ||
        typeof c !== 'number' ||
        !Number.isFinite(c) ||
        c <= 0
      ) {
        continue;
      }
      const openTimeMs = tsSec * 1000;
      if (endTimeMs && openTimeMs > endTimeMs) continue;
      bars.push({
        openTimeMs,
        open: o,
        high: h,
        low: l,
        close: c,
        volume: typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0,
        isComplete: openTimeMs + plan.tfMs <= nowMs,
      });
    }
    bars.sort((a, b) => a.openTimeMs - b.openTimeMs);
    // Drop synthetic flat zero-volume 15:30 IST (10:00 UTC) Yahoo closing print stubs on intraday charts
    // so NSE charts never show an artificial post-close gap candle after 15:25/15:15.
    const isIntradayNse = plan.tfMs < 86_400_000 && (!plan.aggregateMs || plan.aggregateMs < 86_400_000);
    const cleanedNseBars = isIntradayNse
      ? bars.filter((bar, idx) => {
          const ist = new Date(bar.openTimeMs + IST_OFFSET_MS);
          const istMins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
          const isPostCloseStub =
            istMins >= 15 * 60 + 30 &&
            bar.open === bar.high &&
            bar.high === bar.low &&
            bar.low === bar.close &&
            bar.volume <= 0;
          if (!isPostCloseStub) return true;
          const prev = idx > 0 ? bars[idx - 1] : null;
          if (!prev) return true;
          return Math.floor((prev.openTimeMs + IST_OFFSET_MS) / 86_400_000) !== Math.floor((bar.openTimeMs + IST_OFFSET_MS) / 86_400_000);
        })
      : bars;
    // Always align NSE intraday multi-hour & session bars to 09:15 IST across BOTH Mobile and Web
    const alignedNse =
      alignMode === 'mobile' || Boolean(plan.aggregateMs) || isIntradayNse
        ? aggregateCloudCandlesAligned(cleanedNseBars, tf, 'NSE_IST', nowMs)
        : cleanedNseBars;
    return normalizeCloudCandleContinuity(alignedNse, tf, 'NSE_IST').slice(-limit);
  }

  if (provider === 'DERIBIT') {
    const plan = DERIBIT_TV_RES_MAP[tf] ?? DERIBIT_TV_RES_MAP['5m'];
    const endMs = endTimeMs ?? Date.now();
    const startMs = Math.max(0, endMs - plan.tfMs * Math.min(200, limit));
    const url = `https://www.deribit.com/api/v2/public/get_tradingview_chart_data?instrument_name=${encodeURIComponent(
      symbol,
    )}&start_timestamp=${Math.floor(startMs)}&end_timestamp=${Math.floor(endMs)}&resolution=${encodeURIComponent(
      plan.res,
    )}`;
    const res = await fetchWithTimeout(fetchFn, url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Deribit TV HTTP ${res.status}`);
    const payload = (await res.json()) as {
      result?: {
        ticks?: number[];
        open?: number[];
        high?: number[];
        low?: number[];
        close?: number[];
        volume?: number[];
      };
    };
    const r = payload?.result;
    if (!r || !Array.isArray(r.ticks)) return [];
    const nowMs = Date.now();
    const bars: CloudOhlcCandle[] = [];
    for (let i = 0; i < r.ticks.length; i += 1) {
      const openTimeMs = Number(r.ticks[i]);
      const close = Number(r.close?.[i] ?? 0);
      if (!Number.isFinite(openTimeMs) || !Number.isFinite(close) || close <= 0) continue;
      bars.push({
        openTimeMs,
        open: Number(r.open?.[i] ?? close),
        high: Number(r.high?.[i] ?? close),
        low: Number(r.low?.[i] ?? close),
        close,
        volume: Number(r.volume?.[i] ?? 0),
        isComplete: openTimeMs + plan.tfMs <= nowMs,
      });
    }
    return bars.sort((a, b) => a.openTimeMs - b.openTimeMs).slice(-limit);
  }

  if (provider === 'BINANCE_SPOT' || provider === 'BINANCE_FUTURES') {
    const iv = BINANCE_INTERVAL_MAP[tf] ?? '1h';
    const endQ = endTimeMs ? `&endTime=${endTimeMs}` : '';
    const urls =
      provider === 'BINANCE_FUTURES'
        ? [`https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${iv}&limit=${limit}${endQ}`]
        : [
            `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${iv}&limit=${limit}${endQ}`,
            `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${iv}&limit=${limit}${endQ}`,
          ];
    let lastErr: Error | null = null;
    for (const url of urls) {
      try {
        const res = await fetchWithTimeout(
          fetchFn,
          url,
          { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' } },
          { timeoutMs: 4_000 },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rows = (await res.json()) as unknown[][];
        if (!Array.isArray(rows)) continue;
        const nowMs = Date.now();
        return normalizeCloudCandleContinuity(
          rows
            .filter((r) => Array.isArray(r) && r.length >= 7)
            .map((r) => {
              const totalVol = Number(r[5]);
              const rawTakerBuy = r.length >= 10 ? Number(r[9]) : NaN;
              const hasRealSplit =
                Number.isFinite(totalVol) &&
                totalVol >= 0 &&
                Number.isFinite(rawTakerBuy) &&
                rawTakerBuy >= 0 &&
                rawTakerBuy <= totalVol * 1.01;
              const buyVol = hasRealSplit ? Math.min(totalVol, rawTakerBuy) : undefined;
              const sellVol = hasRealSplit ? Math.max(0, totalVol - (buyVol ?? 0)) : undefined;
              return {
                openTimeMs: Number(r[0]),
                open: Number(r[1]),
                high: Number(r[2]),
                low: Number(r[3]),
                close: Number(r[4]),
                volume: totalVol,
                ...(hasRealSplit ? { buyVolume: buyVol, sellVolume: sellVol } : {}),
                isComplete: Number(r[6]) <= nowMs,
              };
            })
            .filter((c) => Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0),
          tf,
          'CRYPTO_UTC',
        );
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }
    // Edge-ASN resilient fallback:
    // Strictly separate Futures from Spot so BINANCE_FUTURES NEVER mixes Spot candles with Futures ticks!
    if (provider === 'BINANCE_FUTURES') {
      try {
        const cdxFut = await fetchCoinDcxFuturesCandles(symbol, tf, limit, fetchFn, endTimeMs, undefined, alignMode);
        if (cdxFut.length > 0) {
          return normalizeCloudCandleContinuity(cdxFut, tf, 'CRYPTO_UTC').slice(-limit);
        }
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
      try {
        const bybitFut = await fetchBybitCandles(symbol, tf, limit, true, fetchFn, endTimeMs);
        if (bybitFut.length > 0) {
          const aligned =
            alignMode === 'mobile'
              ? aggregateCloudCandlesAligned(bybitFut, tf, 'CRYPTO_UTC', Date.now())
              : bybitFut;
          return normalizeCloudCandleContinuity(aligned, tf, 'CRYPTO_UTC').slice(-limit);
        }
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
      try {
        const okxFut = await fetchOkxCandles(symbol, tf, limit, true, fetchFn, endTimeMs);
        if (okxFut.length > 0) {
          const aligned =
            alignMode === 'mobile'
              ? aggregateCloudCandlesAligned(okxFut, tf, 'CRYPTO_UTC', Date.now())
              : okxFut;
          return normalizeCloudCandleContinuity(aligned, tf, 'CRYPTO_UTC').slice(-limit);
        }
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
      throw lastErr ?? new Error('Binance Futures OHLC proxy failed');
    }
    // 1. CoinDCX mirrors Binance spot liquidity for latest bars (skip when endTimeMs is set since CoinDCX ignores endTime)
    if (!endTimeMs) {
      try {
        const mirrorBars = await fetchCoinDcxCandles(symbol, tf, limit, fetchFn, undefined, undefined, alignMode);
        if (mirrorBars.length > 0) return normalizeCloudCandleContinuity(mirrorBars, tf, 'CRYPTO_UTC').slice(-limit);
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }
    // 2. KuCoin historical archive (7+ years of Crypto OHLC, Cloudflare-Edge friendly)
    try {
      const kucoinBars = await fetchKuCoinCandles(symbol, tf, limit, fetchFn, endTimeMs);
      if (kucoinBars.length > 0) {
        const aligned =
          alignMode === 'mobile'
            ? aggregateCloudCandlesAligned(kucoinBars, tf, 'CRYPTO_UTC', Date.now())
            : kucoinBars;
        return normalizeCloudCandleContinuity(aligned, tf, 'CRYPTO_UTC').slice(-limit);
      }
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
    // 3. Bybit v5 Spot historical klines
    try {
      const bybitBars = await fetchBybitCandles(symbol, tf, limit, false, fetchFn, endTimeMs);
      if (bybitBars.length > 0) {
        const aligned =
          alignMode === 'mobile'
            ? aggregateCloudCandlesAligned(bybitBars, tf, 'CRYPTO_UTC', Date.now())
            : bybitBars;
        return normalizeCloudCandleContinuity(aligned, tf, 'CRYPTO_UTC').slice(-limit);
      }
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
    // 4. OKX v5 Spot fallback
    try {
      const okxBars = await fetchOkxCandles(symbol, tf, limit, false, fetchFn, endTimeMs);
      if (okxBars.length > 0) {
        const aligned =
          alignMode === 'mobile'
            ? aggregateCloudCandlesAligned(okxBars, tf, 'CRYPTO_UTC', Date.now())
            : okxBars;
        return normalizeCloudCandleContinuity(aligned, tf, 'CRYPTO_UTC').slice(-limit);
      }
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
    throw lastErr ?? new Error('Binance OHLC proxy failed');
  }

  if (provider === 'COINDCX_FUTURES') {
    try {
      const futBars = await fetchCoinDcxFuturesCandles(symbol, tf, limit, fetchFn, endTimeMs, explicitPair, alignMode);
      if (futBars.length > 0) return normalizeCloudCandleContinuity(futBars, tf, 'CRYPTO_UTC').slice(-limit);
    } catch {
      // Fallback to Bybit / OKX linear perpetual
    }
    try {
      const bybitBars = await fetchBybitCandles(symbol, tf, limit, true, fetchFn, endTimeMs);
      if (bybitBars.length > 0) {
        const aligned =
          alignMode === 'mobile'
            ? aggregateCloudCandlesAligned(bybitBars, tf, 'CRYPTO_UTC', Date.now())
            : bybitBars;
        return normalizeCloudCandleContinuity(aligned, tf, 'CRYPTO_UTC').slice(-limit);
      }
    } catch {
      // Fallback to OKX
    }
    const okxFut = await fetchOkxCandles(symbol, tf, limit, true, fetchFn, endTimeMs);
    const alignedOkx =
      alignMode === 'mobile'
        ? aggregateCloudCandlesAligned(okxFut, tf, 'CRYPTO_UTC', Date.now())
        : okxFut;
    return normalizeCloudCandleContinuity(alignedOkx, tf, 'CRYPTO_UTC').slice(-limit);
  }

  if (provider === 'COINDCX_SPOT') {
    const isUsdtPair = symbol.endsWith('USDT') || Boolean(explicitPair?.endsWith('_USDT'));
    if (endTimeMs && isUsdtPair) {
      try {
        const kucoinBars = await fetchKuCoinCandles(symbol, tf, limit, fetchFn, endTimeMs);
        if (kucoinBars.length > 0) {
          const aligned =
            alignMode === 'mobile'
              ? aggregateCloudCandlesAligned(kucoinBars, tf, 'CRYPTO_UTC', Date.now())
              : kucoinBars;
          return normalizeCloudCandleContinuity(aligned, tf, 'CRYPTO_UTC').slice(-limit);
        }
      } catch {
        // Fallback to Bybit / CoinDCX
      }
      try {
        const bybitBars = await fetchBybitCandles(symbol, tf, limit, false, fetchFn, endTimeMs);
        if (bybitBars.length > 0) {
          const aligned =
            alignMode === 'mobile'
              ? aggregateCloudCandlesAligned(bybitBars, tf, 'CRYPTO_UTC', Date.now())
              : bybitBars;
          return normalizeCloudCandleContinuity(aligned, tf, 'CRYPTO_UTC').slice(-limit);
        }
      } catch {
        // Fallback to CoinDCX
      }
    }
    try {
      const spotBars = await fetchCoinDcxCandles(symbol, tf, limit, fetchFn, endTimeMs, explicitPair, alignMode);
      if (spotBars.length > 0) return normalizeCloudCandleContinuity(spotBars, tf, 'CRYPTO_UTC').slice(-limit);
    } catch {
      if (isUsdtPair) {
        try {
          const kc = await fetchKuCoinCandles(symbol, tf, limit, fetchFn, endTimeMs);
          if (kc.length > 0) {
            const aligned =
              alignMode === 'mobile'
                ? aggregateCloudCandlesAligned(kc, tf, 'CRYPTO_UTC', Date.now())
                : kc;
            return normalizeCloudCandleContinuity(aligned, tf, 'CRYPTO_UTC').slice(-limit);
          }
        } catch {
          // try OKX
        }
        const okxSpot = await fetchOkxCandles(symbol, tf, limit, false, fetchFn, endTimeMs);
        const alignedOkx =
          alignMode === 'mobile'
            ? aggregateCloudCandlesAligned(okxSpot, tf, 'CRYPTO_UTC', Date.now())
            : okxSpot;
        return normalizeCloudCandleContinuity(alignedOkx, tf, 'CRYPTO_UTC').slice(-limit);
      }
    }
    return [];
  }

  if (provider === 'EXNESS_API' || provider === 'FOREX') {
    const def = FOREX_CATALOG_BY_SYMBOL.get(symbol);
    // Desktop parity: BTCUSD & ETHUSD route to zero-delay Crypto spot feed (with Dukascopy fallback)
    if (def?.binanceSpotSymbol) {
      try {
        const cryptoBars = await fetchCloudCandles(
          { provider: 'BINANCE_SPOT', symbol: def.binanceSpotSymbol, timeframe: tf, limit, endTimeMs, alignMode },
          fetchFn,
        );
        if (cryptoBars.length > 0) return cryptoBars;
      } catch {
        // Fall through to Dukascopy
      }
    }
    const dukaSym =
      def?.dukascopySymbol ??
      (symbol.length === 6 ? `${symbol.slice(0, 3)}/${symbol.slice(3)}` : symbol);

    const fetchDukascopyRaw = async (
      interval: string,
      tfMs: number,
      reqLimit: number,
      tsEnd?: number,
      offerSide: 'B' | 'A' = 'B',
    ): Promise<CloudOhlcCandle[]> => {
      const qs = new URLSearchParams({
        path: 'chart/json3',
        instrument: dukaSym,
        offer_side: offerSide,
        interval,
        splits: 'true',
        stocks: 'true',
        time_direction: 'P',
        timestamp: String(tsEnd ?? Date.now()),
        limit: String(Math.max(10, Math.min(1_000, reqLimit))),
        jsonp: 'cb',
      });
      const url = `https://freeserv.dukascopy.com/2.0/index.php?${qs.toString()}`;
      const res = await fetchWithTimeout(fetchFn, url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Referer: 'https://freeserv.dukascopy.com/',
        },
      });
      if (!res.ok) throw new Error(`Dukascopy HTTP ${res.status}`);
      const raw = (await res.text()).trim();
      if (!/^(?:[a-zA-Z0-9_]+\(\s*)?\[/.test(raw)) {
        throw new Error('Dukascopy returned non-array response');
      }
      const cleaned = raw.replace(/^[a-zA-Z0-9_]+\(/, '').replace(/\);?$/, '');
      const parsed = JSON.parse(cleaned) as unknown[][];
      const now = Date.now();
      return parsed
        .filter((r) => Array.isArray(r) && r.length >= 5)
        .map((r) => {
          const ts = Number(r[0]);
          const openTimeMs = ts < 1e12 ? ts * 1000 : ts;
          const volRaw = r[5];
          const volume = volRaw === undefined || volRaw === null ? 0 : Number(volRaw);
          return {
            openTimeMs,
            open: Number(r[1]),
            high: Number(r[2]),
            low: Number(r[3]),
            close: Number(r[4]),
            volume,
            isComplete: openTimeMs + tfMs <= now,
          };
        })
        .filter(
          (c) =>
            Number.isFinite(c.openTimeMs) &&
            c.openTimeMs > 0 &&
            Number.isFinite(c.open) &&
            c.open > 0 &&
            Number.isFinite(c.high) &&
            c.high > 0 &&
            Number.isFinite(c.low) &&
            c.low > 0 &&
            Number.isFinite(c.close) &&
            c.close > 0 &&
            c.high >= Math.max(c.open, c.close, c.low) &&
            c.low <= Math.min(c.open, c.close, c.high) &&
            Number.isFinite(c.volume) &&
            c.volume >= 0,
        )
        .sort((a, b) => a.openTimeMs - b.openTimeMs);
    };

    const pricePrecision = def?.pricePrecision ?? (symbol.endsWith('JPY') ? 3 : 5);
    const fetchDukascopyMidpoint = async (
      interval: string,
      tfMs: number,
      reqLimit: number,
      tsEnd?: number,
    ): Promise<CloudOhlcCandle[]> => {
      // Keep tiny quote-fallback probes (`params.limit <= 5` with `skipQuoteOverlay`) to a single HTTP call
      if (params.skipQuoteOverlay && typeof params.limit === 'number' && params.limit <= 5) {
        return fetchDukascopyRaw(interval, tfMs, reqLimit, tsEnd, 'B');
      }
      const [bidSettled, askSettled] = await Promise.allSettled([
        fetchDukascopyRaw(interval, tfMs, reqLimit, tsEnd, 'B'),
        fetchDukascopyRaw(interval, tfMs, reqLimit, tsEnd, 'A'),
      ]);
      if (bidSettled.status !== 'fulfilled') {
        throw bidSettled.reason;
      }
      const bidBars = bidSettled.value;
      const askBars = askSettled.status === 'fulfilled' ? askSettled.value : [];
      if (askBars.length === 0) {
        return bidBars;
      }
      return pairCloudDukascopyBidAskToMidpoint(bidBars, askBars, symbol, pricePrecision);
    };

    const plan = DUKASCOPY_INTERVAL_MAP[tf] ?? DUKASCOPY_INTERVAL_MAP['1h'];
    const nowMs = Date.now();
    const useHourlyForSubDaily = tf === '2h' || tf === '4h' || tf === '6h' || tf === '8h' || tf === '12h';
    const baseInterval = useHourlyForSubDaily ? '1HOUR' : plan.interval;
    const baseTfMs = useHourlyForSubDaily ? 3_600_000 : plan.tfMs;
    const mult = useHourlyForSubDaily
      ? Math.round(cloudTfToMs(tf) / 3_600_000)
      : plan.aggregateMs
        ? Math.ceil(plan.aggregateMs / plan.tfMs)
        : 1;
    const rawLimit = mult > 1 ? Math.min(1_000, Math.max(400, limit * mult)) : Math.min(800, limit);

    const fetchMinuteOr15mStitchBars = async (
      stitchStartMs: number,
      aggTf: string,
      allow15mFallback: boolean,
    ): Promise<CloudOhlcCandle[]> => {
      if (stitchStartMs > nowMs) return [];
      const stitchLimit = Math.max(10, Math.min(260, Math.ceil((nowMs - stitchStartMs) / 60_000) + 5));
      let stitchBars: CloudOhlcCandle[] = [];
      try {
        const raw1m = await fetchDukascopyMidpoint('1MIN', 60_000, stitchLimit);
        stitchBars = sanitizeForexCloudCandles(
          raw1m.filter((m) => m.openTimeMs >= stitchStartMs && m.openTimeMs <= nowMs),
          '1m',
        );
      } catch {
        stitchBars = [];
      }
      if (stitchBars.length === 0 && allow15mFallback) {
        try {
          const limit15m = Math.max(4, Math.min(32, Math.ceil((nowMs - stitchStartMs) / 900_000) + 4));
          const raw15m = await fetchDukascopyRaw('15MIN', 900_000, limit15m);
          stitchBars = sanitizeForexCloudCandles(
            raw15m.filter((m) => m.openTimeMs >= stitchStartMs && m.openTimeMs <= nowMs),
            '15m',
          );
        } catch {
          stitchBars = [];
        }
      }
      if (stitchBars.length === 0) return [];
      return aggregateCloudCandlesAligned(stitchBars, aggTf, 'FOREX_NY', nowMs);
    };

    const stitchActiveDailySeries = async (dailyBars: CloudOhlcCandle[]): Promise<CloudOhlcCandle[]> => {
      const cleanDaily = aggregateCloudCandlesAligned(
        sanitizeForexCloudCandles(dailyBars, '1D'),
        '1D',
        'FOREX_NY',
        nowMs,
      );
      const currentDayOpenMs = alignMobileBucketMs(nowMs, '1D', 'FOREX_NY');
      const daySessionStartMs = getMobileForexNyDayStartMs(nowMs);
      const existingToday = cleanDaily.find((b) => b.openTimeMs === currentDayOpenMs);
      if (existingToday && existingToday.isComplete) {
        return cleanDaily;
      }

      const sessionHrMap = new Map<number, CloudOhlcCandle>();
      try {
        const hrBars = await fetchDukascopyRaw('1HOUR', 3_600_000, 30);
        for (const h of sanitizeForexCloudCandles(hrBars, '1h')) {
          if (h.openTimeMs >= daySessionStartMs && h.openTimeMs <= nowMs) {
            sessionHrMap.set(h.openTimeMs, h);
          }
        }
      } catch {
        // Fall through to 1m/15m tail synthesis if 1HOUR is empty or throttled
      }

      const currentHourOpenMs = Math.floor(nowMs / 3_600_000) * 3_600_000;
      let latestHrMs = 0;
      for (const hOpen of sessionHrMap.keys()) {
        if (hOpen > latestHrMs) latestHrMs = hOpen;
      }
      const stitchStartMs =
        latestHrMs > 0
          ? Math.max(
              daySessionStartMs,
              latestHrMs < currentHourOpenMs ? latestHrMs + 3_600_000 : currentHourOpenMs,
              nowMs - 4 * 3_600_000,
            )
          : Math.max(daySessionStartMs, nowMs - 4 * 3_600_000);

      const tail1h = await fetchMinuteOr15mStitchBars(stitchStartMs, '1h', true);
      for (const h of tail1h) {
        if (h.openTimeMs < daySessionStartMs || h.openTimeMs > nowMs) continue;
        const prev = sessionHrMap.get(h.openTimeMs);
        if (!prev) {
          sessionHrMap.set(h.openTimeMs, h);
        } else if (h.openTimeMs >= currentHourOpenMs) {
          sessionHrMap.set(h.openTimeMs, {
            ...prev,
            high: Math.max(prev.high, h.high),
            low: Math.min(prev.low, h.low),
            close: h.close,
            volume: Math.max(prev.volume, h.volume),
          });
        }
      }

      const sessionBars = Array.from(sessionHrMap.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
      if (sessionBars.length === 0) {
        return cleanDaily;
      }

      let dayHigh = -Infinity;
      let dayLow = Infinity;
      let dayVol = 0;
      for (const b of sessionBars) {
        if (b.high > dayHigh) dayHigh = b.high;
        if (b.low < dayLow) dayLow = b.low;
        dayVol += b.volume;
      }

      const out = cleanDaily.slice();
      if (existingToday) {
        const idx = out.findIndex((b) => b.openTimeMs === currentDayOpenMs);
        if (idx >= 0) {
          out[idx] = {
            ...existingToday,
            high: Math.max(existingToday.high, dayHigh),
            low: Math.min(existingToday.low, dayLow),
            close: sessionBars[sessionBars.length - 1].close,
            volume: Math.max(existingToday.volume, dayVol),
            isComplete: false,
          };
        }
      } else {
        out.push({
          openTimeMs: currentDayOpenMs,
          open: sessionBars[0].open,
          high: dayHigh,
          low: dayLow,
          close: sessionBars[sessionBars.length - 1].close,
          volume: dayVol,
          isComplete: false,
        });
        out.sort((a, b) => a.openTimeMs - b.openTimeMs);
      }
      return out;
    };

    const bars = await fetchDukascopyMidpoint(baseInterval, baseTfMs, rawLimit, endTimeMs);
    // Dukascopy freeserv omits the currently forming 5MIN/15MIN/30MIN/1HOUR period while 1MIN streams live;
    // stitch active forming minutes cleanly so USOIL / FX 15m, 1h & 4h never stall on closed hours.
    const targetTfMs = cloudTfToMs(tf);
    if (
      !endTimeMs &&
      !isForexWeekendClosedUtc(nowMs) &&
      targetTfMs > 60_000 &&
      targetTfMs < 86_400_000 &&
      baseTfMs > 60_000 &&
      baseTfMs <= 3_600_000 &&
      bars.length > 0
    ) {
      const latestSourceOpenMs = bars[bars.length - 1].openTimeMs;
      const currentSourceOpenMs = Math.floor(nowMs / baseTfMs) * baseTfMs;
      const currentBucketOpenMs = alignMobileBucketMs(nowMs, tf, 'FOREX_NY');
      const gapToCurrentSourceMs = currentSourceOpenMs - latestSourceOpenMs;
      const maxStitchSpanMs = Math.min(Math.max(targetTfMs * 2, 2 * 3_600_000), 4 * 3_600_000);
      if (gapToCurrentSourceMs > 0 && gapToCurrentSourceMs <= maxStitchSpanMs) {
        const stitchStartMs =
          baseTfMs === 3_600_000
            ? Math.max(currentBucketOpenMs, latestSourceOpenMs + baseTfMs, nowMs - 4 * 3_600_000)
            : Math.max(currentBucketOpenMs, currentSourceOpenMs, nowMs - 4 * 3_600_000);
        if (stitchStartMs <= nowMs) {
          try {
            const sourceAgg = await fetchMinuteOr15mStitchBars(
              stitchStartMs,
              useHourlyForSubDaily ? '1h' : tf,
              baseTfMs > 900_000,
            );
            for (const b of sourceAgg) {
              if (b.openTimeMs > latestSourceOpenMs) {
                bars.push(b);
              }
            }
            bars.sort((a, b) => a.openTimeMs - b.openTimeMs);
          } catch {
            // Non-fatal: keep completed Dukascopy source bars cleanly
          }
        }
      }
    }
    const sanitized = sanitizeForexCloudCandles(bars, useHourlyForSubDaily ? '1h' : tf);
    let finalBars = aggregateCloudCandlesAligned(
      sanitized,
      tf,
      'FOREX_NY',
      nowMs,
      useHourlyForSubDaily ? { minConstituentBars: mult, sourceBarMs: 3_600_000 } : undefined,
    );

    // Stitch live forming candle on open sessions so 2h / 4h / 6h / 8h / 12h / 1D / 1W / 1M match TradingView
    // across BOTH Web and Mobile!
    if (!endTimeMs && !isForexWeekendClosedUtc(nowMs) && finalBars.length > 0) {
      const currentBucketOpenMs = alignMobileBucketMs(nowMs, tf, 'FOREX_NY');
      const lastBar = finalBars[finalBars.length - 1];

      if ((tf === '1W' || tf === '1w' || tf === '1M') && (lastBar.openTimeMs < currentBucketOpenMs || !lastBar.isComplete)) {
        try {
          const dailyBars = await fetchDukascopyRaw('1DAY', 86_400_000, tf === '1M' ? 35 : 10);
          const stitchedDaily = await stitchActiveDailySeries(dailyBars);
          const periodBars = stitchedDaily.filter((b) => alignMobileBucketMs(b.openTimeMs, tf, 'FOREX_NY') === currentBucketOpenMs);
          if (periodBars.length > 0) {
            const pHigh = Math.max(...periodBars.map((b) => b.high));
            const pLow = Math.min(...periodBars.map((b) => b.low));
            const pClose = periodBars[periodBars.length - 1].close;
            const pVol = periodBars.reduce((acc, b) => acc + b.volume, 0);
            if (lastBar.openTimeMs === currentBucketOpenMs) {
              finalBars[finalBars.length - 1] = {
                ...lastBar,
                high: Math.max(lastBar.high, pHigh),
                low: Math.min(lastBar.low, pLow),
                close: pClose,
                volume: Math.max(lastBar.volume, pVol),
                isComplete: false,
              };
            } else {
              finalBars.push({
                openTimeMs: currentBucketOpenMs,
                open: periodBars[0].open,
                high: pHigh,
                low: pLow,
                close: pClose,
                volume: pVol,
                isComplete: false,
              });
            }
          }
        } catch {
          // Non-fatal
        }
      } else if ((tf === '1D' || tf === '1d') && (lastBar.openTimeMs < currentBucketOpenMs || !lastBar.isComplete)) {
        try {
          finalBars = await stitchActiveDailySeries(finalBars);
        } catch {
          // Non-fatal
        }
      }

      // Overlay live Swissquote / Dukascopy BBO tick onto the current forming bar (creating it ONLY when contiguous!)
      if (!params.skipQuoteOverlay) {
        try {
          const sq = await fetchCloudQuote({ provider: 'EXNESS_API', symbol }, fetchFn);
          if (sq.ok && Number.isFinite(sq.price) && sq.price > 0) {
            const tail = finalBars[finalBars.length - 1];
            const ratioDiff = tail && tail.close > 0 ? Math.abs(sq.price - tail.close) / tail.close : 0;
            if (ratioDiff <= 0.15) {
              if (tail && tail.openTimeMs === currentBucketOpenMs) {
                finalBars[finalBars.length - 1] = {
                  ...tail,
                  high: Math.max(tail.high, sq.price),
                  low: Math.min(tail.low, sq.price),
                  close: sq.price,
                  isComplete: false,
                };
              } else if (tail && tail.openTimeMs < currentBucketOpenMs) {
                const stepMs = cloudTfToMs(tf);
                const gapMs = currentBucketOpenMs - tail.openTimeMs;
                const isContiguousOrWeekendReopen =
                  gapMs <= Math.max(stepMs * 2, 4 * 3_600_000) ||
                  (new Date(tail.openTimeMs).getUTCDay() === 5 && gapMs <= 76 * 3_600_000);
                if (isContiguousOrWeekendReopen) {
                  const isWeekendReopen = gapMs >= 30 * 3_600_000;
                  const openPx = isWeekendReopen ? sq.price : tail.close;
                  finalBars.push({
                    openTimeMs: currentBucketOpenMs,
                    open: openPx,
                    high: Math.max(openPx, sq.price),
                    low: Math.min(openPx, sq.price),
                    close: sq.price,
                    volume: 0,
                    isComplete: false,
                  });
                }
              }
            }
          }
        } catch {
          // Non-fatal quote overlay miss
        }
      }
    }

    return normalizeCloudCandleContinuity(finalBars, tf, 'FOREX_NY').slice(-limit);
  }

  throw new Error(`Unsupported market proxy provider: ${provider}`);
}

export async function fetchCloudQuote(
  params: { provider: string; symbol: string; pair?: string },
  fetchFn: FetchLike = (input, init) => fetch(input, init),
  env?: WorkerEnv,
): Promise<CloudQuoteResponse> {
  const provider = params.provider.trim().toUpperCase();
  const isNseLike = provider === 'FYERS' || provider === 'NSE';
  const symbol = isNseLike
    ? params.symbol.trim().toUpperCase().replace(/[^A-Z0-9 :._^&-]/g, '')
    : params.symbol.trim().toUpperCase().replace(/[^A-Z0-9._/-]/g, '');
  const explicitPair = params.pair ? params.pair.trim().toUpperCase().replace(/[^A-Z0-9._/-]/g, '') : undefined;

  if (isNseLike) {
    // Priority 1: Centralized auto-refreshing FYERS API v3 real-time quote
    if (env) {
      try {
        const fyersQuote = await fetchFyersCentralQuote(env, symbol, fetchFn);
        if (fyersQuote) return fyersQuote;
      } catch {
        // Fall through to Yahoo NSE
      }
    }

    const yahooSym = resolveYahooNseSymbol(symbol);
    const raw = await fetchYahooChartRaw(yahooSym, '1d', '5d', fetchFn);
    if (!raw) throw new Error(`Yahoo NSE quote unavailable for ${yahooSym}`);
    const validCloses = raw.close.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0);
    const price =
      typeof raw.meta.regularMarketPrice === 'number' && Number.isFinite(raw.meta.regularMarketPrice) && raw.meta.regularMarketPrice > 0
        ? raw.meta.regularMarketPrice
        : validCloses[validCloses.length - 1] ?? 0;
    if (!Number.isFinite(price) || price <= 0) throw new Error(`Invalid NSE price for ${yahooSym}`);
    const prevClose =
      typeof raw.meta.previousClose === 'number' && Number.isFinite(raw.meta.previousClose) && raw.meta.previousClose > 0
        ? raw.meta.previousClose
        : validCloses.length >= 2
          ? validCloses[validCloses.length - 2]
          : typeof raw.meta.chartPreviousClose === 'number' && raw.meta.chartPreviousClose > 0
            ? raw.meta.chartPreviousClose
            : price;
    const changePercent = prevClose > 0 ? Number((((price - prevClose) / prevClose) * 100).toFixed(2)) : 0;
    return {
      ok: true,
      provider: 'NSE',
      symbol,
      price: Number(price.toFixed(2)),
      bid: null,
      ask: null,
      changePercent,
      updatedAtMs: raw.meta.regularMarketTime ? raw.meta.regularMarketTime * 1000 : Date.now(),
    };
  }

  if (provider === 'EXNESS_API' || provider === 'FOREX') {
    const def = FOREX_CATALOG_BY_SYMBOL.get(symbol);
    if (def?.binanceSpotSymbol) {
      const cryptoQ = await fetchCloudQuote({ provider: 'BINANCE_SPOT', symbol: def.binanceSpotSymbol }, fetchFn);
      return { ...cryptoQ, provider: 'EXNESS_API', symbol };
    }
    if (!def?.swissquotePair && symbol === 'USOIL') {
      try {
        const tickQs = new URLSearchParams({
          path: 'chart/json3',
          instrument: def?.dukascopySymbol ?? 'LIGHT.CMD/USD',
          offer_side: 'B',
          interval: 'TICK',
          splits: 'true',
          stocks: 'true',
          time_direction: 'P',
          timestamp: String(Date.now()),
          limit: '1',
          jsonp: 'cb',
        });
        const tickRes = await fetchWithTimeout(fetchFn, `https://freeserv.dukascopy.com/2.0/index.php?${tickQs.toString()}`, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            Referer: 'https://freeserv.dukascopy.com/',
          },
        });
        if (tickRes.ok) {
          const tickText = (await tickRes.text()).trim().replace(/^[a-zA-Z0-9_]+\(/, '').replace(/\);?$/, '');
          const tickRows = JSON.parse(tickText) as unknown[][];
          const top = Array.isArray(tickRows?.[0]) ? tickRows[0] : null;
          const ts = top ? Number(top[0]) : 0;
          const bid = top ? Number(top[1]) : 0;
          const ask = top ? Number(top[2]) : 0;
          if (Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask >= bid) {
            const prec = def?.pricePrecision ?? 2;
            return {
              ok: true,
              provider: 'EXNESS_API',
              symbol,
              price: Number(((bid + ask) / 2).toFixed(prec)),
              bid: Number(bid.toFixed(prec)),
              ask: Number(ask.toFixed(prec)),
              changePercent: null,
              updatedAtMs: ts > 0 ? ts : Date.now(),
            };
          }
        }
      } catch {
        // Fallback to live 1m close when TICK is throttled
      }
      // Guard against infinite recursion: skipQuoteOverlay prevents fetchCloudCandles -> fetchCloudQuote loop!
      try {
        const bars = await fetchCloudCandles(
          { provider: 'EXNESS_API', symbol: 'USOIL', timeframe: '1m', limit: 3, skipQuoteOverlay: true },
          fetchFn,
        );
        const latest = bars[bars.length - 1];
        if (latest && latest.close > 0) {
          return { ok: true, provider: 'EXNESS_API', symbol, price: Number(latest.close.toFixed(2)), bid: null, ask: null, changePercent: null, updatedAtMs: latest.openTimeMs };
        }
      } catch {
        // Fall through to Yahoo WTI Futures (CL=F) when Dukascopy is throttled
      }
      try {
        const rawCl = await fetchYahooChartRaw('CL=F', '1m', '1d', fetchFn);
        if (rawCl) {
          const validCloses = rawCl.close.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0);
          const price =
            typeof rawCl.meta.regularMarketPrice === 'number' && rawCl.meta.regularMarketPrice > 0
              ? rawCl.meta.regularMarketPrice
              : validCloses[validCloses.length - 1] ?? 0;
          if (Number.isFinite(price) && price > 0) {
            return {
              ok: true,
              provider: 'EXNESS_API',
              symbol,
              price: Number(price.toFixed(2)),
              bid: null,
              ask: null,
              changePercent: null,
              updatedAtMs: rawCl.meta.regularMarketTime ? rawCl.meta.regularMarketTime * 1000 : Date.now(),
            };
          }
        }
      } catch {
        // Ignore Yahoo fallback miss
      }
      throw new Error('USOIL quote unavailable');
    }
    const sqPair =
      def?.swissquotePair ??
      (symbol.length === 6 ? `${symbol.slice(0, 3)}/${symbol.slice(3)}` : symbol);
    if (!/^[A-Z0-9]{2,6}\/[A-Z0-9]{2,6}$/.test(sqPair)) {
      throw new Error('Invalid forex instrument format');
    }
    const [sqBase, sqQuote] = sqPair.split('/');
    const url = `https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${encodeURIComponent(sqBase)}/${encodeURIComponent(sqQuote)}`;
    const res = await fetchWithTimeout(fetchFn, url, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      void res.body?.cancel?.().catch(() => {});
      throw new Error(`Swissquote HTTP ${res.status}`);
    }
    const payload = (await res.json()) as Array<{
      ts?: number;
      spreadProfilePrices?: Array<{ bid?: number; ask?: number }>;
    }>;
    let bid: number | null = null;
    let ask: number | null = null;
    let bestSpread = Infinity;
    if (Array.isArray(payload)) {
      for (const entry of payload) {
        const tiers = entry?.spreadProfilePrices;
        if (!Array.isArray(tiers)) continue;
        for (const sp of tiers) {
          if (typeof sp?.bid === 'number' && typeof sp?.ask === 'number' && sp.bid > 0 && sp.ask >= sp.bid) {
            const spread = sp.ask - sp.bid;
            if (spread < bestSpread) {
              bestSpread = spread;
              bid = sp.bid;
              ask = sp.ask;
            }
          }
        }
      }
    }
    if (bid === null || ask === null) throw new Error('Swissquote BBO missing bid/ask');
    const mid = (bid + ask) * 0.5;
    if (!(mid > 0) || (ask - bid) / mid > 0.005) {
      throw new Error('Swissquote BBO spread blowout rejected');
    }
    return {
      ok: true,
      provider: 'EXNESS_API',
      symbol,
      price: Number(mid.toFixed(def?.pricePrecision ?? 5)),
      bid,
      ask,
      changePercent: null,
      updatedAtMs: payload?.[0]?.ts ?? Date.now(),
    };
  }

  let lastErr: Error | null = null;
  if (provider !== 'COINDCX_SPOT' && provider !== 'COINDCX_FUTURES') {
    const base =
      provider === 'BINANCE_FUTURES'
        ? `https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${encodeURIComponent(symbol)}`
        : `https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${encodeURIComponent(symbol)}`;
    try {
      const res = await fetchWithTimeout(fetchFn, base, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
      });
      if (!res.ok) throw new Error(`Ticker HTTP ${res.status}`);
      const data = (await res.json()) as {
        lastPrice?: string;
        bidPrice?: string;
        askPrice?: string;
        priceChangePercent?: string;
      };
      const price = Number(data.lastPrice);
      if (!Number.isFinite(price) || price <= 0) throw new Error('Invalid ticker price');
      return {
        ok: true,
        provider,
        symbol,
        price,
        bid: Number.isFinite(Number(data.bidPrice)) ? Number(data.bidPrice) : null,
        ask: Number.isFinite(Number(data.askPrice)) ? Number(data.askPrice) : null,
        changePercent: Number.isFinite(Number(data.priceChangePercent))
          ? Number(data.priceChangePercent)
          : null,
        updatedAtMs: Date.now(),
      };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }

  // CoinDCX INR / Futures / non-USDT pairs: check CoinDCX native latest candle first!
  if (provider === 'COINDCX_FUTURES') {
    try {
      const bars = await fetchCoinDcxFuturesCandles(symbol, '5m', 10, fetchFn, undefined, explicitPair);
      const latest = bars[bars.length - 1];
      if (latest && Number.isFinite(latest.close) && latest.close > 0) {
        return { ok: true, provider, symbol, price: latest.close, bid: null, ask: null, changePercent: null, updatedAtMs: latest.openTimeMs };
      }
    } catch {
      // Fall through to OKX Perp
    }
  } else if (provider === 'COINDCX_SPOT' && (symbol.endsWith('INR') || Boolean(explicitPair && !explicitPair.endsWith('_USDT')))) {
    try {
      const bars = await fetchCoinDcxCandles(symbol, '1m', 10, fetchFn, undefined, explicitPair);
      const latest = bars[bars.length - 1];
      if (latest && Number.isFinite(latest.close) && latest.close > 0) {
        return { ok: true, provider, symbol, price: latest.close, bid: null, ask: null, changePercent: null, updatedAtMs: latest.openTimeMs };
      }
    } catch {
      // Fall through
    }
  }

  // Edge-ASN resilient crypto quote fallback 1: Bybit v5 real-time public ticker (fast, Cloudflare-friendly)
  try {
    const isFutures = provider === 'BINANCE_FUTURES' || provider === 'COINDCX_FUTURES';
    const bybitCat = isFutures ? 'linear' : 'spot';
    const bybitSym = symbol.replace(/[^A-Z0-9]/g, '');
    if (bybitSym.endsWith('USDT')) {
      const bybitUrl = `https://api.bybit.com/v5/market/tickers?category=${bybitCat}&symbol=${encodeURIComponent(bybitSym)}`;
      const res = await fetchWithTimeout(fetchFn, bybitUrl, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const payload = (await res.json()) as {
          retCode?: number;
          time?: number;
          result?: {
            list?: Array<{
              lastPrice?: string;
              bid1Price?: string;
              ask1Price?: string;
              price24hPcnt?: string;
            }>;
          };
        };
        const item = payload?.result?.list?.[0];
        const price = Number(item?.lastPrice);
        if (payload?.retCode === 0 && Number.isFinite(price) && price > 0) {
          const bid = Number(item?.bid1Price);
          const ask = Number(item?.ask1Price);
          const pcnt = Number(item?.price24hPcnt);
          return {
            ok: true,
            provider,
            symbol,
            price,
            bid: Number.isFinite(bid) && bid > 0 ? bid : null,
            ask: Number.isFinite(ask) && ask > 0 ? ask : null,
            changePercent: Number.isFinite(pcnt) ? Number((pcnt * 100).toFixed(2)) : null,
            updatedAtMs: typeof payload.time === 'number' && payload.time > 0 ? payload.time : Date.now(),
          };
        }
      }
    }
  } catch (err) {
    lastErr = err instanceof Error ? err : new Error(String(err));
  }

  // Edge-ASN resilient crypto quote fallback 2: OKX v5 public ticker
  try {
    const instId = toOkxInstId(symbol, provider === 'BINANCE_FUTURES' || provider === 'COINDCX_FUTURES');
    const okxUrl = `https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(instId)}`;
    const res = await fetchWithTimeout(fetchFn, okxUrl, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`OKX Ticker HTTP ${res.status}`);
    const payload = (await res.json()) as {
      data?: Array<{ last?: string; bidPx?: string; askPx?: string; open24h?: string; ts?: string }>;
    };
    const item = payload?.data?.[0];
    const price = Number(item?.last);
    if (Number.isFinite(price) && price > 0) {
      const open24h = Number(item?.open24h);
      const changePercent =
        Number.isFinite(open24h) && open24h > 0
          ? Number((((price - open24h) / open24h) * 100).toFixed(2))
          : null;
      return {
        ok: true,
        provider,
        symbol,
        price,
        bid: Number.isFinite(Number(item?.bidPx)) ? Number(item?.bidPx) : null,
        ask: Number.isFinite(Number(item?.askPx)) ? Number(item?.askPx) : null,
        changePercent,
        updatedAtMs: Number(item?.ts) || Date.now(),
      };
    }
  } catch (err) {
    lastErr = err instanceof Error ? err : new Error(String(err));
  }

  // Edge-ASN resilient crypto quote fallback 3: CoinDCX latest 1m candle close
  try {
    const bars = await fetchCoinDcxCandles(symbol, '1m', 10, fetchFn, undefined, explicitPair);
    const latest = bars[bars.length - 1];
    if (latest && Number.isFinite(latest.close) && latest.close > 0) {
      return {
        ok: true,
        provider,
        symbol,
        price: latest.close,
        bid: null,
        ask: null,
        changePercent: null,
        updatedAtMs: latest.openTimeMs,
      };
    }
  } catch (err) {
    lastErr = err instanceof Error ? err : new Error(String(err));
  }

  throw lastErr ?? new Error('Crypto quote proxy failed');
}

// ============================================================================
// Full Live Multi-Exchange Instrument Catalog (Binance, CoinDCX, Forex, NSE)
// ============================================================================

export interface CloudFullInstrumentItem {
  id: string;
  symbol: string;
  displayName: string;
  assetCategory: 'CRYPTO' | 'FOREX' | 'INDEX' | 'STOCK';
  baseCurrency: string;
  quoteCurrency: string;
  dataProvider: 'BINANCE' | 'COINDCX' | 'EXNESS_API' | 'FYERS';
  productType: 'SPOT' | 'FUTURES' | 'FOREX' | 'INDEX' | 'STOCK';
  providerPair: string;
  pipSize: number;
  pricePrecision: number;
}

const CORE_CRYPTO_PRIORITY: readonly string[] = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT',
  'LINKUSDT', 'SUIUSDT', 'TONUSDT', 'DOTUSDT', 'LTCUSDT', 'TRXUSDT', 'UNIUSDT', 'AAVEUSDT',
  'NEARUSDT', 'ARBUSDT', 'OPUSDT', 'APTUSDT', 'INJUSDT', 'PEPEUSDT', 'SHIBUSDT', 'PAXGUSDT',
  'BCHUSDT', 'HBARUSDT', 'XLMUSDT', 'FILUSDT', 'ATOMUSDT', 'ETCUSDT', 'RENDERUSDT', 'FETUSDT',
  'WIFUSDT', 'BONKUSDT', 'FLOKIUSDT', 'SEIUSDT', 'TIAUSDT', 'JUPUSDT', 'WLDUSDT', 'ICPUSDT',
];

const CORE_CRYPTO_RANK = new Map<string, number>(CORE_CRYPTO_PRIORITY.map((s, idx) => [s, idx]));

const NSE_CATALOG_INDICES: ReadonlyArray<{ symbol: string; displayName: string; pair: string }> = [
  { symbol: 'NIFTY50', displayName: 'NIFTY 50 Index', pair: 'NSE:NIFTY50-INDEX' },
  { symbol: 'BANKNIFTY', displayName: 'NIFTY BANK Index', pair: 'NSE:NIFTYBANK-INDEX' },
  { symbol: 'FINNIFTY', displayName: 'NIFTY Financial Services', pair: 'NSE:FINNIFTY-INDEX' },
  { symbol: 'MIDCPNIFTY', displayName: 'NIFTY Midcap Select', pair: 'NSE:MIDCPNIFTY-INDEX' },
  { symbol: 'SENSEX', displayName: 'BSE SENSEX Index', pair: 'BSE:SENSEX-INDEX' },
  { symbol: 'INDIAVIX', displayName: 'India VIX Volatility', pair: 'NSE:INDIAVIX-INDEX' },
  { symbol: 'NIFTYNXT50', displayName: 'NIFTY Next 50 Index', pair: 'NSE:NIFTYNXT50-INDEX' },
  { symbol: 'NIFTY IT', displayName: 'NIFTY IT Sector Index', pair: 'NSE:NIFTYIT-INDEX' },
  { symbol: 'NIFTY AUTO', displayName: 'NIFTY Auto Sector Index', pair: 'NSE:NIFTYAUTO-INDEX' },
  { symbol: 'NIFTY PHARMA', displayName: 'NIFTY Pharma Sector Index', pair: 'NSE:NIFTYPHARMA-INDEX' },
  { symbol: 'NIFTY FMCG', displayName: 'NIFTY FMCG Sector Index', pair: 'NSE:NIFTYFMCG-INDEX' },
  { symbol: 'NIFTY METAL', displayName: 'NIFTY Metal Sector Index', pair: 'NSE:NIFTYMETAL-INDEX' },
  { symbol: 'NIFTY PSU BANK', displayName: 'NIFTY PSU Bank Index', pair: 'NSE:NIFTYPSUBANK-INDEX' },
  { symbol: 'NIFTY ENERGY', displayName: 'NIFTY Energy Sector Index', pair: 'NSE:NIFTYENERGY-INDEX' },
  { symbol: 'NIFTY REALTY', displayName: 'NIFTY Realty Sector Index', pair: 'NSE:NIFTYREALTY-INDEX' },
  { symbol: 'NIFTY MEDIA', displayName: 'NIFTY Media Sector Index', pair: 'NSE:NIFTYMEDIA-INDEX' },
  { symbol: 'NIFTY INFRASTRUCTURE', displayName: 'NIFTY Infrastructure Index', pair: 'NSE:NIFTYINFRA-INDEX' },
  { symbol: 'NIFTY OIL & GAS', displayName: 'NIFTY Oil & Gas Index', pair: 'NSE:NIFTYOILGAS-INDEX' },
];

const NSE_CATALOG_STOCKS: readonly string[] = [
  'RELIANCE', 'HDFCBANK', 'TCS', 'ICICIBANK', 'INFY', 'SBIN', 'BHARTIARTL', 'ITC', 'LT',
  'BAJFINANCE', 'AXISBANK', 'KOTAKBANK', 'HINDUNILVR', 'SUNPHARMA', 'MARUTI', 'M&M',
  'TATAMOTORS', 'TMPV', 'NTPC', 'ONGC', 'POWERGRID', 'TATASTEEL', 'JSWSTEEL', 'HINDALCO',
  'ADANIENT', 'ADANIPORTS', 'HCLTECH', 'WIPRO', 'TECHM', 'ULTRACEMCO', 'TITAN', 'ASIANPAINT',
  'BAJAJFINSV', 'BAJAJ-AUTO', 'COALINDIA', 'DRREDDY', 'CIPLA', 'DIVISLAB', 'EICHERMOT',
  'GRASIM', 'HEROMOTOCO', 'INDUSINDBK', 'NESTLEIND', 'SBILIFE', 'HDFCLIFE', 'SHRIRAMFIN',
  'TRENT', 'BEL', 'HAL', 'BPCL', 'IOC', 'GAIL', 'VEDL', 'DLF', 'GODREJPROP', 'OBEROIRLTY',
  'LODHA', 'INDIGO', 'ETERNAL', 'ZOMATO', 'JIOFIN', 'DMART', 'PIDILITIND', 'SIEMENS', 'ABB',
  'CUMMINSIND', 'BHEL', 'RECLTD', 'PFC', 'IRCTC', 'IRFC', 'BANKBARODA', 'PNB', 'CANBK',
  'UNIONBANK', 'FEDERALBNK', 'IDFCFIRSTB', 'RBLBANK', 'BANDHANBNK', 'AUBANK', 'CHOLAFIN',
  'MUTHOOTFIN', 'MANAPPURAM', 'LICHSGFIN', 'LTIM', 'PERSISTENT', 'COFORGE', 'MPHASIS',
  'OFSS', 'DIXON', 'POLYCAB', 'HAVELLS', 'VOLTAS', 'CROMPTON', 'DABUR', 'MARICO', 'GODREJCP',
  'COLPAL', 'TATACONSUM', 'BRITANNIA', 'VBL', 'UBL', 'UNITDSPR', 'APOLLOHOSP', 'MAXHEALTH',
  'LUPIN', 'AUROPHARMA', 'BIOCON', 'TORNTPHARM', 'ALKEM', 'TVSMOTOR', 'ASHOKLEY', 'BHARATFORG',
  'MOTHERSON', 'BOSCHLTD', 'MRF', 'BALKRISIND', 'SRF', 'PIIND', 'UPL', 'TATACHEM', 'DEEPAKNTR',
  'NAVINFLUOR', 'AARTIIND', 'CHAMBLFERT', 'TATAPOWER', 'ADANIGREEN', 'ADANIPOWER', 'NHPC',
  'TORNTPOWER', 'JSWENERGY', 'CGPOWER', 'SUZLON', 'IDEA', 'INDUSTOWER', 'SAIL', 'NMDC',
  'NATIONALUM', 'JINDALSTEL', 'AMBUJACEM', 'ACC', 'SHREECEM', 'DALBHARAT', 'MCX', 'CDSL',
  'BSE', 'ANGELONE', 'ICICIGI', 'ICICIPRULI', 'SBICARD', 'PAYTM', 'POLICYBZR', 'NAUKRI',
  'NYKAA', 'DELHIVERY', 'CONCOR', 'SYNGENE', 'LAURUSLABS', 'GLENMARK', 'GRANULES',
  'EXIDEIND', 'AMARAJABAT', 'PETRONET', 'IGL', 'MGL', 'GUJGASLTD', 'HINDPETRO', 'OIL',
];

function inferCryptoPrecision(px: number): { precision: number; pipSize: number } {
  const precision =
    !Number.isFinite(px) || px <= 0
      ? 4
      : px >= 1000
        ? 2
        : px >= 10
          ? 2
          : px >= 1
            ? 3
            : px >= 0.01
              ? 4
              : px >= 0.0001
                ? 6
                : 8;
  const pipSize = Number(Math.pow(10, -precision).toFixed(precision));
  return { precision, pipSize };
}

function parseCoinDcxPairParts(pair: string): { symbol: string; base: string; quote: string } {
  const clean = pair.trim().toUpperCase();
  const dash = clean.indexOf('-');
  const body = dash >= 0 ? clean.slice(dash + 1) : clean;
  const parts = body.split('_').filter(Boolean);
  if (parts.length >= 2) {
    const base = parts[0];
    const quote = parts[1];
    return { symbol: `${base}${quote}`, base, quote };
  }
  return { symbol: body.replace(/[^A-Z0-9]/g, ''), base: body, quote: 'USDT' };
}

async function fetchJsonQuick<T>(fetchFn: FetchLike, url: string, timeoutMs = 4_500): Promise<T | null> {
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchFn(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        signal: controller?.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

async function fetchTextQuick(fetchFn: FetchLike, url: string, timeoutMs = 5_000): Promise<string | null> {
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchFn(url, {
        headers: {
          Accept: 'text/csv,text/plain,*/*',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: 'https://www.nseindia.com/',
        },
        signal: controller?.signal,
      });
      if (!res.ok) return null;
      const text = await res.text();
      return text && text.length > 100 ? text : null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

function parseCsvRowFields(line: string): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

function parseFyersNseCmCsv(csvText: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!csvText) return map;
  const lines = csvText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim();
    if (!line || !line.includes('-EQ,')) continue;
    const cols = parseCsvRowFields(line);
    const pair = (cols[9] || '').trim().toUpperCase();
    if (!pair.startsWith('NSE:') || !pair.endsWith('-EQ')) continue;
    const sym = (cols[13] || pair.slice(4, -3)).trim().toUpperCase();
    const company = (cols[1] || '').trim();
    if (!sym || !/^[A-Z0-9&-]{1,24}$/.test(sym)) continue;
    if (!map.has(sym)) {
      map.set(sym, company || sym);
    }
  }
  return map;
}

function parseNseEquityListCsv(csvText: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!csvText) return map;
  const lines = csvText.split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    const cols = parseCsvRowFields(line);
    const sym = (cols[0] || '').trim().toUpperCase();
    const company = (cols[1] || '').trim();
    if (!sym || sym === 'SYMBOL' || !/^[A-Z0-9&-]{1,24}$/.test(sym)) continue;
    if (!map.has(sym)) {
      map.set(sym, company || sym);
    }
  }
  return map;
}

export async function fetchCloudFullInstruments(
  fetchFn: FetchLike = (input, init) => fetch(input, init),
): Promise<{
  ok: boolean;
  count: number;
  providers: Record<string, number>;
  instruments: CloudFullInstrumentItem[];
  updatedAtMs: number;
}> {
  type CoinDcxMarketRow = {
    coindcx_name?: string;
    base_currency_short_name?: string;
    target_currency_short_name?: string;
    pair?: string;
    status?: string;
    base_currency_precision?: number;
  };
  type BinanceTickerRow = {
    symbol?: string;
    lastPrice?: string;
    quoteVolume?: string;
  };
  type KuCoinAllTickers = {
    data?: { ticker?: Array<{ symbol?: string; last?: string; volValue?: string }> };
  };

  const [cdxSpotRaw, cdxFutRaw, binSpotRaw, binFutRaw, fyersNseCsv] = await Promise.all([
    fetchJsonQuick<CoinDcxMarketRow[]>(fetchFn, 'https://api.coindcx.com/exchange/v1/markets_details', 4_500),
    fetchJsonQuick<Array<string | { pair?: string; instrument?: string; symbol?: string }>>(
      fetchFn,
      'https://api.coindcx.com/exchange/v1/derivatives/futures/data/active_instruments',
      4_500,
    ),
    fetchJsonQuick<BinanceTickerRow[]>(fetchFn, 'https://data-api.binance.vision/api/v3/ticker/24hr', 3_500),
    fetchJsonQuick<BinanceTickerRow[]>(fetchFn, 'https://fapi.binance.com/fapi/v1/ticker/24hr', 3_500),
    fetchTextQuick(fetchFn, 'https://public.fyers.in/sym_details/NSE_CM.csv', 6_000),
  ]);
  const nseEquityCsv =
    fyersNseCsv && fyersNseCsv.length > 5_000
      ? null
      : await fetchTextQuick(fetchFn, 'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv', 4_500);

  // 1. CoinDCX Spot (all active USDT, INR, USDC, BTC pairs — up to 1,200)
  const cdxSpotList: CloudFullInstrumentItem[] = [];
  const cdxSpotSeen = new Set<string>();
  const cdxBinanceMirrorSpot: CloudFullInstrumentItem[] = [];
  const allowedCdxQuotes = new Set(['USDT', 'INR', 'USDC', 'BTC']);

  if (Array.isArray(cdxSpotRaw)) {
    for (const row of cdxSpotRaw) {
      if (row.status && row.status.toLowerCase() !== 'active') continue;
      const symbol = String(row.coindcx_name || '').trim().toUpperCase();
      const pair = String(row.pair || '').trim().toUpperCase();
      if (!symbol || !pair || cdxSpotSeen.has(symbol)) continue;
      const parsed = parseCoinDcxPairParts(pair);
      const base = String(row.target_currency_short_name || parsed.base).trim().toUpperCase();
      const quote = String(row.base_currency_short_name || parsed.quote).trim().toUpperCase();
      if (!base || !allowedCdxQuotes.has(quote)) continue;
      const precision =
        typeof row.base_currency_precision === 'number' && Number.isFinite(row.base_currency_precision)
          ? Math.max(0, Math.min(8, Math.round(row.base_currency_precision)))
          : quote === 'INR'
            ? 2
            : 4;
      const pipSize = Number(Math.pow(10, -precision).toFixed(precision));
      cdxSpotSeen.add(symbol);
      cdxSpotList.push({
        id: `COINDCX:SPOT:${symbol}`,
        symbol,
        displayName: `${base}/${quote} Spot (CoinDCX)`,
        assetCategory: 'CRYPTO',
        baseCurrency: base,
        quoteCurrency: quote,
        dataProvider: 'COINDCX',
        productType: 'SPOT',
        providerPair: pair,
        pipSize,
        pricePrecision: precision,
      });
      // Every B-*_USDT / B-*_USDC pair on CoinDCX is an exact Binance Spot liquidity mirror
      if (pair.startsWith('B-') && (quote === 'USDT' || quote === 'USDC')) {
        cdxBinanceMirrorSpot.push({
          id: `BINANCE:SPOT:${symbol}`,
          symbol,
          displayName: `${base} / ${quote === 'USDT' ? 'Tether' : quote} (Spot)`,
          assetCategory: 'CRYPTO',
          baseCurrency: base,
          quoteCurrency: quote,
          dataProvider: 'BINANCE',
          productType: 'SPOT',
          providerPair: pair,
          pipSize,
          pricePrecision: precision,
        });
      }
    }
    const qOrd: Record<string, number> = { USDT: 0, INR: 1, USDC: 2, BTC: 3 };
    cdxSpotList.sort((a, b) => {
      const ra = CORE_CRYPTO_RANK.get(a.symbol) ?? 10_000;
      const rb = CORE_CRYPTO_RANK.get(b.symbol) ?? 10_000;
      if (ra !== rb) return ra - rb;
      const qa = qOrd[a.quoteCurrency] ?? 9;
      const qb = qOrd[b.quoteCurrency] ?? 9;
      if (qa !== qb) return qa - qb;
      return a.symbol.localeCompare(b.symbol);
    });
  }
  const finalCdxSpot = cdxSpotList.slice(0, 1_200);

  // 2. CoinDCX Futures (all active USDT/INR perpetuals — up to 600)
  const cdxFutList: CloudFullInstrumentItem[] = [];
  const cdxFutSeen = new Set<string>();
  const cdxBinanceMirrorFut: CloudFullInstrumentItem[] = [];

  if (Array.isArray(cdxFutRaw)) {
    for (const entry of cdxFutRaw) {
      const rawPair =
        typeof entry === 'string'
          ? entry
          : entry?.pair || entry?.instrument || entry?.symbol || '';
      const pair = String(rawPair || '').trim().toUpperCase();
      if (!pair) continue;
      const parsed = parseCoinDcxPairParts(pair);
      if (!parsed.symbol || cdxFutSeen.has(parsed.symbol)) continue;
      cdxFutSeen.add(parsed.symbol);
      const precision = parsed.quote === 'INR' ? 2 : parsed.base === 'BTC' || parsed.base === 'ETH' || parsed.base === 'SOL' ? 2 : 4;
      const pipSize = Number(Math.pow(10, -precision).toFixed(precision));
      cdxFutList.push({
        id: `COINDCX:FUTURES:${parsed.symbol}`,
        symbol: parsed.symbol,
        displayName: `${parsed.base}/${parsed.quote} Perp (CoinDCX)`,
        assetCategory: 'CRYPTO',
        baseCurrency: parsed.base,
        quoteCurrency: parsed.quote,
        dataProvider: 'COINDCX',
        productType: 'FUTURES',
        providerPair: pair,
        pipSize,
        pricePrecision: precision,
      });
      if (parsed.quote === 'USDT') {
        cdxBinanceMirrorFut.push({
          id: `BINANCE:FUTURES:${parsed.symbol}`,
          symbol: parsed.symbol,
          displayName: `${parsed.base} / USDT Perpetual Futures`,
          assetCategory: 'CRYPTO',
          baseCurrency: parsed.base,
          quoteCurrency: 'USDT',
          dataProvider: 'BINANCE',
          productType: 'FUTURES',
          providerPair: parsed.symbol,
          pipSize,
          pricePrecision: precision,
        });
      }
    }
    cdxFutList.sort((a, b) => {
      const ra = CORE_CRYPTO_RANK.get(a.symbol) ?? 10_000;
      const rb = CORE_CRYPTO_RANK.get(b.symbol) ?? 10_000;
      if (ra !== rb) return ra - rb;
      return a.symbol.localeCompare(b.symbol);
    });
  }
  const finalCdxFut = cdxFutList.slice(0, 600);

  // 3. Binance Spot (primary: Binance Vision 24hr tickers; fallback: CoinDCX B- mirror + KuCoin allTickers)
  let binSpotList: CloudFullInstrumentItem[] = [];
  if (Array.isArray(binSpotRaw) && binSpotRaw.length > 20) {
    const valid = binSpotRaw
      .filter((r) => {
        const s = String(r.symbol || '').toUpperCase();
        if (!s || (!s.endsWith('USDT') && !s.endsWith('USDC'))) return false;
        if (s.includes('UPUSDT') || s.includes('DOWNUSDT') || s.includes('BEARUSDT') || s.includes('BULLUSDT')) return false;
        return Number(r.lastPrice) > 0;
      })
      .sort((a, b) => {
        const sa = String(a.symbol || '').toUpperCase();
        const sb = String(b.symbol || '').toUpperCase();
        const ra = CORE_CRYPTO_RANK.get(sa) ?? 10_000;
        const rb = CORE_CRYPTO_RANK.get(sb) ?? 10_000;
        if (ra !== rb) return ra - rb;
        return Number(b.quoteVolume || 0) - Number(a.quoteVolume || 0);
      })
      .slice(0, 650);
    for (const r of valid) {
      const sym = String(r.symbol).toUpperCase();
      const quote = sym.endsWith('USDC') ? 'USDC' : 'USDT';
      const base = sym.slice(0, -quote.length);
      const { precision, pipSize } = inferCryptoPrecision(Number(r.lastPrice));
      binSpotList.push({
        id: `BINANCE:SPOT:${sym}`,
        symbol: sym,
        displayName: `${base} / ${quote === 'USDT' ? 'Tether' : quote} (Spot)`,
        assetCategory: 'CRYPTO',
        baseCurrency: base,
        quoteCurrency: quote,
        dataProvider: 'BINANCE',
        productType: 'SPOT',
        providerPair: `B-${base}_${quote}`,
        pipSize,
        pricePrecision: precision,
      });
    }
  } else {
    // Edge-ASN resilient fallback: CoinDCX B- Binance mirror + KuCoin allTickers merged!
    const merged = new Map<string, CloudFullInstrumentItem>();
    for (const item of cdxBinanceMirrorSpot) {
      merged.set(item.symbol, item);
    }
    const kcRaw = await fetchJsonQuick<KuCoinAllTickers>(fetchFn, 'https://api.kucoin.com/api/v1/market/allTickers', 3_500);
    const kcRows = Array.isArray(kcRaw?.data?.ticker) ? kcRaw!.data!.ticker! : [];
    const kcRanked = kcRows
      .filter((t) => typeof t.symbol === 'string' && t.symbol.endsWith('-USDT') && Number(t.last) > 0)
      .sort((a, b) => Number(b.volValue || 0) - Number(a.volValue || 0))
      .slice(0, 500);
    for (const t of kcRanked) {
      const base = String(t.symbol).slice(0, -5).toUpperCase();
      if (!base || /[^A-Z0-9]/.test(base)) continue;
      const sym = `${base}USDT`;
      if (merged.has(sym)) continue;
      const { precision, pipSize } = inferCryptoPrecision(Number(t.last));
      merged.set(sym, {
        id: `BINANCE:SPOT:${sym}`,
        symbol: sym,
        displayName: `${base} / Tether (Spot)`,
        assetCategory: 'CRYPTO',
        baseCurrency: base,
        quoteCurrency: 'USDT',
        dataProvider: 'BINANCE',
        productType: 'SPOT',
        providerPair: `B-${base}_USDT`,
        pipSize,
        pricePrecision: precision,
      });
    }
    binSpotList = Array.from(merged.values())
      .sort((a, b) => {
        const ra = CORE_CRYPTO_RANK.get(a.symbol) ?? 10_000;
        const rb = CORE_CRYPTO_RANK.get(b.symbol) ?? 10_000;
        if (ra !== rb) return ra - rb;
        if (a.quoteCurrency !== b.quoteCurrency) return a.quoteCurrency === 'USDT' ? -1 : 1;
        return a.symbol.localeCompare(b.symbol);
      })
      .slice(0, 650);
  }

  // 4. Binance USD-M Futures (primary: fapi; fallback: CoinDCX Futures mirror)
  let binFutList: CloudFullInstrumentItem[] = [];
  if (Array.isArray(binFutRaw) && binFutRaw.length > 10) {
    const valid = binFutRaw
      .filter((r) => {
        const s = String(r.symbol || '').toUpperCase();
        return s.endsWith('USDT') && !s.includes('_') && Number(r.lastPrice) > 0;
      })
      .sort((a, b) => {
        const sa = String(a.symbol || '').toUpperCase();
        const sb = String(b.symbol || '').toUpperCase();
        const ra = CORE_CRYPTO_RANK.get(sa) ?? 10_000;
        const rb = CORE_CRYPTO_RANK.get(sb) ?? 10_000;
        if (ra !== rb) return ra - rb;
        return Number(b.quoteVolume || 0) - Number(a.quoteVolume || 0);
      })
      .slice(0, 300);
    for (const r of valid) {
      const sym = String(r.symbol).toUpperCase();
      const base = sym.slice(0, -4);
      const { precision, pipSize } = inferCryptoPrecision(Number(r.lastPrice));
      binFutList.push({
        id: `BINANCE:FUTURES:${sym}`,
        symbol: sym,
        displayName: `${base} / USDT Perpetual Futures`,
        assetCategory: 'CRYPTO',
        baseCurrency: base,
        quoteCurrency: 'USDT',
        dataProvider: 'BINANCE',
        productType: 'FUTURES',
        providerPair: sym,
        pipSize,
        pricePrecision: precision,
      });
    }
  } else {
    binFutList = cdxBinanceMirrorFut
      .sort((a, b) => {
        const ra = CORE_CRYPTO_RANK.get(a.symbol) ?? 10_000;
        const rb = CORE_CRYPTO_RANK.get(b.symbol) ?? 10_000;
        if (ra !== rb) return ra - rb;
        return a.symbol.localeCompare(b.symbol);
      })
      .slice(0, 300);
  }

  // 5. All 32 Forex, Metals, Energy & Crypto-CFD (exact Desktop EXNESS_ALLOWED_SCRIPTS parity)
  const forexList: CloudFullInstrumentItem[] = EXNESS_FOREX_CATALOG.map((f) => ({
    id: f.id,
    symbol: f.symbol,
    displayName: f.displayName,
    assetCategory: 'FOREX',
    baseCurrency: f.baseCurrency ?? f.symbol.slice(0, 3),
    quoteCurrency: f.quoteCurrency ?? f.symbol.slice(3),
    dataProvider: 'EXNESS_API',
    productType: 'FOREX',
    providerPair: f.symbol,
    pipSize: f.pipSize,
    pricePrecision: f.pricePrecision,
  }));

  // 6. NSE Indices + Priority Liquid F&O Equities + ALL ~2,800+ NSE Listed Equities (FYERS NSE_CM.csv / NSE EQUITY_L.csv)
  const nseCsvMap =
    fyersNseCsv && fyersNseCsv.length > 5_000
      ? parseFyersNseCmCsv(fyersNseCsv)
      : parseNseEquityListCsv(nseEquityCsv);
  const nseStockSeen = new Set<string>();
  const nseStockItems: CloudFullInstrumentItem[] = [];

  const pushNseStock = (sym: string, companyName?: string) => {
    const clean = sym.trim().toUpperCase();
    if (!clean || nseStockSeen.has(clean)) return;
    nseStockSeen.add(clean);
    const label = companyName && companyName.toUpperCase() !== clean ? `${companyName} (NSE)` : `${clean} (NSE)`;
    nseStockItems.push({
      id: `FYERS:STOCK:${clean}`,
      symbol: clean,
      displayName: label,
      assetCategory: 'STOCK',
      baseCurrency: clean,
      quoteCurrency: 'INR',
      dataProvider: 'FYERS',
      productType: 'STOCK',
      providerPair: `NSE:${clean}-EQ`,
      pipSize: 0.05,
      pricePrecision: 2,
    });
  };

  for (const sym of NSE_CATALOG_STOCKS) {
    pushNseStock(sym, nseCsvMap.get(sym));
  }
  const extraNseSyms = Array.from(nseCsvMap.keys())
    .filter((s) => !nseStockSeen.has(s))
    .sort((a, b) => a.localeCompare(b));
  for (const sym of extraNseSyms) {
    pushNseStock(sym, nseCsvMap.get(sym));
  }

  const fyersList: CloudFullInstrumentItem[] = [
    ...NSE_CATALOG_INDICES.map((idx) => ({
      id: `FYERS:INDEX:${idx.symbol}`,
      symbol: idx.symbol,
      displayName: idx.displayName,
      assetCategory: 'INDEX' as const,
      baseCurrency: idx.symbol,
      quoteCurrency: 'INR',
      dataProvider: 'FYERS' as const,
      productType: 'INDEX' as const,
      providerPair: idx.pair,
      pipSize: idx.symbol === 'INDIAVIX' ? 0.01 : 0.05,
      pricePrecision: 2,
    })),
    ...nseStockItems,
  ];

  const instruments = [
    ...binSpotList,
    ...binFutList,
    ...finalCdxFut,
    ...finalCdxSpot,
    ...forexList,
    ...fyersList,
  ];

  return {
    ok: true,
    count: instruments.length,
    providers: {
      BINANCE_SPOT: binSpotList.length,
      BINANCE_FUTURES: binFutList.length,
      COINDCX_SPOT: finalCdxSpot.length,
      COINDCX_FUTURES: finalCdxFut.length,
      EXNESS_API: forexList.length,
      FYERS: fyersList.length,
    },
    instruments,
    updatedAtMs: Date.now(),
  };
}

// ============================================================================
// Bulk Watchlist Tickers (Last Price + 24h/Daily % Change across ALL Exchanges)
// ============================================================================

export interface CloudBulkTickersResponse {
  ok: true;
  scope: 'CRYPTO' | 'FOREX' | 'NSE';
  count: number;
  /** Compact tuple `[price, changePct | null]` keyed by instrumentId / provider:symbol */
  tickers: Record<string, [number, number | null]>;
  updatedAtMs: number;
}

export const TOP_NSE_WATCHLIST_SYMBOLS: ReadonlyArray<{ id: string; symbol: string }> = [
  { id: 'FYERS:INDEX:NIFTY50', symbol: 'NIFTY50' },
  { id: 'FYERS:INDEX:BANKNIFTY', symbol: 'BANKNIFTY' },
  { id: 'FYERS:INDEX:FINNIFTY', symbol: 'FINNIFTY' },
  { id: 'FYERS:INDEX:MIDCPNIFTY', symbol: 'MIDCPNIFTY' },
  { id: 'FYERS:INDEX:SENSEX', symbol: 'SENSEX' },
  { id: 'FYERS:INDEX:INDIAVIX', symbol: 'INDIAVIX' },
  { id: 'FYERS:STOCK:RELIANCE', symbol: 'RELIANCE' },
  { id: 'FYERS:STOCK:HDFCBANK', symbol: 'HDFCBANK' },
  { id: 'FYERS:STOCK:TCS', symbol: 'TCS' },
  { id: 'FYERS:STOCK:ICICIBANK', symbol: 'ICICIBANK' },
  { id: 'FYERS:STOCK:INFY', symbol: 'INFY' },
  { id: 'FYERS:STOCK:SBIN', symbol: 'SBIN' },
  { id: 'FYERS:STOCK:BHARTIARTL', symbol: 'BHARTIARTL' },
  { id: 'FYERS:STOCK:ITC', symbol: 'ITC' },
  { id: 'FYERS:STOCK:LT', symbol: 'LT' },
  { id: 'FYERS:STOCK:BAJFINANCE', symbol: 'BAJFINANCE' },
  { id: 'FYERS:STOCK:AXISBANK', symbol: 'AXISBANK' },
  { id: 'FYERS:STOCK:KOTAKBANK', symbol: 'KOTAKBANK' },
  { id: 'FYERS:STOCK:HINDUNILVR', symbol: 'HINDUNILVR' },
  { id: 'FYERS:STOCK:SUNPHARMA', symbol: 'SUNPHARMA' },
  { id: 'FYERS:STOCK:MARUTI', symbol: 'MARUTI' },
  { id: 'FYERS:STOCK:M&M', symbol: 'M&M' },
  { id: 'FYERS:STOCK:TATAMOTORS', symbol: 'TATAMOTORS' },
  { id: 'FYERS:STOCK:NTPC', symbol: 'NTPC' },
  { id: 'FYERS:STOCK:ONGC', symbol: 'ONGC' },
  { id: 'FYERS:STOCK:POWERGRID', symbol: 'POWERGRID' },
  { id: 'FYERS:STOCK:TATASTEEL', symbol: 'TATASTEEL' },
  { id: 'FYERS:STOCK:ADANIENT', symbol: 'ADANIENT' },
  { id: 'FYERS:STOCK:ADANIPORTS', symbol: 'ADANIPORTS' },
  { id: 'FYERS:STOCK:HCLTECH', symbol: 'HCLTECH' },
  { id: 'FYERS:STOCK:WIPRO', symbol: 'WIPRO' },
  { id: 'FYERS:STOCK:TITAN', symbol: 'TITAN' },
  { id: 'FYERS:STOCK:ASIANPAINT', symbol: 'ASIANPAINT' },
  { id: 'FYERS:STOCK:TRENT', symbol: 'TRENT' },
];

export async function fetchCloudBulkTickers(
  scopeRaw: string,
  fetchFn: FetchLike = (input, init) => fetch(input, init),
  env?: WorkerEnv,
): Promise<CloudBulkTickersResponse> {
  const upper = String(scopeRaw || 'CRYPTO').trim().toUpperCase();
  const scope: 'CRYPTO' | 'FOREX' | 'NSE' =
    upper === 'FOREX' ? 'FOREX' : upper === 'NSE' ? 'NSE' : 'CRYPTO';
  const tickers: Record<string, [number, number | null]> = {};

  if (scope === 'CRYPTO') {
    const [bybitSpot, bybitLinear, coinDcxArr, coinDcxFutRt] = await Promise.all([
      fetchJsonQuick<{
        retCode?: number;
        result?: { list?: Array<{ symbol?: string; lastPrice?: string; price24hPcnt?: string }> };
      }>(fetchFn, 'https://api.bybit.com/v5/market/tickers?category=spot', 4_500),
      fetchJsonQuick<{
        retCode?: number;
        result?: { list?: Array<{ symbol?: string; lastPrice?: string; price24hPcnt?: string }> };
      }>(fetchFn, 'https://api.bybit.com/v5/market/tickers?category=linear', 4_500),
      fetchJsonQuick<Array<{ market?: string; last_price?: string; change_24_hour?: string }>>(
        fetchFn,
        'https://api.coindcx.com/exchange/ticker',
        4_500,
      ),
      fetchJsonQuick<{
        prices?: Record<string, { ls?: number | string; pc?: number | string; mp?: number | string }>;
      }>(
        fetchFn,
        'https://public.coindcx.com/market_data/v3/current_prices/futures/rt',
        4_500,
      ),
    ]);

    // 1. Bybit Spot -> Binance Spot + CoinDCX Spot fallback
    if (Array.isArray(bybitSpot?.result?.list)) {
      for (const row of bybitSpot.result.list) {
        const sym = String(row.symbol || '').trim().toUpperCase();
        const px = Number(row.lastPrice);
        if (!sym || !Number.isFinite(px) || px <= 0) continue;
        const pcntRaw = Number(row.price24hPcnt);
        const pct = Number.isFinite(pcntRaw) ? Number((pcntRaw * 100).toFixed(2)) : null;
        const entry: [number, number | null] = [px, pct];
        tickers[`BINANCE_SPOT:${sym}`] = entry;
        tickers[`BINANCE:SPOT:${sym}`] = entry;
        tickers[`COINDCX_SPOT:${sym}`] = entry;
        tickers[`COINDCX:SPOT:${sym}`] = entry;
      }
    }

    // 2. Bybit Linear -> Binance Futures + CoinDCX Futures
    if (Array.isArray(bybitLinear?.result?.list)) {
      for (const row of bybitLinear.result.list) {
        const sym = String(row.symbol || '').trim().toUpperCase();
        const px = Number(row.lastPrice);
        if (!sym || !Number.isFinite(px) || px <= 0) continue;
        const pcntRaw = Number(row.price24hPcnt);
        const pct = Number.isFinite(pcntRaw) ? Number((pcntRaw * 100).toFixed(2)) : null;
        const entry: [number, number | null] = [px, pct];
        tickers[`BINANCE_FUTURES:${sym}`] = entry;
        tickers[`BINANCE:FUTURES:${sym}`] = entry;
        tickers[`COINDCX_FUTURES:${sym}`] = entry;
        tickers[`COINDCX:FUTURES:${sym}`] = entry;
      }
    }

    // 3. CoinDCX native ticker (ALL 960+ CoinDCX Spot + INR pairs like BTCINR, ETHINR + exact Binance Spot mirror!)
    if (Array.isArray(coinDcxArr)) {
      for (const row of coinDcxArr) {
        const sym = String(row.market || '').trim().toUpperCase();
        const px = Number(row.last_price);
        if (!sym || !Number.isFinite(px) || px <= 0) continue;
        const chgRaw = Number(row.change_24_hour);
        const pct = Number.isFinite(chgRaw) ? Number(chgRaw.toFixed(2)) : null;
        const entry: [number, number | null] = [px, pct];
        tickers[`COINDCX_SPOT:${sym}`] = entry;
        tickers[`COINDCX:SPOT:${sym}`] = entry;
        if (sym.endsWith('USDT') && !tickers[`BINANCE_SPOT:${sym}`]) {
          tickers[`BINANCE_SPOT:${sym}`] = entry;
          tickers[`BINANCE:SPOT:${sym}`] = entry;
        }
      }
    }

    // 4. CoinDCX native Futures RT ticker (ALL 508 CoinDCX Futures contracts including commodities & exclusive pairs)
    if (coinDcxFutRt?.prices && typeof coinDcxFutRt.prices === 'object') {
      for (const [pair, row] of Object.entries(coinDcxFutRt.prices)) {
        if (!row) continue;
        const parsed = parseCoinDcxPairParts(pair);
        const sym = parsed.symbol;
        const px = Number(row.ls ?? row.mp);
        if (!sym || !Number.isFinite(px) || px <= 0) continue;
        const chgRaw = Number(row.pc);
        const pct = Number.isFinite(chgRaw) ? Number(chgRaw.toFixed(2)) : null;
        const entry: [number, number | null] = [px, pct];
        tickers[`COINDCX_FUTURES:${sym}`] = entry;
        tickers[`COINDCX:FUTURES:${sym}`] = entry;
      }
    }

    return { ok: true, scope, count: Object.keys(tickers).length, tickers, updatedAtMs: Date.now() };
  }

  if (scope === 'FOREX') {
    await Promise.allSettled(
      Array.from(FOREX_CATALOG_BY_SYMBOL.values()).map(async (f) => {
        try {
          if (f.binanceSpotSymbol) {
            const bybit = await fetchJsonQuick<{
              result?: { list?: Array<{ lastPrice?: string; price24hPcnt?: string }> };
            }>(
              fetchFn,
              `https://api.bybit.com/v5/market/tickers?category=spot&symbol=${encodeURIComponent(f.binanceSpotSymbol)}`,
              3_500,
            );
            const item = bybit?.result?.list?.[0];
            const px = Number(item?.lastPrice);
            const pcnt = Number(item?.price24hPcnt);
            if (Number.isFinite(px) && px > 0) {
              tickers[f.id] = [Number(px.toFixed(f.pricePrecision)), Number.isFinite(pcnt) ? Number((pcnt * 100).toFixed(2)) : null];
            }
            return;
          }

          if (f.symbol === 'XAUUSD' || f.symbol === 'XAGUSD') {
            const ySym = f.symbol === 'XAUUSD' ? 'GC=F' : 'SI=F';
            const [sq, yh] = await Promise.all([
              fetchJsonQuick<Array<{ spreadProfilePrices?: Array<{ bid?: number; ask?: number }> }>>(
                fetchFn,
                `https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${f.swissquotePair}`,
                3_500,
              ),
              fetchYahooChartRaw(ySym, '1d', '5d', fetchFn).catch(() => null),
            ]);
            const sp = sq?.[0]?.spreadProfilePrices?.[0];
            const mid =
              typeof sp?.bid === 'number' && typeof sp?.ask === 'number'
                ? Number(((sp.bid + sp.ask) / 2).toFixed(f.pricePrecision))
                : null;
            const yPrice = yh?.meta?.regularMarketPrice;
            const yPrev = yh?.meta?.chartPreviousClose ?? yh?.meta?.previousClose;
            const pct =
              typeof yPrice === 'number' && typeof yPrev === 'number' && yPrev > 0
                ? Number((((yPrice - yPrev) / yPrev) * 100).toFixed(2))
                : null;
            const finalPx = mid ?? (typeof yPrice === 'number' && yPrice > 0 ? Number(yPrice.toFixed(f.pricePrecision)) : null);
            if (finalPx !== null && finalPx > 0) {
              tickers[f.id] = [finalPx, pct];
            }
            return;
          }

          const yahooSym = f.symbol === 'USOIL' ? 'CL=F' : `${f.symbol}=X`;
          const raw = await fetchYahooChartRaw(yahooSym, '1d', '5d', fetchFn);
          if (!raw) return;
          const validCloses = raw.close.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0);
          const price =
            typeof raw.meta.regularMarketPrice === 'number' && raw.meta.regularMarketPrice > 0
              ? raw.meta.regularMarketPrice
              : validCloses[validCloses.length - 1] ?? 0;
          const prev =
            typeof raw.meta.previousClose === 'number' && raw.meta.previousClose > 0
              ? raw.meta.previousClose
              : typeof raw.meta.chartPreviousClose === 'number' && raw.meta.chartPreviousClose > 0
                ? raw.meta.chartPreviousClose
                : validCloses.length >= 2
                  ? validCloses[validCloses.length - 2]
                  : 0;
          if (Number.isFinite(price) && price > 0) {
            const pct = prev > 0 ? Number((((price - prev) / prev) * 100).toFixed(2)) : null;
            tickers[f.id] = [Number(price.toFixed(f.pricePrecision)), pct];
          }
        } catch {
          // Non-fatal single pair miss
        }
      }),
    );

    return { ok: true, scope, count: Object.keys(tickers).length, tickers, updatedAtMs: Date.now() };
  }

  // scope === 'NSE'
  // Priority 1: Fetch all 34 NSE watchlist quotes in ONE live FYERS API v3 call when Central Hub is connected
  if (env) {
    try {
      const fyersMap = await fetchFyersCentralBulkQuotes(
        env,
        TOP_NSE_WATCHLIST_SYMBOLS.map((i) => i.symbol),
        fetchFn,
      );
      if (fyersMap && fyersMap.size > 0) {
        for (const item of TOP_NSE_WATCHLIST_SYMBOLS) {
          const canonical = resolveFyersSymbolFromCloud(item.symbol);
          const q = fyersMap.get(canonical);
          if (q) {
            tickers[item.id] = q;
          }
        }
        if (Object.keys(tickers).length >= 5) {
          return { ok: true, scope, count: Object.keys(tickers).length, tickers, updatedAtMs: Date.now() };
        }
      }
    } catch {
      // Fall back cleanly to Yahoo Finance basket
    }
  }

  await Promise.allSettled(
    TOP_NSE_WATCHLIST_SYMBOLS.map(async (item) => {
      try {
        const yahooSym = resolveYahooNseSymbol(item.symbol);
        const raw = await fetchYahooChartRaw(yahooSym, '1d', '5d', fetchFn);
        if (!raw) return;
        const validCloses = raw.close.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0);
        const price =
          typeof raw.meta.regularMarketPrice === 'number' && raw.meta.regularMarketPrice > 0
            ? raw.meta.regularMarketPrice
            : validCloses[validCloses.length - 1] ?? 0;
        const prev =
          typeof raw.meta.previousClose === 'number' && raw.meta.previousClose > 0
            ? raw.meta.previousClose
            : typeof raw.meta.chartPreviousClose === 'number' && raw.meta.chartPreviousClose > 0
              ? raw.meta.chartPreviousClose
              : validCloses.length >= 2
                ? validCloses[validCloses.length - 2]
                : 0;
        if (Number.isFinite(price) && price > 0) {
          const pct = prev > 0 ? Number((((price - prev) / prev) * 100).toFixed(2)) : null;
          tickers[item.id] = [Number(price.toFixed(2)), pct];
        }
      } catch {
        // Non-fatal single symbol miss
      }
    }),
  );

  return { ok: true, scope, count: Object.keys(tickers).length, tickers, updatedAtMs: Date.now() };
}
