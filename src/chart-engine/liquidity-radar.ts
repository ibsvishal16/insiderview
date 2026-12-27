import type {
  LiquidityRadarSensitivity,
  OrderBookLevel,
  OrderBookSnapshotView,
  TimeSalesTradeRecord,
  WideLiquidityBookSnapshot,
} from '../types/market';
import { dequantizeTickIdxToPrice } from './l2-orderbook-engine';

export type LiquidityRadarSide = 'BID' | 'ASK';
export type LiquidityRadarWallStatus = 'STEADY' | 'STACKING' | 'ICEBERG';
export type LiquidityRadarFeedStatus = 'LIVE' | 'SHALLOW' | 'STALE' | 'UNAVAILABLE';

export interface LiquidityRadarDomLevel {
  tickIdx: number;
  price: number;
  side: LiquidityRadarSide;
  currentQty: number;
  ghostPeakQty: number;
  recentDeltaQty: number;
  isWall: boolean;
  isIceberg: boolean;
  hasSpoofGhost: boolean;
  pulledQty: number;
  pulledPct: number;
  ageMs: number;
}

export interface LiquidityRadarWhaleRail {
  tickIdx: number;
  price: number;
  side: LiquidityRadarSide;
  qty: number;
  peakQty: number;
  firstSeenMs?: number;
  ageMs: number;
  ageLabel: string;
  status: LiquidityRadarWallStatus;
  absorbedQty: number;
  intensity01: number;
  recentDeltaQty: number;
}

export interface LiquidityRadarSpoofGhost {
  id: string;
  tickIdx: number;
  price: number;
  side: LiquidityRadarSide;
  peakQty: number;
  remainingQty: number;
  pulledQty: number;
  pulledPct: number;
  executedQty: number;
  detectedAtMs: number;
  expiresAtMs: number;
  opacity01: number;
}

export interface LiquidityRadarSummary {
  status: LiquidityRadarFeedStatus;
  statusReason: string | null;
  activeWallsCount: number;
  recentSpoofsCount: number;
  activeIcebergsCount: number;
  wallThreshold: number;
}

export interface LiquidityRadarFrame {
  tickSize: number;
  bestBid: number | null;
  bestAsk: number | null;
  midpoint: number | null;
  maxDomQty: number;
  updatedAtMs: number;
  domLevels: LiquidityRadarDomLevel[];
  whaleRails: LiquidityRadarWhaleRail[];
  spoofGhosts: LiquidityRadarSpoofGhost[];
  summary: LiquidityRadarSummary;
}

export interface LiquidityRadarEngineConfig {
  sensitivity: LiquidityRadarSensitivity;
  ghostWindowSec: number;
  maxRailsPerSide: number;
  spoofProximityTicks: number;
  spoofDropRatio: number;
  spoofMaxFillRatio: number;
  realFillMinRatio: number;
  icebergMultiplier: number;
  tradeWindowMs: number;
  deltaWindowMs: number;
  maxTrackedLevels: number;
}

export const DEFAULT_LIQUIDITY_RADAR_ENGINE_CONFIG: LiquidityRadarEngineConfig = {
  sensitivity: 'balanced',
  ghostWindowSec: 90,
  maxRailsPerSide: 6,
  spoofProximityTicks: 12,
  spoofDropRatio: 0.6,
  spoofMaxFillRatio: 0.2,
  realFillMinRatio: 0.65,
  icebergMultiplier: 1.15,
  tradeWindowMs: 15_000,
  deltaWindowMs: 10_000,
  maxTrackedLevels: 400,
};

interface DeltaSample {
  timestampMs: number;
  deltaQty: number;
}

interface TradeSample {
  timestampMs: number;
  qty: number;
}

interface TrackedLevelState {
  tickIdx: number;
  price: number;
  side: LiquidityRadarSide;
  currentQty: number;
  peakQty: number;
  peakTimestampMs: number;
  firstSeenMs: number;
  lastNonZeroMs: number;
  lastUpdatedMs: number;
  lastSpoofPeakTs: number;
  isIceberg: boolean;
  icebergAbsorbedQty: number;
  icebergExpiresAtMs: number;
  deltaSamples: DeltaSample[];
}

function getSensitivityParams(sensitivity: LiquidityRadarSensitivity): {
  medianMult: number;
  p95Scale: number;
} {
  switch (sensitivity) {
    case 'conservative':
      return { medianMult: 4.5, p95Scale: 1.15 };
    case 'aggressive':
      return { medianMult: 2.0, p95Scale: 0.82 };
    case 'balanced':
    default:
      return { medianMult: 3.0, p95Scale: 1.0 };
  }
}

export function inferSafeBookTickSize(
  bids: ReadonlyArray<Pick<OrderBookLevel, 'price'>>,
  asks: ReadonlyArray<Pick<OrderBookLevel, 'price'>>,
  declaredTick?: number,
): number {
  const prices: number[] = [];
  for (let i = 0; i < Math.min(bids.length, 20); i++) {
    if (Number.isFinite(bids[i].price) && bids[i].price > 0) prices.push(bids[i].price);
  }
  for (let i = 0; i < Math.min(asks.length, 20); i++) {
    if (Number.isFinite(asks[i].price) && asks[i].price > 0) prices.push(asks[i].price);
  }
  let inferred = 0;
  if (prices.length >= 2) {
    prices.sort((a, b) => a - b);
    let minDiff = Infinity;
    for (let i = 1; i < prices.length; i++) {
      const diff = prices[i] - prices[i - 1];
      if (diff > 1e-10 && diff < minDiff) {
        minDiff = diff;
      }
    }
    if (Number.isFinite(minDiff) && minDiff > 0) {
      inferred = Number(minDiff.toPrecision(4));
    }
  }

  const validDeclared =
    typeof declaredTick === 'number' && Number.isFinite(declaredTick) && declaredTick > 0
      ? declaredTick
      : 0;

  // Guard against providers hardcoding 0.01 on sub-dollar pairs (e.g. DOGE/XRP/SHIB)
  if (validDeclared > 0 && inferred > 0 && inferred < validDeclared * 0.5) {
    return inferred;
  }
  if (validDeclared > 0) return validDeclared;
  if (inferred > 0) return inferred;
  return 0.01;
}

function computeQuantile(sortedAsc: ReadonlyArray<number>, q: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const clampedQ = Math.max(0, Math.min(1, q));
  const pos = (sortedAsc.length - 1) * clampedQ;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
}

export function formatRadarQty(qty: number): string {
  if (!Number.isFinite(qty) || qty <= 0) return '0';
  if (qty >= 1_000_000) return `${(qty / 1_000_000).toFixed(qty >= 10_000_000 ? 1 : 2)}M`;
  if (qty >= 10_000) return `${(qty / 1_000).toFixed(1)}K`;
  if (qty >= 1_000) return `${(qty / 1_000).toFixed(2)}K`;
  if (qty >= 100) return Math.round(qty).toString();
  if (qty >= 10) return Number(qty.toFixed(1)).toString();
  if (qty >= 1) return Number(qty.toFixed(2)).toString();
  return Number(qty.toFixed(3)).toString();
}

