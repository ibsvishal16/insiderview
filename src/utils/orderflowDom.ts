import type { OrderBookLevel, OrderBookSnapshotView, TimeSalesTradeRecord } from '../types/market';

export interface DomAggregationOption {
  step: number;
  label: string;
}

export interface TradedPriceBucket {
  buyVolume: number;
  sellVolume: number;
  totalVolume: number;
  tradeCount: number;
}

export interface ReconstructedTapeRow {
  rowKey: string;
  price: number;
  minPrice: number;
  maxPrice: number;
  priceLevelsSwept: number;
  quantity: number;
  notional: number;
  timestampMs: number;
  aggressorSide: 'BUY' | 'SELL' | 'UNCLASSIFIED';
  fillCount: number;
  isSweep: boolean;
  isIceberg: boolean;
  isBlockOrder: boolean;
  isWhale: boolean;
}

export interface TapeAggregationOptions {
  /** Merge only consecutive fills at the exact same price level (ATAS split-order reconstruction) */
  groupByPrice?: boolean;
  /** Minimum quantity to flag as institutional block print (default 1.0) */
  blockMinQty?: number;
  /** Minimum notional value to flag as block print (default 25,000) */
  blockMinNotional?: number;
  /** Minimum notional value to flag as Whale print (default 100,000) */
  whaleMinNotional?: number;
}

export interface TapeVelocityMetrics {
  tradesPerSec: number;
  volumePerSec: number;
  notionalPerSec: number;
  recentCount: number;
  buyVelocityRatio: number;
}

export interface SmartTapeAnalytics {
  velocity: TapeVelocityMetrics;
  whaleCount: number;
  icebergCount: number;
  sweepCount: number;
  largestPrint: ReconstructedTapeRow | null;
  totalBuyNotional: number;
  totalSellNotional: number;
  netNotionalDelta: number;
}

export interface IcebergLevelState {
  price: number;
  executedQty: number;
  lastVisibleQty: number;
  peakVisibleQty: number;
  reloadCount: number;
  isActive: boolean;
  lastSeenMs: number;
  side: 'BUY' | 'SELL' | 'MIXED';
}

function decimalsFromStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 2;
  const s = step.toExponential();
  if (s.includes('e-')) {
    const [mantissa, expStr] = s.split('e-');
    const exp = parseInt(expStr, 10);
    const frac = mantissa.includes('.') ? mantissa.split('.')[1].replace(/0+$/, '').length : 0;
    return Math.min(10, Math.max(0, exp + frac));
  }
  const plain = String(step);
  const dot = plain.indexOf('.');
  return dot >= 0 ? Math.min(10, plain.length - dot - 1) : 0;
}

export function roundToDecimals(value: number, decimals: number): number {
  const factor = Math.pow(10, Math.max(0, Math.min(10, decimals)));
  return Math.round(value * factor) / factor;
}

/**
 * Compute clean price-level grouping options from the instrument tick size & price scale.
 */
export function computeDomAggregationOptions(
  tickSize?: number | null,
  referencePrice?: number | null,
): DomAggregationOption[] {
  const baseTick =
    tickSize && Number.isFinite(tickSize) && tickSize > 0
      ? tickSize
      : referencePrice && referencePrice >= 1000
        ? 0.01
        : referencePrice && referencePrice >= 1
          ? 0.001
          : 0.0001;

  const ref = referencePrice && Number.isFinite(referencePrice) && referencePrice > 0 ? referencePrice : baseTick * 1000;
  // Choose human-readable ladder steps appropriate for the price magnitude
  const multipliers =
    ref >= 10000 && baseTick <= 0.1
      ? [10, 50, 100, 500, 1000, 5000, 10000]
      : ref >= 100 && baseTick <= 0.1
        ? [5, 10, 25, 50, 100, 250, 500]
        : [2, 5, 10, 25, 50, 100];

  const options: DomAggregationOption[] = [{ step: 0, label: 'Raw' }];
  const seen = new Set<number>([0]);

  for (const mult of multipliers) {
    const rawStep = baseTick * mult;
    const decs = decimalsFromStep(rawStep);
    const cleanStep = roundToDecimals(rawStep, decs);
    if (cleanStep > 0 && !seen.has(cleanStep)) {
      seen.add(cleanStep);
      options.push({ step: cleanStep, label: String(cleanStep) });
    }
  }
  return options;
}

