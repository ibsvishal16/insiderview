/**
 * Black-Scholes Options Pricing & Continuous Theta Decay Engine
 * Provides:
 * - European/American Call & Put analytical Black-Scholes pricing
 * - Full Greeks: Delta, Gamma, Theta (per day), Vega, Rho
 * - Continuous Theta Decay evaluation over holding time (live ticks or Replay)
 * - Automatic Expiration Settlement (OTM -> 0, ITM -> intrinsic)
 */

export interface OptionContractDetails {
  strike: number;
  optionType: 'CALL' | 'PUT';
  expiryMs: number;
  iv?: number; // In percent e.g. 55 for 55%
  riskFreeRate?: number; // e.g. 0.045 or 0.07 for INR/NSE
  underlyingSymbol?: string;
  contractSymbol?: string;
  entrySpotPrice?: number;
  lastExchangeQuote?: number;
  lastExchangeQuoteAtMs?: number;
  lastExchangeSpot?: number;
}

export interface OptionGreeks {
  price: number;
  delta: number;
  gamma: number;
  theta: number; // Daily decay in price units ($ or ₹ per day)
  vega: number;
  intrinsicValue: number;
  extrinsicValue: number;
}

/** Standard Normal Cumulative Distribution Function N(x) */
export function cdfNormal(x: number): number {
  const b1 = 0.31938153;
  const b2 = -0.356563782;
  const b3 = 1.781477937;
  const b4 = -1.821255978;
  const b5 = 1.330274429;
  const p = 0.2316419;
  const c = 0.3989422804014327; // 1 / sqrt(2 * PI)

  if (x >= 0.0) {
    const t = 1.0 / (1.0 + p * x);
    return 1.0 - c * Math.exp((-x * x) / 2.0) * t * (t * (t * (t * (t * b5 + b4) + b3) + b2) + b1);
  } else {
    const t = 1.0 / (1.0 - p * x);
    return c * Math.exp((-x * x) / 2.0) * t * (t * (t * (t * (t * b5 + b4) + b3) + b2) + b1);
  }
}

/** Standard Normal Probability Density Function N'(x) */
export function pdfNormal(x: number): number {
  return (1.0 / Math.sqrt(2 * Math.PI)) * Math.exp(-0.5 * x * x);
}

/**
 * Calculates Black-Scholes option price and Greeks
 * @param S Current Spot Price of underlying
 * @param K Strike Price
 * @param tauYears Time to maturity in years (e.g. 7 days = 7/365)
 * @param sigma Volatility as decimal (e.g. 0.50 for 50% IV)
 * @param r Risk-free rate (e.g. 0.05)
 * @param type 'CALL' or 'PUT'
 */
export function calculateBlackScholes(
  S: number,
  K: number,
  tauYears: number,
  sigma: number,
  r = 0.045,
  type: 'CALL' | 'PUT' = 'CALL'
): OptionGreeks {
  const isCall = type === 'CALL';
  if (!Number.isFinite(S) || S <= 0 || !Number.isFinite(K) || K <= 0) {
    return {
      price: 0,
      delta: isCall ? 0.5 : -0.5,
      gamma: 0,
      theta: 0,
      vega: 0,
      intrinsicValue: 0,
      extrinsicValue: 0,
    };
  }
  const intrinsic = isCall ? Math.max(0, S - K) : Math.max(0, K - S);

  // At or past expiration (1e-8 years ~ 0.3 seconds, eliminating 5.26-minute expiry cliff)
  if (tauYears <= 1e-8 || !Number.isFinite(tauYears)) {
    return {
      price: intrinsic,
      delta: isCall ? (S >= K ? 1.0 : 0.0) : S <= K ? -1.0 : 0.0,
      gamma: 0,
      theta: 0,
      vega: 0,
      intrinsicValue: intrinsic,
      extrinsicValue: 0,
    };
  }

  const safeSigma = Math.max(0.01, sigma);
  const sqrtTau = Math.sqrt(tauYears);
  const d1 = (Math.log(S / K) + (r + 0.5 * safeSigma * safeSigma) * tauYears) / (safeSigma * sqrtTau);
  const d2 = d1 - safeSigma * sqrtTau;

  const Nd1 = cdfNormal(d1);
  const Nd2 = cdfNormal(d2);
  const n_d1 = pdfNormal(d1);
  const expRT = Math.exp(-r * tauYears);

  let price: number;
  let delta: number;
  let thetaYearly: number;

  if (isCall) {
    price = S * Nd1 - K * expRT * Nd2;
    delta = Nd1;
    thetaYearly = -(S * n_d1 * safeSigma) / (2 * sqrtTau) - r * K * expRT * Nd2;
  } else {
    const N_minus_d1 = cdfNormal(-d1);
    const N_minus_d2 = cdfNormal(-d2);
    price = K * expRT * N_minus_d2 - S * N_minus_d1;
    delta = Nd1 - 1.0;
    thetaYearly = -(S * n_d1 * safeSigma) / (2 * sqrtTau) + r * K * expRT * N_minus_d2;
  }

  // Ensure price never falls below intrinsic
  price = Math.max(intrinsic, price);

  const gamma = n_d1 / (S * safeSigma * sqrtTau);
  const vega = (S * sqrtTau * n_d1) / 100; // 1% change in IV
  const thetaDaily = thetaYearly / 365; // $ / ₹ decay per day
  const extrinsic = Math.max(0, price - intrinsic);

  return {
    price,
    delta,
    gamma,
    theta: thetaDaily,
    vega,
    intrinsicValue: intrinsic,
    extrinsicValue: extrinsic,
  };
}

/**
 * Dynamically re-evaluates an option position mark price with continuous Theta Decay
 */
export function evaluateOptionWithDecay(
  details: OptionContractDetails,
  currentSpotPrice: number,
  nowMs: number
): {
  currentMarkPrice: number;
  greeks: OptionGreeks;
  isExpired: boolean;
  totalThetaLoss: number;
} {
  const timeLeftMs = Math.max(0, details.expiryMs - nowMs);
  const isExpired = timeLeftMs <= 0;
  const tauYears = timeLeftMs / (365.25 * 24 * 3600 * 1000);
  const ivDecimal = (details.iv ?? 50) / 100;

  const greeks = calculateBlackScholes(
    currentSpotPrice,
    details.strike,
    tauYears,
    ivDecimal,
    details.riskFreeRate ?? 0.045,
    details.optionType
  );

  return {
    currentMarkPrice: greeks.price,
    greeks,
    isExpired,
    totalThetaLoss: Math.abs(greeks.theta),
  };
}

const MONTH_INDEX_MAP: Record<string, number> = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

const INDIAN_UNDERLYING_SET = new Set([
  'NIFTY',
  'NIFTY50',
  'BANKNIFTY',
  'FINNIFTY',
  'MIDCPNIFTY',
  'NIFTYNXT50',
  'SENSEX',
  'BANKEX',
  'RELIANCE',
  'HDFCBANK',
  'ICICIBANK',
  'INFY',
  'TCS',
  'SBIN',
  'BHARTIARTL',
  'ITC',
  'TATAMOTORS',
  'MARUTI',
  'BAJFINANCE',
  'LT',
]);

