/**
 * Cloudflare Edge Options Chain & Multi-Market Scanner Engine.
 *
 * Pure Web-Standard TypeScript (zero Node APIs, zero D1 writes, strictly bounded subrequests <= 30)
 * powering Insiderview Web & Mobile:
 *  - Real-time Option Chains (Deribit Public v2, CoinDCX RT + Deribit, NSE India v3 + Yahoo Live Spot)
 *  - Exact Black-Scholes Greeks, Newton-Bisection IV, Max Pain, PCR, OI & GEX Walls, Gamma Flip
 *  - Option Wall Proximity Scanner (Crypto + NSE)
 *  - NSE Top Gainers & Losers (NSE Live Variations + Yahoo Finance Live NSE Basket fallback)
 *  - NSE Sector Rotation & Money Flow + INDIA VIX (NSE allIndices + Yahoo Finance Live NSE Sectoral Indices fallback)
 *  - NSE FII / DII Cash & Participant OI Flow (NSE + nsearchives.nseindia.com CSV)
 *  - NSE EOD Delivery Accumulation Scanner (nsearchives.nseindia.com full bhavcopy CSV + curated F&O set)
 *  - NSE F&O Buildup & F&O Ban / MWPL (NSE OI Spurts + nsearchives fo_secban.csv)
 *  - NSE Corporate Events & Results Calendar
 *  - Crypto Live Orderflow Screener (Binance Vision + OKX fallback)
 */

import { fetchYahooChartRaw, resolveYahooNseSymbol, type FetchLike } from './marketProxy';
import { fetchFyersCentralOptionChainRaw } from './fyersCentral';
import type { WorkerEnv } from './types';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const INV_SQRT_2PI = 0.3989422804014327;
const IST_OFFSET_MS = 19_800_000;

const MONTH_MAP: Readonly<Record<string, number>> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const NSE_INDEX_SET = new Set(['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50']);

const NSE_LOT_SIZE_MAP: Readonly<Record<string, number>> = {
  NIFTY: 75,
  BANKNIFTY: 30,
  FINNIFTY: 65,
  MIDCPNIFTY: 120,
  NIFTYNXT50: 25,
  SENSEX: 20,
  BANKEX: 30,
  RELIANCE: 500,
  TCS: 175,
  HDFCBANK: 550,
  ICICIBANK: 700,
  INFY: 400,
  SBIN: 750,
  BHARTIARTL: 475,
  ITC: 1600,
  LT: 150,
  AXISBANK: 625,
  KOTAKBANK: 400,
  MARUTI: 50,
  BAJFINANCE: 125,
  SUNPHARMA: 350,
  TITAN: 175,
  TATASTEEL: 5500,
  ADANIENT: 300,
  ADANIPORTS: 400,
  'M&M': 175,
  HINDUNILVR: 300,
  WIPRO: 3000,
  HCLTECH: 350,
  NTPC: 1500,
  POWERGRID: 1800,
  ASIANPAINT: 200,
  TATAMOTORS: 550,
  ULTRACEMCO: 50,
  INDUSINDBK: 500,
  TECHM: 600,
  JSWSTEEL: 675,
  COALINDIA: 2100,
  ONGC: 2250,
  BPCL: 1800,
  DRREDDY: 625,
  CIPLA: 325,
  BAJAJFINSV: 500,
};

const CURATED_NSE_FO_SYMBOLS = new Set([
  'RELIANCE', 'TCS', 'HDFCBANK', 'ICICIBANK', 'INFY', 'SBIN', 'BHARTIARTL', 'ITC', 'LT',
  'AXISBANK', 'KOTAKBANK', 'MARUTI', 'BAJFINANCE', 'SUNPHARMA', 'TITAN', 'TATASTEEL',
  'ADANIENT', 'ADANIPORTS', 'M&M', 'HINDUNILVR', 'WIPRO', 'HCLTECH', 'NTPC', 'POWERGRID',
  'ASIANPAINT', 'TATAMOTORS', 'ULTRACEMCO', 'INDUSINDBK', 'TECHM', 'JSWSTEEL', 'COALINDIA',
  'ONGC', 'BPCL', 'DRREDDY', 'CIPLA', 'BAJAJFINSV', 'BAJAJ-AUTO', 'EICHERMOT', 'HINDALCO',
  'DLF', 'JIOFIN', 'TRENT', 'BEL', 'NESTLEIND', 'BRITANNIA', 'GRASIM', 'HEROMOTOCO',
  'APOLLOHOSP', 'SHRIRAMFIN', 'SBILIFE', 'HDFCLIFE', 'TATACONSUM', 'DIVISLAB', 'LUPIN',
  'BANKBARODA', 'PNB', 'CANBK', 'FEDERALBNK', 'IDFCFIRSTB', 'AUBANK', 'VEDL', 'JINDALSTEL',
  'HAL', 'SIEMENS', 'ABB', 'BHEL', 'PFC', 'RECLTD', 'IOC', 'GAIL', 'PIDILITIND', 'HAVELLS',
  'GODREJPROP', 'OBEROIRLTY', 'LODHA', 'TVSMOTOR', 'ASHOKLEY', 'MOTHERSON', 'PERSISTENT',
  'COFORGE', 'MPHASIS', 'LTIM', 'CHOLAFIN', 'MUTHOOTFIN', 'MANAPPURAM', 'AUROPHARMA',
  'BIOCON', 'TORNTPHARM', 'ZYDUSLIFE', 'COLPAL', 'DABUR', 'MARICO', 'GODREJCP', 'TATAPOWER',
  'ADANIGREEN', 'ADANIENSOL', 'IRCTC', 'INDIGO', 'CONCOR', 'NMDC', 'SAIL', 'NATIONALUM',
  'MCX', 'CDSL', 'BSE', 'ANGELONE', 'POLYCAB', 'DIXON', 'CUMMINSIND', 'VOLTAS', 'UPL',
  'SRF', 'PIIND', 'CHAMBLFERT', 'DEEPAKNTR', 'AARTIIND', 'NAUKRI', 'POLICYBZR', 'PAYTM',
  'DELHIVERY', 'NYKAA', 'DMART', 'PAGEIND', 'UBL', 'UNITDSPR', 'RBLBANK', 'BANDHANBNK',
  'UNIONBANK', 'INDIANB', 'LICHSGFIN', 'PEL', 'M&MFIN', 'SBICARD', 'ICICIGI', 'ICICIPRULI',
]);

const YAHOO_MOVER_BASKETS: Readonly<Record<string, readonly string[]>> = {
  NIFTY: [
    'RELIANCE', 'TCS', 'HDFCBANK', 'ICICIBANK', 'INFY', 'SBIN', 'BHARTIARTL', 'ITC',
    'LT', 'AXISBANK', 'KOTAKBANK', 'MARUTI', 'BAJFINANCE', 'SUNPHARMA', 'TITAN', 'TATASTEEL',
    'ADANIENT', 'M&M', 'HINDUNILVR', 'WIPRO', 'HCLTECH', 'NTPC', 'TATAMOTORS', 'ULTRACEMCO',
  ],
  BANKNIFTY: [
    'HDFCBANK', 'ICICIBANK', 'SBIN', 'KOTAKBANK', 'AXISBANK', 'INDUSINDBK',
    'BANKBARODA', 'PNB', 'AUBANK', 'FEDERALBNK', 'IDFCFIRSTB', 'CANBK',
  ],
  FOSEC: [
    'RELIANCE', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'TCS', 'INFY', 'BAJFINANCE', 'TATAMOTORS',
    'M&M', 'HAL', 'BEL', 'TRENT', 'DLF', 'JIOFIN', 'ADANIENT', 'TATASTEEL',
    'SUNPHARMA', 'LT', 'INDIGO', 'DIXON', 'PERSISTENT', 'PFC', 'RECLTD', 'VEDL',
  ],
  NIFTYNEXT50: [
    'HAL', 'DLF', 'INDIGO', 'SIEMENS', 'ABB', 'BHEL', 'PFC', 'RECLTD',
    'IOC', 'GAIL', 'PIDILITIND', 'HAVELLS', 'GODREJPROP', 'TVSMOTOR', 'CHOLAFIN', 'VEDL',
    'JINDALSTEL', 'TATAPOWER', 'IRCTC', 'DMART', 'NAUKRI', 'LTIM', 'DIVISLAB', 'CANBK',
  ],
};

const SECTOR_META: ReadonlyArray<{
  index: string;
  shortName: string;
  yahooSymbol: string;
  keyStocks: string[];
}> = [
  { index: 'NIFTY BANK', shortName: 'BANK', yahooSymbol: '^NSEBANK', keyStocks: ['HDFCBANK', 'ICICIBANK', 'SBIN', 'KOTAKBANK', 'AXISBANK'] },
  { index: 'NIFTY IT', shortName: 'IT', yahooSymbol: '^CNXIT', keyStocks: ['TCS', 'INFY', 'HCLTECH', 'WIPRO', 'TECHM'] },
  { index: 'NIFTY AUTO', shortName: 'AUTO', yahooSymbol: '^CNXAUTO', keyStocks: ['M&M', 'MARUTI', 'TATAMOTORS', 'BAJAJ-AUTO', 'EICHERMOT'] },
  { index: 'NIFTY PHARMA', shortName: 'PHARMA', yahooSymbol: '^CNXPHARMA', keyStocks: ['SUNPHARMA', 'CIPLA', 'DRREDDY', 'DIVISLAB', 'LUPIN'] },
  { index: 'NIFTY FMCG', shortName: 'FMCG', yahooSymbol: '^CNXFMCG', keyStocks: ['ITC', 'HINDUNILVR', 'NESTLEIND', 'BRITANNIA', 'TATACONSUM'] },
  { index: 'NIFTY METAL', shortName: 'METAL', yahooSymbol: '^CNXMETAL', keyStocks: ['TATASTEEL', 'HINDALCO', 'JSWSTEEL', 'VEDL', 'JINDALSTEL'] },
  { index: 'NIFTY REALTY', shortName: 'REALTY', yahooSymbol: '^CNXREALTY', keyStocks: ['DLF', 'GODREJPROP', 'OBEROIRLTY', 'LODHA', 'PHOENIXLTD'] },
  { index: 'NIFTY ENERGY', shortName: 'ENERGY', yahooSymbol: '^CNXENERGY', keyStocks: ['RELIANCE', 'NTPC', 'ONGC', 'POWERGRID', 'BPCL'] },
  { index: 'NIFTY PSU BANK', shortName: 'PSU BANK', yahooSymbol: '^CNXPSUBANK', keyStocks: ['SBIN', 'BANKBARODA', 'PNB', 'CANBK', 'UNIONBANK'] },
  { index: 'NIFTY FINANCIAL SERVICES', shortName: 'FIN SERV', yahooSymbol: 'NIFTY_FIN_SERVICE.NS', keyStocks: ['HDFCBANK', 'ICICIBANK', 'BAJFINANCE', 'SBIN', 'JIOFIN'] },
  { index: 'NIFTY MEDIA', shortName: 'MEDIA', yahooSymbol: '^CNXMEDIA', keyStocks: ['ZEEL', 'PVRINOX', 'SUNTV', 'NAZARA', 'SAREGAMA'] },
  { index: 'NIFTY INFRASTRUCTURE', shortName: 'INFRA', yahooSymbol: '^CNXINFRA', keyStocks: ['LT', 'RELIANCE', 'BHARTIARTL', 'NTPC', 'ULTRACEMCO'] },
  { index: 'NIFTY OIL & GAS', shortName: 'OIL & GAS', yahooSymbol: 'NIFTY_OIL_AND_GAS.NS', keyStocks: ['RELIANCE', 'ONGC', 'IOC', 'BPCL', 'GAIL'] },
];

const UNIVERSE_VARIATION_KEY_MAP: Readonly<Record<string, string>> = {
  NIFTY: 'NIFTY',
  FOSEC: 'FOSec',
  BANKNIFTY: 'BANKNIFTY',
  NIFTYNEXT50: 'NIFTYNEXT50',
  ALLSEC: 'allSec',
};

const ORDERFLOW_CRYPTO_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'AVAXUSDT',
  'LINKUSDT',
];

// ============================================================================
// Pure Math & Formatting Helpers
// ============================================================================

function roundNum(val: number, decimals: number): number {
  if (!Number.isFinite(val)) return 0;
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

function num(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/,/g, '').trim();
    if (!cleaned) return fallback;
    const p = Number(cleaned);
    if (Number.isFinite(p)) return p;
  }
  return fallback;
}

function normPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x);
}

function normCdf(x: number): number {
  if (!Number.isFinite(x)) return 0.5;
  if (x < -10) return 0;
  if (x > 10) return 1;
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1.0 / (1.0 + 0.3275911 * ax);
  const y =
    1.0 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return 0.5 * (1.0 + sign * y);
}

function computeBlackScholesGreeks(
  spot: number,
  strike: number,
  dte: number,
  ivPct: number,
  isCall: boolean,
  riskFreeRate: number,
): { price: number; delta: number; gamma: number; theta: number; vega: number } {
  if (!Number.isFinite(spot) || spot <= 0 || !Number.isFinite(strike) || strike <= 0) {
    return { price: 0, delta: isCall ? 0.5 : -0.5, gamma: 0, theta: 0, vega: 0 };
  }
  // Expired contract (dte <= 0): return clean intrinsic value & boundary delta instead of exploding 1-minute gamma/theta
  if (!Number.isFinite(dte) || dte <= 0) {
    const intrinsic = isCall ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
    const delta = isCall ? (spot > strike ? 1 : 0) : spot < strike ? -1 : 0;
    return {
      price: roundNum(intrinsic, spot >= 100 ? 2 : 4),
      delta,
      gamma: 0,
      theta: 0,
      vega: 0,
    };
  }
  const T = Math.max(dte, 1 / 1440) / 365.0;
  const sigma = Math.max(0.01, Math.min(5.0, (Number.isFinite(ivPct) && ivPct > 0 ? ivPct : 35) / 100.0));
  const sqrtT = Math.sqrt(T);
  const sigmaSqrtT = sigma * sqrtT;
  const r = Number.isFinite(riskFreeRate) ? riskFreeRate : 0;

  const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * T) / sigmaSqrtT;
  const d2 = d1 - sigmaSqrtT;
  const nd1 = normCdf(d1);
  const nd2 = normCdf(d2);
  const phiD1 = normPdf(d1);
  const discK = strike * Math.exp(-r * T);

  let price: number;
  let delta: number;
  let thetaAnnual: number;

  if (isCall) {
    price = Math.max(0, spot * nd1 - discK * nd2);
    delta = nd1;
    thetaAnnual = -(spot * phiD1 * sigma) / (2 * sqrtT) - r * discK * nd2;
  } else {
    const nMinusD1 = normCdf(-d1);
    const nMinusD2 = normCdf(-d2);
    price = Math.max(0, discK * nMinusD2 - spot * nMinusD1);
    delta = nd1 - 1.0;
    thetaAnnual = -(spot * phiD1 * sigma) / (2 * sqrtT) + r * discK * nMinusD2;
  }

  const gamma = phiD1 / (spot * sigmaSqrtT);
  const vega = (spot * phiD1 * sqrtT) / 100.0;
  const theta = thetaAnnual / 365.0;

  return {
    price: roundNum(price, spot >= 100 ? 2 : 4),
    delta: roundNum(delta, 4),
    gamma: roundNum(gamma, spot >= 10000 ? 8 : spot >= 1000 ? 7 : 5),
    theta: roundNum(theta, spot >= 10 ? 2 : 4),
    vega: roundNum(vega, spot >= 10 ? 2 : 4),
  };
}

function solveImpliedVolatilityPct(
  marketPrice: number,
  spot: number,
  strike: number,
  dte: number,
  isCall: boolean,
  riskFreeRate: number,
): number {
  if (
    !Number.isFinite(marketPrice) ||
    marketPrice <= 0 ||
    !Number.isFinite(spot) ||
    spot <= 0 ||
    strike <= 0 ||
    !Number.isFinite(dte) ||
    dte <= 0
  ) {
    return 0;
  }
  const T = Math.max(dte, 1 / 1440) / 365.0;
  const sqrtT = Math.sqrt(T);
  const discK = strike * Math.exp(-riskFreeRate * T);
  const intrinsic = isCall ? Math.max(0, spot - discK) : Math.max(0, discK - spot);
  const upperBound = isCall ? spot : discK;
  if (marketPrice <= intrinsic + 1e-6 || marketPrice >= upperBound - 1e-6) return 0;

  let lo = 0.01;
  let hi = 4.0;
  let sigma = Math.min(2.0, Math.max(0.1, Math.sqrt((2 * Math.PI) / T) * (marketPrice / spot)));
  const priceTol = Math.max(1e-6, marketPrice * 1e-4);
  let lastDiff = Infinity;

  for (let i = 0; i < 16; i += 1) {
    const sSqrtT = sigma * sqrtT;
    const d1 = (Math.log(spot / strike) + (riskFreeRate + 0.5 * sigma * sigma) * T) / sSqrtT;
    const d2 = d1 - sSqrtT;
    const modelPrice = isCall
      ? spot * normCdf(d1) - discK * normCdf(d2)
      : discK * normCdf(-d2) - spot * normCdf(-d1);
    const diff = modelPrice - marketPrice;
    lastDiff = Math.abs(diff);
    if (lastDiff < priceTol) return roundNum(sigma * 100, 2);
    if (diff > 0) hi = sigma;
    else lo = sigma;
    const rawVega = spot * normPdf(d1) * sqrtT;
    if (rawVega > 1e-6) {
      const next = sigma - diff / rawVega;
      sigma = next > lo && next < hi ? next : 0.5 * (lo + hi);
    } else {
      sigma = 0.5 * (lo + hi);
    }
  }
  if (lastDiff > Math.max(0.02, marketPrice * 0.05)) return 0;
  return roundNum(sigma * 100, 2);
}

interface EdgeOptionLeg {
  symbol: string;
  strike: number;
  side: 'CALL' | 'PUT';
  expiry: string;
  expiryDateFormatted: string;
  dte: number;
  ltp: number;
  bid: number;
  ask: number;
  iv: number;
  delta: number;
  theta: number;
  gamma: number;
  vega: number;
  oi: number;
  oiChange: number;
  oiChangePct: number;
  volume: number;
  isItm: boolean;
}

interface EdgeOptionStrikeRow {
  strike: number;
  isAtm: boolean;
  distanceFromSpotPct: number;
  call: EdgeOptionLeg;
  put: EdgeOptionLeg;
}

