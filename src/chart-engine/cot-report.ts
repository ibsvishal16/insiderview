/**
 * Official CFTC Commitments of Traders (COT) Institutional Positioning Engine.
 *
 * Combines official CFTC Public Reporting Open Data datasets (zero API key):
 * 1. Legacy Futures Only (`6dca-aqww`): Non-Commercial (Large Specs), Commercial (Hedgers), Non-Reportable (Retail)
 * 2. Disaggregated Futures Only (`72hh-3qpy` — Commodities): Managed Money, Producer/Merchant, Swap Dealers
 * 3. Traders in Financial Futures / TFF (`gpe5-46if` — FX, Indices, Crypto): Leveraged Funds, Asset Managers, Dealers
 *
 * Computes rolling COT Index (0–100% over 26W / 52W / 3Y), Week-over-Week net flow deltas,
 * Long/Short concentration, Open Interest % share, Extreme Crowding signals, and symbol-to-market resolution.
 */

export type CotReportMode = 'legacy' | 'institutional';
export type CotDisplayMetric = 'net' | 'cot_index';
export type CotLookbackWeeks = 26 | 52 | 156;
export type CotMarketCategory = 'COMMODITIES' | 'FOREX' | 'CRYPTO' | 'INDICES';
export type CotInstitutionalModel = 'disaggregated' | 'tff';

export type CotSentimentBias =
  | 'EXTREME_BULLISH'
  | 'BULLISH'
  | 'NEUTRAL'
  | 'BEARISH'
  | 'EXTREME_BEARISH';

export type CotFlowRegime =
  | 'FRESH_ACCUMULATION'
  | 'SHORT_COVERING'
  | 'FRESH_DISTRIBUTION'
  | 'LONG_LIQUIDATION'
  | 'FLAT';

export type CotAlignmentStatus =
  | 'ALIGNED_BULLISH'
  | 'ALIGNED_BEARISH'
  | 'DIVERGENT'
  | 'SMART_MONEY_FLOOR'
  | 'SMART_MONEY_CEILING'
  | 'NEUTRAL';

export type CotPlaybookAction =
  | 'BUY_DIPS'
  | 'BUY_PULLBACK_CROWDED'
  | 'SELL_RALLIES'
  | 'SELL_RALLY_CROWDED'
  | 'MIXED_WAIT';

export interface CotPairBiasItem {
  pair: string;
  label: string;
  category: CotMarketCategory;
  /** Primary futures contract ID to inspect in the deep-dive chart */
  primaryMarketId: string;
  baseMarketId: string;
  quoteMarketId?: string;
  inverted: boolean;
  /** Pair-level directional institutional conviction (-100 strong bearish .. +100 strong bullish) */
  score: number;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  playbook: CotPlaybookAction;
  flowRegime: CotFlowRegime;
  alignment: CotAlignmentStatus;
  crowded: 'LONG' | 'SHORT' | null;
  /** Effective COT Index aligned to the pair's direction (0..100, >85 = crowded long, <15 = crowded short) */
  effectiveCotIndex: number;
  /** Pair-aligned weekly net flow delta (inverted for USDJPY/USDCAD/USDCHF) */
  wowDelta: number;
  legSummary: string;
  rationale: string;
}

export interface CotMarketDefinition {
  id: string;
  cftcCode: string;
  name: string;
  shortLabel: string;
  defaultChartSymbol: string;
  exchange: string;
  category: CotMarketCategory;
  instModel: CotInstitutionalModel;
}

export interface CotWeeklyPoint {
  date: string; // YYYY-MM-DD
  timeMs: number;
  openInterest: number;
  // Legacy Futures Only
  nonCommLong: number;
  nonCommShort: number;
  nonCommNet: number;
  commLong: number;
  commShort: number;
  commNet: number;
  nonReptLong: number;
  nonReptShort: number;
  nonReptNet: number;
  // Institutional (TFF for FX/Indices/Crypto, Disaggregated for Commodities)
  instModel?: CotInstitutionalModel;
  /** Leveraged Funds (TFF) or Managed Money (Disaggregated) */
  fundLong?: number;
  fundShort?: number;
  fundNet?: number;
  /** Asset Managers (TFF) or Producer/Merchant (Disaggregated) */
  assetOrProdLong?: number;
  assetOrProdShort?: number;
  assetOrProdNet?: number;
  /** Dealer/Intermediary (TFF) or Swap Dealers (Disaggregated) */
  dealerOrSwapLong?: number;
  dealerOrSwapShort?: number;
  dealerOrSwapNet?: number;
}

export interface CotMarketData {
  market: CotMarketDefinition;
  weeks: CotWeeklyPoint[]; // Chronological ascending (oldest -> newest)
}

export interface CotReportFeedResponse {
  markets: CotMarketData[];
  latestReportDate: string | null;
  source: 'CFTC_LIVE' | 'UNAVAILABLE';
  updatedAtMs: number;
}

export interface CotSeriesMeta {
  primaryLabel: string;
  primaryShort: string;
  primaryColor: string;
  secondaryLabel: string;
  secondaryShort: string;
  secondaryColor: string;
  tertiaryLabel: string;
  tertiaryShort: string;
  tertiaryColor: string;
}

export interface CotExtractedGroups {
  pLong: number;
  pShort: number;
  pNet: number;
  sLong: number;
  sShort: number;
  sNet: number;
  tLong: number;
  tShort: number;
  tNet: number;
  usedInstitutional: boolean;
}

export interface CotComputedPoint {
  date: string;
  timeMs: number;
  openInterest: number;
  primaryLong: number;
  primaryShort: number;
  primaryNet: number;
  secondaryLong: number;
  secondaryShort: number;
  secondaryNet: number;
  tertiaryLong: number;
  tertiaryShort: number;
  tertiaryNet: number;
  primaryIndex: number; // 0..100
  secondaryIndex: number; // 0..100
}

export interface CotMarketSummary {
  market: CotMarketDefinition;
  latestDate: string;
  latestTimeMs: number;
  primaryLong: number;
  primaryShort: number;
  primaryNet: number;
  primaryWowDelta: number;
  primaryLongDelta: number;
  primaryShortDelta: number;
  primaryLongPct: number;
  secondaryNet: number;
  secondaryWowDelta: number;
  tertiaryNet: number;
  openInterest: number;
  oiWowDelta: number;
  netPctOfOi: number;
  cotIndex: number; // 0..100
  secondaryCotIndex: number; // 0..100
  fourWeekDelta: number;
  flowRegime: CotFlowRegime;
  alignment: CotAlignmentStatus;
  institutionalScore: number; // -100..+100
  bias: CotSentimentBias;
  series: CotComputedPoint[];
}

export interface CotSymbolResolution {
  marketId: string;
  inverted: boolean;
  note?: string;
}