/**
 * Normalizes an instrumentId, chart ticker, or option symbol into its base underlying key
 * (e.g. 'FYERS:INDEX:NIFTY50' -> 'NIFTY', 'OPTIDXNIFTY01-12-2026CE25700.00' -> 'NIFTY', 'BTCUSDT' -> 'BTC').
 */
export function normalizeOptionUnderlyingKey(raw?: string): string {
  let clean = (raw || '').trim().toUpperCase();
  if (!clean) return '';
  clean = clean.replace(/^OPTION:/i, '');
  clean = clean.replace(/^(?:NSE:|BSE:|MCX:|FYERS:|BINANCE:|DERIBIT:)(?:INDEX:|STOCK:|FUTURES:|OPTIONS:|FUT:|SPOT:)?/i, '');
  clean = clean.replace(/^OPTIDX/, '').replace(/^OPTSTK/, '');
  const nseContractMatch = clean.match(/^([A-Z0-9&.-]+?)\d{2}-\d{2}-\d{4}(?:CE|PE)/);
  if (nseContractMatch) {
    clean = nseContractMatch[1];
  } else {
    // Compact FYERS/NSE option or futures symbol e.g. NIFTY26D0125650PE, NIFTYNXT5026DEC70000CE
    const compactOptMatch = clean.match(/^(NIFTYNXT50|NIFTY50|[A-Z&.-]+?)\d{2}(?:[A-Z]\d{2}|[A-Z]{3}|\d{4})\d+(?:\.\d+)?(?:CE|PE)$/);
    if (compactOptMatch) {
      clean = compactOptMatch[1];
    } else if (clean.includes('-')) {
      const parts = clean.split('-');
      if (parts[0] === 'C' || parts[0] === 'P') {
        clean = parts[1] || clean;
      } else if (/^\d+[A-Z]{3}\d+/.test(parts[1] || '') || /^\d{6}$/.test(parts[1] || '')) {
        clean = parts[0];
      }
    }
  }
  clean = clean.replace(/(?:-INDEX|-EQ)$/i, '');
  clean = clean.replace(/^B-/, '').replace(/_?USDT$|_?USD$/i, '').replace(/_/g, '').trim();
  if (clean === 'NIFTY50' || clean === 'NIFTY 50' || clean === 'NIFTY 50 INDEX') return 'NIFTY';
  if (clean === 'NIFTYBANK' || clean === 'NIFTY BANK') return 'BANKNIFTY';
  if (clean === 'NIFTY FIN SERVICE' || clean === 'NIFTYFINSERVICE') return 'FINNIFTY';
  if (clean === 'NIFTY MID SELECT' || clean === 'NIFTYMIDSELECT') return 'MIDCPNIFTY';
  if (clean === 'NIFTY NEXT 50' || clean === 'NIFTYNEXT50') return 'NIFTYNXT50';
  return clean;
}

export function isIndianOptionUnderlying(raw?: string): boolean {
  const upper = (raw || '').trim().toUpperCase();
  if (!upper) return false;
  if (
    upper.includes('FYERS:') ||
    upper.startsWith('NSE:') ||
    upper.startsWith('BSE:') ||
    upper.startsWith('MCX:') ||
    upper.startsWith('OPTIDX') ||
    upper.startsWith('OPTSTK')
  ) {
    return true;
  }
  return INDIAN_UNDERLYING_SET.has(normalizeOptionUnderlyingKey(upper));
}

/**
 * Normalizes daily contract Theta to signed option-buyer decay (<= 0) when
 * upstream NSE/FYERS feeds report positive decay magnitudes.
 */
export function normalizeSignedOptionTheta(rawTheta?: number): number | undefined {
  if (typeof rawTheta !== 'number' || !Number.isFinite(rawTheta)) return undefined;
  return rawTheta > 0 ? -rawTheta : rawTheta;
}

/**
 * Parses an option expiry string/number into an exact UTC settlement timestamp in milliseconds.
 * Indian NSE F&O contracts expire at 15:30 IST (10:00:00 UTC), while Crypto Deribit/Delta contracts
 * settle at 08:00:00 UTC. Falls back cleanly using fallbackDteDays if unparseable.
 */
export function parseOptionExpiryTimestampMs(
  expiryInput?: string | number,
  options?: { isIndian?: boolean; fallbackDteDays?: number; referenceNowMs?: number }
): number {
  const refNow = options?.referenceNowMs ?? Date.now();
  const isIndian = Boolean(options?.isIndian);
  const settleHourUtc = isIndian ? 10 : 8; // 15:30 IST = 10:00 UTC; Deribit = 08:00 UTC

  if (typeof expiryInput === 'number' && Number.isFinite(expiryInput) && expiryInput > 0) {
    return expiryInput > 1e12 ? expiryInput : expiryInput * 1000;
  }

  const raw = typeof expiryInput === 'string' ? expiryInput.trim() : '';
  if (raw) {
    // 1. Named month format: '01-Dec-2026', '01 Dec 2026', '1DEC26'
    const namedMatch = raw.match(/^(\d{1,2})[\s-]*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[\s-]*(\d{2,4})$/i);
    if (namedMatch) {
      const day = parseInt(namedMatch[1], 10);
      const monIdx = MONTH_INDEX_MAP[namedMatch[2].toUpperCase()];
      const yrRaw = parseInt(namedMatch[3], 10);
      const fullYear = yrRaw < 100 ? 2000 + yrRaw : yrRaw;
      if (monIdx !== undefined && day >= 1 && day <= 31) {
        return Date.UTC(fullYear, monIdx, day, settleHourUtc, 0, 0);
      }
    }

    // 2. ISO date 'YYYY-MM-DD' (without explicit time)
    const isoDateMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoDateMatch) {
      const yr = parseInt(isoDateMatch[1], 10);
      const monIdx = parseInt(isoDateMatch[2], 10) - 1;
      const day = parseInt(isoDateMatch[3], 10);
      if (monIdx >= 0 && monIdx <= 11 && day >= 1 && day <= 31) {
        return Date.UTC(yr, monIdx, day, settleHourUtc, 0, 0);
      }
    }

    // 3. Explicit ISO datetime with timezone/time component
    if (raw.includes('T') && raw.includes(':')) {
      const parsedIso = Date.parse(raw);
      if (Number.isFinite(parsedIso) && parsedIso > 0) {
        return parsedIso;
      }
    }

    // 4. 6-digit compact expiry: '261127' (YYMMDD) or '271126' (DDMMYY)
    if (/^\d{6}$/.test(raw)) {
      const p1 = parseInt(raw.slice(0, 2), 10);
      const p2 = parseInt(raw.slice(2, 4), 10);
      const p3 = parseInt(raw.slice(4, 6), 10);
      const candidates: number[] = [];

      // Candidate A: YYMMDD (Deribit / Delta short codes e.g. '261127' = 2026-11-27)
      if (p2 >= 1 && p2 <= 12 && p3 >= 1 && p3 <= 31) {
        candidates.push(Date.UTC(2000 + p1, p2 - 1, p3, settleHourUtc, 0, 0));
      }
      // Candidate B: DDMMYY (e.g. '271126' = 27-11-2026)
      if (p1 >= 1 && p1 <= 31 && p2 >= 1 && p2 <= 12) {
        candidates.push(Date.UTC(2000 + p3, p2 - 1, p1, settleHourUtc, 0, 0));
      }

      if (candidates.length > 0) {
        if (options?.fallbackDteDays !== undefined && Number.isFinite(options.fallbackDteDays)) {
          const targetTs = refNow + options.fallbackDteDays * 86400000;
          candidates.sort((a, b) => Math.abs(a - targetTs) - Math.abs(b - targetTs));
          return candidates[0];
        }
        const future = candidates.filter((c) => c >= refNow - 12 * 3600000);
        if (future.length > 0) {
          future.sort((a, b) => a - b);
          return future[0];
        }
        return candidates[0];
      }
    }
  }

  const dteDays =
    options?.fallbackDteDays !== undefined && Number.isFinite(options.fallbackDteDays) && options.fallbackDteDays > 0
      ? options.fallbackDteDays
      : 7;
  return refNow + dteDays * 86400000;
}

