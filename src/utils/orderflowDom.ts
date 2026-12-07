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
  quantity: number;
  notional: number;
  timestampMs: number;
  aggressorSide: 'BUY' | 'SELL' | 'UNCLASSIFIED';
  fillCount: number;
  isSweep: boolean;
  isBlockOrder: boolean;
}

export interface TapeVelocityMetrics {
  tradesPerSec: number;
  volumePerSec: number;
  recentCount: number;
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
  const ratio = price / step;
  const snappedIdx =
    side === 'bid'
      ? Math.floor(ratio + 1e-9)
      : side === 'ask'
        ? Math.ceil(ratio - 1e-9)
        : Math.round(ratio);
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

  const bidBuckets = new Map<number, number>();
  for (const lvl of snapshot.bids) {
    const p = quantizeDomPrice(lvl.price, step, 'bid');
    bidBuckets.set(p, (bidBuckets.get(p) ?? 0) + lvl.quantity);
  }
  const sortedBidPrices = Array.from(bidBuckets.keys()).sort((a, b) => b - a);
  let bidRunningTotal = 0;
  const aggBids: OrderBookLevel[] = sortedBidPrices.map((p) => {
    const qty = bidBuckets.get(p) ?? 0;
    bidRunningTotal += qty;
    return { price: p, quantity: qty, total: bidRunningTotal };
  });

  const askBuckets = new Map<number, number>();
  for (const lvl of snapshot.asks) {
    const p = quantizeDomPrice(lvl.price, step, 'ask');
    askBuckets.set(p, (askBuckets.get(p) ?? 0) + lvl.quantity);
  }
  const sortedAskPrices = Array.from(askBuckets.keys()).sort((a, b) => a - b);
  let askRunningTotal = 0;
  const aggAsks: OrderBookLevel[] = sortedAskPrices.map((p) => {
    const qty = askBuckets.get(p) ?? 0;
    askRunningTotal += qty;
    return { price: p, quantity: qty, total: askRunningTotal };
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
 * Reconstruct consecutive same-side fills within `windowMs` into aggregated sweep prints.
 * Input `trades` is sorted newest-first (`timestampMs` descending).
 */
export function aggregateTapeSweeps(
  trades: readonly TimeSalesTradeRecord[],
  enabled: boolean,
  windowMs = 75,
): ReconstructedTapeRow[] {
  if (trades.length === 0) return [];

  if (!enabled) {
    return trades.map((t, idx) => {
      const price = Number.isFinite(Number(t.price)) ? Number(t.price) : 0;
      const rawQty = (t as unknown as { quantity?: number; qty?: number }).quantity ?? (t as unknown as { qty?: number }).qty;
      const quantity = Number.isFinite(Number(rawQty)) ? Number(rawQty) : 0;
      const notional = quantity * price;
      return {
        rowKey: `trade-${t.tradeId || t.timestampMs}-${idx}`,
        price,
        quantity,
        notional,
        timestampMs: Number.isFinite(Number(t.timestampMs)) ? Number(t.timestampMs) : 0,
        aggressorSide: t.aggressorSide,
        fillCount: 1,
        isSweep: false,
        isBlockOrder: quantity >= 1.0 || notional >= 25000,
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
    let minTs = Number.isFinite(Number(head.timestampMs)) ? Number(head.timestampMs) : 0;

    if (side === 'BUY' || side === 'SELL') {
      let j = i + 1;
      while (j < trades.length) {
        const next = trades[j];
        if (next.aggressorSide !== side) break;
        const nextTs = Number.isFinite(Number(next.timestampMs)) ? Number(next.timestampMs) : 0;
        if (Math.abs(minTs - nextTs) > windowMs) break;
        const nextPrice = Number.isFinite(Number(next.price)) ? Number(next.price) : 0;
        const nextRawQty = (next as unknown as { quantity?: number; qty?: number }).quantity ?? (next as unknown as { qty?: number }).qty;
        const nextQty = Number.isFinite(Number(nextRawQty)) ? Number(nextRawQty) : 0;
        totalQty += nextQty;
        totalNotional += nextQty * nextPrice;
        fillCount += 1;
        minTs = Math.min(minTs, nextTs);
        j += 1;
      }
      i = j;
    } else {
      i += 1;
    }

    const vwapPrice = totalQty > 0 ? totalNotional / totalQty : headPrice;
    rows.push({
      rowKey: `sweep-${head.tradeId || head.timestampMs}-${i}`,
      price: vwapPrice,
      quantity: totalQty,
      notional: totalNotional,
      timestampMs: head.timestampMs,
      aggressorSide: side,
      fillCount,
      isSweep: fillCount >= 2,
      isBlockOrder: totalQty >= 1.0 || totalNotional >= 25000,
    });
  }

  return rows;
}

/**
 * Compute Speed-of-Tape velocity (trades/sec and volume/sec) across a rolling window.
 */
export function computeTapeVelocity(
  trades: readonly TimeSalesTradeRecord[],
  nowMs?: number,
  windowMs = 5000,
): TapeVelocityMetrics {
  if (trades.length === 0) {
    return { tradesPerSec: 0, volumePerSec: 0, recentCount: 0 };
  }
  const latestTradeTs = trades[0]?.timestampMs ?? 0;
  const refMs =
    nowMs && latestTradeTs > 0 && nowMs - latestTradeTs <= windowMs * 2
      ? nowMs
      : latestTradeTs;
  const cutoffMs = refMs - windowMs;

  let count = 0;
  let vol = 0;
  for (const t of trades) {
    if (t.timestampMs >= cutoffMs) {
      count += 1;
      const rawQty = (t as unknown as { quantity?: number; qty?: number }).quantity ?? (t as unknown as { qty?: number }).qty;
      const q = Number(rawQty);
      if (Number.isFinite(q) && q > 0) vol += q;
    } else if (t.timestampMs < cutoffMs - windowMs) {
      break;
    }
  }
  const windowSec = Math.max(1, windowMs / 1000);
  return {
    tradesPerSec: count / windowSec,
    volumePerSec: vol / windowSec,
    recentCount: count,
  };
}

/**
 * Track potential hidden Iceberg orders at a DOM price level.
 * Signals `isActive` when aggressive volume executes beyond visible resting liquidity
 * while the level persists or reloads across multiple ticks.
 */
export function updateIcebergLevelOnTrade(
  tracker: Map<number, IcebergLevelState>,
  params: {
    price: number;
    tradeQty: number;
    visibleQty: number;
    aggressorSide: 'BUY' | 'SELL' | 'UNCLASSIFIED';
    nowMs: number;
  },
): IcebergLevelState {
  const { price, tradeQty, visibleQty, aggressorSide, nowMs } = params;
  const existing = tracker.get(price);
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
    tracker.set(price, next);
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
  tracker.set(price, updated);
  return updated;
}

export function updateIcebergLevelsOnDepth(
  tracker: Map<number, IcebergLevelState>,
  levels: ReadonlyArray<{ price: number; quantity: number }>,
  nowMs: number,
): void {
  for (const lvl of levels) {
    const existing = tracker.get(lvl.price);
    if (!existing) continue;
    if (nowMs - existing.lastSeenMs > 120_000) {
      tracker.delete(lvl.price);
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