/**
 * Convert a price to an integer tick key relative to `step`, eliminating IEEE-754
 * floating-point Map-key mismatches (e.g., `80.1 + 0.2 !== 80.3`).
 */
export function quantizeDomTickKey(
  price: number,
  step: number,
  side: 'bid' | 'ask' | 'nearest' = 'nearest',
): number {
  if (!Number.isFinite(price)) return 0;
  const safeStep = Number.isFinite(step) && step > 0 ? step : 0.01;
  const ratio = price / safeStep;
  if (side === 'bid') return Math.floor(ratio + 1e-9);
  if (side === 'ask') return Math.ceil(ratio - 1e-9);
  return Math.round(ratio);
}

/**
 * Bucket a price to the DOM grid step (floor for bids/neutral, ceil for asks).
 */
export function quantizeDomPrice(
  price: number,
  step: number,
  side: 'bid' | 'ask' | 'nearest' = 'nearest',
): number {
  if (!Number.isFinite(price) || !Number.isFinite(step) || step <= 0) {
    return price;
  }
  const decs = decimalsFromStep(step);
  const snappedIdx = quantizeDomTickKey(price, step, side);
  return roundToDecimals(snappedIdx * step, decs);
}

/**
 * Aggregate raw Level-2 snapshot bids & asks into discrete `step` buckets.
 */
export function aggregateOrderBookSnapshot(
  snapshot: OrderBookSnapshotView | null,
  step: number,
): OrderBookSnapshotView | null {
  if (!snapshot || !Number.isFinite(step) || step <= 0) {
    return snapshot;
  }

  const bidBuckets = new Map<number, { qty: number; orderCount: number; hasOrderCount: boolean }>();
  for (const lvl of snapshot.bids) {
    const p = quantizeDomPrice(lvl.price, step, 'bid');
    const prev = bidBuckets.get(p);
    const hasCount = typeof lvl.orderCount === 'number' && Number.isFinite(lvl.orderCount);
    if (prev) {
      prev.qty += lvl.quantity;
      if (hasCount) {
        prev.orderCount += lvl.orderCount!;
        prev.hasOrderCount = true;
      }
    } else {
      bidBuckets.set(p, {
        qty: lvl.quantity,
        orderCount: hasCount ? lvl.orderCount! : 0,
        hasOrderCount: hasCount,
      });
    }
  }
  const sortedBidPrices = Array.from(bidBuckets.keys()).sort((a, b) => b - a);
  let bidRunningTotal = 0;
  const aggBids: OrderBookLevel[] = sortedBidPrices.map((p) => {
    const bucket = bidBuckets.get(p)!;
    bidRunningTotal += bucket.qty;
    return bucket.hasOrderCount
      ? { price: p, quantity: bucket.qty, total: bidRunningTotal, orderCount: bucket.orderCount }
      : { price: p, quantity: bucket.qty, total: bidRunningTotal };
  });

  const askBuckets = new Map<number, { qty: number; orderCount: number; hasOrderCount: boolean }>();
  for (const lvl of snapshot.asks) {
    const p = quantizeDomPrice(lvl.price, step, 'ask');
    const prev = askBuckets.get(p);
    const hasCount = typeof lvl.orderCount === 'number' && Number.isFinite(lvl.orderCount);
    if (prev) {
      prev.qty += lvl.quantity;
      if (hasCount) {
        prev.orderCount += lvl.orderCount!;
        prev.hasOrderCount = true;
      }
    } else {
      askBuckets.set(p, {
        qty: lvl.quantity,
        orderCount: hasCount ? lvl.orderCount! : 0,
        hasOrderCount: hasCount,
      });
    }
  }
  const sortedAskPrices = Array.from(askBuckets.keys()).sort((a, b) => a - b);
  let askRunningTotal = 0;
  const aggAsks: OrderBookLevel[] = sortedAskPrices.map((p) => {
    const bucket = askBuckets.get(p)!;
    askRunningTotal += bucket.qty;
    return bucket.hasOrderCount
      ? { price: p, quantity: bucket.qty, total: askRunningTotal, orderCount: bucket.orderCount }
      : { price: p, quantity: bucket.qty, total: askRunningTotal };
  });

  const bestBid = aggBids.length > 0 ? aggBids[0].price : snapshot.bestBid;
  const bestAsk = aggAsks.length > 0 ? aggAsks[0].price : snapshot.bestAsk;
  const spread = bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : snapshot.spread;
  const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) * 0.5 : snapshot.midpoint;
  const spreadPct =
    spread !== null && midpoint !== null && midpoint > 0
      ? (spread / midpoint) * 100
      : snapshot.spreadPct;

  return {
    ...snapshot,
    aggregationStep: step,
    bestBid,
    bestAsk,
    spread,
    spreadPct,
    midpoint,
    bids: aggBids,
    asks: aggAsks,
  };
}