export const COT_MARKETS_CATALOG: readonly CotMarketDefinition[] = [
  // Commodities (Legacy + Disaggregated)
  {
    id: 'GOLD',
    cftcCode: '088691',
    name: 'Gold (COMEX)',
    shortLabel: 'GOLD',
    defaultChartSymbol: 'XAUUSD',
    exchange: 'COMEX',
    category: 'COMMODITIES',
    instModel: 'disaggregated',
  },
  {
    id: 'SILVER',
    cftcCode: '084691',
    name: 'Silver (COMEX)',
    shortLabel: 'SILVER',
    defaultChartSymbol: 'XAGUSD',
    exchange: 'COMEX',
    category: 'COMMODITIES',
    instModel: 'disaggregated',
  },
  {
    id: 'WTI',
    cftcCode: '067651',
    name: 'WTI Crude Oil (NYMEX)',
    shortLabel: 'USOIL',
    defaultChartSymbol: 'USOIL',
    exchange: 'NYMEX',
    category: 'COMMODITIES',
    instModel: 'disaggregated',
  },

  // Major Currencies (Legacy + TFF)
  {
    id: 'USD',
    cftcCode: '098662',
    name: 'US Dollar Index (ICE)',
    shortLabel: 'DXY',
    defaultChartSymbol: 'DXY',
    exchange: 'ICE US',
    category: 'FOREX',
    instModel: 'tff',
  },
  {
    id: 'EUR',
    cftcCode: '099741',
    name: 'Euro FX (CME)',
    shortLabel: 'EUR',
    defaultChartSymbol: 'EURUSD',
    exchange: 'CME',
    category: 'FOREX',
    instModel: 'tff',
  },
  {
    id: 'GBP',
    cftcCode: '096742',
    name: 'British Pound (CME)',
    shortLabel: 'GBP',
    defaultChartSymbol: 'GBPUSD',
    exchange: 'CME',
    category: 'FOREX',
    instModel: 'tff',
  },
  {
    id: 'JPY',
    cftcCode: '097741',
    name: 'Japanese Yen (CME)',
    shortLabel: 'JPY',
    defaultChartSymbol: 'USDJPY',
    exchange: 'CME',
    category: 'FOREX',
    instModel: 'tff',
  },
  {
    id: 'AUD',
    cftcCode: '232741',
    name: 'Australian Dollar (CME)',
    shortLabel: 'AUD',
    defaultChartSymbol: 'AUDUSD',
    exchange: 'CME',
    category: 'FOREX',
    instModel: 'tff',
  },
  {
    id: 'CAD',
    cftcCode: '090741',
    name: 'Canadian Dollar (CME)',
    shortLabel: 'CAD',
    defaultChartSymbol: 'USDCAD',
    exchange: 'CME',
    category: 'FOREX',
    instModel: 'tff',
  },
  {
    id: 'CHF',
    cftcCode: '092741',
    name: 'Swiss Franc (CME)',
    shortLabel: 'CHF',
    defaultChartSymbol: 'USDCHF',
    exchange: 'CME',
    category: 'FOREX',
    instModel: 'tff',
  },
  {
    id: 'NZD',
    cftcCode: '112741',
    name: 'New Zealand Dollar (CME)',
    shortLabel: 'NZD',
    defaultChartSymbol: 'NZDUSD',
    exchange: 'CME',
    category: 'FOREX',
    instModel: 'tff',
  },

  // Crypto Futures (Legacy + TFF)
  {
    id: 'BTC',
    cftcCode: '133741',
    name: 'Bitcoin Futures (CME)',
    shortLabel: 'BTC',
    defaultChartSymbol: 'BTCUSDT',
    exchange: 'CME',
    category: 'CRYPTO',
    instModel: 'tff',
  },
  {
    id: 'ETH',
    cftcCode: '146021',
    name: 'Ether Futures (CME)',
    shortLabel: 'ETH',
    defaultChartSymbol: 'ETHUSDT',
    exchange: 'CME',
    category: 'CRYPTO',
    instModel: 'tff',
  },

  // US Equity Indices (Legacy + TFF)
  {
    id: 'SP500',
    cftcCode: '13874A',
    name: 'E-Mini S&P 500 (CME)',
    shortLabel: 'US500',
    defaultChartSymbol: 'US500',
    exchange: 'CME',
    category: 'INDICES',
    instModel: 'tff',
  },
  {
    id: 'NASDAQ',
    cftcCode: '209742',
    name: 'E-Mini Nasdaq 100 (CME)',
    shortLabel: 'USTEC',
    defaultChartSymbol: 'USTEC',
    exchange: 'CME',
    category: 'INDICES',
    instModel: 'tff',
  },
] as const;

export const COT_MARKET_BY_CODE: ReadonlyMap<string, CotMarketDefinition> = new Map(
  COT_MARKETS_CATALOG.map((m) => [m.cftcCode, m]),
);

export const COT_MARKET_BY_ID: ReadonlyMap<string, CotMarketDefinition> = new Map(
  COT_MARKETS_CATALOG.map((m) => [m.id, m]),
);

export function getCotSeriesMeta(
  mode: CotReportMode,
  instModel: CotInstitutionalModel,
): CotSeriesMeta {
  if (mode === 'legacy') {
    return {
      primaryLabel: 'Large Speculators (Non-Comm)',
      primaryShort: 'Large Specs',
      primaryColor: '#2962FF',
      secondaryLabel: 'Commercials (Hedgers)',
      secondaryShort: 'Commercials',
      secondaryColor: '#F23645',
      tertiaryLabel: 'Small Retail (Non-Rept)',
      tertiaryShort: 'Small Retail',
      tertiaryColor: '#F59E0B',
    };
  }
  if (instModel === 'disaggregated') {
    return {
      primaryLabel: 'Managed Money (Hedge Funds)',
      primaryShort: 'Managed Money',
      primaryColor: '#2962FF',
      secondaryLabel: 'Producer / Merchant',
      secondaryShort: 'Prod / Merch',
      secondaryColor: '#F23645',
      tertiaryLabel: 'Swap Dealers',
      tertiaryShort: 'Swap Dealers',
      tertiaryColor: '#A855F7',
    };
  }
  return {
    primaryLabel: 'Leveraged Funds (Hedge Funds)',
    primaryShort: 'Lev. Funds',
    primaryColor: '#2962FF',
    secondaryLabel: 'Asset Managers (Institutions)',
    secondaryShort: 'Asset Mgrs',
    secondaryColor: '#089981',
    tertiaryLabel: 'Dealers / Intermediaries',
    tertiaryShort: 'Dealers',
    tertiaryColor: '#F23645',
  };
}

export function extractCotWeekGroups(
  pt: CotWeeklyPoint,
  mode: CotReportMode,
): CotExtractedGroups {
  if (
    mode === 'institutional' &&
    typeof pt.fundLong === 'number' &&
    typeof pt.fundShort === 'number' &&
    typeof pt.assetOrProdLong === 'number' &&
    typeof pt.assetOrProdShort === 'number'
  ) {
    const pLong = pt.fundLong;
    const pShort = pt.fundShort;
    const sLong = pt.assetOrProdLong;
    const sShort = pt.assetOrProdShort;
    const tLong = pt.dealerOrSwapLong ?? 0;
    const tShort = pt.dealerOrSwapShort ?? 0;
    return {
      pLong,
      pShort,
      pNet: pt.fundNet ?? pLong - pShort,
      sLong,
      sShort,
      sNet: pt.assetOrProdNet ?? sLong - sShort,
      tLong,
      tShort,
      tNet: pt.dealerOrSwapNet ?? tLong - tShort,
      usedInstitutional: true,
    };
  }

  return {
    pLong: pt.nonCommLong,
    pShort: pt.nonCommShort,
    pNet: pt.nonCommNet,
    sLong: pt.commLong,
    sShort: pt.commShort,
    sNet: pt.commNet,
    tLong: pt.nonReptLong,
    tShort: pt.nonReptShort,
    tNet: pt.nonReptNet,
    usedInstitutional: false,
  };
}

