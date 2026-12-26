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
import { alignTimeframeBucketOpenMs, resampleStoredCandles } from './timeframe-utils';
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
  expiresAt?: string | number | null;
  tokenExpiresAtMs?: number | null;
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

export interface FyersTotpResult {
  success: boolean;
  accessToken?: string;
  message: string;
  error?: string;
  rateLimitedUntilMs?: number;
}

export interface FyersRestAdapterOptions {
  fyersApiBaseUrl?: string;
  symbolMasterBaseUrl?: string;
  yahooBaseUrls?: string[];
  /** Optional Insiderview Cloudflare Worker URL for centralized auto-token FYERS candles & L2 depth fallback */
  centralCloudWorkerUrl?: string;
  timeoutMs?: number;
  fetchFn?: FeedFetchFn;
  getCredentials?: () => FyersCredentials | null;
  onTokenRefreshed?: (token: string, expiresAtIso: string) => void;
  getTotpCooldownUntilMs?: () => number;
  onTotpRateLimit?: (untilMs: number, message: string) => void;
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
  '2m': { fyersResolution: '2', yahooInterval: '1m', yahooRange: '5d', maxYahooLookbackMs: 6 * 86_400_000, fyersLookbackDays: 8, sourceBucketMs: 120_000, targetBucketMs: 120_000, fyersNeedsResample: false, yahooNeedsResample: true },
  '3m': { fyersResolution: '3', yahooInterval: '1m', yahooRange: '5d', maxYahooLookbackMs: 6 * 86_400_000, fyersLookbackDays: 10, sourceBucketMs: 60_000, targetBucketMs: 180_000, fyersNeedsResample: false, yahooNeedsResample: true },
  '5m': { fyersResolution: '5', yahooInterval: '5m', yahooRange: '1mo', maxYahooLookbackMs: 55 * 86_400_000, fyersLookbackDays: 25, sourceBucketMs: 300_000, targetBucketMs: 300_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '10m': { fyersResolution: '10', yahooInterval: '5m', yahooRange: '1mo', maxYahooLookbackMs: 55 * 86_400_000, fyersLookbackDays: 45, sourceBucketMs: 600_000, targetBucketMs: 600_000, fyersNeedsResample: false, yahooNeedsResample: true },
  '15m': { fyersResolution: '15', yahooInterval: '15m', yahooRange: '1mo', maxYahooLookbackMs: 55 * 86_400_000, fyersLookbackDays: 60, sourceBucketMs: 900_000, targetBucketMs: 900_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '20m': { fyersResolution: '20', yahooInterval: '5m', yahooRange: '1mo', maxYahooLookbackMs: 55 * 86_400_000, fyersLookbackDays: 70, sourceBucketMs: 1_200_000, targetBucketMs: 1_200_000, fyersNeedsResample: false, yahooNeedsResample: true },
  '30m': { fyersResolution: '30', yahooInterval: '30m', yahooRange: '1mo', maxYahooLookbackMs: 55 * 86_400_000, fyersLookbackDays: 80, sourceBucketMs: 1_800_000, targetBucketMs: 1_800_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '45m': { fyersResolution: '45', yahooInterval: '15m', yahooRange: '1mo', maxYahooLookbackMs: 55 * 86_400_000, fyersLookbackDays: 90, sourceBucketMs: 2_700_000, targetBucketMs: 2_700_000, fyersNeedsResample: false, yahooNeedsResample: true },
  '1h': { fyersResolution: '60', yahooInterval: '60m', yahooRange: '3mo', maxYahooLookbackMs: 700 * 86_400_000, fyersLookbackDays: 95, sourceBucketMs: 3_600_000, targetBucketMs: 3_600_000, fyersNeedsResample: false, yahooNeedsResample: false },
  '2h': { fyersResolution: '120', yahooInterval: '60m', yahooRange: '6mo', maxYahooLookbackMs: 700 * 86_400_000, fyersLookbackDays: 95, sourceBucketMs: 3_600_000, targetBucketMs: 7_200_000, fyersNeedsResample: false, yahooNeedsResample: true },
  '3h': { fyersResolution: '60', yahooInterval: '60m', yahooRange: '6mo', maxYahooLookbackMs: 700 * 86_400_000, fyersLookbackDays: 95, sourceBucketMs: 3_600_000, targetBucketMs: 10_800_000, fyersNeedsResample: true, yahooNeedsResample: true },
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
  '12M': { fyersResolution: 'D', yahooInterval: '1mo', yahooRange: 'max', maxYahooLookbackMs: 20 * 365 * 86_400_000, fyersLookbackDays: 365, sourceBucketMs: 2_592_000_000, targetBucketMs: 31_536_000_000, fyersNeedsResample: true, yahooNeedsResample: true },
};

function resolveFyersPlan(timeframe: string): TimeframePlan | null {
  const direct = FYERS_TIMEFRAME_PLANS[timeframe];
  if (direct) return direct;
  const m = /^(\d+)([smhDWMT])$/.exec(String(timeframe || '').trim());
  if (!m) return FYERS_TIMEFRAME_PLANS['5m'];
  const count = Math.max(1, Number(m[1]));
  const unit = m[2];
  // FYERS REST v3 history does not provide tick bars or sub-minute 1s klines
  if (unit === 'T' || unit === 's') return null;
  if (unit === 'm') {
    const targetBucketMs = count * 60_000;
    const base = count % 15 === 0 ? '15' : count % 5 === 0 ? '5' : '1';
    const srcMs = Number(base) * 60_000;
    return {
      fyersResolution: base,
      yahooInterval: `${base}m`,
      yahooRange: '1mo',
      maxYahooLookbackMs: 55 * 86_400_000,
      fyersLookbackDays: base === '15' ? 90 : base === '5' ? 45 : 20,
      sourceBucketMs: srcMs,
      targetBucketMs,
      fyersNeedsResample: count !== Number(base),
      yahooNeedsResample: true,
    };
  }
  if (unit === 'h') {
    return {
      fyersResolution: '60',
      yahooInterval: '60m',
      yahooRange: '6mo',
      maxYahooLookbackMs: 700 * 86_400_000,
      fyersLookbackDays: 95,
      sourceBucketMs: 3_600_000,
      targetBucketMs: count * 3_600_000,
      fyersNeedsResample: count !== 1,
      yahooNeedsResample: true,
    };
  }
  return {
    fyersResolution: 'D',
    yahooInterval: '1d',
    yahooRange: '5y',
    maxYahooLookbackMs: 10 * 365 * 86_400_000,
    fyersLookbackDays: 365,
    sourceBucketMs: 86_400_000,
    targetBucketMs: unit === 'M' ? count * 2_592_000_000 : unit === 'W' ? count * 604_800_000 : count * 86_400_000,
    fyersNeedsResample: !(unit === 'D' && count === 1),
    yahooNeedsResample: true,
  };
}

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
  return resampleStoredCandles(candles, targetTimeframe, bucketMs, nowMs, 19_800_000);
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

export class FyersRestAdapter implements MarketFeedAdapter {
  public readonly id = 'FYERS';

  private readonly fyersApiBaseUrl: string;
  private readonly symbolMasterBaseUrl: string;
  private readonly centralCloudWorkerUrl: string | null;
  private readonly timeoutMs: number;
  private centralHubStatusCache: { connected: boolean; checkedAtMs: number } | null = null;
  private readonly fetchFn: FeedFetchFn;
  private readonly getCredentials?: () => FyersCredentials | null;
  private readonly onTokenRefreshed?: (token: string, expiresAtIso: string) => void;
  private readonly getTotpCooldownUntilMs?: () => number;
  private readonly onTotpRateLimit?: (untilMs: number, message: string) => void;
  private inFlightTokenRefresh: Promise<string | null> | null = null;
  private inFlightTotpGeneration: Promise<FyersTotpResult> | null = null;
  private nextTokenRefreshRetryAtMs = 0;
  private lastTokenRefreshError: string | null = null;
  private totpCooldownUntilMs = 0;
  private lastRateLimitedFyersId: string | null = null;
  private consecutiveTotpRateLimits = 0;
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
  private readonly pollCache = new Map<
    string,
    { candles: StoredCandle[]; fetchedAtMs: number; requestedLimit?: number; exhausted?: boolean }
  >();
  private readonly inFlightCandleRequests = new Map<string, Promise<StoredCandle[]>>();
  private readonly inFlightDepthRequests = new Map<
    string,
    Promise<NonNullable<FyersDepthResponse['d']>[string] | null>
  >();
  private dataApiBlockedUntilMs = 0;
  private dataApiBlockMessage: string | null = null;

  private status: FeedProviderStatus;

  public getTotpCooldownState(fyersId?: string): {
    blocked: boolean;
    untilMs: number;
    remainingSec: number;
    message: string | null;
  } {
    const nowMs = Date.now();
    const normalizedId = fyersId?.trim().toUpperCase() || null;
    if (normalizedId && this.lastRateLimitedFyersId && normalizedId !== this.lastRateLimitedFyersId) {
      return { blocked: false, untilMs: 0, remainingSec: 0, message: null };
    }
    const persistedUntilMs = this.getTotpCooldownUntilMs?.() ?? 0;
    const untilMs = Math.max(
      this.totpCooldownUntilMs,
      Number.isFinite(persistedUntilMs) ? persistedUntilMs : 0,
    );
    if (untilMs <= nowMs) {
      return { blocked: false, untilMs: 0, remainingSec: 0, message: null };
    }
    const remainingSec = Math.max(1, Math.ceil((untilMs - nowMs) / 1000));
    const mins = Math.ceil(remainingSec / 60);
    const resumeIst = new Date(untilMs).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
    });
    const message =
      `FYERS TOTP login is paused (~${mins}m left, until ${resumeIst} IST) due to FYERS "Too many requests" limit. ` +
      `Repeating TOTP extends FYERS's block — use "Login via FYERS Browser" to connect immediately.`;
    return { blocked: true, untilMs, remainingSec, message };
  }

  public clearTotpCooldown(): void {
    this.totpCooldownUntilMs = 0;
    this.lastRateLimitedFyersId = null;
    this.consecutiveTotpRateLimits = 0;
    this.lastTokenRefreshError = null;
    this.nextTokenRefreshRetryAtMs = 0;
  }

  public resetCircuitBreakers(): void {
    // Preserve active FYERS TOTP rate-limit cooldown so reconnect/breaker resets
    // never hammer vagator/v2/send_login_otp_v2 and extend FYERS's lockout window.
    if (!this.getTotpCooldownState().blocked) {
      this.nextTokenRefreshRetryAtMs = 0;
    }
  }

  public clearRuntimeCaches(): void {
    this.lastDepthRawCache.clear();
    this.lastTradeState.clear();
    this.lastQuotes.clear();
    this.pollCache.clear();
    this.inFlightCandleRequests.clear();
    this.centralHubStatusCache = null;
    if (!this.getTotpCooldownState().blocked) {
      this.nextTokenRefreshRetryAtMs = 0;
    }
  }

  constructor(options: FyersRestAdapterOptions = {}) {
    this.fyersApiBaseUrl = (options.fyersApiBaseUrl ?? DEFAULT_FYERS_API_BASE_URL).replace(/\/+$/, '');
    this.symbolMasterBaseUrl = (options.symbolMasterBaseUrl ?? DEFAULT_SYMBOL_MASTER_BASE_URL).replace(/\/+$/, '');
    this.centralCloudWorkerUrl = options.centralCloudWorkerUrl
      ? options.centralCloudWorkerUrl.trim().replace(/\/+$/, '') || null
      : null;
    this.timeoutMs = Math.max(2_000, options.timeoutMs ?? 15_000);
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.getCredentials = options.getCredentials;
    this.onTokenRefreshed = options.onTokenRefreshed;
    this.getTotpCooldownUntilMs = options.getTotpCooldownUntilMs;
    this.onTotpRateLimit = options.onTotpRateLimit;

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
    const isDataApiRequest = /\/data\//i.test(url);
    if (isDataApiRequest && Date.now() < this.dataApiBlockedUntilMs) {
      throw new Error(this.dataApiBlockMessage || 'FYERS Data API is temporarily paused after a rate limit response.');
    }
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
        if (isDataApiRequest && (res.status === 429 || this.isRateLimitErrorMessage(body))) {
          this.blockDataApiForRateLimit(body);
          throw new Error(this.dataApiBlockMessage || 'FYERS Data API rate limit reached.');
        }
        throw new Error(`HTTP ${res.status} (${url}): ${body.slice(0, 160)}`);
      }
      const payload = (await res.json()) as T;
      if (isDataApiRequest && payload && typeof payload === 'object') {
        const apiResult = payload as { code?: unknown; message?: unknown };
        const detail = `${String(apiResult.code ?? '')} ${String(apiResult.message ?? '')}`;
        if (this.isRateLimitErrorMessage(detail)) {
          this.blockDataApiForRateLimit(detail);
          throw new Error(`FYERS Data API rate limit reached: ${String(apiResult.message || apiResult.code)}.`);
        }
      }
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }

  private blockDataApiForRateLimit(detail: string): void {
    const message = detail.trim();
    const isDailyLimit = /(?:requests?|request limit).{0,50}(?:per day|\/day|daily)|(?:per day|\/day).{0,50}(?:requests?|request limit)/i.test(
      message,
    );
    // FYERS Standard's daily limit is shared across its Data APIs. Pause until
    // the next India calendar day when the response identifies that limit;
    // otherwise use a conservative minute cooldown for a second/minute 429.
    let untilMs = Date.now() + 60_000;
    if (isDailyLimit) {
      const now = new Date();
      const indiaDate = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
      const nextIndiaMidnightUtcMs = Date.UTC(
        indiaDate.getUTCFullYear(),
        indiaDate.getUTCMonth(),
        indiaDate.getUTCDate() + 1,
        -5,
        -30,
      );
      untilMs = Math.max(untilMs, nextIndiaMidnightUtcMs);
    }
    if (untilMs > this.dataApiBlockedUntilMs) {
      this.dataApiBlockedUntilMs = untilMs;
      this.dataApiBlockMessage = isDailyLimit
        ? `FYERS Standard Data API daily limit reached. Requests are paused until ${new Date(untilMs).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.`
        : `FYERS Data API rate limit reached. Requests are paused for 60 seconds to avoid further throttling.`;
    }
    this.status.status = 'DEGRADED';
    this.status.lastError = this.dataApiBlockMessage;
  }