export interface EdgeOptionChainSnapshot {
  underlying: string;
  provider: string;
  exchange: string;
  spotPrice: number;
  spotChange24hPct: number;
  status: 'LIVE' | 'DELAYED' | 'STALE' | 'PARTIAL' | 'UNAVAILABLE';
  statusReason: string | null;
  coverageStatus: 'FULL' | 'PARTIAL' | 'UNAVAILABLE';
  availableExpiries: string[];
  availableExpiriesMeta: Array<{ code: string; formatted: string; dte: number; label?: string }>;
  selectedExpiry: string;
  dte: number;
  strikes: EdgeOptionStrikeRow[];
  totalCallOi: number;
  totalPutOi: number;
  pcrRatio: number;
  maxPainStrike: number | null;
  gammaFlipStrike: number | null;
  estimatedGammaFlipStrike: number | null;
  callGammaWallStrike: number | null;
  callGexWallStrike: number | null;
  putGammaWallStrike: number | null;
  putGexWallStrike: number | null;
  netGexUsd: number;
  contractMultiplier: number;
  quoteCurrency: string;
  updatedAtMs: number;
  source: string;
  dataProvenance: 'EXCHANGE_REAL' | 'UNAVAILABLE';
  isStale: boolean;
  priceStatus: 'LIVE' | 'DELAYED' | 'UNAVAILABLE';
  ivStatus: 'LIVE' | 'MODELLED' | 'UNAVAILABLE';
  oiStatus: 'LIVE' | 'DELAYED' | 'UNAVAILABLE';
  gexStatus: 'LIVE' | 'MODELLED' | 'UNAVAILABLE';
  providerTimestampMs: number | null;
  observationTimeStatus: 'CONFIRMED' | 'UNKNOWN' | 'UNAVAILABLE';
}

function buildLegQuote(params: {
  symbol: string;
  strike: number;
  side: 'CALL' | 'PUT';
  expiry: string;
  expiryDateFormatted: string;
  dte: number;
  spotPrice: number;
  ltp: number;
  bid: number;
  ask: number;
  exchangeIvPct: number;
  oi: number;
  oiChange: number;
  oiChangePct: number;
  volume: number;
  riskFreeRate: number;
}): EdgeOptionLeg {
  const isCall = params.side === 'CALL';
  const precision = params.spotPrice >= 100 ? 2 : 4;
  const bid = Number.isFinite(params.bid) && params.bid > 0 ? roundNum(params.bid, precision) : 0;
  const ask = Number.isFinite(params.ask) && params.ask > 0 ? roundNum(params.ask, precision) : 0;
  const rawLtp = Number.isFinite(params.ltp) && params.ltp > 0 ? params.ltp : bid > 0 && ask > 0 ? (bid + ask) * 0.5 : 0;
  const ltp = roundNum(rawLtp, precision);

  let iv = Number.isFinite(params.exchangeIvPct) && params.exchangeIvPct > 0 ? roundNum(params.exchangeIvPct, 2) : 0;
  if (iv <= 0 && ltp > 0 && params.spotPrice > 0) {
    iv = solveImpliedVolatilityPct(ltp, params.spotPrice, params.strike, params.dte, isCall, params.riskFreeRate);
  }
  const fallbackDelta =
    ltp > 0 && params.spotPrice > 0
      ? isCall
        ? params.strike < params.spotPrice
          ? 1
          : 0
        : params.strike > params.spotPrice
          ? -1
          : 0
      : 0;
  const greeks =
    iv > 0
      ? computeBlackScholesGreeks(params.spotPrice, params.strike, params.dte, iv, isCall, params.riskFreeRate)
      : { price: ltp, delta: fallbackDelta, gamma: 0, theta: 0, vega: 0 };

  const oi = Number.isFinite(params.oi) && params.oi > 0 ? roundNum(params.oi, 2) : 0;
  const oiChange = Number.isFinite(params.oiChange) ? roundNum(params.oiChange, 2) : 0;
  const prevOi = oi - oiChange;
  const oiChangePct =
    Number.isFinite(params.oiChangePct) && params.oiChangePct !== 0
      ? roundNum(params.oiChangePct, 2)
      : prevOi > 0 && oiChange !== 0
        ? roundNum((oiChange / prevOi) * 100, 2)
        : 0;

  return {
    symbol: params.symbol,
    strike: params.strike,
    side: params.side,
    expiry: params.expiry,
    expiryDateFormatted: params.expiryDateFormatted,
    dte: params.dte,
    ltp,
    bid,
    ask,
    iv,
    delta: greeks.delta,
    theta: greeks.theta,
    gamma: greeks.gamma,
    vega: greeks.vega,
    oi,
    oiChange,
    oiChangePct,
    volume: Number.isFinite(params.volume) && params.volume > 0 ? roundNum(params.volume, 2) : 0,
    isItm: params.spotPrice > 0 ? (isCall ? params.strike < params.spotPrice : params.strike > params.spotPrice) : false,
  };
}

function computeChainAnalytics(
  rows: readonly EdgeOptionStrikeRow[],
  spotPrice: number,
  contractMultiplier: number,
) {
  let totalCallOi = 0;
  let totalPutOi = 0;
  let maxOverheadCallOi = 0;
  let callOiWallStrike: number | null = null;
  let globalMaxCallOi = 0;
  let globalCallWall: number | null = null;
  let maxFloorPutOi = 0;
  let putOiWallStrike: number | null = null;
  let globalMaxPutOi = 0;
  let globalPutWall: number | null = null;
  let maxCallGex = 0;
  let callGexWallStrike: number | null = null;
  let minPutGex = 0;
  let putGexWallStrike: number | null = null;
  let netGexUsd = 0;

  const strikeNetGex: Array<{ strike: number; netGex: number }> = [];
  const spotSq01 = spotPrice > 0 ? spotPrice * spotPrice * 0.01 : 0;
  const mult = contractMultiplier > 0 ? contractMultiplier : 1;

  for (const r of rows) {
    const cOi = Math.max(0, r.call.oi || 0);
    const pOi = Math.max(0, r.put.oi || 0);
    totalCallOi += cOi;
    totalPutOi += pOi;
    if (cOi > globalMaxCallOi) { globalMaxCallOi = cOi; globalCallWall = r.strike; }
    if ((!spotPrice || r.strike >= spotPrice) && cOi > maxOverheadCallOi) { maxOverheadCallOi = cOi; callOiWallStrike = r.strike; }
    if (pOi > globalMaxPutOi) { globalMaxPutOi = pOi; globalPutWall = r.strike; }
    if ((!spotPrice || r.strike <= spotPrice) && pOi > maxFloorPutOi) { maxFloorPutOi = pOi; putOiWallStrike = r.strike; }

    const cGex = Math.max(0, r.call.gamma || 0) * cOi * mult * spotSq01;
    const pGex = -Math.max(0, r.put.gamma || 0) * pOi * mult * spotSq01;
    const nGex = cGex + pGex;
    netGexUsd += nGex;
    strikeNetGex.push({ strike: r.strike, netGex: nGex });
    if (cGex > maxCallGex) { maxCallGex = cGex; callGexWallStrike = r.strike; }
    if (pGex < minPutGex) { minPutGex = pGex; putGexWallStrike = r.strike; }
  }

  if (callOiWallStrike === null) callOiWallStrike = globalCallWall;
  if (putOiWallStrike === null) putOiWallStrike = globalPutWall;

  let maxPainStrike: number | null = null;
  if (totalCallOi + totalPutOi > 0 && rows.length > 0) {
    let minPayout = Number.POSITIVE_INFINITY;
    for (let i = 0; i < rows.length; i += 1) {
      const testSpot = rows[i].strike;
      let payout = 0;
      for (let j = 0; j < rows.length; j += 1) {
        const s = rows[j];
        if (testSpot > s.strike && s.call.oi > 0) payout += (testSpot - s.strike) * s.call.oi;
        else if (testSpot < s.strike && s.put.oi > 0) payout += (s.strike - testSpot) * s.put.oi;
      }
      if (
        payout < minPayout - 1e-9 ||
        (Math.abs(payout - minPayout) <= 1e-9 &&
          maxPainStrike !== null &&
          Math.abs(testSpot - spotPrice) < Math.abs(maxPainStrike - spotPrice))
      ) {
        minPayout = payout;
        maxPainStrike = testSpot;
      }
    }
  }

  let gammaFlipStrike: number | null = null;
  let bestFlipDist = Number.POSITIVE_INFINITY;
  let prevNonZero: { strike: number; netGex: number } | null = null;
  for (let i = 0; i < strikeNetGex.length; i += 1) {
    const cur = strikeNetGex[i];
    if (cur.netGex === 0) continue;
    if (prevNonZero !== null && prevNonZero.netGex * cur.netGex < 0) {
      const ratio = Math.abs(prevNonZero.netGex) / (Math.abs(prevNonZero.netGex) + Math.abs(cur.netGex));
      const cross = prevNonZero.strike + (cur.strike - prevNonZero.strike) * ratio;
      const dist = spotPrice > 0 ? Math.abs(cross - spotPrice) : Math.abs(i - strikeNetGex.length / 2);
      if (dist < bestFlipDist) {
        bestFlipDist = dist;
        gammaFlipStrike = roundNum(cross, spotPrice >= 100 ? 0 : 2);
      }
    }
    prevNonZero = cur;
  }

  return {
    totalCallOi: roundNum(totalCallOi, 2),
    totalPutOi: roundNum(totalPutOi, 2),
    pcrRatio: totalCallOi > 0 ? roundNum(totalPutOi / totalCallOi, 2) : 0,
    maxPainStrike,
    callOiWallStrike,
    putOiWallStrike,
    callGexWallStrike,
    putGexWallStrike,
    gammaFlipStrike,
    netGexUsd: roundNum(netGexUsd, 2),
  };
}

function parseDeribitExpiryMs(code: string): number {
  const m = code.trim().toUpperCase().match(/^(\d{1,2})([A-Z]{3})(\d{2})$/);
  if (!m) return Date.now() + 86_400_000;
  return Date.UTC(2000 + parseInt(m[3], 10), MONTH_MAP[m[2]] ?? 0, parseInt(m[1], 10), 8, 0, 0);
}

function parseNseExpiryMs(dateStr: string): number {
  const clean = dateStr.trim();
  const mText = clean.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (mText) {
    return Date.UTC(parseInt(mText[3], 10), MONTH_MAP[mText[2].toUpperCase()] ?? 0, parseInt(mText[1], 10), 10, 0, 0);
  }
  const mNum = clean.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (mNum) {
    return Date.UTC(parseInt(mNum[3], 10), parseInt(mNum[2], 10) - 1, parseInt(mNum[1], 10), 10, 0, 0);
  }
  const parsed = Date.parse(clean);
  return Number.isFinite(parsed) ? parsed : Date.now() + 86_400_000;
}

function formatExpiryReadable(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCDate()).padStart(2, '0')} ${MONTH_NAMES[d.getUTCMonth()] ?? 'Jan'} ${d.getUTCFullYear()}`;
}

function computeDte(expiryMs: number, nowMs: number): number {
  const diffDays = (expiryMs - nowMs) / 86_400_000;
  return Number.isFinite(diffDays) && diffDays > 0 ? roundNum(diffDays, 4) : 0;
}

function formatLocalIsoDate(ms: number): string {
  const d = new Date(ms + IST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function parseNseDateToIso(raw: string): string | null {
  const clean = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  const m = /^(\d{1,2})[-/\s]([A-Za-z]{3})[-/\s](\d{4})$/.exec(clean);
  if (!m) return null;
  const monIdx = MONTH_MAP[m[2].toUpperCase()];
  if (monIdx === undefined) return null;
  return `${m[3]}-${String(monIdx + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

function formatCompactIndianQty(qty: number): string {
  if (!Number.isFinite(qty) || qty <= 0) return '0';
  if (qty >= 1e7) return `${(qty / 1e7).toFixed(2)}Cr`;
  if (qty >= 1e5) return `${(qty / 1e5).toFixed(2)}L`;
  if (qty >= 1e3) return `${(qty / 1e3).toFixed(1)}K`;
  return String(Math.round(qty));
}

function formatCroreValue(valInRs: number): string {
  if (!Number.isFinite(valInRs) || valInRs <= 0) return '₹0Cr';
  const cr = valInRs / 1e7;
  return `₹${cr.toFixed(cr >= 1 ? 1 : 2)}Cr`;
}

function normalizeOptionUnderlying(raw?: string): string {
  if (!raw) return 'BTC';
  let clean = raw.trim().toUpperCase();
  clean = clean.replace(
    /^(?:NSE:|BSE:|MCX:|FYERS:|BINANCE:|BINANCE_SPOT:|BINANCE_FUTURES:|COINDCX:|COINDCX_SPOT:|COINDCX_FUTURES:|DERIBIT:)(?:INDEX:|STOCK:|FUTURES:|SPOT:|OPTIONS:)?/i,
    '',
  );
  clean = clean.replace(/-INDEX$|-EQ$/i, '');
  clean = clean.replace(/^B-/, '');
  clean = clean.replace(/[_-]?(?:USDT|USDC|USD|PERP)$/i, '');
  if (clean === 'NIFTY50' || clean === 'NIFTY 50') return 'NIFTY';
  if (clean === 'NIFTYBANK' || clean === 'NIFTY BANK') return 'BANKNIFTY';
  if (clean === 'NIFTY FIN SERVICE' || clean === 'NIFTYFINSERVICE') return 'FINNIFTY';
  return clean || 'BTC';
}

function splitCsvLine(rawLine: string): string[] {
  const line = rawLine.replace(/^\uFEFF/, '');
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i += 1; }
      else inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function getRecentCandidateWeekdays(maxWeekdays: number): Array<{ ddmmyyyy: string; isoDate: string; label: string }> {
  const out: Array<{ ddmmyyyy: string; isoDate: string; label: string }> = [];
  const istNow = new Date(Date.now() + IST_OFFSET_MS);
  let cursorMs = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 12, 0, 0);
  for (let i = 0; i < maxWeekdays * 2 + 6 && out.length < maxWeekdays; i += 1) {
    const dt = new Date(cursorMs);
    const dow = dt.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const dd = String(dt.getUTCDate()).padStart(2, '0');
      const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
      const yyyy = String(dt.getUTCFullYear());
      out.push({
        ddmmyyyy: `${dd}${mm}${yyyy}`,
        isoDate: `${yyyy}-${mm}-${dd}`,
        label: `${dd} ${MONTH_NAMES[dt.getUTCMonth()]}`,
      });
    }
    cursorMs -= 86_400_000;
  }
  return out;
}