/**
 * Computes rolling COT Index (0–100%) and extracted series for a market across chronological weeks
 * in strictly O(N) time using monotonic sliding-window deques (fast even on 3Y / 156W lookbacks).
 */
export function computeCotSeries(
  weeks: readonly CotWeeklyPoint[],
  mode: CotReportMode,
  lookbackWeeks: CotLookbackWeeks = 52,
): CotComputedPoint[] {
  if (weeks.length === 0) return [];
  const rawExtracted = weeks.map((w) => ({
    w,
    g: extractCotWeekGroups(w, mode),
  }));
  // In Institutional mode (TFF/Disaggregated), if institutional rows exist, exclude trailing/mixed
  // Legacy-only fallback weeks so Legacy specs never splice into a Hedge Fund series & distort WoW/Index!
  const hasInst = mode === 'institutional' && rawExtracted.some((item) => item.g.usedInstitutional);
  const extracted = hasInst ? rawExtracted.filter((item) => item.g.usedInstitutional) : rawExtracted;
  const n = extracted.length;
  if (n === 0) return [];

  const win = Math.max(4, lookbackWeeks);
  const out: CotComputedPoint[] = new Array(n);

  // Monotonic deques storing indices for O(1) amortized sliding min/max
  const pMinQ: number[] = [];
  let pMinHead = 0;
  const pMaxQ: number[] = [];
  let pMaxHead = 0;
  const sMinQ: number[] = [];
  let sMinHead = 0;
  const sMaxQ: number[] = [];
  let sMaxHead = 0;

  for (let i = 0; i < n; i++) {
    const startIdx = i - win + 1;
    const cur = extracted[i];
    const pVal = cur.g.pNet;
    const sVal = cur.g.sNet;

    while (pMinHead < pMinQ.length && pMinQ[pMinHead] < startIdx) pMinHead++;
    while (pMinQ.length > pMinHead && extracted[pMinQ[pMinQ.length - 1]].g.pNet >= pVal) {
      pMinQ.pop();
    }
    pMinQ.push(i);

    while (pMaxHead < pMaxQ.length && pMaxQ[pMaxHead] < startIdx) pMaxHead++;
    while (pMaxQ.length > pMaxHead && extracted[pMaxQ[pMaxQ.length - 1]].g.pNet <= pVal) {
      pMaxQ.pop();
    }
    pMaxQ.push(i);

    while (sMinHead < sMinQ.length && sMinQ[sMinHead] < startIdx) sMinHead++;
    while (sMinQ.length > sMinHead && extracted[sMinQ[sMinQ.length - 1]].g.sNet >= sVal) {
      sMinQ.pop();
    }
    sMinQ.push(i);

    while (sMaxHead < sMaxQ.length && sMaxQ[sMaxHead] < startIdx) sMaxHead++;
    while (sMaxQ.length > sMaxHead && extracted[sMaxQ[sMaxQ.length - 1]].g.sNet <= sVal) {
      sMaxQ.pop();
    }
    sMaxQ.push(i);

    const minP = extracted[pMinQ[pMinHead]].g.pNet;
    const maxP = extracted[pMaxQ[pMaxHead]].g.pNet;
    const minS = extracted[sMinQ[sMinHead]].g.sNet;
    const maxS = extracted[sMaxQ[sMaxHead]].g.sNet;

    const spanP = maxP - minP;
    const spanS = maxS - minS;
    const primaryIndex = spanP > 0 ? ((pVal - minP) / spanP) * 100 : 50;
    const secondaryIndex = spanS > 0 ? ((sVal - minS) / spanS) * 100 : 50;

    out[i] = {
      date: cur.w.date,
      timeMs: cur.w.timeMs,
      openInterest: cur.w.openInterest,
      primaryLong: cur.g.pLong,
      primaryShort: cur.g.pShort,
      primaryNet: pVal,
      secondaryLong: cur.g.sLong,
      secondaryShort: cur.g.sShort,
      secondaryNet: sVal,
      tertiaryLong: cur.g.tLong,
      tertiaryShort: cur.g.tShort,
      tertiaryNet: cur.g.tNet,
      primaryIndex: Math.round(primaryIndex * 10) / 10,
      secondaryIndex: Math.round(secondaryIndex * 10) / 10,
    };
  }

  return out;
}

/**
 * Snaps a weekly CFTC Tuesday timestamp (`cotTimeMs`) to the nearest actual candle's `openTimeMs`
 * (in Unix seconds) via O(log N) binary search, so `timeToCoordinate()` works pixel-accurately
 * on Weekly (`1W` Monday bars), Daily Forex/Dukascopy (`21:00/22:00 UTC` bars), Daily Crypto,
 * and intraday (`4H`/`1H`) charts without returning `null`.
 */
export function snapCotTimeToCandleSec(
  cotTimeMs: number,
  candles: readonly { openTimeMs: number }[],
  maxSnapToleranceMs = 6 * 86_400_000,
): number | null {
  const len = candles.length;
  if (len === 0 || !Number.isFinite(cotTimeMs)) return null;

  let lo = 0;
  let hi = len - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candles[mid].openTimeMs < cotTimeMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const candA = candles[lo];
  const candB = lo > 0 ? candles[lo - 1] : null;
  const distA = Math.abs(candA.openTimeMs - cotTimeMs);
  const distB = candB ? Math.abs(candB.openTimeMs - cotTimeMs) : Infinity;

  const best = distB <= distA && candB ? candB : candA;
  const bestDist = Math.min(distA, distB);
  if (bestDist > maxSnapToleranceMs) return null;
  return Math.floor(best.openTimeMs / 1000);
}

export function classifyCotBias(cotIndex: number, primaryNet: number): CotSentimentBias {
  if (cotIndex >= 85) return 'EXTREME_BULLISH';
  if (cotIndex <= 15) return 'EXTREME_BEARISH';
  if (cotIndex >= 58 && primaryNet >= 0) return 'BULLISH';
  if (cotIndex <= 42 && primaryNet <= 0) return 'BEARISH';
  if (cotIndex >= 65) return 'BULLISH';
  if (cotIndex <= 35) return 'BEARISH';
  return 'NEUTRAL';
}

export function classifyCotFlowRegime(
  wowDelta: number,
  longDelta: number,
  shortDelta: number,
): CotFlowRegime {
  if (wowDelta === 0) return 'FLAT';
  if (wowDelta > 0) {
    if (longDelta > 0 && (shortDelta <= 0 || longDelta >= Math.abs(shortDelta))) {
      return 'FRESH_ACCUMULATION';
    }
    return 'SHORT_COVERING';
  }
  if (shortDelta > 0 && (longDelta <= 0 || shortDelta >= Math.abs(longDelta))) {
    return 'FRESH_DISTRIBUTION';
  }
  return 'LONG_LIQUIDATION';
}

