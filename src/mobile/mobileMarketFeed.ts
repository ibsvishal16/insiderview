/**
 * Lightweight Browser & Mobile OHLC Market Feed Client.
 *
 * Strategy (Zero-Server Ready):
 *  1. Uses the configured Cloudflare Worker OHLC Edge Proxy (`/api/market/candles`, `/api/market/quote`)
 *     for CORS-free Forex/Metals (Swissquote + Dukascopy), CoinDCX, and Crypto.
 *  2. Automatically falls back to direct public Binance REST (`data-api.binance.vision` / `fapi.binance.com`)
 *     + direct browser WebSocket push (`stream.binance.com:9443` / `fstream.binance.com/market/stream`)
 *     for Crypto so Mobile & Web charts work live immediately even before deploying a Cloudflare Worker!
 */

import type { CanonicalCandle, ProductType, Timeframe } from '../types/market';
import {
  alignForexMultiHourBucketOpenMs,
  isForexNyInstrument,
  isSecondsTimeframe,
  isTickTimeframe,
  type CandleCountdownMarketContext,
} from '../utils/timeframe';
import { generateOptionCandles } from '../services/trading/OptionPricingEngine';
import {
  buildMobileOptionInstrumentId,
  formatIndianOptionContractTitle,
  getIndianLotSize,
  parseMobileOptionInstrumentId,
  type SyncedOptionContractMeta,
} from '../services/trading/DualPaperAccounts';
import {
  CRYPTO_247_SYMBOLS,
  alignMobileCandleBucketOpenMs,
  getMobileCandleCloseTimeMs,
  isForexWeekendClosedUtcForAlign,
  isMobileLiveTickPlausible,
  isNseMarketOpenIst,
  resampleMobileCandles,
  resolveMobileBaseFetchPlan,
  sanitizeAndAlignMobileCandles,
  timeframeToMobileMs,
} from './mobileTimeframeAlign';
import { registerMobileAppStateChange } from './mobileNativeBridge';

export interface MobileSymbolEntry {
  id: string;
  symbol: string;
  displayName: string;
  provider: 'BINANCE_SPOT' | 'BINANCE_FUTURES' | 'COINDCX_SPOT' | 'COINDCX_FUTURES' | 'EXNESS_API' | 'FYERS' | 'NSE' | 'DERIBIT';
  productType: ProductType;
  category: 'CRYPTO' | 'FOREX' | 'METALS' | 'INDIAN';
  pricePrecision: number;
  pipSize: number;
  providerPair?: string;
  optionMeta?: SyncedOptionContractMeta;
}

export function buildMobileOptionSymbolEntry(meta: SyncedOptionContractMeta): MobileSymbolEntry {
  const isCoinDcx = meta.provider === 'COINDCX';
  const id = buildMobileOptionInstrumentId(meta);
  const title = formatIndianOptionContractTitle(meta);
  const lotSize = isCoinDcx
    ? Math.max(1, meta.lotSize || 1)
    : meta.lotSize > 0
      ? meta.lotSize
      : getIndianLotSize(meta.underlying, true);
  const precision = isCoinDcx && meta.ltp > 0 && meta.ltp < 1 ? 4 : 2;
  const pipSize = isCoinDcx ? (precision === 4 ? 0.0001 : 0.01) : 0.05;
  return {
    id,
    symbol: title.replace(/ CALL$/, isCoinDcx ? ' C' : ' CE').replace(/ PUT$/, isCoinDcx ? ' P' : ' PE'),
    displayName: isCoinDcx ? `${title} (CoinDCX Opt)` : `${title} (Lot ${lotSize})`,
    provider: isCoinDcx ? 'COINDCX_FUTURES' : 'NSE',
    productType: 'OPTIONS',
    category: isCoinDcx ? 'CRYPTO' : 'INDIAN',
    pricePrecision: precision,
    pipSize,
    optionMeta: {
      ...meta,
      provider: isCoinDcx ? 'COINDCX' : 'NSE',
      lotSize,
    },
  };
}