/**
 * Checks whether two option expiry timestamps refer to the same expiration event (within 18h).
 * Handles legacy positions whose expiryMs defaulted to local midnight instead of 15:30 IST.
 */
export function isSameOptionExpiryWindow(expiryMsA?: number, expiryMsB?: number): boolean {
  if (!expiryMsA || !expiryMsB || !Number.isFinite(expiryMsA) || !Number.isFinite(expiryMsB)) {
    return false;
  }
  return Math.abs(expiryMsA - expiryMsB) <= 18 * 3600 * 1000;
}

/**
 * Re-evaluates an option position mark price anchored to a known exchange fill or quote
 * (plus analytical Black-Scholes Delta/Gamma/Theta change relative to the anchor spot/time).
 * Prevents false mark drops caused by futures-spot forward basis or model/feed differences.
 */
export function evaluateAnchoredOptionPrice(
  details: OptionContractDetails,
  currentSpotPrice: number,
  nowMs: number,
  fallbackAnchorPrice?: number,
  fallbackAnchorTimeMs?: number
): {
  currentMarkPrice: number;
  greeks: OptionGreeks;
  isExpired: boolean;
  totalThetaLoss: number;
} {
  const effectiveDetails: OptionContractDetails = {
    ...details,
    riskFreeRate:
      details.riskFreeRate ??
      (isIndianOptionUnderlying(details.underlyingSymbol || details.contractSymbol) ? 0.07 : 0.045),
  };

  const bsNow = evaluateOptionWithDecay(effectiveDetails, currentSpotPrice, nowMs);
  if (bsNow.isExpired) {
    return bsNow;
  }

  const anchorPrice =
    details.lastExchangeQuote && details.lastExchangeQuote > 0
      ? details.lastExchangeQuote
      : fallbackAnchorPrice;
  const anchorSpot =
    details.lastExchangeSpot && details.lastExchangeSpot > 0
      ? details.lastExchangeSpot
      : details.entrySpotPrice;

  if (
    typeof anchorPrice === 'number' &&
    Number.isFinite(anchorPrice) &&
    anchorPrice > 0 &&
    typeof anchorSpot === 'number' &&
    Number.isFinite(anchorSpot) &&
    anchorSpot > 0
  ) {
    const rawAnchorTime =
      details.lastExchangeQuoteAtMs && details.lastExchangeQuoteAtMs > 0
        ? details.lastExchangeQuoteAtMs
        : fallbackAnchorTimeMs ?? nowMs;
    const anchorTime = Math.min(rawAnchorTime, details.expiryMs - 1000);
    const bsAnchor = evaluateOptionWithDecay(effectiveDetails, anchorSpot, anchorTime);
    const bsDelta = bsNow.currentMarkPrice - bsAnchor.currentMarkPrice;
    const minTick = anchorPrice < 1 ? 0.0001 : 0.05;
    return {
      currentMarkPrice: Math.max(minTick, bsNow.greeks.intrinsicValue, anchorPrice + bsDelta),
      greeks: bsNow.greeks,
      isExpired: false,
      totalThetaLoss: bsNow.totalThetaLoss,
    };
  }

  return bsNow;
}

const NSE_FO_UNDERLYING_TO_SPOT_SYMBOL: Readonly<Record<string, string>> = {
  NIFTY: 'NIFTY 50',
  NIFTY50: 'NIFTY 50',
  BANKNIFTY: 'BANKNIFTY',
  NIFTYBANK: 'BANKNIFTY',
  FINNIFTY: 'FINNIFTY',
  MIDCPNIFTY: 'MIDCPNIFTY',
  NIFTYNXT50: 'NIFTY NEXT 50',
  INDIAVIX: 'INDIAVIX',
  SENSEX: 'SENSEX',
  BANKEX: 'BANKEX',
};

const KNOWN_INDIAN_OPTION_UNDERLYINGS = new Set([
  'NIFTY',
  'NIFTY50',
  'BANKNIFTY',
  'FINNIFTY',
  'MIDCPNIFTY',
  'NIFTYNXT50',
  'SENSEX',
  'BANKEX',
]);

export interface RegisteredOptionContractMeta {
  underlying: string;
  underlyingSpotSymbol?: string;
  strike: number;
  optionType: 'CALL' | 'PUT';
  expiryMs?: number | null;
  provider?: string;
}