export function invertCotFlowRegime(flow: CotFlowRegime): CotFlowRegime {
  switch (flow) {
    case 'FRESH_ACCUMULATION':
      return 'FRESH_DISTRIBUTION';
    case 'FRESH_DISTRIBUTION':
      return 'FRESH_ACCUMULATION';
    case 'SHORT_COVERING':
      return 'LONG_LIQUIDATION';
    case 'LONG_LIQUIDATION':
      return 'SHORT_COVERING';
    default:
      return 'FLAT';
  }
}

export function classifyCotAlignment(params: {
  mode: CotReportMode;
  instModel: CotInstitutionalModel;
  primaryNet: number;
  secondaryNet: number;
  secondaryCotIndex: number;
}): CotAlignmentStatus {
  const { mode, instModel, primaryNet, secondaryNet, secondaryCotIndex } = params;
  // TFF Financials: Leveraged Funds vs Asset Managers can align in the same direction (highest conviction!)
  if (mode === 'institutional' && instModel === 'tff') {
    if (primaryNet > 0 && secondaryNet > 0) return 'ALIGNED_BULLISH';
    if (primaryNet < 0 && secondaryNet < 0) return 'ALIGNED_BEARISH';
    if (primaryNet !== 0 && secondaryNet !== 0) return 'DIVERGENT';
    return 'NEUTRAL';
  }
  // Legacy (Specs vs Commercials) & Disaggregated (Managed Money vs Producer/Merchant):
  // Hedgers are structurally opposite specs, so extreme hedger indices mark smart-money floors/ceilings
  if (secondaryCotIndex >= 85) return 'SMART_MONEY_FLOOR';
  if (secondaryCotIndex <= 15) return 'SMART_MONEY_CEILING';
  if (primaryNet > 0) return 'ALIGNED_BULLISH';
  if (primaryNet < 0) return 'ALIGNED_BEARISH';
  return 'NEUTRAL';
}

function clampScore(v: number): number {
  return Math.max(-100, Math.min(100, Math.round(v)));
}

export function computeCotMarketSummary(
  data: CotMarketData,
  mode: CotReportMode,
  lookbackWeeks: CotLookbackWeeks = 52,
): CotMarketSummary | null {
  const series = computeCotSeries(data.weeks, mode, lookbackWeeks);
  if (series.length === 0) return null;

  const latest = series[series.length - 1];
  const prev = series.length >= 2 ? series[series.length - 2] : latest;
  const fourWeekRef = series[Math.max(0, series.length - 5)];

  const grossPrimary = latest.primaryLong + latest.primaryShort;
  const primaryLongPct = grossPrimary > 0 ? (latest.primaryLong / grossPrimary) * 100 : 50;
  const netPctOfOi =
    latest.openInterest > 0 ? (latest.primaryNet / latest.openInterest) * 100 : 0;

  const primaryWowDelta = latest.primaryNet - prev.primaryNet;
  const primaryLongDelta = latest.primaryLong - prev.primaryLong;
  const primaryShortDelta = latest.primaryShort - prev.primaryShort;
  const fourWeekDelta = latest.primaryNet - fourWeekRef.primaryNet;

  const flowRegime = classifyCotFlowRegime(primaryWowDelta, primaryLongDelta, primaryShortDelta);
  const alignment = classifyCotAlignment({
    mode,
    instModel: data.market.instModel,
    primaryNet: latest.primaryNet,
    secondaryNet: latest.secondaryNet,
    secondaryCotIndex: latest.secondaryIndex,
  });

  // Composite Institutional Conviction Score (-100..+100):
  // 50% COT Index position + 25% Long/Short skew + 25% 4-week momentum relative to Open Interest
  const idxComponent = (latest.primaryIndex - 50) * 2;
  const skewComponent = Math.max(-100, Math.min(100, (primaryLongPct - 50) * 2.5));
  const momRaw =
    latest.openInterest > 0 ? (fourWeekDelta / latest.openInterest) * 600 : primaryWowDelta > 0 ? 35 : primaryWowDelta < 0 ? -35 : 0;
  const momComponent = Math.max(-100, Math.min(100, momRaw));
  const institutionalScore = clampScore(
    idxComponent * 0.5 + skewComponent * 0.25 + momComponent * 0.25,
  );

  return {
    market: data.market,
    latestDate: latest.date,
    latestTimeMs: latest.timeMs,
    primaryLong: latest.primaryLong,
    primaryShort: latest.primaryShort,
    primaryNet: latest.primaryNet,
    primaryWowDelta,
    primaryLongDelta,
    primaryShortDelta,
    primaryLongPct: Math.round(primaryLongPct * 10) / 10,
    secondaryNet: latest.secondaryNet,
    secondaryWowDelta: latest.secondaryNet - prev.secondaryNet,
    tertiaryNet: latest.tertiaryNet,
    openInterest: latest.openInterest,
    oiWowDelta: latest.openInterest - prev.openInterest,
    netPctOfOi: Math.round(netPctOfOi * 10) / 10,
    cotIndex: latest.primaryIndex,
    secondaryCotIndex: latest.secondaryIndex,
    fourWeekDelta,
    flowRegime,
    alignment,
    institutionalScore,
    bias: classifyCotBias(latest.primaryIndex, latest.primaryNet),
    series,
  };
}

interface CotPairSpec {
  pair: string;
  label: string;
  category: CotMarketCategory;
  baseId: string;
  quoteId?: string;
}

export const COT_PAIR_UNIVERSE: readonly CotPairSpec[] = [
  // Metals & Energy
  { pair: 'XAUUSD', label: 'Gold / USD', category: 'COMMODITIES', baseId: 'GOLD' },
  { pair: 'XAGUSD', label: 'Silver / USD', category: 'COMMODITIES', baseId: 'SILVER' },
  { pair: 'USOIL', label: 'WTI Crude Oil', category: 'COMMODITIES', baseId: 'WTI' },
  // FX Majors (auto-inverted when USD is base!)
  { pair: 'EURUSD', label: 'Euro / USD', category: 'FOREX', baseId: 'EUR', quoteId: 'USD' },
  { pair: 'GBPUSD', label: 'Pound / USD', category: 'FOREX', baseId: 'GBP', quoteId: 'USD' },
  { pair: 'USDJPY', label: 'USD / Yen', category: 'FOREX', baseId: 'USD', quoteId: 'JPY' },
  { pair: 'AUDUSD', label: 'Aussie / USD', category: 'FOREX', baseId: 'AUD', quoteId: 'USD' },
  { pair: 'USDCAD', label: 'USD / Loonie', category: 'FOREX', baseId: 'USD', quoteId: 'CAD' },
  { pair: 'USDCHF', label: 'USD / Franc', category: 'FOREX', baseId: 'USD', quoteId: 'CHF' },
  { pair: 'NZDUSD', label: 'Kiwi / USD', category: 'FOREX', baseId: 'NZD', quoteId: 'USD' },
  // Major FX Crosses (Base - Quote institutional spread)
  { pair: 'EURJPY', label: 'Euro / Yen', category: 'FOREX', baseId: 'EUR', quoteId: 'JPY' },
  { pair: 'GBPJPY', label: 'Pound / Yen', category: 'FOREX', baseId: 'GBP', quoteId: 'JPY' },
  { pair: 'AUDJPY', label: 'Aussie / Yen', category: 'FOREX', baseId: 'AUD', quoteId: 'JPY' },
  { pair: 'CADJPY', label: 'Loonie / Yen', category: 'FOREX', baseId: 'CAD', quoteId: 'JPY' },
  { pair: 'EURGBP', label: 'Euro / Pound', category: 'FOREX', baseId: 'EUR', quoteId: 'GBP' },
  { pair: 'EURAUD', label: 'Euro / Aussie', category: 'FOREX', baseId: 'EUR', quoteId: 'AUD' },
  { pair: 'GBPAUD', label: 'Pound / Aussie', category: 'FOREX', baseId: 'GBP', quoteId: 'AUD' },
  // Crypto & Equity Indices
  { pair: 'BTCUSDT', label: 'Bitcoin (CME)', category: 'CRYPTO', baseId: 'BTC' },
  { pair: 'ETHUSDT', label: 'Ether (CME)', category: 'CRYPTO', baseId: 'ETH' },
  { pair: 'US500', label: 'S&P 500 E-Mini', category: 'INDICES', baseId: 'SP500' },
  { pair: 'USTEC', label: 'Nasdaq 100 Mini', category: 'INDICES', baseId: 'NASDAQ' },
] as const;

