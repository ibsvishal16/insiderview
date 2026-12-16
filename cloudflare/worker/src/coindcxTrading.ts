/**
 * CoinDCX Real Trading API Engine (Spot & Perpetual Futures) for Insiderview Cloud Edge Worker.
 *
 * Security & Real-Money Financial Guarantees:
 *  - Every user's CoinDCX API Key + API Secret is encrypted at rest in Cloudflare D1
 *    (`user_broker_connections`, broker_id = 'coindcx_live') using per-user AES-256-GCM.
 *  - Raw API secrets are NEVER logged or returned to any client response.
 *  - All private CoinDCX requests sign the exact serialized JSON payload with HMAC-SHA256
 *    (`X-AUTH-APIKEY` + `X-AUTH-SIGNATURE`).
 *  - Real live CoinDCX instrument specifications (`/derivatives/futures/data/instrument`,
 *    `/derivatives/futures/data/conversions`, `/exchange/v1/markets_details`, and RT mark prices)
 *    enforce exact min_quantity, quantity_increment (floored down), price_increment, min_notional,
 *    max_leverage, SL/TP direction, `position_margin_type` (default `isolated`), and `client_order_id`
 *    idempotency BEFORE transmitting any real order to CoinDCX.
 *  - Open position P&L overlays real-time Mark Price from `public.coindcx.com` + CoinDCX's
 *    official `settlement_currency_avg_price` / live USDT->INR conversion rate.
 */

import type { WorkerEnv } from './types';
import {
  decryptBrokerCredentials,
  encryptBrokerCredentials,
  ensureUserBrokersSchema,
  maskBrokerLabel,
  type BrokerFetchLike,
} from './userBrokers';
import {
  computeCoinDcxOrderAudit,
  type CoinDcxInstrumentSpec,
  type CoinDcxMarginCurrency,
  type CoinDcxMarginMode,
  type CoinDcxMarketType,
} from '../../../src/services/trading/CoinDcxRealMath';

export type { CoinDcxInstrumentSpec, CoinDcxMarginCurrency, CoinDcxMarginMode, CoinDcxMarketType };

const COINDCX_API_BASE = 'https://api.coindcx.com';
const COINDCX_PUBLIC_BASE = 'https://public.coindcx.com';
const COINDCX_BROKER_ID = 'coindcx_live';
const encoder = new TextEncoder();

export interface CoinDcxStoredCredentials {
  apiKey: string;
  apiSecret: string;
  defaultMarginCurrency: CoinDcxMarginCurrency;
  defaultLeverage: number;
  defaultMarginMode: CoinDcxMarginMode;
  clientLabel: string;
  savedAtMs: number;
}

export interface CoinDcxLiveStatusView {
  connected: boolean;
  verified: boolean;
  maskedKey: string | null;
  clientLabel: string | null;
  defaultMarginCurrency: CoinDcxMarginCurrency;
  defaultLeverage: number;
  defaultMarginMode: CoinDcxMarginMode;
  connectedAtMs: number | null;
  updatedAtMs: number | null;
}

export interface CoinDcxSpotBalanceItem {
  currency: string;
  available: number;
  locked: number;
  total: number;
}

export interface CoinDcxFuturesWalletItem {
  id: string;
  currency: string;
  balance: number;
  lockedBalance: number;
  crossOrderMargin: number;
  crossUserMargin: number;
}

export interface CoinDcxFuturesPositionItem {
  id: string;
  pair: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  quantity: number;
  avgPrice: number;
  markPrice: number;
  liquidationPrice: number | null;
  leverage: number;
  marginMode: CoinDcxMarginMode;
  lockedMargin: number;
  marginCurrency: string;
  /** Average USDT->INR conversion rate for INR-margined positions */
  settlementRate: number;
  unrealizedPnl: number | null;
  unrealizedPnlUsdt: number | null;
  roePct: number | null;
  takeProfitTrigger: number | null;
  stopLossTrigger: number | null;
  updatedAtMs: number;
}

export interface CoinDcxLiveOrderItem {
  id: string;
  marketType: CoinDcxMarketType;
  pair: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: string;
  status: string;
  price: number;
  stopPrice: number | null;
  quantity: number;
  remainingQuantity: number;
  leverage: number | null;
  marginCurrency: string | null;
  createdAtMs: number;
}

export interface CoinDcxLiveAccountSnapshot {
  ok: boolean;
  connected: boolean;
  usdtInrRate: number | null;
  spotBalances: CoinDcxSpotBalanceItem[];
  futuresWallets: CoinDcxFuturesWalletItem[];
  positions: CoinDcxFuturesPositionItem[];
  orders: CoinDcxLiveOrderItem[];
  fetchedAtMs: number;
  warnings: string[];
  error?: string;
}

export interface CoinDcxPlaceOrderInput {
  marketType: CoinDcxMarketType;
  symbol: string;
  pair?: string;
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT';
  quantity: number;
  price?: number;
  leverage?: number;
  marginCurrency?: CoinDcxMarginCurrency;
  marginMode?: CoinDcxMarginMode;
  slPrice?: number | null;
  tpPrice?: number | null;
  clientOrderId?: string;
}

// Lightweight per-isolate short-TTL caches for public CoinDCX exchange metadata
let cachedUsdtInrFx: { rate: number; fetchedAtMs: number } | null = null;
let cachedFuturesRt: { prices: Record<string, { ls?: number; mp?: number }>; fetchedAtMs: number } | null = null;
let cachedSpotTickers: { prices: Record<string, number>; fetchedAtMs: number } | null = null;
let cachedSpotMarkets: { list: Array<Record<string, unknown>>; fetchedAtMs: number } | null = null;
const MAX_CACHED_FUTURES_SPECS = 200;
const cachedFuturesSpec = new Map<string, { spec: CoinDcxInstrumentSpec; fetchedAtMs: number }>();

export function __resetCoinDcxPublicCachesForTests(): void {
  cachedUsdtInrFx = null;
  cachedFuturesRt = null;
  cachedSpotTickers = null;
  cachedSpotMarkets = null;
  cachedFuturesSpec.clear();
}

async function fetchPublicWithTimeout(
  fetchFn: BrokerFetchLike,
  url: string,
  timeoutMs = 8_000,
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchFn(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'Insiderview/1.0' },
      signal: controller?.signal,
    });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function generateSafeClientOrderId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `iv_${crypto.randomUUID().replace(/-/g, '').slice(0, 32)}`;
    }
  } catch {
    // Fallback below
  }
  return `iv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`.slice(0, 36);
}

export function clampCoinDcxLeverage(raw: unknown, fallback = 5, maxCap = 100): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n < 1) return Math.min(maxCap, fallback);
  return Math.min(maxCap, Math.max(1, n));
}

export function normalizeCoinDcxMarginCurrency(
  raw: unknown,
  fallback: CoinDcxMarginCurrency = 'INR',
): CoinDcxMarginCurrency {
  const up = String(raw || '').trim().toUpperCase();
  if (up === 'USDT') return 'USDT';
  if (up === 'INR') return 'INR';
  return fallback;
}

export function normalizeCoinDcxMarginMode(
  raw: unknown,
  fallback: CoinDcxMarginMode = 'isolated',
): CoinDcxMarginMode {
  const low = String(raw || '').trim().toLowerCase();
  if (low === 'crossed' || low === 'cross') return 'crossed';
  if (low === 'isolated') return 'isolated';
  return fallback;
}

/**
 * Converts Insiderview symbol/pair into CoinDCX Futures pair format (e.g. `B-BTC_USDT`).
 */