const MAX_OPTION_CACHE_ENTRIES = 2000;
const registeredOptionContractMeta = new Map<string, RegisteredOptionContractMeta>();

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, limit = MAX_OPTION_CACHE_ENTRIES): void {
  if (map.size >= limit && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

export function recordOptionContractMeta(
  symbolOrId: string,
  meta: RegisteredOptionContractMeta,
): void {
  const raw = (symbolOrId || '').trim().toUpperCase();
  const clean = raw
    .replace(/^(?:FYERS:OPTIONS:|COINDCX:OPTIONS:|COINDCX_OPT:|DERIBIT:OPTIONS:|OPTION:|NSE:|BSE:)/i, '')
    .trim();
  if (!clean) return;
  if (raw && raw !== clean) {
    setBoundedMap(registeredOptionContractMeta, raw, meta);
  }
  setBoundedMap(registeredOptionContractMeta, clean, meta);
  if (clean.includes(':')) {
    const tail = clean.split(':').pop();
    if (tail) setBoundedMap(registeredOptionContractMeta, tail, meta);
  }
}

export function getOptionContractMeta(symbolOrId: string): RegisteredOptionContractMeta | undefined {
  const raw = (symbolOrId || '').trim().toUpperCase();
  if (!raw) return undefined;
  const exact = registeredOptionContractMeta.get(raw);
  if (exact) return exact;
  const clean = raw
    .replace(/^(?:FYERS:OPTIONS:|COINDCX:OPTIONS:|COINDCX_OPT:|DERIBIT:OPTIONS:|OPTION:|NSE:|BSE:)/i, '')
    .trim();
  return registeredOptionContractMeta.get(clean);
}

/**
 * Builds the canonical chart instrumentId for an option contract across supported option venues:
 *  - Indian NSE/BSE options -> `FYERS:OPTIONS:<sym>` (when already qualified) or `OPTION:<sym>`
 *  - Crypto options -> `COINDCX:OPTIONS:<sym>`
 */
export function buildOptionChartInstrumentId(
  symbol: string,
  provider?: string | null,
): string {
  const raw = (symbol || '').trim().toUpperCase();
  if (!raw) return '';
  const provUpper = String(provider || '').trim().toUpperCase();
  if (raw.startsWith('FYERS:OPTIONS:')) return raw;
  const clean = raw.replace(/^(?:COINDCX:OPTIONS:|COINDCX_OPT:|DERIBIT:OPTIONS:|OPTION:)/i, '');
  if (provUpper === 'NSE' || provUpper === 'FYERS' || isIndianOptionSymbol(clean, raw)) {
    return `OPTION:${clean}`;
  }
  return `COINDCX:OPTIONS:${clean}`;
}

/**
 * Authoritatively resolves which supported options provider owns an option chart tab (`FYERS` | `COINDCX`).
 */
export function resolveOptionChartProvider(
  symbol: string,
  instrumentId?: string,
): 'FYERS' | 'COINDCX' {
  const sym = (symbol || '').trim().toUpperCase();
  const id = (instrumentId || '').trim().toUpperCase();
  if (id.startsWith('FYERS:OPTIONS:') || id.startsWith('NSE_OPT:')) return 'FYERS';
  if (
    id.startsWith('COINDCX:OPTIONS:') ||
    id.startsWith('COINDCX_OPT:') ||
    id.startsWith('COINDCX:') ||
    sym.startsWith('COINDCX:OPTIONS:') ||
    sym.startsWith('COINDCX_OPT:')
  ) {
    return 'COINDCX';
  }
  if (isIndianOptionSymbol(sym, id)) return 'FYERS';
  const reg = (id ? getOptionContractMeta(id) : undefined) ?? getOptionContractMeta(sym);
  if (reg?.provider?.toUpperCase() === 'FYERS' || reg?.provider?.toUpperCase() === 'NSE') return 'FYERS';
  return 'COINDCX';
}

/**
 * Returns true when an option symbol/instrumentId belongs to CoinDCX Options.
 */
export function isCoinDcxOptionSymbol(symbol: string, instrumentId?: string): boolean {
  return resolveOptionChartProvider(symbol, instrumentId) === 'COINDCX';
}

/**
 * Shared predicate identifying any crypto or Indian NSE/BSE option contract symbol/id.
 */
export function isOptionSymbolLike(symbol: string, instrumentId?: string): boolean {
  const sym = (symbol || '').trim().toUpperCase();
  const id = (instrumentId || '').trim().toUpperCase();
  if (!sym && !id) return false;
  if (
    sym.startsWith('OPTION:') ||
    sym.startsWith('FYERS:OPTIONS:') ||
    sym.startsWith('COINDCX:OPTIONS:') ||
    sym.startsWith('COINDCX_OPT:') ||
    sym.startsWith('DERIBIT:OPTIONS:') ||
    id.startsWith('OPTION:') ||
    id.startsWith('FYERS:OPTIONS:') ||
    id.startsWith('COINDCX:OPTIONS:') ||
    id.startsWith('COINDCX_OPT:') ||
    id.startsWith('DERIBIT:OPTIONS:')
  ) {
    return true;
  }
  // Explicitly exclude CoinDCX Futures (B-PEPE_USDT, B-CRV_USDT, B-CELO_USDT) and Perpetuals (BTC-PERPETUAL)
  if (/^B-[A-Z0-9]+_(?:USDT|INR|USD|USDC)$/.test(sym) || sym.endsWith('-PERPETUAL') || sym.endsWith('-PERP')) {
    return false;
  }
  const cleanSym = sym.replace(/^(?:FYERS:OPTIONS:|COINDCX:OPTIONS:|COINDCX_OPT:|DERIBIT:OPTIONS:|OPTION:|NSE:|BSE:)/, '');
  if (registeredOptionContractMeta.has(cleanSym)) return true;
  if (
    /^[CP]-[A-Z0-9_]+-\d+(?:\.\d+)?/.test(cleanSym) ||
    /-(?:\d+(?:\.\d+)?)-(?:C|P|CE|PE)$/.test(cleanSym) ||
    /-(?:C|P|CE|PE)$/.test(cleanSym) ||
    /^OPT(?:IDX|STK)[A-Z0-9-]+(?:CE|PE)\d/.test(cleanSym)
  ) {
    return true;
  }
  return /^(?:NIFTYNXT50|NIFTY50|[A-Z0-9&.-]+?)\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|[1-9OND]\d{2})\d+(?:\.\d+)?(?:CE|PE)$/.test(
    cleanSym,
  );
}

/**
 * Returns true when an option symbol belongs to NSE/BSE (INR) rather than Deribit/CoinDCX crypto.
 */
export function isIndianOptionSymbol(symbol: string, instrumentId?: string): boolean {
  const sym = (symbol || '').trim().toUpperCase();
  const id = (instrumentId || '').trim().toUpperCase();
  if (
    id.startsWith('COINDCX:OPTIONS:') ||
    id.startsWith('COINDCX_OPT:') ||
    id.startsWith('DERIBIT:OPTIONS:') ||
    /^B-[A-Z0-9]+_(?:USDT|INR|USD|USDC)$/.test(sym) ||
    sym.endsWith('-PERPETUAL') ||
    sym.endsWith('-PERP')
  ) {
    return false;
  }
  if (id.startsWith('FYERS:OPTIONS:')) return true;
  const reg = getOptionContractMeta(sym) ?? getOptionContractMeta(id);
  if (reg?.provider === 'FYERS' || reg?.provider === 'NSE') return true;
  if (sym.startsWith('NSE:') || sym.startsWith('BSE:') || sym.startsWith('OPTIDX') || sym.startsWith('OPTSTK')) {
    return true;
  }
  if (/-(?:CE|PE)$/.test(sym)) return true;
  const bare = sym.replace(/^(?:COINDCX:OPTIONS:|COINDCX_OPT:|DERIBIT:OPTIONS:|OPTION:|NSE:|BSE:)/, '');
  if (/^(?:NIFTYNXT50|NIFTY50|[A-Z0-9&.-]+?)\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|[1-9OND]\d{2})\d+(?:\.\d+)?(?:CE|PE)$/.test(bare)) {
    return true;
  }
  return Array.from(KNOWN_INDIAN_OPTION_UNDERLYINGS).some((u) => bare.startsWith(u));
}

function decodeFyersExpiryMs(expToken: string): number | null {
  const t = (expToken || '').trim().toUpperCase();
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const monMatch = t.match(/^(\d{2})([A-Z]{3})$/);
  if (monMatch) {
    const fullYear = 2000 + parseInt(monMatch[1], 10);
    const monIdx = months.indexOf(monMatch[2]);
    if (monIdx >= 0) {
      // Approximate monthly expiry toward last week (25th at 15:30 IST = 10:00 UTC)
      return Date.UTC(fullYear, monIdx, 25, 10, 0, 0);
    }
  }
  // FYERS weekly token: YY + M(1..9|O|N|D) + DD e.g. 26D01 = 01 Dec 2026
  const wkMatch = t.match(/^(\d{2})([1-9OND])(\d{2})$/);
  if (wkMatch) {
    const fullYear = 2000 + parseInt(wkMatch[1], 10);
    const mChar = wkMatch[2];
    const monNum = mChar === 'O' ? 10 : mChar === 'N' ? 11 : mChar === 'D' ? 12 : parseInt(mChar, 10);
    const day = parseInt(wkMatch[3], 10);
    if (monNum >= 1 && monNum <= 12 && day >= 1 && day <= 31) {
      return Date.UTC(fullYear, monNum - 1, day, 10, 0, 0);
    }
  }
  return null;
}