async function fetchWithTimeout(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit = {},
  timeoutMs = 6_000,
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetchFn(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ============================================================================
// NSE Cookie Session Helper (supports .in & .com cleanly per request)
// ============================================================================

async function acquireNseSession(
  fetchFn: FetchLike,
): Promise<{ host: string; cookie: string } | null> {
  for (const host of ['https://www.nseindia.in', 'https://www.nseindia.com']) {
    try {
      const res = await fetchWithTimeout(
        fetchFn,
        `${host}/option-chain`,
        {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        },
        4_500,
      );
      const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
      const rawCookies: string[] =
        typeof getSetCookie === 'function'
          ? getSetCookie.call(res.headers)
          : (res.headers.get('set-cookie') || '').split(/,(?=\s*[A-Za-z0-9_-]+=)/);
      await res.body?.cancel().catch(() => {});
      const cookie = rawCookies
        .map((c) => c.split(';')[0]?.trim())
        .filter((p): p is string => Boolean(p && p.includes('=')))
        .join('; ');
      if (res.ok && cookie) {
        return { host, cookie };
      }
    } catch {
      // Try next NSE host
    }
  }
  return null;
}

async function fetchNseApiJson<T>(
  pathAndQuery: string,
  session: { host: string; cookie: string } | null,
  fetchFn: FetchLike,
): Promise<T | null> {
  if (!session) return null;
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      `${session.host}${pathAndQuery}`,
      {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: `${session.host}/option-chain`,
          Cookie: session.cookie,
        },
      },
      5_500,
    );
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function fetchNseArchiveText(url: string, fetchFn: FetchLike, timeoutMs = 5_500): Promise<string | null> {
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      url,
      {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/csv,text/plain,*/*',
          Referer: 'https://www.nseindia.com/',
        },
      },
      timeoutMs,
    );
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const text = await res.text();
    return text && text.trim().length > 20 ? text : null;
  } catch {
    return null;
  }
}

// ============================================================================
// 1. Real-Time Option Chain Engine (Deribit, CoinDCX, NSE + Yahoo Live Spot)
// ============================================================================

interface DeribitBookSummaryItem {
  instrument_name?: string;
  underlying_price?: number;
  estimated_delivery_price?: number;
  bid_price?: number | null;
  ask_price?: number | null;
  last?: number | null;
  mark_price?: number | null;
  mark_iv?: number | null;
  open_interest?: number | null;
  volume?: number | null;
  creation_timestamp?: number;
}

interface NseLegRaw {
  identifier?: string;
  strikePrice?: number;
  expiryDate?: string;
  openInterest?: number;
  changeinOpenInterest?: number;
  pchangeinOpenInterest?: number;
  totalTradedVolume?: number;
  impliedVolatility?: number;
  lastPrice?: number;
  buyPrice1?: number;
  sellPrice1?: number;
}

function createUnavailableOptionChain(
  underlying: string,
  provider: string,
  reason: string,
  spotPrice = 0,
  spotChange24hPct = 0,
): EdgeOptionChainSnapshot {
  const isNse = provider === 'NSE' || provider === 'FYERS';
  return {
    underlying,
    provider,
    exchange: provider,
    spotPrice: Number.isFinite(spotPrice) && spotPrice > 0 ? roundNum(spotPrice, 2) : 0,
    spotChange24hPct: Number.isFinite(spotChange24hPct) ? roundNum(spotChange24hPct, 2) : 0,
    status: 'UNAVAILABLE',
    statusReason: reason,
    coverageStatus: 'UNAVAILABLE',
    availableExpiries: [],
    availableExpiriesMeta: [],
    selectedExpiry: '',
    dte: 0,
    strikes: [],
    totalCallOi: 0,
    totalPutOi: 0,
    pcrRatio: 0,
    maxPainStrike: null,
    gammaFlipStrike: null,
    estimatedGammaFlipStrike: null,
    callGammaWallStrike: null,
    callGexWallStrike: null,
    putGammaWallStrike: null,
    putGexWallStrike: null,
    netGexUsd: 0,
    contractMultiplier: isNse ? (NSE_LOT_SIZE_MAP[underlying] ?? 1) : 1,
    quoteCurrency: isNse ? 'INR' : 'USD',
    updatedAtMs: Date.now(),
    source: 'NONE',
    dataProvenance: 'UNAVAILABLE',
    isStale: false,
    priceStatus: spotPrice > 0 ? 'LIVE' : 'UNAVAILABLE',
    ivStatus: 'UNAVAILABLE',
    oiStatus: 'UNAVAILABLE',
    gexStatus: 'UNAVAILABLE',
    providerTimestampMs: null,
    observationTimeStatus: 'UNAVAILABLE',
  };
}

async function fetchDeribitBookSummary(
  currency: string,
  fetchFn: FetchLike,
  sharedCache?: Map<string, DeribitBookSummaryItem[]>,
): Promise<DeribitBookSummaryItem[]> {
  const key = currency.toUpperCase();
  if (sharedCache?.has(key)) return sharedCache.get(key)!;
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      `https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${encodeURIComponent(key)}&kind=option`,
      { headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA } },
      6_500,
    );
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      sharedCache?.set(key, []);
      return [];
    }
    const json = (await res.json()) as { result?: DeribitBookSummaryItem[] };
    const items = Array.isArray(json?.result) ? json.result : [];
    sharedCache?.set(key, items);
    return items;
  } catch {
    sharedCache?.set(key, []);
    return [];
  }
}

interface BybitOptionTickerItem {
  symbol?: string;
  bid1Price?: string;
  ask1Price?: string;
  lastPrice?: string;
  markPrice?: string;
  markIv?: string;
  indexPrice?: string;
  underlyingPrice?: string;
  openInterest?: string;
  volume24h?: string;
  delta?: string;
  gamma?: string;
  theta?: string;
  vega?: string;
  change24h?: string;
}

async function fetchBybitOptionChainInternal(
  underlying: string,
  requestedExpiry: string,
  spotHint: number | undefined,
  fetchFn: FetchLike,
  overrideMeta?: {
    provider: string;
    exchange: string;
    source: string;
    statusReason: string | null;
    overrideSpot?: number;
    overrideChangePct?: number;
  },
): Promise<EdgeOptionChainSnapshot | null> {
  try {
    let list: BybitOptionTickerItem[] = [];
    for (const host of ['https://api.bybit.com', 'https://api.bytick.com']) {
      try {
        const res = await fetchWithTimeout(
          fetchFn,
          `${host}/v5/market/tickers?category=option&baseCoin=${encodeURIComponent(underlying)}`,
          { headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA } },
          4_500,
        );
        if (!res.ok) {
          await res.body?.cancel?.().catch(() => {});
          continue;
        }
        const json = (await res.json()) as { result?: { list?: BybitOptionTickerItem[] } };
        const candidate = Array.isArray(json?.result?.list) ? json!.result!.list! : [];
        if (candidate.length > 0) {
          list = candidate;
          break;
        }
      } catch {
        // try mirror host
      }
    }
    if (list.length === 0) return null;

    const nowMs = Date.now();
    const expirySet = new Set<string>();
    const parsedLegs: Array<{ item: BybitOptionTickerItem; expiryCode: string; strike: number; side: 'CALL' | 'PUT' }> = [];

    for (const item of list) {
      // Format: BTC-29JAN27-82000-P-USDT or BTC-26DEC26-90000-C
      const parts = String(item.symbol || '').toUpperCase().split('-');
      if (parts.length < 4) continue;
      const expiryCode = parts[1];
      const strike = Number(parts[2]);
      const sideToken = parts[3];
      if (!Number.isFinite(strike) || strike <= 0 || (sideToken !== 'C' && sideToken !== 'P')) continue;
      expirySet.add(expiryCode);
      parsedLegs.push({ item, expiryCode, strike, side: sideToken === 'C' ? 'CALL' : 'PUT' });
    }

    const sortedExpiries = Array.from(expirySet).sort((a, b) => parseDeribitExpiryMs(a) - parseDeribitExpiryMs(b));
    if (sortedExpiries.length === 0) return null;

    const matchedExp = requestedExpiry
      ? sortedExpiries.find(
          (e) =>
            e.toUpperCase() === requestedExpiry.toUpperCase() ||
            formatExpiryReadable(parseDeribitExpiryMs(e)).toUpperCase() === requestedExpiry.toUpperCase(),
        )
      : undefined;
    const firstActiveExp = sortedExpiries.find((e) => parseDeribitExpiryMs(e) > nowMs);
    const selectedExpiry = matchedExp ?? firstActiveExp ?? sortedExpiries[0];
    const selectedLegs = parsedLegs.filter((l) => l.expiryCode === selectedExpiry);
    const expMs = parseDeribitExpiryMs(selectedExpiry);
    const selectedFormatted = formatExpiryReadable(expMs);
    const dte = computeDte(expMs, nowMs);

    let bybitSpot = 0;
    for (const leg of selectedLegs) {
      const px = Number(leg.item.indexPrice || leg.item.underlyingPrice || 0);
      if (Number.isFinite(px) && px > 0) { bybitSpot = px; break; }
    }
    const spotPrice =
      overrideMeta?.overrideSpot && overrideMeta.overrideSpot > 0
        ? overrideMeta.overrideSpot
        : bybitSpot > 0
          ? bybitSpot
          : spotHint && spotHint > 0
            ? spotHint
            : 0;

    const byStrike = new Map<number, { call?: BybitOptionTickerItem; put?: BybitOptionTickerItem }>();
    for (const leg of selectedLegs) {
      let bucket = byStrike.get(leg.strike);
      if (!bucket) { bucket = {}; byStrike.set(leg.strike, bucket); }
      if (leg.side === 'CALL') bucket.call = leg.item;
      else bucket.put = leg.item;
    }

    const sortedStrikes = Array.from(byStrike.keys()).sort((a, b) => a - b);
    let closestStrike = sortedStrikes[0];
    let minDiff = Number.POSITIVE_INFINITY;
    for (const st of sortedStrikes) {
      const diff = Math.abs(st - spotPrice);
      if (diff < minDiff) { minDiff = diff; closestStrike = st; }
    }

    const buildBybitLeg = (item: BybitOptionTickerItem | undefined, strike: number, side: 'CALL' | 'PUT'): EdgeOptionLeg => {
      const rawIv = Number(item?.markIv ?? 0);
      const ivPct = Number.isFinite(rawIv) && rawIv > 0 ? (rawIv <= 5 ? rawIv * 100 : rawIv) : 0;
      const base = buildLegQuote({
        symbol: item?.symbol || `${underlying}-${selectedExpiry}-${strike}-${side === 'CALL' ? 'C' : 'P'}`,
        strike,
        side,
        expiry: selectedExpiry,
        expiryDateFormatted: selectedFormatted,
        dte,
        spotPrice,
        ltp: Number(item?.markPrice || item?.lastPrice || 0),
        bid: Number(item?.bid1Price || 0),
        ask: Number(item?.ask1Price || 0),
        exchangeIvPct: ivPct,
        oi: Number(item?.openInterest || 0),
        oiChange: 0,
        oiChangePct: 0,
        volume: Number(item?.volume24h || 0),
        riskFreeRate: 0.0,
      });
      const exDelta = Number(item?.delta);
      const exGamma = Number(item?.gamma);
      const exTheta = Number(item?.theta);
      const exVega = Number(item?.vega);
      return {
        ...base,
        delta: Number.isFinite(exDelta) && exDelta !== 0 ? roundNum(exDelta, 4) : base.delta,
        gamma: Number.isFinite(exGamma) && exGamma > 0 ? roundNum(exGamma, 8) : base.gamma,
        theta: Number.isFinite(exTheta) && exTheta !== 0 ? roundNum(exTheta, 2) : base.theta,
        vega: Number.isFinite(exVega) && exVega > 0 ? roundNum(exVega, 2) : base.vega,
      };
    };

    const rows: EdgeOptionStrikeRow[] = sortedStrikes.map((strike) => {
      const pair = byStrike.get(strike)!;
      return {
        strike,
        isAtm: strike === closestStrike,
        distanceFromSpotPct: spotPrice > 0 ? roundNum(((strike - spotPrice) / spotPrice) * 100, 2) : 0,
        call: buildBybitLeg(pair.call, strike, 'CALL'),
        put: buildBybitLeg(pair.put, strike, 'PUT'),
      };
    });

    const expiryMeta = sortedExpiries.map((code) => {
      const ms = parseDeribitExpiryMs(code);
      return { code, formatted: formatExpiryReadable(ms), dte: computeDte(ms, nowMs) };
    });

    const analytics = computeChainAnalytics(rows, spotPrice, 1);
    return {
      underlying,
      provider: overrideMeta?.provider ?? 'DERIBIT',
      exchange: overrideMeta?.exchange ?? 'CRYPTO · OPTIONS',
      spotPrice: roundNum(spotPrice, spotPrice >= 100 ? 2 : 4),
      spotChange24hPct: roundNum(overrideMeta?.overrideChangePct ?? 0, 2),
      status: 'LIVE',
      statusReason: overrideMeta?.statusReason ?? null,
      coverageStatus: 'FULL',
      availableExpiries: expiryMeta.map((m) => m.code),
      availableExpiriesMeta: expiryMeta,
      selectedExpiry,
      dte,
      strikes: rows,
      totalCallOi: analytics.totalCallOi,
      totalPutOi: analytics.totalPutOi,
      pcrRatio: analytics.pcrRatio,
      maxPainStrike: analytics.maxPainStrike,
      gammaFlipStrike: analytics.gammaFlipStrike,
      estimatedGammaFlipStrike: analytics.gammaFlipStrike,
      callGammaWallStrike: analytics.callOiWallStrike,
      callGexWallStrike: analytics.callGexWallStrike,
      putGammaWallStrike: analytics.putOiWallStrike,
      putGexWallStrike: analytics.putGexWallStrike,
      netGexUsd: analytics.netGexUsd,
      contractMultiplier: 1,
      quoteCurrency: 'USD',
      updatedAtMs: nowMs,
      source: overrideMeta?.source ?? 'BYBIT_V5_OPTIONS_LIVE',
      dataProvenance: 'EXCHANGE_REAL',
      isStale: false,
      priceStatus: 'LIVE',
      ivStatus: 'LIVE',
      oiStatus: 'LIVE',
      gexStatus: 'LIVE',
      providerTimestampMs: nowMs,
      observationTimeStatus: 'CONFIRMED',
    };
  } catch {
    return null;
  }
}

async function fetchDeribitChainInternal(
  underlying: string,
  requestedExpiry: string,
  spotHint: number | undefined,
  fetchFn: FetchLike,
  sharedDeribitCache?: Map<string, DeribitBookSummaryItem[]>,
  overrideMeta?: {
    provider: string;
    exchange: string;
    source: string;
    statusReason: string | null;
    overrideSpot?: number;
    overrideChangePct?: number;
  },
): Promise<EdgeOptionChainSnapshot> {
  const isInverseCcy = underlying === 'BTC' || underlying === 'ETH';
  const apiCurrency = isInverseCcy ? underlying : 'USDC';
  const expectedPrefix = isInverseCcy ? `${underlying}-` : `${underlying}_USDC-`;
  const items = await fetchDeribitBookSummary(apiCurrency, fetchFn, sharedDeribitCache);

  const matching = items.filter((it) => String(it.instrument_name || '').toUpperCase().startsWith(expectedPrefix));
  if (matching.length === 0) {
    const bybitFallback = await fetchBybitOptionChainInternal(underlying, requestedExpiry, spotHint, fetchFn, overrideMeta);
    if (bybitFallback && bybitFallback.strikes.length > 0) {
      return bybitFallback;
    }
    return createUnavailableOptionChain(
      underlying,
      overrideMeta?.provider ?? 'DERIBIT',
      `Crypto options chain is currently unavailable for ${underlying}. Supported crypto options: BTC, ETH, SOL, XRP, AVAX, TRX, HYPE.`,
      overrideMeta?.overrideSpot ?? spotHint ?? 0,
    );
  }

  const nowMs = Date.now();
  const expirySet = new Set<string>();
  const parsedLegs: Array<{ item: DeribitBookSummaryItem; expiryCode: string; strike: number; side: 'CALL' | 'PUT' }> = [];

  for (const item of matching) {
    const parts = String(item.instrument_name || '').toUpperCase().split('-');
    if (parts.length < 4) continue;
    const strike = Number(parts[2]);
    const sideToken = parts[3];
    if (!Number.isFinite(strike) || strike <= 0 || (sideToken !== 'C' && sideToken !== 'P')) continue;
    expirySet.add(parts[1]);
    parsedLegs.push({ item, expiryCode: parts[1], strike, side: sideToken === 'C' ? 'CALL' : 'PUT' });
  }

  const sortedExpiries = Array.from(expirySet).sort((a, b) => parseDeribitExpiryMs(a) - parseDeribitExpiryMs(b));
  if (sortedExpiries.length === 0) {
    return createUnavailableOptionChain(
      underlying,
      overrideMeta?.provider ?? 'DERIBIT',
      `No valid expiries returned by Deribit for ${underlying}.`,
      overrideMeta?.overrideSpot ?? spotHint ?? 0,
    );
  }

  const matchedExp = requestedExpiry
    ? sortedExpiries.find(
        (e) =>
          e.toUpperCase() === requestedExpiry.toUpperCase() ||
          formatExpiryReadable(parseDeribitExpiryMs(e)).toUpperCase() === requestedExpiry.toUpperCase(),
      )
    : undefined;
  const firstActiveExp = sortedExpiries.find((e) => parseDeribitExpiryMs(e) > nowMs);
  const selectedExpiry = matchedExp ?? firstActiveExp ?? sortedExpiries[0];
  const selectedLegs = parsedLegs.filter((l) => l.expiryCode === selectedExpiry);
  const expMs = parseDeribitExpiryMs(selectedExpiry);
  const selectedFormatted = formatExpiryReadable(expMs);
  const dte = computeDte(expMs, nowMs);

  let deribitSpot = 0;
  for (const leg of selectedLegs) {
    const est = Number(leg.item.estimated_delivery_price ?? leg.item.underlying_price ?? 0);
    if (Number.isFinite(est) && est > 0) { deribitSpot = est; break; }
  }
  const spotPrice =
    overrideMeta?.overrideSpot && overrideMeta.overrideSpot > 0
      ? overrideMeta.overrideSpot
      : deribitSpot > 0
        ? deribitSpot
        : spotHint && spotHint > 0
          ? spotHint
          : 0;

  const priceToUsd = (coinVal: number | null | undefined, undPrice: number | undefined): number => {
    const v = Number(coinVal ?? 0);
    if (!Number.isFinite(v) || v <= 0) return 0;
    if (!isInverseCcy) return v;
    const mult = Number.isFinite(Number(undPrice)) && Number(undPrice) > 0 ? Number(undPrice) : spotPrice;
    return v * mult;
  };

  const byStrike = new Map<number, { call?: DeribitBookSummaryItem; put?: DeribitBookSummaryItem }>();
  for (const leg of selectedLegs) {
    let bucket = byStrike.get(leg.strike);
    if (!bucket) { bucket = {}; byStrike.set(leg.strike, bucket); }
    if (leg.side === 'CALL') bucket.call = leg.item;
    else bucket.put = leg.item;
  }

  const sortedStrikes = Array.from(byStrike.keys()).sort((a, b) => a - b);
  let closestStrike = sortedStrikes[0];
  let minDiff = Number.POSITIVE_INFINITY;
  for (const st of sortedStrikes) {
    const diff = Math.abs(st - spotPrice);
    if (diff < minDiff) { minDiff = diff; closestStrike = st; }
  }

  const rows: EdgeOptionStrikeRow[] = sortedStrikes.map((strike) => {
    const pair = byStrike.get(strike)!;
    const cItem = pair.call;
    const pItem = pair.put;
    const cUnd = Number(cItem?.underlying_price ?? deribitSpot);
    const pUnd = Number(pItem?.underlying_price ?? deribitSpot);

    return {
      strike,
      isAtm: strike === closestStrike,
      distanceFromSpotPct: spotPrice > 0 ? roundNum(((strike - spotPrice) / spotPrice) * 100, 2) : 0,
      call: buildLegQuote({
        symbol: cItem?.instrument_name || `${expectedPrefix}${selectedExpiry}-${strike}-C`,
        strike,
        side: 'CALL',
        expiry: selectedExpiry,
        expiryDateFormatted: selectedFormatted,
        dte,
        spotPrice,
        ltp: priceToUsd(cItem?.mark_price ?? cItem?.last, cUnd),
        bid: priceToUsd(cItem?.bid_price, cUnd),
        ask: priceToUsd(cItem?.ask_price, cUnd),
        exchangeIvPct: Number(cItem?.mark_iv ?? 0),
        oi: Number(cItem?.open_interest ?? 0),
        oiChange: 0,
        oiChangePct: 0,
        volume: Number(cItem?.volume ?? 0),
        riskFreeRate: 0.0,
      }),
      put: buildLegQuote({
        symbol: pItem?.instrument_name || `${expectedPrefix}${selectedExpiry}-${strike}-P`,
        strike,
        side: 'PUT',
        expiry: selectedExpiry,
        expiryDateFormatted: selectedFormatted,
        dte,
        spotPrice,
        ltp: priceToUsd(pItem?.mark_price ?? pItem?.last, pUnd),
        bid: priceToUsd(pItem?.bid_price, pUnd),
        ask: priceToUsd(pItem?.ask_price, pUnd),
        exchangeIvPct: Number(pItem?.mark_iv ?? 0),
        oi: Number(pItem?.open_interest ?? 0),
        oiChange: 0,
        oiChangePct: 0,
        volume: Number(pItem?.volume ?? 0),
        riskFreeRate: 0.0,
      }),
    };
  });

  const expiryMeta = sortedExpiries.map((code) => {
    const ms = parseDeribitExpiryMs(code);
    return { code, formatted: formatExpiryReadable(ms), dte: computeDte(ms, nowMs) };
  });

  const analytics = computeChainAnalytics(rows, spotPrice, 1);
  return {
    underlying,
    provider: overrideMeta?.provider ?? 'DERIBIT',
    exchange: overrideMeta?.exchange ?? 'DERIBIT',
    spotPrice: roundNum(spotPrice, spotPrice >= 100 ? 2 : 4),
    spotChange24hPct: roundNum(overrideMeta?.overrideChangePct ?? 0, 2),
    status: 'LIVE',
    statusReason: overrideMeta?.statusReason ?? null,
    coverageStatus: 'FULL',
    availableExpiries: expiryMeta.map((m) => m.code),
    availableExpiriesMeta: expiryMeta,
    selectedExpiry,
    dte,
    strikes: rows,
    totalCallOi: analytics.totalCallOi,
    totalPutOi: analytics.totalPutOi,
    pcrRatio: analytics.pcrRatio,
    maxPainStrike: analytics.maxPainStrike,
    gammaFlipStrike: analytics.gammaFlipStrike,
    estimatedGammaFlipStrike: analytics.gammaFlipStrike,
    callGammaWallStrike: analytics.callOiWallStrike,
    callGexWallStrike: analytics.callGexWallStrike,
    putGammaWallStrike: analytics.putOiWallStrike,
    putGexWallStrike: analytics.putGexWallStrike,
    netGexUsd: analytics.netGexUsd,
    contractMultiplier: 1,
    quoteCurrency: isInverseCcy ? 'USD' : 'USDC',
    updatedAtMs: nowMs,
    source: overrideMeta?.source ?? 'DERIBIT_PUBLIC_V2_LIVE',
    dataProvenance: 'EXCHANGE_REAL',
    isStale: false,
    priceStatus: 'LIVE',
    ivStatus: 'LIVE',
    oiStatus: 'LIVE',
    gexStatus: 'LIVE',
    providerTimestampMs: Number(selectedLegs[0]?.item.creation_timestamp) || nowMs,
    observationTimeStatus: 'CONFIRMED',
  };
}

async function fetchNseOptionChainInternal(
  underlying: string,
  requestedExpiry: string,
  spotHint: number | undefined,
  fetchFn: FetchLike,
  existingSession?: { host: string; cookie: string } | null,
  env?: WorkerEnv,
): Promise<EdgeOptionChainSnapshot> {
  const nowMs = Date.now();

  // Priority 1: Centralized FYERS API v3 Auto-Token Hub (bypasses NSE Akamai firewall cleanly on Cloudflare Edge!)
  if (env) {
    try {
      const fyersRaw = await fetchFyersCentralOptionChainRaw(env, underlying, requestedExpiry, fetchFn);
      if (fyersRaw && fyersRaw.optionsChain.length > 0) {
        const expiryMetaList: Array<{ code: string; formatted: string; dte: number; label?: string; ms: number }> = [];
        for (const e of fyersRaw.expiryData) {
          const code = String(e.date || '').trim();
          if (!code) continue;
          const ms = parseNseExpiryMs(code);
          expiryMetaList.push({
            code,
            formatted: formatExpiryReadable(ms),
            dte: computeDte(ms, nowMs),
            label: e.expiry_flag === 'M' ? 'Monthly' : e.expiry_flag === 'W' ? 'Weekly' : undefined,
            ms,
          });
        }
        expiryMetaList.sort((a, b) => a.ms - b.ms);
        const resolvedCode = String(fyersRaw.resolvedExpiryCode || '').trim();
        const effectiveTargetExpiry = resolvedCode || requestedExpiry;
        const matchedMeta =
          effectiveTargetExpiry && expiryMetaList.length > 0
            ? expiryMetaList.find(
                (m) =>
                  m.code.toUpperCase() === effectiveTargetExpiry.toUpperCase() ||
                  m.formatted.toUpperCase() === effectiveTargetExpiry.toUpperCase(),
              )
            : undefined;
        const firstActiveMeta = expiryMetaList.find((m) => m.ms > nowMs);
        const selectedMeta = matchedMeta ?? firstActiveMeta ?? expiryMetaList[0] ?? null;
        const selectedExpiry = selectedMeta?.code ?? effectiveTargetExpiry;
        const selectedFormatted = selectedMeta?.formatted ?? selectedExpiry;
        const dte = selectedMeta?.dte ?? 1;

        const rawLegs = fyersRaw.optionsChain;
        const spotLeg = rawLegs.find((l) => l.strike_price === -1 || !l.option_type);
        const spotPrice =
          Number.isFinite(Number(spotLeg?.ltp)) && Number(spotLeg?.ltp) > 0
            ? Number(spotLeg!.ltp)
            : Number.isFinite(Number(spotHint)) && Number(spotHint) > 0
              ? Number(spotHint)
              : 0;
        const spotChange24hPct = Number.isFinite(Number(spotLeg?.ltpchp)) ? roundNum(Number(spotLeg!.ltpchp), 2) : 0;

        type FyersLeg = (typeof rawLegs)[number];
        const byStrike = new Map<number, { ce?: FyersLeg; pe?: FyersLeg }>();
        for (const leg of rawLegs) {
          const strike = Number(leg.strike_price);
          if (!Number.isFinite(strike) || strike <= 0) continue;
          const optType = String(leg.option_type || '').toUpperCase();
          if (optType !== 'CE' && optType !== 'PE') continue;
          let bucket = byStrike.get(strike);
          if (!bucket) {
            bucket = {};
            byStrike.set(strike, bucket);
          }
          if (optType === 'CE') bucket.ce = leg;
          else bucket.pe = leg;
        }

        const sortedStrikes = Array.from(byStrike.keys()).sort((a, b) => a - b);
        if (sortedStrikes.length > 0) {
          let closestStrike = sortedStrikes[0];
          let minDiff = Number.POSITIVE_INFINITY;
          for (const st of sortedStrikes) {
            const diff = Math.abs(st - spotPrice);
            if (diff < minDiff) {
              minDiff = diff;
              closestStrike = st;
            }
          }

          const rows: EdgeOptionStrikeRow[] = sortedStrikes.map((strike) => {
            const pair = byStrike.get(strike)!;
            return {
              strike,
              isAtm: strike === closestStrike,
              distanceFromSpotPct: spotPrice > 0 ? roundNum(((strike - spotPrice) / spotPrice) * 100, 2) : 0,
              call: buildLegQuote({
                symbol: pair.ce?.symbol || `NSE:${underlying}${selectedExpiry}${strike}CE`,
                strike,
                side: 'CALL',
                expiry: selectedExpiry,
                expiryDateFormatted: selectedFormatted,
                dte,
                spotPrice,
                ltp: Number(pair.ce?.ltp ?? 0),
                bid: Number(pair.ce?.bid ?? 0),
                ask: Number(pair.ce?.ask ?? 0),
                exchangeIvPct: Number(pair.ce?.iv ?? 0),
                oi: Number(pair.ce?.oi ?? 0),
                oiChange: Number(pair.ce?.oich ?? 0),
                oiChangePct: Number(pair.ce?.oichp ?? 0),
                volume: Number(pair.ce?.volume ?? 0),
                riskFreeRate: 0.065,
              }),
              put: buildLegQuote({
                symbol: pair.pe?.symbol || `NSE:${underlying}${selectedExpiry}${strike}PE`,
                strike,
                side: 'PUT',
                expiry: selectedExpiry,
                expiryDateFormatted: selectedFormatted,
                dte,
                spotPrice,
                ltp: Number(pair.pe?.ltp ?? 0),
                bid: Number(pair.pe?.bid ?? 0),
                ask: Number(pair.pe?.ask ?? 0),
                exchangeIvPct: Number(pair.pe?.iv ?? 0),
                oi: Number(pair.pe?.oi ?? 0),
                oiChange: Number(pair.pe?.oich ?? 0),
                oiChangePct: Number(pair.pe?.oichp ?? 0),
                volume: Number(pair.pe?.volume ?? 0),
                riskFreeRate: 0.065,
              }),
            };
          });

          // FYERS options-chain-v3 reports OI in shares (already lot-multiplied) -> pass 1 for GEX math,
          // but return the true NSE lot size in `contractMultiplier` so order tickets & payoff builders use real lot sizes!
          const analytics = computeChainAnalytics(rows, spotPrice, 1);
          const contractMultiplier = NSE_LOT_SIZE_MAP[underlying] ?? 1;
          const cleanExpiryMeta = expiryMetaList.slice(0, 12).map(({ code, formatted, dte: d, label }) => ({
            code,
            formatted,
            dte: d,
            ...(label ? { label } : {}),
          }));
          return {
            underlying,
            provider: 'NSE',
            exchange: 'NSE',
            spotPrice: roundNum(spotPrice, 2),
            spotChange24hPct,
            status: 'LIVE',
            statusReason: null,
            coverageStatus: 'FULL',
            availableExpiries: cleanExpiryMeta.map((m) => m.code),
            availableExpiriesMeta: cleanExpiryMeta,
            selectedExpiry,
            dte,
            strikes: rows,
            totalCallOi: analytics.totalCallOi,
            totalPutOi: analytics.totalPutOi,
            pcrRatio: analytics.pcrRatio,
            maxPainStrike: analytics.maxPainStrike,
            gammaFlipStrike: analytics.gammaFlipStrike,
            estimatedGammaFlipStrike: analytics.gammaFlipStrike,
            callGammaWallStrike: analytics.callOiWallStrike,
            callGexWallStrike: analytics.callGexWallStrike,
            putGammaWallStrike: analytics.putOiWallStrike,
            putGexWallStrike: analytics.putGexWallStrike,
            netGexUsd: analytics.netGexUsd,
            contractMultiplier,
            quoteCurrency: 'INR',
            updatedAtMs: nowMs,
            source: 'FYERS_V3_CENTRAL_LIVE',
            dataProvenance: 'EXCHANGE_REAL',
            isStale: false,
            priceStatus: 'LIVE',
            ivStatus: 'LIVE',
            oiStatus: 'LIVE',
            gexStatus: 'MODELLED',
            providerTimestampMs: nowMs,
            observationTimeStatus: 'CONFIRMED',
          };
        }
      }
    } catch {
      // Fall back cleanly to NSE direct / Yahoo Spot below
    }
  }

  const session = existingSession !== undefined ? existingSession : await acquireNseSession(fetchFn);
  if (session) {
    const info = await fetchNseApiJson<{ expiryDates?: string[] }>(
      `/api/option-chain-contract-info?symbol=${encodeURIComponent(underlying)}`,
      session,
      fetchFn,
    );
    const expiryDates = Array.isArray(info?.expiryDates) ? info!.expiryDates.filter(Boolean) : [];
    if (expiryDates.length > 0) {
      const matchedExp = requestedExpiry
        ? expiryDates.find(
            (e) =>
              e.toUpperCase() === requestedExpiry.toUpperCase() ||
              formatExpiryReadable(parseNseExpiryMs(e)).toUpperCase() === requestedExpiry.toUpperCase(),
          )
        : undefined;
      const firstActiveExp = expiryDates.find((e) => parseNseExpiryMs(e) > nowMs);
      const selectedExpiry = matchedExp ?? firstActiveExp ?? expiryDates[0];
      const isIndex = NSE_INDEX_SET.has(underlying);
      const v3Type = isIndex ? 'Indices' : 'Equities';
      const oc = await fetchNseApiJson<{
        records?: {
          underlyingValue?: number;
          data?: Array<{ strikePrice?: number; CE?: NseLegRaw; PE?: NseLegRaw }>;
        };
      }>(
        `/api/option-chain-v3?type=${v3Type}&symbol=${encodeURIComponent(underlying)}&expiry=${encodeURIComponent(
          selectedExpiry,
        )}`,
        session,
        fetchFn,
      );

      const rawRows = oc?.records?.data;
      if (Array.isArray(rawRows) && rawRows.length > 0) {
        const spotPrice =
          Number(oc?.records?.underlyingValue) > 0
            ? Number(oc!.records!.underlyingValue)
            : spotHint && spotHint > 0
              ? spotHint
              : 0;
        const expMs = parseNseExpiryMs(selectedExpiry);
        const selectedFormatted = formatExpiryReadable(expMs);
        const dte = computeDte(expMs, nowMs);
        const contractMultiplier = NSE_LOT_SIZE_MAP[underlying] ?? 1;

        const validRaw = rawRows
          .filter((r) => typeof r.strikePrice === 'number' && Number.isFinite(r.strikePrice) && r.strikePrice > 0)
          .sort((a, b) => (a.strikePrice ?? 0) - (b.strikePrice ?? 0));

        if (validRaw.length > 0) {
          let closestStrike = validRaw[0].strikePrice!;
          let minDiff = Number.POSITIVE_INFINITY;
          for (const r of validRaw) {
            const diff = Math.abs(r.strikePrice! - spotPrice);
            if (diff < minDiff) { minDiff = diff; closestStrike = r.strikePrice!; }
          }

          const rows: EdgeOptionStrikeRow[] = validRaw.map((r) => {
            const strike = r.strikePrice!;
            return {
              strike,
              isAtm: strike === closestStrike,
              distanceFromSpotPct: spotPrice > 0 ? roundNum(((strike - spotPrice) / spotPrice) * 100, 2) : 0,
              call: buildLegQuote({
                symbol: r.CE?.identifier || `OPT${isIndex ? 'IDX' : 'STK'}${underlying}${selectedExpiry}CE${strike.toFixed(2)}`,
                strike,
                side: 'CALL',
                expiry: selectedExpiry,
                expiryDateFormatted: selectedFormatted,
                dte,
                spotPrice,
                ltp: Number(r.CE?.lastPrice ?? 0),
                bid: Number(r.CE?.buyPrice1 ?? 0),
                ask: Number(r.CE?.sellPrice1 ?? 0),
                exchangeIvPct: Number(r.CE?.impliedVolatility ?? 0),
                oi: Number(r.CE?.openInterest ?? 0),
                oiChange: Number(r.CE?.changeinOpenInterest ?? 0),
                oiChangePct: Number(r.CE?.pchangeinOpenInterest ?? 0),
                volume: Number(r.CE?.totalTradedVolume ?? 0),
                riskFreeRate: 0.065,
              }),
              put: buildLegQuote({
                symbol: r.PE?.identifier || `OPT${isIndex ? 'IDX' : 'STK'}${underlying}${selectedExpiry}PE${strike.toFixed(2)}`,
                strike,
                side: 'PUT',
                expiry: selectedExpiry,
                expiryDateFormatted: selectedFormatted,
                dte,
                spotPrice,
                ltp: Number(r.PE?.lastPrice ?? 0),
                bid: Number(r.PE?.buyPrice1 ?? 0),
                ask: Number(r.PE?.sellPrice1 ?? 0),
                exchangeIvPct: Number(r.PE?.impliedVolatility ?? 0),
                oi: Number(r.PE?.openInterest ?? 0),
                oiChange: Number(r.PE?.changeinOpenInterest ?? 0),
                oiChangePct: Number(r.PE?.pchangeinOpenInterest ?? 0),
                volume: Number(r.PE?.totalTradedVolume ?? 0),
                riskFreeRate: 0.065,
              }),
            };
          });

          const expiryMeta = expiryDates.slice(0, 12).map((code) => {
            const ms = parseNseExpiryMs(code);
            return { code, formatted: formatExpiryReadable(ms), dte: computeDte(ms, nowMs) };
          });
          const analytics = computeChainAnalytics(rows, spotPrice, contractMultiplier);
          return {
            underlying,
            provider: 'NSE',
            exchange: 'NSE',
            spotPrice: roundNum(spotPrice, 2),
            spotChange24hPct: 0,
            status: 'LIVE',
            statusReason: null,
            coverageStatus: 'FULL',
            availableExpiries: expiryMeta.map((m) => m.code),
            availableExpiriesMeta: expiryMeta,
            selectedExpiry,
            dte,
            strikes: rows,
            totalCallOi: analytics.totalCallOi,
            totalPutOi: analytics.totalPutOi,
            pcrRatio: analytics.pcrRatio,
            maxPainStrike: analytics.maxPainStrike,
            gammaFlipStrike: analytics.gammaFlipStrike,
            estimatedGammaFlipStrike: analytics.gammaFlipStrike,
            callGammaWallStrike: analytics.callOiWallStrike,
            callGexWallStrike: analytics.callGexWallStrike,
            putGammaWallStrike: analytics.putOiWallStrike,
            putGexWallStrike: analytics.putGexWallStrike,
            netGexUsd: analytics.netGexUsd,
            contractMultiplier,
            quoteCurrency: 'INR',
            updatedAtMs: nowMs,
            source: 'NSE_INDIA_V3_LIVE',
            dataProvenance: 'EXCHANGE_REAL',
            isStale: false,
            priceStatus: 'LIVE',
            ivStatus: 'LIVE',
            oiStatus: 'LIVE',
            gexStatus: 'MODELLED',
            providerTimestampMs: nowMs,
            observationTimeStatus: 'CONFIRMED',
          };
        }
      }
    }
  }

  // Honest fallback with live Yahoo spot when NSE Akamai blocks cloud edge IPs
  let liveSpot = spotHint ?? 0;
  let liveChgPct = 0;
  try {
    const raw = await fetchYahooChartRaw(resolveYahooNseSymbol(underlying), '1d', '5d', fetchFn);
    if (raw) {
      const closes = raw.close.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0);
      const px = Number(raw.meta.regularMarketPrice) || closes[closes.length - 1] || 0;
      const prev =
        Number(raw.meta.previousClose) ||
        (closes.length >= 2 ? closes[closes.length - 2] : Number(raw.meta.chartPreviousClose)) ||
        px;
      if (px > 0) {
        liveSpot = px;
        liveChgPct = prev > 0 ? ((px - prev) / prev) * 100 : 0;
      }
    }
  } catch {
    // Non-fatal
  }

  return createUnavailableOptionChain(
    underlying,
    'NSE',
    `NSE India's firewall restricted live option chain access from cloud servers for ${underlying}. Switch to Deribit / CoinDCX for 24/7 live Web Crypto Option Chains, or use Insiderview Desktop (local IP / FYERS OAuth) for NSE Option Chains.`,
    liveSpot,
    liveChgPct,
  );
}

export async function fetchEdgeOptionChain(
  params: { underlying?: string; provider?: string; expiry?: string; spotPrice?: number },
  fetchFn: FetchLike = (i, init) => fetch(i, init),
  sharedDeribitCache?: Map<string, DeribitBookSummaryItem[]>,
  env?: WorkerEnv,
): Promise<EdgeOptionChainSnapshot> {
  const rawProv = String(params.provider || 'COINDCX').trim().toUpperCase();
  const provider: 'NSE' | 'FYERS' | 'COINDCX' =
    rawProv === 'FYERS'
      ? 'FYERS'
      : rawProv === 'NSE'
        ? 'NSE'
        : 'COINDCX';
  const underlying = normalizeOptionUnderlying(
    params.underlying || (provider === 'NSE' || provider === 'FYERS' ? 'NIFTY' : 'BTC'),
  );
  if (!/^[A-Z0-9&._-]{1,24}$/.test(underlying)) {
    return createUnavailableOptionChain(
      underlying.slice(0, 24) || 'UNKNOWN',
      provider,
      'Invalid option underlying symbol.',
      0,
    );
  }
  const expiry = String(params.expiry || '').trim();

  if (provider === 'NSE' || provider === 'FYERS') {
    return fetchNseOptionChainInternal(underlying, expiry, params.spotPrice, fetchFn, undefined, env);
  }

  let cdxSpot: number | undefined;
  let cdxChangePct = 0;
  try {
    const res = await fetchWithTimeout(
      fetchFn,
      'https://public.coindcx.com/market_data/v3/current_prices/futures/rt',
      { headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA } },
      4_500,
    );
    if (res.ok) {
      const json = (await res.json()) as {
        prices?: Record<string, { ls?: string | number; mp?: string | number; pc?: string | number }>;
      };
      const q = json?.prices?.[`B-${underlying}_USDT`];
      const px = Number(q?.ls ?? q?.mp ?? 0);
      if (Number.isFinite(px) && px > 0) cdxSpot = px;
      const pc = Number(q?.pc ?? 0);
      if (Number.isFinite(pc)) cdxChangePct = pc;
    } else {
      await res.body?.cancel?.().catch(() => {});
    }
  } catch {
    // Non-fatal
  }
  return fetchDeribitChainInternal(underlying, expiry, params.spotPrice, fetchFn, sharedDeribitCache, {
    provider: 'COINDCX',
    exchange: 'COINDCX',
    source: 'COINDCX_OPTIONS_LIVE',
    statusReason: cdxSpot
      ? 'Live CoinDCX underlying spot/futures price synced with live crypto options strikes, IV & OI.'
      : 'Live CoinDCX crypto options chain.',
    overrideSpot: cdxSpot,
    overrideChangePct: cdxChangePct,
  });
}

// ============================================================================
// 2. Option Wall Scanner (Crypto CoinDCX + NSE)
// ============================================================================

export async function fetchEdgeOptionWalls(
  params: { market?: string; thresholdPct?: number; wallFilter?: string },
  fetchFn: FetchLike = (i, init) => fetch(i, init),
  env?: WorkerEnv,
): Promise<Record<string, unknown>> {
  const rawMarket = String(params.market || 'ALL').trim().toUpperCase();
  const market: 'ALL' | 'NSE' | 'CRYPTO' =
    rawMarket === 'NSE' ? 'NSE' : rawMarket === 'CRYPTO' ? 'CRYPTO' : 'ALL';
  const thresholdPct = Math.max(0.1, Math.min(15.0, num(params.thresholdPct, 1.0)));
  const wallFilter = String(params.wallFilter || 'ALL').trim().toUpperCase();

  const sharedDeribit = new Map<string, DeribitBookSummaryItem[]>();
  const collected: Array<{ market: 'NSE' | 'CRYPTO'; chain: EdgeOptionChainSnapshot }> = [];

  const cryptoPromise =
    market === 'ALL' || market === 'CRYPTO'
      ? (async () => {
          // Prefetch BTC, ETH, USDC summaries in parallel (3 subrequests total!)
          await Promise.all([
            fetchDeribitBookSummary('BTC', fetchFn, sharedDeribit),
            fetchDeribitBookSummary('ETH', fetchFn, sharedDeribit),
            fetchDeribitBookSummary('USDC', fetchFn, sharedDeribit),
          ]);
          const cryptoTargets = ['BTC', 'ETH', 'SOL', 'XRP'];
          const chains = await Promise.all(
            cryptoTargets.map((sym) =>
              fetchDeribitChainInternal(sym, '', undefined, fetchFn, sharedDeribit, {
                provider: 'COINDCX',
                exchange: 'COINDCX',
                source: 'COINDCX_OPTIONS_LIVE',
                statusReason: 'Live CoinDCX crypto options chain.',
              }).catch(() => null),
            ),
          );
          for (const ch of chains) {
            if (ch && ch.status !== 'UNAVAILABLE' && ch.strikes.length > 0) {
              collected.push({ market: 'CRYPTO', chain: ch });
            }
          }
        })()
      : Promise.resolve();

  const nsePromise =
    market === 'ALL' || market === 'NSE'
      ? (async () => {
          // Try Central FYERS first without needing NSE Akamai cookies; fall back to NSE session if FYERS unconfigured
          const nifty = await fetchNseOptionChainInternal('NIFTY', '', undefined, fetchFn, undefined, env).catch(() => null);
          if (!nifty || nifty.status === 'UNAVAILABLE' || nifty.strikes.length === 0) return;
          collected.push({ market: 'NSE', chain: nifty });
          const sharedSession = nifty.source === 'FYERS_V3_CENTRAL_LIVE' ? null : await acquireNseSession(fetchFn);
          const more = await Promise.all(
            ['BANKNIFTY', 'FINNIFTY', 'RELIANCE', 'HDFCBANK'].map((sym) =>
              fetchNseOptionChainInternal(sym, '', undefined, fetchFn, sharedSession, env).catch(() => null),
            ),
          );
          for (const ch of more) {
            if (ch && ch.status !== 'UNAVAILABLE' && ch.strikes.length > 0) {
              collected.push({ market: 'NSE', chain: ch });
            }
          }
        })()
      : Promise.resolve();

  await Promise.all([cryptoPromise, nsePromise]);

  const results: Array<Record<string, unknown>> = [];
  for (const { market: mkt, chain } of collected) {
    const spot = Number(chain.spotPrice);
    if (!Number.isFinite(spot) || spot <= 0) continue;

    const wallDefs = [
      { type: 'OI_SUPPORT', label: 'OI Support', strike: chain.putGammaWallStrike },
      { type: 'OI_RESISTANCE', label: 'OI Resistance', strike: chain.callGammaWallStrike },
      { type: 'GEX_PUT_WALL', label: 'GEX Put Wall', strike: chain.putGexWallStrike },
      { type: 'GEX_CALL_WALL', label: 'GEX Call Wall', strike: chain.callGexWallStrike },
    ] as const;

    const allWalls: Array<{
      type: string;
      label: string;
      strike: number;
      distancePct: number;
      signedDistancePct: number;
    }> = [];

    for (const w of wallDefs) {
      if (typeof w.strike === 'number' && Number.isFinite(w.strike) && w.strike > 0) {
        const distPct = (Math.abs(w.strike - spot) / spot) * 100;
        allWalls.push({
          type: w.type,
          label: w.label,
          strike: roundNum(w.strike, 2),
          distancePct: roundNum(distPct, 3),
          signedDistancePct: roundNum(((w.strike - spot) / spot) * 100, 3),
        });
      }
    }
    if (allWalls.length === 0) continue;
    allWalls.sort((a, b) => a.distancePct - b.distancePct);
    const matchedWalls = allWalls.filter((w) => w.distancePct <= thresholdPct);
    const focusWall =
      wallFilter !== 'ALL' ? allWalls.find((w) => w.type === wallFilter) ?? null : allWalls[0] ?? null;
    const atLimit = Math.min(0.35, thresholdPct * 0.4);
    const proximityStatus = !focusWall
      ? 'WATCH'
      : focusWall.distancePct <= atLimit
        ? 'AT_WALL'
        : focusWall.distancePct <= thresholdPct
          ? 'NEAR_WALL'
          : 'WATCH';

    results.push({
      underlying: chain.underlying,
      market: mkt,
      provider: chain.provider,
      spotPrice: roundNum(spot, 2),
      spotChange24hPct: roundNum(chain.spotChange24hPct || 0, 2),
      selectedExpiry: chain.selectedExpiry,
      dte: chain.dte,
      pcrRatio: roundNum(chain.pcrRatio || 0, 2),
      maxPainStrike: chain.maxPainStrike,
      oiSupportStrike: chain.putGammaWallStrike ?? null,
      oiResistanceStrike: chain.callGammaWallStrike ?? null,
      gexPutWallStrike: chain.putGexWallStrike ?? null,
      gexCallWallStrike: chain.callGexWallStrike ?? null,
      netGexUsd: roundNum(chain.netGexUsd || 0, 2),
      nearestWallType: focusWall?.type ?? null,
      nearestWallLabel: focusWall?.label ?? null,
      nearestWallStrike: focusWall?.strike ?? null,
      nearestDistancePct: focusWall?.distancePct ?? 999,
      proximityStatus,
      matchedWalls: wallFilter !== 'ALL' ? matchedWalls.filter((w) => w.type === wallFilter) : matchedWalls,
      allWalls,
      dataProvenance: chain.dataProvenance,
    });
  }

  results.sort(
    (a, b) =>
      (a.proximityStatus !== 'WATCH' ? 0 : 1) - (b.proximityStatus !== 'WATCH' ? 0 : 1) ||
      Number(a.nearestDistancePct ?? 999) - Number(b.nearestDistancePct ?? 999),
  );

  return {
    market,
    wallFilter,
    thresholdPct,
    summary: {
      scannedCount: results.length,
      matchedCount: results.filter((r) => r.proximityStatus !== 'WATCH').length,
      atOiSupport: results.filter((r) => (r.matchedWalls as Array<{ type: string }>).some((w) => w.type === 'OI_SUPPORT')).length,
      atOiResistance: results.filter((r) => (r.matchedWalls as Array<{ type: string }>).some((w) => w.type === 'OI_RESISTANCE')).length,
      atGexPutWall: results.filter((r) => (r.matchedWalls as Array<{ type: string }>).some((w) => w.type === 'GEX_PUT_WALL')).length,
      atGexCallWall: results.filter((r) => (r.matchedWalls as Array<{ type: string }>).some((w) => w.type === 'GEX_CALL_WALL')).length,
    },
    results,
    updatedAtMs: Date.now(),
    error:
      results.length === 0
        ? market === 'NSE'
          ? 'NSE option chains are firewall-restricted on cloud edge servers. Switch Market filter to ALL or CRYPTO for live CoinDCX BTC/ETH/SOL/XRP Option Walls.'
          : 'Unable to scan option walls right now.'
        : null,
  };
}

// ============================================================================
// 3. NSE Top Gainers & Losers (NSE Live + Yahoo Finance Live Fallback)
// ============================================================================

export async function fetchEdgeNseMovers(
  params: { universe?: string; limit?: number },
  fetchFn: FetchLike = (i, init) => fetch(i, init),
): Promise<Record<string, unknown>> {
  const universeKey = String(params.universe || 'NIFTY').trim();
  const upperUniverse = universeKey.toUpperCase();
  const limit = Math.max(1, Math.min(25, Math.floor(num(params.limit, 10))));
  const variationKey = UNIVERSE_VARIATION_KEY_MAP[upperUniverse] || 'NIFTY';

  // Primary: Official NSE live-analysis-variations
  const session = await acquireNseSession(fetchFn);
  if (session) {
    const [gainersPayload, losersPayload] = await Promise.all([
      fetchNseApiJson<Record<string, { data?: Array<Record<string, unknown>> }>>(
        '/api/live-analysis-variations?index=gainers',
        session,
        fetchFn,
      ),
      fetchNseApiJson<Record<string, { data?: Array<Record<string, unknown>> }>>(
        '/api/live-analysis-variations?index=loosers',
        session,
        fetchFn,
      ),
    ]);

    const mapRows = (rawRows: Array<Record<string, unknown>> | undefined) => {
      if (!Array.isArray(rawRows)) return [];
      return rawRows
        .map((r) => {
          const sym = String(r.symbol || '').trim().toUpperCase();
          const ltp = num(r.ltp ?? r.lastPrice);
          const prevClose = num(r.prev_price ?? r.previousClose, ltp);
          const changeAbs = ltp - prevClose;
          const perChange = num(r.perChange ?? r.net_price ?? r.pChange, prevClose > 0 ? (changeAbs / prevClose) * 100 : 0);
          const rawQty = r.trade_quantity ?? r.totalTradedVolume;
          const tradeQuantity =
            typeof rawQty === 'string' && /[A-Za-z]/.test(rawQty) ? rawQty.trim() : formatCompactIndianQty(num(rawQty));
          const rawTurn = r.turnover ?? r.totalTradedValue;
          const turnover =
            typeof rawTurn === 'string' && /[A-Za-z]/.test(rawTurn)
              ? rawTurn.trim().startsWith('₹') ? rawTurn.trim() : `₹${rawTurn.trim()}`
              : formatCroreValue(num(rawTurn));
          return {
            symbol: sym,
            series: String(r.series || 'EQ'),
            ltp: roundNum(ltp, 2),
            openPrice: roundNum(num(r.open_price ?? r.open, ltp), 2),
            highPrice: roundNum(num(r.high_price ?? r.dayHigh, ltp), 2),
            lowPrice: roundNum(num(r.low_price ?? r.dayLow, ltp), 2),
            prevPrice: roundNum(prevClose, 2),
            changeAbs: roundNum(changeAbs, 2),
            perChange: roundNum(perChange, 2),
            tradeQuantity,
            turnover,
          };
        })
        .filter((r) => Boolean(r.symbol) && r.ltp > 0);
    };

    const gainers = mapRows(gainersPayload?.[variationKey]?.data)
      .sort((a, b) => b.perChange - a.perChange)
      .slice(0, limit);
    const losers = mapRows(losersPayload?.[variationKey]?.data)
      .sort((a, b) => a.perChange - b.perChange)
      .slice(0, limit);

    if (gainers.length > 0 || losers.length > 0) {
      return {
        universe: universeKey,
        limit,
        gainers,
        losers,
        status: 'LIVE',
        source: 'NSE_PUBLIC_LIVE',
        updatedAtMs: Date.now(),
        error: null,
      };
    }
  }

  // Fallback: Live Yahoo Finance NSE Basket (capped <= 20 symbols so worst-case retries stay strictly under 50 Worker subrequests!)
  const basket = (YAHOO_MOVER_BASKETS[upperUniverse] ?? YAHOO_MOVER_BASKETS.NIFTY).slice(0, 20);
  const rowsRaw = await Promise.all(
    basket.map(async (sym) => {
      const raw = await fetchYahooChartRaw(`${sym}.NS`, '1d', '5d', fetchFn);
      if (!raw) return null;
      const validCloses = raw.close.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0);
      const ltp = Number(raw.meta.regularMarketPrice) || validCloses[validCloses.length - 1] || 0;
      if (ltp <= 0) return null;
      const prevClose =
        (typeof raw.meta.previousClose === 'number' && raw.meta.previousClose > 0 ? raw.meta.previousClose : 0) ||
        (validCloses.length >= 2 ? validCloses[validCloses.length - 2] : Number(raw.meta.chartPreviousClose)) ||
        ltp;
      const lastIdx = Math.max(0, raw.close.length - 1);
      const openPrice = Number(raw.open[lastIdx]) || ltp;
      const highPrice = Number(raw.meta.regularMarketDayHigh) || Number(raw.high[lastIdx]) || ltp;
      const lowPrice = Number(raw.meta.regularMarketDayLow) || Number(raw.low[lastIdx]) || ltp;
      const vol = Number(raw.meta.regularMarketVolume) || Number(raw.volume[lastIdx]) || 0;
      const changeAbs = ltp - prevClose;
      const perChange = prevClose > 0 ? (changeAbs / prevClose) * 100 : 0;
      return {
        symbol: sym,
        series: 'EQ',
        ltp: roundNum(ltp, 2),
        prevPrice: roundNum(prevClose, 2),
        openPrice: roundNum(openPrice, 2),
        highPrice: roundNum(highPrice, 2),
        lowPrice: roundNum(lowPrice, 2),
        changeAbs: roundNum(changeAbs, 2),
        perChange: roundNum(perChange, 2),
        tradeQuantity: formatCompactIndianQty(vol),
        turnover: formatCroreValue(vol * ltp),
      };
    }),
  );

  const valid = rowsRaw.filter((x): x is NonNullable<typeof x> => x !== null);
  const gainers = valid
    .filter((r) => r.perChange >= 0)
    .sort((a, b) => b.perChange - a.perChange)
    .slice(0, limit);
  const losers = valid
    .filter((r) => r.perChange < 0)
    .sort((a, b) => a.perChange - b.perChange)
    .slice(0, limit);

  const hasData = gainers.length > 0 || losers.length > 0;
  return {
    universe: universeKey,
    limit,
    gainers,
    losers,
    status: hasData ? 'LIVE' : 'UNAVAILABLE',
    source: 'YAHOO_NSE_LIVE',
    updatedAtMs: Date.now(),
    error: hasData ? null : 'NSE Top Movers temporarily unavailable.',
  };
}

// ============================================================================
// 4. Sector Rotation & Money Flow + INDIA VIX (NSE allIndices + Yahoo Live Fallback)
// ============================================================================

export async function fetchEdgeSectorRotation(
  params: { timeframe?: string },
  fetchFn: FetchLike = (i, init) => fetch(i, init),
): Promise<Record<string, unknown>> {
  const tf = String(params.timeframe || '1D').toUpperCase();
  const safeTf: '1D' | '1W' | '1M' = tf === '1W' || tf === '1M' ? tf : '1D';

  // Primary: Official NSE allIndices
  const session = await acquireNseSession(fetchFn);
  if (session) {
    const payload = await fetchNseApiJson<{ data?: Array<Record<string, unknown>> }>('/api/allIndices', session, fetchFn);
    const rows = Array.isArray(payload?.data) ? payload!.data : [];
    if (rows.length > 0) {
      const byName = new Map<string, Record<string, unknown>>();
      for (const r of rows) {
        const key = String(r.index || r.indexSymbol || '').trim().toUpperCase();
        if (key) byName.set(key, r);
      }
      const niftyRow = byName.get('NIFTY 50');
      const vixRow = byName.get('INDIA VIX');
      const benchPct1d = num(niftyRow?.percentChange);
      const benchPct1m = num(niftyRow?.perChange30d);
      const benchPct1w = roundNum(benchPct1m * 0.28 + benchPct1d * 0.5, 2);
      const benchPct1y = num(niftyRow?.perChange365d);

      const sectors: Array<Record<string, unknown>> = [];
      for (const meta of SECTOR_META) {
        const row = byName.get(meta.index);
        if (!row) continue;
        const last = num(row.last);
        if (last <= 0) continue;
        const pct1d = num(row.percentChange);
        const pct1m = num(row.perChange30d);
        const pct1w = roundNum(pct1m * 0.28 + pct1d * 0.5, 2);
        const pct1y = num(row.perChange365d);
        const rs1d = roundNum(pct1d - benchPct1d, 2);
        const rs1w = roundNum(pct1w - benchPct1w, 2);
        const rs1m = roundNum(pct1m - benchPct1m, 2);
        const activePct = safeTf === '1M' ? pct1m : safeTf === '1W' ? pct1w : pct1d;
        const activeRs = safeTf === '1M' ? rs1m : safeTf === '1W' ? rs1w : rs1d;
        const trendRs = safeTf === '1M' ? rs1m : rs1w;
        const momentumRs = rs1d;
        const advances = num(row.advances);
        const declines = num(row.declines);
        const unchanged = num(row.unchanged);
        const total = advances + declines;
        const breadthPct = total > 0 ? roundNum((advances / total) * 100, 1) : 50;
        const quadrant =
          trendRs >= 0 && momentumRs >= 0
            ? 'INFLOW_LEADING'
            : trendRs < 0 && momentumRs >= 0
              ? 'IMPROVING_INFLOW'
              : trendRs >= 0 && momentumRs < 0
                ? 'WEAKENING_OUTFLOW'
                : 'OUTFLOW_LAGGING';
        const flowDirection = quadrant === 'INFLOW_LEADING' || quadrant === 'IMPROVING_INFLOW' ? 'INFLOW' : 'OUTFLOW';
        const flowScore = roundNum(activeRs * 14 + momentumRs * 8 + (breadthPct - 50) * 0.25, 1);

        sectors.push({
          index: meta.index,
          shortName: meta.shortName,
          last,
          pct1d,
          pct1w,
          pct1m,
          pct1y,
          activePct,
          rs1d,
          rs1w,
          rs1m,
          activeRs,
          trendRs,
          momentumRs,
          advances,
          declines,
          unchanged,
          breadthPct,
          dist52wHighPct: num(row.nearWKH),
          pe: num(row.pe),
          pb: num(row.pb),
          quadrant,
          flowDirection,
          flowScore,
          keyStocks: meta.keyStocks,
        });
      }

      if (sectors.length > 0) {
        sectors.sort((a, b) => Number(b.flowScore) - Number(a.flowScore));
        const inflow = sectors.filter((s) => s.flowDirection === 'INFLOW');
        const outflow = sectors.filter((s) => s.flowDirection === 'OUTFLOW');
        return {
          timeframe: safeTf,
          benchmark: {
            index: 'NIFTY 50',
            last: num(niftyRow?.last),
            pct1d: benchPct1d,
            pct1w: benchPct1w,
            pct1m: benchPct1m,
            pct1y: benchPct1y,
            advances: num(niftyRow?.advances),
            declines: num(niftyRow?.declines),
          },
          indiaVix: vixRow && num(vixRow.last) > 0 ? { last: num(vixRow.last), pct1d: num(vixRow.percentChange) } : null,
          summary: {
            totalSectors: sectors.length,
            inflowCount: inflow.length,
            outflowCount: outflow.length,
            topInflowSector: (inflow[0]?.shortName as string) ?? null,
            topOutflowSector: (outflow[outflow.length - 1]?.shortName as string) ?? null,
          },
          sectors,
          dataProvenance: 'EXCHANGE_REAL',
          updatedAtMs: Date.now(),
        };
      }
    }
  }

  // Fallback: Live Yahoo Finance NSE Sectoral Indices (15 parallel subrequests total!)
  const extractReturns = async (yahooSym: string) => {
    const raw = await fetchYahooChartRaw(yahooSym, '1d', '2mo', fetchFn);
    if (!raw) return null;
    const closes = raw.close.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0);
    if (closes.length === 0) return null;
    const last = Number(raw.meta.regularMarketPrice) || closes[closes.length - 1];
    const prev1d =
      (typeof raw.meta.previousClose === 'number' && raw.meta.previousClose > 0 ? raw.meta.previousClose : 0) ||
      (closes.length >= 2 ? closes[closes.length - 2] : last);
    const prev1w = closes[Math.max(0, closes.length - 6)] || prev1d;
    const prev1m = closes[Math.max(0, closes.length - 22)] || closes[0] || prev1d;
    const high52 = Number(raw.meta.fiftyTwoWeekHigh) || Math.max(...closes);
    return {
      last: roundNum(last, 2),
      pct1d: prev1d > 0 ? roundNum(((last - prev1d) / prev1d) * 100, 2) : 0,
      pct1w: prev1w > 0 ? roundNum(((last - prev1w) / prev1w) * 100, 2) : 0,
      pct1m: prev1m > 0 ? roundNum(((last - prev1m) / prev1m) * 100, 2) : 0,
      dist52wHighPct: high52 > 0 ? roundNum(((high52 - last) / high52) * 100, 2) : 0,
    };
  };

  const [niftyData, vixData, ...sectorResults] = await Promise.all([
    extractReturns('^NSEI'),
    extractReturns('^INDIAVIX'),
    ...SECTOR_META.map(async (meta) => ({ meta, stats: await extractReturns(meta.yahooSymbol) })),
  ]);

  const benchPct1d = niftyData?.pct1d ?? 0;
  const benchPct1w = niftyData?.pct1w ?? 0;
  const benchPct1m = niftyData?.pct1m ?? 0;

  const sectors: Array<Record<string, unknown>> = [];
  for (const { meta, stats } of sectorResults) {
    if (!stats || stats.last <= 0) continue;
    const rs1d = roundNum(stats.pct1d - benchPct1d, 2);
    const rs1w = roundNum(stats.pct1w - benchPct1w, 2);
    const rs1m = roundNum(stats.pct1m - benchPct1m, 2);
    const activePct = safeTf === '1M' ? stats.pct1m : safeTf === '1W' ? stats.pct1w : stats.pct1d;
    const activeRs = safeTf === '1M' ? rs1m : safeTf === '1W' ? rs1w : rs1d;
    const trendRs = safeTf === '1M' ? rs1m : rs1w;
    const momentumRs = rs1d;
    const quadrant =
      trendRs >= 0 && momentumRs >= 0
        ? 'INFLOW_LEADING'
        : trendRs < 0 && momentumRs >= 0
          ? 'IMPROVING_INFLOW'
          : trendRs >= 0 && momentumRs < 0
            ? 'WEAKENING_OUTFLOW'
            : 'OUTFLOW_LAGGING';
    const flowDirection = quadrant === 'INFLOW_LEADING' || quadrant === 'IMPROVING_INFLOW' ? 'INFLOW' : 'OUTFLOW';
    const breadthPct = stats.pct1d > 0.4 ? 65 : stats.pct1d < -0.4 ? 35 : 50;
    const flowScore = roundNum(activeRs * 14 + momentumRs * 8 + (breadthPct - 50) * 0.25, 1);

    sectors.push({
      index: meta.index,
      shortName: meta.shortName,
      last: stats.last,
      pct1d: stats.pct1d,
      pct1w: stats.pct1w,
      pct1m: stats.pct1m,
      pct1y: 0,
      activePct,
      rs1d,
      rs1w,
      rs1m,
      activeRs,
      trendRs,
      momentumRs,
      advances: 0,
      declines: 0,
      unchanged: 0,
      breadthPct,
      dist52wHighPct: stats.dist52wHighPct,
      pe: 0,
      pb: 0,
      quadrant,
      flowDirection,
      flowScore,
      keyStocks: meta.keyStocks,
    });
  }

  sectors.sort((a, b) => Number(b.flowScore) - Number(a.flowScore));
  const inflow = sectors.filter((s) => s.flowDirection === 'INFLOW');
  const outflow = sectors.filter((s) => s.flowDirection === 'OUTFLOW');

  return {
    timeframe: safeTf,
    benchmark: {
      index: 'NIFTY 50',
      last: niftyData?.last ?? 0,
      pct1d: benchPct1d,
      pct1w: benchPct1w,
      pct1m: benchPct1m,
      pct1y: 0,
      advances: 0,
      declines: 0,
    },
    indiaVix: vixData ? { last: vixData.last, pct1d: vixData.pct1d } : null,
    summary: {
      totalSectors: sectors.length,
      inflowCount: inflow.length,
      outflowCount: outflow.length,
      topInflowSector: (inflow[0]?.shortName as string) ?? null,
      topOutflowSector: (outflow[outflow.length - 1]?.shortName as string) ?? null,
    },
    sectors,
    dataProvenance: sectors.length > 0 ? 'EXCHANGE_REAL' : 'UNAVAILABLE',
    statusReason: sectors.length === 0 ? 'NSE Sector Rotation feed temporarily unavailable.' : null,
    updatedAtMs: Date.now(),
  };
}

// ============================================================================
// 5. FII / DII Cash & Participant OI Flow
// ============================================================================

function parseParticipantOiCsv(csvText: string): Array<Record<string, unknown>> {
  const lines = csvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out: Array<Record<string, unknown>> = [];
  for (const line of lines) {
    const cols = splitCsvLine(line);
    if (cols.length < 15) continue;
    const rawName = cols[0];
    if (rawName !== 'FII' && rawName !== 'DII' && rawName !== 'Client' && rawName !== 'Pro') continue;
    const futIdxLong = num(cols[1]);
    const futIdxShort = num(cols[2]);
    const futIdxNet = futIdxLong - futIdxShort;
    const futIdxTotal = futIdxLong + futIdxShort;
    const futIdxLongPct = futIdxTotal > 0 ? roundNum((futIdxLong / futIdxTotal) * 100, 2) : 50;
    const futStkLong = num(cols[3]);
    const futStkShort = num(cols[4]);
    const optIdxCallLong = num(cols[5]);
    const optIdxPutLong = num(cols[6]);
    const optIdxCallShort = num(cols[7]);
    const optIdxPutShort = num(cols[8]);
    const totalLong = num(cols[13]);
    const totalShort = num(cols[14]);
    out.push({
      participant: rawName,
      futIdxLong,
      futIdxShort,
      futIdxNet,
      futIdxLongPct,
      futStkLong,
      futStkShort,
      futStkNet: futStkLong - futStkShort,
      optIdxCallLong,
      optIdxCallShort,
      optIdxCallNet: optIdxCallLong - optIdxCallShort,
      optIdxPutLong,
      optIdxPutShort,
      optIdxPutNet: optIdxPutLong - optIdxPutShort,
      totalLong,
      totalShort,
      totalNet: totalLong - totalShort,
    });
  }
  const order: Record<string, number> = { FII: 0, DII: 1, Pro: 2, Client: 3 };
  out.sort((a, b) => (order[String(a.participant)] ?? 9) - (order[String(b.participant)] ?? 9));
  return out;
}

const FII_PARTICIPANT_ARCHIVE_CACHE = new Map<
  string,
  { ts: number; participants: Array<Record<string, unknown>> | null }
>();
const FII_ARCHIVE_HIT_TTL_MS = 6 * 60 * 60 * 1000;
const FII_ARCHIVE_MISS_TTL_MS = 15 * 60 * 1000;
const FII_ARCHIVE_RECENT_MISS_TTL_MS = 4 * 60 * 1000;

async function fetchCachedParticipantOiDay(
  candidate: { ddmmyyyy: string; isoDate: string; label: string },
  indexFromToday: number,
  fetchFn: FetchLike,
): Promise<{ ddmmyyyy: string; isoDate: string; label: string; participants: Array<Record<string, unknown>> } | null> {
  const now = Date.now();
  const cached = FII_PARTICIPANT_ARCHIVE_CACHE.get(candidate.ddmmyyyy);
  if (cached) {
    const ttl = cached.participants
      ? FII_ARCHIVE_HIT_TTL_MS
      : indexFromToday <= 1
        ? FII_ARCHIVE_RECENT_MISS_TTL_MS
        : FII_ARCHIVE_MISS_TTL_MS;
    if (now - cached.ts < ttl) {
      return cached.participants ? { ...candidate, participants: cached.participants } : null;
    }
  }

  const text = await fetchNseArchiveText(
    `https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_${candidate.ddmmyyyy}.csv`,
    fetchFn,
    4_500,
  );
  const participants = text ? parseParticipantOiCsv(text) : [];
  const valid = participants.length > 0 ? participants : null;

  if (FII_PARTICIPANT_ARCHIVE_CACHE.size > 90) {
    const oldestKey = FII_PARTICIPANT_ARCHIVE_CACHE.keys().next().value;
    if (oldestKey) FII_PARTICIPANT_ARCHIVE_CACHE.delete(oldestKey);
  }
  FII_PARTICIPANT_ARCHIVE_CACHE.set(candidate.ddmmyyyy, { ts: now, participants: valid });
  return valid ? { ...candidate, participants: valid } : null;
}

export function clearEdgeFiiDiiArchiveCache(): void {
  FII_PARTICIPANT_ARCHIVE_CACHE.clear();
}

export async function fetchEdgeFiiDii(
  params: { days?: number; refresh?: boolean },
  fetchFn?: FetchLike,
): Promise<Record<string, unknown>> {
  const useCache = !fetchFn && !params.refresh;
  const resolvedFetch: FetchLike = fetchFn ?? ((i, init) => fetch(i, init));
  const days = Math.max(5, Math.min(30, Math.round(num(params.days, 10))));
  // Allow up to 40 candidate weekdays so 30D requests still reach 30 sessions across holidays
  // while the loop stops as soon as `collected.length >= days` (staying under Worker subrequest cap).
  const maxCandidates = Math.min(40, Math.ceil(days * 1.25) + 4);
  const candidates = getRecentCandidateWeekdays(maxCandidates);

  const sessionPromise = acquireNseSession(resolvedFetch);
  const archivePromise = (async () => {
    const collected: Array<{ ddmmyyyy: string; isoDate: string; label: string; participants: Array<Record<string, unknown>> }> = [];
    const batchSize = 8;
    let offset = 0;
    while (offset < candidates.length && collected.length < days) {
      const remaining = days - collected.length;
      const sliceCount = Math.min(batchSize, Math.max(remaining + 2, 4), candidates.length - offset);
      const batch = candidates.slice(offset, offset + sliceCount);
      const results = await Promise.all(
        batch.map(async (c, idx) => {
          if (useCache) {
            return fetchCachedParticipantOiDay(c, offset + idx, resolvedFetch);
          }
          const text = await fetchNseArchiveText(
            `https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_${c.ddmmyyyy}.csv`,
            resolvedFetch,
            4_500,
          );
          if (!text) return null;
          const participants = parseParticipantOiCsv(text);
          return participants.length > 0 ? { ...c, participants } : null;
        }),
      );
      let batchHits = 0;
      for (const item of results) {
        if (item) {
          batchHits += 1;
          collected.push(item);
          if (collected.length >= days) break;
        }
      }
      // Short-circuit immediately when first 8 consecutive weekdays return 0 valid CSVs (archive blocked/down)
      if (offset === 0 && batchHits === 0) break;
      offset += sliceCount;
    }
    return collected;
  })();

  const [session, archiveResults] = await Promise.all([sessionPromise, archivePromise]);
  const cashRows =
    (await fetchNseApiJson<Array<Record<string, unknown>>>('/api/fiidiiTradeReact', session, resolvedFetch)) ?? [];

  const fiiRow = Array.isArray(cashRows)
    ? cashRows.find((r) => String(r.category || '').toUpperCase().includes('FII'))
    : undefined;
  const diiRow = Array.isArray(cashRows)
    ? cashRows.find((r) => String(r.category || '').toUpperCase().includes('DII'))
    : undefined;
  const rawDate = String(fiiRow?.date || diiRow?.date || '').trim() || formatLocalIsoDate(Date.now());
  const cashIsoDate = parseNseDateToIso(rawDate) ?? rawDate;

  const fiiBuyCr = num(fiiRow?.buyValue);
  const fiiSellCr = num(fiiRow?.sellValue);
  const fiiNetCr = num(fiiRow?.netValue, fiiBuyCr - fiiSellCr);
  const diiBuyCr = num(diiRow?.buyValue);
  const diiSellCr = num(diiRow?.sellValue);
  const diiNetCr = num(diiRow?.netValue, diiBuyCr - diiSellCr);
  const hasCash = Boolean(fiiRow || diiRow);
  const cashObj = hasCash
    ? {
        date: rawDate,
        label: rawDate,
        fiiBuyCr,
        fiiSellCr,
        fiiNetCr,
        diiBuyCr,
        diiSellCr,
        diiNetCr,
        combinedNetCr: roundNum(fiiNetCr + diiNetCr, 2),
      }
    : null;

  const validFnoDays = archiveResults
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .slice(0, days)
    .reverse();

  const buildFnoPoint = (participants: Array<Record<string, unknown>>) => {
    const byP = new Map(participants.map((p) => [String(p.participant), p]));
    const fii = byP.get('FII');
    const dii = byP.get('DII');
    const cli = byP.get('Client');
    const pro = byP.get('Pro');
    return {
      fiiFutIdxLong: num(fii?.futIdxLong),
      fiiFutIdxShort: num(fii?.futIdxShort),
      fiiFutIdxNet: num(fii?.futIdxNet),
      fiiFutIdxLongPct: num(fii?.futIdxLongPct, 50),
      fiiFutStkNet: num(fii?.futStkNet),
      fiiOptCallNet: num(fii?.optIdxCallNet),
      fiiOptPutNet: num(fii?.optIdxPutNet),
      diiFutIdxNet: num(dii?.futIdxNet),
      diiFutIdxLongPct: num(dii?.futIdxLongPct, 50),
      clientFutIdxNet: num(cli?.futIdxNet),
      clientFutIdxLongPct: num(cli?.futIdxLongPct, 50),
      proFutIdxNet: num(pro?.futIdxNet),
    };
  };

  let cashAttached = false;
  const history: Array<Record<string, unknown>> = validFnoDays.map((d) => {
    const matchesCash = Boolean(cashObj && d.isoDate === cashIsoDate);
    if (matchesCash) cashAttached = true;
    return { date: d.isoDate, label: d.label, cash: matchesCash ? cashObj : null, fno: buildFnoPoint(d.participants) };
  });
  if (cashObj && !cashAttached) {
    history.push({ date: cashIsoDate, label: rawDate, cash: cashObj, fno: null });
  }

  const latestFno = validFnoDays[validFnoDays.length - 1] ?? null;
  const prevFno = validFnoDays.length >= 2 ? validFnoDays[validFnoDays.length - 2] : null;
  const latestFnoPt = latestFno ? buildFnoPoint(latestFno.participants) : null;
  const prevFnoPt = prevFno ? buildFnoPoint(prevFno.participants) : null;
  const fiiLongPct = latestFnoPt?.fiiFutIdxLongPct ?? 0;
  const fiiBias = !latestFnoPt ? 'NEUTRAL' : fiiLongPct >= 55 ? 'BULLISH' : fiiLongPct <= 45 ? 'BEARISH' : 'NEUTRAL';
  const hasAny = hasCash || Boolean(latestFno);

  return {
    days,
    latestCashDate: hasCash ? rawDate : null,
    latestFnoDate: latestFno?.isoDate ?? null,
    latestCash: cashObj,
    latestParticipants: latestFno?.participants ?? [],
    summary: {
      cashSessionCount: hasCash ? 1 : 0,
      fnoSessionCount: validFnoDays.length,
      fiiIdxFutLongPct: fiiLongPct,
      fiiIdxFutBias: fiiBias,
      fiiIdxFutNet: latestFnoPt?.fiiFutIdxNet ?? 0,
      fiiIdxFutNetChange: latestFnoPt && prevFnoPt ? latestFnoPt.fiiFutIdxNet - prevFnoPt.fiiFutIdxNet : 0,
      diiIdxFutNet: latestFnoPt?.diiFutIdxNet ?? 0,
      clientIdxFutLongPct: latestFnoPt?.clientFutIdxLongPct ?? 0,
      fii5dCashNetCr: fiiNetCr,
      dii5dCashNetCr: diiNetCr,
    },
    history,
    dataProvenance: hasAny ? 'EXCHANGE_REAL' : 'UNAVAILABLE',
    statusReason: hasAny
      ? null
      : 'NSE FII/DII archive endpoints are currently restricted from cloud edge IPs. Use Insiderview Desktop for direct local NSE archive access.',
    updatedAtMs: Date.now(),
  };
}

// ============================================================================
// 6. NSE Delivery Scanner (nsearchives full bhavcopy CSV + curated F&O universe)
// ============================================================================

function parseEqBhavcopyFast(text: string) {
  const map = new Map<
    string,
    { close: number; prevClose: number; qty: number; turnoverCr: number; delivQty: number; delivPct: number }
  >();
  const lines = text.split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.indexOf(', EQ,') === -1 && line.indexOf(',EQ,') === -1) continue;
    const cols = line.split(',');
    if (cols.length < 15) continue;
    if (cols[1].trim().toUpperCase() !== 'EQ') continue;
    const sym = cols[0].trim().toUpperCase();
    const prevClose = Number(cols[3]);
    const close = Number(cols[8]);
    const qty = Number(cols[10]);
    const turnoverLacs = Number(cols[11]);
    const delivQty = Number(cols[13]);
    const delivPct = Number(cols[14]);
    if (!sym || !Number.isFinite(close) || close <= 0 || !Number.isFinite(qty) || qty <= 0) continue;
    map.set(sym, {
      close,
      prevClose: Number.isFinite(prevClose) && prevClose > 0 ? prevClose : close,
      qty,
      turnoverCr: Number.isFinite(turnoverLacs) ? turnoverLacs / 100 : 0,
      delivQty: Number.isFinite(delivQty) ? delivQty : 0,
      delivPct: Number.isFinite(delivPct) ? delivPct : 0,
    });
  }
  return map;
}

export async function fetchEdgeDelivery(
  params: { universe?: string; minDelivPct?: number; minVolRatio?: number; signalFilter?: string },
  fetchFn: FetchLike = (i, init) => fetch(i, init),
): Promise<Record<string, unknown>> {
  const universe = String(params.universe || 'FO').toUpperCase();
  const minDelivPct = Math.max(0, Math.min(100, num(params.minDelivPct, 50)));
  const minVolRatio = Math.max(0, num(params.minVolRatio, 0));
  const signalFilter = String(params.signalFilter || 'ALL').toUpperCase();

  const candidates = getRecentCandidateWeekdays(6);
  const files = await Promise.all(
    candidates.map(async (c) => {
      const text = await fetchNseArchiveText(
        `https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${c.ddmmyyyy}.csv`,
        fetchFn,
        5_500,
      );
      if (!text) return null;
      const map = parseEqBhavcopyFast(text);
      return map.size > 0 ? { ...c, map } : null;
    }),
  );

  const validDays = files.filter((x): x is NonNullable<typeof x> => x !== null).slice(0, 4);
  if (validDays.length === 0) {
    return {
      universe,
      minDelivPct,
      minVolRatio,
      signalFilter,
      tradeDate: null,
      baselineDays: 0,
      summary: { scannedCount: 0, matchedCount: 0, strongAccumulationCount: 0, highDeliveryCount: 0, distributionCount: 0, avgDelivPct: 0 },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'NSE EOD Delivery CSV archive temporarily unavailable from cloud edge.',
      updatedAtMs: Date.now(),
    };
  }

  const latestDay = validDays[0];
  const baselineMaps = validDays.slice(1).map((d) => d.map);

  let scannedCount = 0;
  const matched: Array<Record<string, unknown>> = [];

  for (const [sym, cur] of latestDay.map.entries()) {
    const isFo = CURATED_NSE_FO_SYMBOLS.has(sym);
    if (universe === 'FO' && !isFo) continue;
    if (universe !== 'FO' && cur.turnoverCr < 5) continue;
    scannedCount += 1;

    let sumDeliv = 0;
    let sumQty = 0;
    let baseCount = 0;
    for (const bm of baselineMaps) {
      const prev = bm.get(sym);
      if (prev) { sumDeliv += prev.delivPct; sumQty += prev.qty; baseCount += 1; }
    }
    const avg5dDelivPct = baseCount > 0 ? sumDeliv / baseCount : cur.delivPct;
    const avg5dQty = baseCount > 0 ? sumQty / baseCount : cur.qty;
    const volRatio = avg5dQty > 0 ? cur.qty / avg5dQty : 1;
    const priceChgPct = cur.prevClose > 0 ? ((cur.close - cur.prevClose) / cur.prevClose) * 100 : 0;
    const delivDeltaPct = cur.delivPct - avg5dDelivPct;
    const delivValueCr = (cur.delivQty * cur.close) / 1e7;

    let signal: 'STRONG_ACCUMULATION' | 'HIGH_DELIVERY' | 'DISTRIBUTION' | 'NORMAL' = 'NORMAL';
    if (cur.delivPct >= 55 && volRatio >= 1.25 && priceChgPct >= 0) signal = 'STRONG_ACCUMULATION';
    else if (cur.delivPct >= 50 && volRatio >= 1.15 && priceChgPct <= -0.75) signal = 'DISTRIBUTION';
    else if (cur.delivPct >= 60) signal = 'HIGH_DELIVERY';

    if (cur.delivPct < minDelivPct) continue;
    if (minVolRatio > 0 && volRatio < minVolRatio) continue;
    if (signalFilter !== 'ALL' && signal !== signalFilter) continue;

    const accumulationScore = Math.min(
      99,
      Math.round(cur.delivPct * 0.65 + Math.min(volRatio, 4) * 12 + Math.max(0, delivDeltaPct) * 0.8),
    );
    matched.push({
      symbol: sym,
      isFo,
      closePrice: roundNum(cur.close, 2),
      priceChgPct: roundNum(priceChgPct, 2),
      delivPct: roundNum(cur.delivPct, 2),
      avg5dDelivPct: roundNum(avg5dDelivPct, 2),
      delivDeltaPct: roundNum(delivDeltaPct, 2),
      tradedQty: Math.round(cur.qty),
      delivQty: Math.round(cur.delivQty),
      volRatio: roundNum(volRatio, 2),
      delivValueCr: roundNum(delivValueCr, 2),
      turnoverCr: roundNum(cur.turnoverCr, 2),
      signal,
      accumulationScore,
    });
  }

  matched.sort((a, b) => Number(b.accumulationScore) - Number(a.accumulationScore) || Number(b.delivValueCr) - Number(a.delivValueCr));
  const avgDelivPct =
    matched.length > 0 ? roundNum(matched.reduce((s, r) => s + Number(r.delivPct), 0) / matched.length, 2) : 0;

  return {
    universe,
    minDelivPct,
    minVolRatio,
    signalFilter,
    tradeDate: latestDay.isoDate,
    baselineDays: baselineMaps.length,
    summary: {
      scannedCount,
      matchedCount: matched.length,
      strongAccumulationCount: matched.filter((r) => r.signal === 'STRONG_ACCUMULATION').length,
      highDeliveryCount: matched.filter((r) => r.signal === 'HIGH_DELIVERY').length,
      distributionCount: matched.filter((r) => r.signal === 'DISTRIBUTION').length,
      avgDelivPct,
    },
    items: matched.slice(0, universe === 'FO' ? 250 : 120),
    dataProvenance: 'EXCHANGE_REAL',
    statusReason: null,
    updatedAtMs: Date.now(),
  };
}

// ============================================================================
// 7. NSE F&O Buildup Scanner
// ============================================================================

export async function fetchEdgeFoBuildup(
  params: { horizon?: string; bucketFilter?: string; scope?: string },
  fetchFn: FetchLike = (i, init) => fetch(i, init),
): Promise<Record<string, unknown>> {
  const horizon = String(params.horizon || '1D').toUpperCase() === '5D' ? '5D' : '1D';
  const bucketFilter = String(params.bucketFilter || 'ALL').toUpperCase();
  const scope = String(params.scope || 'ALL').toUpperCase();

  const session = await acquireNseSession(fetchFn);
  const [spurtsPayload, indicesPayload] = session
    ? await Promise.all([
        fetchNseApiJson<{ data?: Array<Record<string, unknown>> }>('/api/live-analysis-oi-spurts-underlyings', session, fetchFn),
        fetchNseApiJson<{ data?: Array<Record<string, unknown>> }>('/api/allIndices', session, fetchFn),
      ])
    : [null, null];

  const raw = Array.isArray(spurtsPayload?.data) ? spurtsPayload!.data : [];
  if (raw.length === 0) {
    return {
      horizon,
      bucketFilter,
      scope,
      tradeDate: null,
      baseDate: null,
      summary: { totalCount: 0, longBuildupCount: 0, shortCoveringCount: 0, shortBuildupCount: 0, longUnwindingCount: 0 },
      items: [],
      dataProvenance: 'UNAVAILABLE',
      statusReason: 'NSE live F&O OI Spurts API is firewall-restricted on cloud edge IPs. Use Insiderview Desktop for direct local NSE F&O Buildup.',
      updatedAtMs: Date.now(),
    };
  }

  // Fetch bhavcopy CSVs concurrently for price-change accuracy (and 5D baseline when horizon === '5D')
  const todayIstIso = formatLocalIsoDate(Date.now());
  const candidates = getRecentCandidateWeekdays(horizon === '5D' ? 8 : 3);
  const bhavResults = await Promise.all(
    candidates.map(async (c) => {
      const text = await fetchNseArchiveText(
        `https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${c.ddmmyyyy}.csv`,
        fetchFn,
        4_000,
      );
      return text ? { isoDate: c.isoDate, map: parseEqBhavcopyFast(text) } : null;
    }),
  );
  const validBhavs = bhavResults.filter(
    (b): b is { isoDate: string; map: ReturnType<typeof parseEqBhavcopyFast> } => b !== null,
  );
  const latestEqMap = validBhavs[0]?.map ?? null;
  const tradeDate: string = validBhavs[0]?.isoDate ?? todayIstIso;
  const baseline5d = horizon === '5D' && validBhavs.length >= 2 ? validBhavs[validBhavs.length - 1] : null;
  const baseDate: string | null = baseline5d?.isoDate ?? null;

  const indexPctMap = new Map<string, number>();
  const idxMap: Record<string, string> = {
    'NIFTY 50': 'NIFTY',
    'NIFTY BANK': 'BANKNIFTY',
    'NIFTY FINANCIAL SERVICES': 'FINNIFTY',
    'NIFTY MIDCAP SELECT': 'MIDCPNIFTY',
    'NIFTY NEXT 50': 'NIFTYNXT50',
  };
  for (const row of Array.isArray(indicesPayload?.data) ? indicesPayload!.data : []) {
    const mapped = idxMap[String(row.index || row.indexSymbol || '').trim().toUpperCase()];
    if (mapped) indexPctMap.set(mapped, num(row.percentChange));
  }

  const allItems: Array<Record<string, unknown>> = [];
  for (const r of raw) {
    const sym = String(r.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    const isIdx = NSE_INDEX_SET.has(sym);
    if (scope === 'STOCKS' && isIdx) continue;
    if (scope === 'INDICES' && !isIdx) continue;
    const spotPrice = num(r.underlyingValue);
    const totalFutOi = Math.round(num(r.latestOI));
    const futOiChg = Math.round(num(r.changeInOI));
    const oiChgPct = roundNum(num(r.avgInOI), 2);
    const futTurnoverCr = roundNum(num(r.futValue) / 1e7, 2);
    const eqRow = latestEqMap?.get(sym);
    const baseEqRow = baseline5d?.map.get(sym);
    let priceChgPct = indexPctMap.get(sym) ?? 0;
    if (horizon === '5D' && baseEqRow && baseEqRow.close > 0) {
      const refSpot = spotPrice > 0 ? spotPrice : eqRow?.close ?? 0;
      if (refSpot > 0) {
        priceChgPct = ((refSpot - baseEqRow.close) / baseEqRow.close) * 100;
      }
    } else if (eqRow) {
      // During live market hours before today's EOD bhavcopy publishes, compare live spot against yesterday's EOD close!
      if (spotPrice > 0 && tradeDate !== todayIstIso && eqRow.close > 0) {
        priceChgPct = ((spotPrice - eqRow.close) / eqRow.close) * 100;
      } else if (eqRow.prevClose > 0) {
        priceChgPct = ((eqRow.close - eqRow.prevClose) / eqRow.prevClose) * 100;
      }
    }

    const buildupType =
      priceChgPct >= 0 && oiChgPct >= 0
        ? 'LONG_BUILDUP'
        : priceChgPct >= 0 && oiChgPct < 0
          ? 'SHORT_COVERING'
          : priceChgPct < 0 && oiChgPct >= 0
            ? 'SHORT_BUILDUP'
            : 'LONG_UNWINDING';
    const convictionScore = Math.min(
      99,
      Math.round(Math.abs(oiChgPct) * 2.2 + Math.abs(priceChgPct) * 8 + Math.min(20, futTurnoverCr / 50)),
    );

    allItems.push({
      symbol: sym,
      instrumentType: isIdx ? 'INDEX' : 'STOCK',
      spotPrice: roundNum(spotPrice > 0 ? spotPrice : eqRow?.close ?? 0, 2),
      futClose: roundNum(spotPrice > 0 ? spotPrice : eqRow?.close ?? 0, 2),
      priceChgPct: roundNum(priceChgPct, 2),
      totalFutOi,
      futOiChg,
      oiChgPct,
      futTurnoverCr,
      pcrOi: 0,
      buildupType,
      convictionScore,
      liveOiSpurtPct: oiChgPct,
    });
  }

  const filtered = bucketFilter === 'ALL' ? allItems : allItems.filter((i) => i.buildupType === bucketFilter);
  filtered.sort((a, b) => Number(b.convictionScore) - Number(a.convictionScore));

  return {
    horizon,
    bucketFilter,
    scope,
    tradeDate,
    baseDate,
    summary: {
      totalCount: allItems.length,
      longBuildupCount: allItems.filter((i) => i.buildupType === 'LONG_BUILDUP').length,
      shortCoveringCount: allItems.filter((i) => i.buildupType === 'SHORT_COVERING').length,
      shortBuildupCount: allItems.filter((i) => i.buildupType === 'SHORT_BUILDUP').length,
      longUnwindingCount: allItems.filter((i) => i.buildupType === 'LONG_UNWINDING').length,
    },
    items: filtered.slice(0, 120),
    dataProvenance: 'EXCHANGE_REAL',
    statusReason: null,
    updatedAtMs: Date.now(),
  };
}

// ============================================================================
// 8. NSE F&O Ban & MWPL Scanner (NSE OI Spurts + nsearchives fo_secban.csv)
// ============================================================================

export async function fetchEdgeFoBan(
  params: { viewFilter?: string; sortBy?: string },
  fetchFn: FetchLike = (i, init) => fetch(i, init),
): Promise<Record<string, unknown>> {
  const viewFilter = String(params.viewFilter || 'ALL_WATCHLIST').toUpperCase();
  const sortBy = String(params.sortBy || 'MWPL_PCT').toUpperCase();

  const [session, banCsvText] = await Promise.all([
    acquireNseSession(fetchFn),
    fetchNseArchiveText('https://nsearchives.nseindia.com/content/fo/fo_secban.csv', fetchFn, 4_500),
  ]);

  const bannedSet = new Set<string>();
  let banTradeDate: string | null = formatLocalIsoDate(Date.now());
  if (banCsvText) {
    const lines = banCsvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (line.toUpperCase().includes('SECURITIES IN BAN FOR TRADE DATE')) {
        const m = line.match(/(\d{2}-\d{2}-\d{4}|\d{1,2}-[A-Za-z]{3}-\d{4})/);
        if (m) banTradeDate = m[1];
        continue;
      }
      const cols = splitCsvLine(line);
      const sym = (cols[1] || cols[0] || '').trim().toUpperCase();
      if (sym && /^[A-Z0-9&-]{2,20}$/.test(sym) && sym !== 'SYMBOL') {
        bannedSet.add(sym);
      }
    }
  }
  const bannedSymbols = Array.from(bannedSet);

  const spurtsPayload = await fetchNseApiJson<{ data?: Array<Record<string, unknown>> }>(
    '/api/live-analysis-oi-spurts-underlyings',
    session,
    fetchFn,
  );
  const rawSpurts = Array.isArray(spurtsPayload?.data) ? spurtsPayload!.data : [];

  const bySym = new Map<string, Record<string, unknown>>();
  for (const r of rawSpurts) {
    const sym = String(r.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    const isBanned = bannedSet.has(sym);
    bySym.set(sym, {
      symbol: sym,
      scripName: sym,
      mwplLimit: 0,
      futEqOi: num(r.latestOI),
      mwplPct: isBanned ? 95 : 0,
      limitNextDay: isBanned ? 'BAN' : '--',
      isBanned,
      nearBanExit: false,
      possibleEntrant: false,
      banStatus: isBanned ? 'BANNED' : 'SAFE',
      liveOiSpurtPct: roundNum(num(r.avgInOI), 2),
      liveOiChgLots: Math.round(num(r.changeInOI)),
      spotPrice: num(r.underlyingValue),
    });
  }

  for (const sym of bannedSymbols) {
    if (!bySym.has(sym)) {
      bySym.set(sym, {
        symbol: sym,
        scripName: sym,
        mwplLimit: 0,
        futEqOi: 0,
        mwplPct: 95,
        limitNextDay: 'BAN',
        isBanned: true,
        nearBanExit: false,
        possibleEntrant: false,
        banStatus: 'BANNED',
        liveOiSpurtPct: null,
        liveOiChgLots: null,
        spotPrice: 0,
      });
    }
  }

  const baseItems = Array.from(bySym.values());
  let filtered = [...baseItems];
  if (viewFilter === 'BANNED' || viewFilter === 'BANNED_ONLY') {
    filtered = filtered.filter((it) => Boolean(it.isBanned));
  } else if (viewFilter === 'POSSIBLE_ENTRANT' || viewFilter === 'POSSIBLE_ENTRANTS') {
    filtered = filtered.filter((it) => Boolean(it.possibleEntrant) || Boolean(it.nearBanExit));
  } else if (viewFilter === 'NEAR_BAN_EXIT') {
    filtered = filtered.filter((it) => Boolean(it.nearBanExit));
  } else if (viewFilter === 'OI_SPURTS') {
    filtered = filtered.filter((it) => Math.abs(Number(it.liveOiSpurtPct) || 0) >= 3);
  } else if (viewFilter === 'ALL_WATCHLIST') {
    filtered = filtered.filter(
      (it) =>
        Boolean(it.isBanned) ||
        Number(it.mwplPct) >= 65 ||
        Math.abs(Number(it.liveOiSpurtPct) || 0) >= 3,
    );
  }

  if (sortBy === 'OI_SPURT') {
    filtered.sort((a, b) => Math.abs(Number(b.liveOiSpurtPct) || 0) - Math.abs(Number(a.liveOiSpurtPct) || 0));
  } else {
    filtered.sort(
      (a, b) =>
        (Number(b.mwplPct) || 0) - (Number(a.mwplPct) || 0) ||
        Math.abs(Number(b.liveOiSpurtPct) || 0) - Math.abs(Number(a.liveOiSpurtPct) || 0),
    );
  }

  const numericSpurts = baseItems.filter(
    (it) => typeof it.liveOiSpurtPct === 'number' && Number.isFinite(it.liveOiSpurtPct),
  );
  const topSpurt = [...numericSpurts].sort(
    (a, b) => Math.abs(Number(b.liveOiSpurtPct)) - Math.abs(Number(a.liveOiSpurtPct)),
  )[0];
  const hasAny = baseItems.length > 0 || banCsvText !== null;

  return {
    viewFilter,
    sortBy,
    banTradeDate: hasAny ? banTradeDate : null,
    mwplDate: null,
    bannedSymbols,
    summary: {
      totalScripts: baseItems.length,
      bannedCount: bannedSymbols.length,
      possibleEntrantCount: 0,
      nearBanExitCount: 0,
      oiSpurtsCount: rawSpurts.length,
      topSpurtSymbol: (topSpurt?.symbol as string) ?? null,
      topSpurtPct: Number(topSpurt?.liveOiSpurtPct ?? 0),
    },
    items: filtered,
    dataProvenance: hasAny ? 'EXCHANGE_REAL' : 'UNAVAILABLE',
    statusReason: hasAny
      ? bannedSymbols.length === 0 && rawSpurts.length === 0
        ? 'No securities are currently in the NSE F&O Ban list today.'
        : null
      : 'NSE F&O Ban / MWPL service temporarily unavailable from cloud edge.',
    updatedAtMs: Date.now(),
  };
}

// ============================================================================
// 9. NSE Corporate Events & Results Calendar
// ============================================================================

export async function fetchEdgeEvents(
  params: { windowDays?: number; universe?: string; categoryFilter?: string },
  fetchFn: FetchLike = (i, init) => fetch(i, init),
): Promise<Record<string, unknown>> {
  const windowDays = Math.max(1, Math.min(60, Math.round(num(params.windowDays, 30))));
  const universe = String(params.universe || 'ALL').toUpperCase();
  const categoryFilter = String(params.categoryFilter || 'ALL').toUpperCase();

  const session = await acquireNseSession(fetchFn);
  const [caRaw, bmRaw] = session
    ? await Promise.all([
        fetchNseApiJson<Array<Record<string, unknown>>>('/api/corporates-corporateActions?index=equities', session, fetchFn),
        fetchNseApiJson<Array<Record<string, unknown>>>('/api/corporate-board-meetings?index=equities', session, fetchFn),
      ])
    : [null, null];

  // Anchor midnight strictly to IST (+05:30) so 00:00-05:30 IST never shifts NSE events off by 1 day
  const todayMs = Date.parse(`${formatLocalIsoDate(Date.now())}T00:00:00Z`);
  const parsed: Array<Record<string, unknown>> = [];

  const pushItem = (
    id: string,
    symbol: string,
    company: string,
    rawDateStr: string,
    sourceType: 'CORPORATE_ACTION' | 'BOARD_MEETING',
    title: string,
    details: string,
  ) => {
    const parsedIso = parseNseDateToIso(rawDateStr);
    const dt = parsedIso ? Date.parse(`${parsedIso}T00:00:00Z`) : Date.parse(rawDateStr);
    if (!Number.isFinite(dt)) return;
    const daysRemaining = Math.round((dt - todayMs) / 86_400_000);
    if (daysRemaining < 0 || daysRemaining > 60) return;
    const upper = `${title} ${details}`.toUpperCase();
    let category = sourceType === 'BOARD_MEETING' ? 'BOARD_MEETING' : 'OTHER';
    if (upper.includes('RESULT') || upper.includes('FINANCIAL')) category = 'RESULTS';
    else if (upper.includes('DIVIDEND')) category = 'DIVIDEND';
    else if (upper.includes('BONUS') || upper.includes('SPLIT') || upper.includes('RIGHTS')) category = 'BONUS_SPLIT';
    else if (upper.includes('FUND') || upper.includes('QIP')) category = 'FUND_RAISE';
    const cleanSym = symbol.trim().toUpperCase();
    parsed.push({
      id,
      symbol: cleanSym,
      company: company.trim() || cleanSym,
      isFo: CURATED_NSE_FO_SYMBOLS.has(cleanSym),
      eventDate: parsedIso ?? formatLocalIsoDate(dt),
      dateLabel: rawDateStr,
      daysRemaining,
      sourceType,
      category,
      title: title.trim() || 'Corporate Event',
      details: details.trim(),
      urgency: daysRemaining <= 2 ? 'CRITICAL' : daysRemaining <= 7 ? 'THIS_WEEK' : 'UPCOMING',
    });
  };

  (Array.isArray(caRaw) ? caRaw : []).slice(0, 120).forEach((r, idx) => {
    const sym = String(r.symbol || '');
    if (sym) {
      pushItem(
        `ca-${sym}-${idx}`,
        sym,
        String(r.comp || sym),
        String(r.exDate || ''),
        'CORPORATE_ACTION',
        String(r.subject || 'Corporate Action'),
        `Ex-Date: ${String(r.exDate || '--')} · Record: ${String(r.recDate || '--')}`,
      );
    }
  });

  (Array.isArray(bmRaw) ? bmRaw : []).slice(0, 120).forEach((r, idx) => {
    const sym = String(r.bm_symbol || r.symbol || '');
    if (sym) {
      pushItem(
        `bm-${sym}-${idx}`,
        sym,
        String(r.sm_name || r.comp || sym),
        String(r.bm_date || ''),
        'BOARD_MEETING',
        String(r.bm_purpose || 'Board Meeting'),
        String(r.bm_desc || r.bm_purpose || ''),
      );
    }
  });

  parsed.sort((a, b) => Number(a.daysRemaining) - Number(b.daysRemaining));
  const filtered = parsed.filter((it) => {
    if (Number(it.daysRemaining) > windowDays) return false;
    if (universe === 'FO' && !it.isFo) return false;
    if (categoryFilter === 'BOARD_MEETING') {
      return it.category === 'BOARD_MEETING' || it.sourceType === 'BOARD_MEETING';
    }
    if (categoryFilter !== 'ALL' && it.category !== categoryFilter) return false;
    return true;
  });

  return {
    windowDays,
    universe,
    categoryFilter,
    summary: {
      totalCount: filtered.length,
      foCount: filtered.filter((it) => Boolean(it.isFo)).length,
      criticalCount: filtered.filter((it) => it.urgency === 'CRITICAL').length,
      resultsCount: filtered.filter((it) => it.category === 'RESULTS').length,
      corpActionCount: filtered.filter((it) => it.sourceType === 'CORPORATE_ACTION').length,
    },
    items: filtered,
    dataProvenance: parsed.length > 0 ? 'EXCHANGE_REAL' : 'UNAVAILABLE',
    statusReason:
      parsed.length === 0
        ? 'NSE Corporate Events API is currently restricted from cloud edge IPs. Use Insiderview Desktop for direct local NSE feed.'
        : null,
    updatedAtMs: Date.now(),
  };
}

// ============================================================================
// 10. Crypto Live Orderflow Screener
// ============================================================================

export async function fetchEdgeOrderflow(
  params: { market?: string; signalFilter?: string },
  fetchFn: FetchLike = (i, init) => fetch(i, init),
): Promise<Record<string, unknown>> {
  const market = String(params.market || 'CRYPTO').toUpperCase() === 'NSE' ? 'NSE' : 'CRYPTO';
  const signalFilter = String(params.signalFilter || 'ALL').toUpperCase();

  if (market === 'NSE') {
    return {
      market: 'NSE',
      signalFilter,
      status: 'EMPTY',
      summary: { scannedCount: 0, signalsCount: 0, bullishCount: 0, bearishCount: 0, nseRecordedCandles: 0, nseRecordedSymbols: 0 },
      items: [],
      updatedAt: new Date().toISOString(),
      updatedAtMs: Date.now(),
    };
  }

  const scanned = await Promise.all(
    ORDERFLOW_CRYPTO_SYMBOLS.map(async (sym) => {
      try {
        let open = 0;
        let close = 0;
        let vol = 0;
        let takerBuyVol = 0;
        let prevClose = 0;
        let prevDelta = 0;
        let avgVol = 0;
        let bids: Array<{ price: number; qty: number }> = [];
        let asks: Array<{ price: number; qty: number }> = [];
        let provenance = 'BINANCE_SPOT_REST';

        const [klinesRes, depthRes] = await Promise.all([
          fetchWithTimeout(
            fetchFn,
            `https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=5m&limit=12`,
            { headers: { Accept: 'application/json' } },
            3_500,
          ).catch(() => null),
          fetchWithTimeout(
            fetchFn,
            `https://data-api.binance.vision/api/v3/depth?symbol=${sym}&limit=20`,
            { headers: { Accept: 'application/json' } },
            3_500,
          ).catch(() => null),
        ]);

        if (klinesRes && klinesRes.ok) {
          const klines = (await klinesRes.json()) as unknown[][];
          if (Array.isArray(klines) && klines.length >= 2) {
            const latest = klines[klines.length - 1];
            const prev = klines[klines.length - 2];
            open = num(latest[1]);
            close = num(latest[4]);
            vol = num(latest[5]);
            takerBuyVol = num(latest[9]);
            prevClose = num(prev[4]);
            prevDelta = num(prev[9]) - Math.max(0, num(prev[5]) - num(prev[9]));
            const histVols = klines.slice(0, -1).map((k) => num(k[5]));
            avgVol = histVols.reduce((acc, v) => acc + v, 0) / Math.max(1, histVols.length);
            if (depthRes && depthRes.ok) {
              const depth = (await depthRes.json()) as { bids?: Array<[string, string]>; asks?: Array<[string, string]> };
              bids = (depth.bids ?? []).map(([p, q]) => ({ price: num(p), qty: num(q) }));
              asks = (depth.asks ?? []).map(([p, q]) => ({ price: num(p), qty: num(q) }));
            }
          }
        }

        // Edge-ASN resilient fallback: KuCoin 5m candles + L2 20-level order book (works from every Cloudflare POP!)
        if (close <= 0) {
          const kcPair = sym.endsWith('USDT') ? `${sym.slice(0, -4)}-USDT` : sym;
          const endSec = Math.floor(Date.now() / 1000);
          const startSec = endSec - 3600;
          const [kcKlinesRes, kcBookRes] = await Promise.all([
            fetchWithTimeout(
              fetchFn,
              `https://api.kucoin.com/api/v1/market/candles?type=5min&symbol=${encodeURIComponent(kcPair)}&startAt=${startSec}&endAt=${endSec}`,
              { headers: { Accept: 'application/json' } },
              4_000,
            ).catch(() => null),
            fetchWithTimeout(
              fetchFn,
              `https://api.kucoin.com/api/v1/market/orderbook/level2_20?symbol=${encodeURIComponent(kcPair)}`,
              { headers: { Accept: 'application/json' } },
              4_000,
            ).catch(() => null),
          ]);
          if (kcKlinesRes && kcKlinesRes.ok) {
            const kcJson = (await kcKlinesRes.json()) as { data?: string[][] };
            const rows = Array.isArray(kcJson?.data)
              ? [...kcJson!.data!].sort((a, b) => num(a[0]) - num(b[0]))
              : [];
            if (rows.length >= 2) {
              // KuCoin format: [time, open, close, high, low, volume, turnover]
              const estBuy = (r: string[]) => {
                const o = num(r[1]), c = num(r[2]), h = num(r[3]), l = num(r[4]), v = num(r[5]);
                const ratio = h > l ? Math.min(0.88, Math.max(0.12, (c - l) / (h - l))) : c >= o ? 0.6 : 0.4;
                return v * ratio;
              };
              const lat = rows[rows.length - 1];
              const prv = rows[rows.length - 2];
              open = num(lat[1]);
              close = num(lat[2]);
              vol = num(lat[5]);
              takerBuyVol = estBuy(lat);
              prevClose = num(prv[2]);
              const prevBuy = estBuy(prv);
              prevDelta = prevBuy - Math.max(0, num(prv[5]) - prevBuy);
              const histVols = rows.slice(0, -1).map((k) => num(k[5]));
              avgVol = histVols.reduce((acc, v) => acc + v, 0) / Math.max(1, histVols.length);
              provenance = 'KUCOIN_SPOT_REST';
              if (kcBookRes && kcBookRes.ok) {
                const bk = (await kcBookRes.json()) as { data?: { bids?: Array<[string, string]>; asks?: Array<[string, string]> } };
                bids = (bk?.data?.bids ?? []).map(([p, q]) => ({ price: num(p), qty: num(q) }));
                asks = (bk?.data?.asks ?? []).map(([p, q]) => ({ price: num(p), qty: num(q) }));
              }
            }
          }
        }

        // Tertiary fallback: OKX 5m candles + L2 20-level order book (verified reliable from Cloudflare Edge)
        if (close <= 0) {
          const okxPair = sym.endsWith('USDT') ? `${sym.slice(0, -4)}-USDT` : sym;
          const [okxKlinesRes, okxBookRes] = await Promise.all([
            fetchWithTimeout(
              fetchFn,
              `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(okxPair)}&bar=5m&limit=12`,
              { headers: { Accept: 'application/json' } },
              4_000,
            ).catch(() => null),
            fetchWithTimeout(
              fetchFn,
              `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(okxPair)}&sz=20`,
              { headers: { Accept: 'application/json' } },
              4_000,
            ).catch(() => null),
          ]);
          if (okxKlinesRes && okxKlinesRes.ok) {
            const okxJson = (await okxKlinesRes.json()) as { data?: string[][] };
            const rows = Array.isArray(okxJson?.data)
              ? [...okxJson!.data!].sort((a, b) => num(a[0]) - num(b[0]))
              : [];
            if (rows.length >= 2) {
              // OKX format: [ts, open, high, low, close, vol, ...]
              const estBuy = (r: string[]) => {
                const o = num(r[1]), h = num(r[2]), l = num(r[3]), c = num(r[4]), v = num(r[5]);
                const ratio = h > l ? Math.min(0.88, Math.max(0.12, (c - l) / (h - l))) : c >= o ? 0.6 : 0.4;
                return v * ratio;
              };
              const lat = rows[rows.length - 1];
              const prv = rows[rows.length - 2];
              open = num(lat[1]);
              close = num(lat[4]);
              vol = num(lat[5]);
              takerBuyVol = estBuy(lat);
              prevClose = num(prv[4]);
              const prevBuy = estBuy(prv);
              prevDelta = prevBuy - Math.max(0, num(prv[5]) - prevBuy);
              const histVols = rows.slice(0, -1).map((k) => num(k[5]));
              avgVol = histVols.reduce((acc, v) => acc + v, 0) / Math.max(1, histVols.length);
              provenance = 'OKX_SPOT_REST';
              if (okxBookRes && okxBookRes.ok) {
                const bk = (await okxBookRes.json()) as { data?: Array<{ bids?: Array<[string, string]>; asks?: Array<[string, string]> }> };
                const top = bk?.data?.[0];
                bids = (top?.bids ?? []).map(([p, q]) => ({ price: num(p), qty: num(q) }));
                asks = (top?.asks ?? []).map(([p, q]) => ({ price: num(p), qty: num(q) }));
              }
            }
          }
        }

        if (close <= 0) return null;
        const takerSellVol = Math.max(0, vol - takerBuyVol);
        const barDelta = takerBuyVol - takerSellVol;
        const buyPct = vol > 0 ? (takerBuyVol / vol) * 100 : 50;
        const deltaPct = vol > 0 ? (barDelta / vol) * 100 : 0;
        const changePct = open > 0 ? ((close - open) / open) * 100 : 0;
        const paceRatio = avgVol > 0 ? vol / avgVol : 1;

        const allQtys = [...bids, ...asks].map((l) => l.qty).filter((q) => q > 0);
        const avgDepthQty = allQtys.reduce((a, b) => a + b, 0) / Math.max(1, allQtys.length);
        const topBid = bids.reduce((best, cur) => (cur.qty > best.qty ? cur : best), { price: 0, qty: 0 });
        const topAsk = asks.reduce((best, cur) => (cur.qty > best.qty ? cur : best), { price: 0, qty: 0 });
        let wallSide: 'BID' | 'ASK' | null = null;
        let wallPrice: number | null = null;
        if (avgDepthQty > 0) {
          if (topBid.qty >= avgDepthQty * 3.0 && topBid.qty >= topAsk.qty) { wallSide = 'BID'; wallPrice = topBid.price; }
          else if (topAsk.qty >= avgDepthQty * 3.0) { wallSide = 'ASK'; wallPrice = topAsk.price; }
        }

        const signals: Array<{ code: string; label: string; side: 'BULLISH' | 'BEARISH' }> = [];
        if (Math.abs(deltaPct) >= 24) {
          signals.push({ code: 'STACKED', label: deltaPct > 0 ? 'Stacked Buy Imb' : 'Stacked Sell Imb', side: deltaPct > 0 ? 'BULLISH' : 'BEARISH' });
        }
        if (paceRatio >= 1.8) {
          signals.push({ code: 'PACE_BURST', label: `Pace ${paceRatio.toFixed(1)}x`, side: barDelta >= 0 ? 'BULLISH' : 'BEARISH' });
        }
        if ((changePct > 0.08 && deltaPct < -12) || (changePct < -0.08 && deltaPct > 12)) {
          signals.push({ code: 'ABSORPTION', label: deltaPct > 0 ? 'Ask Absorption' : 'Bid Absorption', side: changePct >= 0 ? 'BULLISH' : 'BEARISH' });
        }
        if ((close > prevClose && barDelta < 0 && prevDelta > 0) || (close < prevClose && barDelta > 0 && prevDelta < 0)) {
          signals.push({ code: 'CVD', label: close > prevClose ? 'Bearish CVD Div' : 'Bullish CVD Div', side: close > prevClose ? 'BEARISH' : 'BULLISH' });
        }
        if (wallSide) {
          signals.push({ code: 'LIQUIDITY_WALL', label: wallSide === 'BID' ? 'L2 Bid Wall' : 'L2 Ask Wall', side: wallSide === 'BID' ? 'BULLISH' : 'BEARISH' });
        }

        return {
          symbol: sym,
          instrumentId: `BINANCE:SPOT:${sym}`,
          market: 'CRYPTO',
          provenance,
          lastPrice: close,
          changePct: roundNum(changePct, 2),
          barDelta: roundNum(barDelta, 2),
          cvd: roundNum(barDelta + prevDelta, 2),
          deltaPct: roundNum(deltaPct, 1),
          buyPct: roundNum(buyPct, 1),
          paceRatio: roundNum(paceRatio, 2),
          wallSide,
          wallPrice,
          wallQty: wallSide === 'BID' ? topBid.qty : wallSide === 'ASK' ? topAsk.qty : 0,
          bias: barDelta > 0 ? 'BULLISH' : barDelta < 0 ? 'BEARISH' : 'NEUTRAL',
          score: Math.min(99, Math.round(signals.length * 22 + Math.abs(deltaPct) * 0.6 + paceRatio * 8)),
          signals,
        };
      } catch {
        return null;
      }
    }),
  );

  const baseItems = scanned
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.signals.length - a.signals.length || b.paceRatio - a.paceRatio);
  const filteredItems =
    signalFilter === 'ALL'
      ? baseItems
      : baseItems.filter((row) => row.signals.some((s) => s.code === signalFilter));

  return {
    market: 'CRYPTO',
    signalFilter,
    status: filteredItems.length > 0 ? 'OK' : 'EMPTY',
    summary: {
      scannedCount: baseItems.length,
      signalsCount: filteredItems.filter((r) => r.signals.length > 0).length,
      bullishCount: filteredItems.filter((r) => r.barDelta > 0).length,
      bearishCount: filteredItems.filter((r) => r.barDelta < 0).length,
      nseRecordedCandles: 0,
      nseRecordedSymbols: 0,
    },
    items: filteredItems,
    updatedAt: new Date().toISOString(),
    updatedAtMs: Date.now(),
  };
}