export function formatRadarAge(ageMs: number): string {
  const safeSec = Math.max(0, Math.floor(ageMs / 1000));
  if (safeSec < 60) return `${safeSec}s`;
  const mins = Math.floor(safeSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h${remMins}m` : `${hrs}h`;
}

/**
 * Pure, deterministic institutional Liquidity Radar engine.
 *
 * Tracks resting L2 depth over a rolling ghost memory window and cross-checks
 * every sharp resting drop against real executed Time & Sales volume at the
 * same price tick so that:
 * - True Spoofs (resting wall pulled right as price approaches with <20% fill)
 *   emit fading `PULLED` ghost alerts.
 * - Real Fills (>=65% of drop executed on tape) are never mislabelled as spoofs.
 * - Icebergs (executed volume exceeds visible peak while the level still holds
 *   or reloads) emit `ICEBERG` absorption badges.
 */
export class LiquidityRadarEngine {
  private config: LiquidityRadarEngineConfig;
  private levels = new Map<number, TrackedLevelState>();
  private tradeBuckets = new Map<number, TradeSample[]>();
  private seenTradeIds = new Set<string>();
  private seenTradeOrder: string[] = [];
  private spoofGhosts = new Map<number, LiquidityRadarSpoofGhost>();

  private tickSize = 0.01;
  private bestBid: number | null = null;
  private bestAsk: number | null = null;
  private midpoint: number | null = null;
  private wallThreshold = 0;
  private feedStatus: LiquidityRadarFeedStatus = 'UNAVAILABLE';
  private statusReason: string | null = 'Waiting for live L2 order book…';
  private lastUpdatedMs = 0;
  private spoofSeq = 0;

  constructor(config?: Partial<LiquidityRadarEngineConfig>) {
    this.config = { ...DEFAULT_LIQUIDITY_RADAR_ENGINE_CONFIG, ...config };
  }

  public updateConfig(partial: Partial<LiquidityRadarEngineConfig>): void {
    this.config = { ...this.config, ...partial };
  }

  public reset(): void {
    this.levels.clear();
    this.tradeBuckets.clear();
    this.seenTradeIds.clear();
    this.seenTradeOrder = [];
    this.spoofGhosts.clear();
    this.tickSize = 0.01;
    this.bestBid = null;
    this.bestAsk = null;
    this.midpoint = null;
    this.wallThreshold = 0;
    this.feedStatus = 'UNAVAILABLE';
    this.statusReason = 'Waiting for live L2 order book…';
    this.lastUpdatedMs = 0;
  }

  public ingestTrades(
    trades: ReadonlyArray<Pick<TimeSalesTradeRecord, 'tradeId' | 'price' | 'quantity' | 'timestampMs'>>,
    nowMs = Date.now(),
  ): void {
    if (!trades || trades.length === 0) return;
    const step = this.tickSize > 0 ? this.tickSize : 0.01;
    const cutoffMs = nowMs - Math.max(this.config.tradeWindowMs * 2, 30_000);

    for (let i = 0; i < trades.length; i++) {
      const tr = trades[i];
      if (!Number.isFinite(tr.price) || tr.price <= 0 || !Number.isFinite(tr.quantity) || tr.quantity <= 0) {
        continue;
      }
      const ts = Number.isFinite(tr.timestampMs) && tr.timestampMs > 0 ? tr.timestampMs : nowMs;
      if (ts < cutoffMs) continue;

      const dedupKey = tr.tradeId
        ? String(tr.tradeId)
        : `${ts}:${tr.price.toFixed(6)}:${tr.quantity.toFixed(6)}`;
      if (this.seenTradeIds.has(dedupKey)) continue;

      this.seenTradeIds.add(dedupKey);
      this.seenTradeOrder.push(dedupKey);
      if (this.seenTradeOrder.length > 2500) {
        const dropCount = this.seenTradeOrder.length - 2000;
        const removed = this.seenTradeOrder.splice(0, dropCount);
        for (let r = 0; r < removed.length; r++) {
          this.seenTradeIds.delete(removed[r]);
        }
      }

      const tickIdx = Math.round(tr.price / step);
      let bucket = this.tradeBuckets.get(tickIdx);
      if (!bucket) {
        bucket = [];
        this.tradeBuckets.set(tickIdx, bucket);
      }
      bucket.push({ timestampMs: ts, qty: tr.quantity });
    }

    this.pruneTrades(nowMs);
  }

  public ingestOrderBookSnapshot(snapshot: OrderBookSnapshotView, nowMs = Date.now()): void {
    this.lastUpdatedMs = nowMs;

    const bids = Array.isArray(snapshot.bids) ? snapshot.bids : [];
    const asks = Array.isArray(snapshot.asks) ? snapshot.asks : [];
    const totalLevels = bids.length + asks.length;

    if (snapshot.status === 'STALE' || snapshot.status === 'RESYNCING') {
      // Never fire false spoof alerts while order book transport is stale or resyncing
      this.feedStatus = 'STALE';
      this.statusReason = snapshot.statusReason || 'Order book resyncing — spoof alerts paused.';
      this.pruneSpoofs(nowMs);
      return;
    }

    if (snapshot.status === 'UNAVAILABLE' || totalLevels === 0) {
      this.feedStatus = 'UNAVAILABLE';
      this.statusReason =
        snapshot.statusReason ||
        'No live L2 order book for this feed — switch to Crypto (Binance) or NSE L2.';
      this.pruneSpoofs(nowMs);
      return;
    }

    if (snapshot.depthCapability === 'SHALLOW_5' || totalLevels <= 4) {
      this.feedStatus = 'SHALLOW';
      this.statusReason =
        snapshot.statusReason ||
        `Shallow L2 depth (${totalLevels} levels) — spoof radar accuracy improves on full depth.`;
    } else {
      this.feedStatus = 'LIVE';
      this.statusReason = null;
    }

    const resolvedTick = inferSafeBookTickSize(
      bids,
      asks,
      Number.isFinite(snapshot.tickSize) && snapshot.tickSize > 0 ? snapshot.tickSize : this.tickSize,
    );

    // If tick size changed materially (e.g., first real snapshot after reset), re-base cleanly
    if (this.levels.size > 0 && Math.abs(resolvedTick - this.tickSize) / Math.max(resolvedTick, 1e-9) > 0.25) {
      this.levels.clear();
      this.spoofGhosts.clear();
      this.tradeBuckets.clear();
    }
    this.tickSize = resolvedTick;

    const bestBid =
      typeof snapshot.bestBid === 'number' && Number.isFinite(snapshot.bestBid)
        ? snapshot.bestBid
        : bids.length > 0
          ? bids[0].price
          : null;
    const bestAsk =
      typeof snapshot.bestAsk === 'number' && Number.isFinite(snapshot.bestAsk)
        ? snapshot.bestAsk
        : asks.length > 0
          ? asks[0].price
          : null;

    this.bestBid = bestBid;
    this.bestAsk = bestAsk;
    this.midpoint =
      typeof snapshot.midpoint === 'number' && Number.isFinite(snapshot.midpoint)
        ? snapshot.midpoint
        : bestBid != null && bestAsk != null
          ? (bestBid + bestAsk) / 2
          : bestBid ?? bestAsk;

    // Aggregate current snapshot into quantized tick buckets
    const currentByTick = new Map<number, { price: number; side: LiquidityRadarSide; qty: number }>();
    let minBidTick = Infinity;
    let maxAskTick = -Infinity;

    for (let i = 0; i < bids.length; i++) {
      const lv = bids[i];
      if (!Number.isFinite(lv.price) || lv.price <= 0 || !Number.isFinite(lv.quantity) || lv.quantity <= 0) {
        continue;
      }
      const tickIdx = Math.round(lv.price / resolvedTick);
      if (tickIdx < minBidTick) minBidTick = tickIdx;
      const existing = currentByTick.get(tickIdx);
      if (existing) {
        existing.qty += lv.quantity;
      } else {
        currentByTick.set(tickIdx, {
          price: dequantizeTickIdxToPrice(tickIdx, resolvedTick),
          side: 'BID',
          qty: lv.quantity,
        });
      }
    }

    for (let i = 0; i < asks.length; i++) {
      const lv = asks[i];
      if (!Number.isFinite(lv.price) || lv.price <= 0 || !Number.isFinite(lv.quantity) || lv.quantity <= 0) {
        continue;
      }
      const tickIdx = Math.round(lv.price / resolvedTick);
      if (tickIdx > maxAskTick) maxAskTick = tickIdx;
      const existing = currentByTick.get(tickIdx);
      if (existing) {
        existing.qty += lv.quantity;
      } else {
        currentByTick.set(tickIdx, {
          price: dequantizeTickIdxToPrice(tickIdx, resolvedTick),
          side: 'ASK',
          qty: lv.quantity,
        });
      }
    }

    // Dynamic institutional wall threshold: P95 & multiple of median non-zero resting size
    const activeQtys: number[] = [];
    currentByTick.forEach((entry) => {
      if (entry.qty > 0) activeQtys.push(entry.qty);
    });
    activeQtys.sort((a, b) => a - b);

    const medianQty = computeQuantile(activeQtys, 0.5);
    // Adapt upper-tail quantile to book depth so 5-level NSE / compact books don't collapse P95 to single max
    const adaptiveUpperQ =
      activeQtys.length < 16 ? 0.8 : activeQtys.length < 35 ? 0.9 : 0.95;
    const upperTailQty = computeQuantile(activeQtys, adaptiveUpperQ);
    const { medianMult, p95Scale } = getSensitivityParams(this.config.sensitivity);
    const newWallThreshold = Math.max(medianQty * medianMult, upperTailQty * p95Scale);
    if (newWallThreshold > 0) {
      // Smooth threshold slightly so walls don't flicker on 1-tick noise
      this.wallThreshold =
        this.wallThreshold > 0
          ? this.wallThreshold * 0.35 + newWallThreshold * 0.65
          : newWallThreshold;
    }

    const ghostWindowMs = Math.max(10, this.config.ghostWindowSec) * 1000;
    const deltaCutoffMs = nowMs - this.config.deltaWindowMs;

    // 1. Update levels present in current snapshot
    currentByTick.forEach((entry, tickIdx) => {
      const existing = this.levels.get(tickIdx);
      if (!existing) {
        this.levels.set(tickIdx, {
          tickIdx,
          price: entry.price,
          side: entry.side,
          currentQty: entry.qty,
          peakQty: entry.qty,
          peakTimestampMs: nowMs,
          firstSeenMs: nowMs,
          lastNonZeroMs: nowMs,
          lastUpdatedMs: nowMs,
          lastSpoofPeakTs: 0,
          isIceberg: false,
          icebergAbsorbedQty: 0,
          icebergExpiresAtMs: 0,
          deltaSamples: [],
        });
        return;
      }

      const prevQty = existing.currentQty;
      const delta = entry.qty - prevQty;

      // Reset wall age only if side flipped or level actually disappeared (qty <= 0) for > 15s
      const wasAbsentTooLong =
        existing.currentQty <= 0 && nowMs - existing.lastNonZeroMs > 15_000;
      if (existing.side !== entry.side || wasAbsentTooLong) {
        existing.firstSeenMs = nowMs;
        existing.peakQty = entry.qty;
        existing.peakTimestampMs = nowMs;
        existing.lastSpoofPeakTs = 0;
        existing.isIceberg = false;
        existing.icebergAbsorbedQty = 0;
        existing.icebergExpiresAtMs = 0;
      }

      existing.side = entry.side;
      existing.price = entry.price;
      existing.currentQty = entry.qty;
      existing.lastNonZeroMs = nowMs;
      existing.lastUpdatedMs = nowMs;

      if (Math.abs(delta) > 1e-9) {
        existing.deltaSamples.push({ timestampMs: nowMs, deltaQty: delta });
      }
      this.pruneLevelDeltas(existing, deltaCutoffMs);

      // Update rolling ghost peak
      if (entry.qty >= existing.peakQty || nowMs - existing.peakTimestampMs > ghostWindowMs) {
        existing.peakQty = entry.qty;
        existing.peakTimestampMs = nowMs;
      }

      this.evaluateLevelAnomalies(existing, nowMs, ghostWindowMs);
    });

    // 2. Check tracked levels missing from current snapshot (only if still inside book price horizon!)
    const explicitMinBid =
      typeof snapshot.windowMinBidIdx === 'number' && Number.isInteger(snapshot.windowMinBidIdx) && snapshot.windowMinBidIdx > 0
        ? snapshot.windowMinBidIdx
        : minBidTick;
    const explicitMaxAsk =
      typeof snapshot.windowMaxAskIdx === 'number' && Number.isInteger(snapshot.windowMaxAskIdx) && snapshot.windowMaxAskIdx > 0
        ? snapshot.windowMaxAskIdx
        : maxAskTick;
    const hasWindowBounds = Number.isFinite(explicitMinBid) && Number.isFinite(explicitMaxAsk);
    this.levels.forEach((level, tickIdx) => {
      if (currentByTick.has(tickIdx)) return;

      const insideBookWindow = hasWindowBounds && tickIdx >= explicitMinBid && tickIdx <= explicitMaxAsk;
      const nearInsideMarket =
        snapshot.depthCapability !== 'SHALLOW_5' &&
        this.computeDistanceTicks(level.price, level.side) <= this.config.spoofProximityTicks;

      if (insideBookWindow || nearInsideMarket) {
        const delta = -level.currentQty;
        if (Math.abs(delta) > 1e-9) {
          level.deltaSamples.push({ timestampMs: nowMs, deltaQty: delta });
        }
        this.pruneLevelDeltas(level, deltaCutoffMs);
        level.currentQty = 0;
        level.lastUpdatedMs = nowMs;

        if (nowMs - level.peakTimestampMs > ghostWindowMs) {
          level.peakQty = 0;
        }

        this.evaluateLevelAnomalies(level, nowMs, ghostWindowMs);
      } else if (nowMs - level.peakTimestampMs > ghostWindowMs) {
        level.currentQty = 0;
        level.peakQty = 0;
      }
    });

    this.pruneTrades(nowMs);
    this.pruneSpoofs(nowMs);
    this.pruneTrackedLevels(nowMs, ghostWindowMs);
  }

  public getFrame(nowMs = Date.now()): LiquidityRadarFrame {
    this.pruneSpoofs(nowMs);
    const ghostWindowMs = Math.max(10, this.config.ghostWindowSec) * 1000;
    const deltaCutoffMs = nowMs - this.config.deltaWindowMs;

    const domLevels: LiquidityRadarDomLevel[] = [];
    const bidRails: LiquidityRadarWhaleRail[] = [];
    const askRails: LiquidityRadarWhaleRail[] = [];
    let maxDomQty = 0;
    let activeIcebergsCount = 0;

    this.levels.forEach((level) => {
      const ghostAlive = nowMs - level.peakTimestampMs <= ghostWindowMs;
      const ghostPeakQty = ghostAlive ? Math.max(level.currentQty, level.peakQty) : level.currentQty;
      const activeGhost = this.spoofGhosts.get(level.tickIdx);

      if (level.currentQty <= 0 && ghostPeakQty <= 0 && !activeGhost) {
        return;
      }

      this.pruneLevelDeltas(level, deltaCutoffMs);
      let recentDeltaQty = 0;
      for (let i = 0; i < level.deltaSamples.length; i++) {
        recentDeltaQty += level.deltaSamples[i].deltaQty;
      }

      const isIceberg =
        level.isIceberg && level.currentQty > 0 && nowMs <= level.icebergExpiresAtMs;
      if (isIceberg) activeIcebergsCount += 1;

      const isWall =
        this.wallThreshold > 0 &&
        level.currentQty >= this.wallThreshold;

      const maxQtyAtLevel = Math.max(level.currentQty, ghostPeakQty);
      if (maxQtyAtLevel > maxDomQty) maxDomQty = maxQtyAtLevel;

      const ageMs = level.currentQty > 0 ? Math.max(0, nowMs - level.firstSeenMs) : 0;

      domLevels.push({
        tickIdx: level.tickIdx,
        price: level.price,
        side: level.side,
        currentQty: level.currentQty,
        ghostPeakQty,
        recentDeltaQty,
        isWall,
        isIceberg,
        hasSpoofGhost: Boolean(activeGhost),
        pulledQty: activeGhost ? activeGhost.pulledQty : 0,
        pulledPct: activeGhost ? activeGhost.pulledPct : 0,
        ageMs,
      });

      if (isWall || isIceberg) {
        const status: LiquidityRadarWallStatus = isIceberg
          ? 'ICEBERG'
          : recentDeltaQty >= level.currentQty * 0.2
            ? 'STACKING'
            : 'STEADY';
        const intensity01 =
          this.wallThreshold > 0
            ? Math.min(1, Math.max(0.25, level.currentQty / (this.wallThreshold * 2.5)))
            : 0.5;
        const rail: LiquidityRadarWhaleRail = {
          tickIdx: level.tickIdx,
          price: level.price,
          side: level.side,
          qty: level.currentQty,
          peakQty: ghostPeakQty,
          firstSeenMs: level.firstSeenMs,
          ageMs,
          ageLabel: formatRadarAge(ageMs),
          status,
          absorbedQty: isIceberg ? level.icebergAbsorbedQty : 0,
          intensity01,
          recentDeltaQty,
        };
        if (level.side === 'BID') bidRails.push(rail);
        else askRails.push(rail);
      }
    });

    // Sort DOM descending by price (standard ladder order)
    domLevels.sort((a, b) => b.price - a.price);

    // Keep only top N institutional walls per side (prioritize icebergs, then size)
    const sortRails = (a: LiquidityRadarWhaleRail, b: LiquidityRadarWhaleRail): number => {
      if (a.status === 'ICEBERG' && b.status !== 'ICEBERG') return -1;
      if (b.status === 'ICEBERG' && a.status !== 'ICEBERG') return 1;
      return b.qty - a.qty;
    };
    bidRails.sort(sortRails);
    askRails.sort(sortRails);

    const maxPerSide = Math.max(1, Math.min(12, Math.round(this.config.maxRailsPerSide)));
    const whaleRails = [
      ...askRails.slice(0, maxPerSide),
      ...bidRails.slice(0, maxPerSide),
    ];

    const spoofGhosts: LiquidityRadarSpoofGhost[] = [];
    this.spoofGhosts.forEach((ghost) => {
      const totalLife = Math.max(1, ghost.expiresAtMs - ghost.detectedAtMs);
      const remaining = Math.max(0, ghost.expiresAtMs - nowMs);
      const opacity01 = Math.max(0.12, Math.min(1, remaining / totalLife));
      spoofGhosts.push({ ...ghost, opacity01 });
    });
    spoofGhosts.sort((a, b) => b.detectedAtMs - a.detectedAtMs);

    return {
      tickSize: this.tickSize,
      bestBid: this.bestBid,
      bestAsk: this.bestAsk,
      midpoint: this.midpoint,
      maxDomQty,
      updatedAtMs: this.lastUpdatedMs,
      domLevels,
      whaleRails,
      spoofGhosts,
      summary: {
        status: this.feedStatus,
        statusReason: this.statusReason,
        activeWallsCount: whaleRails.length,
        recentSpoofsCount: spoofGhosts.length,
        activeIcebergsCount,
        wallThreshold: this.wallThreshold,
      },
    };
  }

  private evaluateLevelAnomalies(
    level: TrackedLevelState,
    nowMs: number,
    ghostWindowMs: number,
  ): void {
    if (this.wallThreshold <= 0) return;

    const exactTickExecutedVol = this.getExactTickExecutedVolume(level.tickIdx, nowMs);
    const executedVol = this.getExecutedVolumeNearTick(level.tickIdx, nowMs);

    // Rule C — Iceberg / Absorption detection:
    // Exact-tick executed volume exceeded BOTH visible resting peak and institutional wall threshold
    // while resting liquidity STILL holds/reloaded (exact tick prevents neighbor false positives).
    if (
      level.currentQty > 0 &&
      level.peakQty > 0 &&
      exactTickExecutedVol >= Math.max(level.peakQty, this.wallThreshold) * this.config.icebergMultiplier
    ) {
      level.isIceberg = true;
      // Keep monotonic peak absorbed total while iceberg stays active
      level.icebergAbsorbedQty = Math.max(level.icebergAbsorbedQty, exactTickExecutedVol);
      level.icebergExpiresAtMs = nowMs + ghostWindowMs;
    } else if (level.isIceberg && nowMs > level.icebergExpiresAtMs) {
      level.isIceberg = false;
      level.icebergAbsorbedQty = 0;
    }

    // Rule A & B — Spoof vs Real Fill detection on sharp resting drop of a whale wall
    if (level.peakQty < this.wallThreshold) return;
    if (level.lastSpoofPeakTs === level.peakTimestampMs) return;

    const dropQty = level.peakQty - level.currentQty;
    if (dropQty <= 0) return;
    const dropRatio = dropQty / level.peakQty;
    if (dropRatio < this.config.spoofDropRatio) return;

    // Check Rule A — Real Fill: >= 65% of dropped quantity was actually executed on tape
    if (executedVol >= dropQty * this.config.realFillMinRatio) {
      // Consumed cleanly by market orders — NOT a spoof!
      level.lastSpoofPeakTs = level.peakTimestampMs;
      return;
    }

    // Check Rule B — Confirmed Spoof:
    // 1) Price approached within proximity ticks
    // 2) Executed volume at this price was < 20% of the dropped quantity
    const distTicks = this.computeDistanceTicks(level.price, level.side);
    if (
      distTicks <= this.config.spoofProximityTicks &&
      executedVol < dropQty * this.config.spoofMaxFillRatio
    ) {
      const pulledQty = Math.max(0, dropQty - executedVol);
      const pulledPct = Math.min(100, Math.max(1, Math.round((pulledQty / level.peakQty) * 100)));
      this.spoofSeq += 1;
      level.lastSpoofPeakTs = level.peakTimestampMs;

      this.spoofGhosts.set(level.tickIdx, {
        id: `spoof-${level.tickIdx}-${this.spoofSeq}`,
        tickIdx: level.tickIdx,
        price: level.price,
        side: level.side,
        peakQty: level.peakQty,
        remainingQty: level.currentQty,
        pulledQty,
        pulledPct,
        executedQty: executedVol,
        detectedAtMs: nowMs,
        expiresAtMs: nowMs + ghostWindowMs,
        opacity01: 1,
      });
    }
  }

  private computeDistanceTicks(price: number, side: LiquidityRadarSide): number {
    const step = this.tickSize > 0 ? this.tickSize : 0.01;
    const refPrice =
      side === 'BID'
        ? this.bestBid ?? this.midpoint ?? this.bestAsk
        : this.bestAsk ?? this.midpoint ?? this.bestBid;
    if (refPrice == null || !Number.isFinite(refPrice)) return Infinity;
    return Math.abs(price - refPrice) / step;
  }

  private getExactTickExecutedVolume(tickIdx: number, nowMs: number): number {
    const cutoffMs = nowMs - this.config.tradeWindowMs;
    const bucket = this.tradeBuckets.get(tickIdx);
    if (!bucket) return 0;
    let total = 0;
    for (let i = 0; i < bucket.length; i++) {
      if (bucket[i].timestampMs >= cutoffMs) {
        total += bucket[i].qty;
      }
    }
    return total;
  }

  private getExecutedVolumeNearTick(tickIdx: number, nowMs: number): number {
    const cutoffMs = nowMs - this.config.tradeWindowMs;
    let total = 0;
    for (let offset = -1; offset <= 1; offset++) {
      const bucket = this.tradeBuckets.get(tickIdx + offset);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        if (bucket[i].timestampMs >= cutoffMs) {
          total += bucket[i].qty;
        }
      }
    }
    return total;
  }

  private pruneLevelDeltas(level: TrackedLevelState, cutoffMs: number): void {
    let firstValid = 0;
    while (firstValid < level.deltaSamples.length && level.deltaSamples[firstValid].timestampMs < cutoffMs) {
      firstValid += 1;
    }
    if (firstValid > 0) {
      level.deltaSamples.splice(0, firstValid);
    }
  }

  private pruneTrades(nowMs: number): void {
    const cutoffMs = nowMs - Math.max(this.config.tradeWindowMs * 2, 30_000);
    this.tradeBuckets.forEach((samples, tickIdx) => {
      let firstValid = 0;
      while (firstValid < samples.length && samples[firstValid].timestampMs < cutoffMs) {
        firstValid += 1;
      }
      if (firstValid >= samples.length) {
        this.tradeBuckets.delete(tickIdx);
      } else if (firstValid > 0) {
        samples.splice(0, firstValid);
      }
    });
  }

  private pruneSpoofs(nowMs: number): void {
    this.spoofGhosts.forEach((ghost, tickIdx) => {
      if (nowMs >= ghost.expiresAtMs) {
        this.spoofGhosts.delete(tickIdx);
      }
    });
  }

  private pruneTrackedLevels(nowMs: number, ghostWindowMs: number): void {
    // Drop dead zero levels whose ghost window expired
    this.levels.forEach((level, tickIdx) => {
      if (
        level.currentQty <= 0 &&
        nowMs - level.peakTimestampMs > ghostWindowMs &&
        !this.spoofGhosts.has(tickIdx)
      ) {
        this.levels.delete(tickIdx);
      }
    });

    if (this.levels.size <= this.config.maxTrackedLevels) return;
    const mid = this.midpoint;
    if (mid == null) return;

    const entries = Array.from(this.levels.entries());
    entries.sort((a, b) => {
      const aProtected = this.spoofGhosts.has(a[0]) || a[1].isIceberg ? 0 : 1;
      const bProtected = this.spoofGhosts.has(b[0]) || b[1].isIceberg ? 0 : 1;
      if (aProtected !== bProtected) return aProtected - bProtected;
      return Math.abs(a[1].price - mid) - Math.abs(b[1].price - mid);
    });

    const keep = this.config.maxTrackedLevels;
    for (let i = keep; i < entries.length; i++) {
      this.levels.delete(entries[i][0]);
    }
  }
}

export interface WideLiquidityGhostMemoryEntry {
  peakQty: number;
  peakTs: number;
  firstSeenMs: number;
  lastQty: number;
  lastUpdatedMs: number;
  absentSinceMs?: number;
  deltaSamples: Array<{ ts: number; delta: number }>;
}

export interface ClusteredWideLiquidityView {
  bucketStep: number;
  nativeStep: number;
  venues: string[];
  venueCount: number;
  domLevels: LiquidityRadarDomLevel[];
  whaleRails: LiquidityRadarWhaleRail[];
  maxDomQty: number;
  scaleRefQty: number;
  wallThreshold: number;
}

function snapNiceWideStep(raw: number, safeBase = 0.01): number {
  if (!Number.isFinite(raw) || raw <= safeBase) return safeBase;
  const exp = Math.floor(Math.log10(raw));
  const pow10 = Math.pow(10, exp);
  const norm = raw / pow10;
  let nice: number;
  if (norm <= 1.15) nice = 1 * pow10;
  else if (norm <= 2.2) nice = 2 * pow10;
  else if (norm <= 3.2) nice = 2.5 * pow10;
  else if (norm <= 6.2) nice = 5 * pow10;
  else nice = 10 * pow10;
  return Math.max(safeBase, Number(nice.toPrecision(6)));
}

/**
 * Computes a clean institutional price bucket step (1, 2, 2.5, 5 × 10^n) so the
 * right-edge Liquidity Radar DOM renders ~65–115 crisp bars spanning the ENTIRE
 * visible vertical chart height — whether zoomed in ($150 span on 1m) or zoomed out
 * ($25,000 span on 15m/4h).
 */
export function resolveZoomAdaptiveBucketStep(
  visibleSpan: number,
  plotHeightPx: number,
  baseTick = 0.01,
): number {
  const safeBase = Number.isFinite(baseTick) && baseTick > 0 ? baseTick : 0.01;
  if (!Number.isFinite(visibleSpan) || visibleSpan <= 0 || !Number.isFinite(plotHeightPx) || plotHeightPx <= 0) {
    return safeBase;
  }
  // Target ~6px per visual bucket bar (clamped to 45..130 buckets across the visible height)
  const targetBuckets = Math.max(45, Math.min(130, Math.round(plotHeightPx / 6)));
  const rawStep = visibleSpan / targetBuckets;
  return snapNiceWideStep(rawStep, safeBase);
}

/**
 * Infers the native quantization resolution of a pre-bucketed multi-venue wide book
 * around the visible price range (e.g., $10 in BTC's ±2.5% inner zone, $100 in outer
 * macro wings) so zooming in never shrinks `bucketStep` finer than the real data grid
 * (which previously caused sparse 2px dot gaps and needless bucket-step churn).
 */
export function inferProportionalBaseTick(refPrice: number, fallbackTick = 0.01): number {
  if (Number.isFinite(refPrice) && refPrice > 0) {
    const dynamic = Math.pow(10, Math.floor(Math.log10(refPrice)) - 4);
    if (Number.isFinite(dynamic) && dynamic > 0) {
      return Math.min(fallbackTick > 0 ? fallbackTick : 0.01, dynamic);
    }
  }
  return Number.isFinite(fallbackTick) && fallbackTick > 0 ? fallbackTick : 0.01;
}

export function inferWideBookNativeStep(
  wideBook: WideLiquidityBookSnapshot,
  visibleMinPrice: number,
  visibleMaxPrice: number,
  baseTick?: number,
): number {
  const minP = Math.min(visibleMinPrice, visibleMaxPrice);
  const maxP = Math.max(visibleMinPrice, visibleMaxPrice);
  const viewMid = (minP + maxP) * 0.5;
  const mid = Number.isFinite(wideBook.midpoint) && wideBook.midpoint > 0 ? wideBook.midpoint : viewMid;
  const safeBase =
    typeof baseTick === 'number' && Number.isFinite(baseTick) && baseTick > 0
      ? Math.min(baseTick, inferProportionalBaseTick(mid, baseTick))
      : inferProportionalBaseTick(mid);
  const lo = Math.max(0, minP);
  const hi = maxP;

  // Match multi-venue aggregator's canonical 2-zone grid (0.02% inner ±2.5%, 0.2% outer wings)
  const spansInnerZone =
    mid > 0 &&
    (Math.abs(viewMid - mid) <= mid * 0.025 || (minP <= mid * 1.025 && maxP >= mid * 0.975));
  const expectedGridStep =
    mid > 0 ? snapNiceWideStep(mid * (spansInnerZone ? 0.0002 : 0.002), safeBase) : safeBase;

  // Check P15 adjacent spacing strictly inside [minP, maxP] so a single inner/outer boundary pair
  // doesn't prematurely collapse outer-wing nativeStep from $100 to $10
  const visiblePrices: number[] = [];
  for (let i = 0; i < wideBook.bids.length; i++) {
    const p = wideBook.bids[i].price;
    if (Number.isFinite(p) && p >= lo && p <= hi) visiblePrices.push(p);
  }
  for (let i = 0; i < wideBook.asks.length; i++) {
    const p = wideBook.asks[i].price;
    if (Number.isFinite(p) && p >= lo && p <= hi) visiblePrices.push(p);
  }

  let observedStep = Infinity;
  if (visiblePrices.length >= 2) {
    visiblePrices.sort((a, b) => a - b);
    const diffs: number[] = [];
    for (let i = 1; i < visiblePrices.length; i++) {
      const diff = visiblePrices[i] - visiblePrices[i - 1];
      if (diff > 1e-12) diffs.push(diff);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      observedStep = diffs[Math.floor(diffs.length * 0.15)];
    }
  }

  if (Number.isFinite(observedStep) && observedStep > 0 && observedStep < expectedGridStep * 0.85) {
    return Math.max(safeBase, snapNiceWideStep(observedStep, safeBase));
  }
  return Math.max(safeBase, expectedGridStep);
}

const WIDE_BOOK_DELTA_WINDOW_MS = 35_000;
const WIDE_BOOK_MEMORY_MAX_ENTRIES = 1_800;

function makeRawWideMemKey(side: LiquidityRadarSide, price: number): string {
  return `${side}:${Number(price.toPrecision(8))}`;
}

/**
 * Updates zoom-invariant ghost/age/delta memory keyed by raw wide-book price levels
 * (NOT volatile zoom `bucketStep`), so vertical zooming or panning NEVER resets wall
 * timers or fabricates false stacking/pulling deltas.
 */
export function syncWideBookGhostMemory(
  wideBook: WideLiquidityBookSnapshot,
  ghostMemory: Map<string, WideLiquidityGhostMemoryEntry>,
  nowMs: number,
  ghostWindowSec = 90,
): void {
  const ghostWindowMs = Math.max(10, ghostWindowSec) * 1000;
  const deltaCutoff = nowMs - WIDE_BOOK_DELTA_WINDOW_MS;
  const seenInSnapshot = new Set<string>();
  let observedNewSnapshot = false;

  const syncSide = (
    levels: ReadonlyArray<{ price: number; quantity: number }>,
    side: LiquidityRadarSide,
  ) => {
    for (let i = 0; i < levels.length; i++) {
      const lv = levels[i];
      if (!Number.isFinite(lv.price) || lv.price <= 0 || !Number.isFinite(lv.quantity) || lv.quantity <= 0) {
        continue;
      }
      const key = makeRawWideMemKey(side, lv.price);
      seenInSnapshot.add(key);
      const prev = ghostMemory.get(key);
      if (!prev) {
        observedNewSnapshot = true;
        ghostMemory.set(key, {
          peakQty: lv.quantity,
          peakTs: nowMs,
          firstSeenMs: nowMs,
          lastQty: lv.quantity,
          lastUpdatedMs: nowMs,
          deltaSamples: [],
        });
        continue;
      }

      if (nowMs > prev.lastUpdatedMs) {
        observedNewSnapshot = true;
        // Reset wall age ONLY if the level was genuinely absent from intermediate live books for >45s
        // (never reset merely because background-tab polling paused between two live snapshots!)
        if (prev.absentSinceMs != null && nowMs - prev.absentSinceMs > 45_000) {
          prev.firstSeenMs = nowMs;
          prev.peakQty = lv.quantity;
          prev.peakTs = nowMs;
          prev.deltaSamples = [];
        } else {
          const delta = lv.quantity - prev.lastQty;
          if (Math.abs(delta) > 1e-6) {
            prev.deltaSamples.push({ ts: nowMs, delta });
          }
          if (lv.quantity >= prev.peakQty || nowMs - prev.peakTs > ghostWindowMs) {
            prev.peakQty = lv.quantity;
            prev.peakTs = nowMs;
          }
        }
        prev.absentSinceMs = undefined;
        prev.lastQty = lv.quantity;
        prev.lastUpdatedMs = nowMs;
      }

      while (prev.deltaSamples.length > 0 && prev.deltaSamples[0].ts < deltaCutoff) {
        prev.deltaSamples.shift();
      }
    }
  };

  syncSide(wideBook.bids, 'BID');
  syncSide(wideBook.asks, 'ASK');

  // Mark levels genuinely missing from this new snapshot so true disappearances (>45s) reset cleanly
  if (observedNewSnapshot) {
    ghostMemory.forEach((entry, k) => {
      if (!seenInSnapshot.has(k) && entry.absentSinceMs == null && nowMs > entry.lastUpdatedMs) {
        entry.absentSinceMs = nowMs;
      }
    });
  }

  // Keep memory strictly bounded by expiring untouched stale levels
  if (ghostMemory.size > WIDE_BOOK_MEMORY_MAX_ENTRIES) {
    const staleCutoff = nowMs - Math.max(ghostWindowMs * 2, 180_000);
    ghostMemory.forEach((entry, k) => {
      if (entry.lastUpdatedMs < staleCutoff) {
        ghostMemory.delete(k);
      }
    });
    if (ghostMemory.size > WIDE_BOOK_MEMORY_MAX_ENTRIES) {
      const entries = Array.from(ghostMemory.entries()).sort(
        (a, b) => a[1].lastUpdatedMs - b[1].lastUpdatedMs,
      );
      const drop = ghostMemory.size - WIDE_BOOK_MEMORY_MAX_ENTRIES;
      for (let i = 0; i < drop; i++) {
        ghostMemory.delete(entries[i][0]);
      }
    }
  }
}

/**
 * Clusters a deep multi-venue wide-range order book (e.g. Binance 5000 + Coinbase + Kraken + OKX + Bitfinex)
 * into clean zoom-adaptive price buckets across the chart's visible vertical range while preserving
 * zoom-invariant wall age, rolling Ghost-Shadow peaks, live stacking/pulling deltas, and stable
 * canonical-band institutional wall thresholds.
 */
export function clusterWideLiquidityForViewport(params: {
  wideBook: WideLiquidityBookSnapshot;
  visibleMinPrice: number;
  visibleMaxPrice: number;
  safeMinPrice?: number;
  safeMaxPrice?: number;
  plotHeightPx: number;
  sensitivity: LiquidityRadarSensitivity;
  maxRailsPerSide: number;
  ghostWindowSec?: number;
  nowMs?: number;
  ghostMemory?: Map<string, WideLiquidityGhostMemoryEntry>;
  baseTick?: number;
  priceToY?: (price: number) => number | null;
}): ClusteredWideLiquidityView {
  const {
    wideBook,
    visibleMinPrice,
    visibleMaxPrice,
    safeMinPrice,
    safeMaxPrice,
    plotHeightPx,
    sensitivity,
    maxRailsPerSide,
    ghostWindowSec = 90,
    nowMs = wideBook.updatedAtMs || Date.now(),
    ghostMemory,
    baseTick,
    priceToY,
  } = params;

  const minP = Math.min(visibleMinPrice, visibleMaxPrice);
  const maxP = Math.max(visibleMinPrice, visibleMaxPrice);
  const railMinP =
    safeMinPrice != null && safeMaxPrice != null
      ? Math.max(minP, Math.min(safeMinPrice, safeMaxPrice))
      : minP;
  const railMaxP =
    safeMinPrice != null && safeMaxPrice != null
      ? Math.min(maxP, Math.max(safeMinPrice, safeMaxPrice))
      : maxP;
  const span = Math.max(1e-12, maxP - minP);
  const viewMid = (minP + maxP) * 0.5;
  const refPrice = Number.isFinite(wideBook.midpoint) && wideBook.midpoint > 0 ? wideBook.midpoint : viewMid;
  const effectiveBaseTick =
    typeof baseTick === 'number' && Number.isFinite(baseTick) && baseTick > 0
      ? Math.min(baseTick, inferProportionalBaseTick(refPrice, baseTick))
      : inferProportionalBaseTick(refPrice);
  const nativeStep = inferWideBookNativeStep(wideBook, minP, maxP, effectiveBaseTick);
  const adaptiveStep = resolveZoomAdaptiveBucketStep(span, plotHeightPx, effectiveBaseTick);
  const bucketStep = Math.max(adaptiveStep, nativeStep);

  // Sync raw wide-book levels into zoom-invariant memory ONCE per snapshot timestamp
  if (ghostMemory) {
    syncWideBookGhostMemory(wideBook, ghostMemory, nowMs, ghostWindowSec);
  }

  const ghostWindowMs = Math.max(10, ghostWindowSec) * 1000;
  const deltaCutoff = nowMs - WIDE_BOOK_DELTA_WINDOW_MS;

  // Include a slight overscan buffer (10% above/below) for smooth edge panning, plus a wider
  // canonical band (±1.5% of mid or 2.5x visible span) so wallThreshold & DOM scale stay rock-solid
  // when dragging the price axis instead of popping walls in/out or snapping bar widths.
  const pad = span * 0.1;
  const lo = Math.max(0, minP - pad);
  const hi = maxP + pad;
  const canonicalHalf = Math.max(
    span * 1.25,
    (wideBook.midpoint > 0 ? wideBook.midpoint : viewMid) * 0.015,
  );
  const canonLo = Math.max(0, viewMid - canonicalHalf);
  const canonHi = viewMid + canonicalHalf;

  interface BucketAccum {
    qty: number;
    ghostPeakQty: number;
    recentDeltaQty: number;
    dominantQty: number;
    dominantFirstSeenMs: number;
    members: Array<{ qty: number; firstSeenMs: number }>;
  }

  const bidBuckets = new Map<number, BucketAccum>();
  const askBuckets = new Map<number, BucketAccum>();
  const canonicalBidQtys = new Map<number, number>();
  const canonicalAskQtys = new Map<number, number>();

  const accumulateSide = (
    levels: ReadonlyArray<{ price: number; quantity: number }>,
    side: LiquidityRadarSide,
    targetBuckets: Map<number, BucketAccum>,
    targetCanonical: Map<number, number>,
  ) => {
    for (let i = 0; i < levels.length; i++) {
      const lv = levels[i];
      if (!Number.isFinite(lv.price) || lv.price <= 0 || !Number.isFinite(lv.quantity) || lv.quantity <= 0) {
        continue;
      }
      const inCanon = lv.price >= canonLo && lv.price <= canonHi;
      const inVisible = lv.price >= lo && lv.price <= hi;
      if (!inCanon && !inVisible) continue;

      const bIdx =
        side === 'BID'
          ? Math.floor(lv.price / bucketStep + 1e-9)
          : Math.ceil(lv.price / bucketStep - 1e-9);

      if (inCanon) {
        targetCanonical.set(bIdx, (targetCanonical.get(bIdx) ?? 0) + lv.quantity);
      }
      if (!inVisible) continue;

      let levelPeakQty = lv.quantity;
      let levelFirstSeenMs = nowMs;
      let levelRecentDelta = 0;
      if (ghostMemory) {
        const mem = ghostMemory.get(makeRawWideMemKey(side, lv.price));
        if (mem) {
          levelPeakQty =
            nowMs - mem.peakTs <= ghostWindowMs ? Math.max(lv.quantity, mem.peakQty) : lv.quantity;
          levelFirstSeenMs = mem.firstSeenMs;
          for (let k = 0; k < mem.deltaSamples.length; k++) {
            if (mem.deltaSamples[k].ts >= deltaCutoff) {
              levelRecentDelta += mem.deltaSamples[k].delta;
            }
          }
        }
      }

      const acc = targetBuckets.get(bIdx);
      if (!acc) {
        targetBuckets.set(bIdx, {
          qty: lv.quantity,
          ghostPeakQty: levelPeakQty,
          recentDeltaQty: levelRecentDelta,
          dominantQty: lv.quantity,
          dominantFirstSeenMs: levelFirstSeenMs,
          members: [{ qty: lv.quantity, firstSeenMs: levelFirstSeenMs }],
        });
      } else {
        acc.qty += lv.quantity;
        acc.ghostPeakQty += levelPeakQty;
        acc.recentDeltaQty += levelRecentDelta;
        acc.members.push({ qty: lv.quantity, firstSeenMs: levelFirstSeenMs });
        if (
          lv.quantity > acc.dominantQty ||
          (lv.quantity === acc.dominantQty && levelFirstSeenMs < acc.dominantFirstSeenMs)
        ) {
          acc.dominantQty = lv.quantity;
          acc.dominantFirstSeenMs = levelFirstSeenMs;
        }
      }
    }
  };

  accumulateSide(wideBook.bids, 'BID', bidBuckets, canonicalBidQtys);
  accumulateSide(wideBook.asks, 'ASK', askBuckets, canonicalAskQtys);

  const canonicalQtys: number[] = [];
  let canonicalMaxQty = 0;
  canonicalBidQtys.forEach((q) => {
    if (q > 0) {
      canonicalQtys.push(q);
      if (q > canonicalMaxQty) canonicalMaxQty = q;
    }
  });
  canonicalAskQtys.forEach((q) => {
    if (q > 0) {
      canonicalQtys.push(q);
      if (q > canonicalMaxQty) canonicalMaxQty = q;
    }
  });

  if (canonicalQtys.length === 0) {
    bidBuckets.forEach((acc) => {
      if (acc.qty > 0) canonicalQtys.push(acc.qty);
    });
    askBuckets.forEach((acc) => {
      if (acc.qty > 0) canonicalQtys.push(acc.qty);
    });
  }
  canonicalQtys.sort((a, b) => a - b);

  const medianQty = computeQuantile(canonicalQtys, 0.5);
  const upperQ = canonicalQtys.length < 16 ? 0.78 : canonicalQtys.length < 35 ? 0.84 : 0.88;
  const upperTailQty = computeQuantile(canonicalQtys, upperQ);
  const { p95Scale } = getSensitivityParams(sensitivity);
  // Coarse wide-range buckets already aggregate dozens of orders per bucket; calibrate
  // cleanly so outer macro walls (>2.5% from mid) don't disappear when inner buckets coarsen on zoom-out.
  const wideMedianMult =
    sensitivity === 'conservative' ? 2.1 : sensitivity === 'aggressive' ? 1.2 : 1.55;
  const wallThreshold = Math.max(medianQty * wideMedianMult, upperTailQty * p95Scale);
  // Secondary macro floor allows distinct outer-wing peaks (e.g. $49,000 / $48,000) to fill
  // unused rail slots after all primary walls are selected, never hiding visible structure on zoom-out.
  const secondaryMacroFloor = Math.max(medianQty * 1.25, wallThreshold * 0.62);

  const domLevels: LiquidityRadarDomLevel[] = [];
  const bidPrimaryRails: LiquidityRadarWhaleRail[] = [];
  const askPrimaryRails: LiquidityRadarWhaleRail[] = [];
  const bidSecondaryRails: LiquidityRadarWhaleRail[] = [];
  const askSecondaryRails: LiquidityRadarWhaleRail[] = [];
  let maxDomQty = 0;

  const processSide = (buckets: Map<number, BucketAccum>, side: LiquidityRadarSide) => {
    buckets.forEach((acc, bIdx) => {
      const price = dequantizeTickIdxToPrice(Math.max(1, bIdx), bucketStep);
      const qty = acc.qty;
      const ghostPeakQty = Math.max(qty, acc.ghostPeakQty);
      const recentDeltaQty = acc.recentDeltaQty;

      // Anchor wall age to the oldest significant contributing raw level (>=30% of bucket)
      // or the dominant raw level, so zooming across bucketSteps preserves true continuous wall age
      let firstSeenMs = acc.dominantFirstSeenMs;
      const sigFloor = qty * 0.3;
      for (let m = 0; m < acc.members.length; m++) {
        const mem = acc.members[m];
        if (mem.qty >= sigFloor && mem.firstSeenMs < firstSeenMs) {
          firstSeenMs = mem.firstSeenMs;
        }
      }
      const ageMs = Math.max(0, nowMs - firstSeenMs);

      const isWall = wallThreshold > 0 && qty >= wallThreshold;
      const isSecondaryPeak = !isWall && secondaryMacroFloor > 0 && qty >= secondaryMacroFloor;
      const maxAtLv = Math.max(qty, ghostPeakQty);
      if (maxAtLv > maxDomQty) maxDomQty = maxAtLv;

      domLevels.push({
        tickIdx: bIdx,
        price,
        side,
        currentQty: qty,
        ghostPeakQty,
        recentDeltaQty,
        isWall,
        isIceberg: false,
        hasSpoofGhost: false,
        pulledQty: 0,
        pulledPct: 0,
        ageMs,
      });

      if ((isWall || isSecondaryPeak) && price >= railMinP && price <= railMaxP) {
        const intensity01 =
          wallThreshold > 0 ? Math.min(1, Math.max(0.28, qty / (wallThreshold * 2.5))) : 0.5;
        const isStacking = recentDeltaQty >= Math.max(qty * 0.03, wallThreshold * 0.04);
        const rail: LiquidityRadarWhaleRail = {
          tickIdx: bIdx,
          price,
          side,
          qty,
          peakQty: ghostPeakQty,
          firstSeenMs,
          ageMs,
          ageLabel: formatRadarAge(ageMs),
          status: isStacking ? 'STACKING' : 'STEADY',
          absorbedQty: 0,
          intensity01,
          recentDeltaQty,
        };
        if (isWall) {
          if (side === 'BID') bidPrimaryRails.push(rail);
          else askPrimaryRails.push(rail);
        } else {
          if (side === 'BID') bidSecondaryRails.push(rail);
          else askSecondaryRails.push(rail);
        }
      }
    });
  };

  processSide(bidBuckets, 'BID');
  processSide(askBuckets, 'ASK');

  domLevels.sort((a, b) => b.price - a.price);
  bidPrimaryRails.sort((a, b) => b.qty - a.qty);
  askPrimaryRails.sort((a, b) => b.qty - a.qty);
  bidSecondaryRails.sort((a, b) => b.qty - a.qty);
  askSecondaryRails.sort((a, b) => b.qty - a.qty);

  // Spatial Non-Maximum Suppression (NMS): prevents 4 adjacent near-price buckets crammed inside
  // 20px from stealing every rail slot and starving distant macro walls (e.g. $49,000 / $48,000)
  // during zoom-out, while keeping EVERY selected wall spaced cleanly so its pill stays visible.
  const railCap = Math.max(1, Math.min(10, Math.round(maxRailsPerSide)));
  const safeHeightPx = Math.max(80, plotHeightPx);
  const pxPerPrice = safeHeightPx / span;
  const minPeakGapPx = Math.max(16, Math.min(20, Math.floor(safeHeightPx / Math.max(12, railCap * 3.2))));

  const selectSpacedRails = (
    primary: LiquidityRadarWhaleRail[],
    secondary: LiquidityRadarWhaleRail[],
  ): LiquidityRadarWhaleRail[] => {
    const selected: LiquidityRadarWhaleRail[] = [];
    const chosenTicks = new Set<number>();

    const isSpacedFrom = (price: number, minPx: number): boolean => {
      const yCand = priceToY ? priceToY(price) : null;
      for (let i = 0; i < selected.length; i++) {
        if (yCand != null && priceToY) {
          const ySel = priceToY(selected[i].price);
          if (ySel != null && Number.isFinite(ySel)) {
            if (Math.abs(ySel - yCand) < minPx) return false;
            continue;
          }
        }
        if (Math.abs(selected[i].price - price) * pxPerPrice < minPx) {
          return false;
        }
      }
      return true;
    };

    // Pass 1: Spaced primary walls across ALL price zones (largest first, >= minPeakGapPx apart)
    for (let i = 0; i < primary.length && selected.length < railCap; i++) {
      const cand = primary[i];
      if (isSpacedFrom(cand.price, minPeakGapPx)) {
        selected.push(cand);
        chosenTicks.add(cand.tickIdx);
      }
    }

    // Pass 2: Distinct macro peaks (>= minPeakGapPx apart) fill remaining open rail slots
    for (let i = 0; i < secondary.length && selected.length < railCap; i++) {
      const cand = secondary[i];
      if (isSpacedFrom(cand.price, minPeakGapPx)) {
        selected.push(cand);
        chosenTicks.add(cand.tickIdx);
      }
    }

    // Pass 3: If slots are still open (e.g. tight zoom where all walls sit near price), allow
    // closer primary walls (>= 10px) so remaining genuine walls still surface with staggered pills
    const relaxedGapPx = Math.max(10, Math.round(minPeakGapPx * 0.55));
    for (let i = 0; i < primary.length && selected.length < railCap; i++) {
      const cand = primary[i];
      if (chosenTicks.has(cand.tickIdx)) continue;
      if (isSpacedFrom(cand.price, relaxedGapPx)) {
        selected.push(cand);
        chosenTicks.add(cand.tickIdx);
      }
    }

    return selected;
  };

  const selectedAsks = selectSpacedRails(askPrimaryRails, askSecondaryRails);
  const selectedBids = selectSpacedRails(bidPrimaryRails, bidSecondaryRails);
  const whaleRails = [...selectedAsks, ...selectedBids].sort((a, b) => b.price - a.price);
  const scaleRefQty = Math.max(maxDomQty, canonicalMaxQty * 0.75);

  return {
    bucketStep,
    nativeStep,
    venues: wideBook.venues,
    venueCount: wideBook.venueCount,
    domLevels,
    whaleRails,
    maxDomQty,
    scaleRefQty,
    wallThreshold,
  };
}