/**
 * Parses an option symbol (e.g., 'BTC-23NOV26-61000-C', 'OPTIDXNIFTY01-12-2026CE25700.00', or 'NSE:NIFTY26D0125700CE')
 * into structured components for Black-Scholes pricing and underlying lookup.
 */
export function parseOptionContract(symbol: string): {
  underlying: string;
  underlyingLookupSymbol: string;
  strike: number;
  optionType: 'CALL' | 'PUT';
  expiryMs: number;
} {
  const registered = getOptionContractMeta(symbol);
  const clean = symbol
    .replace(/^(?:FYERS:OPTIONS:|COINDCX:OPTIONS:|COINDCX_OPT:|DERIBIT:OPTIONS:|OPTION:|NSE:|BSE:)/i, '')
    .trim()
    .toUpperCase();
  if (registered) {
    const und = registered.underlying.toUpperCase();
    return {
      underlying: und,
      underlyingLookupSymbol:
        registered.underlyingSpotSymbol || NSE_FO_UNDERLYING_TO_SPOT_SYMBOL[und] || und,
      strike: registered.strike,
      optionType: registered.optionType,
      expiryMs:
        registered.expiryMs && registered.expiryMs > 0
          ? registered.expiryMs
          : Date.now() + 7 * 86400000,
    };
  }
  const parts = clean.split('-');

  let optionType: 'CALL' | 'PUT' = 'CALL';
  let underlying = 'BTC';
  let strike = 60000;
  let expiryMs = Date.now() + 7 * 86400000;

  // Case 0: NSE India Option Chain contract (e.g. OPTIDXNIFTY01-12-2026CE25700.00)
  const nseOptMatch = clean.match(/^OPT(?:IDX|STK)([A-Z0-9&]+?)(\d{2}-\d{2}-\d{4})(CE|PE)(\d+(?:\.\d+)?)$/);
  if (nseOptMatch) {
    underlying = normalizeOptionUnderlyingKey(nseOptMatch[1]) || nseOptMatch[1];
    const [dd, mm, yyyy] = nseOptMatch[2].split('-').map((n) => parseInt(n, 10));
    expiryMs = Date.UTC(yyyy, mm - 1, dd, 10, 0, 0);
    optionType = nseOptMatch[3] === 'PE' ? 'PUT' : 'CALL';
    const parsedStrike = parseFloat(nseOptMatch[4]);
    if (!isNaN(parsedStrike) && parsedStrike > 0) {
      strike = parsedStrike;
    }
  }
  // Case 1: Hyphenated crypto option format (e.g. C-BTC-90000-281126)
  else if ((parts[0] === 'C' || parts[0] === 'P') && parts.length >= 4) {
    optionType = parts[0] === 'P' ? 'PUT' : 'CALL';
    underlying = parts[1];
    const parsedStrike = parseFloat(parts[2]);
    if (!isNaN(parsedStrike) && parsedStrike > 0) {
      strike = parsedStrike;
    }
    const expStr = parts[3];
    if (/^\d{6}$/.test(expStr)) {
      const day = parseInt(expStr.slice(0, 2), 10);
      const mon = parseInt(expStr.slice(2, 4), 10);
      const yr = 2000 + parseInt(expStr.slice(4, 6), 10);
      if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) {
        expiryMs = new Date(Date.UTC(yr, mon - 1, day, 12, 0, 0)).getTime();
      }
    } else {
      const match = expStr.match(/^(\d{1,2})([A-Z]{3})(\d{2,4})$/);
      if (match) {
        const day = parseInt(match[1], 10);
        const monStr = match[2];
        const yr = parseInt(match[3], 10);
        const fullYear = yr < 100 ? 2000 + yr : yr;
        const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
        const monIdx = months.indexOf(monStr);
        if (monIdx >= 0) {
          expiryMs = new Date(Date.UTC(fullYear, monIdx, day, 8, 0, 0)).getTime();
        }
      }
    }
  }
  // Case 2: Deribit / standard hyphenated format (e.g. BTC-28NOV26-90000-C or XAUT-OPT-3520-P)
  else if (parts.length >= 3) {
    underlying = parts[0];
    const lastPart = parts[parts.length - 1];
    if (lastPart === 'P' || lastPart === 'PUT' || lastPart.endsWith('PE')) {
      optionType = 'PUT';
    } else if (lastPart === 'C' || lastPart === 'CALL' || lastPart.endsWith('CE')) {
      optionType = 'CALL';
    } else {
      optionType = clean.includes('-P') ? 'PUT' : 'CALL';
    }

    const strikeCandidate = parseFloat(parts.length >= 4 ? parts[2] : parts[1]);
    if (!isNaN(strikeCandidate) && strikeCandidate > 0) {
      strike = strikeCandidate;
    }

    const expStr = parts[1];
    const match = expStr.match(/^(\d{1,2})([A-Z]{3})(\d{2,4})$/);
    if (match) {
      const day = parseInt(match[1], 10);
      const monStr = match[2];
      const yr = parseInt(match[3], 10);
      const fullYear = yr < 100 ? 2000 + yr : yr;
      const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
      const monIdx = months.indexOf(monStr);
      if (monIdx >= 0) {
        expiryMs = new Date(Date.UTC(fullYear, monIdx, day, 8, 0, 0)).getTime();
      }
    }
  }
  // Case 3: Compact Indian / FYERS format (e.g. NIFTY26D0125700CE or BANKNIFTY26DEC69400CE)
  else {
    const isPut = clean.endsWith('PE') || clean.endsWith('-P') || clean.endsWith('P');
    optionType = isPut ? 'PUT' : 'CALL';
    const match = clean.match(
      /^(NIFTYNXT50|NIFTY50|[A-Z&.-]+?)(\d{2}(?:[A-Z]{3}|[1-9OND]\d{2}))(\d+(?:\.\d+)?)(CE|PE|C|P)$/,
    );
    if (match) {
      underlying = match[1];
      const decodedExp = decodeFyersExpiryMs(match[2]);
      if (decodedExp) expiryMs = decodedExp;
      const parsedStrike = parseFloat(match[3]);
      if (!isNaN(parsedStrike) && parsedStrike > 0) {
        strike = parsedStrike;
      }
    }
  }

  let underlyingLookupSymbol = underlying;
  if (['BTC', 'ETH', 'SOL', 'XRP', 'AVAX', 'BNB', 'DOGE', 'ADA'].includes(underlying)) {
    underlyingLookupSymbol = `${underlying}USDT`;
  } else if (underlying === 'XAUT' || underlying === 'XAU') {
    underlyingLookupSymbol = 'XAUUSDT';
  } else if (NSE_FO_UNDERLYING_TO_SPOT_SYMBOL[underlying]) {
    underlyingLookupSymbol = NSE_FO_UNDERLYING_TO_SPOT_SYMBOL[underlying];
  }

  return {
    underlying,
    underlyingLookupSymbol,
    strike,
    optionType,
    expiryMs,
  };
}