/**
 * Reconstruct consecutive same-side fills within `windowMs` into ATAS Smart Tape prints:
 * - Sweep mode (`groupByPrice = false`): merges aggressive market sweeps eating across price levels,
 *   recording VWAP, `minPrice..maxPrice`, `priceLevelsSwept`, and `fillCount`.
 * - Split-Order / Same-Price mode (`groupByPrice = true`): merges fragmented algo child orders at the
 *   exact same price level, flagging hidden Iceberg absorption (`isIceberg`) when >= 3 fills stack at one price.
 * Input `trades` is sorted newest-first (`timestampMs` descending).
 */
export function aggregateTapeSweeps(
  trades: readonly TimeSalesTradeRecord[],
  enabled: boolean,
  windowMs = 75,
  options?: TapeAggregationOptions,
): ReconstructedTapeRow[] {
  if (trades.length === 0) return [];

  const groupByPrice = Boolean(options?.groupByPrice);
  const blockMinQty = options?.blockMinQty && options.blockMinQty > 0 ? options.blockMinQty : 1.0;
  const blockMinNotional = options?.blockMinNotional && options.blockMinNotional > 0 ? options.blockMinNotional : 25_000;
  const whaleMinNotional = options?.whaleMinNotional && options.whaleMinNotional > 0 ? options.whaleMinNotional : 100_000;
  // Prevent sub-dollar coins (e.g. DOGE) or 1-share equities from triggering block alerts on raw quantity alone
  const minQtyNotionalSanity = Math.min(5_000, blockMinNotional * 0.25);
  const safeWindowMs = Number.isFinite(windowMs) && windowMs >= 0 ? windowMs : 75;
  const keyCounts = new Map<string, number>();

  const makeStableKey = (prefix: string, idPart: string | number): string => {
    const base = `${prefix}-${idPart}`;
    const count = keyCounts.get(base) ?? 0;
    keyCounts.set(base, count + 1);
    return count === 0 ? base : `${base}#${count}`;
  };

  if (!enabled) {
    return trades.map((t) => {
      const price = Number.isFinite(Number(t.price)) ? Number(t.price) : 0;
      const rawQty = (t as unknown as { quantity?: number; qty?: number }).quantity ?? (t as unknown as { qty?: number }).qty;
      const quantity = Number.isFinite(Number(rawQty)) ? Number(rawQty) : 0;
      const notional = quantity * price;
      const ts = Number.isFinite(Number(t.timestampMs)) ? Number(t.timestampMs) : 0;
      const isWhale = notional >= whaleMinNotional;
      const isBlockOrder =
        isWhale ||
        notional >= blockMinNotional ||
        (quantity >= blockMinQty && notional >= minQtyNotionalSanity);
      return {
        rowKey: makeStableKey('trade', t.tradeId || `${ts}-${price}-${quantity}`),
        price,
        minPrice: price,
        maxPrice: price,
        priceLevelsSwept: 1,
        quantity,
        notional,
        timestampMs: ts,
        aggressorSide: t.aggressorSide,
        fillCount: 1,
        isSweep: false,
        isIceberg: false,
        isBlockOrder,
        isWhale,
      };
    });
  }

  const rows: ReconstructedTapeRow[] = [];
  let i = 0;
  while (i < trades.length) {
    const head = trades[i];
    const side = head.aggressorSide;
    const headPrice = Number.isFinite(Number(head.price)) ? Number(head.price) : 0;
    const headRawQty = (head as unknown as { quantity?: number; qty?: number }).quantity ?? (head as unknown as { qty?: number }).qty;
    let totalQty = Number.isFinite(Number(headRawQty)) ? Number(headRawQty) : 0;
    let totalNotional = totalQty * headPrice;
    let fillCount = 1;
    let minPrice = headPrice;
    let maxPrice = headPrice;
    let distinctPrices: Set<number> | null = null;
    const headTs = Number.isFinite(Number(head.timestampMs)) ? Number(head.timestampMs) : 0;
    let minTs = headTs;
    let maxTs = headTs;

    if (side === 'BUY' || side === 'SELL') {
      let j = i + 1;
      while (j < trades.length) {
        const next = trades[j];
        if (next.aggressorSide !== side) break;
        const nextTs = Number.isFinite(Number(next.timestampMs)) ? Number(next.timestampMs) : 0;
        // Enforce total fixed span <= windowMs (prevents chaining drift across multi-second sequences!)
        const nextMinTs = Math.min(minTs, nextTs);
        const nextMaxTs = Math.max(maxTs, nextTs);
        if (nextMaxTs - nextMinTs > safeWindowMs) break;
        const nextPrice = Number.isFinite(Number(next.price)) ? Number(next.price) : 0;
        if (groupByPrice && Math.abs(nextPrice - headPrice) > 1e-9) break;
        const nextRawQty = (next as unknown as { quantity?: number; qty?: number }).quantity ?? (next as unknown as { qty?: number }).qty;
        const nextQty = Number.isFinite(Number(nextRawQty)) ? Number(nextRawQty) : 0;
        totalQty += nextQty;
        totalNotional += nextQty * nextPrice;
        fillCount += 1;
        if (nextPrice < minPrice) minPrice = nextPrice;
        if (nextPrice > maxPrice) maxPrice = nextPrice;
        if (Math.abs(nextPrice - headPrice) > 1e-9) {
          if (!distinctPrices) {
            distinctPrices = new Set<number>([headPrice, nextPrice]);
          } else {
            distinctPrices.add(nextPrice);
          }
        }
        minTs = nextMinTs;
        maxTs = nextMaxTs;
        j += 1;
      }
      i = j;
    } else {
      i += 1;
    }

    const vwapPrice = totalQty > 0 ? totalNotional / totalQty : headPrice;
    const priceLevelsSwept = distinctPrices ? distinctPrices.size : 1;
    // Hidden Iceberg / Reload signature: >= 3 fills stacked at the exact same resting price level
    const isIceberg = fillCount >= 3 && priceLevelsSwept === 1;
    const isWhale = totalNotional >= whaleMinNotional;
    const isBlockOrder =
      isWhale ||
      totalNotional >= blockMinNotional ||
      (totalQty >= blockMinQty && totalNotional >= minQtyNotionalSanity);
    rows.push({
      rowKey: makeStableKey('sweep', head.tradeId || `${headTs}-${headPrice}`),
      price: vwapPrice,
      minPrice,
      maxPrice,
      priceLevelsSwept,
      quantity: totalQty,
      notional: totalNotional,
      timestampMs: headTs,
      aggressorSide: side,
      fillCount,
      isSweep: fillCount >= 2,
      isIceberg,
      isBlockOrder,
      isWhale,
    });
  }

  return rows;
}

