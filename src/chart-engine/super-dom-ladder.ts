import { dequantizeTickIdxToPrice } from './l2-orderbook-engine';
import type { LiquidityRadarFrame } from './liquidity-radar';
import type {
  OrderBookSnapshotView,
  TimeSalesTradeRecord,
  WideLiquidityBookSnapshot,
} from '../types/market';

export type SuperDomSide = 'BUY' | 'SELL';

export interface SuperDomWorkingOrder {
  id: string;
  side: SuperDomSide;
  type: 'LIMIT' | 'STOP' | 'STOP_LIMIT' | 'MARKET';
  price: number;
  qty: number;
  isLive: boolean;
}

export interface SuperDomOpenPosition {
  id: string;
  side: SuperDomSide;
  entryPrice: number;
  qty: number;
  unrealizedPnl: number;
  isLive: boolean;
}

export interface SuperDomRow {
  bucketIdx: number;
  price: number;
  bidQty: number;
  bidGhostPeakQty: number;
  bidDeltaQty: number;
  bidIsWall: boolean;
  bidIsIceberg: boolean;
  bidHasSpoof: boolean;
  bidPulledPct: number;
  bidPulledQty: number;
  bidAgeMs: number;
  askQty: number;
  askGhostPeakQty: number;
  askDeltaQty: number;
  askIsWall: boolean;
  askIsIceberg: boolean;
  askHasSpoof: boolean;
  askPulledPct: number;
  askPulledQty: number;
  askAgeMs: number;
  isBestBid: boolean;
  isBestAsk: boolean;
  isInsideSpread: boolean;
  isLastTrade: boolean;
  lastTradeSide: SuperDomSide | null;
  recentTradedQty: number;
  buyOrders: SuperDomWorkingOrder[];
  sellOrders: SuperDomWorkingOrder[];
  hasPositionEntry: boolean;
  positionSide: SuperDomSide | null;
  positionQty: number;
}

export interface SuperDomLadderView {
  step: number;
  centerPrice: number;
  rows: SuperDomRow[];
  maxBookQty: number;
  maxTradedQty: number;
  bestBidPrice: number | null;
  bestAskPrice: number | null;
  midpoint: number | null;
  spread: number | null;
  spreadPct: number | null;
  lastTradePrice: number | null;
  lastTradeSide: SuperDomSide | null;
  isPriceOffCenter: boolean;
  netPositionSide: SuperDomSide | null;
  netPositionQty: number;
  avgEntryPrice: number | null;
  totalUnrealizedPnl: number;
  totalOpenOrdersCount: number;
}

export interface SuperDomClickOrderIntent {
  side: SuperDomSide;
  orderType: 'LIMIT' | 'STOP';
  price: number;
  label: string;
}

function snapCleanStep(raw: number, minBase: number): number {
  const safeBase = Number.isFinite(minBase) && minBase > 0 ? minBase : 0.01;
  if (!Number.isFinite(raw) || raw <= safeBase) {
    return Number(safeBase.toPrecision(6));
  }
  const exp = Math.floor(Math.log10(raw));
  const pow10 = Math.pow(10, exp);
  const norm = raw / pow10;
  let nice: number;
  if (norm <= 1.2) nice = 1 * pow10;
  else if (norm <= 2.2) nice = 2 * pow10;
  else if (norm <= 3.5) nice = 2.5 * pow10;
  else if (norm <= 6.8) nice = 5 * pow10;
  else nice = 10 * pow10;
  return Math.max(safeBase, Number(nice.toPrecision(6)));
}

/**
 * Selects a sensible default DOM ladder tick step so high-priced crypto assets
 * (e.g. BTC @ $50,000 with $0.01 raw tick) display a readable ~$150–$200 active
 * depth ladder by default instead of 36 nearly empty $0.01 rows.
 */