  private resolveCredentialExpiryMs(creds: FyersCredentials | null | undefined, token: string): number | null {
    if (typeof creds?.tokenExpiresAtMs === 'number' && Number.isFinite(creds.tokenExpiresAtMs) && creds.tokenExpiresAtMs > 0) {
      return creds.tokenExpiresAtMs < 1e12 ? creds.tokenExpiresAtMs * 1000 : creds.tokenExpiresAtMs;
    }
    const rawExpiresAt = creds?.expiresAt;
    if (typeof rawExpiresAt === 'number' && Number.isFinite(rawExpiresAt) && rawExpiresAt > 0) {
      return rawExpiresAt < 1e12 ? rawExpiresAt * 1000 : rawExpiresAt;
    }
    if (typeof rawExpiresAt === 'string' && rawExpiresAt.trim()) {
      const parsed = Date.parse(rawExpiresAt.trim());
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
    const rawJwt = token.includes(':') ? token.split(':').slice(1).join(':').trim() : token;
    const jwtParts = rawJwt.split('.');
    if (jwtParts.length === 3) {
      try {
        const b64 = jwtParts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = b64 + '==='.slice((b64.length + 3) % 4);
        const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as { exp?: unknown };
        if (typeof payload?.exp === 'number' && Number.isFinite(payload.exp) && payload.exp > 0) {
          return payload.exp * 1000;
        }
      } catch {
        // Ignore unparseable JWT payloads
      }
    }
    return null;
  }

  private getAuthHeader(): string | null {
    const creds = this.getCredentials?.();
    const appId = normalizeFyersAppId(creds?.appId ?? '');
    const token = creds?.accessToken?.trim() ?? '';
    if (!appId || !token) return null;
    const expiryMs = this.resolveCredentialExpiryMs(creds, token);
    // Reject expired tokens (with 15s clock-skew buffer) so auto-refresh or Cloud Hub fallback triggers cleanly
    if (expiryMs !== null && Date.now() >= expiryMs - 15_000) {
      return null;
    }
    // FYERS v3 Authorization header format: `<app_id>:<access_token>`
    return token.includes(':') ? token : `${appId}:${token}`;
  }

  private isTransientRefreshNetworkError(message: string | null | undefined): boolean {
    const text = (message ?? '').trim();
    if (!text) return false;
    return /(fetch failed|econnreset|econnrefused|etimedout|enotfound|eai_again|timeout|timed out|aborted|network|502|503|504)/i.test(
      text,
    );
  }

  private isAuthErrorMessage(msg: string): boolean {
    if (this.isRateLimitErrorMessage(msg)) return false;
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

  private isTotpRateLimitResponse(status: number, message?: string): boolean {
    if (status === 429) return true;
    const text = (message ?? '').trim();
    if (!text) return false;
    return (
      this.isRateLimitErrorMessage(text) ||
      /too many requests|rate limit|try again later|temporarily blocked|throttl/i.test(text)
    );
  }

  private recordTotpRateLimit(fyersId: string, rawMessage: string): { untilMs: number; message: string } {
    this.consecutiveTotpRateLimits += 1;
    // FYERS vagator/v2 sliding lockout clears after ~15-30m of ZERO attempts.
    // Pause for 20m on first 429 and 30m on repeat so the lockout can expire cleanly.
    const cooldownMs = this.consecutiveTotpRateLimits >= 2 ? 30 * 60_000 : 20 * 60_000;
    const untilMs = Date.now() + cooldownMs;
    this.totpCooldownUntilMs = Math.max(this.totpCooldownUntilMs, untilMs);
    this.lastRateLimitedFyersId = fyersId.trim().toUpperCase();
    const resumeIst = new Date(this.totpCooldownUntilMs).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
    });
    const mins = Math.ceil((this.totpCooldownUntilMs - Date.now()) / 60_000);
    const friendly =
      `${rawMessage} — Auto-TOTP retries are now paused for ${mins}m (until ${resumeIst} IST) so FYERS clears the block. ` +
      `Click "Login via FYERS Browser" to connect immediately without waiting.`;
    this.lastTokenRefreshError = friendly;
    this.onTotpRateLimit?.(this.totpCooldownUntilMs, friendly);
    return { untilMs: this.totpCooldownUntilMs, message: friendly };
  }

  /**
   * Transparently refreshes an expired FYERS v3 daily token via TOTP
   * (deduplicated + 5-minute error backoff + persistent 20-30m 429 lockout guard).
   */
  private async tryAutoRefreshAuthHeader(): Promise<string | null> {
    if (this.inFlightTokenRefresh) return this.inFlightTokenRefresh;
    const creds = this.getCredentials?.();
    const cooldown = this.getTotpCooldownState(creds?.fyersId);
    if (cooldown.blocked) {
      this.lastTokenRefreshError = cooldown.message;
      return null;
    }
    const nowMs = Date.now();
    if (nowMs < this.nextTokenRefreshRetryAtMs) return null;
    const appId = normalizeFyersAppId(creds?.appId ?? '');
    if (!appId) {
      return null;
    }
    if (!creds?.fyersId || !creds?.secretKey || !creds?.pin || !creds?.totpKey) {
      this.lastTokenRefreshError =
        'FYERS daily access token expired. Open Account → FYERS Settings to connect via Browser Login or Direct Token.';
      return null;
    }
    this.inFlightTokenRefresh = (async () => {
      try {
        const res = await this.generateAccessTokenWithTotp({
          appId,
          secretKey: creds.secretKey!,
          fyersId: creds.fyersId!,
          pin: creds.pin!,
          totpKey: creds.totpKey!,
          redirectUri: creds.redirectUri,
          source: 'auto',
        });
        if (res.success && res.accessToken) {
          this.lastTokenRefreshError = null;
          this.nextTokenRefreshRetryAtMs = 0;
          const expiresAtIso = computeNextFyersTokenExpiryIso();
          this.onTokenRefreshed?.(res.accessToken, expiresAtIso);
          return `${appId}:${res.accessToken}`;
        }
        const errMsg = res.message || 'Automated FYERS TOTP token refresh failed.';
        this.lastTokenRefreshError = errMsg;
        const cooldownMs = this.isTransientRefreshNetworkError(errMsg) ? 15_000 : 5 * 60_000;
        this.nextTokenRefreshRetryAtMs = Date.now() + cooldownMs;
        return null;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.lastTokenRefreshError = errMsg || 'Automated FYERS TOTP token refresh failed.';
        // Transient network errors retry quickly rather than imposing a 5-minute lockout
        const cooldownMs = this.isTransientRefreshNetworkError(errMsg) ? 15_000 : 5 * 60_000;
        this.nextTokenRefreshRetryAtMs = Date.now() + cooldownMs;
        return null;
      }
    })().finally(() => {
      this.inFlightTokenRefresh = null;
    });
    return this.inFlightTokenRefresh;
  }

  public hasActiveAuth(): boolean {
    return this.getAuthHeader() !== null;
  }

  public getWsAccessToken(): string | null {
    return this.getAuthHeader();
  }

  private async fetchRawDepthEntry(
    fyersSymbol: string,
    authHeader: string,
  ): Promise<NonNullable<FyersDepthResponse['d']>[string] | null> {
    const nowMs = Date.now();
    const cached = this.lastDepthRawCache.get(fyersSymbol);
    if (cached && nowMs - cached.fetchedAtMs < 30_000) {
      return cached.entry;
    }
    const existing = this.inFlightDepthRequests.get(fyersSymbol);
    if (existing) return existing;
    const inFlight = this.fetchRawDepthEntryUncached(fyersSymbol, authHeader).finally(() => {
      if (this.inFlightDepthRequests.get(fyersSymbol) === inFlight) {
        this.inFlightDepthRequests.delete(fyersSymbol);
      }
    });
    this.inFlightDepthRequests.set(fyersSymbol, inFlight);
    return inFlight;
  }

