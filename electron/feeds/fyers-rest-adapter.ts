/**
 * Pure TypeScript FYERS (NSE & BSE) HTTP REST Market Data Adapter (Zero WebSockets, Zero Python).
 *
 * Official Public Symbol Master (Zero Auth):
 *  - https://public.fyers.in/sym_details/NSE_CM.csv  (All ~2,800 NSE Cash Equities + NSE Indices)
 *  - https://public.fyers.in/sym_details/BSE_CM.csv  (SENSEX & BANKEX Indices)
 *  - https://public.fyers.in/sym_details/NSE_FO.csv  (Active NSE Futures + lazy-indexed Options search)
 *
 * Market Data Modes (HTTP REST only):
 *  1. Official Authenticated FYERS API v3 (`https://api-t1.fyers.in/data/history`, `/data/depth`, `/api/v3/profile`)
 *     when `appId` + `accessToken` are configured in Account -> FYERS Settings (DPAPI encrypted).
 *     Supports real-time NSE/BSE Equities, Indices, Futures, Options, and live 5-level L2 Market Depth.
 *  2. Zero-Auth Public NSE/BSE REST Fallback (Yahoo Finance `.NS` / `^NSEI` / `^NSEBANK` / `^BSESN` / `^INDIAVIX`)
 *     so all NSE Indices & ~2,800 NSE Stocks chart immediately with real OHLCV data before OAuth login.
 */

import crypto from 'crypto';
import type { StoredCandle, TimeSalesTick } from '../storage/types';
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

export interface FyersCredentials {
  appId?: string;
  accessToken?: string;
  fyersId?: string;
  secretKey?: string;
  pin?: string;
  totpKey?: string;
  redirectUri?: string;
}

function decodeBase32(secret: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const idx = alphabet.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpCode(base32Secret: string, nowMs: number = Date.now()): string {
  const key = decodeBase32(base32Secret);
  if (key.length === 0) {
    throw new Error('Invalid TOTP 2FA secret key (must be Base32).');
  }
  const counter = Math.floor(nowMs / 1000 / 30);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return String(code).padStart(6, '0');
}

export interface FyersRestAdapterOptions {
  fyersApiBaseUrl?: string;
  symbolMasterBaseUrl?: string;
  yahooBaseUrls?: string[];
  timeoutMs?: number;
  fetchFn?: FeedFetchFn;
  getCredentials?: () => FyersCredentials | null;
  onTokenRefreshed?: (token: string, expiresAtIso: string) => void;
}

export function normalizeFyersAppId(raw: string): string {
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned) return '';
  return cleaned.includes('-') ? cleaned : `${cleaned}-100`;
}

export function computeNextFyersTokenExpiryIso(nowMs: number = Date.now()): string {
  // FYERS daily tokens expire at 06:00 IST (00:30 UTC) the next trading morning
  const d = new Date(nowMs);
  const nextExpiry = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 30, 0, 0);
  const targetMs = nextExpiry <= nowMs ? nextExpiry + 86_400_000 : nextExpiry;
  return new Date(targetMs).toISOString();
}

const DEFAULT_FYERS_API_BASE_URL = 'https://api-t1.fyers.in';
const DEFAULT_SYMBOL_MASTER_BASE_URL = 'https://public.fyers.in/sym_details';
const DEFAULT_YAHOO_BASE_URLS = [
  'https://query1.finance.yahoo.com',
  'https://query2.finance.yahoo.com',
];

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface CoreIndexDef {
  idKey: string;
  symbol: string;
  displayName: string;
  fyersSymbol: string;
  yahooSymbol: string | null;
  pipSize: number;
}

const CORE_INDIAN_INDICES: ReadonlyArray<CoreIndexDef> = [
  { idKey: 'NIFTY50', symbol: 'NIFTY 50', displayName: 'NIFTY 50 Index', fyersSymbol: 'NSE:NIFTY50-INDEX', yahooSymbol: '^NSEI', pipSize: 0.05 },
  { idKey: 'BANKNIFTY', symbol: 'BANKNIFTY', displayName: 'NIFTY Bank Index', fyersSymbol: 'NSE:NIFTYBANK-INDEX', yahooSymbol: '^NSEBANK', pipSize: 0.05 },
  { idKey: 'FINNIFTY', symbol: 'FINNIFTY', displayName: 'NIFTY Financial Services Index', fyersSymbol: 'NSE:FINNIFTY-INDEX', yahooSymbol: 'NIFTY_FIN_SERVICE.NS', pipSize: 0.05 },
  { idKey: 'MIDCPNIFTY', symbol: 'MIDCPNIFTY', displayName: 'NIFTY Midcap Select Index', fyersSymbol: 'NSE:MIDCPNIFTY-INDEX', yahooSymbol: '^NSEMDCP50', pipSize: 0.05 },
  { idKey: 'NIFTYNXT50', symbol: 'NIFTY NEXT 50', displayName: 'NIFTY Next 50 Index', fyersSymbol: 'NSE:NIFTYNXT50-INDEX', yahooSymbol: '^NSMIDCP', pipSize: 0.05 },
  { idKey: 'SENSEX', symbol: 'SENSEX', displayName: 'BSE SENSEX 30 Index', fyersSymbol: 'BSE:SENSEX-INDEX', yahooSymbol: '^BSESN', pipSize: 0.05 },
  { idKey: 'BANKEX', symbol: 'BANKEX', displayName: 'BSE BANKEX Index', fyersSymbol: 'BSE:BANKEX-INDEX', yahooSymbol: null, pipSize: 0.05 },
  { idKey: 'INDIAVIX', symbol: 'INDIAVIX', displayName: 'India VIX Volatility Index', fyersSymbol: 'NSE:INDIAVIX-INDEX', yahooSymbol: '^INDIAVIX', pipSize: 0.01 },
  { idKey: 'NIFTY100', symbol: 'NIFTY 100', displayName: 'NIFTY 100 Index', fyersSymbol: 'NSE:NIFTY100-INDEX', yahooSymbol: '^CNX100', pipSize: 0.05 },
  { idKey: 'NIFTY200', symbol: 'NIFTY 200', displayName: 'NIFTY 200 Index', fyersSymbol: 'NSE:NIFTY200-INDEX', yahooSymbol: '^CNX200', pipSize: 0.05 },
  { idKey: 'NIFTY500', symbol: 'NIFTY 500', displayName: 'NIFTY 500 Index', fyersSymbol: 'NSE:NIFTY500-INDEX', yahooSymbol: '^CRSLDX', pipSize: 0.05 },
  { idKey: 'NIFTYIT', symbol: 'NIFTY IT', displayName: 'NIFTY IT Index', fyersSymbol: 'NSE:NIFTYIT-INDEX', yahooSymbol: '^CNXIT', pipSize: 0.05 },
  { idKey: 'NIFTYAUTO', symbol: 'NIFTY AUTO', displayName: 'NIFTY Auto Index', fyersSymbol: 'NSE:NIFTYAUTO-INDEX', yahooSymbol: '^CNXAUTO', pipSize: 0.05 },
  { idKey: 'NIFTYPHARMA', symbol: 'NIFTY PHARMA', displayName: 'NIFTY Pharma Index', fyersSymbol: 'NSE:NIFTYPHARMA-INDEX', yahooSymbol: '^CNXPHARMA', pipSize: 0.05 },
  { idKey: 'NIFTYFMCG', symbol: 'NIFTY FMCG', displayName: 'NIFTY FMCG Index', fyersSymbol: 'NSE:NIFTYFMCG-INDEX', yahooSymbol: '^CNXFMCG', pipSize: 0.05 },
  { idKey: 'NIFTYMETAL', symbol: 'NIFTY METAL', displayName: 'NIFTY Metal Index', fyersSymbol: 'NSE:NIFTYMETAL-INDEX', yahooSymbol: '^CNXMETAL', pipSize: 0.05 },
  { idKey: 'NIFTYENERGY', symbol: 'NIFTY ENERGY', displayName: 'NIFTY Energy Index', fyersSymbol: 'NSE:NIFTYENERGY-INDEX', yahooSymbol: '^CNXENERGY', pipSize: 0.05 },
];

const CORE_INDEX_BY_KEY = new Map<string, CoreIndexDef>();
for (const idx of CORE_INDIAN_INDICES) {
  CORE_INDEX_BY_KEY.set(idx.idKey, idx);
  CORE_INDEX_BY_KEY.set(idx.symbol.toUpperCase(), idx);
  CORE_INDEX_BY_KEY.set(idx.symbol.replace(/\s+/g, '').toUpperCase(), idx);
  CORE_INDEX_BY_KEY.set(idx.fyersSymbol.toUpperCase(), idx);
}
const nifty50Def = CORE_INDEX_BY_KEY.get('NIFTY50');
if (nifty50Def) {
  CORE_INDEX_BY_KEY.set('NIFTY', nifty50Def);
}
const bankNiftyDef = CORE_INDEX_BY_KEY.get('BANKNIFTY');
if (bankNiftyDef) {
  CORE_INDEX_BY_KEY.set('NIFTYBANK', bankNiftyDef);
  CORE_INDEX_BY_KEY.set('NIFTY BANK', bankNiftyDef);
}