export function resolveDefaultSuperDomStep(
  baseTickSize: number,
  referencePrice: number | null,
  isShallow = false,
): number {
  const safeBase = Number.isFinite(baseTickSize) && baseTickSize > 0 ? baseTickSize : 0.01;
  if (isShallow || !referencePrice || !Number.isFinite(referencePrice) || referencePrice <= 0) {
    return Number(safeBase.toPrecision(6));
  }
  // Aim for ~0.01% of price per ladder rung (BTC @ 50k -> $5, ETH @ 3k -> $0.5, SOL @ 150 -> $0.02)
  const ideal = referencePrice * 0.0001;
  if (ideal <= safeBase * 1.4) {
    return Number(safeBase.toPrecision(6));
  }
  return snapCleanStep(ideal, safeBase);
}

/**
 * Builds clean ascending selectable tick-step options for the SuperDOM ladder dropdown,
 * always including the instrument's raw tick, the smart default step, and institutional multiples.
 */
export function buildSuperDomStepOptions(
  baseTickSize: number,
  referencePrice: number | null,
  isShallow = false,
): number[] {
  const safeBase = Number(
    (Number.isFinite(baseTickSize) && baseTickSize > 0 ? baseTickSize : 0.01).toPrecision(6),
  );
  const defStep = resolveDefaultSuperDomStep(safeBase, referencePrice, isShallow);
  const set = new Set<number>([safeBase, defStep]);

  const multipliers = [0.2, 0.5, 1, 2, 5, 10, 20];
  for (let i = 0; i < multipliers.length; i++) {
    const candidate = snapCleanStep(defStep * multipliers[i], safeBase);
    if (candidate >= safeBase - 1e-12) {
      set.add(candidate);
    }
  }
  // Also include raw base multiples for shallow/equity feeds
  for (const mult of [2, 5, 10]) {
    const c = Number((safeBase * mult).toPrecision(6));
    if (c > 0) set.add(c);
  }

  return Array.from(set)
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b)
    .slice(0, 8);
}

/**
 * Resolves standard institutional SuperDOM 1-click order intent:
 *  - BID column below market => BUY LIMIT; at/above ask => BUY STOP
 *  - ASK column above market => SELL LIMIT; at/below bid => SELL STOP
 */
export function resolveSuperDomClickOrder(params: {
  column: 'BID' | 'ASK';
  clickedPrice: number;
  bestBid: number | null;
  bestAsk: number | null;
  midpoint: number | null;
  precision?: number;
}): SuperDomClickOrderIntent {
  const { column, clickedPrice, bestBid, bestAsk, midpoint, precision = 2 } = params;
  const priceStr = clickedPrice.toFixed(Math.max(0, Math.min(8, precision)));
  const refAsk = bestAsk ?? midpoint ?? bestBid ?? clickedPrice;
  const refBid = bestBid ?? midpoint ?? bestAsk ?? clickedPrice;

  if (column === 'BID') {
    const isStop = clickedPrice >= refAsk && refAsk > 0;
    const orderType = isStop ? 'STOP' : 'LIMIT';
    return {
      side: 'BUY',
      orderType,
      price: clickedPrice,
      label: `BUY ${isStop ? 'STP' : 'LMT'} @ ${priceStr}`,
    };
  }

  const isStop = clickedPrice <= refBid && refBid > 0;
  const orderType = isStop ? 'STOP' : 'LIMIT';
  return {
    side: 'SELL',
    orderType,
    price: clickedPrice,
    label: `SELL ${isStop ? 'STP' : 'LMT'} @ ${priceStr}`,
  };
}

/**
 * Perceptual DOM cell bar width percentage (strictly monotonic so mega-walls stay widest
 * while normal institutional depth remains clearly legible).
 */
export function computeSuperDomBarPct(qty: number, maxBookQty: number): number {
  if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(maxBookQty) || maxBookQty <= 0) {
    return 0;
  }
  const ratio = Math.max(0, Math.min(1, qty / maxBookQty));
  return Math.max(3, Math.min(100, Number((Math.pow(ratio, 0.55) * 100).toFixed(1))));
}