  private async fetchRawDepthEntryUncached(
    fyersSymbol: string,
    authHeader: string,
  ): Promise<NonNullable<FyersDepthResponse['d']>[string] | null> {
    const nowMs = Date.now();
    const cached = this.lastDepthRawCache.get(fyersSymbol);
    if (cached && nowMs - cached.fetchedAtMs < 30_000) {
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
   * Deduplicated in-flight and guarded by a persistent 20-30 minute 429 cooldown so FYERS's
   * vagator/v2 sliding lockout window is never accidentally extended.
   */
  public async generateAccessTokenWithTotp(params: {
    appId: string;
    secretKey: string;
    fyersId: string;
    pin: string;
    totpKey: string;
    redirectUri?: string;
    source?: 'auto' | 'manual';
  }): Promise<FyersTotpResult> {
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

    const cooldown = this.getTotpCooldownState(fyersId);
    if (cooldown.blocked) {
      return {
        success: false,
        message: cooldown.message!,
        error: 'TOTP_RATE_LIMITED',
        rateLimitedUntilMs: cooldown.untilMs,
      };
    }

    if (this.inFlightTotpGeneration) {
      return this.inFlightTotpGeneration;
    }

    this.inFlightTotpGeneration = this.executeTotpLogin({
      fullAppId,
      secretKey,
      fyersId,
      pin,
      totpKey,
      redirectUri: params.redirectUri,
    }).finally(() => {
      this.inFlightTotpGeneration = null;
    });

    return this.inFlightTotpGeneration;
  }

  private async executeTotpLogin(params: {
    fullAppId: string;
    secretKey: string;
    fyersId: string;
    pin: string;
    totpKey: string;
    redirectUri?: string;
  }): Promise<FyersTotpResult> {
    const { fullAppId, secretKey, fyersId, pin, totpKey } = params;

    const postJson = async <T>(
      url: string,
      body: Record<string, unknown>,
      headers: Record<string, string> = {},
    ): Promise<{ data: T; serverDateMs: number | null; status: number; location: string | null }> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const res = await this.fetchFn(url, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/plain, */*',
            'Accept-Language': 'en-US,en;q=0.9',
            Origin: 'https://login.fyers.in',
            Referer: 'https://login.fyers.in/',
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            ...headers,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const dateHeader = res.headers?.get?.('date');
        const parsedDate = dateHeader ? Date.parse(dateHeader) : Number.NaN;
        const serverDateMs = Number.isFinite(parsedDate) ? parsedDate : null;
        const location = res.headers?.get?.('location') ?? null;
        const text = await res.text();
        let parsed: T = {} as T;
        try {
          parsed = text ? (JSON.parse(text) as T) : ({} as T);
        } catch {
          parsed = { message: text.slice(0, 200) } as unknown as T;
        }
        return { data: parsed, serverDateMs, status: res.status, location };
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
        const rawMsg = `FYERS Step 1 (FYERS ID) failed: ${step1.data?.message || `HTTP ${step1.status}`}`;
        if (this.isTotpRateLimitResponse(step1.status, step1.data?.message)) {
          const recorded = this.recordTotpRateLimit(fyersId, rawMsg);
          return {
            success: false,
            message: recorded.message,
            error: 'TOTP_RATE_LIMITED',
            rateLimitedUntilMs: recorded.untilMs,
          };
        }
        return {
          success: false,
          message: rawMsg,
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
        const rawMsg = `FYERS Step 2 (TOTP) failed: ${step2.data?.message || 'Invalid TOTP 2FA Key'}`;
        if (this.isTotpRateLimitResponse(step2.status, step2.data?.message)) {
          const recorded = this.recordTotpRateLimit(fyersId, rawMsg);
          return {
            success: false,
            message: recorded.message,
            error: 'TOTP_RATE_LIMITED',
            rateLimitedUntilMs: recorded.untilMs,
          };
        }
        return {
          success: false,
          message: rawMsg,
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
        const rawMsg = `FYERS Step 3 (PIN) failed: ${step3.data?.message || 'Invalid 4-digit PIN'}`;
        if (this.isTotpRateLimitResponse(step3.status, step3.data?.message)) {
          const recorded = this.recordTotpRateLimit(fyersId, rawMsg);
          return {
            success: false,
            message: recorded.message,
            error: 'TOTP_RATE_LIMITED',
            rateLimitedUntilMs: recorded.untilMs,
          };
        }
        return {
          success: false,
          message: rawMsg,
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
        const step4 = await postJson<{ s?: string; Url?: string; url?: string; message?: string }>(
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
        const redirectTarget = step4.data?.Url || step4.data?.url || step4.location || '';
        if (redirectTarget) {
          try {
            const parsedUrl = new URL(redirectTarget);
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
        if (this.isTotpRateLimitResponse(step4.status, step4.data?.message)) {
          const recorded = this.recordTotpRateLimit(fyersId, `FYERS Step 4 (App Auth Code) failed: ${lastTokenErr}`);
          return {
            success: false,
            message: recorded.message,
            error: 'TOTP_RATE_LIMITED',
            rateLimitedUntilMs: recorded.untilMs,
          };
        }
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
        const rawMsg = `FYERS Step 5 (Secret Key) failed: ${step5.data?.message || 'Invalid App Secret Key'}`;
        if (this.isTotpRateLimitResponse(step5.status, step5.data?.message)) {
          const recorded = this.recordTotpRateLimit(fyersId, rawMsg);
          return {
            success: false,
            message: recorded.message,
            error: 'TOTP_RATE_LIMITED',
            rateLimitedUntilMs: recorded.untilMs,
          };
        }
        return {
          success: false,
          message: rawMsg,
          error: step5.data?.message || 'STEP5_VALIDATE_FAILED',
        };
      }

      this.clearTotpCooldown();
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

  private isRateLimitErrorMessage(msg: string): boolean {
    const lower = msg.toLowerCase();
    return (
      lower.includes('429') ||
      lower.includes('-360') ||
      lower.includes('-429') ||
      lower.includes('rate limit') ||
      lower.includes('too many requests') ||
      lower.includes('limit exceeded') ||
      lower.includes('requests/day') ||
      lower.includes('requests per day')
    );
  }

  private async requestFyersHistoryRows(
    fyersSymbol: string,
    resolution: string,
    startSec: number,
    endSec: number,
    contFlag: '0' | '1',
    authHeader: string,
  ): Promise<Array<[number, number, number, number, number, number]>> {
    const qs = new URLSearchParams({
      symbol: fyersSymbol,
      resolution,
      date_format: '0',
      range_from: String(startSec),
      range_to: String(endSec),
      cont_flag: contFlag,
    });
    const url = `${this.fyersApiBaseUrl}/data/history?${qs.toString()}`;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const payload = await this.requestJsonWithTimeout<FyersHistoryResponse>(url, {
          Authorization: authHeader,
        });
        if (payload?.s === 'no_data') {
          return [];
        }
        if (payload?.s === 'error' || (payload?.s !== 'ok' && !Array.isArray(payload?.candles))) {
          const msg = payload?.message || `FYERS history error (${payload?.code ?? 'ERR'})`;
          throw new Error(msg);
        }
        return payload.candles ?? [];
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt < 2 && !this.isRateLimitErrorMessage(msg) && msg.toLowerCase().includes('abort')) {
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
    throw lastErr ?? new Error('FYERS history request failed');
  }

  private parseFyersHistoryRows(
    rows: Array<[number, number, number, number, number, number]>,
    target: FyersTarget,
    timeframe: string,
    targetBucketMs: number,
    nowMs: number,
  ): StoredCandle[] {
    const out: StoredCandle[] = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const [tsSec, o, h, l, c, v] = row;
      if (![tsSec, o, h, l, c].every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
      const openTimeMs = tsSec < 1e12 ? tsSec * 1000 : tsSec;
      const vol = typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
      out.push({
        instrumentId: target.instrumentId,
        symbol: target.symbol,
        provider: 'FYERS',
        productType: target.productType,
        timeframe,
        openTimeMs,
        open: o,
        high: Math.max(o, h, l, c),
        low: Math.min(o, h, l, c),
        close: c,
        volume: vol,
        tradeCount: 0,
        isComplete: openTimeMs + targetBucketMs <= nowMs,
        source: 'fyers_rest',
        updatedAtMs: nowMs,
      });
    }
    return out;
  }

  private computeFyersHistoryChunkSpec(
    timeframe: string,
    plan: TimeframePlan,
    limit: number,
    isBoundedStart: boolean,
    requestedSpanSec: number,
  ): { chunkSpanSec: number; maxChunks: number } {
    const isDaily = plan.fyersResolution === 'D';
    // Use 355d (daily) & 90d (intraday) to stay safely inside FYERS's 366d / 100d IST calendar-date limits
    const maxApiSpanSec = isDaily ? 355 * 86_400 : 90 * 86_400;
    const tf = timeframe.trim();

    let chunkSpanSec = maxApiSpanSec;
    if (!isDaily) {
      if (plan.targetBucketMs <= 60_000) {
        chunkSpanSec = 20 * 86_400; // ~5,000 1m bars per chunk
      } else if (plan.targetBucketMs <= 180_000) {
        chunkSpanSec = 30 * 86_400;
      } else if (plan.targetBucketMs <= 300_000) {
        chunkSpanSec = 45 * 86_400;
      } else {
        chunkSpanSec = 90 * 86_400;
      }
    }

    if (isBoundedStart && requestedSpanSec > 0) {
      return {
        chunkSpanSec,
        maxChunks: Math.min(12, Math.max(1, Math.ceil(requestedSpanSec / chunkSpanSec))),
      };
    }

    if (isDaily) {
      if (tf === '12M') return { chunkSpanSec, maxChunks: 12 };
      if (tf.endsWith('M')) return { chunkSpanSec, maxChunks: 10 };
      if (tf === '1W' || tf === '1w' || tf.endsWith('W')) return { chunkSpanSec, maxChunks: 6 };
      if (plan.targetBucketMs > 86_400_000) return { chunkSpanSec, maxChunks: 6 };
      return { chunkSpanSec, maxChunks: limit > 600 ? 6 : limit > 240 ? 4 : 2 };
    }

    if (plan.targetBucketMs >= 6 * 3_600_000) return { chunkSpanSec, maxChunks: 5 };
    if (plan.targetBucketMs >= 4 * 3_600_000) return { chunkSpanSec, maxChunks: 4 };
    if (plan.targetBucketMs >= 2 * 3_600_000) return { chunkSpanSec, maxChunks: 3 };
    if (plan.targetBucketMs >= 3_600_000) return { chunkSpanSec, maxChunks: limit > 350 ? 3 : 2 };
    return { chunkSpanSec, maxChunks: 2 };
  }

  private async fetchSingleFyersWindowRows(
    fyersSymbol: string,
    plan: TimeframePlan,
    fallbackBaseRes: string | null,
    startSec: number,
    endSec: number,
    contFlag: '0' | '1',
    authHeader: string,
    preferFallbackRes: { active: boolean },
    allowFallbackSwitch: boolean,
  ): Promise<{ rows: Array<[number, number, number, number, number, number]>; usedResolution: string }> {
    const primaryRes = preferFallbackRes.active && fallbackBaseRes ? fallbackBaseRes : plan.fyersResolution;
    let rows: Array<[number, number, number, number, number, number]> = [];
    let usedResolution = primaryRes;
    let caughtPrimaryErr: unknown = null;

    try {
      rows = await this.requestFyersHistoryRows(
        fyersSymbol,
        primaryRes,
        startSec,
        endSec,
        contFlag,
        authHeader,
      );
    } catch (primaryErr) {
      const msg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
      if (
        !fallbackBaseRes ||
        preferFallbackRes.active ||
        !allowFallbackSwitch ||
        this.isAuthErrorMessage(msg) ||
        this.isRateLimitErrorMessage(msg)
      ) {
        throw primaryErr;
      }
      caughtPrimaryErr = primaryErr;
      rows = [];
    }

    // Fallback: if FYERS rejected native 2m/3m/10m/20m/45m/2h/4h (caughtPrimaryErr) OR returned
    // suspiciously few bars (<= 5) over a multi-day span (>= 5 days), retry with divisor base resolution.
    const shouldTryFallback =
      !preferFallbackRes.active &&
      allowFallbackSwitch &&
      Boolean(fallbackBaseRes) &&
      (caughtPrimaryErr !== null || (rows.length <= 5 && endSec - startSec >= 5 * 86_400));

    if (shouldTryFallback && fallbackBaseRes) {
      try {
        const baseRows = await this.requestFyersHistoryRows(
          fyersSymbol,
          fallbackBaseRes,
          startSec,
          endSec,
          contFlag,
          authHeader,
        );
        if (baseRows.length > rows.length || caughtPrimaryErr !== null) {
          rows = baseRows;
          usedResolution = fallbackBaseRes;
          preferFallbackRes.active = true;
        }
      } catch (fallbackErr) {
        if (caughtPrimaryErr !== null) {
          throw caughtPrimaryErr;
        }
        // Keep original native bars if native call succeeded and only sparse fallback failed
        void fallbackErr;
      }
    } else if (caughtPrimaryErr !== null) {
      throw caughtPrimaryErr;
    }

    return { rows, usedResolution };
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
    const isUnbounded = (!req.startTimeMs || req.startTimeMs <= 0) && (!req.endTimeMs || req.endTimeMs <= 0);
    const hasStart = typeof req.startTimeMs === 'number' && Number.isFinite(req.startTimeMs) && req.startTimeMs > 0;
    const endSec = Math.floor((req.endTimeMs && req.endTimeMs > 0 ? Math.min(req.endTimeMs, nowMs) : nowMs) / 1000);
    const historyCacheKey = `${fyersSymbol}::${req.timeframe}::history`;
    const pollCacheKey = `${fyersSymbol}::${req.timeframe}::poll`;
    const isLivePoll = isUnbounded && limit <= 10;

    if (isLivePoll) {
      // Reuse in-flight full history fetch if chart just opened (zero duplicate call!)
      const activeHistoryFlight = this.inFlightCandleRequests.get(historyCacheKey);
      if (activeHistoryFlight) {
        const all = await activeHistoryFlight;
        return all.slice(-limit);
      }
      // Reuse fresh history or poll cache (< 1.5s)
      const freshHistory = this.pollCache.get(historyCacheKey);
      if (freshHistory && freshHistory.candles.length > 0 && nowMs - freshHistory.fetchedAtMs < 1_500) {
        return freshHistory.candles.slice(-limit);
      }
      const freshPoll = this.pollCache.get(pollCacheKey);
      if (freshPoll && freshPoll.candles.length > 0 && nowMs - freshPoll.fetchedAtMs < 1_500) {
        return freshPoll.candles.slice(-limit);
      }
    }

    // If a live poll runs on a cold symbol (no history cached yet), let it warm ::history directly
    // so the parallel initial chart load joins the exact same request instead of racing.
    const useLightweightPoll = isLivePoll && this.pollCache.has(historyCacheKey);
    const cacheKey = useLightweightPoll
      ? pollCacheKey
      : isUnbounded
        ? historyCacheKey
        : `${fyersSymbol}::${req.timeframe}::${hasStart ? Math.floor(req.startTimeMs! / 60_000) : 0}::${Math.floor(endSec / 60)}::${limit}`;

    const pollTtlMs = useLightweightPoll ? 1_500 : isUnbounded ? 4_000 : 60_000;
    const cached = this.pollCache.get(cacheKey);
    if (
      cached &&
      cached.candles.length > 0 &&
      nowMs - cached.fetchedAtMs < pollTtlMs &&
      (useLightweightPoll || cached.exhausted || (cached.requestedLimit ?? cached.candles.length) >= limit)
    ) {
      return cached.candles.slice(-limit);
    }

    let inFlight = this.inFlightCandleRequests.get(cacheKey);
    if (!inFlight) {
      const contFlag: '0' | '1' = target.productType === 'FUTURES' ? '1' : '0';
      const fallbackBaseRes =
        plan.fyersResolution === '240' || plan.fyersResolution === '120'
          ? '60'
          : plan.fyersResolution === '45'
            ? '15'
            : plan.fyersResolution === '20' || plan.fyersResolution === '10'
              ? '5'
              : plan.fyersResolution === '2' || plan.fyersResolution === '3'
                ? '1'
                : null;

      const requestedStartSec = hasStart ? Math.floor(req.startTimeMs! / 1000) : 0;
      const requestedSpanSec = hasStart ? Math.max(60, endSec - requestedStartSec) : 0;
      const effectiveTargetBars = useLightweightPoll ? Math.max(limit, 5) : Math.max(limit, 350);
      const formingBucketOpenMs = alignTimeframeBucketOpenMs(nowMs, req.timeframe, plan.targetBucketMs, 19_800_000);
      const lightweightPollSpanSec = (() => {
        if (!plan.fyersNeedsResample) {
          return plan.fyersResolution === 'D' ? 35 * 86_400 : 10 * 86_400;
        }
        // For resampled higher TFs (1W/1M/3M/12M/3D/3h...), fetch from the start of the active forming
        // period (+ 2d IST buffer) so the forming candle has exact full OHLCV and never truncates history.
        const spanFromFormingSec = Math.ceil((nowMs - formingBucketOpenMs) / 1000) + 2 * 86_400;
        const maxSingleSec = plan.fyersResolution === 'D' ? 355 * 86_400 : 90 * 86_400;
        return Math.min(maxSingleSec, Math.max(10 * 86_400, spanFromFormingSec));
      })();
      const { chunkSpanSec, maxChunks } = useLightweightPoll
        ? {
            chunkSpanSec: lightweightPollSpanSec,
            maxChunks: 1,
          }
        : this.computeFyersHistoryChunkSpec(
            req.timeframe,
            plan,
            effectiveTargetBars,
            hasStart,
            requestedSpanSec,
          );

      inFlight = (async (): Promise<StoredCandle[]> => {
        const rawByOpenMs = new Map<number, StoredCandle>();
        const preferFallbackRes = { active: false };
        let anyNeedsResample = plan.fyersNeedsResample;
        let cursorEndSec = endSec;
        let oldestWindowStartSec = endSec;
        let consecutiveEmpty = 0;
        let firstError: unknown = null;
        let hitRateLimit = false;
        let fetchedChunks = 0;

        // Build backward chunk windows; fetch chunk 0 first so fast timeframes (1m/5m/15m/1h)
        // that already satisfy `effectiveTargetBars` in 1 call exit immediately with zero extra traffic.
        const ingestChunkResult = (
          res: { rows: Array<[number, number, number, number, number, number]>; usedResolution: string },
        ): number => {
          if (res.usedResolution !== plan.fyersResolution) {
            anyNeedsResample = true;
          }
          const parsed = this.parseFyersHistoryRows(
            res.rows,
            target,
            anyNeedsResample ? res.usedResolution : req.timeframe,
            plan.targetBucketMs,
            nowMs,
          );
          const beforeSize = rawByOpenMs.size;
          for (const c of parsed) {
            rawByOpenMs.set(c.openTimeMs, c);
          }
          return rawByOpenMs.size - beforeSize;
        };

        const estimateCurrentBars = (): number => {
          if (rawByOpenMs.size === 0) return 0;
          if (!anyNeedsResample) return rawByOpenMs.size;
          return resampleCandles(
            Array.from(rawByOpenMs.values()),
            req.timeframe,
            plan.targetBucketMs,
            nowMs,
          ).length;
        };

        while (fetchedChunks < maxChunks && cursorEndSec > 0) {
          if (hasStart && cursorEndSec <= requestedStartSec) break;
          // Chunk 0 runs alone to detect fallbackBaseRes & allow 1-call fast exit; remaining run in gentle batches of 2
          const isFirstChunk = fetchedChunks === 0;
          const batchSize = isFirstChunk ? 1 : Math.min(2, maxChunks - fetchedChunks);
          const batchWindows: Array<{ startSec: number; endSec: number }> = [];
          for (let b = 0; b < batchSize && cursorEndSec > 0; b += 1) {
            if (hasStart && cursorEndSec <= requestedStartSec) break;
            const winStartSec = hasStart
              ? Math.max(requestedStartSec, cursorEndSec - chunkSpanSec)
              : Math.max(0, cursorEndSec - chunkSpanSec);
            if (winStartSec >= cursorEndSec) break;
            batchWindows.push({ startSec: winStartSec, endSec: cursorEndSec });
            oldestWindowStartSec = Math.min(oldestWindowStartSec, winStartSec);
            // Step back by 1 second so adjacent windows don't drop midnight bars (rawByOpenMs deduplicates)
            cursorEndSec = winStartSec - 1;
          }
          if (batchWindows.length === 0) break;

          const batchResults = await Promise.all(
            batchWindows.map((w) =>
              this.fetchSingleFyersWindowRows(
                fyersSymbol,
                plan,
                fallbackBaseRes,
                w.startSec,
                w.endSec,
                contFlag,
                authHeader,
                preferFallbackRes,
                isFirstChunk,
              )
                .then((res) => ({ ok: true as const, res }))
                .catch((err: unknown) => ({ ok: false as const, err })),
            ),
          );

          fetchedChunks += batchWindows.length;
          let batchAdded = 0;
          for (const item of batchResults) {
            if (item.ok) {
              const count = ingestChunkResult(item.res);
              batchAdded += count;
              if (count === 0) {
                consecutiveEmpty += 1;
              } else {
                consecutiveEmpty = 0;
              }
            } else {
              if (firstError === null) firstError = item.err;
              const msg = item.err instanceof Error ? item.err.message : String(item.err);
              if (this.isAuthErrorMessage(msg)) {
                throw item.err;
              }
              if (this.isRateLimitErrorMessage(msg)) {
                hitRateLimit = true;
              }
              consecutiveEmpty += 1;
            }
          }

          if (hitRateLimit) {
            break;
          }
          // Stop once we have enough bars (unless caller asked for an explicit startTimeMs range)
          if (!hasStart && estimateCurrentBars() >= effectiveTargetBars) {
            break;
          }
          // Stop after 2 consecutive empty windows (genuinely reached listing/2017 history start)
          if (batchAdded === 0 && consecutiveEmpty >= 2) {
            break;
          }
          // Gentle pacing between multi-window batches to stay well below FYERS 10 req/s burst cap
          if (fetchedChunks < maxChunks && cursorEndSec > 0) {
            await new Promise((r) => setTimeout(r, 100));
          }
        }

        if (rawByOpenMs.size === 0 && firstError !== null) {
          throw firstError;
        }

        const mergedRaw = Array.from(rawByOpenMs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
        let finalCandles = anyNeedsResample
          ? resampleCandles(mergedRaw, req.timeframe, plan.targetBucketMs, nowMs)
          : mergedRaw.map((c) => ({ ...c, timeframe: req.timeframe }));

        // On lightweight poll for resampled higher TFs, emit ONLY the complete active forming bar
        // so partial window edges NEVER overwrite completed historical bars in HotCache/DuckDB.
        if (useLightweightPoll && anyNeedsResample) {
          const activeBars = finalCandles.filter((c) => c.openTimeMs >= formingBucketOpenMs);
          if (activeBars.length > 0) {
            finalCandles = activeBars;
          }
        } else if (
          !useLightweightPoll &&
          anyNeedsResample &&
          !hasStart &&
          finalCandles.length > 1 &&
          consecutiveEmpty < 2 &&
          oldestWindowStartSec > 0
        ) {
          // Drop the oldest partial bucket if the window cut off mid-week/mid-month/mid-year
          // so scroll-left pagination fetches that full boundary period cleanly without data loss.
          const oldestWinMs = oldestWindowStartSec * 1000;
          const boundarySlackMs = plan.fyersResolution === 'D' ? 3 * 86_400_000 : plan.sourceBucketMs * 2;
          if (oldestWinMs > finalCandles[0].openTimeMs + boundarySlackMs) {
            finalCandles = finalCandles.slice(1);
          }
        }

        if (typeof req.endTimeMs === 'number' && Number.isFinite(req.endTimeMs) && req.endTimeMs > 0) {
          finalCandles = finalCandles.filter((c) => c.openTimeMs <= req.endTimeMs!);
        }
        if (hasStart) {
          finalCandles = finalCandles.filter((c) => c.openTimeMs >= req.startTimeMs!);
        }

        if (finalCandles.length > 0) {
          const last = finalCandles[finalCandles.length - 1];
          this.lastQuotes.set(target.instrumentId, {
            price: last.close,
            bid: null,
            ask: null,
            updatedAtMs: nowMs,
          });
          // Never cache error-truncated partial results into pollCache
          if (firstError === null) {
            if (this.pollCache.size >= 128) {
              const oldest = this.pollCache.keys().next().value;
              if (oldest !== undefined) this.pollCache.delete(oldest);
            }
            const fetchedAtMs = Date.now();
            const exhausted = consecutiveEmpty >= 2;
            this.pollCache.set(cacheKey, {
              candles: finalCandles,
              fetchedAtMs,
              requestedLimit: limit,
              exhausted,
            });
            if (cacheKey === historyCacheKey) {
              this.pollCache.set(pollCacheKey, {
                candles: finalCandles.slice(-10),
                fetchedAtMs,
                requestedLimit: 10,
                exhausted,
              });
            }
          }
        }

        return finalCandles;
      })().finally(() => {
        if (this.inFlightCandleRequests.get(cacheKey) === inFlight) {
          this.inFlightCandleRequests.delete(cacheKey);
        }
      });
      this.inFlightCandleRequests.set(cacheKey, inFlight);
    }

    const allCandles = await inFlight;
    return allCandles.slice(-limit);
  }

  // Yahoo Finance public fallback removed — FYERS adapter strictly uses FYERS v3 API
  // (either local Desktop credentials OR the Centralized FYERS Auto-Token Cloud Hub on Cloudflare Worker).

  private async isCentralCloudFyersConnected(): Promise<boolean> {
    if (!this.centralCloudWorkerUrl) return false;
    const nowMs = Date.now();
    const ttlMs = this.centralHubStatusCache?.connected ? 30_000 : 5_000;
    if (this.centralHubStatusCache && nowMs - this.centralHubStatusCache.checkedAtMs < ttlMs) {
      return this.centralHubStatusCache.connected;
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(this.timeoutMs, 5_000));
      try {
        const res = await this.fetchFn(`${this.centralCloudWorkerUrl}/api/fyers/status`, {
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
          signal: controller.signal,
        });
        if (!res.ok) {
          this.centralHubStatusCache = { connected: false, checkedAtMs: nowMs };
          return false;
        }
        const json = (await res.json()) as { connected?: boolean };
        const connected = Boolean(json?.connected);
        this.centralHubStatusCache = { connected, checkedAtMs: nowMs };
        return connected;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      this.centralHubStatusCache = { connected: false, checkedAtMs: nowMs };
      return false;
    }
  }

  private async fetchCandlesFromCentralCloudHub(
    target: FyersTarget,
    fyersSymbol: string,
    req: FeedCandleRequest,
    limit: number,
  ): Promise<StoredCandle[] | null> {
    if (!this.centralCloudWorkerUrl) return null;
    if (!(await this.isCentralCloudFyersConnected())) return null;
    try {
      const qs = new URLSearchParams({
        provider: 'FYERS',
        symbol: fyersSymbol,
        timeframe: req.timeframe,
        limit: String(Math.min(1_000, Math.max(10, limit))),
      });
      if (typeof req.endTimeMs === 'number' && Number.isFinite(req.endTimeMs) && req.endTimeMs > 0) {
        qs.set('endTimeMs', String(Math.floor(req.endTimeMs)));
      }
      const url = `${this.centralCloudWorkerUrl}/api/market/candles?${qs.toString()}`;
      const payload = await this.requestJsonWithTimeout<{
        ok?: boolean;
        candles?: Array<{
          openTimeMs: number;
          open: number;
          high: number;
          low: number;
          close: number;
          volume: number;
          isComplete?: boolean;
        }>;
      }>(url);
      if (!payload?.ok || !Array.isArray(payload.candles) || payload.candles.length === 0) {
        return null;
      }
      const nowMs = Date.now();
      const mapped: StoredCandle[] = [];
      for (const c of payload.candles) {
        if (
          !c ||
          !Number.isFinite(c.openTimeMs) ||
          c.openTimeMs <= 0 ||
          !Number.isFinite(c.open) ||
          c.open <= 0 ||
          !Number.isFinite(c.high) ||
          c.high <= 0 ||
          !Number.isFinite(c.low) ||
          c.low <= 0 ||
          !Number.isFinite(c.close) ||
          c.close <= 0 ||
          c.high < Math.max(c.open, c.close, c.low) ||
          c.low > Math.min(c.open, c.close, c.high)
        ) {
          continue;
        }
        const safeVolume =
          c.volume === undefined || c.volume === null
            ? 0
            : Number.isFinite(c.volume) && c.volume >= 0
              ? c.volume
              : -1;
        if (safeVolume < 0) continue;
        mapped.push({
          instrumentId: target.instrumentId,
          symbol: target.symbol,
          provider: 'FYERS',
          productType: target.productType,
          timeframe: req.timeframe,
          openTimeMs: c.openTimeMs,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: safeVolume,
          isComplete: c.isComplete !== false,
          source: 'fyers_cloud_hub',
          updatedAtMs: nowMs,
        });
      }
      if (mapped.length > 0) {
        const last = mapped[mapped.length - 1];
        this.lastQuotes.set(target.instrumentId, {
          price: last.close,
          bid: null,
          ask: null,
          updatedAtMs: Date.now(),
        });
      }
      return mapped.slice(-limit);
    } catch {
      return null;
    }
  }

  private async fetchOrderBookFromCentralCloudHub(
    target: FyersTarget,
    fyersSymbol: string,
    req: FeedOrderBookRequest,
    tickSize: number,
  ): Promise<OrderBookSnapshotDTO | null> {
    if (!this.centralCloudWorkerUrl) return null;
    if (!(await this.isCentralCloudFyersConnected())) return null;
    try {
      const url = `${this.centralCloudWorkerUrl}/api/market/depth?provider=FYERS&symbol=${encodeURIComponent(fyersSymbol)}&live=1`;
      const payload = await this.requestJsonWithTimeout<{
        ok?: boolean;
        ltp?: number;
        totalBidQty?: number;
        totalAskQty?: number;
        updatedAtMs?: number;
        bids?: Array<{ price: number; qty: number; orders: number }>;
        asks?: Array<{ price: number; qty: number; orders: number }>;
      }>(url);
      if (!payload?.ok || (!payload.bids?.length && !payload.asks?.length)) {
        return null;
      }
      const nowMs = Date.now();
      const aggStep = typeof req.aggregationStep === 'number' && Number.isFinite(req.aggregationStep) && req.aggregationStep > 0 ? req.aggregationStep : 0;
      const effectiveTick = aggStep > 0 ? aggStep : tickSize;
      const bucketCloudSide = (
        rows: Array<{ price: number; qty: number; orders?: number }>,
        side: 'BID' | 'ASK',
      ): OrderBookLevelDTO[] => {
        const map = new Map<number, { qty: number; ord: number; hasOrd: boolean }>();
        for (let i = 0; i < rows.length; i += 1) {
          const p = Number(rows[i].price);
          const q = Number(rows[i].qty);
          if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(q) || q <= 0) continue;
          const bp =
            aggStep > 0
              ? Number(((side === 'BID' ? Math.floor(p / aggStep + 1e-9) : Math.ceil(p / aggStep - 1e-9)) * aggStep).toFixed(6))
              : p;
          const ord = typeof rows[i].orders === 'number' && Number.isFinite(rows[i].orders) ? Math.trunc(rows[i].orders!) : 0;
          const cur = map.get(bp);
          if (cur) {
            cur.qty += q;
            cur.ord += ord;
            if (rows[i].orders !== undefined) cur.hasOrd = true;
          } else {
            map.set(bp, { qty: q, ord, hasOrd: rows[i].orders !== undefined });
          }
        }
        const sorted = Array.from(map.entries()).sort((a, b) => (side === 'BID' ? b[0] - a[0] : a[0] - b[0]));
        let cum = 0;
        return sorted.map(([price, entry]) => {
          cum += entry.qty;
          return entry.hasOrd
            ? { price, quantity: entry.qty, total: cum, orderCount: entry.ord }
            : { price, quantity: entry.qty, total: cum };
        });
      };
      const bids = bucketCloudSide(payload.bids ?? [], 'BID');
      const asks = bucketCloudSide(payload.asks ?? [], 'ASK');
      const cumBid = bids.length > 0 ? bids[bids.length - 1].total : 0;
      const cumAsk = asks.length > 0 ? asks[asks.length - 1].total : 0;
      const bestBid = bids[0]?.price ?? null;
      const bestAsk = asks[0]?.price ?? null;
      const spread = bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
      const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : payload.ltp ?? null;
      const windowMinBidIdx = bids.length > 0 && effectiveTick > 0 ? Math.round(bids[bids.length - 1].price / effectiveTick) : 0;
      const windowMaxAskIdx = asks.length > 0 && effectiveTick > 0 ? Math.round(asks[asks.length - 1].price / effectiveTick) : 0;
      if (midpoint !== null) {
        this.lastQuotes.set(target.instrumentId, {
          price: payload.ltp ?? midpoint,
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
        tickSize: effectiveTick,
        status: 'SYNCHRONIZED',
        statusReason: null,
        sequence: null,
        exchangeTimestampMs: payload.updatedAtMs ?? nowMs,
        updatedAtMs: nowMs,
        requestedDepth: Math.max(5, Math.min(50, Math.floor(req.depth ?? 5))),
        supportedMaxDepth: 5,
        aggregationStep: aggStep,
        rawBidCount: bids.length,
        rawAskCount: asks.length,
        bestBid,
        bestAsk,
        spread,
        spreadPct: spread !== null && midpoint && midpoint > 0 ? (spread / midpoint) * 100 : null,
        midpoint,
        totalBidQty: payload.totalBidQty ?? cumBid,
        totalAskQty: payload.totalAskQty ?? cumAsk,
        bids,
        asks,
        depthCapability: 'SHALLOW_5',
        windowMinBidIdx,
        windowMaxAskIdx,
        metrics: { snapshotCount: 1, updateCount: 0, gapResyncCount: 0, staleEventsCount: 0 },
      };
    } catch {
      return null;
    }
  }

  public async fetchCandles(req: FeedCandleRequest): Promise<StoredCandle[]> {
    const target = resolveFyersTarget(req.instrumentId || req.symbol);
    const meta = this.catalogMetaById.get(target.instrumentId.toUpperCase());
    const fyersSymbol = meta?.fyersSymbol ?? target.fyersSymbol;
    const plan = resolveFyersPlan(req.timeframe);
    if (!plan) {
      return [];
    }
    const limit = Math.max(1, Math.min(5_000, Math.floor(req.limit ?? 500)));

    let authHeader = this.getAuthHeader();
    if (!authHeader) {
      authHeader = await this.tryAutoRefreshAuthHeader();
    }

    let v3FailureMsg: string | null = null;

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
            } catch (retryErr) {
              const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
              v3FailureMsg = this.lastTokenRefreshError
                ? `${this.lastTokenRefreshError} (${retryMsg})`
                : retryMsg;
            }
          } else {
            v3FailureMsg = this.lastTokenRefreshError
              ? `${this.lastTokenRefreshError} (${errMsg})`
              : errMsg;
          }
        } else {
          v3FailureMsg = errMsg;
        }
      }
    }

    // 2. Centralized FYERS Auto-Token Cloud Hub fallback (when local Desktop FYERS creds are absent or direct v3 failed)
    if (this.centralCloudWorkerUrl) {
      const cloudBars = await this.fetchCandlesFromCentralCloudHub(target, fyersSymbol, req, limit);
      if (cloudBars && cloudBars.length > 0) {
        this.status.requestsSucceeded += 1;
        this.status.status = 'OK';
        this.status.endpoint = this.centralCloudWorkerUrl;
        this.status.lastSyncAt = new Date().toISOString();
        this.status.lastError = null;
        return cloudBars;
      }
    }

    // Strict FYERS v3 API mode (Yahoo Finance fallback permanently removed)
    const cooldownState = this.getTotpCooldownState();
    const hasConfiguredApp = Boolean(normalizeFyersAppId(this.getCredentials?.()?.appId ?? ''));
    const msg =
      cooldownState.message ||
      v3FailureMsg ||
      (hasConfiguredApp ? this.lastTokenRefreshError : null) ||
      `Connect your FYERS App ID & Access Token in Account → FYERS Settings to stream ${target.symbol} (${target.productType}).`;
    this.status.requestsFailed += 1;
    this.status.status = 'DEGRADED';
    this.status.lastError = msg;
    throw new Error(msg);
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

          const aggStep = typeof req.aggregationStep === 'number' && Number.isFinite(req.aggregationStep) && req.aggregationStep > 0 ? req.aggregationStep : 0;
          const baseTick = entry.tick_Size && entry.tick_Size > 0 ? entry.tick_Size : tickSize;
          const effectiveTick = aggStep > 0 ? aggStep : baseTick;
          const bucketDirectSide = (
            rows: Array<{ price?: number; volume?: number; ord?: number }>,
            side: 'BID' | 'ASK',
          ): OrderBookLevelDTO[] => {
            const map = new Map<number, { qty: number; ord: number; hasOrd: boolean }>();
            for (let i = 0; i < rows.length; i += 1) {
              const p = rows[i].price ?? 0;
              const q = rows[i].volume ?? 0;
              if (p <= 0 || q <= 0) continue;
              const bp =
                aggStep > 0
                  ? Number(((side === 'BID' ? Math.floor(p / aggStep + 1e-9) : Math.ceil(p / aggStep - 1e-9)) * aggStep).toFixed(6))
                  : p;
              const ord = typeof rows[i].ord === 'number' && Number.isFinite(rows[i].ord) && rows[i].ord! >= 0 ? Math.trunc(rows[i].ord!) : 0;
              const cur = map.get(bp);
              if (cur) {
                cur.qty += q;
                cur.ord += ord;
                if (typeof rows[i].ord === 'number') cur.hasOrd = true;
              } else {
                map.set(bp, { qty: q, ord, hasOrd: typeof rows[i].ord === 'number' });
              }
            }
            const sorted = Array.from(map.entries()).sort((a, b) => (side === 'BID' ? b[0] - a[0] : a[0] - b[0]));
            let cum = 0;
            return sorted.map(([price, item]) => {
              cum += item.qty;
              return item.hasOrd
                ? { price, quantity: item.qty, total: cum, orderCount: item.ord }
                : { price, quantity: item.qty, total: cum };
            });
          };
          const bids = bucketDirectSide(rawBids, 'BID');
          const asks = bucketDirectSide(rawAsks, 'ASK');
          const cumBid = bids.length > 0 ? bids[bids.length - 1].total : 0;
          const cumAsk = asks.length > 0 ? asks[asks.length - 1].total : 0;

          const bestBid = bids[0]?.price ?? null;
          const bestAsk = asks[0]?.price ?? null;
          const spread = bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
          const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : entry.ltp ?? null;
          const windowMinBidIdx =
            bids.length > 0 && effectiveTick > 0 ? Math.round(bids[bids.length - 1].price / effectiveTick) : 0;
          const windowMaxAskIdx =
            asks.length > 0 && effectiveTick > 0 ? Math.round(asks[asks.length - 1].price / effectiveTick) : 0;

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
            tickSize: effectiveTick,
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
            depthCapability: 'SHALLOW_5',
            windowMinBidIdx,
            windowMaxAskIdx,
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

    // Centralized FYERS Cloud Hub 5-level L2 Depth fallback when local credentials are absent
    if (!authHeader && this.centralCloudWorkerUrl) {
      const cloudBook = await this.fetchOrderBookFromCentralCloudHub(target, fyersSymbol, req, tickSize);
      if (cloudBook) return cloudBook;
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