export interface PaperOptionDisplayMeta {
  isOption: boolean;
  underlying: string;
  strike: number | null;
  optionType: 'CALL' | 'PUT' | null;
  optionTag: 'CE' | 'PE' | null;
  expiryMs: number | null;
  expiryDateLabel: string | null;
}

/**
 * Formats an option expiry timestamp into a compact readable date (e.g. '01 Dec 2026').
 */
export function formatPaperExpiryDate(expiryMs?: number | null): string | null {
  if (!expiryMs || !Number.isFinite(expiryMs) || expiryMs <= 0) return null;
  try {
    return new Date(expiryMs).toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return null;
  }
}

/**
 * Formats a trade execution/entry timestamp with both Date and Time (e.g. '27 Nov, 13:24:04').
 */
export function formatPaperTradeDateTime(tsMs?: number | null): string {
  if (!tsMs || !Number.isFinite(tsMs) || tsMs <= 0) return '--';
  try {
    return new Date(tsMs).toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '--';
  }
}

/**
 * Extracts structured option display fields (underlying, strike, CE/PE tag, expiry date)
 * from structured optionDetails or symbol fallback so UI panels always render full option context.
 */
export function extractPaperOptionDisplay(
  symbol: string,
  optionDetails?: OptionContractDetails | null
): PaperOptionDisplayMeta {
  if (optionDetails) {
    const underlying =
      normalizeOptionUnderlyingKey(optionDetails.underlyingSymbol || optionDetails.contractSymbol || symbol) ||
      symbol;
    return {
      isOption: true,
      underlying,
      strike: Number.isFinite(optionDetails.strike) ? optionDetails.strike : null,
      optionType: optionDetails.optionType,
      optionTag: optionDetails.optionType === 'PUT' ? 'PE' : 'CE',
      expiryMs: optionDetails.expiryMs ?? null,
      expiryDateLabel: formatPaperExpiryDate(optionDetails.expiryMs),
    };
  }

  const trimmed = (symbol || '').trim();
  const cleanUpper = trimmed.toUpperCase();
  const displayMatch = cleanUpper.match(/^([A-Z0-9]+)\s+(\d+(?:\.\d+)?)\s+(CE|PE|CALL|PUT|C|P)$/);
  if (displayMatch) {
    const isPut = displayMatch[3] === 'PE' || displayMatch[3] === 'PUT' || displayMatch[3] === 'P';
    return {
      isOption: true,
      underlying: normalizeOptionUnderlyingKey(displayMatch[1]) || displayMatch[1],
      strike: parseFloat(displayMatch[2]),
      optionType: isPut ? 'PUT' : 'CALL',
      optionTag: isPut ? 'PE' : 'CE',
      expiryMs: null,
      expiryDateLabel: null,
    };
  }

  const nseOptMatch = cleanUpper.match(/^OPT(?:IDX|STK)([A-Z]+)(\d{2}-\d{2}-\d{4})(CE|PE)(\d+(?:\.\d+)?)$/);
  if (nseOptMatch) {
    const isPut = nseOptMatch[3] === 'PE';
    const [dd, mm, yyyy] = nseOptMatch[2].split('-').map((n) => parseInt(n, 10));
    const expMs = Date.UTC(yyyy, mm - 1, dd, 10, 0, 0);
    return {
      isOption: true,
      underlying: normalizeOptionUnderlyingKey(nseOptMatch[1]) || nseOptMatch[1],
      strike: parseFloat(nseOptMatch[4]),
      optionType: isPut ? 'PUT' : 'CALL',
      optionTag: isPut ? 'PE' : 'CE',
      expiryMs: expMs,
      expiryDateLabel: formatPaperExpiryDate(expMs),
    };
  }

  const looksLikeOption = isOptionSymbolLike(cleanUpper);
  if (looksLikeOption) {
    const parsed = parseOptionContract(cleanUpper);
    return {
      isOption: true,
      underlying: parsed.underlying,
      strike: parsed.strike,
      optionType: parsed.optionType,
      optionTag: parsed.optionType === 'PUT' ? 'PE' : 'CE',
      expiryMs: parsed.expiryMs,
      expiryDateLabel: formatPaperExpiryDate(parsed.expiryMs),
    };
  }

  return {
    isOption: false,
    underlying: trimmed,
    strike: null,
    optionType: null,
    optionTag: null,
    expiryMs: null,
    expiryDateLabel: null,
  };
}

const optionStrikeMetaCache = new Map<string, { iv: number; ltp?: number; updatedAtMs: number }>();

function getCanonicalOptionStrikeKey(symbol: string): string | null {
  const clean = (symbol || '').replace(/^(?:FYERS:OPTIONS:|OPTION:|NSE:|BSE:)/i, '').trim().toUpperCase();
  if (!clean || !isOptionSymbolLike(clean)) return null;
  const parsed = parseOptionContract(clean);
  if (!parsed.underlying || !Number.isFinite(parsed.strike) || parsed.strike <= 0) return null;
  const und = normalizeOptionUnderlyingKey(parsed.underlying) || parsed.underlying;
  const d = new Date(parsed.expiryMs);
  const datePart = Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : 'ANY';
  return `SPEC:${und}:${datePart}:${Math.round(parsed.strike * 100)}:${parsed.optionType}`;
}

export function recordOptionStrikeMeta(symbol: string, iv: number, ltp?: number): void {
  const clean = symbol.replace(/^(?:FYERS:OPTIONS:|OPTION:|NSE:|BSE:)/i, '').trim().toUpperCase();
  const payload = { iv, ltp, updatedAtMs: Date.now() };
  setBoundedMap(optionStrikeMetaCache, clean, payload);
  const specKey = getCanonicalOptionStrikeKey(clean);
  if (specKey) {
    setBoundedMap(optionStrikeMetaCache, specKey, payload);
  }
}

export function getOptionStrikeMeta(symbol: string): { iv: number; ltp?: number; updatedAtMs: number } | undefined {
  const clean = symbol.replace(/^(?:FYERS:OPTIONS:|OPTION:|NSE:|BSE:)/i, '').trim().toUpperCase();
  const direct = optionStrikeMetaCache.get(clean);
  if (direct) return direct;
  const specKey = getCanonicalOptionStrikeKey(clean);
  return specKey ? optionStrikeMetaCache.get(specKey) : undefined;
}

export function getOptionStrikeIv(symbol: string): number | undefined {
  return getOptionStrikeMeta(symbol)?.iv;
}

/**
 * Matches a Paper Position, Order, or Trade History record to the active chart
 * across direct instrumentId/symbol matches AND cross-format Option contract specs.
 */