export function normalizeCoinDcxFuturesPair(symbol: string, explicitPair?: string): string {
  const rawPair = String(explicitPair || '').trim().toUpperCase();
  const pairMatch = /^B-([A-Z0-9]+)_([A-Z0-9]+)$/.exec(rawPair);
  if (pairMatch) {
    const [, base, quote] = pairMatch;
    return `B-${base}_${quote === 'INR' ? 'USDT' : quote}`;
  }
  const clean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/^(?:COINDCX_FUTURES|COINDCX_SPOT|COINDCX|BINANCE_FUTURES|BINANCE_SPOT|BINANCE):/i, '')
    .replace(/^(?:FUTURES|SPOT):/i, '')
    .replace(/^B-/, '')
    .replace(/[-_]?PERP(?:ETUAL)?$/i, '')
    .replace(/[^A-Z0-9_]/g, '');

  if (!clean) return '';
  if (clean.includes('_')) {
    const [base, quote] = clean.split('_');
    if (base && quote) {
      return `B-${base}_${quote === 'INR' ? 'USDT' : quote}`;
    }
  }
  if (clean.endsWith('USDT') && clean.length > 4) {
    return `B-${clean.slice(0, -4)}_USDT`;
  }
  if (clean.endsWith('INR') && clean.length > 3) {
    return `B-${clean.slice(0, -3)}_USDT`;
  }
  if (clean.endsWith('USD') && clean.length > 3) {
    return `B-${clean.slice(0, -3)}_USDT`;
  }
  return `B-${clean}_USDT`;
}

/**
 * Converts Insiderview symbol/pair into CoinDCX Spot market format (e.g. `BTCINR` or `BTCUSDT`).
 */
