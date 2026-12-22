/**
 * Dedicated Institutional Volume Bubbles (Big Trades & Whale Prints) Engine.
 *
 * Pure TypeScript, zero-React, framework-agnostic orderflow computation engine:
 * - Stage 1: Live Time & Sales VWAP trade aggregation + institutional notional/sigma gating
 * - Stage 2: 30-day persisted whale / large-order filtering & notional ranking
 * - Stage 3: Multi-resolution 30-day candle timeline assembly (chart + 1m intraday + 1h baseline)
 * - Stage 4: Historical Footprint peak delta-cluster extraction (mean + 1.85*sigma adaptive gate)
 * - Stage 5: Statistical OHLCV institutional volume-spike detection (max(mean + 2*sigma, P95))
 * - Stage 6: O(N) coordinate projection, viewport culling, and radius scaling
 */

import type {
  BigTradeLabelMode,
  BigTradeSideFilter,
  BigTradeSizeMode,
  CanonicalCandle,
  FootprintCandle,
  Instrument,
  Timeframe,
  TimeSalesTradeRecord,
} from '../types/market';
import {
  alignForexMultiHourBucketOpenMs,
  getForexNyTradingDayStartMs,
  getNominalTimeframeDurationSec,
  isForexNyInstrument,
  parseTimeframeInput,
  type CandleCountdownMarketContext,
} from '../utils/timeframe';

export const VOLUME_BUBBLES_DAY_MS = 86_400_000;
export const VOLUME_BUBBLES_MIN_LOOKBACK_DAYS = 30;

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export interface StoredBubbleTrade {
  key: string;
  trade: TimeSalesTradeRecord;
}

export interface PersistedLargeOrderBubble {
  key: string;
  side: 'BUY' | 'SELL';
  qty: number;
  price: number;
  notionalValue: number;
  timestampMs: number;
}

export interface BubbleCandidate {
  key: string;
  side: 'BUY' | 'SELL';
  qty: number;
  price: number;
  notional?: number;
  fillCount?: number;
  buyQty?: number;
  sellQty?: number;
  buyRatio?: number;
  priceLevelsSwept?: number;
  isSweep?: boolean;
  isEstimated?: boolean;
  timestampMs: number;
  tooltip: string;
  label?: string;
  isLivePrint?: boolean;
  isWhale?: boolean;
  source?: 'LIVE_TRADE' | 'WHALE_ALERT' | 'FOOTPRINT_CLUSTER' | 'OHLC_SPIKE';
}

export interface PositionedBubble {
  key: string;
  side: 'BUY' | 'SELL';
  qty: number;
  price: number;
  notional: number;
  fillCount: number;
  buyQty: number;
  sellQty: number;
  buyRatio: number;
  priceLevelsSwept: number;
  isSweep: boolean;
  isEstimated: boolean;
  timestampMs: number;
  x: number;
  y: number;
  radius: number;
  label: string;
  tooltip: string;
  isLivePrint: boolean;
  isWhale: boolean;
  source: 'LIVE_TRADE' | 'WHALE_ALERT' | 'FOOTPRINT_CLUSTER' | 'OHLC_SPIKE';
}

export interface AdaptiveBubbleFloors {
  liveNotionalFloor: number;
  barNotionalFloor: number;
  footprintNotionalFloor: number;
  medianBarNotional: number;
}

export interface VolumeBubbleEngineStats {
  totalBubbles: number;
  liveTradeCount: number;
  persistedWhaleCount: number;
  footprintClusterCount: number;
  ohlcSpikeCount: number;
  totalBuyQty: number;
  totalSellQty: number;
  netDeltaQty: number;
  totalBuyNotional: number;
  totalSellNotional: number;
  largestBubble: BubbleCandidate | null;
}

export interface VolumeBubbleEngineInput {
  candles: readonly CanonicalCandle[];
  timeframe: Timeframe;
  liveTrades: readonly StoredBubbleTrade[];
  persistedLargeOrders: readonly PersistedLargeOrderBubble[];
  base1mCandles?: readonly CanonicalCandle[];
  history30dCandles?: readonly CanonicalCandle[];
  base1mFpMap?: ReadonlyMap<number, FootprintCandle>;
  chartFpMap?: ReadonlyMap<number, FootprintCandle>;
  minQty: number;
  maxQty?: number;
  minNotional: number;
  sideFilter?: BigTradeSideFilter;
  labelMode?: BigTradeLabelMode;
  whaleHighlight?: boolean;
  lookbackDays: number;
  aggregationMs: number;
  replayCutoffMs: number | null;
  isInrMarket: boolean;
  currencySymbol: string;
  nowMs?: number;
}

export interface VolumeBubbleEngineResult {
  candidates: BubbleCandidate[];
  stats: VolumeBubbleEngineStats;
}

export interface BubbleCoordinateProjector {
  timeToCoordinate: (timeSec: number) => number | null;
  priceToCoordinate: (price: number) => number | null;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatCompactBubbleValue(qty: number): string {
  if (!Number.isFinite(qty)) return '0';
  const abs = Math.abs(qty);
  if (abs >= 1_000_000) return `${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(abs / 1_000).toFixed(1)}K`;
  if (abs >= 10) return String(Math.round(abs));
  if (abs >= 1) return Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
  if (abs >= 0.05) return abs.toFixed(1);
  return abs.toFixed(2);
}

export function formatCompactNotional(notional: number, currencySymbol: string): string {
  if (!Number.isFinite(notional) || notional <= 0) return '';
  if (notional >= 1_000_000_000) return `${currencySymbol}${(notional / 1_000_000_000).toFixed(2)}B`;
  if (notional >= 1_000_000) return `${currencySymbol}${(notional / 1_000_000).toFixed(2)}M`;
  if (notional >= 1_000) return `${currencySymbol}${(notional / 1_000).toFixed(1)}K`;
  return `${currencySymbol}${Math.round(notional)}`;
}

export function formatBubblePrice(val: number, maxFractionDigits = 4): string {
  if (!Number.isFinite(val)) return '0';
  return val.toLocaleString('en-US', { maximumFractionDigits: maxFractionDigits });
}

/**
 * Ultra-fast zero-Intl timestamp formatter (~500x faster than Date.toLocaleTimeString).
 */
export function formatBubbleTimestamp(tsMs: number, includeDate: boolean): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '--:--:--';
  const d = new Date(tsMs);
  const timeStr = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  if (!includeDate) return timeStr;
  return `${MONTH_SHORT_NAMES[d.getMonth()]} ${d.getDate()}, ${timeStr}`;
}

export function computeBubblePercentile(values: readonly number[], quantile: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * quantile)));
  return sorted[idx];
}