/**
 * Builds a deterministic, fixed-center price ladder (SuperDOM) combining:
 *  - Live L2 depth buckets (explicitly preserving empty liquidity gap rows!)
 *  - Rolling Ghost-Shadow peaks, Pulling/Stacking deltas, Spoof & Iceberg signals
 *  - Live Time & Sales last print pulse & recent traded volume per rung
 *  - Resting working orders (Paper / Live) & net open position average entry
 */
export function buildSuperDomLadder(params: {
  snapshot: OrderBookSnapshotView | null;
  radarFrame: LiquidityRadarFrame | null;
  wideBook?: WideLiquidityBookSnapshot | null;
  trades?: ReadonlyArray<TimeSalesTradeRecord>;
  step: number;
  centerPrice: number | null;
  halfLevels?: number;
  workingOrders?: ReadonlyArray<SuperDomWorkingOrder>;
  openPositions?: ReadonlyArray<SuperDomOpenPosition>;
}): SuperDomLadderView {
  const {
    snapshot,
    radarFrame,
    wideBook = null,
    trades = [],
    step,
    centerPrice,
    halfLevels = 16,
    workingOrders = [],
    openPositions = [],
  } = params;

  const safeStep = Number.isFinite(step) && step > 0 ? step : 0.01;
  const clampedHalf = Math.max(6, Math.min(40, Math.round(halfLevels)));

  const bestBidPrice =
    snapshot?.bestBid ??
    (snapshot && snapshot.bids.length > 0 ? snapshot.bids[0].price : null);
  const bestAskPrice =
    snapshot?.bestAsk ??
    (snapshot && snapshot.asks.length > 0 ? snapshot.asks[0].price : null);
  const midpoint =
    snapshot?.midpoint ??
    (bestBidPrice != null && bestAskPrice != null
      ? (bestBidPrice + bestAskPrice) * 0.5
      : bestBidPrice ?? bestAskPrice);
  const spread =
    snapshot?.spread ??
    (bestBidPrice != null && bestAskPrice != null
      ? Math.max(0, bestAskPrice - bestBidPrice)
      : null);
  const spreadPct =
    snapshot?.spreadPct ??
    (spread != null && midpoint != null && midpoint > 0 ? (spread / midpoint) * 100 : null);

  const latestTrade = trades.length > 0 ? trades[0] : null;
  const lastTradePrice =
    latestTrade && Number.isFinite(latestTrade.price) && latestTrade.price > 0
      ? latestTrade.price
      : null;
  const lastTradeSide: SuperDomSide | null =
    latestTrade?.aggressorSide === 'BUY'
      ? 'BUY'
      : latestTrade?.aggressorSide === 'SELL'
        ? 'SELL'
        : null;

  const effectiveCenter =
    centerPrice != null && Number.isFinite(centerPrice) && centerPrice > 0
      ? centerPrice
      : midpoint ?? lastTradePrice ?? 0;

  if (effectiveCenter <= 0) {
    return {
      step: safeStep,
      centerPrice: 0,
      rows: [],
      maxBookQty: 1,
      maxTradedQty: 1,
      bestBidPrice,
      bestAskPrice,
      midpoint,
      spread,
      spreadPct,
      lastTradePrice,
      lastTradeSide,
      isPriceOffCenter: false,
      netPositionSide: null,
      netPositionQty: 0,
      avgEntryPrice: null,
      totalUnrealizedPnl: 0,
      totalOpenOrdersCount: workingOrders.length,
    };
  }

  const centerIdx = Math.max(1, Math.round(effectiveCenter / safeStep));
  const minIdx = Math.max(1, centerIdx - clampedHalf);
  const maxIdx = centerIdx + clampedHalf;

  interface SideBucketAccum {
    qty: number;
    ghostPeakQty: number;
    deltaQty: number;
    isWall: boolean;
    isIceberg: boolean;
    hasSpoof: boolean;
    pulledPct: number;
    pulledQty: number;
    ageMs: number;
  }

  const bidBuckets = new Map<number, SideBucketAccum>();
  const askBuckets = new Map<number, SideBucketAccum>();

  const ensureAccum = (map: Map<number, SideBucketAccum>, idx: number): SideBucketAccum => {
    let acc = map.get(idx);
    if (!acc) {
      acc = {
        qty: 0,
        ghostPeakQty: 0,
        deltaQty: 0,
        isWall: false,
        isIceberg: false,
        hasSpoof: false,
        pulledPct: 0,
        pulledQty: 0,
        ageMs: 0,
      };
      map.set(idx, acc);
    }
    return acc;
  };

  let snapMinBid = Infinity;
  let snapMaxAsk = -Infinity;

  if (snapshot) {
    for (let i = 0; i < snapshot.bids.length; i++) {
      const lv = snapshot.bids[i];
      if (!Number.isFinite(lv.price) || lv.price <= 0 || lv.quantity <= 0) continue;
      if (lv.price < snapMinBid) snapMinBid = lv.price;
      const bIdx = Math.floor(lv.price / safeStep + 1e-9);
      if (bIdx < minIdx || bIdx > maxIdx) continue;
      const acc = ensureAccum(bidBuckets, bIdx);
      acc.qty += lv.quantity;
    }
    for (let i = 0; i < snapshot.asks.length; i++) {
      const lv = snapshot.asks[i];
      if (!Number.isFinite(lv.price) || lv.price <= 0 || lv.quantity <= 0) continue;
      if (lv.price > snapMaxAsk) snapMaxAsk = lv.price;
      const bIdx = Math.ceil(lv.price / safeStep - 1e-9);
      if (bIdx < minIdx || bIdx > maxIdx) continue;
      const acc = ensureAccum(askBuckets, bIdx);
      acc.qty += lv.quantity;
    }
  }

  // Seamlessly fill outer ladder rungs beyond precision snapshot coverage from the wide multi-venue book
  // (keeps every rung populated on wide $10/$25/$50 steps or deep scroll without double-counting near-price ticks!)
  if (wideBook) {
    const bidOuterCutoff = Number.isFinite(snapMinBid)
      ? snapMinBid
      : midpoint ?? bestBidPrice ?? Infinity;
    const askOuterCutoff = Number.isFinite(snapMaxAsk)
      ? snapMaxAsk
      : midpoint ?? bestAskPrice ?? 0;

    for (let i = 0; i < wideBook.bids.length; i++) {
      const lv = wideBook.bids[i];
      if (!Number.isFinite(lv.price) || lv.price <= 0 || lv.quantity <= 0) continue;
      if (lv.price >= bidOuterCutoff) continue;
      const bIdx = Math.floor(lv.price / safeStep + 1e-9);
      if (bIdx < minIdx || bIdx > maxIdx) continue;
      const acc = ensureAccum(bidBuckets, bIdx);
      acc.qty += lv.quantity;
    }
    for (let i = 0; i < wideBook.asks.length; i++) {
      const lv = wideBook.asks[i];
      if (!Number.isFinite(lv.price) || lv.price <= 0 || lv.quantity <= 0) continue;
      if (lv.price <= askOuterCutoff) continue;
      const bIdx = Math.ceil(lv.price / safeStep - 1e-9);
      if (bIdx < minIdx || bIdx > maxIdx) continue;
      const acc = ensureAccum(askBuckets, bIdx);
      acc.qty += lv.quantity;
    }
  }

  // Merge Liquidity Radar ghost shadows, pulling/stacking deltas, wall/iceberg & spoof signals
  if (radarFrame) {
    for (let i = 0; i < radarFrame.domLevels.length; i++) {
      const d = radarFrame.domLevels[i];
      if (!Number.isFinite(d.price) || d.price <= 0) continue;
      const bIdx =
        d.side === 'BID'
          ? Math.floor(d.price / safeStep + 1e-9)
          : Math.ceil(d.price / safeStep - 1e-9);
      if (bIdx < minIdx || bIdx > maxIdx) continue;
      const map = d.side === 'BID' ? bidBuckets : askBuckets;
      const acc = ensureAccum(map, bIdx);
      acc.ghostPeakQty += d.ghostPeakQty;
      acc.deltaQty += d.recentDeltaQty;
      if (d.isWall) acc.isWall = true;
      if (d.isIceberg) acc.isIceberg = true;
      if (d.hasSpoofGhost) {
        acc.hasSpoof = true;
        acc.pulledPct = Math.max(acc.pulledPct, d.pulledPct);
        acc.pulledQty += d.pulledQty;
      }
      if (d.ageMs > acc.ageMs) acc.ageMs = d.ageMs;
    }
  }

  // Recent volume-at-price from live Time & Sales buffer
  const tradedByIdx = new Map<number, number>();
  let maxTradedQty = 0;
  for (let i = 0; i < trades.length; i++) {
    const tr = trades[i];
    if (!Number.isFinite(tr.price) || tr.price <= 0 || tr.quantity <= 0) continue;
    const idx = Math.round(tr.price / safeStep);
    if (idx < minIdx || idx > maxIdx) continue;
    const nextQty = (tradedByIdx.get(idx) ?? 0) + tr.quantity;
    tradedByIdx.set(idx, nextQty);
    if (nextQty > maxTradedQty) maxTradedQty = nextQty;
  }

  // Group working orders onto their exact price rungs
  const buyOrdersByIdx = new Map<number, SuperDomWorkingOrder[]>();
  const sellOrdersByIdx = new Map<number, SuperDomWorkingOrder[]>();
  for (let i = 0; i < workingOrders.length; i++) {
    const ord = workingOrders[i];
    if (!Number.isFinite(ord.price) || ord.price <= 0) continue;
    const idx = Math.round(ord.price / safeStep);
    if (idx < minIdx || idx > maxIdx) continue;
    const target = ord.side === 'BUY' ? buyOrdersByIdx : sellOrdersByIdx;
    const list = target.get(idx);
    if (list) list.push(ord);
    else target.set(idx, [ord]);
  }

  // Compute aggregate open position summary for this symbol
  let signedQty = 0;
  let buyQtySum = 0;
  let buyNotional = 0;
  let sellQtySum = 0;
  let sellNotional = 0;
  let totalUnrealizedPnl = 0;
  for (let i = 0; i < openPositions.length; i++) {
    const pos = openPositions[i];
    if (!Number.isFinite(pos.qty) || pos.qty <= 0) continue;
    totalUnrealizedPnl += Number.isFinite(pos.unrealizedPnl) ? pos.unrealizedPnl : 0;
    if (pos.side === 'BUY') {
      signedQty += pos.qty;
      buyQtySum += pos.qty;
      buyNotional += pos.entryPrice * pos.qty;
    } else {
      signedQty -= pos.qty;
      sellQtySum += pos.qty;
      sellNotional += pos.entryPrice * pos.qty;
    }
  }
  const netPositionSide: SuperDomSide | null =
    signedQty > 1e-9 ? 'BUY' : signedQty < -1e-9 ? 'SELL' : null;
  const netPositionQty = Math.abs(signedQty);
  const avgEntryPrice =
    netPositionSide === 'BUY' && buyQtySum > 0
      ? buyNotional / buyQtySum
      : netPositionSide === 'SELL' && sellQtySum > 0
        ? sellNotional / sellQtySum
        : null;
  const avgEntryIdx =
    avgEntryPrice != null && Number.isFinite(avgEntryPrice)
      ? Math.round(avgEntryPrice / safeStep)
      : null;

  const bestBidIdx =
    bestBidPrice != null ? Math.floor(bestBidPrice / safeStep + 1e-9) : null;
  const bestAskIdx =
    bestAskPrice != null ? Math.ceil(bestAskPrice / safeStep - 1e-9) : null;
  const lastTradeIdx =
    lastTradePrice != null ? Math.round(lastTradePrice / safeStep) : null;

  let maxBookQty = 0;
  const rows: SuperDomRow[] = [];

  for (let idx = maxIdx; idx >= minIdx; idx--) {
    const price = dequantizeTickIdxToPrice(idx, safeStep);
    const b = bidBuckets.get(idx);
    const a = askBuckets.get(idx);
    const bidQty = b?.qty ?? 0;
    const askQty = a?.qty ?? 0;
    const bidGhostPeakQty = b ? Math.max(bidQty, b.ghostPeakQty) : 0;
    const askGhostPeakQty = a ? Math.max(askQty, a.ghostPeakQty) : 0;

    if (bidQty > maxBookQty) maxBookQty = bidQty;
    if (askQty > maxBookQty) maxBookQty = askQty;
    if (bidGhostPeakQty > maxBookQty) maxBookQty = bidGhostPeakQty;
    if (askGhostPeakQty > maxBookQty) maxBookQty = askGhostPeakQty;

    const isBestBid = bestBidIdx != null && idx === bestBidIdx;
    const isBestAsk = bestAskIdx != null && idx === bestAskIdx;
    const isInsideSpread =
      bestBidIdx != null && bestAskIdx != null && idx > bestBidIdx && idx < bestAskIdx;
    const isLastTrade = lastTradeIdx != null && idx === lastTradeIdx;
    const hasPositionEntry = avgEntryIdx != null && idx === avgEntryIdx && netPositionSide != null;

    rows.push({
      bucketIdx: idx,
      price,
      bidQty,
      bidGhostPeakQty,
      bidDeltaQty: b?.deltaQty ?? 0,
      bidIsWall: Boolean(b?.isWall),
      bidIsIceberg: Boolean(b?.isIceberg),
      bidHasSpoof: Boolean(b?.hasSpoof),
      bidPulledPct: b?.pulledPct ?? 0,
      bidPulledQty: b?.pulledQty ?? 0,
      bidAgeMs: b?.ageMs ?? 0,
      askQty,
      askGhostPeakQty,
      askDeltaQty: a?.deltaQty ?? 0,
      askIsWall: Boolean(a?.isWall),
      askIsIceberg: Boolean(a?.isIceberg),
      askHasSpoof: Boolean(a?.hasSpoof),
      askPulledPct: a?.pulledPct ?? 0,
      askPulledQty: a?.pulledQty ?? 0,
      askAgeMs: a?.ageMs ?? 0,
      isBestBid,
      isBestAsk,
      isInsideSpread,
      isLastTrade,
      lastTradeSide: isLastTrade ? lastTradeSide : null,
      recentTradedQty: tradedByIdx.get(idx) ?? 0,
      buyOrders: buyOrdersByIdx.get(idx) ?? [],
      sellOrders: sellOrdersByIdx.get(idx) ?? [],
      hasPositionEntry,
      positionSide: hasPositionEntry ? netPositionSide : null,
      positionQty: hasPositionEntry ? netPositionQty : 0,
    });
  }

  const midIdx = midpoint != null ? Math.round(midpoint / safeStep) : centerIdx;
  const isPriceOffCenter = Math.abs(midIdx - centerIdx) >= Math.max(4, Math.floor(clampedHalf * 0.35));

  return {
    step: safeStep,
    centerPrice: dequantizeTickIdxToPrice(centerIdx, safeStep),
    rows,
    maxBookQty: Math.max(1e-9, maxBookQty),
    maxTradedQty: Math.max(1e-9, maxTradedQty),
    bestBidPrice,
    bestAskPrice,
    midpoint,
    spread,
    spreadPct,
    lastTradePrice,
    lastTradeSide,
    isPriceOffCenter,
    netPositionSide,
    netPositionQty,
    avgEntryPrice,
    totalUnrealizedPnl,
    totalOpenOrdersCount: workingOrders.length,
  };
}