export function formatCotFlowLabel(flow: CotFlowRegime): string {
  switch (flow) {
    case 'FRESH_ACCUMULATION':
      return 'Fresh Accumulation';
    case 'SHORT_COVERING':
      return 'Short Covering';
    case 'FRESH_DISTRIBUTION':
      return 'Fresh Distribution';
    case 'LONG_LIQUIDATION':
      return 'Long Liquidation';
    default:
      return 'Flat Flow';
  }
}

export function formatCotPlaybookLabel(playbook: CotPlaybookAction): string {
  switch (playbook) {
    case 'BUY_DIPS':
      return 'Buy on Dips';
    case 'BUY_PULLBACK_CROWDED':
      return 'Bullish · Wait Pullback';
    case 'SELL_RALLIES':
      return 'Sell on Rallies';
    case 'SELL_RALLY_CROWDED':
      return 'Bearish · Squeeze Risk';
    default:
      return 'Mixed / Wait';
  }
}

export function formatCotAlignmentLabel(alignment: CotAlignmentStatus): string {
  switch (alignment) {
    case 'ALIGNED_BULLISH':
      return 'Aligned Bullish';
    case 'ALIGNED_BEARISH':
      return 'Aligned Bearish';
    case 'DIVERGENT':
      return 'Funds vs Asset Mgrs Split';
    case 'SMART_MONEY_FLOOR':
      return 'Hedgers Floor Zone';
    case 'SMART_MONEY_CEILING':
      return 'Hedgers Ceiling Zone';
    default:
      return 'Neutral';
  }
}

function buildPairBiasItem(
  spec: CotPairSpec,
  byId: ReadonlyMap<string, CotMarketSummary>,
): CotPairBiasItem | null {
  const base = byId.get(spec.baseId);
  const quote = spec.quoteId ? byId.get(spec.quoteId) : undefined;

  // Single-asset commodity/crypto/index or fallback single-leg pair
  if (!spec.quoteId) {
    if (!base) return null;
    const score = base.institutionalScore;
    const effectiveCotIndex = base.cotIndex;
    const crowded: 'LONG' | 'SHORT' | null =
      effectiveCotIndex >= 85 ? 'LONG' : effectiveCotIndex <= 15 ? 'SHORT' : null;
    const direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
      score >= 18 ? 'BULLISH' : score <= -18 ? 'BEARISH' : 'NEUTRAL';
    let playbook: CotPlaybookAction = 'MIXED_WAIT';
    if (direction === 'BULLISH') {
      playbook =
        crowded === 'LONG' || base.alignment === 'SMART_MONEY_CEILING'
          ? 'BUY_PULLBACK_CROWDED'
          : 'BUY_DIPS';
    } else if (direction === 'BEARISH') {
      playbook =
        crowded === 'SHORT' || base.alignment === 'SMART_MONEY_FLOOR'
          ? 'SELL_RALLY_CROWDED'
          : 'SELL_RALLIES';
    }
    const rationale = `${base.market.shortLabel} ${formatCotContracts(base.primaryNet, true)} Net (${formatCotContracts(base.primaryWowDelta, true)} WoW) · ${formatCotFlowLabel(base.flowRegime)}${crowded ? ` · Crowded ${crowded === 'LONG' ? 'Long' : 'Short'}` : ''}`;

    return {
      pair: spec.pair,
      label: spec.label,
      category: spec.category,
      primaryMarketId: base.market.id,
      baseMarketId: base.market.id,
      inverted: false,
      score,
      direction,
      playbook,
      flowRegime: base.flowRegime,
      alignment: base.alignment,
      crowded,
      effectiveCotIndex,
      wowDelta: base.primaryWowDelta,
      legSummary: `${base.market.shortLabel} ${base.cotIndex.toFixed(0)}%`,
      rationale,
    };
  }

  // Two-leg FX pair: USD-base inverted (USDJPY, USDCAD, USDCHF), USD-quote (EURUSD), or Cross (EURJPY)
  if (!base && !quote) return null;

  const isUsdBase = spec.baseId === 'USD';
  const isUsdQuote = spec.quoteId === 'USD';

  // Primary contract to chart in deep-dive (for USDJPY/EURUSD prefer the non-USD CME currency contract)
  const primaryContract = isUsdBase ? quote ?? base! : base ?? quote!;
  const inverted = isUsdBase && Boolean(quote);

  let score: number;
  let effectiveCotIndex: number;
  let flowRegime: CotFlowRegime;
  let wowDelta: number;
  let alignment: CotAlignmentStatus;
  let legSummary: string;

  if (isUsdBase && quote) {
    // Pair moves OPPOSITE to quote futures (e.g. JPY Shorts -> USDJPY Bullish!)
    const usdScore = base ? base.institutionalScore : 0;
    score = base
      ? clampScore(usdScore * 0.3 - quote.institutionalScore * 0.7)
      : clampScore(-quote.institutionalScore);
    effectiveCotIndex = Math.round((100 - quote.cotIndex) * 10) / 10;
    flowRegime = invertCotFlowRegime(quote.flowRegime);
    wowDelta = -quote.primaryWowDelta;
    alignment =
      quote.alignment === 'ALIGNED_BULLISH'
        ? 'ALIGNED_BEARISH'
        : quote.alignment === 'ALIGNED_BEARISH'
          ? 'ALIGNED_BULLISH'
          : quote.alignment;
    legSummary = base
      ? `USD ${base.cotIndex.toFixed(0)}% vs ${quote.market.shortLabel} ${quote.cotIndex.toFixed(0)}%`
      : `${quote.market.shortLabel} ${quote.cotIndex.toFixed(0)}% (Inv)`;
  } else if (isUsdQuote && base) {
    const usdScore = quote ? quote.institutionalScore : 0;
    score = quote
      ? clampScore(base.institutionalScore * 0.7 - usdScore * 0.3)
      : base.institutionalScore;
    effectiveCotIndex = base.cotIndex;
    flowRegime = base.flowRegime;
    wowDelta = base.primaryWowDelta;
    alignment = base.alignment;
    legSummary = quote
      ? `${base.market.shortLabel} ${base.cotIndex.toFixed(0)}% vs USD ${quote.cotIndex.toFixed(0)}%`
      : `${base.market.shortLabel} ${base.cotIndex.toFixed(0)}%`;
  } else if (base && quote) {
    // True FX Cross (e.g. EURJPY = EUR Strength - JPY Strength)
    score = clampScore((base.institutionalScore - quote.institutionalScore) * 0.75);
    effectiveCotIndex = Math.max(0, Math.min(100, Math.round((50 + (base.cotIndex - quote.cotIndex) * 0.5) * 10) / 10));
    wowDelta = base.primaryWowDelta - quote.primaryWowDelta;
    if (base.primaryWowDelta > 0 && quote.primaryWowDelta <= 0) flowRegime = 'FRESH_ACCUMULATION';
    else if (base.primaryWowDelta < 0 && quote.primaryWowDelta >= 0) flowRegime = 'FRESH_DISTRIBUTION';
    else flowRegime = wowDelta > 0 ? 'SHORT_COVERING' : wowDelta < 0 ? 'LONG_LIQUIDATION' : 'FLAT';

    alignment =
      base.institutionalScore >= 15 && quote.institutionalScore <= -15
        ? 'ALIGNED_BULLISH'
        : base.institutionalScore <= -15 && quote.institutionalScore >= 15
          ? 'ALIGNED_BEARISH'
          : base.alignment === 'DIVERGENT' || quote.alignment === 'DIVERGENT'
            ? 'DIVERGENT'
            : 'NEUTRAL';
    legSummary = `${base.market.shortLabel} ${base.cotIndex.toFixed(0)}% vs ${quote.market.shortLabel} ${quote.cotIndex.toFixed(0)}%`;
  } else {
    const solo = (base ?? quote)!;
    const isInvertedSolo = !base && Boolean(quote);
    score = isInvertedSolo ? -solo.institutionalScore : solo.institutionalScore;
    effectiveCotIndex = isInvertedSolo ? Math.round((100 - solo.cotIndex) * 10) / 10 : solo.cotIndex;
    flowRegime = isInvertedSolo ? invertCotFlowRegime(solo.flowRegime) : solo.flowRegime;
    wowDelta = isInvertedSolo ? -solo.primaryWowDelta : solo.primaryWowDelta;
    alignment = solo.alignment;
    legSummary = `${solo.market.shortLabel} ${solo.cotIndex.toFixed(0)}%`;
  }

  const crowded: 'LONG' | 'SHORT' | null =
    effectiveCotIndex >= 85 ? 'LONG' : effectiveCotIndex <= 15 ? 'SHORT' : null;
  const direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    score >= 18 ? 'BULLISH' : score <= -18 ? 'BEARISH' : 'NEUTRAL';

  let playbook: CotPlaybookAction = 'MIXED_WAIT';
  if (direction === 'BULLISH') {
    playbook =
      alignment === 'DIVERGENT' && score < 35
        ? 'MIXED_WAIT'
        : crowded === 'LONG'
          ? 'BUY_PULLBACK_CROWDED'
          : 'BUY_DIPS';
  } else if (direction === 'BEARISH') {
    playbook =
      alignment === 'DIVERGENT' && score > -35
        ? 'MIXED_WAIT'
        : crowded === 'SHORT'
          ? 'SELL_RALLY_CROWDED'
          : 'SELL_RALLIES';
  }

  const invTag = inverted ? ' (Auto-Inverted)' : '';
  const rationale = `${legSummary}${invTag} · ${formatCotFlowLabel(flowRegime)}${crowded ? ` · Crowded ${crowded === 'LONG' ? 'Long' : 'Short'}` : ''}`;

  return {
    pair: spec.pair,
    label: spec.label,
    category: spec.category,
    primaryMarketId: primaryContract.market.id,
    baseMarketId: spec.baseId,
    quoteMarketId: spec.quoteId,
    inverted,
    score,
    direction,
    playbook,
    flowRegime,
    alignment,
    crowded,
    effectiveCotIndex,
    wowDelta,
    legSummary,
    rationale,
  };
}