export const MOBILE_DEFAULT_SYMBOLS: readonly MobileSymbolEntry[] = [
  { id: 'BINANCE_SPOT:BTCUSDT', symbol: 'BTCUSDT', displayName: 'Bitcoin / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:ETHUSDT', symbol: 'ETHUSDT', displayName: 'Ethereum / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:SOLUSDT', symbol: 'SOLUSDT', displayName: 'Solana / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:BNBUSDT', symbol: 'BNBUSDT', displayName: 'BNB / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_SPOT:XRPUSDT', symbol: 'XRPUSDT', displayName: 'XRP / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 4, pipSize: 0.0001 },
  { id: 'BINANCE_SPOT:DOGEUSDT', symbol: 'DOGEUSDT', displayName: 'Dogecoin / USDT (Spot)', provider: 'BINANCE_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 5, pipSize: 0.00001 },
  { id: 'BINANCE_FUTURES:BTCUSDT', symbol: 'BTCUSDT', displayName: 'BTC / USDT Perpetual', provider: 'BINANCE_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 1, pipSize: 0.1 },
  { id: 'BINANCE_FUTURES:ETHUSDT', symbol: 'ETHUSDT', displayName: 'ETH / USDT Perpetual', provider: 'BINANCE_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'BINANCE_FUTURES:SOLUSDT', symbol: 'SOLUSDT', displayName: 'SOL / USDT Perpetual', provider: 'BINANCE_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01 },
  { id: 'COINDCX_FUTURES:BTCUSDT', symbol: 'BTCUSDT', displayName: 'BTC / USDT Perp (CoinDCX)', provider: 'COINDCX_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, providerPair: 'B-BTC_USDT' },
  { id: 'COINDCX_FUTURES:ETHUSDT', symbol: 'ETHUSDT', displayName: 'ETH / USDT Perp (CoinDCX)', provider: 'COINDCX_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, providerPair: 'B-ETH_USDT' },
  { id: 'COINDCX_FUTURES:SOLUSDT', symbol: 'SOLUSDT', displayName: 'SOL / USDT Perp (CoinDCX)', provider: 'COINDCX_FUTURES', productType: 'FUTURES', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, providerPair: 'B-SOL_USDT' },
  { id: 'COINDCX_SPOT:BTCUSDT', symbol: 'BTCUSDT', displayName: 'BTC / USDT Spot (CoinDCX)', provider: 'COINDCX_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, providerPair: 'B-BTC_USDT' },
  { id: 'COINDCX_SPOT:ETHUSDT', symbol: 'ETHUSDT', displayName: 'ETH / USDT Spot (CoinDCX)', provider: 'COINDCX_SPOT', productType: 'SPOT', category: 'CRYPTO', pricePrecision: 2, pipSize: 0.01, providerPair: 'B-ETH_USDT' },
  { id: 'EXNESS:FOREX:XAUUSD', symbol: 'XAUUSD', displayName: 'Gold / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'METALS', pricePrecision: 2, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:XAGUSD', symbol: 'XAGUSD', displayName: 'Silver / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'METALS', pricePrecision: 3, pipSize: 0.001 },
  { id: 'EXNESS:FOREX:USOIL', symbol: 'USOIL', displayName: 'US Crude Oil (WTI)', provider: 'EXNESS_API', productType: 'FOREX', category: 'METALS', pricePrecision: 2, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:EURUSD', symbol: 'EURUSD', displayName: 'Euro / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:GBPUSD', symbol: 'GBPUSD', displayName: 'British Pound / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:USDJPY', symbol: 'USDJPY', displayName: 'US Dollar / Japanese Yen', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 3, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:GBPJPY', symbol: 'GBPJPY', displayName: 'British Pound / Japanese Yen', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 3, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:EURJPY', symbol: 'EURJPY', displayName: 'Euro / Japanese Yen', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 3, pipSize: 0.01 },
  { id: 'EXNESS:FOREX:AUDUSD', symbol: 'AUDUSD', displayName: 'Australian Dollar / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:USDCAD', symbol: 'USDCAD', displayName: 'US Dollar / Canadian Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:USDCHF', symbol: 'USDCHF', displayName: 'US Dollar / Swiss Franc', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:NZDUSD', symbol: 'NZDUSD', displayName: 'New Zealand Dollar / US Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:EURGBP', symbol: 'EURGBP', displayName: 'Euro / British Pound', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
  { id: 'EXNESS:FOREX:GBPAUD', symbol: 'GBPAUD', displayName: 'British Pound / Australian Dollar', provider: 'EXNESS_API', productType: 'FOREX', category: 'FOREX', pricePrecision: 5, pipSize: 0.0001 },
];

const BINANCE_TF_MAP: Record<string, string> = {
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
  '1W': '1w',
  '1M': '1M',
  '12M': '1M',
};

/**
 * Deterministic expansion of 1m OHLC candles into continuous 1s seed bars for providers
 * that do not expose native historical 1-second REST klines (e.g. Forex, NSE, CoinDCX).
 */
function expandMinuteCandlesToOneSecondSeed(
  minuteCandles: readonly CanonicalCandle[],
  entry: MobileSymbolEntry,
  limit: number,
): CanonicalCandle[] {
  if (minuteCandles.length === 0) return [];
  const minutesNeeded = Math.max(2, Math.min(minuteCandles.length, Math.ceil(limit / 60) + 2));
  const slice = minuteCandles.slice(-minutesNeeded);
  const nowSecMs = Math.floor(Date.now() / 1_000) * 1_000;
  const out: CanonicalCandle[] = [];
  for (let mIdx = 0; mIdx < slice.length; mIdx += 1) {
    const m = slice[mIdx];
    const open = m.open;
    const high = m.high;
    const low = m.low;
    const close = m.close;
    const bullish = close >= open;
    const firstExt = bullish ? low : high;
    const secondExt = bullish ? high : low;
    const maxSec = m.isComplete ? 60 : Math.max(1, Math.min(60, Math.floor((nowSecMs - m.openTimeMs) / 1_000) + 1));
    const perSecVol = m.volume > 0 ? m.volume / maxSec : 0;
    let prevPx = open;
    for (let s = 0; s < maxSec; s += 1) {
      const frac = maxSec <= 1 ? 1 : s / (maxSec - 1);
      let target: number;
      if (frac <= 0.3) {
        target = open + (firstExt - open) * (frac / 0.3);
      } else if (frac <= 0.72) {
        target = firstExt + (secondExt - firstExt) * ((frac - 0.3) / 0.42);
      } else {
        target = secondExt + (close - secondExt) * ((frac - 0.72) / 0.28);
      }
      const barOpen = prevPx;
      const barClose = s === maxSec - 1 ? close : target;
      const barHigh = Math.min(high, Math.max(barOpen, barClose));
      const barLow = Math.max(low, Math.min(barOpen, barClose));
      prevPx = barClose;
      const openTimeMs = m.openTimeMs + s * 1_000;
      out.push({
        instrumentId: entry.id,
        symbol: entry.symbol,
        provider: entry.provider,
        productType: entry.productType,
        timeframe: '1s',
        openTimeMs,
        open: barOpen,
        high: barHigh,
        low: barLow,
        close: barClose,
        volume: Number(perSecVol.toFixed(6)),
        isComplete: m.isComplete || s < maxSec - 1,
        source: `${m.source || 'derived'}_1s_seed`,
        ingestedAt: m.ingestedAt,
      });
    }
  }
  return out.slice(-limit);
}

export function timeframeToMs(tf: Timeframe): number {
  return timeframeToMobileMs(tf);
}

export function alignCandleBucketOpenMs(
  tsMs: number,
  timeframe: Timeframe,
  marketContext?: CandleCountdownMarketContext | string | null,
): number {
  const trimmed = String(timeframe || '1h').trim();
  if (trimmed === '12M') {
    const d = new Date(tsMs);
    return Date.UTC(d.getUTCFullYear(), 0, 1);
  }
  if (trimmed === '1M') {
    const d = new Date(tsMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }
  const multiMonthMatch = /^([1-9][0-9]*)M$/.exec(trimmed);
  if (multiMonthMatch) {
    const monthCount = Number(multiMonthMatch[1]);
    const d = new Date(tsMs);
    const bucketMonth = Math.floor(d.getUTCMonth() / monthCount) * monthCount;
    return Date.UTC(d.getUTCFullYear(), bucketMonth, 1);
  }
  if (trimmed === '1W') {
    // Unix epoch 0 is Thursday 00:00 UTC; Jan 5, 1970 00:00 UTC (Monday) is +4 days
    const WEEK_MS = 604_800_000;
    const MON_OFFSET_MS = 4 * 86_400_000;
    return Math.floor((tsMs - MON_OFFSET_MS) / WEEK_MS) * WEEK_MS + MON_OFFSET_MS;
  }
  const tfMs = timeframeToMs(timeframe);
  if (tfMs > 3_600_000 && tfMs < 86_400_000 && tfMs % 3_600_000 === 0 && isForexNyInstrument(marketContext)) {
    return alignForexMultiHourBucketOpenMs(tsMs, tfMs);
  }
  if (trimmed.endsWith('W')) {
    const MON_OFFSET_MS = 4 * 86_400_000;
    return Math.floor((tsMs - MON_OFFSET_MS) / tfMs) * tfMs + MON_OFFSET_MS;
  }
  return Math.floor(tsMs / tfMs) * tfMs;
}

async function fetchWithTimeout(
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>,
  url: string,
  timeoutMs = 8_000,
  externalSignal?: AbortSignal,
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetchFn(url);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  try {
    return await fetchFn(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchMobileOhlcCandles(
  entry: MobileSymbolEntry,
  timeframe: Timeframe,
  cloudWorkerUrl: string,
  limit = 500,
  fetchFn: (input: string, init?: RequestInit) => Promise<Response> = (i, init) => fetch(i, init),
  endTimeMs?: number,
  signal?: AbortSignal,
): Promise<{ candles: CanonicalCandle[]; source: 'cloudflare_proxy' | 'binance_direct' }> {
  const nowIso = new Date().toISOString();
  const safeEndTimeMs =
    typeof endTimeMs === 'number' && Number.isFinite(endTimeMs) && endTimeMs > 0
      ? Math.floor(endTimeMs)
      : undefined;

  // Custom Mobile timeframes (e.g. 2m, 7m, 10m, 45m, 3h, 2D, 2W):
  // Fetch the coarsest clean native base interval (works across Worker proxy AND direct Binance fallback)
  // and resample locally with exact Crypto UTC / Forex NY 17:00 / NSE 09:15 IST alignment.
  const customPlan = resolveMobileBaseFetchPlan(timeframe);
  if (customPlan.needsResample) {
    const rawNeeded = Math.ceil(limit * customPlan.multiplier) + customPlan.multiplier;
    const bareUpperSym = entry.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const isCryptoDirectSeconds =
      customPlan.baseTf === '1s' &&
      rawNeeded > 1_000 &&
      (entry.provider === 'BINANCE_SPOT' ||
        entry.provider === 'BINANCE_FUTURES' ||
        (entry.provider === 'EXNESS_API' && CRYPTO_247_SYMBOLS.has(bareUpperSym)));

    if (isCryptoDirectSeconds) {
      // Fetch up to 3 pages of 1,000 native 1s klines in parallel (~3,000s = 50m) so 15s/30s/45s charts
      // immediately render rich multi-bar structure instead of only ~22 bars from a single 1,000-bar call.
      const pagesCount = Math.min(3, Math.ceil(rawNeeded / 1_000));
      const anchorEndMs = safeEndTimeMs ?? Date.now();
      const pagePromises: Array<Promise<{ candles: CanonicalCandle[]; source: 'cloudflare_proxy' | 'binance_direct' }>> = [];
      for (let p = 0; p < pagesCount; p += 1) {
        const pageEndMs = p === 0 ? safeEndTimeMs : anchorEndMs - p * 1_000_000;
        pagePromises.push(
          fetchMobileOhlcCandles(
            entry,
            '1s',
            cloudWorkerUrl,
            1_000,
            fetchFn,
            pageEndMs,
            signal,
          ).catch(() => ({ candles: [] as CanonicalCandle[], source: 'binance_direct' as const })),
        );
      }
      const pages = await Promise.all(pagePromises);
      const byTime = new Map<number, CanonicalCandle>();
      let primarySource: 'cloudflare_proxy' | 'binance_direct' = 'binance_direct';
      for (const pg of pages) {
        if (pg.candles.length > 0) primarySource = pg.source;
        for (const c of pg.candles) {
          byTime.set(c.openTimeMs, c);
        }
      }
      const mergedOneSec = Array.from(byTime.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
      if (mergedOneSec.length > 0) {
        return {
          source: primarySource,
          candles: resampleMobileCandles(mergedOneSec, timeframe, entry).slice(-limit),
        };
      }
    }

    const scaledLimit = Math.min(1_000, Math.max(limit, rawNeeded));
    const baseRes = await fetchMobileOhlcCandles(
      entry,
      customPlan.baseTf,
      cloudWorkerUrl,
      scaledLimit,
      fetchFn,
      safeEndTimeMs,
      signal,
    );
    return {
      source: baseRes.source,
      candles: resampleMobileCandles(baseRes.candles, timeframe, entry).slice(-limit),
    };
  }

  // 0. Option Strike Chart (`NSE_OPT:...` & `COINDCX_OPT:...`):
  //    Fetch real underlying OHLC bars + live Option Chain LTP/IV and derive continuous option strike candles.
  const parsedOptId = parseMobileOptionInstrumentId(entry.id);
  if (entry.productType === 'OPTIONS' || parsedOptId) {
    const meta = entry.optionMeta;
    const optProvider: 'NSE' | 'COINDCX' =
      meta?.provider ||
      parsedOptId?.provider ||
      (entry.category === 'CRYPTO' || entry.provider.startsWith('COINDCX') ? 'COINDCX' : 'NSE');
    const isCoinDcxOpt = optProvider === 'COINDCX';
    const underlying = meta?.underlying || parsedOptId?.underlying || (isCoinDcxOpt ? 'BTC' : 'NIFTY');
    const expiry = meta?.expiry || parsedOptId?.expiry || '';
    const strike = meta?.strike || parsedOptId?.strike || 0;
    const side: 'CALL' | 'PUT' = meta?.side || parsedOptId?.side || 'CALL';
    const expToken = (expiry || 'NEAR').replace(/-/g, '').toUpperCase();
    const strikeToken = Math.abs(strike - Math.round(strike)) < 1e-6 ? String(Math.round(strike)) : String(strike);
    // Hyphenated format parsed cleanly by parseOptionContract (supports both NSE & CoinDCX + decimal strikes)
    const canonicalOptSym = `${underlying}-${expToken}-${strikeToken}-${side === 'CALL' ? 'C' : 'P'}`;
    const cleanWorkerOpt = cloudWorkerUrl.trim().replace(/\/+$/, '');
    const underlyingQuerySym = isCoinDcxOpt
      ? `${underlying.replace(/USDT$/i, '')}USDT`
      : underlying === 'NIFTY'
        ? 'NIFTY 50'
        : underlying === 'BANKNIFTY'
          ? 'BANKNIFTY'
          : underlying;

    let underlyingBars: Array<{ openTimeMs: number; open: number; high: number; low: number; close: number; volume: number }> = [];
    let liveLtp = meta?.ltp && meta.ltp > 0 ? meta.ltp : undefined;
    let liveIv = meta?.iv && meta.iv > 0 ? meta.iv : undefined;

    // Priority 1 for NSE Option Strikes: Fetch genuine exchange OHLC candles directly from Central FYERS Hub
    if (!isCoinDcxOpt && cleanWorkerOpt && meta?.fyersContractSymbol) {
      try {
        const fQs = new URLSearchParams({
          provider: 'FYERS',
          symbol: meta.fyersContractSymbol,
          timeframe,
          limit: String(Math.min(limit, 400)),
          align: 'mobile',
        });
        if (safeEndTimeMs) fQs.set('endTimeMs', String(safeEndTimeMs));
        const fRes = await fetchWithTimeout(
          fetchFn,
          `${cleanWorkerOpt}/api/market/candles?${fQs.toString()}`,
          9_500,
          signal,
        );
        if (fRes.ok) {
          const fJson = (await fRes.json()) as {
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
          };
          if (fJson.ok && Array.isArray(fJson.candles) && fJson.candles.length >= 3) {
            const realOptCandles: CanonicalCandle[] = fJson.candles.map((c) => ({
              instrumentId: entry.id,
              symbol: entry.symbol,
              provider: entry.provider,
              productType: 'OPTIONS',
              timeframe,
              openTimeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              isComplete: c.isComplete !== false,
              source: 'fyers_option_live',
              ingestedAt: nowIso,
            }));
            return {
              source: 'cloudflare_proxy',
              candles: sanitizeAndAlignMobileCandles(realOptCandles, entry, timeframe),
            };
          }
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        // Fall through cleanly to underlying + Black-Scholes derived candles
      }
    }

    if (cleanWorkerOpt) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const uQs = new URLSearchParams({
        provider: isCoinDcxOpt ? 'BINANCE_SPOT' : 'FYERS',
        symbol: underlyingQuerySym,
        timeframe,
        limit: String(Math.min(limit, 300)),
        align: 'mobile',
      });
      if (safeEndTimeMs) uQs.set('endTimeMs', String(safeEndTimeMs));

      const ocQs = new URLSearchParams({
        underlying,
        provider: optProvider,
      });
      if (expiry) ocQs.set('expiry', expiry);

      const requests: Array<Promise<Response>> = [
        fetchWithTimeout(fetchFn, `${cleanWorkerOpt}/api/market/candles?${uQs.toString()}`, 10_000, signal),
      ];
      if (!safeEndTimeMs) {
        requests.push(
          fetchWithTimeout(fetchFn, `${cleanWorkerOpt}/api/options/chain?${ocQs.toString()}`, 9_000, signal),
        );
      }
      const settled = await Promise.allSettled(requests);
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const uRes = settled[0];
      const ocRes = settled[1];

      if (uRes && uRes.status === 'fulfilled' && uRes.value.ok) {
        try {
          const uJson = (await uRes.value.json()) as {
            ok?: boolean;
            candles?: Array<{ openTimeMs: number; open: number; high: number; low: number; close: number; volume: number }>;
          };
          if (uJson.ok && Array.isArray(uJson.candles) && uJson.candles.length > 0) {
            underlyingBars = uJson.candles;
          }
        } catch {
          // ignore
        }
      }

      if (ocRes && ocRes.status === 'fulfilled' && ocRes.value.ok) {
        try {
          const ocJson = (await ocRes.value.json()) as {
            strikes?: Array<{
              strike: number;
              call?: { ltp?: number; iv?: number };
              put?: { ltp?: number; iv?: number };
            }>;
          };
          const matchedRow = ocJson.strikes?.find((r) => Math.abs(r.strike - strike) < 0.0001);
          const matchedLeg = side === 'CALL' ? matchedRow?.call : matchedRow?.put;
          if (matchedLeg?.ltp && matchedLeg.ltp > 0) liveLtp = matchedLeg.ltp;
          if (matchedLeg?.iv && matchedLeg.iv > 0) liveIv = matchedLeg.iv;
        } catch {
          // ignore
        }
      }
    }

    const derived = generateOptionCandles({
      symbol: canonicalOptSym,
      timeframe,
      limit: Math.min(limit, 300),
      basePrice: safeEndTimeMs ? undefined : liveLtp,
      iv: liveIv,
      strikeOverride: strike > 0 ? strike : undefined,
      optionTypeOverride: side,
      expiryMsOverride: meta?.expiryMs,
      skipLiveAnchor: Boolean(safeEndTimeMs),
      underlyingCandles: underlyingBars.length > 0 ? underlyingBars : undefined,
    });

    const mappedOptionCandles: CanonicalCandle[] = derived.map((c) => ({
      instrumentId: entry.id,
      symbol: entry.symbol,
      provider: entry.provider,
      productType: 'OPTIONS',
      timeframe,
      openTimeMs: c.openTimeMs,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      isComplete: c.isComplete,
      source:
        underlyingBars.length > 0
          ? isCoinDcxOpt
            ? 'coindcx_option_derived'
            : 'nse_option_derived'
          : 'option_synthetic',
      ingestedAt: nowIso,
    }));

    return {
      source: 'cloudflare_proxy',
      candles: mappedOptionCandles,
    };
  }

  // 1. Try Cloudflare Worker OHLC Edge Proxy first (required for CORS-free Forex/Metals & CoinDCX).
  //    Bypass Worker for native Binance/Crypto 1s klines (direct Vision REST is faster and immune
  //    to older Worker deployments falling back to 1h).
  const cleanWorker = cloudWorkerUrl.trim().replace(/\/+$/, '');
  const bareEntrySym = entry.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const isCryptoCfd1s = entry.provider === 'EXNESS_API' && CRYPTO_247_SYMBOLS.has(bareEntrySym);
  const bypassWorkerForDirect1s =
    timeframe === '1s' &&
    (entry.provider === 'BINANCE_SPOT' || entry.provider === 'BINANCE_FUTURES' || isCryptoCfd1s);
  let workerErrorDetail = '';
  if (cleanWorker && !bypassWorkerForDirect1s) {
    try {
      const qs = new URLSearchParams({
        provider: entry.provider,
        symbol: entry.symbol,
        timeframe,
        limit: String(limit),
        align: 'mobile',
      });
      if (safeEndTimeMs) {
        qs.set('endTimeMs', String(safeEndTimeMs));
      }
      if (entry.providerPair && (entry.provider === 'COINDCX_SPOT' || entry.provider === 'COINDCX_FUTURES')) {
        qs.set('pair', entry.providerPair);
      }
      // Use a brisk 5.5s Worker timeout for Binance Spot/Futures (which have instant direct REST fallback)
      const workerTimeoutMs =
        entry.provider === 'BINANCE_SPOT' || entry.provider === 'BINANCE_FUTURES' ? 5_500 : 10_000;
      const res = await fetchWithTimeout(fetchFn, `${cleanWorker}/api/market/candles?${qs.toString()}`, workerTimeoutMs, signal);
      if (res.ok) {
        const json = (await res.json()) as {
          ok?: boolean;
          error?: string;
          candles?: Array<{
            openTimeMs: number;
            open: number;
            high: number;
            low: number;
            close: number;
            volume: number;
            buyVolume?: number;
            sellVolume?: number;
            isComplete?: boolean;
          }>;
        };
        if (json.ok && Array.isArray(json.candles) && json.candles.length > 0) {
          const mappedCandles: CanonicalCandle[] = json.candles.map((c) => {
            const hasSplit =
              typeof c.buyVolume === 'number' &&
              typeof c.sellVolume === 'number' &&
              Number.isFinite(c.buyVolume) &&
              Number.isFinite(c.sellVolume) &&
              c.buyVolume >= 0 &&
              c.sellVolume >= 0;
            return {
              instrumentId: entry.id,
              symbol: entry.symbol,
              provider: entry.provider,
              productType: entry.productType,
              timeframe,
              openTimeMs: c.openTimeMs,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
              ...(hasSplit ? { buyVolume: c.buyVolume, sellVolume: c.sellVolume } : {}),
              isComplete: c.isComplete !== false,
              source: 'cloudflare_edge',
              ingestedAt: nowIso,
            };
          });
          const workerCandles = sanitizeAndAlignMobileCandles(mappedCandles, entry, timeframe);
          // Guard: if an older Worker deployment silently fell back to 1m/1h when asked for 1s,
          // reject the mismatched-interval candles and fall through to 1s direct/seed path.
          const hasMismatched1sSpacing =
            timeframe === '1s' &&
            workerCandles.length >= 2 &&
            workerCandles[workerCandles.length - 1].openTimeMs -
              workerCandles[workerCandles.length - 2].openTimeMs >=
              30_000;
          if (!hasMismatched1sSpacing) {
            return {
              source: 'cloudflare_proxy',
              candles: workerCandles,
            };
          }
        }
        workerErrorDetail = json.error ? ` (${json.error})` : ' (empty candles)';
      } else {
        workerErrorDetail = ` (HTTP ${res.status})`;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      workerErrorDetail = err instanceof Error ? ` (${err.message})` : '';
      // Fall back to direct Binance public REST for Crypto
    }
  }

  // 2. Direct Browser Fallback for Binance Spot, Futures & 24/7 Crypto CFDs (`BTCUSD`/`ETHUSD` on 1s)
  if (
    entry.provider === 'BINANCE_SPOT' ||
    entry.provider === 'BINANCE_FUTURES' ||
    (timeframe === '1s' && isCryptoCfd1s)
  ) {
    const iv = BINANCE_TF_MAP[timeframe] ?? '1h';
    // Binance REST /klines strictly rejects limit > 1000 with HTTP 400
    const effLimit =
      timeframe === '12M'
        ? Math.min(1_000, Math.max(limit * 12, 240))
        : Math.max(10, Math.min(1_000, Math.floor(limit)));
    const endQ = safeEndTimeMs ? `&endTime=${safeEndTimeMs}` : '';
    const binanceSym = isCryptoCfd1s
      ? `${bareEntrySym.replace(/USD$/, '')}USDT`
      : entry.symbol;
    // Binance USD-M Futures (/fapi/v1/klines) does NOT support interval=1s (HTTP 400);
    // cleanly route 1s historical klines via Spot Vision REST (same pattern as Electron adapter).
    const useSpotForOneSec = iv === '1s' || isCryptoCfd1s;
    const url =
      entry.provider === 'BINANCE_FUTURES' && !useSpotForOneSec
        ? `https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(binanceSym)}&interval=${iv}&limit=${effLimit}${endQ}`
        : `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(binanceSym)}&interval=${iv}&limit=${effLimit}${endQ}`;
    const res = await fetchWithTimeout(fetchFn, url, 10_000, signal);
    if (!res.ok) {
      throw new Error(`Binance HTTP ${res.status}`);
    }
    const rows = (await res.json()) as unknown[][];
    const nowMs = Date.now();
    const rawCandles: CanonicalCandle[] = rows
      .filter((r) => Array.isArray(r) && r.length >= 7)
      .map((r) => {
        const totalVol = Number(r[5]);
        const rawTakerBuy = r.length >= 10 ? Number(r[9]) : NaN;
        const hasSplit =
          Number.isFinite(totalVol) &&
          totalVol >= 0 &&
          Number.isFinite(rawTakerBuy) &&
          rawTakerBuy >= 0 &&
          rawTakerBuy <= totalVol * 1.01;
        const buyVol = hasSplit ? Math.min(totalVol, rawTakerBuy) : undefined;
        const sellVol = hasSplit ? Math.max(0, totalVol - (buyVol ?? 0)) : undefined;
        return {
          instrumentId: entry.id,
          symbol: entry.symbol,
          provider: entry.provider,
          productType: entry.productType,
          timeframe,
          openTimeMs: Number(r[0]),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: totalVol,
          ...(hasSplit ? { buyVolume: buyVol, sellVolume: sellVol } : {}),
          isComplete: Number(r[6]) <= nowMs,
          source: 'binance_direct',
          ingestedAt: nowIso,
        };
      })
      .filter((c) => Number.isFinite(c.openTimeMs) && c.close > 0);
    const candles = sanitizeAndAlignMobileCandles(rawCandles, entry, timeframe).slice(-limit);
    return { source: 'binance_direct', candles };
  }

  // 3. Graceful 1s seed fallback for Forex / NSE / CoinDCX when Worker lacks native 1s history:
  //    fetch recent 1m bars and synthesize continuous 1s seed candles so live ticks can stream seamlessly on top.
  if (timeframe === '1s') {
    try {
      const minuteLimit = Math.max(15, Math.min(60, Math.ceil(limit / 60) + 4));
      const minRes = await fetchMobileOhlcCandles(
        entry,
        '1m',
        cloudWorkerUrl,
        minuteLimit,
        fetchFn,
        safeEndTimeMs,
        signal,
      );
      if (minRes.candles.length > 0) {
        return {
          source: minRes.source,
          candles: expandMinuteCandlesToOneSecondSeed(minRes.candles, entry, limit),
        };
      }
    } catch {
      // Fall through to standard connection error below
    }
  }

  throw new Error(
    `Connect your Cloudflare Sync Worker URL (${cleanWorker || 'not set'}) to stream ${entry.displayName} in Mobile/Web${workerErrorDetail}.`,
  );
}

export interface WatchlistQuoteItem {
  price: number;
  bid?: number | null;
  ask?: number | null;
  changePct: number | null;
  volume?: number;
  open?: number;
  high?: number;
  low?: number;
}

function isForexWeekendClosedUtc(tsMs: number): boolean {
  return isForexWeekendClosedUtcForAlign(tsMs);
}

const MAX_FAILED_QUOTE_CACHE = 250;
const unsupportedQuoteFailUntilMs = new Map<string, number>();

function markQuoteFailedTemporarily(instrumentId: string, ttlMs = 60_000): void {
  const now = Date.now();
  unsupportedQuoteFailUntilMs.set(instrumentId, now + ttlMs);
  if (unsupportedQuoteFailUntilMs.size > MAX_FAILED_QUOTE_CACHE) {
    for (const [k, until] of unsupportedQuoteFailUntilMs.entries()) {
      if (until <= now || unsupportedQuoteFailUntilMs.size > MAX_FAILED_QUOTE_CACHE) {
        unsupportedQuoteFailUntilMs.delete(k);
        if (unsupportedQuoteFailUntilMs.size <= MAX_FAILED_QUOTE_CACHE) break;
      }
    }
  }
}

export function clearFailedQuoteCache(): void {
  unsupportedQuoteFailUntilMs.clear();
}

export function getFailedQuoteCacheSize(): number {
  return unsupportedQuoteFailUntilMs.size;
}

export interface FetchWatchlistLiveQuotesOptions {
  visibleEntryIds?: readonly string[];
  scopes?: ReadonlyArray<'CRYPTO' | 'FOREX' | 'NSE'>;
  authToken?: string | null;
}

/**
 * Lightweight batch quote fetcher for the Web Watchlist Dock:
 *  - Fetches Binance Spot 24h tickers in 1 single HTTP request (with Cloudflare fallback on ISP throttle)
 *  - Fetches Binance USD-M Futures 24h tickers from fapi.binance.com (never stamps Spot prices on Perps!)
 *  - Fetches visible Forex/Metals quotes via Cloudflare Worker Edge Proxy (preserving L1 bid/ask)
 */
export async function fetchWatchlistLiveQuotes(
  entries: readonly MobileSymbolEntry[],
  cloudWorkerUrl: string,
  fetchFn: (input: string, init?: RequestInit) => Promise<Response> = (i, init) => fetch(i, init),
  options?: FetchWatchlistLiveQuotesOptions,
): Promise<Record<string, WatchlistQuoteItem>> {
  const out: Record<string, WatchlistQuoteItem> = {};
  const cleanWorker = cloudWorkerUrl.trim().replace(/\/+$/, '');
  const allowedScopes = options?.scopes && options.scopes.length > 0 ? new Set(options.scopes) : null;

  // 1. Primary Bulk Edge Tickers (only active scopes to minimize mobile bandwidth & battery)
  if (cleanWorker) {
    const hasCrypto =
      (!allowedScopes || allowedScopes.has('CRYPTO')) &&
      entries.some(
        (e) =>
          e.provider === 'BINANCE_SPOT' ||
          e.provider === 'BINANCE_FUTURES' ||
          e.provider === 'COINDCX_SPOT' ||
          e.provider === 'COINDCX_FUTURES',
      );
    const hasForex =
      (!allowedScopes || allowedScopes.has('FOREX')) &&
      entries.some((e) => e.provider === 'EXNESS_API');
    const hasNse =
      (!allowedScopes || allowedScopes.has('NSE')) &&
      entries.some((e) => e.provider === 'FYERS' || e.provider === 'NSE');
    const scopes: Array<'CRYPTO' | 'FOREX' | 'NSE'> = [];
    if (hasCrypto) scopes.push('CRYPTO');
    if (hasForex) scopes.push('FOREX');
    if (hasNse) scopes.push('NSE');

    const cleanAuthToken = typeof options?.authToken === 'string' ? options.authToken.trim() : '';
    const bulkResults = await Promise.allSettled(
      scopes.map(async (scope) => {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (scope === 'NSE' && cleanAuthToken) {
          headers.Authorization = `Bearer ${cleanAuthToken}`;
        }
        const res = await fetchWithTimeout(
          (i, init) => fetchFn(i, { ...init, headers }),
          `${cleanWorker}/api/market/tickers?scope=${scope}`,
          6_000,
        );
        if (!res.ok) return null;
        const json = (await res.json()) as {
          ok?: boolean;
          tickers?: Record<string, [number, number | null]>;
        };
        return json?.ok && json.tickers ? json.tickers : null;
      }),
    );

    const mergedMap: Record<string, [number, number | null]> = {};
    for (const r of bulkResults) {
      if (r.status === 'fulfilled' && r.value) {
        Object.assign(mergedMap, r.value);
      }
    }

    if (Object.keys(mergedMap).length > 0) {
      for (const e of entries) {
        const hit =
          mergedMap[e.id] ??
          mergedMap[`${e.provider}:${e.symbol}`] ??
          (e.provider === 'EXNESS_API' ? mergedMap[`EXNESS:FOREX:${e.symbol}`] : undefined);
        if (hit && Number.isFinite(hit[0]) && hit[0] > 0) {
          out[e.id] = {
            price: hit[0],
            bid: null,
            ask: null,
            changePct: typeof hit[1] === 'number' && Number.isFinite(hit[1]) ? hit[1] : null,
          };
        }
      }
    }
  }

  // 2. Direct Binance Spot & Futures 24hr batch fallbacks (ensures Perps & Spot Top Rows never stay blank)
  const visibleSet = options?.visibleEntryIds ? new Set(options.visibleEntryIds) : null;
  const wantCryptoScope = !allowedScopes || allowedScopes.has('CRYPTO');
  const orderedEntries =
    visibleSet && visibleSet.size > 0
      ? [
          ...entries.filter((e) => visibleSet.has(e.id)),
          ...entries.filter((e) => !visibleSet.has(e.id)),
        ]
      : entries;
  const missingSpotSymbols = wantCryptoScope
    ? Array.from(
        new Set(
          orderedEntries
            .filter(
              (e) =>
                !out[e.id] &&
                (e.provider === 'BINANCE_SPOT' ||
                  (e.provider === 'COINDCX_SPOT' && e.symbol.toUpperCase().endsWith('USDT'))),
            )
            .map((e) => e.symbol),
        ),
      )
    : [];
  const missingFuturesSet = wantCryptoScope
    ? new Set(
        orderedEntries
          .filter(
            (e) =>
              !out[e.id] &&
              e.productType !== 'OPTIONS' &&
              (e.provider === 'BINANCE_FUTURES' || e.provider === 'COINDCX_FUTURES'),
          )
          .slice(0, 60)
          .map((e) => e.symbol),
      )
    : new Set<string>();

  await Promise.allSettled([
    missingSpotSymbols.length > 0
      ? (async () => {
          try {
            const symParam = encodeURIComponent(JSON.stringify(missingSpotSymbols.slice(0, 40)));
            const res = await fetchWithTimeout(
              fetchFn,
              `https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${symParam}`,
              5_000,
            );
            if (!res.ok) return;
            const rows = (await res.json()) as Array<{
              symbol?: string;
              lastPrice?: string;
              bidPrice?: string;
              askPrice?: string;
              openPrice?: string;
              highPrice?: string;
              lowPrice?: string;
              volume?: string;
              priceChangePercent?: string;
            }>;
            if (!Array.isArray(rows)) return;
            const bySym = new Map(rows.map((r) => [String(r.symbol || ''), r]));
            for (const e of entries) {
              if ((e.provider === 'BINANCE_SPOT' || e.provider === 'COINDCX_SPOT') && !out[e.id]) {
                const hit = bySym.get(e.symbol);
                if (!hit) continue;
                const px = Number(hit.lastPrice);
                const pct = Number(hit.priceChangePercent);
                const bid = Number(hit.bidPrice);
                const ask = Number(hit.askPrice);
                const openPx = Number(hit.openPrice);
                const highPx = Number(hit.highPrice);
                const lowPx = Number(hit.lowPrice);
                const vol = Number(hit.volume);
                if (Number.isFinite(px) && px > 0) {
                  out[e.id] = {
                    price: px,
                    bid: Number.isFinite(bid) && bid > 0 ? bid : null,
                    ask: Number.isFinite(ask) && ask > 0 ? ask : null,
                    changePct: Number.isFinite(pct) ? pct : null,
                    volume: Number.isFinite(vol) && vol >= 0 ? vol : 0,
                    open: Number.isFinite(openPx) && openPx > 0 ? openPx : undefined,
                    high: Number.isFinite(highPx) && highPx > 0 ? highPx : undefined,
                    low: Number.isFinite(lowPx) && lowPx > 0 ? lowPx : undefined,
                  };
                }
              }
            }
          } catch {
            // Non-fatal
          }
        })()
      : Promise.resolve(),
    missingFuturesSet.size > 0
      ? (async () => {
          try {
            const res = await fetchWithTimeout(
              fetchFn,
              'https://fapi.binance.com/fapi/v1/ticker/24hr',
              5_500,
            );
            if (!res.ok) return;
            const rows = (await res.json()) as Array<{
              symbol?: string;
              lastPrice?: string;
              openPrice?: string;
              highPrice?: string;
              lowPrice?: string;
              volume?: string;
              priceChangePercent?: string;
            }>;
            if (!Array.isArray(rows)) return;
            const bySym = new Map<string, (typeof rows)[number]>();
            for (const r of rows) {
              const s = String(r.symbol || '');
              if (missingFuturesSet.has(s)) bySym.set(s, r);
            }
            for (const e of entries) {
              if ((e.provider === 'BINANCE_FUTURES' || e.provider === 'COINDCX_FUTURES') && !out[e.id]) {
                const hit = bySym.get(e.symbol);
                if (!hit) continue;
                const px = Number(hit.lastPrice);
                const pct = Number(hit.priceChangePercent);
                const openPx = Number(hit.openPrice);
                const highPx = Number(hit.highPrice);
                const lowPx = Number(hit.lowPrice);
                const vol = Number(hit.volume);
                if (Number.isFinite(px) && px > 0) {
                  out[e.id] = {
                    price: px,
                    bid: null,
                    ask: null,
                    changePct: Number.isFinite(pct) ? pct : null,
                    volume: Number.isFinite(vol) && vol >= 0 ? vol : 0,
                    open: Number.isFinite(openPx) && openPx > 0 ? openPx : undefined,
                    high: Number.isFinite(highPx) && highPx > 0 ? highPx : undefined,
                    low: Number.isFinite(lowPx) && lowPx > 0 ? lowPx : undefined,
                  };
                }
              }
            }
          } catch {
            // Non-fatal
          }
        })()
      : Promise.resolve(),
  ]);

  // 3. Individual quote fallback ONLY for explicitly visible priority IDs (max 4, with 60s negative cache)
  const nowMs = Date.now();
  const stillMissing = visibleSet
    ? entries
        .filter((e) => {
          if (!visibleSet.has(e.id) || out[e.id]) return false;
          const blockedUntil = unsupportedQuoteFailUntilMs.get(e.id) ?? 0;
          return blockedUntil <= nowMs;
        })
        .slice(0, 4)
    : [];
  if (cleanWorker && stillMissing.length > 0) {
    await Promise.allSettled(
      stillMissing.map(async (e) => {
        try {
          const pairQ =
            e.providerPair && (e.provider === 'COINDCX_SPOT' || e.provider === 'COINDCX_FUTURES')
              ? `&pair=${encodeURIComponent(e.providerPair)}`
              : '';
          const qHeaders: Record<string, string> = { Accept: 'application/json' };
          const isNseItem = e.provider === 'FYERS' || e.provider === 'NSE';
          const cleanTok = typeof options?.authToken === 'string' ? options.authToken.trim() : '';
          if (isNseItem && cleanTok) qHeaders.Authorization = `Bearer ${cleanTok}`;
          const res = await fetchWithTimeout(
            (i, init) => fetchFn(i, { ...init, headers: qHeaders }),
            `${cleanWorker}/api/market/quote?provider=${encodeURIComponent(e.provider)}&symbol=${encodeURIComponent(e.symbol)}${pairQ}`,
            4_500,
          );
          if (!res.ok) {
            markQuoteFailedTemporarily(e.id, 60_000);
            return;
          }
          const q = (await res.json()) as {
            ok?: boolean;
            price?: number;
            bid?: number | null;
            ask?: number | null;
            changePercent?: number | null;
          };
          if (q.ok && typeof q.price === 'number' && Number.isFinite(q.price) && q.price > 0) {
            out[e.id] = {
              price: q.price,
              bid: typeof q.bid === 'number' && Number.isFinite(q.bid) && q.bid > 0 ? q.bid : null,
              ask: typeof q.ask === 'number' && Number.isFinite(q.ask) && q.ask > 0 ? q.ask : null,
              changePct:
                typeof q.changePercent === 'number' && Number.isFinite(q.changePercent)
                  ? q.changePercent
                  : out[e.id]?.changePct ?? null,
            };
          } else {
            markQuoteFailedTemporarily(e.id, 60_000);
          }
        } catch {
          markQuoteFailedTemporarily(e.id, 30_000);
        }
      }),
    );
  }
  return out;
}

export interface MobileLiveStreamCallbacks {
  authToken?: string | null;
  /** Dynamic getter so live pollers always use rotated JWTs without reconnecting */
  getAuthToken?: () => string | null;
  onQuoteTick?: (quote: {
    price: number;
    bid: number | null;
    ask: number | null;
    updatedAtMs: number;
  }) => void;
  /** Real-time trade/tick callback used by Tick Charts (1T, 10T, 100T, 1000T) on Web & Desktop */
  onTradeTick?: (trade: {
    price: number;
    qty: number;
    timestampMs: number;
    side: 'BUY' | 'SELL' | 'UNKNOWN';
    source: string;
  }) => void;
  onStateChange?: (state: 'CONNECTED' | 'RECONNECTING', transport: 'WEBSOCKET' | 'REST_FALLBACK') => void;
  /** Fired when a live tick arrives across an open-market multi-bar gap (e.g. after background sleep) so the chart can silently backfill contiguous bars instead of stitching a hole. */
  onGapDetected?: () => void;
}

type WsKind = 'binance_vision_spot' | 'binance_futures' | 'coindcx_ws' | 'bybit_spot' | 'bybit_linear' | 'okx_spot' | 'okx_swap';

function inferCoinDcxChannelPair(symbol: string, explicitPair?: string): string {
  if (explicitPair && explicitPair.trim()) return explicitPair.trim();
  const s = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.endsWith('INR') && s.length > 3) return `I-${s.slice(0, -3)}_INR`;
  if (s.endsWith('USDT') && s.length > 4) return `B-${s.slice(0, -4)}_USDT`;
  if (s.endsWith('BTC') && s.length > 3) return `B-${s.slice(0, -3)}_BTC`;
  return `B-${s}_USDT`;
}

function toOkxWsInstId(symbol: string, isFutures: boolean): string {
  const s = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const base = s.endsWith('USDT') ? s.slice(0, -4) : s.endsWith('USD') ? s.slice(0, -3) : s;
  return isFutures ? `${base}-USDT-SWAP` : `${base}-USDT`;
}

/**
 * Opens an ultra-fast, self-healing real-time tick stream:
 *  - Crypto Spot / Futures / CoinDCX / BTCUSD / ETHUSD: Direct Port-443 Trade-by-Trade Push WebSockets
 *    (`data-stream.binance.vision` @aggTrade, `stream.coindcx.com` new-trade, `stream.bybit.com` publicTrade,
 *    `ws.okx.com` trades) delivering 10-50 real ticks/sec with automatic failover.
 *  - Forex / Metals / NSE: Cloudflare Edge Server-Sent Events (`/api/market/stream`) pushing real Swissquote BBO
 *    ticks every ~400ms (with uncached `/api/market/quote?live=1` fallback).
 */
export function subscribeMobileLiveCandle(
  entry: MobileSymbolEntry,
  timeframe: Timeframe,
  cloudWorkerUrl: string,
  getLatestCandle: () => CanonicalCandle | null,
  onCandleUpdate: (candle: CanonicalCandle) => void,
  callbacks?: MobileLiveStreamCallbacks,
): () => void {
  let closed = false;
  const cleanWorker = cloudWorkerUrl.trim().replace(/\/+$/, '');
  const symUpper = entry.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const isCryptoCfd = entry.provider === 'EXNESS_API' && CRYPTO_247_SYMBOLS.has(symUpper);
  const isForex = entry.provider === 'EXNESS_API' && !isCryptoCfd;
  const isDukascopyTickCommodity = isForex && (symUpper === 'USOIL' || symUpper === 'UKOIL');
  const isNse = entry.provider === 'FYERS' || entry.provider === 'NSE';

  let appIsActive = typeof document === 'undefined' ? true : !document.hidden;

  // Apply an individual real-time trade or quote tick onto the active candle immediately
  const applyLivePriceTick = (
    price: number,
    qty: number,
    tsMs: number,
    bid: number | null,
    ask: number | null,
    source: string,
    highOverride?: number,
    lowOverride?: number,
    aggressorSide?: 'buy' | 'sell' | null,
  ) => {
    if (closed || !Number.isFinite(price) || price <= 0) return;
    const safeTs = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now();
    callbacks?.onQuoteTick?.({
      price,
      bid: typeof bid === 'number' && Number.isFinite(bid) && bid > 0 ? bid : null,
      ask: typeof ask === 'number' && Number.isFinite(ask) && ask > 0 ? ask : null,
      updatedAtMs: safeTs,
    });
    callbacks?.onTradeTick?.({
      price,
      qty: Number.isFinite(qty) && qty > 0 ? qty : 1,
      timestampMs: safeTs,
      side: aggressorSide === 'buy' ? 'BUY' : aggressorSide === 'sell' ? 'SELL' : 'UNKNOWN',
      source,
    });
    const prev = getLatestCandle();
    if (!prev || prev.instrumentId !== entry.id || prev.timeframe !== timeframe) return;
    if (!isMobileLiveTickPlausible(prev.close, price, entry)) return;

    const alignedPrevOpen = alignMobileCandleBucketOpenMs(prev.openTimeMs, timeframe, entry);
    const prevCloseBoundary = getMobileCandleCloseTimeMs(alignedPrevOpen, timeframe, entry);
    const nextAlignedOpen = alignMobileCandleBucketOpenMs(safeTs, timeframe, entry);
    const bucketOpen =
      nextAlignedOpen <= alignedPrevOpen || (safeTs < prevCloseBoundary && alignedPrevOpen <= prev.openTimeMs)
        ? alignedPrevOpen
        : nextAlignedOpen;
    const incVol = Number.isFinite(qty) && qty > 0 ? qty : 0;
    const batchHigh = typeof highOverride === 'number' && Number.isFinite(highOverride) && highOverride > 0 ? highOverride : price;
    const batchLow = typeof lowOverride === 'number' && Number.isFinite(lowOverride) && lowOverride > 0 ? lowOverride : price;
    if (bucketOpen > alignedPrevOpen) {
      const tfMs = timeframeToMs(timeframe);
      const jumpMs = bucketOpen - alignedPrevOpen;
      const isContiguousRollover =
        bucketOpen <= prevCloseBoundary + Math.max(tfMs * 0.5, 60_000);
      // Detect unexpected multi-bar gap on active sessions (e.g., app resumed after sleep)
      const isMultiBarOpenGap =
        !isContiguousRollover &&
        tfMs < 86_400_000 &&
        ((!isForex && !isNse && jumpMs > tfMs * 2) ||
          (isForex && jumpMs > Math.max(tfMs * 3, 4 * 3_600_000) && jumpMs < 30 * 3_600_000) ||
          (isNse &&
            Math.floor((alignedPrevOpen + 19_800_000) / 86_400_000) ===
              Math.floor((bucketOpen + 19_800_000) / 86_400_000) &&
            jumpMs > tfMs * 2));
      if (isMultiBarOpenGap && callbacks?.onGapDetected) {
        callbacks.onGapDetected();
        return;
      }
      // For contiguous intra-session candle rollovers, chain new bar open = prev.close (eliminates tick-delay open gaps!)
      const nextOpen = isContiguousRollover && prev.close > 0 ? prev.close : price;
      const newBarSplit =
        aggressorSide === 'buy'
          ? { buyVolume: incVol, sellVolume: 0 }
          : aggressorSide === 'sell'
            ? { buyVolume: 0, sellVolume: incVol }
            : { buyVolume: undefined, sellVolume: undefined };
      onCandleUpdate({
        ...prev,
        ...newBarSplit,
        instrumentId: entry.id,
        symbol: entry.symbol,
        provider: entry.provider,
        productType: entry.productType,
        timeframe,
        openTimeMs: bucketOpen,
        open: nextOpen,
        high: Math.max(nextOpen, price, batchHigh),
        low: Math.min(nextOpen, price, batchLow),
        close: price,
        volume: incVol > 0 ? incVol : 1,
        isComplete: false,
        source,
        ingestedAt: new Date(safeTs).toISOString(),
      });
    } else {
      const prevBuy = typeof prev.buyVolume === 'number' && Number.isFinite(prev.buyVolume) ? prev.buyVolume : undefined;
      const prevSell = typeof prev.sellVolume === 'number' && Number.isFinite(prev.sellVolume) ? prev.sellVolume : undefined;
      const sameBarSplit =
        aggressorSide && incVol > 0
          ? {
              buyVolume: (prevBuy ?? 0) + (aggressorSide === 'buy' ? incVol : 0),
              sellVolume: (prevSell ?? 0) + (aggressorSide === 'sell' ? incVol : 0),
            }
          : {};
      onCandleUpdate({
        ...prev,
        ...sameBarSplit,
        instrumentId: entry.id,
        symbol: entry.symbol,
        provider: entry.provider,
        productType: entry.productType,
        timeframe,
        openTimeMs: alignedPrevOpen,
        high: Math.max(prev.high, price, batchHigh),
        low: Math.min(prev.low, price, batchLow),
        close: price,
        volume: incVol > 0 ? prev.volume + incVol : prev.volume,
        isComplete: false,
        source,
        ingestedAt: new Date(safeTs).toISOString(),
      });
    }
  };

  // 0. Dedicated live WebSocket (Crypto Options via Deribit) + 1.5s live LTP poller for NSE & CoinDCX Option Strike charts
  const parsedOptStream = parseMobileOptionInstrumentId(entry.id);
  if (entry.productType === 'OPTIONS' || parsedOptStream) {
    const optProvider: 'NSE' | 'COINDCX' =
      entry.optionMeta?.provider ||
      parsedOptStream?.provider ||
      (entry.category === 'CRYPTO' || entry.provider.startsWith('COINDCX') ? 'COINDCX' : 'NSE');
    const isCoinDcxOpt = optProvider === 'COINDCX';
    const underlying = entry.optionMeta?.underlying || parsedOptStream?.underlying || (isCoinDcxOpt ? 'BTC' : 'NIFTY');
    const expiry = entry.optionMeta?.expiry || parsedOptStream?.expiry || '';
    const strike = entry.optionMeta?.strike || parsedOptStream?.strike || 0;
    const side: 'CALL' | 'PUT' = entry.optionMeta?.side || parsedOptStream?.side || 'CALL';
    let optPollTimer: number | null = null;
    let optInFlight = false;
    let optAbort: AbortController | null = null;
    let lastCumOptionVol: number | null = null;

    // Derive exact Deribit public WS instrument (e.g. BTC-17DEC26-43750-C or SOL_USDC-17DEC26-140-C)
    const resolveDeribitOptInstrument = (): string | null => {
      if (!isCoinDcxOpt || !expiry || !Number.isFinite(strike) || strike <= 0) return null;
      const base = underlying.trim().toUpperCase().replace(/(?:USDT|USD)$/i, '');
      const isInv = base === 'BTC' || base === 'ETH';
      const prefix = isInv ? base : `${base}_USDC`;
      let expCode = expiry.trim().toUpperCase();
      if (!/^\d{1,2}[A-Z]{3}\d{2}$/.test(expCode)) {
        const parsedMs = entry.optionMeta?.expiryMs || Date.parse(expCode);
        if (!Number.isFinite(parsedMs) || parsedMs <= 0) return null;
        const d = new Date(parsedMs);
        const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
        expCode = `${d.getUTCDate()}${months[d.getUTCMonth()]}${String(d.getUTCFullYear()).slice(-2)}`;
      }
      const stTok = Math.abs(strike - Math.round(strike)) < 1e-6 ? String(Math.round(strike)) : String(strike);
      return `${prefix}-${expCode}-${stTok}-${side === 'PUT' ? 'P' : 'C'}`;
    };

    const deribitInstName = resolveDeribitOptInstrument();
    const isInverseCoin = underlying.trim().toUpperCase().replace(/(?:USDT|USD)$/i, '') === 'BTC' ||
      underlying.trim().toUpperCase().replace(/(?:USDT|USD)$/i, '') === 'ETH';
    let deribitWs: WebSocket | null = null;
    let deribitPingTimer: number | null = null;
    let deribitReconnectTimer: number | null = null;
    let deribitUnsupported = false;
    let lastDeribitWsTickMs = 0;

    const closeDeribitWs = () => {
      if (deribitPingTimer !== null && typeof window !== 'undefined') {
        window.clearInterval(deribitPingTimer);
        deribitPingTimer = null;
      }
      if (deribitReconnectTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(deribitReconnectTimer);
        deribitReconnectTimer = null;
      }
      if (deribitWs) {
        try {
          deribitWs.onopen = null;
          deribitWs.onmessage = null;
          deribitWs.onerror = null;
          deribitWs.onclose = null;
          deribitWs.close();
        } catch {
          // Ignore close errors
        }
        deribitWs = null;
      }
    };

    const connectDeribitWs = () => {
      if (closed || !appIsActive || !deribitInstName || deribitUnsupported || typeof WebSocket === 'undefined') return;
      const isTestEnv = typeof process !== 'undefined' && (process.env?.NODE_ENV === 'test' || Boolean(process.env?.VITEST));
      if (isTestEnv) return;
      closeDeribitWs();
      try {
        const ws = new WebSocket('wss://www.deribit.com/ws/api/v2');
        deribitWs = ws;
        const channel = `ticker.${deribitInstName}.100ms`;
        ws.onopen = () => {
          if (closed || deribitWs !== ws) return;
          try {
            ws.send(JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'public/subscribe',
              params: { channels: [channel] },
            }));
          } catch {
            // ignore send failure
          }
          if (typeof window !== 'undefined') {
            deribitPingTimer = window.setInterval(() => {
              if (closed || deribitWs !== ws || ws.readyState !== WebSocket.OPEN) return;
              try {
                ws.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'public/test', params: {} }));
              } catch {
                // ignore
              }
            }, 25_000);
          }
        };
        ws.onmessage = (ev) => {
          if (closed || deribitWs !== ws) return;
          try {
            const msg = JSON.parse(String(ev.data)) as {
              error?: { code?: number; message?: string };
              method?: string;
              params?: {
                data?: {
                  mark_price?: number;
                  last_price?: number | null;
                  best_bid_price?: number;
                  best_ask_price?: number;
                  underlying_price?: number;
                  timestamp?: number;
                  stats?: { volume?: number };
                };
              };
            };
            if (msg.error) {
              deribitUnsupported = true;
              closeDeribitWs();
              return;
            }
            const d = msg.method === 'subscription' ? msg.params?.data : undefined;
            if (!d) return;
            const rawCoinPx = Number(d.mark_price ?? d.last_price ?? 0);
            const undPx = Number(d.underlying_price ?? 0);
            const pxUsd = isInverseCoin ? (undPx > 0 ? rawCoinPx * undPx : 0) : rawCoinPx;
            if (!Number.isFinite(pxUsd) || pxUsd <= 0) return;

            const rawBid = Number(d.best_bid_price ?? 0);
            const rawAsk = Number(d.best_ask_price ?? 0);
            const bidUsd = rawBid > 0 ? (isInverseCoin ? rawBid * undPx : rawBid) : null;
            const askUsd = rawAsk > 0 ? (isInverseCoin ? rawAsk * undPx : rawAsk) : null;

            const nextCumVol = Number(d.stats?.volume);
            let deltaVol = 0;
            if (Number.isFinite(nextCumVol) && nextCumVol >= 0) {
              if (lastCumOptionVol !== null && nextCumVol > lastCumOptionVol) {
                deltaVol = nextCumVol - lastCumOptionVol;
              }
              lastCumOptionVol = nextCumVol;
            }
            lastDeribitWsTickMs = Date.now();
            applyLivePriceTick(
              pxUsd,
              deltaVol,
              Number(d.timestamp) > 0 ? Number(d.timestamp) : lastDeribitWsTickMs,
              bidUsd,
              askUsd,
              'deribit_option_ws',
            );
            callbacks?.onStateChange?.('CONNECTED', 'WEBSOCKET');
          } catch {
            // ignore malformed frame
          }
        };
        ws.onerror = () => {
          if (closed || deribitWs !== ws) return;
          try {
            ws.close();
          } catch {
            // Let onclose schedule reconnect cleanly
          }
        };
        ws.onclose = () => {
          if (deribitWs !== ws) return;
          closeDeribitWs();
          if (!closed && appIsActive && !deribitUnsupported && typeof window !== 'undefined') {
            deribitReconnectTimer = window.setTimeout(connectDeribitWs, 2_500);
          }
        };
      } catch {
        // Fallback REST poller below handles updates seamlessly
      }
    };

    const pollOptionLtp = async () => {
      if (closed || !cleanWorker || !appIsActive || optInFlight) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (!isCoinDcxOpt && !isNseMarketOpenIst()) return;
      if (isCoinDcxOpt && Date.now() - lastDeribitWsTickMs < 3_500) return;
      optInFlight = true;
      const ac = new AbortController();
      optAbort = ac;
      const timeoutId = typeof window !== 'undefined' ? window.setTimeout(() => ac.abort(), 8_000) : null;
      try {
        const optHeaders: Record<string, string> = { Accept: 'application/json' };
        const rawOptTok = callbacks?.getAuthToken?.() ?? callbacks?.authToken;
        const optTok = typeof rawOptTok === 'string' ? rawOptTok.trim() : '';
        if (optTok) optHeaders.Authorization = `Bearer ${optTok}`;

        // Fast 1-symbol live FYERS quote when canonical FYERS option symbol is known
        const fyersSym = !isCoinDcxOpt ? entry.optionMeta?.fyersContractSymbol : undefined;
        if (fyersSym) {
          const qRes = await fetch(
            `${cleanWorker}/api/market/quote?provider=FYERS&symbol=${encodeURIComponent(fyersSym)}&live=1`,
            { headers: optHeaders, signal: ac.signal },
          );
          if (qRes.ok && !closed) {
            const qJson = (await qRes.json()) as {
              ok?: boolean;
              price?: number;
              bid?: number | null;
              ask?: number | null;
              updatedAtMs?: number;
            };
            if (qJson?.ok && typeof qJson.price === 'number' && qJson.price > 0) {
              applyLivePriceTick(
                qJson.price,
                0,
                qJson.updatedAtMs || Date.now(),
                typeof qJson.bid === 'number' ? qJson.bid : null,
                typeof qJson.ask === 'number' ? qJson.ask : null,
                'fyers_option_live',
              );
              callbacks?.onStateChange?.('CONNECTED', 'REST_FALLBACK');
              return;
            }
          }
        }

        const qs = new URLSearchParams({ underlying, provider: optProvider, live: '1' });
        if (expiry) qs.set('expiry', expiry);
        const res = await fetch(`${cleanWorker}/api/options/chain?${qs.toString()}`, {
          headers: optHeaders,
          cache: 'no-store',
          signal: ac.signal,
        });
        if (!res.ok || closed) return;
        const data = (await res.json()) as {
          strikes?: Array<{
            strike: number;
            call?: { ltp?: number; bid?: number; ask?: number; volume?: number };
            put?: { ltp?: number; bid?: number; ask?: number; volume?: number };
          }>;
        };
        const row = data.strikes?.find((r) => Math.abs(r.strike - strike) < 0.0001);
        const leg = side === 'CALL' ? row?.call : row?.put;
        if (leg && typeof leg.ltp === 'number' && leg.ltp > 0) {
          const nextCumVol = Number(leg.volume);
          let deltaVol = 0;
          if (Number.isFinite(nextCumVol) && nextCumVol >= 0) {
            if (lastCumOptionVol !== null && nextCumVol > lastCumOptionVol) {
              deltaVol = nextCumVol - lastCumOptionVol;
            }
            lastCumOptionVol = nextCumVol;
          }
          applyLivePriceTick(
            leg.ltp,
            deltaVol,
            Date.now(),
            typeof leg.bid === 'number' ? leg.bid : null,
            typeof leg.ask === 'number' ? leg.ask : null,
            isCoinDcxOpt ? 'coindcx_option_live' : 'nse_option_live',
          );
          callbacks?.onStateChange?.('CONNECTED', 'REST_FALLBACK');
        }
      } catch {
        // non-fatal
      } finally {
        if (timeoutId !== null && typeof window !== 'undefined') window.clearTimeout(timeoutId);
        if (optAbort === ac) optAbort = null;
        optInFlight = false;
      }
    };

    const stopOptionPollTimer = () => {
      if (optPollTimer !== null && typeof window !== 'undefined') {
        window.clearInterval(optPollTimer);
        optPollTimer = null;
      }
    };

    const startOptionPollTimer = () => {
      if (closed || !appIsActive || optPollTimer !== null || typeof window === 'undefined') return;
      optPollTimer = window.setInterval(() => {
        void pollOptionLtp();
      }, 1_500);
    };

    if (appIsActive) {
      if (isCoinDcxOpt) {
        connectDeribitWs();
      }
      void pollOptionLtp();
      startOptionPollTimer();
    }

    const unsubOptState = registerMobileAppStateChange((isActive) => {
      if (closed) return;
      appIsActive = isActive;
      if (isActive) {
        if (isCoinDcxOpt && (!deribitWs || deribitWs.readyState !== WebSocket.OPEN)) {
          connectDeribitWs();
        }
        void pollOptionLtp();
        startOptionPollTimer();
      } else {
        stopOptionPollTimer();
        optAbort?.abort();
        optAbort = null;
        closeDeribitWs();
      }
    });

    return () => {
      closed = true;
      stopOptionPollTimer();
      closeDeribitWs();
      optAbort?.abort();
      optAbort = null;
      unsubOptState();
    };
  }

  // --- Edge Live Fallback / Primary Forex Stream: SSE (/api/market/stream) + Uncached Quote Poller ---
  let pollTimer: number | null = null;
  let sseSource: EventSource | null = null;
  let sseRolloverListener: ((ev: Event) => void) | null = null;
  let sseReconnectTimer: number | null = null;
  let sseErrorStreak = 0;

  const isMarketClosedNow = () => {
    const now = Date.now();
    if (isForex && isForexWeekendClosedUtc(now)) return true;
    if (isNse && !isNseMarketOpenIst(now)) return true;
    return false;
  };

  const pollOnceGuard = () =>
    closed || !appIsActive || (typeof document !== 'undefined' && document.hidden) || (typeof navigator !== 'undefined' && navigator.onLine === false);

  let sessionWakeTimer: number | null = null;
  const stopSessionWakeTimer = () => {
    if (sessionWakeTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(sessionWakeTimer);
      sessionWakeTimer = null;
    }
  };

  let quotePollAbort: AbortController | null = null;
  const stopWorkerQuotePoller = () => {
    if (pollTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    if (quotePollAbort) {
      try {
        quotePollAbort.abort();
      } catch {
        // ignore
      }
      quotePollAbort = null;
    }
  };

  const stopWorkerSseStream = () => {
    stopSessionWakeTimer();
    if (sseReconnectTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }
    if (sseSource) {
      try {
        if (sseRolloverListener) {
          sseSource.removeEventListener('rollover', sseRolloverListener);
          sseRolloverListener = null;
        }
        sseSource.onopen = null;
        sseSource.onmessage = null;
        sseSource.onerror = null;
        sseSource.close();
      } catch {
        // Ignore close errors
      }
      sseSource = null;
    }
    sseRolloverListener = null;
  };

  const startWorkerQuotePoller = () => {
    if (closed || !appIsActive || !cleanWorker || pollTimer !== null || typeof window === 'undefined') return;
    if (entry.provider === 'DERIBIT') return;
    let inFlight = false;
    const pollOnce = async () => {
      if (pollOnceGuard() || inFlight) return;
      if (isMarketClosedNow()) return;
      inFlight = true;
      try {
        const pairQ =
          entry.providerPair && (entry.provider === 'COINDCX_SPOT' || entry.provider === 'COINDCX_FUTURES')
            ? `&pair=${encodeURIComponent(entry.providerPair)}`
            : '';
        const qHeaders: Record<string, string> = { Accept: 'application/json' };
        const rawLiveTok = callbacks?.getAuthToken?.() ?? callbacks?.authToken;
        const cleanLiveTok = typeof rawLiveTok === 'string' ? rawLiveTok.trim() : '';
        if (isNse && cleanLiveTok) qHeaders.Authorization = `Bearer ${cleanLiveTok}`;
        const pollAc = typeof AbortController !== 'undefined' ? new AbortController() : null;
        quotePollAbort = pollAc;
        const res = await fetchWithTimeout(
          (input, init) =>
            fetch(input, { ...init, cache: 'no-store', headers: qHeaders }),
          `${cleanWorker}/api/market/quote?provider=${encodeURIComponent(entry.provider)}&symbol=${encodeURIComponent(entry.symbol)}${pairQ}&live=1`,
          4_500,
          pollAc?.signal,
        );
        if (!res.ok || closed) return;
        const q = (await res.json()) as {
          ok?: boolean;
          price?: number;
          bid?: number | null;
          ask?: number | null;
          updatedAtMs?: number;
        };
        if (closed || !q.ok || typeof q.price !== 'number' || !Number.isFinite(q.price) || q.price <= 0) return;
        callbacks?.onStateChange?.('CONNECTED', 'REST_FALLBACK');
        applyLivePriceTick(
          q.price,
          0,
          q.updatedAtMs ?? Date.now(),
          q.bid ?? null,
          q.ask ?? null,
          'cloudflare_edge',
        );
      } catch {
        if (!closed) {
          callbacks?.onStateChange?.('RECONNECTING', 'REST_FALLBACK');
        }
      } finally {
        inFlight = false;
      }
    };
    void pollOnce();
    pollTimer = window.setInterval(
      () => void pollOnce(),
      isDukascopyTickCommodity ? 3_000 : isNse ? 2_500 : 750,
    );
  };

  const startWorkerSseOrPoller = () => {
    if (closed || !appIsActive || !cleanWorker || typeof window === 'undefined' || entry.provider === 'DERIBIT') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (typeof EventSource === 'undefined') {
      startWorkerQuotePoller();
      return;
    }
    if (sseSource) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (isMarketClosedNow()) {
      if (sessionWakeTimer === null) {
        sessionWakeTimer = window.setTimeout(() => {
          sessionWakeTimer = null;
          if (!closed && appIsActive) startWorkerSseOrPoller();
        }, 30_000);
      }
      return;
    }

    const pairQ =
      entry.providerPair && (entry.provider === 'COINDCX_SPOT' || entry.provider === 'COINDCX_FUTURES')
        ? `&pair=${encodeURIComponent(entry.providerPair)}`
        : '';
    const intervalMs = isDukascopyTickCommodity ? 2_500 : isNse ? 1500 : 400;
    const sseUrl = `${cleanWorker}/api/market/stream?provider=${encodeURIComponent(entry.provider)}&symbol=${encodeURIComponent(entry.symbol)}${pairQ}&intervalMs=${intervalMs}`;

    try {
      const es = new EventSource(sseUrl);
      sseSource = es;
      es.onopen = () => {
        if (closed || sseSource !== es) return;
        sseErrorStreak = 0;
        stopWorkerQuotePoller();
        callbacks?.onStateChange?.('CONNECTED', 'REST_FALLBACK');
      };
      es.onmessage = (ev) => {
        if (closed || sseSource !== es) return;
        try {
          const q = JSON.parse(String(ev.data)) as {
            ok?: boolean;
            price?: number;
            bid?: number | null;
            ask?: number | null;
            updatedAtMs?: number;
          };
          if (!q.ok || typeof q.price !== 'number' || !Number.isFinite(q.price) || q.price <= 0) return;
          sseErrorStreak = 0;
          callbacks?.onStateChange?.('CONNECTED', 'REST_FALLBACK');
          applyLivePriceTick(
            q.price,
            0,
            q.updatedAtMs ?? Date.now(),
            q.bid ?? null,
            q.ask ?? null,
            'cloudflare_sse',
          );
        } catch {
          // Ignore non-JSON SSE keepalives
        }
      };
      const onRollover = () => {
        if (closed || sseSource !== es) return;
        stopWorkerSseStream();
        if (!appIsActive || typeof window === 'undefined') return;
        sseReconnectTimer = window.setTimeout(() => {
          sseReconnectTimer = null;
          if (!closed && appIsActive) startWorkerSseOrPoller();
        }, 120);
      };
      sseRolloverListener = onRollover;
      es.addEventListener('rollover', onRollover);
      es.onerror = () => {
        if (closed || sseSource !== es) return;
        stopWorkerSseStream();
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          callbacks?.onStateChange?.('RECONNECTING', 'REST_FALLBACK');
          return;
        }
        sseErrorStreak += 1;
        if (sseErrorStreak >= 2) {
          startWorkerQuotePoller();
        }
        if (!appIsActive || typeof window === 'undefined') return;
        const retryDelay = Math.min(8_000, 450 * Math.pow(2, Math.min(sseErrorStreak - 1, 4)));
        sseReconnectTimer = window.setTimeout(() => {
          sseReconnectTimer = null;
          if (!closed && appIsActive) startWorkerSseOrPoller();
        }, retryDelay);
      };
    } catch {
      startWorkerQuotePoller();
    }
  };

  const stopAllEdgeFallbacks = () => {
    stopWorkerSseStream();
    stopWorkerQuotePoller();
  };

  // --- Build Direct Push WebSocket Candidate Chain (Port-443 Trade-by-Trade Streams!) ---
  const wsCandidates: WsKind[] = [];
  const effectiveCryptoSym = isCryptoCfd ? `${symUpper}T` : symUpper; // BTCUSD -> BTCUSDT
  const isUsdtCrypto = effectiveCryptoSym.endsWith('USDT');

  if (typeof WebSocket !== 'undefined') {
    if (entry.provider === 'BINANCE_SPOT' || isCryptoCfd) {
      wsCandidates.push('binance_vision_spot');
      if (isUsdtCrypto) wsCandidates.push('bybit_spot', 'okx_spot');
    } else if (entry.provider === 'BINANCE_FUTURES') {
      // Bybit Linear works natively in India (~900ms, 25+ trades/s); Binance fstream works globally
      if (isUsdtCrypto) wsCandidates.push('bybit_linear', 'binance_futures', 'okx_swap');
      else wsCandidates.push('binance_futures');
    } else if (entry.provider === 'COINDCX_SPOT') {
      wsCandidates.push('coindcx_ws');
      if (isUsdtCrypto) wsCandidates.push('binance_vision_spot', 'bybit_spot', 'okx_spot');
    } else if (entry.provider === 'COINDCX_FUTURES') {
      wsCandidates.push('coindcx_ws');
      if (isUsdtCrypto) wsCandidates.push('bybit_linear', 'okx_swap');
    }
  }

  if (wsCandidates.length > 0) {
    const wsBasePlan = resolveMobileBaseFetchPlan(timeframe);
    const iv = BINANCE_TF_MAP[wsBasePlan.baseTf] ?? '1m';
    const symLower = effectiveCryptoSym.toLowerCase();
    const coinDcxPair = inferCoinDcxChannelPair(entry.symbol, entry.providerPair);
    const coinDcxChannel =
      entry.provider === 'COINDCX_FUTURES' ? `${coinDcxPair}@trades-futures` : coinDcxPair;

    let ws: WebSocket | null = null;
    let candidateIdx = 0;
    let reconnectTimer: number | null = null;
    let connectWatchdogTimer: number | null = null;
    let staleCheckTimer: number | null = null;
    let pingTimer: number | null = null;
    let attempt = 0;
    let receivedTickOnCurrent = false;
    let lastMsgMs = Date.now();

    const clearReconnectTimer = () => {
      if (typeof window === 'undefined') return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const clearTimers = () => {
      if (typeof window === 'undefined') return;
      clearReconnectTimer();
      if (connectWatchdogTimer !== null) {
        window.clearTimeout(connectWatchdogTimer);
        connectWatchdogTimer = null;
      }
      if (staleCheckTimer !== null) {
        window.clearInterval(staleCheckTimer);
        staleCheckTimer = null;
      }
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const closeCurrentSocket = () => {
      clearTimers();
      const s = ws;
      ws = null;
      if (s) {
        try {
          s.onopen = null;
          s.onmessage = null;
          s.onerror = null;
          s.onclose = null;
          s.close();
        } catch {
          // Ignore
        }
      }
    };

    let lastDataTickMs = Date.now();
    const markTickReceived = () => {
      attempt = 0;
      lastDataTickMs = Date.now();
      if (!receivedTickOnCurrent) {
        receivedTickOnCurrent = true;
        stopAllEdgeFallbacks();
      }
    };

    const scheduleReconnect = (rotateCandidate: boolean) => {
      clearTimers();
      if (closed || !appIsActive || typeof window === 'undefined') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (rotateCandidate && wsCandidates.length > 1) {
        candidateIdx = (candidateIdx + 1) % wsCandidates.length;
      }
      attempt += 1;
      callbacks?.onStateChange?.('RECONNECTING', 'WEBSOCKET');
      // Never leave the chart frozen: start Edge SSE/quote fallback immediately while WS rotates
      startWorkerSseOrPoller();
      const delayMs =
        rotateCandidate && attempt <= wsCandidates.length
          ? 350
          : Math.min(12_000, 1_200 * Math.pow(2, Math.min(attempt - 1, 5)));
      clearReconnectTimer();
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connectWs();
      }, delayMs);
    };

    const connectWs = () => {
      clearReconnectTimer();
      if (closed || !appIsActive) return;
      closeCurrentSocket();
      receivedTickOnCurrent = false;
      lastMsgMs = Date.now();
      const kind = wsCandidates[candidateIdx] ?? wsCandidates[0];

      let wsUrl = '';
      const isSecondsTf = isSecondsTimeframe(timeframe);
      const isTickTf = isTickTimeframe(timeframe);
      if (kind === 'binance_vision_spot') {
        // Binance Spot WS supports native @kline_1s; higher sub-minute intervals (5s..45s) and Tick charts
        // build directly from real-time @aggTrade executions without subscribing to mismatched kline streams.
        const useKline =
          timeframe !== '12M' &&
          !isTickTf &&
          (!isSecondsTf || timeframe === '1s');
        const streams = useKline
          ? `${symLower}@aggTrade/${symLower}@kline_${timeframe === '1s' ? '1s' : iv}`
          : `${symLower}@aggTrade`;
        wsUrl = `wss://data-stream.binance.vision/stream?streams=${streams}`;
      } else if (kind === 'binance_futures') {
        // Binance USD-M Futures WS does not support @kline_1s; build 1s..45s and Tick bars directly from @aggTrade.
        const useKline = timeframe !== '12M' && !isSecondsTf && !isTickTf;
        const streams = useKline
          ? `${symLower}@aggTrade/${symLower}@kline_${iv}`
          : `${symLower}@aggTrade`;
        wsUrl = `wss://fstream.binance.com/market/stream?streams=${streams}`;
      } else if (kind === 'coindcx_ws') {
        wsUrl = 'wss://stream.coindcx.com/socket.io/?EIO=3&transport=websocket';
      } else if (kind === 'bybit_spot') {
        wsUrl = 'wss://stream.bybit.com/v5/public/spot';
      } else if (kind === 'bybit_linear') {
        wsUrl = 'wss://stream.bybit.com/v5/public/linear';
      } else {
        wsUrl = 'wss://ws.okx.com:8443/ws/v5/public';
      }

      // If this WS candidate fails to connect within 2.5s (e.g. ISP block), failover immediately!
      if (typeof window !== 'undefined') {
        connectWatchdogTimer = window.setTimeout(() => {
          connectWatchdogTimer = null;
          if (!closed && !receivedTickOnCurrent) {
            if (!ws || ws.readyState !== WebSocket.OPEN) {
              closeCurrentSocket();
              scheduleReconnect(true);
            } else {
              // Connected but no trade tick yet (e.g. illiquid pair): start Edge SSE in parallel
              startWorkerSseOrPoller();
            }
          }
        }, 2_500);
      }

      try {
        const sock = new WebSocket(wsUrl);
        ws = sock;

        sock.onopen = () => {
          if (closed || !appIsActive || ws !== sock) {
            try { sock.close(); } catch {}
            return;
          }
          lastMsgMs = Date.now();
          lastDataTickMs = lastMsgMs;
          callbacks?.onStateChange?.('CONNECTED', 'WEBSOCKET');
          if (typeof window !== 'undefined' && staleCheckTimer === null) {
            staleCheckTimer = window.setInterval(() => {
              if (closed || !appIsActive || ws !== sock) return;
              const nowTick = Date.now();
              if (
                sock.readyState === WebSocket.OPEN &&
                (nowTick - lastMsgMs > 28_000 || nowTick - lastDataTickMs > 45_000)
              ) {
                closeCurrentSocket();
                scheduleReconnect(true);
              }
            }, 8_000);
          }

          if (kind === 'bybit_spot' || kind === 'bybit_linear') {
            try {
              sock.send(
                JSON.stringify({
                  op: 'subscribe',
                  args: [`publicTrade.${effectiveCryptoSym}`, `tickers.${effectiveCryptoSym}`],
                }),
              );
            } catch {}
            pingTimer = window.setInterval(() => {
              try {
                if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ op: 'ping' }));
              } catch {}
            }, 18_000);
          } else if (kind === 'okx_spot' || kind === 'okx_swap') {
            const instId = toOkxWsInstId(effectiveCryptoSym, kind === 'okx_swap');
            try {
              sock.send(
                JSON.stringify({
                  op: 'subscribe',
                  args: [
                    { channel: 'trades', instId },
                    { channel: 'tickers', instId },
                  ],
                }),
              );
            } catch {}
            pingTimer = window.setInterval(() => {
              try {
                if (sock.readyState === WebSocket.OPEN) sock.send('ping');
              } catch {}
            }, 20_000);
          } else if (kind === 'coindcx_ws') {
            pingTimer = window.setInterval(() => {
              try {
                if (sock.readyState === WebSocket.OPEN) sock.send('2');
              } catch {}
            }, 20_000);
          }
        };

        sock.onmessage = (ev) => {
          if (closed || !appIsActive || ws !== sock) return;
          lastMsgMs = Date.now();
          const raw = String(ev.data ?? '');
          if (!raw || raw === 'pong') return;

          // CoinDCX Socket.IO Engine v3 framing
          if (kind === 'coindcx_ws') {
            if (raw === '2') {
              try { sock.send('3'); } catch {}
              return;
            }
            if (raw.startsWith('40')) {
              try {
                sock.send(`42${JSON.stringify(['join', { channelName: coinDcxChannel }])}`);
              } catch {}
              return;
            }
            if (!raw.startsWith('42')) return;
            try {
              const arr = JSON.parse(raw.slice(2)) as [string, { data?: string | Record<string, unknown> }];
              const evName = arr?.[0];
              if (evName !== 'new-trade') return;
              const rawInner = arr?.[1]?.data;
              const inner =
                typeof rawInner === 'string'
                  ? (JSON.parse(rawInner) as Record<string, unknown>)
                  : (rawInner as Record<string, unknown> | undefined);
              if (!inner) return;
              const price = Number(inner.p ?? inner.price);
              const qty = Number(inner.q ?? inner.quantity ?? 0);
              const ts = Number(inner.T ?? inner.timestamp ?? Date.now());
              const aggressorSide: 'buy' | 'sell' | undefined =
                typeof inner.m === 'boolean' ? (inner.m ? 'sell' : 'buy') : undefined;
              if (Number.isFinite(price) && price > 0) {
                markTickReceived();
                applyLivePriceTick(price, qty, ts, null, null, 'coindcx_ws', undefined, undefined, aggressorSide);
              }
            } catch {
              // Ignore malformed frame
            }
            return;
          }

          try {
            const parsed = JSON.parse(raw) as Record<string, unknown>;

            // Binance Vision Spot / Futures combined stream (`aggTrade` + `kline`)
            if (kind === 'binance_vision_spot' || kind === 'binance_futures') {
              const d = (parsed.data ?? parsed) as Record<string, unknown>;
              const evType = String(d.e ?? '');
              if (evType === 'aggTrade') {
                const price = Number(d.p);
                const qty = Number(d.q ?? 0);
                const ts = Number(d.T ?? d.E ?? Date.now());
                const aggressorSide: 'buy' | 'sell' | null =
                  typeof d.m === 'boolean' ? (d.m ? 'sell' : 'buy') : null;
                if (Number.isFinite(price) && price > 0) {
                  markTickReceived();
                  applyLivePriceTick(price, qty, ts, null, null, 'binance_ws', undefined, undefined, aggressorSide);
                }
                return;
              }
              const k = (d.k ?? undefined) as Record<string, unknown> | undefined;
              if (k) {
                const close = Number(k.c);
                const rawOpenTimeMs = Number(k.t);
                const kOpenRaw = Number(k.o);
                const kHighRaw = Number(k.h);
                const kLowRaw = Number(k.l);
                const kOpen = Number.isFinite(kOpenRaw) && kOpenRaw > 0 ? kOpenRaw : close;
                const kHigh = Number.isFinite(kHighRaw) && kHighRaw > 0 ? Math.max(kHighRaw, kOpen, close) : Math.max(kOpen, close);
                const kLow = Number.isFinite(kLowRaw) && kLowRaw > 0 ? Math.min(kLowRaw, kOpen, close) : Math.min(kOpen, close);
                if (!Number.isFinite(close) || close <= 0 || !Number.isFinite(rawOpenTimeMs)) return;
                const prevSame = getLatestCandle();
                if (!prevSame || prevSame.instrumentId !== entry.id || prevSame.timeframe !== timeframe) return;
                if (!isMobileLiveTickPlausible(prevSame.close, close, entry)) return;
                markTickReceived();
                const openTimeMs = alignMobileCandleBucketOpenMs(rawOpenTimeMs, timeframe, entry);
                if (openTimeMs < prevSame.openTimeMs) return;
                const nowMs = Date.now();
                const isSameBar = prevSame.openTimeMs === openTimeMs;
                const kVolRaw = Number(k.v ?? 0);
                const kVol = Number.isFinite(kVolRaw) && kVolRaw >= 0 ? kVolRaw : 0;
                const kBuyRaw = Number(k.V);
                const nextVol = wsBasePlan.needsResample
                  ? isSameBar
                    ? Math.max(prevSame.volume, kVol)
                    : kVol
                  : kVol > 0
                    ? kVol
                    : isSameBar
                      ? prevSame.volume
                      : 0;
                const hasKlineBuySplit =
                  !wsBasePlan.needsResample &&
                  Number.isFinite(kBuyRaw) &&
                  kBuyRaw >= 0 &&
                  kBuyRaw <= nextVol * 1.01;
                const klineBuyVol = hasKlineBuySplit ? Math.min(nextVol, kBuyRaw) : undefined;
                const klineSellVol = hasKlineBuySplit ? Math.max(0, nextVol - (klineBuyVol ?? 0)) : undefined;
                const customCloseBoundary = getMobileCandleCloseTimeMs(openTimeMs, timeframe, entry);
                onCandleUpdate({
                  instrumentId: entry.id,
                  symbol: entry.symbol,
                  provider: entry.provider,
                  productType: entry.productType,
                  timeframe,
                  openTimeMs,
                  open: isSameBar ? prevSame.open : kOpen,
                  high: isSameBar ? Math.max(kHigh, prevSame.high) : kHigh,
                  low: isSameBar ? Math.min(kLow, prevSame.low) : kLow,
                  close,
                  volume: nextVol,
                  ...(hasKlineBuySplit
                    ? { buyVolume: klineBuyVol, sellVolume: klineSellVol }
                    : isSameBar &&
                        typeof prevSame.buyVolume === 'number' &&
                        typeof prevSame.sellVolume === 'number'
                      ? { buyVolume: prevSame.buyVolume, sellVolume: prevSame.sellVolume }
                      : {}),
                  isComplete: wsBasePlan.needsResample
                    ? customCloseBoundary <= nowMs && Boolean(k.x)
                    : Boolean(k.x),
                  source: 'binance_ws',
                  ingestedAt: new Date(nowMs).toISOString(),
                });
                callbacks?.onQuoteTick?.({ price: close, bid: null, ask: null, updatedAtMs: nowMs });
              }
              return;
            }

            // Bybit v5 Spot / Linear (`publicTrade` + `tickers`)
            if (kind === 'bybit_spot' || kind === 'bybit_linear') {
              const topic = String(parsed.topic ?? '');
              if (topic.startsWith('publicTrade.')) {
                const rows = Array.isArray(parsed.data) ? (parsed.data as Array<Record<string, unknown>>) : [];
                if (rows.length > 0) {
                  const lastTrade = rows[rows.length - 1];
                  const price = Number(lastTrade.p);
                  let totalQty = 0;
                  let buyQty = 0;
                  let sellQty = 0;
                  let batchHigh = 0;
                  let batchLow = Number.POSITIVE_INFINITY;
                  for (const row of rows) {
                    const rp = Number(row.p);
                    if (Number.isFinite(rp) && rp > 0) {
                      if (rp > batchHigh) batchHigh = rp;
                      if (rp < batchLow) batchLow = rp;
                    }
                    const q = Number(row.v ?? 0);
                    if (Number.isFinite(q) && q > 0) {
                      totalQty += q;
                      const sideStr = String(row.S ?? '').toLowerCase();
                      if (sideStr === 'buy') buyQty += q;
                      else if (sideStr === 'sell') sellQty += q;
                    }
                  }
                  const ts = Number(lastTrade.T ?? parsed.ts ?? Date.now());
                  const dominantSide: 'buy' | 'sell' | undefined =
                    buyQty > 0 || sellQty > 0 ? (buyQty >= sellQty ? 'buy' : 'sell') : undefined;
                  if (Number.isFinite(price) && price > 0) {
                    markTickReceived();
                    applyLivePriceTick(
                      price,
                      totalQty,
                      ts,
                      null,
                      null,
                      'bybit_ws',
                      batchHigh > 0 ? batchHigh : price,
                      Number.isFinite(batchLow) ? batchLow : price,
                      dominantSide,
                    );
                  }
                }
                return;
              }
              if (topic.startsWith('tickers.')) {
                const d = parsed.data as Record<string, unknown> | undefined;
                const price = Number(d?.lastPrice);
                const bid = Number(d?.bid1Price);
                const ask = Number(d?.ask1Price);
                if (Number.isFinite(price) && price > 0) {
                  markTickReceived();
                  applyLivePriceTick(
                    price,
                    0,
                    Number(parsed.ts ?? Date.now()),
                    Number.isFinite(bid) && bid > 0 ? bid : null,
                    Number.isFinite(ask) && ask > 0 ? ask : null,
                    'bybit_ws',
                  );
                }
              }
              return;
            }

            // OKX v5 (`trades` + `tickers`)
            if (kind === 'okx_spot' || kind === 'okx_swap') {
              const arg = parsed.arg as { channel?: string } | undefined;
              const rows = Array.isArray(parsed.data) ? (parsed.data as Array<Record<string, unknown>>) : [];
              if (rows.length === 0) return;
              const item = rows[rows.length - 1];
              if (arg?.channel === 'trades') {
                const price = Number(item.px);
                let totalQty = 0;
                let buyQty = 0;
                let sellQty = 0;
                let batchHigh = 0;
                let batchLow = Number.POSITIVE_INFINITY;
                for (const row of rows) {
                  const rp = Number(row.px);
                  if (Number.isFinite(rp) && rp > 0) {
                    if (rp > batchHigh) batchHigh = rp;
                    if (rp < batchLow) batchLow = rp;
                  }
                  const rq = Number(row.sz ?? 0);
                  if (Number.isFinite(rq) && rq > 0) {
                    totalQty += rq;
                    const sideStr = String(row.side ?? '').toLowerCase();
                    if (sideStr === 'buy') buyQty += rq;
                    else if (sideStr === 'sell') sellQty += rq;
                  }
                }
                const ts = Number(item.ts ?? Date.now());
                const dominantSide: 'buy' | 'sell' | undefined =
                  buyQty > 0 || sellQty > 0 ? (buyQty >= sellQty ? 'buy' : 'sell') : undefined;
                if (Number.isFinite(price) && price > 0) {
                  markTickReceived();
                  applyLivePriceTick(
                    price,
                    totalQty,
                    ts,
                    null,
                    null,
                    'okx_ws',
                    batchHigh > 0 ? batchHigh : price,
                    Number.isFinite(batchLow) ? batchLow : price,
                    dominantSide,
                  );
                }
              } else if (arg?.channel === 'tickers') {
                const price = Number(item.last);
                const bid = Number(item.bidPx);
                const ask = Number(item.askPx);
                const ts = Number(item.ts ?? Date.now());
                if (Number.isFinite(price) && price > 0) {
                  markTickReceived();
                  applyLivePriceTick(
                    price,
                    0,
                    ts,
                    Number.isFinite(bid) && bid > 0 ? bid : null,
                    Number.isFinite(ask) && ask > 0 ? ask : null,
                    'okx_ws',
                  );
                }
              }
            }
          } catch {
            // Ignore malformed WS frames
          }
        };

        sock.onerror = () => {
          if (ws === sock) {
            try { sock.close(); } catch {}
          }
        };

        sock.onclose = () => {
          if (ws === sock) {
            ws = null;
            if (!closed && appIsActive) scheduleReconnect(!receivedTickOnCurrent);
          }
        };
      } catch {
        scheduleReconnect(true);
      }
    };

    const onOnline = () => {
      if (closed || !appIsActive) return;
      clearReconnectTimer();
      if (!ws || ws.readyState !== WebSocket.OPEN || Date.now() - lastMsgMs > 3_000) {
        attempt = 0;
        connectWs();
      }
    };
    const onOffline = () => {
      if (closed) return;
      clearReconnectTimer();
      closeCurrentSocket();
      stopAllEdgeFallbacks();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
    }
    const disposeAppState = registerMobileAppStateChange((isActive) => {
      if (closed) return;
      appIsActive = isActive;
      if (!isActive) {
        clearReconnectTimer();
        closeCurrentSocket();
        stopAllEdgeFallbacks();
      } else {
        clearReconnectTimer();
        attempt = 0;
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          connectWs();
        }
      }
    });
    if (appIsActive) {
      connectWs();
    }

    return () => {
      closed = true;
      disposeAppState();
      closeCurrentSocket();
      stopAllEdgeFallbacks();
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
        clearReconnectTimer();
      }
    };
  }

  // Forex / Metals & NSE: Live Cloudflare Edge SSE stream (400ms Swissquote push) with native/visibility auto-resume
  const onOnlineForexNse = () => {
    if (!closed && appIsActive) {
      stopAllEdgeFallbacks();
      startWorkerSseOrPoller();
    }
  };
  const onOfflineForexNse = () => {
    if (!closed) {
      stopAllEdgeFallbacks();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnlineForexNse);
    window.addEventListener('offline', onOfflineForexNse);
  }
  const disposeForexAppState = registerMobileAppStateChange((isActive) => {
    if (closed) return;
    appIsActive = isActive;
    if (!isActive) {
      stopAllEdgeFallbacks();
    } else {
      startWorkerSseOrPoller();
    }
  });
  if (appIsActive) {
    startWorkerSseOrPoller();
  }

  return () => {
    closed = true;
    disposeForexAppState();
    stopAllEdgeFallbacks();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnlineForexNse);
      window.removeEventListener('offline', onOfflineForexNse);
    }
  };
}