export function normalizeCoinDcxSpotMarket(symbol: string, explicitPair?: string): string {
  const rawPair = String(explicitPair || '').trim().toUpperCase();
  const candidate = rawPair || String(symbol || '').trim().toUpperCase();
  return candidate
    .replace(/^(?:COINDCX_FUTURES|COINDCX_SPOT|COINDCX|BINANCE_FUTURES|BINANCE_SPOT|BINANCE):/i, '')
    .replace(/^(?:FUTURES|SPOT):/i, '')
    .replace(/^[A-Z]{1,3}-/, '')
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Generates exact lowercase hex HMAC-SHA256 digest required by CoinDCX `X-AUTH-SIGNATURE`.
 */
export async function signCoinDcxBody(apiSecret: string, jsonBody: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(jsonBody));
  const bytes = new Uint8Array(sigBuf);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function fetchCoinDcxUsdtInrRate(
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<number | null> {
  const now = Date.now();
  if (cachedUsdtInrFx && now - cachedUsdtInrFx.fetchedAtMs < 30_000) {
    return cachedUsdtInrFx.rate;
  }
  try {
    const res = await fetchPublicWithTimeout(
      fetchFn,
      `${COINDCX_API_BASE}/exchange/v1/derivatives/futures/data/conversions`,
      8_000,
    );
    if (!res.ok) return cachedUsdtInrFx?.rate ?? null;
    const raw = (await res.json()) as
      | Array<{ symbol?: string; conversion_price?: number | string }>
      | { value?: Array<{ symbol?: string; conversion_price?: number | string }> };
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.value) ? raw.value : [];
    const hit = list.find((item) => String(item.symbol || '').toUpperCase() === 'USDTINR') ?? list[0];
    const rate = Number(hit?.conversion_price ?? 0);
    if (Number.isFinite(rate) && rate > 10) {
      cachedUsdtInrFx = { rate, fetchedAtMs: now };
      return rate;
    }
  } catch {
    // non-fatal
  }
  return cachedUsdtInrFx?.rate ?? null;
}

export async function fetchCoinDcxFuturesRtMap(
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<Record<string, { ls?: number; mp?: number }>> {
  const now = Date.now();
  if (cachedFuturesRt && now - cachedFuturesRt.fetchedAtMs < 2_000) {
    return cachedFuturesRt.prices;
  }
  try {
    const res = await fetchPublicWithTimeout(
      fetchFn,
      `${COINDCX_PUBLIC_BASE}/market_data/v3/current_prices/futures/rt`,
      6_000,
    );
    if (!res.ok) return cachedFuturesRt?.prices ?? {};
    const json = (await res.json()) as {
      prices?: Record<string, { ls?: string | number; mp?: string | number }>;
    };
    const out: Record<string, { ls?: number; mp?: number }> = {};
    if (json?.prices && typeof json.prices === 'object') {
      for (const [k, v] of Object.entries(json.prices)) {
        const ls = Number(v?.ls ?? 0);
        const mp = Number(v?.mp ?? 0);
        out[k.toUpperCase()] = {
          ls: Number.isFinite(ls) && ls > 0 ? ls : undefined,
          mp: Number.isFinite(mp) && mp > 0 ? mp : undefined,
        };
      }
      cachedFuturesRt = { prices: out, fetchedAtMs: now };
      return out;
    }
  } catch {
    // non-fatal
  }
  return cachedFuturesRt?.prices ?? {};
}

export async function fetchCoinDcxSpotTickerMap(
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<Record<string, number>> {
  const now = Date.now();
  if (cachedSpotTickers && now - cachedSpotTickers.fetchedAtMs < 3_000) {
    return cachedSpotTickers.prices;
  }
  try {
    const res = await fetchPublicWithTimeout(fetchFn, `${COINDCX_API_BASE}/exchange/ticker`, 6_000);
    if (!res.ok) return cachedSpotTickers?.prices ?? {};
    const list = (await res.json()) as Array<{ market?: string; last_price?: string | number }>;
    if (Array.isArray(list)) {
      const out: Record<string, number> = {};
      for (const item of list) {
        const m = String(item?.market || '').trim().toUpperCase();
        const px = Number(item?.last_price ?? 0);
        if (m && Number.isFinite(px) && px > 0) {
          out[m] = px;
        }
      }
      cachedSpotTickers = { prices: out, fetchedAtMs: now };
      return out;
    }
  } catch {
    // non-fatal
  }
  return cachedSpotTickers?.prices ?? {};
}

export async function fetchCoinDcxInstrumentSpec(
  params: {
    marketType: CoinDcxMarketType;
    symbol: string;
    pair?: string;
    marginCurrency?: CoinDcxMarginCurrency;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<CoinDcxInstrumentSpec> {
  const now = Date.now();
  const marketType: CoinDcxMarketType = params.marketType === 'SPOT' ? 'SPOT' : 'FUTURES';

  if (marketType === 'FUTURES') {
    const pair = normalizeCoinDcxFuturesPair(params.symbol, params.pair);
    const marginCurrency = normalizeCoinDcxMarginCurrency(params.marginCurrency, 'INR');
    const cacheKey = `${pair}::${marginCurrency}`;

    const [fxRate, rtMap] = await Promise.all([
      fetchCoinDcxUsdtInrRate(fetchFn),
      fetchCoinDcxFuturesRtMap(fetchFn),
    ]);
    const rt = rtMap[pair];

    const cached = cachedFuturesSpec.get(cacheKey);
    if (cached && now - cached.fetchedAtMs < 30_000) {
      return {
        ...cached.spec,
        usdtInrConversionRate: fxRate ?? cached.spec.usdtInrConversionRate,
        livePrice: rt?.ls ?? rt?.mp ?? cached.spec.livePrice,
        liveMarkPrice: rt?.mp ?? rt?.ls ?? cached.spec.liveMarkPrice,
      };
    }

    try {
      const url = `${COINDCX_API_BASE}/exchange/v1/derivatives/futures/data/instrument?pair=${encodeURIComponent(pair)}&margin_currency_short_name=${encodeURIComponent(marginCurrency)}`;
      const res = await fetchPublicWithTimeout(fetchFn, url, 8_000);
      if (res.ok) {
        const json = (await res.json()) as { instrument?: Record<string, unknown> };
        const inst = json?.instrument;
        if (inst && typeof inst === 'object') {
          const finiteOr = (raw: unknown, fb: number) => {
            const n = Number(raw);
            return Number.isFinite(n) ? n : fb;
          };
          const spec: CoinDcxInstrumentSpec = {
            marketType: 'FUTURES',
            pair: String(inst.pair || pair).toUpperCase(),
            symbol: String(inst.pair || pair).toUpperCase().replace(/^B-/, '').replace(/_/g, ''),
            status: String(inst.status || 'active'),
            exitOnly: Boolean(inst.exit_only),
            quoteCurrency: String(inst.quote_currency_short_name || 'USDT').toUpperCase(),
            baseCurrency: String(inst.underlying_currency_short_name || inst.position_currency_short_name || pair.replace(/^B-/, '').split('_')[0]).toUpperCase(),
            marginCurrency,
            usdtInrConversionRate: fxRate,
            livePrice: rt?.ls ?? rt?.mp ?? null,
            liveMarkPrice: rt?.mp ?? rt?.ls ?? null,
            minQuantity: Number(inst.min_quantity ?? inst.min_trade_size ?? 0.001) || 0.001,
            maxQuantity: Number(inst.max_quantity ?? 100_000) || 100_000,
            maxMarketOrderQuantity: Number(inst.max_market_order_quantity ?? 0) || null,
            quantityIncrement: Number(inst.quantity_increment ?? inst.min_quantity ?? 0.001) || 0.001,
            priceIncrement: Number(inst.price_increment ?? 0.01) || 0.01,
            minPrice: finiteOr(inst.min_price, 0),
            maxPrice: finiteOr(inst.max_price, 0),
            minNotional: finiteOr(inst.min_notional, 5),
            maxLeverageLong: Number(inst.max_leverage_long ?? 10) || 10,
            maxLeverageShort: Number(inst.max_leverage_short ?? inst.max_leverage_long ?? 10) || 10,
            makerFeePct: finiteOr(inst.maker_fee, 0.0236),
            takerFeePct: finiteOr(inst.taker_fee, 0.059),
            safetyPercentage: finiteOr(inst.safety_percentage, 1.5),
            liquidationFeePct: finiteOr(inst.liquidation_fee, 1.0),
            source: 'COINDCX_LIVE_SPEC',
          };
          cachedFuturesSpec.set(cacheKey, { spec, fetchedAtMs: now });
          if (cachedFuturesSpec.size > MAX_CACHED_FUTURES_SPECS) {
            const oldestKey = cachedFuturesSpec.keys().next().value;
            if (oldestKey) cachedFuturesSpec.delete(oldestKey);
          }
          return spec;
        }
      }
    } catch {
      // Fall through to conservative fallback
    }

    return {
      marketType: 'FUTURES',
      pair,
      symbol: pair.replace(/^B-/, '').replace(/_/g, ''),
      status: 'active',
      exitOnly: false,
      quoteCurrency: 'USDT',
      baseCurrency: pair.replace(/^B-/, '').split('_')[0] || 'CRYPTO',
      marginCurrency,
      usdtInrConversionRate: fxRate,
      livePrice: rt?.ls ?? rt?.mp ?? null,
      liveMarkPrice: rt?.mp ?? rt?.ls ?? null,
      minQuantity: 0.001,
      maxQuantity: 1000,
      maxMarketOrderQuantity: null,
      quantityIncrement: 0.001,
      priceIncrement: 0.1,
      minPrice: 0,
      maxPrice: 0,
      minNotional: 10,
      maxLeverageLong: 10,
      maxLeverageShort: 10,
      makerFeePct: 0.0236,
      takerFeePct: 0.059,
      safetyPercentage: 1.5,
      liquidationFeePct: 1.0,
      source: 'FALLBACK',
    };
  }

  // Spot instrument lookup via `/exchange/v1/markets_details` + live `/exchange/ticker` price
  const market = normalizeCoinDcxSpotMarket(params.symbol, params.pair);
  const spotTickersPromise = fetchCoinDcxSpotTickerMap(fetchFn);
  let list = cachedSpotMarkets && now - cachedSpotMarkets.fetchedAtMs < 60_000 ? cachedSpotMarkets.list : null;
  if (!list) {
    try {
      const res = await fetchPublicWithTimeout(fetchFn, `${COINDCX_API_BASE}/exchange/v1/markets_details`, 8_000);
      if (res.ok) {
        const json = (await res.json()) as Array<Record<string, unknown>>;
        if (Array.isArray(json)) {
          list = json;
          cachedSpotMarkets = { list, fetchedAtMs: now };
        }
      }
    } catch {
      // non-fatal
    }
  }
  const spotTickers = await spotTickersPromise;
  const spotLivePrice = spotTickers[market] ?? null;

  const matchingMarkets = list?.filter(
    (m) =>
      String(m.coindcx_name || '').toUpperCase() === market ||
      String(m.symbol || '').toUpperCase() === market,
  );
  const hit =
    matchingMarkets?.find((m) => String(m.status || '').toLowerCase() === 'active') ??
    matchingMarkets?.[0];
  if (hit) {
    const basePrecision = Number(hit.base_currency_precision ?? 2);
    const priceInc = Number.isFinite(basePrecision) ? Math.pow(10, -Math.max(0, Math.min(8, basePrecision))) : 0.01;
    const quoteCcy = String(hit.base_currency_short_name || (market.endsWith('INR') ? 'INR' : 'USDT')).toUpperCase();
    const targetCcy = String(hit.target_currency_short_name || market.replace(/(?:INR|USDT)$/i, '')).toUpperCase();
    const hitMarketKey = String(hit.coindcx_name || market).toUpperCase();
    const liveSpotPx = spotTickers[hitMarketKey] ?? spotLivePrice;
    return {
      marketType: 'SPOT',
      pair: hitMarketKey,
      symbol: hitMarketKey,
      status: String(hit.status || 'active'),
      exitOnly: false,
      quoteCurrency: quoteCcy,
      baseCurrency: targetCcy,
      marginCurrency: quoteCcy === 'INR' ? 'INR' : 'USDT',
      usdtInrConversionRate: null,
      livePrice: liveSpotPx,
      liveMarkPrice: liveSpotPx,
      minQuantity: Number(hit.min_quantity ?? 0.0001) || 0.0001,
      maxQuantity: Number(hit.max_quantity ?? 100_000) || 100_000,
      maxMarketOrderQuantity: Number(hit.max_quantity_market ?? 0) || null,
      quantityIncrement: Number(hit.step ?? hit.min_quantity ?? 0.0001) || 0.0001,
      priceIncrement: priceInc,
      minPrice: Number(hit.min_price ?? 0) || 0,
      maxPrice: Number(hit.max_price ?? 0) || 0,
      minNotional: Number(hit.min_notional ?? (quoteCcy === 'INR' ? 100 : 5)) || (quoteCcy === 'INR' ? 100 : 5),
      maxLeverageLong: 1,
      maxLeverageShort: 1,
      // CoinDCX standard retail Spot fee: INR pairs 0.50% + 18% GST = 0.59%, C2C (USDT) pairs 0.17% + 18% GST = 0.2006%
      makerFeePct: quoteCcy === 'INR' ? 0.59 : 0.2006,
      takerFeePct: quoteCcy === 'INR' ? 0.59 : 0.2006,
      safetyPercentage: 0,
      liquidationFeePct: 0,
      source: 'COINDCX_LIVE_SPEC',
    };
  }

  const fallbackQuote = market.endsWith('INR') ? 'INR' : 'USDT';
  return {
    marketType: 'SPOT',
    pair: market,
    symbol: market,
    status: 'active',
    exitOnly: false,
    quoteCurrency: fallbackQuote,
    baseCurrency: market.replace(/(?:INR|USDT)$/i, '') || market,
    marginCurrency: fallbackQuote === 'INR' ? 'INR' : 'USDT',
    usdtInrConversionRate: null,
    livePrice: spotLivePrice,
    liveMarkPrice: spotLivePrice,
    minQuantity: 0.0001,
    maxQuantity: 100_000,
    maxMarketOrderQuantity: null,
    quantityIncrement: 0.0001,
    priceIncrement: fallbackQuote === 'INR' ? 0.1 : 0.01,
    minPrice: 0,
    maxPrice: 0,
    minNotional: fallbackQuote === 'INR' ? 100 : 5,
    maxLeverageLong: 1,
    maxLeverageShort: 1,
    makerFeePct: fallbackQuote === 'INR' ? 0.59 : 0.2006,
    takerFeePct: fallbackQuote === 'INR' ? 0.59 : 0.2006,
    safetyPercentage: 0,
    liquidationFeePct: 0,
    source: 'FALLBACK',
  };
}

function extractCoinDcxErrorMessage(payload: unknown, status: number): string {
  if (payload && typeof payload === 'object') {
    const p = payload as {
      message?: string;
      error?: string;
      code?: string | number;
      errors?: Array<{ message?: string }> | Record<string, string[]>;
    };
    if (typeof p.message === 'string' && p.message.trim()) return p.message.trim();
    if (typeof p.error === 'string' && p.error.trim()) return p.error.trim();
    if (Array.isArray(p.errors) && p.errors[0]?.message) return String(p.errors[0].message);
  }
  if (status === 401) return 'CoinDCX rejected API key or signature (401). Check your Key/Secret.';
  if (status === 403) return 'CoinDCX blocked this request (403). Check API Trade permissions or IP whitelist.';
  if (status === 429) return 'CoinDCX rate limit reached (429). Wait a few seconds and retry.';
  return `CoinDCX API returned HTTP ${status}.`;
}

function decodeChunkedHttpBody(raw: string): string {
  let pos = 0;
  let out = '';
  while (pos < raw.length) {
    const crlf = raw.indexOf('\r\n', pos);
    if (crlf < 0) break;
    const sizeHex = raw.slice(pos, crlf).split(';')[0].trim();
    const size = parseInt(sizeHex, 16);
    if (!Number.isFinite(size) || size <= 0) break;
    const start = crlf + 2;
    out += raw.slice(start, start + size);
    pos = start + size + 2;
  }
  return out || raw;
}

/**
 * CoinDCX `/exchange/v1/derivatives/futures/wallets` strictly requires HTTP `GET` with an HMAC-signed
 * JSON body (`POST` returns HTTP 404). Standard Fetch rejects `GET` with a `body`, so in Cloudflare
 * Workers runtime we transmit an exact HTTP/1.1 TLS `GET` via `cloudflare:sockets`, while unit tests
 * providing a mock `fetchFn` continue to work via `fetchFn(url, { method: 'GET', body })`.
 */
async function callCoinDcxPrivateGetWithBody<T>(
  creds: Pick<CoinDcxStoredCredentials, 'apiKey' | 'apiSecret'>,
  endpointPath: string,
  payloadWithoutTs: Record<string, unknown>,
  fetchFn: BrokerFetchLike | undefined,
  opts?: { timeoutMs?: number },
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const timestamp = Date.now();
  const jsonBody = JSON.stringify({ ...payloadWithoutTs, timestamp });
  const signature = await signCoinDcxBody(creds.apiSecret, jsonBody);

  // When a custom fetchFn (e.g., test mock) is supplied, dispatch directly so tests verify method + HMAC
  if (fetchFn) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), opts?.timeoutMs ?? 10_000) : null;
    try {
      const res = await fetchFn(`${COINDCX_API_BASE}${endpointPath}`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-AUTH-APIKEY': creds.apiKey,
          'X-AUTH-SIGNATURE': signature,
          'User-Agent': 'Insiderview/1.0',
        },
        body: jsonBody,
        signal: controller?.signal,
      });
      const text = await res.text().catch(() => '');
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { message: text.slice(0, 240) };
        }
      }
      if (!res.ok) {
        return { ok: false, status: res.status, data: null, error: extractCoinDcxErrorMessage(parsed, res.status) };
      }
      return { ok: true, status: res.status, data: parsed as T };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        data: null,
        error: err instanceof Error ? err.message : 'CoinDCX GET request failed.',
      };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  // Production Cloudflare Workers TLS HTTP/1.1 GET with JSON body via `cloudflare:sockets`
  try {
    // Must use static literal specifier so Wrangler/esbuild & workerd bind `cloudflare:sockets` natively
    // @ts-expect-error cloudflare:sockets is a Cloudflare Workers runtime built-in module
    const mod = (await import(/* @vite-ignore */ 'cloudflare:sockets')) as {
      connect?: (
        address: { hostname: string; port: number },
        options?: { secureTransport?: 'on' | 'off' | 'starttls'; allowHalfOpen?: boolean },
      ) => {
        writable: WritableStream<Uint8Array>;
        readable: ReadableStream<Uint8Array>;
        close: () => Promise<void>;
      };
    };
    if (typeof mod?.connect !== 'function') {
      return { ok: false, status: 502, data: null, error: 'TLS socket unavailable for CoinDCX Futures wallet query.' };
    }
    const bodyBytes = encoder.encode(jsonBody);
    const reqText =
      `GET ${endpointPath} HTTP/1.1\r\n` +
      `Host: api.coindcx.com\r\n` +
      `User-Agent: Insiderview/1.0\r\n` +
      `Accept: application/json\r\n` +
      `Content-Type: application/json\r\n` +
      `Content-Length: ${bodyBytes.byteLength}\r\n` +
      `X-AUTH-APIKEY: ${creds.apiKey}\r\n` +
      `X-AUTH-SIGNATURE: ${signature}\r\n` +
      `Connection: close\r\n\r\n` +
      jsonBody;

    const socket = mod.connect({ hostname: 'api.coindcx.com', port: 443 }, { secureTransport: 'on', allowHalfOpen: false });
    const timeoutMs = opts?.timeoutMs ?? 10_000;
    const readWithTimeout = async (): Promise<string> => {
      const writer = socket.writable.getWriter();
      await writer.write(encoder.encode(reqText));
      await writer.close();

      const reader = socket.readable.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      const maxBytes = 512_000;
      while (total < maxBytes) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        merged.set(c, off);
        off += c.byteLength;
      }
      return new TextDecoder().decode(merged);
    };

    const rawResp = await Promise.race([
      readWithTimeout(),
      new Promise<never>((_, reject) =>
        setTimeout(() => {
          void socket.close().catch(() => {});
          reject(new Error('CoinDCX Futures wallets request timed out.'));
        }, timeoutMs),
      ),
    ]);
    await socket.close().catch(() => {});

    const sepIdx = rawResp.indexOf('\r\n\r\n');
    if (sepIdx < 0) {
      return { ok: false, status: 502, data: null, error: 'Malformed HTTP response from CoinDCX wallets endpoint.' };
    }
    const headerBlock = rawResp.slice(0, sepIdx);
    const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})/i.exec(headerBlock);
    const status = statusMatch ? Number(statusMatch[1]) : 502;
    const isChunked = /transfer-encoding:\s*chunked/i.test(headerBlock);
    const rawBodyStr = rawResp.slice(sepIdx + 4);
    const bodyStr = isChunked ? decodeChunkedHttpBody(rawBodyStr) : rawBodyStr;
    let parsed: unknown = null;
    if (bodyStr.trim()) {
      try {
        parsed = JSON.parse(bodyStr);
      } catch {
        parsed = { message: bodyStr.slice(0, 240) };
      }
    }
    if (status < 200 || status >= 300) {
      return { ok: false, status, data: null, error: extractCoinDcxErrorMessage(parsed, status) };
    }
    return { ok: true, status, data: parsed as T };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      data: null,
      error: err instanceof Error ? err.message : 'CoinDCX Futures wallets request failed.',
    };
  }
}