/**
 * Compute Speed-of-Tape velocity (trades/sec, volume/sec, notional/sec, and directional ratio) across a rolling window.
 */
export function computeTapeVelocity(
  trades: readonly TimeSalesTradeRecord[],
  nowMs?: number,
  windowMs = 5000,
): TapeVelocityMetrics {
  if (trades.length === 0) {
    return { tradesPerSec: 0, volumePerSec: 0, notionalPerSec: 0, recentCount: 0, buyVelocityRatio: 0.5 };
  }
  const latestTradeTs = trades[0]?.timestampMs ?? 0;
  // When explicit `nowMs` is supplied, anchor strictly to `nowMs` so velocity decays smoothly to 0.0/s when idle!
  const refMs = typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs > 0 ? nowMs : latestTradeTs;
  const cutoffMs = refMs - windowMs;

  let count = 0;
  let vol = 0;
  let notional = 0;
  let buyVol = 0;
  let sellVol = 0;
  for (const t of trades) {
    if (t.timestampMs > refMs + 1000) continue;
    if (t.timestampMs >= cutoffMs) {
      count += 1;
      const rawQty = (t as unknown as { quantity?: number; qty?: number }).quantity ?? (t as unknown as { qty?: number }).qty;
      const q = Number(rawQty);
      const p = Number(t.price);
      if (Number.isFinite(q) && q > 0) {
        vol += q;
        if (Number.isFinite(p) && p > 0) notional += q * p;
        if (t.aggressorSide === 'BUY') buyVol += q;
        else if (t.aggressorSide === 'SELL') sellVol += q;
      }
    } else if (t.timestampMs < cutoffMs - windowMs) {
      break;
    }
  }
  const windowSec = Math.max(1, windowMs / 1000);
  const dirTotal = buyVol + sellVol;
  return {
    tradesPerSec: count / windowSec,
    volumePerSec: vol / windowSec,
    notionalPerSec: notional / windowSec,
    recentCount: count,
    buyVelocityRatio: dirTotal > 0 ? buyVol / dirTotal : 0.5,
  };
}