export function doesPaperTradeMatchChart(
  item: {
    symbol: string;
    instrumentId?: string;
    optionDetails?: OptionContractDetails | null;
  },
  chartSymbol: string,
  chartInstrumentId?: string,
): boolean {
  const curSym = (chartSymbol || '').trim().toUpperCase();
  const curInst = (chartInstrumentId || curSym).trim().toUpperCase();
  const itemInst = (item.instrumentId || '').trim().toUpperCase();
  const itemSym = (item.symbol || '').trim().toUpperCase();

  if (itemInst && curInst && itemInst === curInst) {
    return true;
  }
  if (itemSym && curSym && itemSym === curSym) {
    return true;
  }

  // Match option trade records onto their corresponding Option Strike chart across NSE/FYERS symbol formats
  if (isOptionSymbolLike(curSym, curInst)) {
    const itemMeta = extractPaperOptionDisplay(item.symbol, item.optionDetails);
    if (!itemMeta.isOption || itemMeta.strike === null || !itemMeta.optionType) {
      return false;
    }
    const chartParsed = parseOptionContract(curSym);
    const chartUnd = normalizeOptionUnderlyingKey(chartParsed.underlying) || chartParsed.underlying;
    const itemUnd = normalizeOptionUnderlyingKey(itemMeta.underlying) || itemMeta.underlying;
    if (
      chartUnd !== itemUnd ||
      Math.round(chartParsed.strike * 100) !== Math.round(itemMeta.strike * 100) ||
      chartParsed.optionType !== itemMeta.optionType
    ) {
      return false;
    }
    if (itemMeta.expiryMs && chartParsed.expiryMs) {
      const itemDay = new Date(itemMeta.expiryMs).toISOString().slice(0, 10);
      const chartDay = new Date(chartParsed.expiryMs).toISOString().slice(0, 10);
      if (itemDay !== chartDay) {
        return false;
      }
    }
    return true;
  }

  return false;
}

/**
 * Generate high-fidelity intraday candlestick series for newly opened option strikes.
 * When underlying candles are provided, prices are derived directly via analytical Black-Scholes.
 * When synthetic fallback is needed, candles are generated backwards from base price using a
 * mean-reverting stochastic diffusion (Ornstein-Uhlenbeck) scaled with sqrt(dt) volatility,
 * guaranteeing zero final-candle cliff drops and natural candlestick anatomy.
 */