async function callCoinDcxPrivate<T>(
  creds: Pick<CoinDcxStoredCredentials, 'apiKey' | 'apiSecret'>,
  endpointPath: string,
  payloadWithoutTs: Record<string, unknown>,
  fetchFn: BrokerFetchLike,
  opts?: { timestampUnit?: 'ms' | 'sec'; timeoutMs?: number },
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const runOnce = async (unit: 'ms' | 'sec') => {
    const timestamp = unit === 'sec' ? Math.floor(Date.now() / 1000) : Date.now();
    const jsonBody = JSON.stringify({ ...payloadWithoutTs, timestamp });
    const signature = await signCoinDcxBody(creds.apiSecret, jsonBody);

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), opts?.timeoutMs ?? 12_000) : null;
    try {
      const res = await fetchFn(`${COINDCX_API_BASE}${endpointPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-AUTH-APIKEY': creds.apiKey,
          'X-AUTH-SIGNATURE': signature,
          'User-Agent': 'Insiderview/1.0',
        },
        body: jsonBody,
        signal: controller?.signal,
      });
      const text = await res.text().catch(() => '');
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { message: text.slice(0, 240) };
        }
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data: null as T | null,
          error: extractCoinDcxErrorMessage(parsed, res.status),
        };
      }
      return { ok: true, status: res.status, data: parsed as T };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        data: null as T | null,
        error: err instanceof Error ? err.message : 'CoinDCX network request failed.',
      };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  const initialUnit = opts?.timestampUnit ?? 'ms';
  const first = await runOnce(initialUnit);
  const isSafeToRetry =
    !endpointPath.endsWith('/orders/create') ||
    Boolean((payloadWithoutTs.order as Record<string, unknown> | undefined)?.client_order_id || payloadWithoutTs.client_order_id);
  if (!first.ok && isSafeToRetry && first.error && /timestamp|epoch/i.test(first.error)) {
    return runOnce(initialUnit === 'ms' ? 'sec' : 'ms');
  }
  return first;
}

async function loadDecryptedCoinDcxCreds(
  env: WorkerEnv,
  userId: string,
): Promise<{
  creds: CoinDcxStoredCredentials | null;
  rowMeta: { verified: number; clientLabel: string; connectedAtMs: number; updatedAtMs: number } | null;
}> {
  await ensureUserBrokersSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT verified, client_label, encrypted_payload, connected_at_ms, updated_at_ms
     FROM user_broker_connections
     WHERE user_id = ? AND broker_id = ? AND status = 'connected'`,
  )
    .bind(userId, COINDCX_BROKER_ID)
    .first<{
      verified: number;
      client_label: string;
      encrypted_payload: string;
      connected_at_ms: number;
      updated_at_ms: number;
    }>();

  if (!row) return { creds: null, rowMeta: null };
  const raw = await decryptBrokerCredentials(env, userId, row.encrypted_payload);
  if (!raw || typeof raw.apiKey !== 'string' || typeof raw.apiSecret !== 'string') {
    return { creds: null, rowMeta: null };
  }
  return {
    creds: {
      apiKey: raw.apiKey,
      apiSecret: raw.apiSecret,
      defaultMarginCurrency: normalizeCoinDcxMarginCurrency(raw.defaultMarginCurrency, 'INR'),
      defaultLeverage: clampCoinDcxLeverage(raw.defaultLeverage, 5, 100),
      defaultMarginMode: normalizeCoinDcxMarginMode(raw.defaultMarginMode, 'isolated'),
      clientLabel: String(raw.clientLabel || row.client_label || maskBrokerLabel(raw.apiKey)),
      savedAtMs: Number(raw.savedAtMs || row.connected_at_ms || Date.now()),
    },
    rowMeta: {
      verified: Number(row.verified) || 0,
      clientLabel: row.client_label || '',
      connectedAtMs: Number(row.connected_at_ms) || 0,
      updatedAtMs: Number(row.updated_at_ms) || 0,
    },
  };
}