const CORE_NSE_STOCKS: ReadonlyArray<{ symbol: string; name: string }> = [
  { symbol: 'RELIANCE', name: 'Reliance Industries Ltd' },
  { symbol: 'TCS', name: 'Tata Consultancy Services Ltd' },
  { symbol: 'HDFCBANK', name: 'HDFC Bank Ltd' },
  { symbol: 'ICICIBANK', name: 'ICICI Bank Ltd' },
  { symbol: 'INFY', name: 'Infosys Ltd' },
  { symbol: 'SBIN', name: 'State Bank of India' },
  { symbol: 'BHARTIARTL', name: 'Bharti Airtel Ltd' },
  { symbol: 'ITC', name: 'ITC Ltd' },
  { symbol: 'MARUTI', name: 'Maruti Suzuki India Ltd' },
  { symbol: 'BAJFINANCE', name: 'Bajaj Finance Ltd' },
  { symbol: 'LT', name: 'Larsen & Toubro Ltd' },
  { symbol: 'AXISBANK', name: 'Axis Bank Ltd' },
  { symbol: 'KOTAKBANK', name: 'Kotak Mahindra Bank Ltd' },
  { symbol: 'HINDUNILVR', name: 'Hindustan Unilever Ltd' },
  { symbol: 'SUNPHARMA', name: 'Sun Pharmaceutical Industries Ltd' },
  { symbol: 'TITAN', name: 'Titan Company Ltd' },
  { symbol: 'ADANIENT', name: 'Adani Enterprises Ltd' },
  { symbol: 'ADANIPORTS', name: 'Adani Ports & SEZ Ltd' },
  { symbol: 'ASIANPAINT', name: 'Asian Paints Ltd' },
  { symbol: 'HCLTECH', name: 'HCL Technologies Ltd' },
  { symbol: 'WIPRO', name: 'Wipro Ltd' },
  { symbol: 'M&M', name: 'Mahindra & Mahindra Ltd' },
  { symbol: 'NTPC', name: 'NTPC Ltd' },
  { symbol: 'POWERGRID', name: 'Power Grid Corp of India Ltd' },
  { symbol: 'TATASTEEL', name: 'Tata Steel Ltd' },
];

export interface FyersTarget {
  instrumentId: string;
  provider: 'FYERS';
  productType: 'STOCK' | 'INDEX' | 'FUTURES' | 'OPTIONS';
  assetCategory: 'STOCK' | 'INDEX' | 'OPTIONS';
  symbol: string;
  fyersSymbol: string;
  yahooSymbol: string | null;
}

interface TimeframePlan {
  fyersResolution: string;
  yahooInterval: string;
  yahooRange: string;
  maxYahooLookbackMs: number;
  fyersLookbackDays: number;
  sourceBucketMs: number;
  targetBucketMs: number;
  fyersNeedsResample: boolean;
  yahooNeedsResample: boolean;
}