export function generateOptionCandles(params: {
  symbol: string;
  timeframe: string;
  limit?: number;
  basePrice?: number;
  underlyingCandles?: Array<{
    openTimeMs: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }>;
  iv?: number;
  riskFreeRate?: number;
  /** Optional explicit contract overrides (avoids string-splitting bugs on hyphenated underlyings or numeric NSE expiries) */
  strikeOverride?: number;
  optionTypeOverride?: 'CALL' | 'PUT';
  expiryMsOverride?: number;
  /** Skip anchoring last historical bar to live basePrice when backfilling older chunks */
  skipLiveAnchor?: boolean;
}): Array<{
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: 'OPTIONS';
  timeframe: any;
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  volumeAvailable: boolean;
  isComplete: boolean;
  source: string;
}> {
  const parsedRaw = parseOptionContract(params.symbol);
  const parsed = {
    ...parsedRaw,
    strike:
      typeof params.strikeOverride === 'number' && Number.isFinite(params.strikeOverride) && params.strikeOverride > 0
        ? params.strikeOverride
        : parsedRaw.strike,
    optionType: params.optionTypeOverride ?? parsedRaw.optionType,
    expiryMs:
      typeof params.expiryMsOverride === 'number' && Number.isFinite(params.expiryMsOverride) && params.expiryMsOverride > 0
        ? params.expiryMsOverride
        : parsedRaw.expiryMs,
  };
  const count = Math.min(params.limit ?? 120, 350);
  const tfMs: Record<string, number> = {
    '1s': 1000,
    '5s': 5000,
    '15s': 15000,
    '30s': 30000,
    '1m': 60000,
    '3m': 180000,
    '5m': 300000,
    '15m': 900000,
    '30m': 1800000,
    '1h': 3600000,
    '2h': 7200000,
    '4h': 14400000,
    '8h': 28800000,
    '12h': 43200000,
    '1D': 86400000,
    '1W': 604800000,
    '1M': 2592000000,
    '12M': 31536000000,
  };
  const interval = tfMs[params.timeframe] || 60000;
  const cachedMeta = getOptionStrikeMeta(params.symbol);
  const defaultIv = isIndianOptionSymbol(params.symbol) ? 16 : 50;
  const effectiveIv = params.iv ?? cachedMeta?.iv ?? defaultIv;
  const ivDecimal = effectiveIv / 100;
  const effectiveBasePrice = params.basePrice ?? cachedMeta?.ltp;
  const r = params.riskFreeRate ?? 0.045;
  const isCall = parsed.optionType === 'CALL';

  // Strategy A: Analytical Black-Scholes derivation from real underlying candles
  if (params.underlyingCandles && params.underlyingCandles.length > 0) {
    const rawCandles = params.underlyingCandles.slice(-count);
    const mappedBars = rawCandles.map((uc, idx) => {
      const isLast = idx === rawCandles.length - 1;
      const tauYears = Math.max(0.0001, (parsed.expiryMs - uc.openTimeMs) / (365.25 * 86400000));

      const bsOpen = calculateBlackScholes(uc.open, parsed.strike, tauYears, ivDecimal, r, parsed.optionType).price;
      const bsClose = calculateBlackScholes(uc.close, parsed.strike, tauYears, ivDecimal, r, parsed.optionType).price;

      const spotForHigh = isCall ? uc.high : uc.low;
      const spotForLow = isCall ? uc.low : uc.high;
      const bsHigh = calculateBlackScholes(spotForHigh, parsed.strike, tauYears, ivDecimal, r, parsed.optionType).price;
      const bsLow = calculateBlackScholes(spotForLow, parsed.strike, tauYears, ivDecimal, r, parsed.optionType).price;

      const refPrice = effectiveBasePrice && effectiveBasePrice > 0 ? effectiveBasePrice : parsed.strike;
      const optDec = refPrice < 1 ? 4 : 2;
      const minPx = refPrice < 1 ? 0.0001 : 0.01;
      const open = Number(Math.max(minPx, bsOpen).toFixed(optDec));
      const close = Number(Math.max(minPx, bsClose).toFixed(optDec));
      const high = Number(Math.max(open, close, bsHigh).toFixed(optDec));
      const low = Number(Math.min(open, close, Math.max(minPx, bsLow)).toFixed(optDec));
      const volume = Math.max(1, Math.round(uc.volume * 0.05 + 10));

      return {
        instrumentId: `OPTION:${params.symbol}`,
        symbol: params.symbol,
        provider: 'OPTIONS',
        productType: 'OPTIONS' as const,
        timeframe: params.timeframe as any,
        openTimeMs: uc.openTimeMs,
        open,
        high,
        low,
        close,
        volume,
        volumeAvailable: true,
        isComplete: !isLast,
        source: 'BLACK_SCHOLES_UNDERLYING_DERIVED',
      };
    });

    if (!params.skipLiveAnchor && effectiveBasePrice && effectiveBasePrice > 0 && mappedBars.length > 0) {
      const optDec = effectiveBasePrice < 1 ? 4 : 2;
      const minPx = effectiveBasePrice < 1 ? 0.0001 : 0.01;
      const lastRaw = mappedBars[mappedBars.length - 1];
      const rawBase = lastRaw && lastRaw.close > 0 ? lastRaw.close : 1;
      const scale = effectiveBasePrice / rawBase;

      // Scale all mapped bars smoothly so historical chart has no artificial cliff/drop to 0
      for (const bar of mappedBars) {
        bar.open = Number(Math.max(minPx, bar.open * scale).toFixed(optDec));
        bar.high = Number(Math.max(minPx, bar.high * scale).toFixed(optDec));
        bar.low = Number(Math.max(minPx, bar.low * scale).toFixed(optDec));
        bar.close = Number(Math.max(minPx, bar.close * scale).toFixed(optDec));
        if (bar.high < Math.max(bar.open, bar.close)) bar.high = Math.max(bar.open, bar.close);
        if (bar.low > Math.min(bar.open, bar.close)) bar.low = Math.min(bar.open, bar.close);
      }
      const last = mappedBars[mappedBars.length - 1];
      if (last) {
        last.close = Number(effectiveBasePrice.toFixed(optDec));
        last.high = Number(Math.max(last.high, last.close).toFixed(optDec));
        last.low = Number(Math.min(last.low, last.close).toFixed(optDec));
      }
    }
    return mappedBars;
  }

  // Strategy B: Continuous deterministic spot wave + Black-Scholes pricing
  // Guarantees all timeframes (1m, 5m, 15m, 30m, 1h, 2h, 4h, 1D) align 100% with the exact same price at any timestamp t
  const refPriceB = effectiveBasePrice && effectiveBasePrice > 0 ? effectiveBasePrice : parsed.strike;
  const optDecB = refPriceB < 1 ? 4 : 2;
  const minPxB = refPriceB < 1 ? 0.0001 : 0.01;
  let baseSpot = parsed.strike > 0 ? parsed.strike : 2700;
  if (effectiveBasePrice && effectiveBasePrice > 0) {
    baseSpot = isCall ? (parsed.strike + effectiveBasePrice * 0.9) : Math.max(1e-6, parsed.strike - effectiveBasePrice * 0.9);
  }

  // Deterministic seed based on symbol
  let symHash = 0;
  for (let c = 0; c < params.symbol.length; c++) {
    symHash = (symHash * 31 + params.symbol.charCodeAt(c)) | 0;
  }
  const phase1 = (Math.abs(symHash % 100) / 100) * Math.PI * 2;
  const phase2 = (Math.abs((symHash >> 3) % 100) / 100) * Math.PI * 2;

  const getDeterministicSpot = (tMs: number): number => {
    // 7-day major swing + 1.5-day minor swing + 6-hour cycle
    const w1 = (tMs / (86400000 * 7)) * Math.PI * 2 + phase1;
    const w2 = (tMs / (86400000 * 1.5)) * Math.PI * 2 + phase2;
    const w3 = (tMs / (3600000 * 6)) * Math.PI * 2;
    const wave = 0.045 * Math.sin(w1) + 0.02 * Math.cos(w2) + 0.008 * Math.sin(w3);
    return Math.max(1e-6, baseSpot * (1 + wave));
  };

  const now = Math.floor(Date.now() / interval) * interval;

  const generatedBars: Array<{
    instrumentId: string;
    symbol: string;
    provider: string;
    productType: 'OPTIONS';
    timeframe: any;
    openTimeMs: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    volumeAvailable: boolean;
    isComplete: boolean;
    source: string;
  }> = [];

  for (let i = count - 1; i >= 0; i--) {
    const openTimeMs = now - i * interval;
    const closeTimeMs = openTimeMs + interval;
    const isLast = i === 0;

    const spotOpen = getDeterministicSpot(openTimeMs);
    const spotClose = getDeterministicSpot(closeTimeMs);
    const spotMid1 = getDeterministicSpot(openTimeMs + interval * 0.33);
    const spotMid2 = getDeterministicSpot(openTimeMs + interval * 0.66);

    const sHigh = Math.max(spotOpen, spotClose, spotMid1, spotMid2) * 1.002;
    const sLow = Math.min(spotOpen, spotClose, spotMid1, spotMid2) * 0.998;

    const tauOpen = Math.max(0.0001, (Math.max(parsed.expiryMs, openTimeMs + 86400000) - openTimeMs) / (365.25 * 86400000));
    const tauClose = Math.max(0.0001, (Math.max(parsed.expiryMs, closeTimeMs + 86400000) - closeTimeMs) / (365.25 * 86400000));

    const bsOpen = calculateBlackScholes(spotOpen, parsed.strike, tauOpen, ivDecimal, r, parsed.optionType).price;
    const bsClose = calculateBlackScholes(spotClose, parsed.strike, tauClose, ivDecimal, r, parsed.optionType).price;
    const bsHigh = calculateBlackScholes(isCall ? sHigh : sLow, parsed.strike, tauClose, ivDecimal, r, parsed.optionType).price;
    const bsLow = calculateBlackScholes(isCall ? sLow : sHigh, parsed.strike, tauClose, ivDecimal, r, parsed.optionType).price;

    const open = Number(Math.max(minPxB, bsOpen).toFixed(optDecB));
    const close = Number(Math.max(minPxB, bsClose).toFixed(optDecB));
    const high = Number(Math.max(open, close, bsHigh).toFixed(optDecB));
    const low = Number(Math.min(open, close, Math.max(minPxB, bsLow)).toFixed(optDecB));
    const volume = Math.round(15 + Math.abs(spotClose - spotOpen) * 10);

    generatedBars.push({
      instrumentId: `OPTION:${params.symbol}`,
      symbol: params.symbol,
      provider: 'OPTIONS',
      productType: 'OPTIONS' as const,
      timeframe: params.timeframe as any,
      openTimeMs,
      open,
      high,
      low,
      close,
      volume,
      volumeAvailable: true,
      isComplete: !isLast,
      source: 'OPTION_PRICING_ENGINE_CONTINUOUS',
    });
  }

  if (effectiveBasePrice && effectiveBasePrice > 0 && generatedBars.length > 0) {
    const lastBar = generatedBars[generatedBars.length - 1];
    const p = Number(effectiveBasePrice.toFixed(optDecB));
    if (lastBar && lastBar.close > 0) {
      const scale = p / lastBar.close;
      for (let j = 0; j < generatedBars.length; j++) {
        const b = generatedBars[j];
        b.open = Number(Math.max(minPxB, b.open * scale).toFixed(optDecB));
        b.close = Number(Math.max(minPxB, b.close * scale).toFixed(optDecB));
        b.high = Number(Math.max(b.open, b.close, b.high * scale).toFixed(optDecB));
        b.low = Number(Math.min(b.open, b.close, Math.max(minPxB, b.low * scale)).toFixed(optDecB));
      }
    }
    if (lastBar) {
      lastBar.close = p;
      lastBar.high = Number(Math.max(lastBar.high, p).toFixed(optDecB));
      lastBar.low = Number(Math.min(lastBar.low, p).toFixed(optDecB));
    }
  }

  return generatedBars;
}