function clampFinite(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * Computes a clean 1 / 2 / 5 * 10^n price bucket step (~4 bps) relative to asset price
 * so BTC ($95,000), ETH ($3,000), NIFTY (25,000), and small-caps aggregate cleanly without
 * fragmenting a single institutional sweep into tiny arbitrary price slots.
 */
export function computeAdaptivePriceStep(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0.0001;
  const target = price * 0.0004;
  const exp = Math.floor(Math.log10(target));
  const pow10 = Math.pow(10, exp);
  const mantissa = target / pow10;
  const nice = mantissa <= 1.5 ? 1 : mantissa <= 3.5 ? 2 : mantissa <= 7.5 ? 5 : 10;
  return nice * pow10;
}

/**
 * Asset-adaptive institutional notional floors derived from recent median bar turnover.
 * Automatically scales up on high-liquidity mega-caps (BTC/ETH/NIFTY) to cut retail noise
 * and scales down on mid/small-cap altcoins & NSE equities so genuine institutional blocks appear.
 */
export function computeAdaptiveBubbleFloors(
  candles: readonly CanonicalCandle[],
  timeframe: Timeframe | string | undefined,
  isInrMarket: boolean,
): AdaptiveBubbleFloors {
  const defaultLive = isInrMarket ? 100_000 : 5_000;
  const defaultBar = isInrMarket ? 500_000 : 25_000;
  const defaultFp = isInrMarket ? 250_000 : 15_000;

  const recentStart = Math.max(0, candles.length - 120);
  const barNotionals: number[] = [];
  for (let i = recentStart; i < candles.length; i += 1) {
    const c = candles[i];
    const vol = Number(c?.volume || 0);
    const close = Number(c?.close || 0);
    if (Number.isFinite(vol) && vol > 0 && Number.isFinite(close) && close > 0) {
      barNotionals.push(vol * close);
    }
  }
  if (barNotionals.length < 5) {
    return {
      liveNotionalFloor: defaultLive,
      barNotionalFloor: defaultBar,
      footprintNotionalFloor: defaultFp,
      medianBarNotional: 0,
    };
  }

  const medianBarNotional = computeBubblePercentile(barNotionals, 0.5);
  const nominalSec = timeframe ? getNominalTimeframeDurationSec(timeframe) : null;
  const barIntervalMs =
    nominalSec && nominalSec > 0 ? nominalSec * 1000 : inferBubbleCandleIntervalMs(candles);
  const barDurationMin = Math.max(1, barIntervalMs / 60_000);
  const notionalPerMin = medianBarNotional / barDurationMin;

  const liveNotionalFloor = isInrMarket
    ? clampFinite(notionalPerMin * 0.04, 25_000, 2_500_000)
    : clampFinite(notionalPerMin * 0.04, 1_500, 150_000);
  const barNotionalFloor = isInrMarket
    ? clampFinite(medianBarNotional * 1.5, 50_000, 5_000_000)
    : clampFinite(medianBarNotional * 1.5, 3_000, 500_000);
  const footprintNotionalFloor = isInrMarket
    ? clampFinite(medianBarNotional * 0.45, 35_000, 2_500_000)
    : clampFinite(medianBarNotional * 0.45, 2_000, 250_000);

  return {
    liveNotionalFloor,
    barNotionalFloor,
    footprintNotionalFloor,
    medianBarNotional,
  };
}

export interface MergedLiveSweepPrint {
  key: string;
  side: 'BUY' | 'SELL';
  qty: number;
  price: number;
  fillCount: number;
  priceLevelsSwept: number;
  isSweep: boolean;
  timestampMs: number;
}

/**
 * Pass 1 live-tape sweep merger: collapses consecutive same-side market fills that walk
 * across >= 2 distinct price levels within `sweepWindowMs` (default 300ms, strict total span cap
 * to prevent infinite chaining) into a single VWAP-priced Institutional Sweep bubble.
 * Same-price fills are preserved individually so downstream time-bucketing or raw print mode stays exact.
 */
export function mergeInstitutionalLiveSweeps(
  trades: ReadonlyArray<{
    key: string;
    side: 'BUY' | 'SELL';
    qty: number;
    price: number;
    timestampMs: number;
  }>,
  sweepWindowMs = 300,
): MergedLiveSweepPrint[] {
  if (trades.length === 0) return [];
  let isChronological = true;
  for (let i = 1; i < trades.length; i += 1) {
    if (trades[i].timestampMs < trades[i - 1].timestampMs) {
      isChronological = false;
      break;
    }
  }
  const ordered = isChronological
    ? trades
    : [...trades].sort((a, b) => a.timestampMs - b.timestampMs);

  const output: MergedLiveSweepPrint[] = [];
  let i = 0;
  while (i < ordered.length) {
    const first = ordered[i];
    let totalQty = first.qty;
    let priceQtySum = first.price * first.qty;
    const uniquePrices = new Set<number>([Math.round(first.price * 1e8) / 1e8]);
    let j = i + 1;

    while (j < ordered.length) {
      const next = ordered[j];
      if (next.side !== first.side) break;
      if (next.timestampMs - first.timestampMs > sweepWindowMs) break;
      if (Math.abs(next.price - first.price) / Math.max(first.price, 1e-9) > 0.015) break;
      totalQty += next.qty;
      priceQtySum += next.price * next.qty;
      uniquePrices.add(Math.round(next.price * 1e8) / 1e8);
      j += 1;
    }

    const fillCount = j - i;
    if (uniquePrices.size >= 2 && fillCount >= 2) {
      output.push({
        key: `sweep:${first.key}:${fillCount}x${uniquePrices.size}`,
        side: first.side,
        qty: totalQty,
        price: priceQtySum / Math.max(1e-9, totalQty),
        fillCount,
        priceLevelsSwept: uniquePrices.size,
        isSweep: true,
        timestampMs: first.timestampMs,
      });
    } else {
      for (let k = i; k < j; k += 1) {
        const item = ordered[k];
        output.push({
          key: item.key,
          side: item.side,
          qty: item.qty,
          price: item.price,
          fillCount: 1,
          priceLevelsSwept: 1,
          isSweep: false,
          timestampMs: item.timestampMs,
        });
      }
    }
    i = j;
  }

  return output;
}

/**
 * Strictly identify genuine Forex / OTC currency instruments.
 * Returns false for Crypto, Futures, Spot, US Equities, Indices, and Options.
 */
export function isForexInstrument(
  instrument: Instrument | null | undefined,
  instrumentId?: string | null,
): boolean {
  const category = String(instrument?.assetCategory || '').trim().toUpperCase();
  const product = String(instrument?.productType || '').trim().toUpperCase();
  if (category === 'FOREX' || product === 'FOREX') {
    return true;
  }
  if (
    category === 'CRYPTO' ||
    category === 'STOCK' ||
    category === 'INDEX' ||
    category === 'OPTIONS' ||
    product === 'SPOT' ||
    product === 'FUTURES' ||
    product === 'STOCK' ||
    product === 'INDEX' ||
    product === 'OPTIONS'
  ) {
    return false;
  }
  const instKey = String(instrumentId || instrument?.id || '').trim().toUpperCase();
  return instKey.startsWith('EXNESS:FOREX:');
}

/**
 * Find the active chart candle containing `timeMs` (largest openTimeMs <= timeMs),
 * projecting fine 1m / quote timestamps onto higher-timeframe bars on the X axis.
 */
export function findContainingCandle(
  candles: readonly CanonicalCandle[],
  timeMs: number,
): CanonicalCandle | null {
  if (candles.length === 0) return null;
  let low = 0;
  let high = candles.length - 1;
  if (timeMs <= candles[0].openTimeMs) return candles[0];
  if (timeMs >= candles[high].openTimeMs) return candles[high];
  while (low <= high) {
    const mid = (low + high) >> 1;
    const midMs = candles[mid].openTimeMs;
    if (midMs === timeMs) return candles[mid];
    if (midMs < timeMs) low = mid + 1;
    else high = mid - 1;
  }
  return high >= 0 ? candles[high] : candles[0];
}

export function findContainingCandleMs(
  candles: readonly CanonicalCandle[],
  timeMs: number,
): number | null {
  return findContainingCandle(candles, timeMs)?.openTimeMs ?? null;
}

export function inferBubbleCandleIntervalMs(candles: readonly CanonicalCandle[]): number {
  if (candles.length < 2) return 3_600_000;
  const start = Math.max(1, candles.length - 20);
  const diffs: number[] = [];
  for (let i = start; i < candles.length; i += 1) {
    const d = candles[i].openTimeMs - candles[i - 1].openTimeMs;
    if (Number.isFinite(d) && d > 0) diffs.push(d);
  }
  if (diffs.length === 0) return 60_000;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

/**
 * Aligns a trade/bubble timestamp to its canonical chart candle open timestamp (ms).
 * Uses NY 17:00 DST-aware rollover (`21:00 UTC` EDT / `22:00 UTC` EST) for Forex/CFD
 * multi-hour (`2h/4h/6h/8h/12h`) and `1D` series instead of raw UTC `Math.floor`.
 */
export function alignBubbleBucketOpenMs(
  tsMs: number,
  timeframe: string | undefined,
  marketContext?: CandleCountdownMarketContext | string | null,
): number {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return 0;
  const parsed = timeframe ? parseTimeframeInput(timeframe) : null;
  const nominalSec = timeframe ? getNominalTimeframeDurationSec(timeframe) : null;
  const tfMs = nominalSec && nominalSec > 0 ? nominalSec * 1000 : 60_000;

  if (parsed && isForexNyInstrument(marketContext)) {
    if (
      parsed.unit === 'h' &&
      tfMs > 3_600_000 &&
      tfMs < 86_400_000 &&
      tfMs % 3_600_000 === 0
    ) {
      return alignForexMultiHourBucketOpenMs(tsMs, tfMs);
    }
    if (parsed.unit === 'D' && parsed.count === 1) {
      const nyStartMs = getForexNyTradingDayStartMs(tsMs);
      const dt = new Date(nyStartMs);
      const nextDayUtc = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + 1);
      return new Date(nextDayUtc).getUTCDay() === 6 ? nextDayUtc + 2 * 86_400_000 : nextDayUtc;
    }
  }

  return Math.floor(tsMs / tfMs) * tfMs;
}

/**
 * Sanitizes incoming raw Time & Sales records and deduplicates against `seenKeys`
 * while disambiguating identical fills within the same batch.
 */
export function normalizeAndDeduplicateBubbleTrades(
  incoming: readonly TimeSalesTradeRecord[],
  seenKeys: Set<string>,
  fallbackNowMs = Date.now(),
): StoredBubbleTrade[] {
  const batchFingerprintCounts = new Map<string, number>();
  const additions: StoredBubbleTrade[] = [];

  for (const rawT of incoming) {
    const rawObj = rawT as unknown as Record<string, unknown>;
    const tPrice = Number(rawObj?.price);
    const tQty = Number(rawObj?.quantity !== undefined ? rawObj.quantity : rawObj?.qty);
    if (!rawT || !Number.isFinite(tPrice) || !Number.isFinite(tQty) || tPrice <= 0 || tQty <= 0) {
      continue;
    }
    const rawSide = String(rawObj.aggressorSide ?? rawObj.side ?? 'UNCLASSIFIED').toUpperCase();
    const t: TimeSalesTradeRecord = {
      ...rawT,
      price: tPrice,
      quantity: tQty,
      timestampMs: Number.isFinite(Number(rawObj.timestampMs))
        ? Number(rawObj.timestampMs)
        : fallbackNowMs,
      aggressorSide: rawSide === 'BUY' ? 'BUY' : rawSide === 'SELL' ? 'SELL' : 'UNCLASSIFIED',
    };
    let dedupKey: string;
    if (t.hasExplicitTradeId && t.tradeId) {
      dedupKey = `id:${t.tradeId}`;
    } else {
      const fpBase = `fp:${t.timestampMs}:${t.price}:${t.quantity}:${t.aggressorSide}`;
      const occ = batchFingerprintCounts.get(fpBase) ?? 0;
      batchFingerprintCounts.set(fpBase, occ + 1);
      dedupKey = `${fpBase}#${occ}`;
    }
    if (seenKeys.has(dedupKey)) {
      continue;
    }
    seenKeys.add(dedupKey);
    additions.push({ key: dedupKey, trade: t });
  }

  return additions;
}

/**
 * Core pure-TS Volume Bubbles engine.
 * Combines live trades, persisted institutional whales, historical Footprint delta clusters,
 * and statistical OHLCV volume spikes into ranked, deduplicated bubble candidates + telemetry.
 */
export function computeVolumeBubbles(input: VolumeBubbleEngineInput): VolumeBubbleEngineResult {
  const {
    candles,
    timeframe,
    liveTrades,
    persistedLargeOrders,
    base1mCandles = [],
    history30dCandles = [],
    base1mFpMap,
    chartFpMap,
    replayCutoffMs,
    isInrMarket,
    currencySymbol,
  } = input;

  const nowMs = input.nowMs ?? Date.now();
  const minQty = Math.max(0, Number(input.minQty) || 0);
  const maxQty = Math.max(0, Number(input.maxQty) || 0);
  const minNotional = Math.max(0, Number(input.minNotional) || 0);
  const sideFilter: BigTradeSideFilter =
    input.sideFilter === 'BUY' || input.sideFilter === 'SELL' ? input.sideFilter : 'ALL';
  const labelMode: BigTradeLabelMode = input.labelMode ?? 'qty';
  const whaleHighlight = input.whaleHighlight !== false;
  const lookbackDays = Math.max(VOLUME_BUBBLES_MIN_LOOKBACK_DAYS, Number(input.lookbackDays) || VOLUME_BUBBLES_MIN_LOOKBACK_DAYS);
  const aggMs = Math.max(0, Number(input.aggregationMs) || 0);

  const rawMaxMs =
    candles.length > 0
      ? candles[candles.length - 1].openTimeMs + VOLUME_BUBBLES_DAY_MS
      : nowMs + VOLUME_BUBBLES_DAY_MS;
  const maxChartMs = replayCutoffMs !== null ? Math.min(rawMaxMs, replayCutoffMs) : rawMaxMs;
  const anchorEndMs =
    replayCutoffMs !== null
      ? replayCutoffMs
      : candles.length > 0
        ? candles[candles.length - 1].openTimeMs
        : nowMs;
  const lookbackCutoffMs = anchorEndMs - lookbackDays * VOLUME_BUBBLES_DAY_MS;
  const minChartMs =
    candles.length > 0 ? Math.max(candles[0].openTimeMs, lookbackCutoffMs) : lookbackCutoffMs;
  const spanDays = Math.max(1, (anchorEndMs - minChartMs) / VOLUME_BUBBLES_DAY_MS);
  const showDateInTooltip = spanDays >= 1.5;

  // Asset-adaptive institutional notional floors when user leaves Min Qty & Min Notional at Auto (0)
  const adaptiveFloors = computeAdaptiveBubbleFloors(candles, timeframe, isInrMarket);
  const autoLiveNotionalFloor = adaptiveFloors.liveNotionalFloor;
  const autoFpNotionalFloor = adaptiveFloors.footprintNotionalFloor;

  const visibleLiveTrades = liveTrades.filter((item) => {
    const ts = item?.trade?.timestampMs;
    if (!Number.isFinite(ts)) return false;
    if (replayCutoffMs !== null && ts > replayCutoffMs) return false;
    if (candles.length >= 2 && ts < minChartMs) return false;
    return true;
  });

  // 1. Live Time & Sales Institutional Sweep Merging + Adaptive VWAP Aggregation
  let aggregatedLive: Array<{
    key: string;
    side: 'BUY' | 'SELL';
    qty: number;
    price: number;
    fillCount: number;
    priceLevelsSwept: number;
    isSweep: boolean;
    buyQty: number;
    sellQty: number;
    buyRatio: number;
    isEstimated: boolean;
    timestampMs: number;
    source: 'LIVE_TRADE';
  }> = [];

  const effectiveAggMs =
    aggMs > 0 ? aggMs : candles.length >= 2 && minQty === 0 && minNotional === 0 ? 15_000 : 0;

  let prevLivePrice: number | null = null;
  let lastTickRuleSide: 'BUY' | 'SELL' = 'BUY';
  const classifyLiveSide = (rawSide: string, price: number): 'BUY' | 'SELL' => {
    if (rawSide === 'BUY') {
      prevLivePrice = price;
      lastTickRuleSide = 'BUY';
      return 'BUY';
    }
    if (rawSide === 'SELL') {
      prevLivePrice = price;
      lastTickRuleSide = 'SELL';
      return 'SELL';
    }
    // Tick-rule fallback for UNCLASSIFIED fills instead of blindly attributing everything as BUY
    if (prevLivePrice !== null) {
      if (price > prevLivePrice) lastTickRuleSide = 'BUY';
      else if (price < prevLivePrice) lastTickRuleSide = 'SELL';
    }
    prevLivePrice = price;
    return lastTickRuleSide;
  };

  const classifiedLive: Array<{
    key: string;
    side: 'BUY' | 'SELL';
    qty: number;
    price: number;
    timestampMs: number;
  }> = [];
  for (const item of visibleLiveTrades) {
    const t = item.trade;
    if (!Number.isFinite(t.price) || !Number.isFinite(t.quantity) || t.price <= 0 || t.quantity <= 0) {
      continue;
    }
    classifiedLive.push({
      key: item.key,
      side: classifyLiveSide(t.aggressorSide, t.price),
      qty: t.quantity,
      price: t.price,
      timestampMs: t.timestampMs,
    });
  }

  // Pass 1: Collapse consecutive same-side fills walking >= 2 price levels within 300ms into 1 Institutional Sweep
  const sweepMergedLive = mergeInstitutionalLiveSweeps(classifiedLive, 300);

  if (effectiveAggMs > 0) {
    const buckets = new Map<
      string,
      {
        key: string;
        side: 'BUY' | 'SELL';
        qty: number;
        priceSum: number;
        fillCount: number;
        priceLevelsSwept: number;
        isSweep: boolean;
        ts: number;
      }
    >();
    for (const item of sweepMergedLive) {
      const bucketTs = Math.floor(item.timestampMs / effectiveAggMs) * effectiveAggMs;
      const step = computeAdaptivePriceStep(item.price);
      const priceSlot = Math.round(item.price / step) * step;
      const bKey = `${bucketTs}:${item.side}:${priceSlot.toPrecision(8)}`;
      const cur = buckets.get(bKey);
      if (!cur) {
        buckets.set(bKey, {
          key: item.isSweep ? item.key : `agg:${bKey}`,
          side: item.side,
          qty: item.qty,
          priceSum: item.price * item.qty,
          fillCount: item.fillCount,
          priceLevelsSwept: item.priceLevelsSwept,
          isSweep: item.isSweep,
          ts: item.isSweep ? item.timestampMs : bucketTs,
        });
      } else {
        cur.qty += item.qty;
        cur.priceSum += item.price * item.qty;
        cur.fillCount += item.fillCount;
        cur.priceLevelsSwept = Math.max(cur.priceLevelsSwept, item.priceLevelsSwept);
        cur.isSweep = cur.isSweep || item.isSweep;
      }
    }
    for (const b of buckets.values()) {
      const buyRatio = b.side === 'BUY' ? 1 : 0;
      aggregatedLive.push({
        key: b.key,
        side: b.side,
        qty: b.qty,
        price: b.priceSum / Math.max(1e-9, b.qty),
        fillCount: b.fillCount,
        priceLevelsSwept: b.priceLevelsSwept,
        isSweep: b.isSweep,
        buyQty: b.side === 'BUY' ? b.qty : 0,
        sellQty: b.side === 'SELL' ? b.qty : 0,
        buyRatio,
        isEstimated: false,
        timestampMs: b.ts,
        source: 'LIVE_TRADE',
      });
    }
  } else {
    for (const item of sweepMergedLive) {
      const buyRatio = item.side === 'BUY' ? 1 : 0;
      aggregatedLive.push({
        key: item.key,
        side: item.side,
        qty: item.qty,
        price: item.price,
        fillCount: item.fillCount,
        priceLevelsSwept: item.priceLevelsSwept,
        isSweep: item.isSweep,
        buyQty: item.side === 'BUY' ? item.qty : 0,
        sellQty: item.side === 'SELL' ? item.qty : 0,
        buyRatio,
        isEstimated: false,
        timestampMs: item.timestampMs,
        source: 'LIVE_TRADE',
      });
    }
  }

  if (minQty > 0) {
    aggregatedLive = aggregatedLive.filter((b) => b.qty >= minQty);
  }
  if (maxQty > 0) {
    aggregatedLive = aggregatedLive.filter((b) => b.qty <= maxQty);
  }
  if (minNotional > 0) {
    aggregatedLive = aggregatedLive.filter((b) => b.qty * b.price >= minNotional);
  }
  if (sideFilter !== 'ALL') {
    aggregatedLive = aggregatedLive.filter((b) => b.side === sideFilter);
  }
  if (minQty === 0 && minNotional === 0 && candles.length >= 2) {
    // Deterministic candle-derived adaptive floor (independent of how long this PC tab
    // has been open or how many retail dust fills arrived during the current session).
    aggregatedLive = aggregatedLive
      .filter((b) => b.qty >= 0.05 && b.qty * b.price >= autoLiveNotionalFloor)
      .sort((a, b) => b.qty * b.price - a.qty * a.price)
      .slice(0, 12);
  }

  // 2. 30-Day Persisted Institutional Whales + Real-Time Whale Alerts
  const persistedWhaleRaw: Array<{
    key: string;
    side: 'BUY' | 'SELL';
    qty: number;
    price: number;
    notional: number;
    buyQty: number;
    sellQty: number;
    buyRatio: number;
    priceLevelsSwept: number;
    isSweep: boolean;
    isEstimated: boolean;
    timestampMs: number;
    source: 'WHALE_ALERT';
  }> = [];

  for (const w of persistedLargeOrders) {
    if (
      !w ||
      !Number.isFinite(w.timestampMs) ||
      !Number.isFinite(w.qty) ||
      !Number.isFinite(w.price) ||
      w.qty <= 0 ||
      w.price <= 0
    ) {
      continue;
    }
    if (w.timestampMs < minChartMs || w.timestampMs > maxChartMs) continue;
    if (sideFilter !== 'ALL' && w.side !== sideFilter) continue;
    if (minQty > 0 && w.qty < minQty) continue;
    if (maxQty > 0 && w.qty > maxQty) continue;
    const notional =
      Number.isFinite(w.notionalValue) && w.notionalValue > 0 ? w.notionalValue : w.qty * w.price;
    if (minNotional > 0 && notional < minNotional) continue;
    if (minQty === 0 && minNotional === 0 && notional < autoLiveNotionalFloor) continue;
    persistedWhaleRaw.push({
      key: w.key,
      side: w.side,
      qty: w.qty,
      price: w.price,
      notional,
      buyQty: w.side === 'BUY' ? w.qty : 0,
      sellQty: w.side === 'SELL' ? w.qty : 0,
      buyRatio: w.side === 'BUY' ? 1 : 0,
      priceLevelsSwept: 1,
      isSweep: false,
      isEstimated: false,
      timestampMs: w.timestampMs,
      source: 'WHALE_ALERT',
    });
  }

  // Deduplicate cross-device whale prints captured with different local UUIDs within 2s & 5bps
  const dedupedWhaleRaw: typeof persistedWhaleRaw = [];
  for (let i = 0; i < persistedWhaleRaw.length; i += 1) {
    const candidate = persistedWhaleRaw[i];
    let isDup = false;
    for (let j = 0; j < dedupedWhaleRaw.length; j += 1) {
      const existing = dedupedWhaleRaw[j];
      if (
        existing.side === candidate.side &&
        Math.abs(existing.timestampMs - candidate.timestampMs) <= 2_000 &&
        Math.abs(existing.price - candidate.price) <= Math.max(existing.price * 0.0005, 1e-6) &&
        Math.abs(existing.qty - candidate.qty) <= Math.max(existing.qty * 0.02, 1e-6)
      ) {
        isDup = true;
        break;
      }
    }
    if (!isDup) dedupedWhaleRaw.push(candidate);
  }

  const maxWhaleCap = minQty > 0 || minNotional > 0 ? 180 : 90;
  const persistedWhaleBubbles =
    dedupedWhaleRaw.length > maxWhaleCap
      ? dedupedWhaleRaw.sort((a, b) => b.notional - a.notional).slice(0, maxWhaleCap)
      : dedupedWhaleRaw;

  // Deduplicate real-time whales that already appear in aggregatedLive (accounting for effectiveAggMs bucket span)
  const dedupWindowMs = Math.max(2_500, effectiveAggMs + 2_500);
  if (persistedWhaleBubbles.length > 0 && aggregatedLive.length > 0) {
    aggregatedLive = aggregatedLive.filter((live) => {
      for (let i = 0; i < persistedWhaleBubbles.length; i++) {
        const w = persistedWhaleBubbles[i];
        if (
          w.side === live.side &&
          Math.abs(w.timestampMs - live.timestampMs) <= dedupWindowMs &&
          Math.abs(w.price - live.price) <= Math.max(w.price * 0.0005, 1e-6)
        ) {
          return false;
        }
      }
      return true;
    });
  }

  // 3. Full 30-Day Multi-Resolution Historical Timeline Assembly (preserving live candles newer than base1mCandles!)
  const useBase1mCandles = timeframe !== '1m' && base1mCandles.length >= 20;
  const useBase1mFp = timeframe !== '1m' && Boolean(base1mFpMap && base1mFpMap.size > 0);

  const byOpenMs = new Map<number, CanonicalCandle>();
  const base1mOpenSet = new Set<number>();
  if (useBase1mCandles) {
    const base1mStartMs = base1mCandles[0].openTimeMs;
    const base1mEndMs = base1mCandles[base1mCandles.length - 1].openTimeMs;
    for (const c of candles) {
      if (
        c.openTimeMs >= minChartMs &&
        c.openTimeMs <= maxChartMs &&
        (c.openTimeMs < base1mStartMs || c.openTimeMs > base1mEndMs)
      ) {
        byOpenMs.set(c.openTimeMs, c);
      }
    }
    for (const c of base1mCandles) {
      if (c.openTimeMs >= minChartMs && c.openTimeMs <= maxChartMs) {
        byOpenMs.set(c.openTimeMs, c);
        base1mOpenSet.add(c.openTimeMs);
      }
    }
  } else {
    for (const c of candles) {
      if (c.openTimeMs >= minChartMs && c.openTimeMs <= maxChartMs) {
        byOpenMs.set(c.openTimeMs, c);
      }
    }
  }

  const scopedHistory30d =
    history30dCandles.length > 0
      ? history30dCandles.filter((hc) => hc.openTimeMs >= lookbackCutoffMs && hc.openTimeMs <= maxChartMs)
      : [];

  if (scopedHistory30d.length > 0 && candles.length >= 2) {
    let earliestCovered = Number.POSITIVE_INFINITY;
    for (const ts of byOpenMs.keys()) {
      if (ts < earliestCovered) earliestCovered = ts;
    }
    for (const hc of scopedHistory30d) {
      if (hc.openTimeMs >= minChartMs && hc.openTimeMs < earliestCovered) {
        byOpenMs.set(hc.openTimeMs, hc);
      }
    }
  }

  const sourceCandles = Array.from(byOpenMs.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
  const fpMap = useBase1mFp ? base1mFpMap : chartFpMap;

  // Suppress duplicate historical footprint/OHLC spikes on any candle that already has a live/whale print
  const liveCoveredOpenMs = new Set<number>();
  const liveMinuteBuckets = new Set<number>();
  for (const w of persistedWhaleBubbles) {
    liveMinuteBuckets.add(Math.floor(w.timestampMs / 60_000) * 60_000);
    const containing = findContainingCandleMs(sourceCandles, w.timestampMs);
    if (containing !== null) liveCoveredOpenMs.add(containing);
  }
  for (const b of aggregatedLive) {
    liveMinuteBuckets.add(Math.floor(b.timestampMs / 60_000) * 60_000);
    const containing = findContainingCandleMs(sourceCandles, b.timestampMs);
    if (containing !== null) liveCoveredOpenMs.add(containing);
  }

  const historicalRaw: Array<{
    key: string;
    side: 'BUY' | 'SELL';
    qty: number;
    price: number;
    buyQty: number;
    sellQty: number;
    buyRatio: number;
    priceLevelsSwept: number;
    isSweep: boolean;
    isEstimated: boolean;
    timestampMs: number;
    source: 'FOOTPRINT_CLUSTER' | 'OHLC_SPIKE';
  }> = [];

  const fpCoveredMs = new Set<number>();
  const maxAutoFpBubbles = Math.min(90, Math.max(14, Math.round(spanDays * 2.5)));
  const maxAutoOhlcBubbles = Math.min(90, Math.max(12, Math.round(spanDays * 2.5)));
  const MAX_MANUAL_STAGE_CAP = 300;

  // 4. Historical Footprint Peak Delta-Cluster Extraction (strictly directional with exact Bid/Ask split)
  let footprintClusterCount = 0;
  if (sourceCandles.length > 0 && fpMap && fpMap.size > 0) {
    const fpSamples: Array<{
      candleMs: number;
      price: number;
      side: 'BUY' | 'SELL';
      mag: number;
      buyQty: number;
      sellQty: number;
      buyRatio: number;
    }> = [];
    for (const c of sourceCandles) {
      const fp = fpMap.get(c.openTimeMs);
      if (!fp || !Array.isArray(fp.levels) || fp.levels.length === 0) continue;
      // Strict Bar Replay guard: skip footprint clusters containing trades beyond replayCutoffMs
      if (
        replayCutoffMs !== null &&
        typeof fp.lastTradeMs === 'number' &&
        Number.isFinite(fp.lastTradeMs) &&
        fp.lastTradeMs > replayCutoffMs
      ) {
        continue;
      }
      fpCoveredMs.add(c.openTimeMs);
      const minBucket = Math.floor(c.openTimeMs / 60_000) * 60_000;
      if (liveMinuteBuckets.has(minBucket) || liveCoveredOpenMs.has(c.openTimeMs)) continue;

      let bestDeltaLvl: (typeof fp.levels)[number] | null = null;
      let bestDeltaScore = 0;
      let bestVolLvl: (typeof fp.levels)[number] | null = null;
      let bestVolScore = 0;
      for (let i = 0; i < fp.levels.length; i += 1) {
        const lvl = fp.levels[i];
        if (!lvl) continue;
        const dAbs = Math.abs(Number(lvl.delta) || 0);
        if (dAbs > bestDeltaScore) {
          bestDeltaScore = dAbs;
          bestDeltaLvl = lvl;
        }
        const vTotal = Number(lvl.totalVolume) || 0;
        if (vTotal > bestVolScore) {
          bestVolScore = vTotal;
          bestVolLvl = lvl;
        }
      }
      const bestLvl = bestDeltaScore > 0 ? bestDeltaLvl : bestVolLvl;
      if (!bestLvl) continue;
      const rawPrice = Number(bestLvl.priceLevel);
      const rawDelta = Number.isFinite(Number(bestLvl.delta)) ? Number(bestLvl.delta) : 0;
      const rawTotal = Number(bestLvl.totalVolume);
      const mag = rawDelta !== 0 ? Math.abs(rawDelta) : rawTotal;
      if (!Number.isFinite(rawPrice) || rawPrice <= 0 || !Number.isFinite(mag) || mag <= 0) continue;
      const side: 'BUY' | 'SELL' =
        rawDelta > 0 ? 'BUY' : rawDelta < 0 ? 'SELL' : c.close >= c.open ? 'BUY' : 'SELL';
      const askVol = Math.max(0, Number(bestLvl.askVolume) || 0);
      const bidVol = Math.max(0, Number(bestLvl.bidVolume) || 0);
      const sideSum = askVol + bidVol;
      const buyQty = sideSum > 0 ? askVol : side === 'BUY' ? mag : 0;
      const sellQty = sideSum > 0 ? bidVol : side === 'SELL' ? mag : 0;
      const buyRatio = sideSum > 0 ? clampFinite(askVol / sideSum, 0, 1) : side === 'BUY' ? 1 : 0;
      fpSamples.push({
        candleMs: c.openTimeMs,
        price: rawPrice,
        side,
        mag,
        buyQty,
        sellQty,
        buyRatio,
      });
    }

    if (fpSamples.length > 0) {
      const mags = fpSamples.map((s) => s.mag);
      const mean = mags.reduce((a, b) => a + b, 0) / mags.length;
      const variance = mags.reduce((a, b) => a + (b - mean) ** 2, 0) / mags.length;
      const autoThr = Math.max(0.05, mean + 1.85 * Math.sqrt(variance));
      // Respect manual minNotional even when minQty === 0
      const effQtyThr = minQty > 0 ? minQty : minNotional > 0 ? 0 : autoThr;

      const sortedFiltered = fpSamples
        .filter((s) => {
          if (sideFilter !== 'ALL' && s.side !== sideFilter) return false;
          if (s.mag < effQtyThr) return false;
          if (maxQty > 0 && s.mag > maxQty) return false;
          const notional = s.mag * s.price;
          if (minNotional > 0 && notional < minNotional) return false;
          if (minQty === 0 && minNotional === 0 && notional < autoFpNotionalFloor) return false;
          return true;
        })
        .sort((a, b) => b.mag - a.mag);
      const fpCap = minQty > 0 || minNotional > 0 ? MAX_MANUAL_STAGE_CAP : maxAutoFpBubbles;
      const filtered = sortedFiltered.slice(0, fpCap);

      footprintClusterCount = filtered.length;
      for (const s of filtered) {
        historicalRaw.push({
          key: `fp:${s.candleMs}:${s.price}:${s.side}`,
          side: s.side,
          qty: s.mag,
          price: s.price,
          buyQty: s.buyQty,
          sellQty: s.sellQty,
          buyRatio: s.buyRatio,
          priceLevelsSwept: 1,
          isSweep: false,
          isEstimated: false,
          timestampMs: s.candleMs,
          source: 'FOOTPRINT_CLUSTER',
        });
      }
    }
  }

  // 5. Institutional OHLCV Volume-Spike Detection (uncovered bars, resolution-separated baselines!)
  let ohlcSpikeCount = 0;
  const uncoveredCandles = sourceCandles.filter(
    (c) =>
      !liveMinuteBuckets.has(Math.floor(c.openTimeMs / 60_000) * 60_000) &&
      !liveCoveredOpenMs.has(c.openTimeMs) &&
      !fpCoveredMs.has(c.openTimeMs),
  );
  if (sourceCandles.length >= 20 && uncoveredCandles.length >= 10) {
    const computeGroupSpikes = (
      group: readonly CanonicalCandle[],
      baselineSource: readonly CanonicalCandle[],
    ): CanonicalCandle[] => {
      if (group.length === 0) return [];
      const baselineVols = baselineSource
        .map((c) => Number(c.volume || 0))
        .filter((v) => Number.isFinite(v) && v > 0);
      if (baselineVols.length < 10) return [];

      const meanVol = baselineVols.reduce((a, b) => a + b, 0) / baselineVols.length;
      const varVol = baselineVols.reduce((a, b) => a + (b - meanVol) ** 2, 0) / baselineVols.length;
      const p50Vol = computeBubblePercentile(baselineVols, 0.5);
      const p95Vol = computeBubblePercentile(baselineVols, 0.95);
      const globalAutoVolThr = Math.max(0.05, meanVol + 2.0 * Math.sqrt(varVol), p95Vol);
      // Resolution-matched adaptive notional floor for this exact bar group (1m vs 15m/1h)
      const groupAdaptiveBarFloor = computeAdaptiveBubbleFloors(
        baselineSource,
        undefined,
        isInrMarket,
      ).barNotionalFloor;

      // Session-adaptive rolling threshold on longer multi-session series (>= 60 bars):
      // prevents high-volume market open bursts from washing out midday institutional prints
      // while keeping a gentle global median floor so dead zero-volume bars never false-trigger.
      const useRollingAdaptive =
        minQty === 0 && minNotional === 0 && group.length >= 60 && baselineSource === group;
      const rollingThresholds: number[] | null = useRollingAdaptive ? new Array(group.length) : null;
      if (rollingThresholds) {
        const halfWin = 24;
        const minLocalFloor = Math.max(0.05, p50Vol * 1.35);
        let winSum = 0;
        let winSqSum = 0;
        let winCount = 0;
        let left = 0;
        let right = -1;
        for (let i = 0; i < group.length; i += 1) {
          const targetRight = Math.min(group.length - 1, i + halfWin);
          const targetLeft = Math.max(0, i - halfWin);
          while (right < targetRight) {
            right += 1;
            const v = Number(group[right].volume || 0);
            if (Number.isFinite(v) && v > 0) {
              winSum += v;
              winSqSum += v * v;
              winCount += 1;
            }
          }
          while (left < targetLeft) {
            const v = Number(group[left].volume || 0);
            if (Number.isFinite(v) && v > 0) {
              winSum -= v;
              winSqSum -= v * v;
              winCount -= 1;
            }
            left += 1;
          }
          if (winCount >= 10) {
            const localMean = winSum / winCount;
            const localVar = Math.max(0, winSqSum / winCount - localMean * localMean);
            const localStd = Math.sqrt(localVar);
            const localThr = Math.max(minLocalFloor, localMean + 2.0 * localStd);
            rollingThresholds[i] = Math.min(globalAutoVolThr, localThr);
          } else {
            rollingThresholds[i] = globalAutoVolThr;
          }
        }
      }

      const matched: CanonicalCandle[] = [];
      for (let i = 0; i < group.length; i += 1) {
        const c = group[i];
        const vol = Number(c.volume || 0);
        const effVolThr =
          minQty > 0
            ? minQty
            : minNotional > 0
              ? 0
              : rollingThresholds
                ? rollingThresholds[i]
                : globalAutoVolThr;
        if (!Number.isFinite(vol) || vol <= 0 || vol < effVolThr) continue;
        if (maxQty > 0 && vol > maxQty) continue;
        if (!Number.isFinite(c.close) || c.close <= 0) continue;
        const notional = vol * c.close;
        if (minNotional > 0 && notional < minNotional) continue;
        if (minQty === 0 && minNotional === 0 && notional < groupAdaptiveBarFloor) continue;
        if (sideFilter !== 'ALL') {
          const hasTaker =
            typeof c.buyVolume === 'number' &&
            typeof c.sellVolume === 'number' &&
            Number.isFinite(c.buyVolume) &&
            Number.isFinite(c.sellVolume) &&
            c.buyVolume + c.sellVolume > 0;
          const cSide: 'BUY' | 'SELL' = (hasTaker ? c.buyVolume! >= c.sellVolume! : c.close >= c.open) ? 'BUY' : 'SELL';
          if (cSide !== sideFilter) continue;
        }
        matched.push(c);
      }
      return matched;
    };

    let matchedSpikes: CanonicalCandle[];
    if (useBase1mCandles && base1mOpenSet.size > 0) {
      const fineGroup = uncoveredCandles.filter((c) => base1mOpenSet.has(c.openTimeMs));
      const coarseGroup = uncoveredCandles.filter((c) => !base1mOpenSet.has(c.openTimeMs));
      const coarseBaseline =
        scopedHistory30d.length >= 24 && timeframe === '1h' ? scopedHistory30d : coarseGroup;
      matchedSpikes = [
        ...computeGroupSpikes(fineGroup, fineGroup),
        ...computeGroupSpikes(coarseGroup, coarseBaseline),
      ];
    } else {
      const baseline =
        scopedHistory30d.length >= 24 && timeframe === '1h' ? scopedHistory30d : uncoveredCandles;
      matchedSpikes = computeGroupSpikes(uncoveredCandles, baseline);
    }

    matchedSpikes.sort((a, b) => Number(b.volume || 0) - Number(a.volume || 0));
    const ohlcCap = minQty > 0 || minNotional > 0 ? MAX_MANUAL_STAGE_CAP : maxAutoOhlcBubbles;
    const spikes = matchedSpikes.slice(0, ohlcCap);

    ohlcSpikeCount = spikes.length;
    for (const c of spikes) {
      const hasTakerSplit =
        typeof c.buyVolume === 'number' &&
        typeof c.sellVolume === 'number' &&
        Number.isFinite(c.buyVolume) &&
        Number.isFinite(c.sellVolume) &&
        c.buyVolume + c.sellVolume > 0;
      const isBuy = hasTakerSplit ? c.buyVolume! >= c.sellVolume! : c.close >= c.open;
      const hasValidHl =
        Number.isFinite(c.low) && Number.isFinite(c.high) && c.low > 0 && c.high >= c.low;
      const range = hasValidHl ? Math.max(1e-9, c.high - c.low) : 0;
      const anchorPrice = hasValidHl
        ? isBuy
          ? c.low + range * 0.42
          : c.high - range * 0.42
        : c.close;
      if (!Number.isFinite(anchorPrice) || anchorPrice <= 0) continue;
      const totalVol = Number(c.volume || 0);
      let buyQty: number;
      let sellQty: number;
      let buyRatio: number;
      if (hasTakerSplit) {
        buyQty = Math.max(0, c.buyVolume!);
        sellQty = Math.max(0, c.sellVolume!);
        buyRatio = clampFinite(buyQty / Math.max(1e-9, buyQty + sellQty), 0, 1);
      } else {
        const clv =
          hasValidHl && c.high > c.low
            ? clampFinite((c.close - c.low) / (c.high - c.low), 0.15, 0.85)
            : isBuy
              ? 0.65
              : 0.35;
        buyRatio = isBuy ? Math.max(0.52, clv) : Math.min(0.48, clv);
        buyQty = totalVol * buyRatio;
        sellQty = totalVol * (1 - buyRatio);
      }
      historicalRaw.push({
        key: `ohlc:${c.openTimeMs}:${isBuy ? 'BUY' : 'SELL'}`,
        side: isBuy ? 'BUY' : 'SELL',
        qty: totalVol,
        price: anchorPrice,
        buyQty,
        sellQty,
        buyRatio,
        priceLevelsSwept: 1,
        isSweep: false,
        isEstimated: true,
        timestampMs: c.openTimeMs,
        source: 'OHLC_SPIKE',
      });
    }
  }

  // 6. Combine, format tooltips, identify institutional whales (P90 / 5x floor), and compute quantitative telemetry
  const combinedLive = [...aggregatedLive, ...persistedWhaleBubbles];
  const allRaw = [...combinedLive, ...historicalRaw];

  const allNotionals: number[] = [];
  for (let i = 0; i < allRaw.length; i += 1) {
    const it = allRaw[i];
    if (it && Number.isFinite(it.qty) && it.qty > 0 && Number.isFinite(it.price) && it.price > 0) {
      const n = 'notional' in it && typeof it.notional === 'number' && Number.isFinite(it.notional) && it.notional > 0
        ? it.notional
        : it.qty * it.price;
      allNotionals.push(n);
    }
  }
  const p90Notional = allNotionals.length >= 4 ? computeBubblePercentile(allNotionals, 0.9) : 0;
  const whaleNotionalGate = Math.max(autoLiveNotionalFloor * 5, p90Notional);

  const candidates: BubbleCandidate[] = [];
  let totalBuyQty = 0;
  let totalSellQty = 0;
  let totalBuyNotional = 0;
  let totalSellNotional = 0;
  let largestBubble: BubbleCandidate | null = null;
  let largestNotional = -1;

  for (let idx = 0; idx < allRaw.length; idx += 1) {
    const item = allRaw[idx];
    if (
      !item ||
      !Number.isFinite(item.qty) ||
      item.qty <= 0 ||
      !Number.isFinite(item.price) ||
      item.price <= 0
    ) {
      continue;
    }
    const notional =
      'notional' in item && typeof item.notional === 'number' && Number.isFinite(item.notional) && item.notional > 0
        ? item.notional
        : item.qty * item.price;
    const fillCount = 'fillCount' in item && typeof item.fillCount === 'number' ? item.fillCount : 1;
    const priceLevelsSwept =
      'priceLevelsSwept' in item && typeof item.priceLevelsSwept === 'number' ? item.priceLevelsSwept : 1;
    const isSweep = 'isSweep' in item ? Boolean(item.isSweep) : false;
    const buyRatio = clampFinite(item.buyRatio, 0, 1);
    const buyQty = Number.isFinite(item.buyQty) && item.buyQty >= 0 ? item.buyQty : item.qty * buyRatio;
    const sellQty = Number.isFinite(item.sellQty) && item.sellQty >= 0 ? item.sellQty : item.qty * (1 - buyRatio);
    const isEstimated = Boolean(item.isEstimated);
    const isWhale = whaleHighlight && (notional >= whaleNotionalGate || item.source === 'WHALE_ALERT');
    const timeStr = formatBubbleTimestamp(item.timestampMs, showDateInTooltip);
    const sideLabel = item.side === 'BUY' ? '🟢 LARGE BUY' : '🔴 LARGE SELL';
    const notionalStr = formatCompactNotional(notional, currencySymbol);
    const qtyStr =
      item.qty >= 1000
        ? formatCompactBubbleValue(item.qty)
        : item.qty >= 1
          ? item.qty.toFixed(2)
          : item.qty >= 0.01
            ? item.qty.toFixed(3)
            : item.qty.toFixed(4);
    const compactQty = formatCompactBubbleValue(item.qty);
    const resolvedLabel =
      labelMode === 'none'
        ? ''
        : labelMode === 'notional'
          ? notionalStr || compactQty
          : labelMode === 'both'
            ? notionalStr
              ? `${compactQty}·${notionalStr}`
              : compactQty
            : compactQty;
    const sweepSuffix = isSweep && priceLevelsSwept >= 2 ? ` • SWEEP (${priceLevelsSwept} lvls)` : '';
    const splitSuffix =
      buyRatio > 0.02 && buyRatio < 0.98
        ? ` • Split ${Math.round(buyRatio * 100)}%B/${Math.round((1 - buyRatio) * 100)}%S`
        : '';
    const tooltip = `${sideLabel} • Qty: ${qtyStr}${notionalStr ? ` (${notionalStr})` : ''} • Price: ${formatBubblePrice(item.price)} • ${timeStr}${sweepSuffix}${splitSuffix}`;

    const candidate: BubbleCandidate = {
      key: item.key,
      side: item.side,
      qty: item.qty,
      price: item.price,
      notional,
      fillCount,
      buyQty,
      sellQty,
      buyRatio,
      priceLevelsSwept,
      isSweep,
      isEstimated,
      timestampMs: item.timestampMs,
      tooltip,
      label: resolvedLabel,
      isLivePrint: idx < combinedLive.length,
      isWhale,
      source: item.source,
    };
    candidates.push(candidate);

    if (item.side === 'BUY') {
      totalBuyQty += item.qty;
      totalBuyNotional += notional;
    } else {
      totalSellQty += item.qty;
      totalSellNotional += notional;
    }
    if (notional > largestNotional) {
      largestNotional = notional;
      largestBubble = candidate;
    }
  }

  return {
    candidates,
    stats: {
      totalBubbles: candidates.length,
      liveTradeCount: aggregatedLive.length,
      persistedWhaleCount: persistedWhaleBubbles.length,
      footprintClusterCount,
      ohlcSpikeCount,
      totalBuyQty,
      totalSellQty,
      netDeltaQty: totalBuyQty - totalSellQty,
      totalBuyNotional,
      totalSellNotional,
      largestBubble,
    },
  };
}

export function resolveBubbleScreenXY(
  controller: BubbleCoordinateProjector | null,
  candles: readonly CanonicalCandle[],
  plotBounds: { width: number; height: number },
  tsMs: number,
  price: number,
  precomputedIntervalMs?: number,
  cullOffscreen = false,
  options?: {
    isDerivedChart?: boolean;
    isLivePrint?: boolean;
    cullMarginPx?: number;
    timeframe?: Timeframe;
    marketContext?: CandleCountdownMarketContext | string | null;
  },
): { x: number; y: number } | null {
  if (!Number.isFinite(tsMs) || !Number.isFinite(price) || price <= 0) {
    return null;
  }
  const width = plotBounds.width > 0 ? plotBounds.width : 800;
  const height = plotBounds.height > 0 ? plotBounds.height : 400;
  const cullMargin = options?.cullMarginPx ?? 48;
  const isDerivedChart = Boolean(options?.isDerivedChart);
  let x: number | null = null;
  let y: number | null = null;

  if (controller) {
    const intervalMs = precomputedIntervalMs ?? inferBubbleCandleIntervalMs(candles);
    const firstOpenMs = candles.length > 0 ? candles[0].openTimeMs : Number.POSITIVE_INFINITY;
    const lastOpenMs = candles.length > 0 ? candles[candles.length - 1].openTimeMs : Number.NEGATIVE_INFINITY;
    const containingCandle =
      !isDerivedChart &&
      candles.length > 0 &&
      tsMs >= firstOpenMs &&
      tsMs <= lastOpenMs + intervalMs * 2
        ? findContainingCandle(candles, tsMs)
        : null;

    if (containingCandle) {
      x = controller.timeToCoordinate(Math.floor(containingCandle.openTimeMs / 1000));
    }
    if (x === null || !Number.isFinite(x)) {
      const alignedMs = options?.timeframe
        ? alignBubbleBucketOpenMs(tsMs, options.timeframe, options.marketContext)
        : tsMs;
      const directSec = Math.floor((alignedMs > 0 ? alignedMs : tsMs) / 1000);
      x = controller.timeToCoordinate(directSec);
      if ((x === null || !Number.isFinite(x)) && alignedMs !== tsMs) {
        x = controller.timeToCoordinate(Math.floor(tsMs / 1000));
      }
    }

    if ((x === null || !Number.isFinite(x)) && candles.length >= 2) {
      return null;
    }

    if (cullOffscreen && x !== null && Number.isFinite(x) && (x < -cullMargin || x > width + cullMargin)) {
      return null;
    }

    // Do NOT clamp derived-bar bubbles to raw underlying candle High/Low
    const boundedPrice =
      !isDerivedChart &&
      containingCandle &&
      Number.isFinite(containingCandle.low) &&
      Number.isFinite(containingCandle.high) &&
      containingCandle.low > 0 &&
      containingCandle.high >= containingCandle.low
        ? Math.max(containingCandle.low, Math.min(containingCandle.high, price))
        : price;
    y = controller.priceToCoordinate(boundedPrice);

    if ((y === null || !Number.isFinite(y)) && candles.length >= 2) {
      return null;
    }

    if (cullOffscreen && y !== null && Number.isFinite(y) && (y < -cullMargin || y > height + cullMargin)) {
      return null;
    }
  }

  if (x === null || !Number.isFinite(x)) {
    x = Math.min(width - 24, Math.max(24, width * 0.65));
  }
  if (y === null || !Number.isFinite(y)) {
    y = Math.min(height - 24, Math.max(24, height * 0.5));
  }
  return { x, y };
}

/**
 * Position all qualifying visible bubble candidates with O(N) spatial-grid decluttering,
 * perceptual sqrt area scaling (outlier-resistant), and viewport culling.
 */
export function declutterAndPositionBubbles(
  candidates: readonly BubbleCandidate[],
  options: {
    candles: readonly CanonicalCandle[];
    controller: BubbleCoordinateProjector | null;
    plotBounds: { width: number; height: number };
    minQty: number;
    sizeMode?: BigTradeSizeMode;
    minRadius?: number;
    maxRadius?: number;
    isDerivedChart?: boolean;
    precomputedIntervalMs?: number;
    maxVisibleBubbles?: number;
    cullOffscreen?: boolean;
    timeframe?: Timeframe;
    marketContext?: CandleCountdownMarketContext | string | null;
  },
): PositionedBubble[] {
  if (candidates.length === 0) return [];

  const { candles, controller, plotBounds } = options;
  const sizeMode: BigTradeSizeMode = options.sizeMode === 'fixed' ? 'fixed' : 'proportional';
  const rawMinR = Number(options.minRadius);
  const rawMaxR = Number(options.maxRadius);
  const minR = Math.max(6, Math.min(20, Math.round(Number.isFinite(rawMinR) ? rawMinR : 10)));
  const maxR = Math.max(minR, Math.min(36, Math.round(Number.isFinite(rawMaxR) ? rawMaxR : 20)));
  const fixedR = Math.round((minR + maxR) * 0.5);
  const cullMarginPx = Math.max(48, Math.ceil(maxR * 1.45 + 12));
  const maxVisible = Math.max(1, Math.round(Number(options.maxVisibleBubbles) || 180));

  const validQtys: number[] = [];
  let maxQty = 1e-9;
  let minObservedQty = Number.POSITIVE_INFINITY;
  for (let i = 0; i < candidates.length; i += 1) {
    const q = candidates[i].qty;
    if (!Number.isFinite(q) || q <= 0) continue;
    validQtys.push(q);
    if (q > maxQty) maxQty = q;
    if (q < minObservedQty) minObservedQty = q;
  }
  if (validQtys.length === 0) return [];
  if (!Number.isFinite(minObservedQty)) minObservedQty = 0;

  // Robust P95 upper anchor so a single 1000x flash outlier clamps cleanly to maxR
  // without flattening every other institutional print down to minR.
  const robustUpperQty =
    validQtys.length >= 6
      ? Math.max(minObservedQty + 1e-9, computeBubblePercentile(validQtys, 0.95))
      : maxQty;
  const robustSpan = Math.max(1e-9, robustUpperQty - minObservedQty);

  const isMultiCandleView = candles.length >= 2;
  const isDenseSeries = candidates.length > maxVisible || candles.length >= 120;
  const cullOffscreen =
    typeof options.cullOffscreen === 'boolean'
      ? options.cullOffscreen
      : isMultiCandleView && isDenseSeries;
  const intervalMs =
    options.precomputedIntervalMs ?? (isMultiCandleView ? inferBubbleCandleIntervalMs(candles) : 60_000);
  // Check if candidates are already descending by qty to avoid redundant O(N log N) clone/sort on every pan/zoom frame
  let alreadySorted = true;
  for (let i = 1; i < candidates.length; i += 1) {
    if (candidates[i].qty > candidates[i - 1].qty) {
      alreadySorted = false;
      break;
    }
  }
  const ordered =
    isMultiCandleView && !alreadySorted
      ? [...candidates].sort((a, b) => b.qty - a.qty)
      : candidates;

  // O(1) 2D spatial hash grid for fast proximity decluttering + dense-zoom anti-blob cap
  const cellSize = Math.max(24, maxR * 2);
  const spatialGrid = new Map<string, Array<{ x: number; y: number; r: number }>>();
  const maxPerDenseCell = isDenseSeries ? 3 : Number.POSITIVE_INFINITY;
  const accepted: PositionedBubble[] = [];

  for (let i = 0; i < ordered.length; i += 1) {
    if (accepted.length >= maxVisible) break;
    const item = ordered[i];
    if (!Number.isFinite(item.qty) || item.qty <= 0 || !Number.isFinite(item.price) || item.price <= 0) {
      continue;
    }
    const basePos = resolveBubbleScreenXY(
      controller,
      candles,
      plotBounds,
      item.timestampMs,
      item.price,
      intervalMs,
      cullOffscreen,
      {
        isDerivedChart: options.isDerivedChart,
        isLivePrint: Boolean(item.isLivePrint),
        cullMarginPx,
        timeframe: options.timeframe,
        marketContext: options.marketContext,
      },
    );
    if (!basePos || !Number.isFinite(basePos.x) || !Number.isFinite(basePos.y)) {
      continue;
    }

    // Perceptual area scaling: radius grows with sqrt(normalizedQty), clamped strictly to [minR, maxR].
    // Scale-invariant across fractional BTC (< 1.0) and large equity share counts (> 100,000).
    const linearNorm =
      validQtys.length === 1
        ? 0.5
        : Math.max(0, Math.min(1, (item.qty - minObservedQty) / robustSpan));
    const perceptualNorm = Math.sqrt(linearNorm);
    const radius =
      sizeMode === 'fixed'
        ? fixedR
        : Math.max(minR, Math.min(maxR, Math.round(minR + perceptualNorm * (maxR - minR))));

    let drawX = basePos.x;
    let drawY = basePos.y;

    let nudgeIdx = 0;
    const maxNudgeX = isMultiCandleView ? Math.max(8, Math.round(radius * 0.7)) : 12;
    const maxNudgeY = isMultiCandleView ? Math.max(7, Math.round(radius * 0.6)) : 10;
    const overlapThresholdFactor = isMultiCandleView ? 0.55 : 0.95;

    const cx = Math.floor(drawX / cellSize);
    const cy = Math.floor(drawY / cellSize);
    const centerBucket = spatialGrid.get(`${cx}:${cy}`);
    // When zoomed far out on dense bars, cap stacked overlapping prints per cell (ordered largest-first)
    // while never dropping live prints or flagship whale highlights.
    if (
      centerBucket &&
      centerBucket.length >= maxPerDenseCell &&
      !item.isLivePrint &&
      !item.isWhale
    ) {
      continue;
    }

    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = spatialGrid.get(`${cx + dx}:${cy + dy}`);
        if (!bucket) continue;
        for (let j = 0; j < bucket.length; j += 1) {
          const prev = bucket[j];
          const dist = Math.hypot(drawX - prev.x, drawY - prev.y);
          const minDist = (radius + prev.r) * overlapThresholdFactor;
          if (dist < minDist) {
            nudgeIdx += 1;
            const angle = nudgeIdx * 2.1;
            drawX = basePos.x + Math.cos(angle) * Math.min(maxNudgeX, minDist * 0.55);
            drawY = basePos.y + Math.sin(angle) * Math.min(maxNudgeY, minDist * 0.45);
          }
        }
      }
    }

    if (!Number.isFinite(drawX) || !Number.isFinite(drawY)) {
      continue;
    }

    const finalKey = `${Math.floor(drawX / cellSize)}:${Math.floor(drawY / cellSize)}`;
    const targetBucket = spatialGrid.get(finalKey);
    if (targetBucket) targetBucket.push({ x: drawX, y: drawY, r: radius });
    else spatialGrid.set(finalKey, [{ x: drawX, y: drawY, r: radius }]);

    const resolvedSource = item.source ?? (item.isLivePrint ? 'LIVE_TRADE' : 'OHLC_SPIKE');
    const resolvedBuyRatio = clampFinite(
      typeof item.buyRatio === 'number' ? item.buyRatio : item.side === 'BUY' ? 1 : 0,
      0,
      1,
    );
    const resolvedBuyQty =
      typeof item.buyQty === 'number' && Number.isFinite(item.buyQty) && item.buyQty >= 0
        ? item.buyQty
        : item.qty * resolvedBuyRatio;
    const resolvedSellQty =
      typeof item.sellQty === 'number' && Number.isFinite(item.sellQty) && item.sellQty >= 0
        ? item.sellQty
        : item.qty * (1 - resolvedBuyRatio);

    accepted.push({
      key: item.key,
      side: item.side,
      qty: item.qty,
      price: item.price,
      notional: item.notional ?? item.qty * item.price,
      fillCount: item.fillCount ?? 1,
      buyQty: resolvedBuyQty,
      sellQty: resolvedSellQty,
      buyRatio: resolvedBuyRatio,
      priceLevelsSwept:
        typeof item.priceLevelsSwept === 'number' && item.priceLevelsSwept >= 1
          ? Math.round(item.priceLevelsSwept)
          : 1,
      isSweep: Boolean(item.isSweep),
      isEstimated:
        typeof item.isEstimated === 'boolean' ? item.isEstimated : resolvedSource === 'OHLC_SPIKE',
      timestampMs: item.timestampMs,
      x: drawX,
      y: drawY,
      radius,
      label: item.label !== undefined ? item.label : formatCompactBubbleValue(item.qty),
      tooltip: item.tooltip,
      isLivePrint: Boolean(item.isLivePrint),
      isWhale: Boolean(item.isWhale),
      source: resolvedSource,
    });
  }

  return accepted;
}