/**
 * Builds the full Pair-Level Institutional Bias Matrix across Metals, Oil, FX Majors (auto-inverted),
 * FX Crosses (Base - Quote spread), Indices, and Crypto, sorted by conviction strength.
 */
export function computeCotPairBiasMatrix(
  summaries: readonly CotMarketSummary[],
): CotPairBiasItem[] {
  if (!summaries.length) return [];
  const byId = new Map(summaries.map((s) => [s.market.id, s]));
  const items: CotPairBiasItem[] = [];
  for (const spec of COT_PAIR_UNIVERSE) {
    const built = buildPairBiasItem(spec, byId);
    if (built) items.push(built);
  }
  return items.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
}

/**
 * Resolves the exact Pair-Level Institutional Bias for ANY active chart symbol
 * (including USDJPY auto-inversion and arbitrary FX crosses like CHFJPY, GBPCHF, NZDCAD).
 */
export function resolveCotPairBiasForSymbol(
  symbol: string,
  summaries: readonly CotMarketSummary[],
  instrumentId?: string,
): CotPairBiasItem | null {
  if (!summaries.length) return null;
  const raw = String(symbol || instrumentId || '').trim().toUpperCase();
  if (!raw) return null;
  const bare = raw.includes(':') ? raw.split(':').pop() || raw : raw;
  const alnum = bare.replace(/[^A-Z0-9]/g, '');
  const byId = new Map(summaries.map((s) => [s.market.id, s]));

  // 1. Direct match against curated pair universe
  const directSpec = COT_PAIR_UNIVERSE.find(
    (p) => p.pair === alnum || (p.pair === 'BTCUSDT' && alnum.startsWith('BTC')) || (p.pair === 'ETHUSDT' && alnum.startsWith('ETH')),
  );
  if (directSpec) {
    return buildPairBiasItem(directSpec, byId);
  }

  // 2. Dynamic 6-letter FX cross resolution (e.g. CHFJPY, GBPCHF, AUDNZD, NZDCAD)
  const alpha = bare.replace(/[^A-Z]/g, '');
  if (alpha.length === 6) {
    const base = alpha.slice(0, 3);
    const quote = alpha.slice(3, 6);
    const known = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD']);
    if (known.has(base) && known.has(quote)) {
      return buildPairBiasItem(
        {
          pair: alpha,
          label: `${base} / ${quote}`,
          category: 'FOREX',
          baseId: base,
          quoteId: quote,
        },
        byId,
      );
    }
  }

  // 3. Fallback single-contract resolution (XAU, XAG, WTI, DXY, SP500, NASDAQ)
  const resolved = resolveCotMarketForSymbol(symbol, instrumentId);
  if (!resolved) return null;
  const m = byId.get(resolved.marketId);
  if (!m) return null;
  return buildPairBiasItem(
    {
      pair: m.market.defaultChartSymbol,
      label: m.market.name,
      category: m.market.category,
      baseId: m.market.id,
    },
    byId,
  );
}

/**
 * Automatically maps an active chart symbol (e.g. XAUUSD, USOIL, EURUSD, USDJPY, BTCUSDT, US500)
 * to its official CFTC COT Futures contract.
 */