const FYERS_TIMEFRAME_PLANS: Record<string, TimeframePlan> = {
  '1m': { fyersResolution: '1', yahooInterval: '1m', yahooRange: '5d', maxYahooLookbackMs: 6 * 86_400_000, fyersLookbackDays: 5, sourceBucketMs: 60_000, targetBucketMs: 60_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '3m': { fyersResolution: '3', yahooInterval: '1m', yahooRange: '5d', maxYahooLookbackMs: 6 * 86_400_000, fyersLookbackDays: 10, sourceBucketMs: 60_000, targetBucketMs: 180_000, fyersNeedsResample: false, yahooNeedsResample: true },
  '5m': { fyersResolution: '5', yahooInterval: '5m', yahooRange: '1mo', maxYahooLookbackMs: 55 * 86_400_000, fyersLookbackDays: 25, sourceBucketMs: 300_000, targetBucketMs: 300_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '15m': { fyersResolution: '15', yahooInterval: '15m', yahooRange: '1mo', maxYahooLookbackMs: 55 * 86_400_000, fyersLookbackDays: 60, sourceBucketMs: 900_000, targetBucketMs: 900_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '30m': { fyersResolution: '30', yahooInterval: '30m', yahooRange: '1mo', maxYahooLookbackMs: 55 * 86_400_000, fyersLookbackDays: 80, sourceBucketMs: 1_800_000, targetBucketMs: 1_800_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '1h': { fyersResolution: '60', yahooInterval: '60m', yahooRange: '3mo', maxYahooLookbackMs: 700 * 86_400_000, fyersLookbackDays: 95, sourceBucketMs: 3_600_000, targetBucketMs: 3_600_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '2h': { fyersResolution: '120', yahooInterval: '60m', yahooRange: '6mo', maxYahooLookbackMs: 700 * 86_400_000, fyersLookbackDays: 95, sourceBucketMs: 3_600_000, targetBucketMs: 7_200_000, fyersNeedsResample: false, yahooNeedsResample: true },
  '4h': { fyersResolution: '240', yahooInterval: '60m', yahooRange: '6mo', maxYahooLookbackMs: 700 * 86_400_000, fyersLookbackDays: 95, sourceBucketMs: 3_600_000, targetBucketMs: 14_400_000, fyersNeedsResample: false, yahooNeedsResample: true },
  '6h': { fyersResolution: '60', yahooInterval: '60m', yahooRange: '1y', maxYahooLookbackMs: 700 * 86_400_000, fyersLookbackDays: 95, sourceBucketMs: 3_600_000, targetBucketMs: 21_600_000, fyersNeedsResample: true, yahooNeedsResample: true },
  '8h': { fyersResolution: '60', yahooInterval: '60m', yahooRange: '1y', maxYahooLookbackMs: 700 * 86_400_000, fyersLookbackDays: 95, sourceBucketMs: 3_600_000, targetBucketMs: 28_800_000, fyersNeedsResample: true, yahooNeedsResample: true },
  '12h': { fyersResolution: '60', yahooInterval: '60m', yahooRange: '1y', maxYahooLookbackMs: 700 * 86_400_000, fyersLookbackDays: 95, sourceBucketMs: 3_600_000, targetBucketMs: 43_200_000, fyersNeedsResample: true, yahooNeedsResample: true },
  '1d': { fyersResolution: 'D', yahooInterval: '1d', yahooRange: '2y', maxYahooLookbackMs: 5 * 365 * 86_400_000, fyersLookbackDays: 360, sourceBucketMs: 86_400_000, targetBucketMs: 86_400_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '1D': { fyersResolution: 'D', yahooInterval: '1d', yahooRange: '2y', maxYahooLookbackMs: 5 * 365 * 86_400_000, fyersLookbackDays: 360, sourceBucketMs: 86_400_000, targetBucketMs: 86_400_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '3d': { fyersResolution: 'D', yahooInterval: '1d', yahooRange: '5y', maxYahooLookbackMs: 5 * 365 * 86_400_000, fyersLookbackDays: 360, sourceBucketMs: 86_400_000, targetBucketMs: 259_200_000, fyersNeedsResample: true, yahooNeedsResample: true },
  '3D': { fyersResolution: 'D', yahooInterval: '1d', yahooRange: '5y', maxYahooLookbackMs: 5 * 365 * 86_400_000, fyersLookbackDays: 360, sourceBucketMs: 86_400_000, targetBucketMs: 259_200_000, fyersNeedsResample: true, yahooNeedsResample: true },
  '1w': { fyersResolution: 'D', yahooInterval: '1wk', yahooRange: '5y', maxYahooLookbackMs: 10 * 365 * 86_400_000, fyersLookbackDays: 365, sourceBucketMs: 604_800_000, targetBucketMs: 604_800_000, fyersNeedsResample: true, yahooNeedsResample: false },
  '1W': { fyersResolution: 'D', yahooInterval: '1wk', yahooRange: '5y', maxYahooLookbackMs: 10 * 365 * 86_400_000, fyersLookbackDays: 365, sourceBucketMs: 604_800_000, targetBucketMs: 604_800_000, fyersNeedsResample: true, yahooNeedsResample: false },
  '1M': { fyersResolution: 'D', yahooInterval: '1mo', yahooRange: '10y', maxYahooLookbackMs: 20 * 365 * 86_400_000, fyersLookbackDays: 365, sourceBucketMs: 2_592_000_000, targetBucketMs: 2_592_000_000, fyersNeedsResample: true, yahooNeedsResample: false },
};

export function resolveFyersTarget(instrumentIdOrSymbol: string): FyersTarget {
  const raw = String(instrumentIdOrSymbol || '').trim().toUpperCase();

  // Direct match against known core indices (e.g. 'FYERS:INDEX:NIFTY50', 'NIFTY 50', 'NSE:NIFTY50-INDEX')
  const strippedAny = raw
    .replace(/^FYERS:(?:INDEX|STOCK|EQUITY|FUTURES|OPTIONS):/i, '')
    .replace(/^(?:NSE|BSE):/i, '')
    .replace(/-(?:EQ|INDEX)$/i, '');

  const coreIdx =
    CORE_INDEX_BY_KEY.get(raw) ??
    CORE_INDEX_BY_KEY.get(strippedAny) ??
    CORE_INDEX_BY_KEY.get(strippedAny.replace(/\s+/g, ''));

  if (
    coreIdx &&
    !raw.startsWith('FYERS:FUTURES:') &&
    !raw.startsWith('FYERS:OPTIONS:') &&
    !/(?:FUT|CE|PE)$/.test(strippedAny)
  ) {
    return {
      instrumentId: `FYERS:INDEX:${coreIdx.idKey}`,
      provider: 'FYERS',
      productType: 'INDEX',
      assetCategory: 'INDEX',
      symbol: coreIdx.symbol,
      fyersSymbol: coreIdx.fyersSymbol,
      yahooSymbol: coreIdx.yahooSymbol,
    };
  }

  // Explicit FYERS:OPTIONS:* or option contract syntax
  if (raw.startsWith('FYERS:OPTIONS:') || (/^(?:NSE|BSE):/.test(raw) && /\d+(?:CE|PE)$/.test(raw))) {
    const clean = raw
      .replace(/^FYERS:OPTIONS:/i, '')
      .replace(/^(?:NSE|BSE):/i, '');
    const exchangePrefix = raw.startsWith('BSE:') ? 'BSE' : 'NSE';
    return {
      instrumentId: `FYERS:OPTIONS:${clean}`,
      provider: 'FYERS',
      productType: 'OPTIONS',
      assetCategory: 'OPTIONS',
      symbol: clean,
      fyersSymbol: `${exchangePrefix}:${clean}`,
      yahooSymbol: null,
    };
  }

  // Explicit FYERS:FUTURES:* or *FUT syntax
  if (raw.startsWith('FYERS:FUTURES:') || (/^(?:NSE|BSE):/.test(raw) && /FUT$/.test(raw))) {
    const clean = raw
      .replace(/^FYERS:FUTURES:/i, '')
      .replace(/^(?:NSE|BSE):/i, '');
    const exchangePrefix = raw.startsWith('BSE:') ? 'BSE' : 'NSE';
    const isIdx = /^(?:NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|SENSEX|BANKEX)/.test(clean);
    return {
      instrumentId: `FYERS:FUTURES:${clean}`,
      provider: 'FYERS',
      productType: 'FUTURES',
      assetCategory: isIdx ? 'INDEX' : 'STOCK',
      symbol: clean,
      fyersSymbol: `${exchangePrefix}:${clean}`,
      yahooSymbol: null,
    };
  }

  // Explicit FYERS:INDEX:* or *-INDEX
  if (raw.startsWith('FYERS:INDEX:') || raw.endsWith('-INDEX')) {
    const cleanKey = strippedAny.replace(/\s+/g, '');
    const exchangePrefix = raw.startsWith('BSE:') ? 'BSE' : 'NSE';
    return {
      instrumentId: `FYERS:INDEX:${cleanKey}`,
      provider: 'FYERS',
      productType: 'INDEX',
      assetCategory: 'INDEX',
      symbol: strippedAny,
      fyersSymbol: raw.includes(':') && raw.endsWith('-INDEX') ? raw : `${exchangePrefix}:${cleanKey}-INDEX`,
      yahooSymbol: coreIdx?.yahooSymbol ?? null,
    };
  }

  // Default: NSE/BSE Stock Equity
  const cleanSym = strippedAny || 'RELIANCE';
  const exchangePrefix = raw.startsWith('BSE:') ? 'BSE' : 'NSE';
  const fyersSymbol =
    raw.startsWith('NSE:') || raw.startsWith('BSE:')
      ? raw
      : `${exchangePrefix}:${cleanSym}-EQ`;
  const yahooSuffix = exchangePrefix === 'BSE' ? '.BO' : '.NS';
  return {
    instrumentId: `FYERS:STOCK:${cleanSym}`,
    provider: 'FYERS',
    productType: 'STOCK',
    assetCategory: 'STOCK',
    symbol: cleanSym,
    fyersSymbol,
    yahooSymbol: `${cleanSym}${yahooSuffix}`,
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

function parseTickSize(raw: string | undefined, fallback = 0.05): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n <= 10 ? n : fallback;
}

function precisionFromTick(tick: number): number {
  if (tick >= 1) return 0;
  if (tick >= 0.1) return 1;
  return 2;
}

function formatTitleCase(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\b([A-Z])([A-Z]+)\b/g, (_m, a: string, b: string) =>
      a === 'I' && b === 'TC' ? 'ITC' : `${a}${b.toLowerCase()}`,
    );
}

interface FyersHistoryResponse {
  s?: string;
  code?: number;
  message?: string;
  candles?: Array<[number, number, number, number, number, number]>;
}

interface FyersDepthEntry {
  price?: number;
  volume?: number;
  ord?: number;
}

interface FyersDepthResponse {
  s?: string;
  code?: number;
  message?: string;
  d?: Record<
    string,
    {
      ltp?: number;
      ltq?: number;
      v?: number;
      bids?: FyersDepthEntry[];
      ask?: FyersDepthEntry[];
      asks?: FyersDepthEntry[];
      totalbuyqty?: number;
      totalsellqty?: number;
      ltt?: number;
      tick_Size?: number;
    }
  >;
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number;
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

export class FyersRestAdapter implements MarketFeedAdapter {
  public readonly id = 'FYERS';

  private readonly fyersApiBaseUrl: string;
  private readonly symbolMasterBaseUrl: string;
  private readonly yahooBaseUrls: string[];
  private readonly timeoutMs: number;
  private readonly fetchFn: FeedFetchFn;
  private readonly getCredentials?: () => FyersCredentials | null;
  private readonly onTokenRefreshed?: (token: string, expiresAtIso: string) => void;
  private inFlightTokenRefresh: Promise<string | null> | null = null;
  private lastTokenRefreshAttemptMs = 0;
  private inFlightInstrumentsFetch: Promise<CatalogInstrument[]> | null = null;

  private readonly catalogMetaById = new Map<
    string,
    { fyersSymbol: string; yahooSymbol: string | null; pipSize: number }
  >();
  private readonly lastQuotes = new Map<
    string,
    { price: number; bid: number | null; ask: number | null; updatedAtMs: number }
  >();
  private readonly lastDepthRawCache = new Map<
    string,
    { entry: NonNullable<FyersDepthResponse['d']>[string]; fetchedAtMs: number }
  >();
  private readonly lastTradeState = new Map<
    string,
    { lastVolume: number; lastLtt: number; lastPrice: number; seq: number }
  >();
  private optionsCatalog: CatalogInstrument[] = [];
  private preferredYahooBaseUrl: string | null = null;
  private readonly pollCache = new Map<string, { candles: StoredCandle[]; fetchedAtMs: number }>();

  private status: FeedProviderStatus;

  public resetCircuitBreakers(): void {
    this.preferredYahooBaseUrl = null;
    this.lastTokenRefreshAttemptMs = 0;
  }

  public clearRuntimeCaches(): void {
    this.lastDepthRawCache.clear();
    this.lastTradeState.clear();
    this.lastQuotes.clear();
    this.pollCache.clear();
    this.lastTokenRefreshAttemptMs = 0;
  }

  constructor(options: FyersRestAdapterOptions = {}) {
    this.fyersApiBaseUrl = (options.fyersApiBaseUrl ?? DEFAULT_FYERS_API_BASE_URL).replace(/\/+$/, '');
    this.symbolMasterBaseUrl = (options.symbolMasterBaseUrl ?? DEFAULT_SYMBOL_MASTER_BASE_URL).replace(/\/+$/, '');
    this.yahooBaseUrls =
      options.yahooBaseUrls && options.yahooBaseUrls.length > 0
        ? options.yahooBaseUrls.map((u) => u.replace(/\/+$/, ''))
        : [...DEFAULT_YAHOO_BASE_URLS];
    this.timeoutMs = Math.max(2_000, options.timeoutMs ?? 6_000);
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.getCredentials = options.getCredentials;
    this.onTokenRefreshed = options.onTokenRefreshed;

    const defaults = this.getDefaultInstruments();
    this.hydrateCatalog(defaults);

    this.status = {
      provider: 'FYERS',
      productType: 'STOCK',
      transport: 'HTTP_REST',
      status: 'READY',
      endpoint: this.fyersApiBaseUrl,
      instrumentCount: defaults.length,
      lastSyncAt: null,
      lastError: null,
      requestsSucceeded: 0,
      requestsFailed: 0,
    };
  }

  public hydrateCatalog(instruments: readonly CatalogInstrument[]): void {
    for (const inst of instruments) {
      if (inst.dataProvider !== 'FYERS') continue;
      const yahooSymbol =
        inst.providerPair && !inst.providerPair.startsWith('NSE:') && !inst.providerPair.startsWith('BSE:')
          ? inst.providerPair
          : resolveFyersTarget(inst.id).yahooSymbol;
      this.catalogMetaById.set(inst.id.toUpperCase(), {
        fyersSymbol: inst.providerSymbol || resolveFyersTarget(inst.id).fyersSymbol,
        yahooSymbol,
        pipSize: inst.pipSize || 0.05,
      });
    }
  }

  public canHandle(instrumentIdOrSymbol: string, productType?: string): boolean {
    const raw = String(instrumentIdOrSymbol || '').trim().toUpperCase();
    if (!raw) return false;
    if (raw.startsWith('FYERS:') || raw.startsWith('NSE:') || raw.startsWith('BSE:')) {
      return true;
    }
    if (productType && ['STOCK', 'INDEX', 'OPTIONS'].includes(productType.trim().toUpperCase())) {
      return !raw.includes(':');
    }
    if (!raw.includes(':') && CORE_INDEX_BY_KEY.has(raw)) {
      return true;
    }
    if (this.catalogMetaById.has(`FYERS:STOCK:${raw}`) || this.catalogMetaById.has(`FYERS:INDEX:${raw}`)) {
      return true;
    }
    return false;
  }

  public getDefaultInstruments(): CatalogInstrument[] {
    const now = new Date().toISOString();
    const out: CatalogInstrument[] = [];

    for (const idx of CORE_INDIAN_INDICES) {
      out.push({
        id: `FYERS:INDEX:${idx.idKey}`,
        symbol: idx.symbol,
        displayName: idx.displayName,
        assetCategory: 'INDEX',
        baseCurrency: idx.idKey,
        quoteCurrency: 'INR',
        dataProvider: 'FYERS',
        productType: 'INDEX',
        providerSymbol: idx.fyersSymbol,
        providerPair: idx.yahooSymbol ?? idx.fyersSymbol,
        marginCurrency: 'INR',
        pipSize: idx.pipSize,
        pricePrecision: 2,
        quantityPrecision: 0,
        isActive: true,
        feedStatus: 'LIVE',
        lastDiscoveredAt: now,
      });
    }

    for (const st of CORE_NSE_STOCKS) {
      out.push({
        id: `FYERS:STOCK:${st.symbol}`,
        symbol: st.symbol,
        displayName: st.name,
        assetCategory: 'STOCK',
        baseCurrency: st.symbol,
        quoteCurrency: 'INR',
        dataProvider: 'FYERS',
        productType: 'STOCK',
        providerSymbol: `NSE:${st.symbol}-EQ`,
        providerPair: `${st.symbol}.NS`,
        marginCurrency: 'INR',
        pipSize: 0.05,
        pricePrecision: 2,
        quantityPrecision: 0,
        isActive: true,
        feedStatus: 'LIVE',
        lastDiscoveredAt: now,
      });
    }

    return out;
  }

  private async requestTextWithTimeout(url: string, customTimeoutMs?: number): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), customTimeoutMs ?? Math.max(this.timeoutMs, 25_000));
    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${url})`);
      }
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestJsonWithTimeout<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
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

  private getAuthHeader(): string | null {
    const creds = this.getCredentials?.();
    const appId = normalizeFyersAppId(creds?.appId ?? '');
    const token = creds?.accessToken?.trim() ?? '';
    if (!appId || !token) return null;
    // FYERS v3 Authorization header format: `<app_id>:<access_token>`
    return token.includes(':') ? token : `${appId}:${token}`;
  }

  private isAuthErrorMessage(msg: string): boolean {
    const lower = msg.toLowerCase();
    return (
      lower.includes('401') ||
      lower.includes('403') ||
      lower.includes('token') ||
      lower.includes('expired') ||
      lower.includes('unauthorized') ||
      lower.includes('-16') ||
      lower.includes('-17') ||
      lower.includes('-8')
    );
  }

  /**
   * Transparently refreshes an expired FYERS v3 daily token via TOTP (deduplicated + 60s cooldown).
   */
  private async tryAutoRefreshAuthHeader(): Promise<string | null> {
    if (this.inFlightTokenRefresh) return this.inFlightTokenRefresh;
    const nowMs = Date.now();
    if (nowMs - this.lastTokenRefreshAttemptMs < 60_000) return null;
    const creds = this.getCredentials?.();
    const appId = normalizeFyersAppId(creds?.appId ?? '');
    if (!appId || !creds?.fyersId || !creds?.secretKey || !creds?.pin || !creds?.totpKey) {
      return null;
    }
    this.lastTokenRefreshAttemptMs = nowMs;
    this.inFlightTokenRefresh = (async () => {
      const res = await this.generateAccessTokenWithTotp({
        appId,
        secretKey: creds.secretKey!,
        fyersId: creds.fyersId!,
        pin: creds.pin!,
        totpKey: creds.totpKey!,
        redirectUri: creds.redirectUri,
      });
      if (res.success && res.accessToken) {
        const expiresAtIso = computeNextFyersTokenExpiryIso();
        this.onTokenRefreshed?.(res.accessToken, expiresAtIso);
        return `${appId}:${res.accessToken}`;
      }
      return null;
    })().finally(() => {
      this.inFlightTokenRefresh = null;
    });
    return this.inFlightTokenRefresh;
  }

  public hasActiveAuth(): boolean {
    return this.getAuthHeader() !== null;
  }

  private async fetchRawDepthEntry(
    fyersSymbol: string,
    authHeader: string,
  ): Promise<NonNullable<FyersDepthResponse['d']>[string] | null> {
    const nowMs = Date.now();
    const cached = this.lastDepthRawCache.get(fyersSymbol);
    if (cached && nowMs - cached.fetchedAtMs < 450) {
      return cached.entry;
    }
    const url = `${this.fyersApiBaseUrl}/data/depth?symbol=${encodeURIComponent(fyersSymbol)}&ohlcv_flag=1`;
    let payload: FyersDepthResponse;
    try {
      payload = await this.requestJsonWithTimeout<FyersDepthResponse>(url, {
        Authorization: authHeader,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (this.isAuthErrorMessage(errMsg)) {
        const refreshedHeader = await this.tryAutoRefreshAuthHeader();
        if (refreshedHeader) {
          payload = await this.requestJsonWithTimeout<FyersDepthResponse>(url, {
            Authorization: refreshedHeader,
          });
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
    if (payload?.s === 'error') {
      const errMsg = payload.message || `FYERS depth error (${payload.code ?? 'ERR'})`;
      if (this.isAuthErrorMessage(errMsg)) {
        const refreshedHeader = await this.tryAutoRefreshAuthHeader();
        if (refreshedHeader) {
          payload = await this.requestJsonWithTimeout<FyersDepthResponse>(url, {
            Authorization: refreshedHeader,
          });
        }
      }
      if (payload?.s === 'error') {
        throw new Error(payload.message || errMsg);
      }
    }
    const entry = payload?.d?.[fyersSymbol] ?? Object.values(payload?.d ?? {})[0] ?? null;
    if (entry) {
      this.lastDepthRawCache.set(fyersSymbol, { entry, fetchedAtMs: nowMs });
    }
    return entry;
  }

  /**
   * Verifies a FYERS v3 access token live against `https://api-t1.fyers.in/api/v3/profile`.
   */
  public async verifyCredentials(creds: FyersCredentials): Promise<{
    success: boolean;
    authenticated: boolean;
    message: string;
    profileName?: string;
    error?: string;
  }> {
    const appId = normalizeFyersAppId(creds.appId ?? '');
    const token = creds.accessToken?.trim() ?? '';
    if (!appId || !token) {
      return {
        success: false,
        authenticated: false,
        message: 'App ID and Access Token are required to verify FYERS API v3 session.',
        error: 'MISSING_CREDENTIALS',
      };
    }
    const authHeader = token.includes(':') ? token : `${appId}:${token}`;
    try {
      const res = await this.requestJsonWithTimeout<{
        s?: string;
        code?: number;
        message?: string;
        data?: { name?: string; fy_id?: string; email_id?: string };
      }>(`${this.fyersApiBaseUrl}/api/v3/profile`, {
        Authorization: authHeader,
      });
      if (res?.s === 'ok' || res?.code === 200) {
        const profileName = res.data?.name || res.data?.fy_id || 'FYERS User';
        return {
          success: true,
          authenticated: true,
          profileName,
          message: `Connected to FYERS API v3 as ${profileName}.`,
        };
      }
      return {
        success: false,
        authenticated: false,
        message: res?.message || 'FYERS rejected the access token.',
        error: res?.message || 'AUTH_FAILED',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        authenticated: false,
        message: `FYERS verification failed: ${msg}`,
        error: msg,
      };
    }
  }

  /**
   * Automated FYERS API v3 TOTP login in pure Node/TypeScript (zero Python dependency).
   * Generates a fresh v3 `access_token` using App ID + Secret Key + FYERS ID + PIN + TOTP 2FA Key.
   */
  public async generateAccessTokenWithTotp(params: {
    appId: string;
    secretKey: string;
    fyersId: string;
    pin: string;
    totpKey: string;
    redirectUri?: string;
  }): Promise<{
    success: boolean;
    accessToken?: string;
    message: string;
    error?: string;
  }> {
    const fullAppId = normalizeFyersAppId(params.appId);
    const secretKey = params.secretKey.trim();
    const fyersId = params.fyersId.trim().toUpperCase();
    const pin = params.pin.trim();
    const totpKey = params.totpKey.trim();

    if (!fullAppId || !secretKey || !fyersId || !pin || !totpKey) {
      return {
        success: false,
        message: 'App ID, Secret Key, FYERS ID, 4-Digit PIN, and TOTP 2FA Key are all required for automated TOTP login.',
        error: 'MISSING_TOTP_FIELDS',
      };
    }

    const postJson = async <T>(
      url: string,
      body: Record<string, unknown>,
      headers: Record<string, string> = {},
    ): Promise<{ data: T; serverDateMs: number | null; status: number }> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const res = await this.fetchFn(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': 'Insiderview-Desktop/1.0',
            ...headers,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const dateHeader = res.headers?.get?.('date');
        const parsedDate = dateHeader ? Date.parse(dateHeader) : Number.NaN;
        const serverDateMs = Number.isFinite(parsedDate) ? parsedDate : null;
        const text = await res.text();
        let parsed: T = {} as T;
        try {
          parsed = text ? (JSON.parse(text) as T) : ({} as T);
        } catch {
          parsed = { message: text.slice(0, 200) } as unknown as T;
        }
        return { data: parsed, serverDateMs, status: res.status };
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      // Step 1: Send login OTP request (also syncs exact FYERS server UTC clock for TOTP)
      const step1 = await postJson<{ s?: string; request_key?: string; message?: string }>(
        'https://api-t2.fyers.in/vagator/v2/send_login_otp_v2',
        {
          fy_id: Buffer.from(fyersId, 'utf8').toString('base64'),
          app_id: '2',
        },
      );
      if (!step1.data?.request_key) {
        return {
          success: false,
          message: `FYERS Step 1 (FYERS ID) failed: ${step1.data?.message || `HTTP ${step1.status}`}`,
          error: step1.data?.message || 'STEP1_FAILED',
        };
      }

      // Step 2: Verify 6-digit TOTP (using FYERS server clock if local clock differs by >15s)
      const clockMs =
        step1.serverDateMs && Math.abs(step1.serverDateMs - Date.now()) > 15_000
          ? step1.serverDateMs
          : Date.now();
      const totpCode = generateTotpCode(totpKey, clockMs);
      const step2 = await postJson<{ s?: string; request_key?: string; message?: string }>(
        'https://api-t2.fyers.in/vagator/v2/verify_otp',
        {
          request_key: step1.data.request_key,
          otp: totpCode,
        },
      );
      if (!step2.data?.request_key) {
        return {
          success: false,
          message: `FYERS Step 2 (TOTP) failed: ${step2.data?.message || 'Invalid TOTP 2FA Key'}`,
          error: step2.data?.message || 'STEP2_TOTP_FAILED',
        };
      }

      // Step 3: Verify 4-digit Trading PIN
      const step3 = await postJson<{
        s?: string;
        message?: string;
        data?: { access_token?: string };
      }>('https://api-t2.fyers.in/vagator/v2/verify_pin_v2', {
        request_key: step2.data.request_key,
        identity_type: 'pin',
        identifier: Buffer.from(pin, 'utf8').toString('base64'),
      });
      const tradeAccessToken = step3.data?.data?.access_token;
      if (!tradeAccessToken) {
        return {
          success: false,
          message: `FYERS Step 3 (PIN) failed: ${step3.data?.message || 'Invalid 4-digit PIN'}`,
          error: step3.data?.message || 'STEP3_PIN_FAILED',
        };
      }

      // Step 4: Request OAuth auth_code via /api/v3/token
      const [appIdPrefix, appTypeRaw] = fullAppId.includes('-')
        ? fullAppId.split('-')
        : [fullAppId, '100'];
      const appType = appTypeRaw || '100';
      const candidateRedirects = Array.from(
        new Set(
          [
            params.redirectUri?.trim(),
            'https://trade.fyers.in/api-login/redirect-uri/index.html',
            'http://127.0.0.1:41937/callback/fyers',
            'http://127.0.0.1:41937',
            'http://127.0.0.1:41937/callback',
            'https://www.google.com',
          ].filter((u): u is string => Boolean(u)),
        ),
      );

      let authCode = '';
      let lastTokenErr = '';
      for (const redirectUri of candidateRedirects) {
        const step4 = await postJson<{ s?: string; Url?: string; message?: string }>(
          `${this.fyersApiBaseUrl}/api/v3/token`,
          {
            fyers_id: fyersId,
            app_id: appIdPrefix,
            redirect_uri: redirectUri,
            appType,
            code_challenge: '',
            state: 'insiderview',
            scope: '',
            nonce: '',
            response_type: 'code',
            create_cookie: true,
          },
          { Authorization: `Bearer ${tradeAccessToken}` },
        );
        if (step4.data?.Url) {
          try {
            const parsedUrl = new URL(step4.data.Url);
            const code = parsedUrl.searchParams.get('auth_code');
            if (code) {
              authCode = code;
              break;
            }
          } catch {
            // try next
          }
        }
        lastTokenErr = step4.data?.message || `HTTP ${step4.status}`;
      }

      if (!authCode) {
        return {
          success: false,
          message: `FYERS Step 4 (App Auth Code) failed: ${lastTokenErr || 'Check App ID & Redirect URL on myapi.fyers.in (use https://trade.fyers.in/api-login/redirect-uri/index.html or http://127.0.0.1:41937).'}`,
          error: lastTokenErr || 'STEP4_AUTHCODE_FAILED',
        };
      }

      // Step 5: Exchange auth_code for final v3 access_token
      const appIdHash = crypto
        .createHash('sha256')
        .update(`${fullAppId}:${secretKey}`, 'utf8')
        .digest('hex');
      const step5 = await postJson<{ s?: string; access_token?: string; message?: string }>(
        `${this.fyersApiBaseUrl}/api/v3/validate-authcode`,
        {
          grant_type: 'authorization_code',
          appIdHash,
          code: authCode,
        },
      );
      const finalToken = step5.data?.access_token;
      if (!finalToken) {
        return {
          success: false,
          message: `FYERS Step 5 (Secret Key) failed: ${step5.data?.message || 'Invalid App Secret Key'}`,
          error: step5.data?.message || 'STEP5_VALIDATE_FAILED',
        };
      }

      return {
        success: true,
        accessToken: finalToken,
        message: 'FYERS v3 access token generated via automated TOTP.',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        message: `FYERS TOTP login error: ${msg}`,
        error: msg,
      };
    }
  }

  /**
   * Fetches official FYERS NSE Cash (Stocks + Indices), BSE Indices, and NSE Futures symbol masters.
   * Option contracts are indexed lazily in memory for `searchOptions(...)` without bloating SQLite.
   */
  public async fetchInstruments(): Promise<CatalogInstrument[]> {
    if (this.inFlightInstrumentsFetch) {
      return this.inFlightInstrumentsFetch;
    }
    this.inFlightInstrumentsFetch = this.executeFetchInstruments().finally(() => {
      this.inFlightInstrumentsFetch = null;
    });
    return this.inFlightInstrumentsFetch;
  }

  private async executeFetchInstruments(): Promise<CatalogInstrument[]> {
    const now = new Date().toISOString();
    const byId = new Map<string, CatalogInstrument>();

    // Always seed core Indian indices & top blue-chips first
    for (const def of this.getDefaultInstruments()) {
      byId.set(def.id, def);
    }

    const [nseCmRes, bseCmRes, nseFoRes] = await Promise.allSettled([
      this.requestTextWithTimeout(`${this.symbolMasterBaseUrl}/NSE_CM.csv`),
      this.requestTextWithTimeout(`${this.symbolMasterBaseUrl}/BSE_CM.csv`),
      this.requestTextWithTimeout(`${this.symbolMasterBaseUrl}/NSE_FO.csv`),
    ]);

    let parsedAny = false;

    if (nseCmRes.status === 'fulfilled') {
      parsedAny = true;
      const lines = nseCmRes.value.split(/\r?\n/);
      for (const line of lines) {
        if (!line) continue;
        const cols = line.split(',');
        if (cols.length < 14) continue;
        const fyersSym = (cols[9] || '').trim().toUpperCase();
        const displayName = formatTitleCase(cols[1] || '');
        const tickSize = parseTickSize(cols[4], 0.05);
        const shortSym = (cols[13] || '').trim().toUpperCase();

        if (fyersSym.startsWith('NSE:') && fyersSym.endsWith('-EQ')) {
          const cleanSym = fyersSym.slice(4, -3) || shortSym;
          if (!cleanSym) continue;
          const id = `FYERS:STOCK:${cleanSym}`;
          byId.set(id, {
            id,
            symbol: cleanSym,
            displayName: displayName || cleanSym,
            assetCategory: 'STOCK',
            baseCurrency: cleanSym,
            quoteCurrency: 'INR',
            dataProvider: 'FYERS',
            productType: 'STOCK',
            providerSymbol: fyersSym,
            providerPair: `${cleanSym}.NS`,
            marginCurrency: 'INR',
            pipSize: tickSize,
            pricePrecision: precisionFromTick(tickSize),
            quantityPrecision: 0,
            isActive: true,
            feedStatus: 'LIVE',
            lastDiscoveredAt: now,
          });
        } else if (fyersSym.startsWith('NSE:') && fyersSym.endsWith('-INDEX')) {
          // Keep core indices + major NIFTY/VIX indices (skip noisy bond NAV indices)
          if (fyersSym.includes('BHARATBOND') || fyersSym.includes('-NAV-')) continue;
          const known = CORE_INDEX_BY_KEY.get(fyersSym);
          const idKey = known?.idKey ?? fyersSym.slice(4, -6);
          const sym = known?.symbol ?? (shortSym || idKey);
          const id = `FYERS:INDEX:${idKey}`;
          if (!byId.has(id)) {
            byId.set(id, {
              id,
              symbol: sym,
              displayName: known?.displayName ?? (displayName || sym),
              assetCategory: 'INDEX',
              baseCurrency: idKey,
              quoteCurrency: 'INR',
              dataProvider: 'FYERS',
              productType: 'INDEX',
              providerSymbol: fyersSym,
              providerPair: known?.yahooSymbol ?? fyersSym,
              marginCurrency: 'INR',
              pipSize: tickSize,
              pricePrecision: precisionFromTick(tickSize),
              quantityPrecision: 0,
              isActive: true,
              feedStatus: 'LIVE',
              lastDiscoveredAt: now,
            });
          }
        }
      }
    }

    if (bseCmRes.status === 'fulfilled') {
      parsedAny = true;
      const lines = bseCmRes.value.split(/\r?\n/);
      for (const line of lines) {
        if (!line || (!line.includes('SENSEX-INDEX') && !line.includes('BANKEX-INDEX'))) continue;
        const cols = line.split(',');
        if (cols.length < 14) continue;
        const fyersSym = (cols[9] || '').trim().toUpperCase();
        const known = CORE_INDEX_BY_KEY.get(fyersSym);
        if (!known) continue;
        const tickSize = parseTickSize(cols[4], 0.05);
        const id = `FYERS:INDEX:${known.idKey}`;
        byId.set(id, {
          id,
          symbol: known.symbol,
          displayName: known.displayName,
          assetCategory: 'INDEX',
          baseCurrency: known.idKey,
          quoteCurrency: 'INR',
          dataProvider: 'FYERS',
          productType: 'INDEX',
          providerSymbol: fyersSym,
          providerPair: known.yahooSymbol ?? fyersSym,
          marginCurrency: 'INR',
          pipSize: tickSize,
          pricePrecision: precisionFromTick(tickSize),
          quantityPrecision: 0,
          isActive: true,
          feedStatus: 'LIVE',
          lastDiscoveredAt: now,
        });
      }
    }

    if (nseFoRes.status === 'fulfilled') {
      parsedAny = true;
      const parsedOptions: CatalogInstrument[] = [];
      const lines = nseFoRes.value.split(/\r?\n/);
      for (const line of lines) {
        if (!line) continue;
        const cols = line.split(',');
        if (cols.length < 14) continue;
        const fyersSym = (cols[9] || '').trim().toUpperCase();
        if (!fyersSym.startsWith('NSE:')) continue;
        const contractSym = fyersSym.slice(4);
        const displayName = (cols[1] || contractSym).trim();
        const tickSize = parseTickSize(cols[4], 0.05);
        const underlying = (cols[13] || '').trim().toUpperCase() || contractSym;

        if (contractSym.endsWith('FUT')) {
          const id = `FYERS:FUTURES:${contractSym}`;
          const isIdx = /^(?:NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY)/.test(underlying);
          byId.set(id, {
            id,
            symbol: contractSym,
            displayName,
            assetCategory: isIdx ? 'INDEX' : 'STOCK',
            baseCurrency: underlying,
            quoteCurrency: 'INR',
            dataProvider: 'FYERS',
            productType: 'FUTURES',
            providerSymbol: fyersSym,
            providerPair: fyersSym,
            marginCurrency: 'INR',
            pipSize: tickSize,
            pricePrecision: precisionFromTick(tickSize),
            quantityPrecision: 0,
            isActive: true,
            feedStatus: 'LIVE',
            lastDiscoveredAt: now,
          });
        } else if (contractSym.endsWith('CE') || contractSym.endsWith('PE')) {
          parsedOptions.push({
            id: `FYERS:OPTIONS:${contractSym}`,
            symbol: contractSym,
            displayName,
            assetCategory: 'OPTIONS',
            baseCurrency: underlying,
            quoteCurrency: 'INR',
            dataProvider: 'FYERS',
            productType: 'OPTIONS',
            providerSymbol: fyersSym,
            providerPair: fyersSym,
            marginCurrency: 'INR',
            pipSize: tickSize,
            pricePrecision: precisionFromTick(tickSize),
            quantityPrecision: 0,
            isActive: true,
            feedStatus: 'LIVE',
            lastDiscoveredAt: now,
          });
        }
      }
      if (parsedOptions.length > 0) {
        this.optionsCatalog = parsedOptions;
      }
    }

    const list = Array.from(byId.values());
    this.hydrateCatalog(list);
    this.status.instrumentCount = list.length;
    this.status.lastSyncAt = now;
    if (parsedAny) {
      this.status.status = 'OK';
      this.status.lastError = null;
      this.status.requestsSucceeded += 1;
    } else {
      this.status.status = 'DEGRADED';
      this.status.lastError = 'Failed to fetch FYERS public symbol master CSVs; using offline seed.';
      this.status.requestsFailed += 1;
    }
    return list;
  }

  /**
   * Fast on-demand search over NSE F&O option contracts from FYERS's official `NSE_FO.csv`.
   */
  public async searchOptions(params?: {
    search?: string;
    underlying?: string;
    limit?: number;
  }): Promise<{
    totalMatches: number;
    count: number;
    totalCatalog: number;
    instruments: CatalogInstrument[];
  }> {
    if (this.optionsCatalog.length === 0) {
      await this.fetchInstruments().catch(() => {});
    }
    const q = (params?.search || '').trim().toUpperCase();
    const und = (params?.underlying || '').trim().toUpperCase();
    const limit = Math.max(1, Math.min(250, Math.floor(params?.limit ?? 80)));

    const matched = this.optionsCatalog.filter((opt) => {
      if (und && opt.baseCurrency !== und) return false;
      if (!q) return true;
      return (
        opt.symbol.includes(q) ||
        opt.displayName.toUpperCase().includes(q) ||
        opt.baseCurrency.includes(q)
      );
    });

    const slice = matched.slice(0, limit);
    return {
      totalMatches: matched.length,
      count: slice.length,
      totalCatalog: this.optionsCatalog.length,
      instruments: slice,
    };
  }

  private async fetchCandlesFromFyersV3(
    target: FyersTarget,
    fyersSymbol: string,
    req: FeedCandleRequest,
    plan: TimeframePlan,
    authHeader: string,
    limit: number,
  ): Promise<StoredCandle[]> {
    const nowMs = Date.now();
    const endSec = Math.floor((req.endTimeMs && req.endTimeMs > 0 ? Math.min(req.endTimeMs, nowMs) : nowMs) / 1000);
    const defaultSpanSec = plan.fyersLookbackDays * 86_400;
    // Clamp range_from to FYERS API v3 maximum window (100 days intraday, 366 days daily)
    const maxFyersSpanSec = plan.fyersResolution === 'D' ? 365 * 86_400 : 99 * 86_400;
    const rawStartSec =
      req.startTimeMs && req.startTimeMs > 0
        ? Math.floor(req.startTimeMs / 1000)
        : Math.max(0, endSec - defaultSpanSec);
    const startSec = Math.max(endSec - maxFyersSpanSec, Math.min(rawStartSec, endSec - 60));

    const qs = new URLSearchParams({
      symbol: fyersSymbol,
      resolution: plan.fyersResolution,
      date_format: '0',
      range_from: String(startSec),
      range_to: String(endSec),
      cont_flag: '1',
    });

    const url = `${this.fyersApiBaseUrl}/data/history?${qs.toString()}`;
    const payload = await this.requestJsonWithTimeout<FyersHistoryResponse>(url, {
      Authorization: authHeader,
    });

    if (payload?.s === 'no_data') {
      return [];
    }
    if (payload?.s === 'error' || (payload?.s !== 'ok' && !Array.isArray(payload?.candles))) {
      throw new Error(payload?.message || `FYERS history error (${payload?.code ?? 'ERR'})`);
    }

    const rows = payload.candles ?? [];
    const rawCandles: StoredCandle[] = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const [tsSec, o, h, l, c, v] = row;
      if (![tsSec, o, h, l, c].every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
      const openTimeMs = tsSec < 1e12 ? tsSec * 1000 : tsSec;
      const vol = typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
      rawCandles.push({
        instrumentId: target.instrumentId,
        symbol: target.symbol,
        provider: 'FYERS',
        productType: target.productType,
        timeframe: plan.fyersNeedsResample ? plan.fyersResolution : req.timeframe,
        openTimeMs,
        open: o,
        high: Math.max(o, h, l, c),
        low: Math.min(o, h, l, c),
        close: c,
        volume: vol,
        tradeCount: 0,
        isComplete: openTimeMs + plan.targetBucketMs <= nowMs,
        source: 'fyers_rest',
        updatedAtMs: nowMs,
      });
    }

    const finalCandles = plan.fyersNeedsResample
      ? resampleCandles(rawCandles, req.timeframe, plan.targetBucketMs, nowMs)
      : rawCandles.map((c) => ({ ...c, timeframe: req.timeframe }));

    if (finalCandles.length > 0) {
      const last = finalCandles[finalCandles.length - 1];
      this.lastQuotes.set(target.instrumentId, {
        price: last.close,
        bid: null,
        ask: null,
        updatedAtMs: nowMs,
      });
    }

    return finalCandles.slice(-limit);
  }

  private async fetchCandlesFromPublicFallback(
    target: FyersTarget,
    yahooSymbol: string,
    req: FeedCandleRequest,
    plan: TimeframePlan,
    limit: number,
  ): Promise<StoredCandle[]> {
    const nowMs = Date.now();
    const qs = new URLSearchParams({
      interval: plan.yahooInterval,
      includePrePost: 'false',
      events: 'history',
    });

    if ((req.startTimeMs && req.startTimeMs > 0) || (req.endTimeMs && req.endTimeMs > 0)) {
      const endMs = req.endTimeMs && req.endTimeMs > 0 ? Math.min(req.endTimeMs, nowMs) : nowMs;
      const minStartMs = Math.max(0, endMs - plan.maxYahooLookbackMs);
      const requestedStart =
        req.startTimeMs && req.startTimeMs > 0
          ? req.startTimeMs
          : endMs - Math.min(plan.maxYahooLookbackMs, plan.targetBucketMs * (limit + 10));
      const startMs = Math.max(minStartMs, Math.min(requestedStart, endMs - plan.sourceBucketMs));
      qs.set('period1', String(Math.floor(startMs / 1000)));
      qs.set('period2', String(Math.ceil(endMs / 1000)));
    } else if (limit <= 10 && (plan.yahooInterval === '1m' || plan.yahooInterval === '5m' || plan.yahooInterval === '60m')) {
      qs.set('range', plan.yahooInterval === '60m' ? '5d' : '2d');
    } else {
      qs.set('range', plan.yahooRange);
    }

    let payload: YahooChartResponse | null = null;
    let lastErr: Error | null = null;
    const isLivePoll =
      (!req.startTimeMs || req.startTimeMs <= 0) &&
      (!req.endTimeMs || req.endTimeMs <= 0) &&
      limit <= 10;
    const pollCacheKey = `${target.instrumentId}::${req.timeframe}`;

    const orderedYahooUrls =
      this.preferredYahooBaseUrl && this.yahooBaseUrls.includes(this.preferredYahooBaseUrl)
        ? [this.preferredYahooBaseUrl, ...this.yahooBaseUrls.filter((u) => u !== this.preferredYahooBaseUrl)]
        : this.yahooBaseUrls;

    for (const baseUrl of orderedYahooUrls) {
      const url = `${baseUrl}/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?${qs.toString()}`;
      try {
        payload = await this.requestJsonWithTimeout<YahooChartResponse>(url);
        if (payload?.chart?.error) {
          throw new Error(
            `FYERS public REST fallback error (${payload.chart.error.code || 'ERR'}): ${payload.chart.error.description || 'Unknown'}`,
          );
        }
        this.preferredYahooBaseUrl = baseUrl;
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (!payload) {
      if (isLivePoll) {
        const stale = this.pollCache.get(pollCacheKey);
        if (stale && stale.candles.length > 0 && nowMs - stale.fetchedAtMs < 30_000) {
          return stale.candles.slice(-limit);
        }
      }
      throw lastErr ?? new Error(`Public NSE/BSE candle fetch failed for ${yahooSymbol}`);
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

    const snap = (v: number) => Math.round(v * 100) / 100;
    const rawCandles: StoredCandle[] = [];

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
      const openTimeMs = tsSec * 1000;
      const rawVol = volumes[i];
      const volume = typeof rawVol === 'number' && Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0;
      const high = snap(Math.max(o, h, l, c));
      const low = snap(Math.min(o, h, l, c));
      const close = snap(c);

      // Merge Yahoo's trailing unaligned mid-candle live tick into the previous active bar
      // (preserves NSE 09:15 IST / :45 UTC bar open timestamps cleanly).
      const prev = rawCandles.length > 0 ? rawCandles[rawCandles.length - 1] : null;
      if (prev && openTimeMs >= prev.openTimeMs && openTimeMs < prev.openTimeMs + plan.sourceBucketMs) {
        prev.high = Math.max(prev.high, high);
        prev.low = Math.min(prev.low, low);
        prev.close = close;
        prev.volume = Math.max(prev.volume, volume);
        prev.isComplete = prev.openTimeMs + plan.sourceBucketMs <= nowMs;
        prev.updatedAtMs = nowMs;
        continue;
      }

      rawCandles.push({
        instrumentId: target.instrumentId,
        symbol: target.symbol,
        provider: 'FYERS',
        productType: target.productType,
        timeframe: plan.yahooNeedsResample ? plan.yahooInterval : req.timeframe,
        openTimeMs,
        open: snap(o),
        high,
        low,
        close,
        volume,
        tradeCount: 0,
        isComplete: openTimeMs + plan.sourceBucketMs <= nowMs,
        source: 'fyers_public_rest',
        updatedAtMs: nowMs,
      });
    }

    let finalCandles = plan.yahooNeedsResample
      ? resampleCandles(rawCandles, req.timeframe, plan.targetBucketMs, nowMs)
      : rawCandles.map((c) => ({ ...c, timeframe: req.timeframe }));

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
      typeof meta?.regularMarketPrice === 'number' && Number.isFinite(meta.regularMarketPrice) && meta.regularMarketPrice > 0
        ? snap(meta.regularMarketPrice)
        : finalCandles.length > 0
          ? finalCandles[finalCandles.length - 1].close
          : null;

    if (latestPrice !== null) {
      if (finalCandles.length > 0 && !req.endTimeMs) {
        const lastBar = finalCandles[finalCandles.length - 1];
        if (!lastBar.isComplete || nowMs - lastBar.openTimeMs < plan.targetBucketMs * 2) {
          lastBar.close = latestPrice;
          if (latestPrice > lastBar.high) lastBar.high = latestPrice;
          if (latestPrice < lastBar.low) lastBar.low = latestPrice;
          lastBar.updatedAtMs = nowMs;
        }
      }
      this.lastQuotes.set(target.instrumentId, {
        price: latestPrice,
        bid: typeof meta?.bid === 'number' && meta.bid > 0 ? snap(meta.bid) : null,
        ask: typeof meta?.ask === 'number' && meta.ask > 0 ? snap(meta.ask) : null,
        updatedAtMs: nowMs,
      });
    }

    if (isLivePoll && finalCandles.length > 0) {
      if (this.pollCache.size >= 64) {
        const oldest = this.pollCache.keys().next().value;
        if (oldest !== undefined) this.pollCache.delete(oldest);
      }
      this.pollCache.set(pollCacheKey, { candles: finalCandles, fetchedAtMs: Date.now() });
    }

    return finalCandles;
  }

  public async fetchCandles(req: FeedCandleRequest): Promise<StoredCandle[]> {
    const target = resolveFyersTarget(req.instrumentId || req.symbol);
    const meta = this.catalogMetaById.get(target.instrumentId.toUpperCase());
    const fyersSymbol = meta?.fyersSymbol ?? target.fyersSymbol;
    const yahooSymbol = meta?.yahooSymbol ?? target.yahooSymbol;
    const plan = FYERS_TIMEFRAME_PLANS[req.timeframe] ?? FYERS_TIMEFRAME_PLANS['5m'];
    const limit = Math.max(1, Math.min(1000, Math.floor(req.limit ?? 500)));

    let authHeader = this.getAuthHeader();
    if (!authHeader) {
      authHeader = await this.tryAutoRefreshAuthHeader();
    }

    // 1. Official FYERS API v3 REST when authenticated (with automatic TOTP token refresh on expiry)
    if (authHeader) {
      try {
        const candles = await this.fetchCandlesFromFyersV3(
          target,
          fyersSymbol,
          req,
          plan,
          authHeader,
          limit,
        );
        this.status.requestsSucceeded += 1;
        this.status.status = 'OK';
        this.status.endpoint = this.fyersApiBaseUrl;
        this.status.lastSyncAt = new Date().toISOString();
        this.status.lastError = null;
        return candles;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (this.isAuthErrorMessage(errMsg)) {
          const refreshedHeader = await this.tryAutoRefreshAuthHeader();
          if (refreshedHeader) {
            try {
              const retryCandles = await this.fetchCandlesFromFyersV3(
                target,
                fyersSymbol,
                req,
                plan,
                refreshedHeader,
                limit,
              );
              this.status.requestsSucceeded += 1;
              this.status.status = 'OK';
              this.status.endpoint = this.fyersApiBaseUrl;
              this.status.lastSyncAt = new Date().toISOString();
              this.status.lastError = null;
              return retryCandles;
            } catch {
              // Fall through to error/fallback
            }
          }
        }
        if (!yahooSymbol) {
          this.status.requestsFailed += 1;
          this.status.status = 'DEGRADED';
          this.status.lastError = errMsg;
          throw err;
        }
        // Fall through to public NSE/BSE REST fallback if token expired on equities/indices
      }
    }

    // 2. Zero-Auth Public NSE/BSE REST Fallback for Stocks & Indices
    if (!yahooSymbol) {
      const msg = `Connect your FYERS App ID & Access Token in Account → FYERS Settings to stream ${target.symbol} (${target.productType}).`;
      this.status.requestsFailed += 1;
      this.status.lastError = msg;
      throw new Error(msg);
    }

    try {
      const candles = await this.fetchCandlesFromPublicFallback(
        target,
        yahooSymbol,
        req,
        plan,
        limit,
      );
      this.status.requestsSucceeded += 1;
      this.status.status = 'OK';
      this.status.lastSyncAt = new Date().toISOString();
      this.status.lastError = null;
      return candles;
    } catch (err) {
      this.status.requestsFailed += 1;
      this.status.status = 'DEGRADED';
      this.status.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  /**
   * Genuine FYERS API v3 Quote-Rule Time & Sales via `/data/depth` delta-volume + Lee-Ready Bid/Ask classification.
   * Returns `[]` cleanly when unauthenticated, on quote-only cash indices, or when no new volume printed.
   */
  public async fetchRecentTrades(req: FeedTradesRequest): Promise<TimeSalesTick[]> {
    let authHeader = this.getAuthHeader();
    if (!authHeader) {
      authHeader = await this.tryAutoRefreshAuthHeader();
    }
    if (!authHeader) return [];
    const target = resolveFyersTarget(req.instrumentId || req.symbol);
    if (target.productType === 'INDEX') return [];

    const meta = this.catalogMetaById.get(target.instrumentId.toUpperCase());
    const fyersSymbol = meta?.fyersSymbol ?? target.fyersSymbol;

    try {
      const entry = await this.fetchRawDepthEntry(fyersSymbol, authHeader);
      if (!entry) return [];

      const ltp = typeof entry.ltp === 'number' && Number.isFinite(entry.ltp) && entry.ltp > 0 ? entry.ltp : 0;
      const ltq = typeof entry.ltq === 'number' && Number.isFinite(entry.ltq) && entry.ltq > 0 ? entry.ltq : 0;
      const totalVol = typeof entry.v === 'number' && Number.isFinite(entry.v) && entry.v >= 0 ? entry.v : 0;
      const rawLtt = typeof entry.ltt === 'number' && Number.isFinite(entry.ltt) && entry.ltt > 0 ? entry.ltt : 0;
      const timestampMs = rawLtt > 0 ? (rawLtt < 1e12 ? rawLtt * 1000 : rawLtt) : Date.now();
      if (ltp <= 0) return [];

      const bestBid = entry.bids?.find((b) => typeof b.price === 'number' && b.price > 0)?.price ?? null;
      const bestAsk = (entry.ask ?? entry.asks)?.find((a) => typeof a.price === 'number' && a.price > 0)?.price ?? null;

      const prev = this.lastTradeState.get(target.instrumentId);
      let tradedQty = 0;
      if (!prev) {
        tradedQty = ltq > 0 ? ltq : 0;
      } else if (totalVol > prev.lastVolume) {
        tradedQty = totalVol - prev.lastVolume;
      } else if (rawLtt > prev.lastLtt && ltq > 0) {
        tradedQty = ltq;
      }

      const nextSeq = (prev?.seq ?? 0) + 1;
      this.lastTradeState.set(target.instrumentId, {
        lastVolume: Math.max(totalVol, prev?.lastVolume ?? 0),
        lastLtt: Math.max(rawLtt, prev?.lastLtt ?? 0),
        lastPrice: ltp,
        seq: nextSeq,
      });

      if (tradedQty <= 0) return [];

      // Lee-Ready Quote Rule classification
      let side: 'BUY' | 'SELL';
      if (bestAsk !== null && ltp >= bestAsk) {
        side = 'BUY';
      } else if (bestBid !== null && ltp <= bestBid) {
        side = 'SELL';
      } else if (bestBid !== null && bestAsk !== null) {
        side = ltp >= (bestBid + bestAsk) * 0.5 ? 'BUY' : 'SELL';
      } else {
        side = prev && ltp < prev.lastPrice ? 'SELL' : 'BUY';
      }

      return [
        {
          tradeId: `fyers:${target.instrumentId}:${timestampMs}:${nextSeq}`,
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: 'FYERS',
          timestampMs,
          price: ltp,
          qty: tradedQty,
          quoteValue: ltp * tradedQty,
          side,
        },
      ];
    } catch {
      return [];
    }
  }

  public async fetchOrderBook(req: FeedOrderBookRequest): Promise<OrderBookSnapshotDTO> {
    const target = resolveFyersTarget(req.instrumentId || req.symbol);
    const meta = this.catalogMetaById.get(target.instrumentId.toUpperCase());
    const fyersSymbol = meta?.fyersSymbol ?? target.fyersSymbol;
    const tickSize = meta?.pipSize ?? 0.05;
    const nowMs = Date.now();
    let authHeader = this.getAuthHeader();
    if (!authHeader) {
      authHeader = await this.tryAutoRefreshAuthHeader();
    }

    if (authHeader) {
      try {
        const entry = await this.fetchRawDepthEntry(fyersSymbol, authHeader);
        if (entry) {
          const rawBids = (entry.bids ?? []).filter(
            (b) => typeof b.price === 'number' && b.price > 0 && typeof b.volume === 'number' && b.volume > 0,
          );
          const rawAsks = (entry.ask ?? entry.asks ?? []).filter(
            (a) => typeof a.price === 'number' && a.price > 0 && typeof a.volume === 'number' && a.volume > 0,
          );

          let cumBid = 0;
          const bids: OrderBookLevelDTO[] = rawBids
            .sort((a, b) => (b.price ?? 0) - (a.price ?? 0))
            .map((b) => {
              cumBid += b.volume ?? 0;
              return { price: b.price!, quantity: b.volume!, total: cumBid };
            });

          let cumAsk = 0;
          const asks: OrderBookLevelDTO[] = rawAsks
            .sort((a, b) => (a.price ?? 0) - (b.price ?? 0))
            .map((a) => {
              cumAsk += a.volume ?? 0;
              return { price: a.price!, quantity: a.volume!, total: cumAsk };
            });

          const bestBid = bids[0]?.price ?? null;
          const bestAsk = asks[0]?.price ?? null;
          const spread = bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
          const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : entry.ltp ?? null;

          if (midpoint !== null) {
            this.lastQuotes.set(target.instrumentId, {
              price: entry.ltp ?? midpoint,
              bid: bestBid,
              ask: bestAsk,
              updatedAtMs: nowMs,
            });
          }

          return {
            instrumentId: target.instrumentId,
            symbol: target.symbol,
            provider: 'FYERS',
            productType: target.productType,
            tickSize: entry.tick_Size || tickSize,
            status: bids.length > 0 || asks.length > 0 ? 'SYNCHRONIZED' : 'UNAVAILABLE',
            statusReason:
              bids.length === 0 && asks.length === 0
                ? 'Market depth empty (outside NSE/BSE market hours or index symbol).'
                : null,
            sequence: null,
            exchangeTimestampMs: entry.ltt ? entry.ltt * 1000 : nowMs,
            updatedAtMs: nowMs,
            requestedDepth: Math.max(5, Math.min(50, Math.floor(req.depth ?? 5))),
            supportedMaxDepth: 5,
            aggregationStep: req.aggregationStep ?? 0,
            rawBidCount: bids.length,
            rawAskCount: asks.length,
            bestBid,
            bestAsk,
            spread,
            spreadPct: spread !== null && midpoint && midpoint > 0 ? (spread / midpoint) * 100 : null,
            midpoint,
            totalBidQty: entry.totalbuyqty ?? cumBid,
            totalAskQty: entry.totalsellqty ?? cumAsk,
            bids,
            asks,
            metrics: {
              snapshotCount: 1,
              updateCount: 0,
              gapResyncCount: 0,
              staleEventsCount: 0,
            },
          };
        }
      } catch {
        // Fall through to honest unavailable DTO
      }
    }

    const cached = this.lastQuotes.get(target.instrumentId);
    const bestBid = cached?.bid ?? cached?.price ?? null;
    const bestAsk = cached?.ask ?? cached?.price ?? null;
    const midpoint = cached?.price ?? null;

    return {
      instrumentId: target.instrumentId,
      symbol: target.symbol,
      provider: 'FYERS',
      productType: target.productType,
      tickSize,
      status: 'UNAVAILABLE',
      statusReason: authHeader
        ? 'FYERS 5-level market depth is currently unavailable (market closed or index instrument).'
        : 'Connect FYERS App ID & Access Token in Account → FYERS Settings for live 5-level NSE/BSE market depth.',
      sequence: null,
      exchangeTimestampMs: cached?.updatedAtMs ?? null,
      updatedAtMs: nowMs,
      requestedDepth: Math.max(5, Math.min(50, Math.floor(req.depth ?? 5))),
      supportedMaxDepth: 5,
      aggregationStep: req.aggregationStep ?? 0,
      rawBidCount: 0,
      rawAskCount: 0,
      bestBid,
      bestAsk,
      spread: bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null,
      spreadPct: null,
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