export async function getCoinDcxLiveStatus(
  env: WorkerEnv,
  userId: string,
): Promise<CoinDcxLiveStatusView> {
  const { creds, rowMeta } = await loadDecryptedCoinDcxCreds(env, userId);
  if (!creds || !rowMeta) {
    return {
      connected: false,
      verified: false,
      maskedKey: null,
      clientLabel: null,
      defaultMarginCurrency: 'INR',
      defaultLeverage: 5,
      defaultMarginMode: 'isolated',
      connectedAtMs: null,
      updatedAtMs: null,
    };
  }
  return {
    connected: true,
    verified: rowMeta.verified === 1,
    maskedKey: maskBrokerLabel(creds.apiKey),
    clientLabel: rowMeta.clientLabel || creds.clientLabel,
    defaultMarginCurrency: creds.defaultMarginCurrency,
    defaultLeverage: creds.defaultLeverage,
    defaultMarginMode: creds.defaultMarginMode,
    connectedAtMs: rowMeta.connectedAtMs || creds.savedAtMs,
    updatedAtMs: rowMeta.updatedAtMs || creds.savedAtMs,
  };
}

export async function connectCoinDcxLiveAccount(
  env: WorkerEnv,
  userId: string,
  input: {
    apiKey?: string;
    apiSecret?: string;
    defaultMarginCurrency?: string;
    defaultLeverage?: number;
    defaultMarginMode?: string;
  },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{
  status: number;
  body: {
    ok: boolean;
    message?: string;
    error?: string;
    status?: CoinDcxLiveStatusView;
  };
}> {
  const apiKey = String(input?.apiKey || '').trim();
  const apiSecret = String(input?.apiSecret || '').trim();
  if (apiKey.length < 8 || apiSecret.length < 8) {
    return {
      status: 400,
      body: { ok: false, error: 'Valid CoinDCX API Key and API Secret are required.' },
    };
  }

  const defaultMarginCurrency = normalizeCoinDcxMarginCurrency(input?.defaultMarginCurrency, 'INR');
  const defaultLeverage = clampCoinDcxLeverage(input?.defaultLeverage, 5, 100);
  const defaultMarginMode = normalizeCoinDcxMarginMode(input?.defaultMarginMode, 'isolated');

  let clientLabel = maskBrokerLabel(apiKey);
  let verified = false;
  const infoRes = await callCoinDcxPrivate<{
    coindcx_id?: string;
    first_name?: string;
    last_name?: string;
    email?: string;
  }>({ apiKey, apiSecret }, '/exchange/v1/users/info', {}, fetchFn);

  if (infoRes.ok && infoRes.data) {
    verified = true;
    const rawName = [infoRes.data.first_name, infoRes.data.last_name].filter(Boolean).join(' ').trim();
    clientLabel = rawName || infoRes.data.email || infoRes.data.coindcx_id || maskBrokerLabel(apiKey);
  } else {
    const balRes = await callCoinDcxPrivate<Array<{ currency?: string }>>(
      { apiKey, apiSecret },
      '/exchange/v1/users/balances',
      {},
      fetchFn,
    );
    if (balRes.ok && Array.isArray(balRes.data)) {
      verified = true;
    } else {
      return {
        status: infoRes.status === 401 || balRes.status === 401 ? 401 : 400,
        body: {
          ok: false,
          error:
            balRes.error ||
            infoRes.error ||
            'Unable to verify CoinDCX API Key & Secret. Ensure API key is active and has Trade/Read permissions.',
        },
      };
    }
  }

  await ensureUserBrokersSchema(env.DB);
  const nowMs = Date.now();
  const safeLabel = clientLabel.slice(0, 64);
  const payload: CoinDcxStoredCredentials = {
    apiKey,
    apiSecret,
    defaultMarginCurrency,
    defaultLeverage,
    defaultMarginMode,
    clientLabel: safeLabel,
    savedAtMs: nowMs,
  };
  const encrypted = await encryptBrokerCredentials(
    env,
    userId,
    payload as unknown as Record<string, unknown>,
  );

  await env.DB.prepare(
    `INSERT INTO user_broker_connections
       (user_id, broker_id, status, verified, is_primary, connect_mode, client_label, encrypted_payload, token_expires_at_ms, connected_at_ms, updated_at_ms)
     VALUES (?, ?, 'connected', ?, 0, 'manual', ?, ?, NULL, ?, ?)
     ON CONFLICT(user_id, broker_id) DO UPDATE SET
       status = 'connected',
       verified = excluded.verified,
       client_label = excluded.client_label,
       encrypted_payload = excluded.encrypted_payload,
       updated_at_ms = excluded.updated_at_ms`,
  )
    .bind(userId, COINDCX_BROKER_ID, verified ? 1 : 0, safeLabel, encrypted, nowMs, nowMs)
    .run();

  const statusView = await getCoinDcxLiveStatus(env, userId);
  return {
    status: 200,
    body: {
      ok: true,
      message: `CoinDCX Live API verified & encrypted (${statusView.maskedKey}).`,
      status: statusView,
    },
  };
}

export async function updateCoinDcxLivePreferences(
  env: WorkerEnv,
  userId: string,
  input: { defaultMarginCurrency?: string; defaultLeverage?: number; defaultMarginMode?: string },
): Promise<{ status: number; body: { ok: boolean; status?: CoinDcxLiveStatusView; error?: string } }> {
  const { creds } = await loadDecryptedCoinDcxCreds(env, userId);
  if (!creds) {
    return { status: 400, body: { ok: false, error: 'Connect CoinDCX API key first.' } };
  }
  const updated: CoinDcxStoredCredentials = {
    ...creds,
    defaultMarginCurrency: normalizeCoinDcxMarginCurrency(
      input.defaultMarginCurrency,
      creds.defaultMarginCurrency,
    ),
    defaultLeverage:
      input.defaultLeverage !== undefined
        ? clampCoinDcxLeverage(input.defaultLeverage, creds.defaultLeverage, 100)
        : creds.defaultLeverage,
    defaultMarginMode: normalizeCoinDcxMarginMode(input.defaultMarginMode, creds.defaultMarginMode),
  };
  const encrypted = await encryptBrokerCredentials(
    env,
    userId,
    updated as unknown as Record<string, unknown>,
  );
  await env.DB.prepare(
    `UPDATE user_broker_connections
     SET encrypted_payload = ?, updated_at_ms = ?
     WHERE user_id = ? AND broker_id = ?`,
  )
    .bind(encrypted, Date.now(), userId, COINDCX_BROKER_ID)
    .run();

  return { status: 200, body: { ok: true, status: await getCoinDcxLiveStatus(env, userId) } };
}

export async function disconnectCoinDcxLiveAccount(
  env: WorkerEnv,
  userId: string,
): Promise<{ status: number; body: { ok: boolean; message: string } }> {
  await ensureUserBrokersSchema(env.DB);
  await env.DB.prepare('DELETE FROM user_broker_connections WHERE user_id = ? AND broker_id = ?')
    .bind(userId, COINDCX_BROKER_ID)
    .run();
  return {
    status: 200,
    body: { ok: true, message: 'CoinDCX Live API keys permanently deleted from vault.' },
  };
}

export async function fetchCoinDcxLiveAccount(
  env: WorkerEnv,
  userId: string,
  fetchFn?: BrokerFetchLike,
  opts?: { spotMarket?: string },
): Promise<{ status: number; body: CoinDcxLiveAccountSnapshot }> {
  const effectiveFetch: BrokerFetchLike = fetchFn ?? ((u, init) => fetch(u, init));
  const nowMs = Date.now();
  const { creds } = await loadDecryptedCoinDcxCreds(env, userId);
  if (!creds) {
    return {
      status: 200,
      body: {
        ok: true,
        connected: false,
        usdtInrRate: null,
        spotBalances: [],
        futuresWallets: [],
        positions: [],
        orders: [],
        fetchedAtMs: nowMs,
        warnings: [],
      },
    };
  }

  const warnings: string[] = [];
  const spotMarketClean = opts?.spotMarket ? normalizeCoinDcxSpotMarket(opts.spotMarket) : '';
  const [spotRes, futWalletRes, posRes, ordBuyRes, ordSellRes, usdtInrRate, rtMap, spotOrdRes] = await Promise.all([
    callCoinDcxPrivate<Array<{ currency?: string; balance?: string | number; locked_balance?: string | number }>>(
      creds,
      '/exchange/v1/users/balances',
      {},
      effectiveFetch,
    ),
    callCoinDcxPrivateGetWithBody<
      Array<{
        id?: string;
        currency_short_name?: string;
        balance?: string | number;
        locked_balance?: string | number;
        cross_order_margin?: string | number;
        cross_user_margin?: string | number;
      }>
    >(creds, '/exchange/v1/derivatives/futures/wallets', {}, fetchFn),
    callCoinDcxPrivate<Array<Record<string, unknown>>>(
      creds,
      '/exchange/v1/derivatives/futures/positions',
      { page: '1', size: '50', margin_currency_short_name: ['INR', 'USDT'] },
      effectiveFetch,
    ),
    callCoinDcxPrivate<Array<Record<string, unknown>>>(
      creds,
      '/exchange/v1/derivatives/futures/orders',
      {
        status: 'open,partially_filled,untriggered',
        side: 'buy',
        page: '1',
        size: '50',
        margin_currency_short_name: ['INR', 'USDT'],
      },
      effectiveFetch,
    ),
    callCoinDcxPrivate<Array<Record<string, unknown>>>(
      creds,
      '/exchange/v1/derivatives/futures/orders',
      {
        status: 'open,partially_filled,untriggered',
        side: 'sell',
        page: '1',
        size: '50',
        margin_currency_short_name: ['INR', 'USDT'],
      },
      effectiveFetch,
    ),
    fetchCoinDcxUsdtInrRate(effectiveFetch),
    fetchCoinDcxFuturesRtMap(effectiveFetch),
    spotMarketClean
      ? callCoinDcxPrivate<{ orders?: Array<Record<string, unknown>> }>(
          creds,
          '/exchange/v1/orders/active_orders',
          { market: spotMarketClean },
          effectiveFetch,
        )
      : Promise.resolve(null),
  ]);

  const spotBalances: CoinDcxSpotBalanceItem[] = [];
  if (spotRes.ok && Array.isArray(spotRes.data)) {
    for (const item of spotRes.data) {
      const currency = String(item.currency || '').trim().toUpperCase();
      if (!currency) continue;
      const available = Number(item.balance ?? 0);
      const locked = Number(item.locked_balance ?? 0);
      const safeAvail = Number.isFinite(available) ? available : 0;
      const safeLocked = Number.isFinite(locked) ? locked : 0;
      const total = safeAvail + safeLocked;
      if (currency === 'INR' || currency === 'USDT' || total > 0) {
        spotBalances.push({ currency, available: safeAvail, locked: safeLocked, total });
      }
    }
    spotBalances.sort((a, b) => {
      const prio = (c: string) => (c === 'INR' ? 0 : c === 'USDT' ? 1 : 2);
      const d = prio(a.currency) - prio(b.currency);
      return d !== 0 ? d : b.total - a.total;
    });
  } else if (spotRes.error) {
    warnings.push(`Spot balances: ${spotRes.error}`);
  }

  const futuresWallets: CoinDcxFuturesWalletItem[] = [];
  if (futWalletRes.ok && Array.isArray(futWalletRes.data)) {
    for (const w of futWalletRes.data) {
      const currency = String(w.currency_short_name || '').trim().toUpperCase();
      if (!currency) continue;
      futuresWallets.push({
        id: String(w.id || currency),
        currency,
        balance: Number(w.balance ?? 0) || 0,
        lockedBalance: Number(w.locked_balance ?? 0) || 0,
        crossOrderMargin: Number(w.cross_order_margin ?? 0) || 0,
        crossUserMargin: Number(w.cross_user_margin ?? 0) || 0,
      });
    }
  } else if (futWalletRes.error) {
    warnings.push(`Futures wallets: ${futWalletRes.error}`);
  }

  const positions: CoinDcxFuturesPositionItem[] = [];
  if (posRes.ok && Array.isArray(posRes.data)) {
    for (const raw of posRes.data) {
      const activePos = Number(raw.active_pos ?? 0);
      if (!Number.isFinite(activePos) || Math.abs(activePos) < 1e-12) continue;
      const pair = String(raw.pair || '').trim().toUpperCase();
      const symbol = pair.replace(/^B-/, '').replace(/_/g, '');
      const avgPrice = Number(raw.avg_price ?? 0) || 0;
      // CoinDCX documents `/positions.mark_price` as non-realtime -> prefer live RT mark price!
      const rt = rtMap[pair];
      const liveMark = rt?.mp ?? rt?.ls ?? (Number(raw.mark_price ?? avgPrice) || avgPrice);
      const liqRaw = Number(raw.liquidation_price ?? 0);
      const tpRaw = Number(raw.take_profit_trigger ?? 0);
      const slRaw = Number(raw.stop_loss_trigger ?? 0);
      const marginCurrency = String(raw.margin_currency_short_name || creds.defaultMarginCurrency).toUpperCase();
      const lockedMargin = Number(raw.locked_margin ?? 0) || 0;
      const settlementRaw = Number(raw.settlement_currency_avg_price ?? 0);
      const validInrFx =
        Number.isFinite(settlementRaw) && settlementRaw > 10
          ? settlementRaw
          : usdtInrRate && usdtInrRate > 10
            ? usdtInrRate
            : null;
      const settlementRate = marginCurrency === 'INR' ? (validInrFx ?? 0) : 1;
      const unrealizedPnlUsdt =
        avgPrice > 0 && liveMark > 0 ? Number(((liveMark - avgPrice) * activePos).toFixed(4)) : null;
      const rawExchangePnl =
        raw.unrealized_pnl !== undefined && raw.unrealized_pnl !== null && Number.isFinite(Number(raw.unrealized_pnl))
          ? Number(raw.unrealized_pnl)
          : null;
      const unrealizedPnl =
        unrealizedPnlUsdt !== null && settlementRate > 0
          ? Number((unrealizedPnlUsdt * settlementRate).toFixed(2))
          : rawExchangePnl;
      const roePct =
        unrealizedPnl !== null && lockedMargin > 0
          ? Number(((unrealizedPnl / lockedMargin) * 100).toFixed(2))
          : null;

      positions.push({
        id: String(raw.id || `${pair}_${activePos}`),
        pair,
        symbol,
        side: activePos > 0 ? 'LONG' : 'SHORT',
        quantity: Math.abs(activePos),
        avgPrice,
        markPrice: liveMark,
        liquidationPrice: Number.isFinite(liqRaw) && liqRaw > 0 ? liqRaw : null,
        leverage: Number(raw.leverage ?? 1) || 1,
        marginMode: normalizeCoinDcxMarginMode(raw.margin_type, 'isolated'),
        lockedMargin,
        marginCurrency,
        settlementRate,
        unrealizedPnl,
        unrealizedPnlUsdt,
        roePct,
        takeProfitTrigger: Number.isFinite(tpRaw) && tpRaw > 0 ? tpRaw : null,
        stopLossTrigger: Number.isFinite(slRaw) && slRaw > 0 ? slRaw : null,
        updatedAtMs: Number(raw.updated_at ?? nowMs) || nowMs,
      });
    }
  } else if (posRes.error) {
    warnings.push(`Futures positions: ${posRes.error}`);
  }

  const orders: CoinDcxLiveOrderItem[] = [];
  const seenOrderIds = new Set<string>();
  const rawFutOrders: Array<Record<string, unknown>> = [
    ...(ordBuyRes.ok && Array.isArray(ordBuyRes.data) ? ordBuyRes.data : []),
    ...(ordSellRes.ok && Array.isArray(ordSellRes.data) ? ordSellRes.data : []),
  ];
  for (const raw of rawFutOrders) {
    const id = String(raw.id || '').trim();
    if (!id || seenOrderIds.has(id)) continue;
    seenOrderIds.add(id);
    const pair = String(raw.pair || '').trim().toUpperCase();
    const symbol = pair.replace(/^B-/, '').replace(/_/g, '');
    const sideRaw = String(raw.side || 'buy').trim().toLowerCase();
    const stopRaw = Number(raw.stop_price ?? 0);
    orders.push({
      id,
      marketType: 'FUTURES',
      pair,
      symbol,
      side: sideRaw === 'sell' ? 'SELL' : 'BUY',
      orderType: String(raw.order_type || 'limit_order'),
      status: String(raw.status || 'open'),
      price: Number(raw.price ?? 0) || 0,
      stopPrice: Number.isFinite(stopRaw) && stopRaw > 0 ? stopRaw : null,
      quantity: Number(raw.total_quantity ?? 0) || 0,
      remainingQuantity: Number(raw.remaining_quantity ?? raw.total_quantity ?? 0) || 0,
      leverage: Number(raw.leverage ?? 0) || null,
      marginCurrency: raw.margin_currency_short_name
        ? String(raw.margin_currency_short_name).toUpperCase()
        : null,
      createdAtMs: Number(raw.created_at ?? nowMs) || nowMs,
    });
  }
  if (!ordBuyRes.ok && !ordSellRes.ok && (ordBuyRes.error || ordSellRes.error)) {
    warnings.push(`Futures orders: ${ordBuyRes.error || ordSellRes.error}`);
  }

  if (spotOrdRes && spotOrdRes.ok && Array.isArray(spotOrdRes.data?.orders)) {
    for (const raw of spotOrdRes.data.orders) {
      const id = String(raw.id || '').trim();
      if (!id) continue;
      const mkt = String(raw.market || spotMarketClean).toUpperCase();
      const sideRaw = String(raw.side || 'buy').trim().toLowerCase();
      orders.push({
        id,
        marketType: 'SPOT',
        pair: mkt,
        symbol: mkt,
        side: sideRaw === 'sell' ? 'SELL' : 'BUY',
        orderType: String(raw.order_type || 'limit_order'),
        status: String(raw.status || 'open'),
        price: Number(raw.price_per_unit ?? 0) || 0,
        stopPrice: Number(raw.stop_price ?? 0) || null,
        quantity: Number(raw.total_quantity ?? 0) || 0,
        remainingQuantity: Number(raw.remaining_quantity ?? raw.total_quantity ?? 0) || 0,
        leverage: null,
        marginCurrency: mkt.endsWith('INR') ? 'INR' : 'USDT',
        createdAtMs: Number(raw.created_at ?? nowMs) || nowMs,
      });
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      connected: true,
      usdtInrRate,
      spotBalances,
      futuresWallets,
      positions,
      orders,
      fetchedAtMs: nowMs,
      warnings,
    },
  };
}

export async function placeCoinDcxLiveOrder(
  env: WorkerEnv,
  userId: string,
  input: CoinDcxPlaceOrderInput,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{
  status: number;
  body: {
    ok: boolean;
    orderId?: string;
    clientOrderId?: string;
    marketType?: CoinDcxMarketType;
    pair?: string;
    side?: 'BUY' | 'SELL';
    orderType?: 'MARKET' | 'LIMIT';
    quantity?: number;
    price?: number | null;
    leverage?: number;
    marginCurrency?: CoinDcxMarginCurrency;
    marginMode?: CoinDcxMarginMode;
    statusText?: string;
    raw?: unknown;
    error?: string;
  };
}> {
  const { creds } = await loadDecryptedCoinDcxCreds(env, userId);
  if (!creds) {
    return { status: 400, body: { ok: false, error: 'CoinDCX API key is not connected.' } };
  }

  const marketType: CoinDcxMarketType = input.marketType === 'SPOT' ? 'SPOT' : 'FUTURES';
  const side: 'BUY' | 'SELL' = String(input.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const orderType: 'MARKET' | 'LIMIT' =
    String(input.orderType || '').toUpperCase() === 'LIMIT' ? 'LIMIT' : 'MARKET';
  const marginCurrency = normalizeCoinDcxMarginCurrency(input.marginCurrency, creds.defaultMarginCurrency);
  const marginMode = normalizeCoinDcxMarginMode(input.marginMode, creds.defaultMarginMode);
  const clientOrderId =
    String(input.clientOrderId || '')
      .trim()
      .replace(/[^A-Za-z0-9_-]/g, '')
      .slice(0, 36) || generateSafeClientOrderId();

  if (marketType === 'FUTURES' && !normalizeCoinDcxFuturesPair(input.symbol, input.pair)) {
    return { status: 400, body: { ok: false, error: 'Valid CoinDCX Futures symbol/pair is required.' } };
  }
  if (marketType === 'SPOT' && !normalizeCoinDcxSpotMarket(input.symbol, input.pair)) {
    return { status: 400, body: { ok: false, error: 'Valid CoinDCX Spot market symbol is required.' } };
  }

  // Fetch live CoinDCX instrument spec & enforce exact step/tick/min_notional/max_leverage/SL-TP validation server-side!
  const spec = await fetchCoinDcxInstrumentSpec(
    { marketType, symbol: input.symbol, pair: input.pair, marginCurrency },
    fetchFn,
  );
  const refPrice =
    orderType === 'LIMIT'
      ? Number(input.price ?? 0)
      : Number(spec.liveMarkPrice || spec.livePrice || input.price || 0);

  const audit = computeCoinDcxOrderAudit({
    spec,
    side,
    orderType,
    quantity: Number(input.quantity),
    price: refPrice,
    leverage: input.leverage ?? creds.defaultLeverage,
    marginCurrency,
    marginMode,
    slPrice: input.slPrice ?? null,
    tpPrice: input.tpPrice ?? null,
  });

  if (!audit.valid) {
    return {
      status: 400,
      body: { ok: false, error: audit.blockingErrors[0] || 'Order failed CoinDCX pre-trade safety validation.' },
    };
  }

  if (marketType === 'FUTURES') {
    const orderObj: Record<string, unknown> = {
      side: side === 'BUY' ? 'buy' : 'sell',
      pair: spec.pair,
      order_type: orderType === 'LIMIT' ? 'limit_order' : 'market_order',
      total_quantity: audit.quantizedQty,
      leverage: audit.effectiveLeverage,
      margin_currency_short_name: marginCurrency,
      position_margin_type: marginMode,
      client_order_id: clientOrderId,
      notification: 'no_notification',
    };
    if (orderType === 'LIMIT') {
      orderObj.price = audit.quantizedPrice;
      orderObj.time_in_force = 'good_till_cancel';
    }
    if (audit.quantizedTp !== null) {
      orderObj.take_profit_price = audit.quantizedTp;
    }
    if (audit.quantizedSl !== null) {
      orderObj.stop_loss_price = audit.quantizedSl;
    }

    const res = await callCoinDcxPrivate<Array<{ id?: string; status?: string }> | { id?: string; status?: string }>(
      creds,
      '/exchange/v1/derivatives/futures/orders/create',
      { order: orderObj },
      fetchFn,
    );
    if (!res.ok) {
      return {
        status: res.status >= 400 && res.status < 500 ? res.status : 400,
        body: { ok: false, error: res.error || 'CoinDCX Futures order rejected.' },
      };
    }
    const first = Array.isArray(res.data) ? res.data[0] : res.data;
    return {
      status: 200,
      body: {
        ok: true,
        orderId: String(first?.id || clientOrderId),
        clientOrderId,
        marketType: 'FUTURES',
        pair: spec.pair,
        side,
        orderType,
        quantity: audit.quantizedQty,
        price: orderType === 'LIMIT' ? audit.quantizedPrice : null,
        leverage: audit.effectiveLeverage,
        marginCurrency,
        marginMode,
        statusText: String(first?.status || 'open'),
        raw: first,
      },
    };
  }

  // Spot Order
  const market = spec.pair;
  const spotBody: Record<string, unknown> = {
    side: side === 'BUY' ? 'buy' : 'sell',
    order_type: orderType === 'LIMIT' ? 'limit_order' : 'market_order',
    market,
    total_quantity: audit.quantizedQty,
    client_order_id: clientOrderId,
  };
  if (orderType === 'LIMIT') {
    spotBody.price_per_unit = audit.quantizedPrice;
  }

  const spotRes = await callCoinDcxPrivate<{
    orders?: Array<{ id?: string; status?: string }>;
    id?: string;
    status?: string;
  }>(creds, '/exchange/v1/orders/create', spotBody, fetchFn);
  if (!spotRes.ok) {
    return {
      status: spotRes.status >= 400 && spotRes.status < 500 ? spotRes.status : 400,
      body: { ok: false, error: spotRes.error || 'CoinDCX Spot order rejected.' },
    };
  }
  const firstSpot = Array.isArray(spotRes.data?.orders) ? spotRes.data?.orders[0] : spotRes.data;
  return {
    status: 200,
    body: {
      ok: true,
      orderId: String(firstSpot?.id || clientOrderId),
      clientOrderId,
      marketType: 'SPOT',
      pair: market,
      side,
      orderType,
      quantity: audit.quantizedQty,
      price: orderType === 'LIMIT' ? audit.quantizedPrice : null,
      statusText: String(firstSpot?.status || 'open'),
      raw: firstSpot,
    },
  };
}

export async function exitCoinDcxFuturesPosition(
  env: WorkerEnv,
  userId: string,
  positionId: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: { ok: boolean; message?: string; error?: string } }> {
  const cleanId = String(positionId || '').trim();
  if (!cleanId) {
    return { status: 400, body: { ok: false, error: 'positionId is required.' } };
  }
  const { creds } = await loadDecryptedCoinDcxCreds(env, userId);
  if (!creds) {
    return { status: 400, body: { ok: false, error: 'CoinDCX API key is not connected.' } };
  }
  const res = await callCoinDcxPrivate<Record<string, unknown>>(
    creds,
    '/exchange/v1/derivatives/futures/positions/exit',
    { id: cleanId },
    fetchFn,
  );
  if (!res.ok) {
    return {
      status: res.status >= 400 && res.status < 500 ? res.status : 400,
      body: { ok: false, error: res.error || 'Failed to exit CoinDCX Futures position.' },
    };
  }
  return { status: 200, body: { ok: true, message: 'CoinDCX position exit order submitted.' } };
}

export async function setCoinDcxFuturesPositionTpSl(
  env: WorkerEnv,
  userId: string,
  input: { positionId: string; slPrice?: number | null; tpPrice?: number | null },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: { ok: boolean; message?: string; error?: string } }> {
  const cleanId = String(input.positionId || '').trim();
  if (!cleanId) {
    return { status: 400, body: { ok: false, error: 'positionId is required.' } };
  }
  const sl = typeof input.slPrice === 'number' && Number.isFinite(input.slPrice) && input.slPrice > 0 ? input.slPrice : null;
  const tp = typeof input.tpPrice === 'number' && Number.isFinite(input.tpPrice) && input.tpPrice > 0 ? input.tpPrice : null;
  if (sl === null && tp === null) {
    return { status: 400, body: { ok: false, error: 'Provide slPrice or tpPrice.' } };
  }
  const { creds } = await loadDecryptedCoinDcxCreds(env, userId);
  if (!creds) {
    return { status: 400, body: { ok: false, error: 'CoinDCX API key is not connected.' } };
  }
  const payload: Record<string, unknown> = { id: cleanId };
  if (tp !== null) {
    payload.take_profit = { stop_price: String(tp), order_type: 'take_profit_market' };
  }
  if (sl !== null) {
    payload.stop_loss = { stop_price: String(sl), order_type: 'stop_market' };
  }
  const res = await callCoinDcxPrivate<Record<string, unknown>>(
    creds,
    '/exchange/v1/derivatives/futures/positions/create_tpsl',
    payload,
    fetchFn,
  );
  if (!res.ok) {
    return {
      status: res.status >= 400 && res.status < 500 ? res.status : 400,
      body: { ok: false, error: res.error || 'Failed to update CoinDCX TP/SL.' },
    };
  }
  return { status: 200, body: { ok: true, message: 'CoinDCX position TP/SL updated.' } };
}

export async function cancelCoinDcxLiveOrder(
  env: WorkerEnv,
  userId: string,
  input: { orderId: string; marketType?: CoinDcxMarketType },
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: { ok: boolean; message?: string; error?: string } }> {
  const cleanId = String(input.orderId || '').trim();
  if (!cleanId) {
    return { status: 400, body: { ok: false, error: 'orderId is required.' } };
  }
  const { creds } = await loadDecryptedCoinDcxCreds(env, userId);
  if (!creds) {
    return { status: 400, body: { ok: false, error: 'CoinDCX API key is not connected.' } };
  }
  const path =
    String(input.marketType || '').trim().toUpperCase() === 'SPOT'
      ? '/exchange/v1/orders/cancel'
      : '/exchange/v1/derivatives/futures/orders/cancel';
  const res = await callCoinDcxPrivate<Record<string, unknown>>(creds, path, { id: cleanId }, fetchFn);
  if (!res.ok) {
    return {
      status: res.status >= 400 && res.status < 500 ? res.status : 400,
      body: { ok: false, error: res.error || 'Failed to cancel CoinDCX order.' },
    };
  }
  return { status: 200, body: { ok: true, message: 'CoinDCX order cancelled.' } };
}