export function resolveCotMarketForSymbol(
  symbol: string,
  instrumentId?: string,
): CotSymbolResolution | null {
  const raw = String(symbol || instrumentId || '').trim().toUpperCase();
  if (!raw) return null;
  const bare = raw.includes(':') ? raw.split(':').pop() || raw : raw;
  const alnum = bare.replace(/[^A-Z0-9]/g, '');

  // Direct commodity / index / crypto matches
  if (alnum.startsWith('XAU') || alnum.startsWith('GOLD') || alnum === 'GC' || alnum.startsWith('GC1')) {
    return { marketId: 'GOLD', inverted: false };
  }
  if (alnum.startsWith('XAG') || alnum.startsWith('SILVER') || alnum === 'SI') {
    return { marketId: 'SILVER', inverted: false };
  }
  if (
    alnum.startsWith('USOIL') ||
    alnum.startsWith('WTI') ||
    alnum.startsWith('CRUDE') ||
    alnum.startsWith('UKOIL') ||
    alnum === 'CL'
  ) {
    return { marketId: 'WTI', inverted: false };
  }
  if (alnum.startsWith('DXY') || alnum.startsWith('USDX')) {
    return { marketId: 'USD', inverted: false };
  }
  if (alnum.startsWith('BTC') || alnum.includes('BTCUSDT') || alnum.includes('BTCUSD')) {
    return { marketId: 'BTC', inverted: false };
  }
  if (alnum.startsWith('ETH') || alnum.includes('ETHUSDT') || alnum.includes('ETHUSD')) {
    return { marketId: 'ETH', inverted: false };
  }
  if (alnum.startsWith('US500') || alnum.startsWith('SPX') || alnum.startsWith('SP500') || alnum === 'ES') {
    return { marketId: 'SP500', inverted: false };
  }
  if (
    alnum.startsWith('USTEC') ||
    alnum.startsWith('NAS100') ||
    alnum.startsWith('NDX') ||
    alnum.startsWith('NASDAQ') ||
    alnum === 'NQ'
  ) {
    return { marketId: 'NASDAQ', inverted: false };
  }

  // Standard 6-letter Forex pairs
  const alpha = bare.replace(/[^A-Z]/g, '');
  if (alpha.length === 6) {
    const base = alpha.slice(0, 3);
    const quote = alpha.slice(3, 6);
    const cftcCurrencies = new Set(['EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD']);
    if (base === 'USD' && cftcCurrencies.has(quote)) {
      return {
        marketId: quote,
        inverted: true,
        note: `${quote} Futures COT (inverse of ${alpha})`,
      };
    }
    if (cftcCurrencies.has(base)) {
      return {
        marketId: base,
        inverted: false,
        note: quote !== 'USD' ? `${base} Futures COT (base leg of ${alpha})` : undefined,
      };
    }
    if (cftcCurrencies.has(quote)) {
      return {
        marketId: quote,
        inverted: true,
        note: `${quote} Futures COT (quote leg of ${alpha})`,
      };
    }
  }

  return null;
}