/**
 * Aggregate institutional Smart Tape analytics from reconstructed tape rows & raw trades.
 */
export function computeSmartTapeAnalytics(
  rawTrades: readonly TimeSalesTradeRecord[],
  reconstructedRows: readonly ReconstructedTapeRow[],
  nowMs?: number,
): SmartTapeAnalytics {
  const velocity = computeTapeVelocity(rawTrades, nowMs, 5000);
  let whaleCount = 0;
  let icebergCount = 0;
  let sweepCount = 0;
  let totalBuyNotional = 0;
  let totalSellNotional = 0;
  let largestPrint: ReconstructedTapeRow | null = null;

  for (const r of reconstructedRows) {
    if (r.isWhale) whaleCount += 1;
    if (r.isIceberg) icebergCount += 1;
    if (r.isSweep) sweepCount += 1;
    if (r.aggressorSide === 'BUY') totalBuyNotional += r.notional;
    else if (r.aggressorSide === 'SELL') totalSellNotional += r.notional;
    if (!largestPrint || r.notional > largestPrint.notional) {
      largestPrint = r;
    }
  }

  return {
    velocity,
    whaleCount,
    icebergCount,
    sweepCount,
    largestPrint,
    totalBuyNotional,
    totalSellNotional,
    netNotionalDelta: totalBuyNotional - totalSellNotional,
  };
}

/**
 * Track potential hidden Iceberg orders at a DOM price level.
 * Signals `isActive` when aggressive volume executes beyond visible resting liquidity
 * while the level persists or reloads across multiple ticks.
 */