export function formatCotContracts(value: number, showSign = false): string {
  if (!Number.isFinite(value)) return '0';
  const sign = value < 0 ? '-' : showSign && value > 0 ? '+' : '';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(2)}K`;
  return `${sign}${Math.round(abs).toLocaleString('en-US')}`;
}

export function formatCotBiasLabel(bias: CotSentimentBias): string {
  switch (bias) {
    case 'EXTREME_BULLISH':
      return 'Extreme Bullish';
    case 'BULLISH':
      return 'Bullish';
    case 'EXTREME_BEARISH':
      return 'Extreme Bearish';
    case 'BEARISH':
      return 'Bearish';
    default:
      return 'Neutral';
  }
}

function toFiniteNum(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (typeof raw === 'string') {
    const n = Number(raw.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function normalizeCftcDate(raw: unknown): { date: string; timeMs: number } | null {
  if (typeof raw !== 'string') return null;
  const isoDate = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const timeMs = Date.parse(`${isoDate}T00:00:00.000Z`);
  if (!Number.isFinite(timeMs)) return null;
  return { date: isoDate, timeMs };
}

/**
 * Merges raw CFTC Socrata rows from Legacy (`6dca-aqww`), Disaggregated (`72hh-3qpy`),
 * and TFF (`gpe5-46if`) into canonical chronological `CotMarketData[]`.
 */
export function mergeCftcRawDatasets(
  legacyRows: unknown,
  disaggRows: unknown,
  tffRows: unknown,
): CotReportFeedResponse {
  const byCodeAndDate = new Map<string, Map<string, CotWeeklyPoint>>();

  const getWeekMap = (code: string): Map<string, CotWeeklyPoint> => {
    let m = byCodeAndDate.get(code);
    if (!m) {
      m = new Map();
      byCodeAndDate.set(code, m);
    }
    return m;
  };

  if (Array.isArray(legacyRows)) {
    for (const item of legacyRows) {
      const row = item as Record<string, unknown> | null;
      if (!row || typeof row !== 'object') continue;
      const code = typeof row.cftc_contract_market_code === 'string'
        ? row.cftc_contract_market_code.trim()
        : '';
      if (!COT_MARKET_BY_CODE.has(code)) continue;
      const dt = normalizeCftcDate(row.report_date_as_yyyy_mm_dd);
      if (!dt) continue;

      const nonCommLong = toFiniteNum(row.noncomm_positions_long_all);
      const nonCommShort = toFiniteNum(row.noncomm_positions_short_all);
      const commLong = toFiniteNum(row.comm_positions_long_all);
      const commShort = toFiniteNum(row.comm_positions_short_all);
      const nonReptLong = toFiniteNum(row.nonrept_positions_long_all);
      const nonReptShort = toFiniteNum(row.nonrept_positions_short_all);
      const openInterest = toFiniteNum(row.open_interest_all);

      const weekMap = getWeekMap(code);
      const existing = weekMap.get(dt.date);
      weekMap.set(dt.date, {
        ...(existing || {}),
        date: dt.date,
        timeMs: dt.timeMs,
        openInterest,
        nonCommLong,
        nonCommShort,
        nonCommNet: nonCommLong - nonCommShort,
        commLong,
        commShort,
        commNet: commLong - commShort,
        nonReptLong,
        nonReptShort,
        nonReptNet: nonReptLong - nonReptShort,
      });
    }
  }

  if (Array.isArray(disaggRows)) {
    for (const item of disaggRows) {
      const row = item as Record<string, unknown> | null;
      if (!row || typeof row !== 'object') continue;
      const code = typeof row.cftc_contract_market_code === 'string'
        ? row.cftc_contract_market_code.trim()
        : '';
      if (!COT_MARKET_BY_CODE.has(code)) continue;
      const dt = normalizeCftcDate(row.report_date_as_yyyy_mm_dd);
      if (!dt) continue;

      const fundLong = toFiniteNum(row.m_money_positions_long_all);
      const fundShort = toFiniteNum(row.m_money_positions_short_all);
      const assetOrProdLong = toFiniteNum(row.prod_merc_positions_long);
      const assetOrProdShort = toFiniteNum(row.prod_merc_positions_short);
      const dealerOrSwapLong = toFiniteNum(row.swap_positions_long_all);
      // CFTC Socrata schema uses double underscore `swap__positions_short_all` (fallback to single)
      const dealerOrSwapShort = toFiniteNum(
        row.swap__positions_short_all ?? row.swap_positions_short_all,
      );
      const openInterest = toFiniteNum(row.open_interest_all);

      const weekMap = getWeekMap(code);
      const existing = weekMap.get(dt.date);
      weekMap.set(dt.date, {
        date: dt.date,
        timeMs: dt.timeMs,
        openInterest: existing?.openInterest || openInterest,
        nonCommLong: existing?.nonCommLong ?? fundLong,
        nonCommShort: existing?.nonCommShort ?? fundShort,
        nonCommNet: existing?.nonCommNet ?? fundLong - fundShort,
        commLong: existing?.commLong ?? assetOrProdLong,
        commShort: existing?.commShort ?? assetOrProdShort,
        commNet: existing?.commNet ?? assetOrProdLong - assetOrProdShort,
        nonReptLong: existing?.nonReptLong ?? 0,
        nonReptShort: existing?.nonReptShort ?? 0,
        nonReptNet: existing?.nonReptNet ?? 0,
        instModel: 'disaggregated',
        fundLong,
        fundShort,
        fundNet: fundLong - fundShort,
        assetOrProdLong,
        assetOrProdShort,
        assetOrProdNet: assetOrProdLong - assetOrProdShort,
        dealerOrSwapLong,
        dealerOrSwapShort,
        dealerOrSwapNet: dealerOrSwapLong - dealerOrSwapShort,
      });
    }
  }

  if (Array.isArray(tffRows)) {
    for (const item of tffRows) {
      const row = item as Record<string, unknown> | null;
      if (!row || typeof row !== 'object') continue;
      const code = typeof row.cftc_contract_market_code === 'string'
        ? row.cftc_contract_market_code.trim()
        : '';
      if (!COT_MARKET_BY_CODE.has(code)) continue;
      const dt = normalizeCftcDate(row.report_date_as_yyyy_mm_dd);
      if (!dt) continue;

      const fundLong = toFiniteNum(row.lev_money_positions_long);
      const fundShort = toFiniteNum(row.lev_money_positions_short);
      const assetOrProdLong = toFiniteNum(row.asset_mgr_positions_long);
      const assetOrProdShort = toFiniteNum(row.asset_mgr_positions_short);
      const dealerOrSwapLong = toFiniteNum(row.dealer_positions_long_all);
      const dealerOrSwapShort = toFiniteNum(row.dealer_positions_short_all);
      const openInterest = toFiniteNum(row.open_interest_all);

      const weekMap = getWeekMap(code);
      const existing = weekMap.get(dt.date);
      weekMap.set(dt.date, {
        date: dt.date,
        timeMs: dt.timeMs,
        openInterest: existing?.openInterest || openInterest,
        nonCommLong: existing?.nonCommLong ?? fundLong,
        nonCommShort: existing?.nonCommShort ?? fundShort,
        nonCommNet: existing?.nonCommNet ?? fundLong - fundShort,
        commLong: existing?.commLong ?? assetOrProdLong,
        commShort: existing?.commShort ?? assetOrProdShort,
        commNet: existing?.commNet ?? assetOrProdLong - assetOrProdShort,
        nonReptLong: existing?.nonReptLong ?? 0,
        nonReptShort: existing?.nonReptShort ?? 0,
        nonReptNet: existing?.nonReptNet ?? 0,
        instModel: 'tff',
        fundLong,
        fundShort,
        fundNet: fundLong - fundShort,
        assetOrProdLong,
        assetOrProdShort,
        assetOrProdNet: assetOrProdLong - assetOrProdShort,
        dealerOrSwapLong,
        dealerOrSwapShort,
        dealerOrSwapNet: dealerOrSwapLong - dealerOrSwapShort,
      });
    }
  }

  let latestReportDate: string | null = null;
  const markets: CotMarketData[] = [];

  for (const market of COT_MARKETS_CATALOG) {
    const weekMap = byCodeAndDate.get(market.cftcCode);
    if (!weekMap || weekMap.size === 0) continue;
    const weeks = Array.from(weekMap.values()).sort((a, b) => a.timeMs - b.timeMs);
    const lastDate = weeks[weeks.length - 1]?.date ?? null;
    if (lastDate && (!latestReportDate || lastDate > latestReportDate)) {
      latestReportDate = lastDate;
    }
    markets.push({ market, weeks });
  }

  return {
    markets,
    latestReportDate,
    source: markets.length > 0 ? 'CFTC_LIVE' : 'UNAVAILABLE',
    updatedAtMs: Date.now(),
  };
}

/**
 * Builds the 3 compact CFTC Socrata Open Data API query paths (projected with `$select`
 * to keep payload <250KB for ~3 years of weekly history across all 15 markets).
 */
export function buildCftcSocrataQueryPaths(lookbackDays = 1150): {
  legacyPath: string;
  disaggPath: string;
  tffPath: string;
} {
  const cutoffIso = new Date(Date.now() - lookbackDays * 86_400_000).toISOString().slice(0, 10);
  const allCodes = COT_MARKETS_CATALOG.map((m) => `'${m.cftcCode}'`).join(',');
  const disaggCodes = COT_MARKETS_CATALOG.filter((m) => m.instModel === 'disaggregated')
    .map((m) => `'${m.cftcCode}'`)
    .join(',');
  const tffCodes = COT_MARKETS_CATALOG.filter((m) => m.instModel === 'tff')
    .map((m) => `'${m.cftcCode}'`)
    .join(',');

  const legacySelect = [
    'cftc_contract_market_code',
    'report_date_as_yyyy_mm_dd',
    'open_interest_all',
    'noncomm_positions_long_all',
    'noncomm_positions_short_all',
    'comm_positions_long_all',
    'comm_positions_short_all',
    'nonrept_positions_long_all',
    'nonrept_positions_short_all',
  ].join(',');

  const disaggSelect = [
    'cftc_contract_market_code',
    'report_date_as_yyyy_mm_dd',
    'open_interest_all',
    'm_money_positions_long_all',
    'm_money_positions_short_all',
    'prod_merc_positions_long',
    'prod_merc_positions_short',
    'swap_positions_long_all',
    'swap__positions_short_all',
  ].join(',');

  const tffSelect = [
    'cftc_contract_market_code',
    'report_date_as_yyyy_mm_dd',
    'open_interest_all',
    'lev_money_positions_long',
    'lev_money_positions_short',
    'asset_mgr_positions_long',
    'asset_mgr_positions_short',
    'dealer_positions_long_all',
    'dealer_positions_short_all',
  ].join(',');

  const legacyWhere = encodeURIComponent(
    `cftc_contract_market_code in(${allCodes}) AND report_date_as_yyyy_mm_dd >= '${cutoffIso}'`,
  );
  const disaggWhere = encodeURIComponent(
    `cftc_contract_market_code in(${disaggCodes}) AND report_date_as_yyyy_mm_dd >= '${cutoffIso}'`,
  );
  const tffWhere = encodeURIComponent(
    `cftc_contract_market_code in(${tffCodes}) AND report_date_as_yyyy_mm_dd >= '${cutoffIso}'`,
  );

  return {
    legacyPath: `/resource/6dca-aqww.json?$select=${legacySelect}&$where=${legacyWhere}&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=4000`,
    disaggPath: `/resource/72hh-3qpy.json?$select=${disaggSelect}&$where=${disaggWhere}&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=1000`,
    tffPath: `/resource/gpe5-46if.json?$select=${tffSelect}&$where=${tffWhere}&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=3500`,
  };
}