const MAX_ICEBERG_TRACKED_LEVELS = 1200;

export function updateIcebergLevelOnTrade(
  tracker: Map<number, IcebergLevelState>,
  params: {
    price: number;
    /** Optional integer tick key (defaults to `price` for backward compatibility). */
    levelKey?: number;
    tradeQty: number;
    visibleQty: number;
    aggressorSide: 'BUY' | 'SELL' | 'UNCLASSIFIED';
    nowMs: number;
  },
): IcebergLevelState {
  const { price, levelKey, tradeQty, visibleQty, aggressorSide, nowMs } = params;
  const key = levelKey !== undefined ? levelKey : price;
  const existing = tracker.get(key);
  const tradeDir: 'BUY' | 'SELL' = aggressorSide === 'SELL' ? 'SELL' : 'BUY';

  if (!existing || nowMs - existing.lastSeenMs > 120_000) {
    const next: IcebergLevelState = {
      price,
      executedQty: tradeQty,
      lastVisibleQty: visibleQty,
      peakVisibleQty: visibleQty,
      reloadCount: visibleQty > 0 && tradeQty >= visibleQty * 0.8 ? 1 : 0,
      isActive: visibleQty > 0 && tradeQty >= visibleQty * 1.5,
      lastSeenMs: nowMs,
      side: tradeDir,
    };
    tracker.set(key, next);
    if (tracker.size > MAX_ICEBERG_TRACKED_LEVELS) {
      for (const [k, st] of tracker) {
        if (nowMs - st.lastSeenMs > 120_000 || tracker.size > MAX_ICEBERG_TRACKED_LEVELS) {
          tracker.delete(k);
        }
        if (tracker.size <= MAX_ICEBERG_TRACKED_LEVELS - 100) break;
      }
    }
    return next;
  }

  const nextExecuted = existing.executedQty + tradeQty;
  const nextPeak = Math.max(existing.peakVisibleQty, visibleQty);
  const reloaded = visibleQty > 0 && visibleQty > existing.lastVisibleQty * 1.05;
  const absorbed = visibleQty > 0 && nextExecuted >= Math.max(nextPeak * 1.4, visibleQty * 1.5);
  const nextReloads = existing.reloadCount + (reloaded ? 1 : 0);
  const nextSide: IcebergLevelState['side'] =
    existing.side === tradeDir ? tradeDir : 'MIXED';

  const updated: IcebergLevelState = {
    price,
    executedQty: nextExecuted,
    lastVisibleQty: visibleQty,
    peakVisibleQty: nextPeak,
    reloadCount: nextReloads,
    isActive: nextReloads >= 2 || absorbed,
    lastSeenMs: nowMs,
    side: nextSide,
  };
  tracker.set(key, updated);
  return updated;
}

export function updateIcebergLevelsOnDepth(
  tracker: Map<number, IcebergLevelState>,
  levels: ReadonlyArray<{ price: number; quantity: number }>,
  nowMs: number,
  keyForPrice?: (price: number) => number,
): void {
  if (tracker.size === 0) return;
  for (const lvl of levels) {
    const key = keyForPrice ? keyForPrice(lvl.price) : lvl.price;
    const existing = tracker.get(key);
    if (!existing) continue;
    if (nowMs - existing.lastSeenMs > 120_000) {
      tracker.delete(key);
      continue;
    }
    if (lvl.quantity > 0 && existing.executedQty > 0 && lvl.quantity > existing.lastVisibleQty * 1.1) {
      existing.reloadCount += 1;
      existing.lastVisibleQty = lvl.quantity;
      existing.peakVisibleQty = Math.max(existing.peakVisibleQty, lvl.quantity);
      existing.lastSeenMs = nowMs;
      if (existing.reloadCount >= 2 || existing.executedQty >= existing.peakVisibleQty * 1.4) {
        existing.isActive = true;
      }
    } else {
      existing.lastVisibleQty = lvl.quantity;
    }
  }
}
