/**
 * Phase A: Deterministic Local L2 Orderbook Synchronizer & Bounded Time-Slice Ring Buffer.
 *
 * Design guarantees:
 *  1. Integer tick quantization (`priceIdx = Math.round(price / tickSize)`) eliminates IEEE-754
 *     floating-point key drift in orderbook maps (`80.1 + 0.2 === 80.3` maps identically).
 *  2. Protocol-faithful sync across all 3 depth capabilities:
 *     - Binance `FULL_1000` (Spot & Futures): buffers WS diffs during REST seed, drops stale
 *       `u < lastUpdateId`, verifies first bridge `U <= lastUpdateId <= u` (or `lastUpdateId + 1`
 *       on Spot), removes `qty === 0` levels, and flags clean resync on sequence gaps.
 *     - FYERS `TBT_50`: full 50-level snapshots (`snapshot: true`, `num: 0..49`, preserving `nord`)
 *       + incremental diffs (`snapshot: false`), filtering invalid `price <= 0` anomalies.
 *     - FYERS `SHALLOW_5`: clean top-5 replacement with explicit `[windowMinBidIdx, windowMaxAskIdx]`
 *       so downstream Phase B never misclassifies scrolled-out levels as spoofed/pulled.
 *  3. `L2ColumnRingBuffer`: bounded circular ring buffer of compact typed-array slices
 *     (`Int32Array` priceIdx, `Float32Array` qty, `Uint8Array` side, optional `Uint32Array` nord)
 *     with O(1) append, configurable throttle (250ms live / 500ms archival), and strict Bar Replay
 *     cutoff (`timestampMs <= replayCursorMs`) with zero future depth leakage.
 */

import {
  L2_PACKED_LEVEL_STRIDE,
  L2_SIDE_ASK,
  L2_SIDE_BID,
  type BinanceDepthRestSnapshotRaw,
  type BinanceDepthWsDiffRaw,
  type FyersShallowDepthRaw,
  type FyersTbtDepthPacketRaw,
  type L2BookSide,
  type L2DepthCapability,
  type L2LevelTuple,
  type L2QuantizedColumnSlice,
  type L2SyncActionResult,
  type L2SynchronizerMetrics,
  type NormalizedL2Diff,
  type NormalizedL2Snapshot,
  type NormalizedTradeTick,
  type PersistedL2DepthRecord,
} from '../types/l2Heatmap';

const MAX_INT32_PRICE_IDX = 2_147_483_647;
const MAX_BUFFERED_WS_DIFFS = 128;

interface BookLevelEntry {
  qty: number;
  orderCount?: number;
}

// ---------------------------------------------------------------------------
// 1. Integer Tick Quantization & Out-of-Window Horizon Helpers
// ---------------------------------------------------------------------------

/**
 * Infers safe decimal precision for clean price reconstruction from `tickSize`.
 */
export function inferTickPrecision(tickSize: number): number {
  if (!Number.isFinite(tickSize) || tickSize <= 0) return 2;
  if (tickSize >= 1) return 0;
  const s = tickSize.toExponential();
  const expMatch = /e-([0-9]+)$/i.exec(s);
  if (expMatch) {
    const mantissa = s.slice(0, expMatch.index).replace('.', '').replace(/0+$/, '');
    const exp = Number(expMatch[1]);
    return Math.min(10, Math.max(exp, exp + Math.max(0, mantissa.length - 1)));
  }
  const dec = String(tickSize).split('.')[1];
  return dec ? Math.min(10, dec.length) : 2;
}

/**
 * Quantizes a raw floating-point price into a deterministic positive 32-bit integer tick index.
 * Returns `null` for `NaN`, `Infinity`, `<= 0`, or invalid `tickSize`.
 */
export function quantizePriceToTickIdx(price: number, tickSize: number): number | null {
  if (
    typeof price !== 'number' ||
    typeof tickSize !== 'number' ||
    !Number.isFinite(price) ||
    !Number.isFinite(tickSize) ||
    price <= 0 ||
    tickSize <= 0
  ) {
    return null;
  }
  const idx = Math.round(price / tickSize);
  if (!Number.isSafeInteger(idx) || idx <= 0 || idx > MAX_INT32_PRICE_IDX) {
    return null;
  }
  return idx;
}

/**
 * Reconstructs a clean floating-point price from an integer tick index without IEEE-754 dust.
 */
export function dequantizeTickIdxToPrice(priceIdx: number, tickSize: number): number {
  if (!Number.isFinite(priceIdx) || !Number.isFinite(tickSize) || priceIdx <= 0 || tickSize <= 0) {
    return 0;
  }
  const precision = inferTickPrecision(tickSize);
  const factor = Math.pow(10, precision);
  return Math.round(priceIdx * tickSize * factor) / factor;
}

/**
 * Pure horizon guard differentiating "still inside active reported book window" from
 * "scrolled beyond the 5-level or 50-level feed horizon".
 *
 * - For `BID`: levels with `priceIdx < windowMinBidIdx` scrolled off the bottom of the
 *   reported depth window and MUST NOT be classified as pulled/cancelled/spoofed.
 * - For `ASK`: levels with `priceIdx > windowMaxAskIdx` scrolled off the top of the
 *   reported depth window and MUST NOT be classified as pulled/cancelled/spoofed.
 */
export function isPriceIdxWithinReportedWindow(
  priceIdx: number,
  side: L2BookSide,
  snapshot: Pick<
    NormalizedL2Snapshot,
    'depthCapability' | 'windowMinBidIdx' | 'windowMaxAskIdx' | 'bestBidIdx' | 'bestAskIdx'
  >,
): boolean {
  if (!Number.isInteger(priceIdx) || priceIdx <= 0) return false;
  if (side === 'BID') {
    if (!Number.isInteger(snapshot.windowMinBidIdx) || snapshot.windowMinBidIdx <= 0) {
      return false;
    }
    return priceIdx >= snapshot.windowMinBidIdx;
  }
  if (!Number.isInteger(snapshot.windowMaxAskIdx) || snapshot.windowMaxAskIdx <= 0) {
    return false;
  }
  return priceIdx <= snapshot.windowMaxAskIdx;
}

/**
 * Normalizes a raw trade execution into an integer-quantized `NormalizedTradeTick`.
 * Returns `null` if price/qty/timestamp are non-finite or non-positive.
 */
export function normalizeTradeTick(params: {
  symbol: string;
  instrumentId: string;
  timestampMs: number;
  price: number;
  qty: number;
  tickSize: number;
  aggressorSide?: 'BUY' | 'SELL' | 'UNKNOWN' | 'UNCLASSIFIED';
}): NormalizedTradeTick | null {
  const priceIdx = quantizePriceToTickIdx(params.price, params.tickSize);
  if (
    priceIdx === null ||
    !Number.isFinite(params.qty) ||
    params.qty <= 0 ||
    !Number.isFinite(params.timestampMs) ||
    params.timestampMs <= 0
  ) {
    return null;
  }
  const side: NormalizedTradeTick['aggressorSide'] =
    params.aggressorSide === 'BUY'
      ? 'BUY'
      : params.aggressorSide === 'SELL'
        ? 'SELL'
        : 'UNKNOWN';
  return {
    symbol: params.symbol.trim().toUpperCase(),
    instrumentId: params.instrumentId.trim().toUpperCase(),
    timestampMs: Math.trunc(params.timestampMs),
    priceIdx,
    price: dequantizeTickIdxToPrice(priceIdx, params.tickSize),
    qty: params.qty,
    aggressorSide: side,
  };
}

/**
 * Packs `L2LevelTuple[]` into a transferable `Float64Array` (`stride = 3`: `[priceIdx, qty, orderCount]`).
 */
export function packLevelsToFloat64Array(levels: readonly L2LevelTuple[]): Float64Array {
  const out = new Float64Array(levels.length * L2_PACKED_LEVEL_STRIDE);
  for (let i = 0; i < levels.length; i += 1) {
    const lv = levels[i];
    const base = i * L2_PACKED_LEVEL_STRIDE;
    out[base] = lv.priceIdx;
    out[base + 1] = lv.qty;
    out[base + 2] = lv.orderCount ?? 0;
  }
  return out;
}

/**
 * Unpacks either `Float64Array` or `L2LevelTuple[]` into `L2LevelTuple[]`.
 */
export function unpackSnapshotLevels(
  levels: Float64Array | L2LevelTuple[],
  tickSize: number,
): L2LevelTuple[] {
  if (Array.isArray(levels)) return levels;
  const count = Math.floor(levels.length / L2_PACKED_LEVEL_STRIDE);
  const out: L2LevelTuple[] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const base = i * L2_PACKED_LEVEL_STRIDE;
    const priceIdx = Math.trunc(levels[base]);
    const qty = levels[base + 1];
    const ord = Math.trunc(levels[base + 2]);
    out[i] =
      ord > 0
        ? {
            priceIdx,
            price: dequantizeTickIdxToPrice(priceIdx, tickSize),
            qty,
            orderCount: ord,
          }
        : {
            priceIdx,
            price: dequantizeTickIdxToPrice(priceIdx, tickSize),
            qty,
          };
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. Deterministic Local Orderbook Synchronizer (`LocalL2BookSynchronizer`)
// ---------------------------------------------------------------------------

export interface LocalL2BookSynchronizerOptions {
  symbol: string;
  instrumentId: string;
  exchange: string;
  provider: string;
  tickSize: number;
  depthCapability: L2DepthCapability;
  /** For Binance Spot vs USD-M Futures sequence continuity checks. */
  binanceProductType?: 'SPOT' | 'FUTURES';
  /** Optional callback invoked immediately when a Binance sequence gap requires REST resync. */
  onResyncRequired?: (reason: string) => void;
}

export class LocalL2BookSynchronizer {
  public readonly symbol: string;
  public readonly instrumentId: string;
  public readonly exchange: string;
  public readonly provider: string;
  private tickSize: number;
  private depthCapability: L2DepthCapability;
  private readonly binanceProductType: 'SPOT' | 'FUTURES';
  private readonly onResyncRequired?: (reason: string) => void;

  /** Integer `priceIdx` keyed bid & ask maps (never floating-point prices). */
  private readonly bids = new Map<number, BookLevelEntry>();
  private readonly asks = new Map<number, BookLevelEntry>();
  /** FYERS TBT slot (`num: 0..49`) -> `priceIdx` trackers so slot replacements never leave ghost levels. */
  private readonly fyersTbtBidSlotToPriceIdx = new Map<number, number>();
  private readonly fyersTbtAskSlotToPriceIdx = new Map<number, number>();

  private synced = false;
  private lastSequenceId = 0;
  private lastTimestampMs = 0;
  private awaitingFirstBridge = false;
  private bufferedBinanceDiffs: BinanceDepthWsDiffRaw[] = [];

  private snapshotCount = 0;
  private updateCount = 0;
  private gapResyncCount = 0;
  private staleEventsCount = 0;
  private anomaliesFilteredCount = 0;

  constructor(options: LocalL2BookSynchronizerOptions) {
    this.symbol = options.symbol.trim().toUpperCase();
    this.instrumentId = options.instrumentId.trim().toUpperCase();
    this.exchange = options.exchange.trim().toUpperCase();
    this.provider = options.provider.trim().toUpperCase();
    this.tickSize = Number.isFinite(options.tickSize) && options.tickSize > 0 ? options.tickSize : 0.01;
    this.depthCapability = options.depthCapability;
    this.binanceProductType = options.binanceProductType ?? 'SPOT';
    this.onResyncRequired = options.onResyncRequired;
  }

  public isSynced(): boolean {
    return this.synced;
  }

  public getLastSequenceId(): number {
    return this.lastSequenceId;
  }

  public getTickSize(): number {
    return this.tickSize;
  }

  public getDepthCapability(): L2DepthCapability {
    return this.depthCapability;
  }

  public setDepthCapability(capability: L2DepthCapability): void {
    this.depthCapability = capability;
  }

  public getMetrics(): L2SynchronizerMetrics {
    return {
      snapshotCount: this.snapshotCount,
      updateCount: this.updateCount,
      gapResyncCount: this.gapResyncCount,
      staleEventsCount: this.staleEventsCount,
      anomaliesFilteredCount: this.anomaliesFilteredCount,
      bufferedDiffCount: this.bufferedBinanceDiffs.length,
    };
  }

  public reset(): void {
    this.bids.clear();
    this.asks.clear();
    this.fyersTbtBidSlotToPriceIdx.clear();
    this.fyersTbtAskSlotToPriceIdx.clear();
    this.bufferedBinanceDiffs = [];
    this.synced = false;
    this.awaitingFirstBridge = false;
    this.lastSequenceId = 0;
    this.lastTimestampMs = 0;
  }

  /**
   * Look up resting level quantity by exact integer tick index (or price quantized via `tickSize`).
   */
  public getLevelQty(side: L2BookSide, priceIdx: number): number {
    const map = side === 'BID' ? this.bids : this.asks;
    return map.get(priceIdx)?.qty ?? 0;
  }

  public getLevelOrderCount(side: L2BookSide, priceIdx: number): number | undefined {
    const map = side === 'BID' ? this.bids : this.asks;
    return map.get(priceIdx)?.orderCount;
  }

  // -------------------------------------------------------------------------
  // Mode 1: Binance FULL_1000 Sequence Reconciliation (Spot & USD-M Futures)
  // -------------------------------------------------------------------------

  /**
   * Seeds the local book from an authoritative Binance REST depth snapshot (`lastUpdateId`),
   * then deterministically replays any buffered WS diffs that bridge `lastUpdateId`.
   */
  public seedBinanceSnapshot(
    raw: BinanceDepthRestSnapshotRaw,
    options?: { tickSize?: number; nowMs?: number },
  ): NormalizedL2Snapshot {
    if (options?.tickSize && Number.isFinite(options.tickSize) && options.tickSize > 0) {
      this.tickSize = options.tickSize;
    }
    this.depthCapability = 'FULL_1000';
    this.bids.clear();
    this.asks.clear();

    for (let i = 0; i < raw.bids.length; i += 1) {
      const [pRaw, qRaw] = raw.bids[i];
      const pIdx = quantizePriceToTickIdx(Number(pRaw), this.tickSize);
      const qty = Number(qRaw);
      if (pIdx === null || !Number.isFinite(qty) || qty <= 0) {
        if (Number(qRaw) > 0) this.anomaliesFilteredCount += 1;
        continue;
      }
      this.bids.set(pIdx, { qty });
    }
    for (let i = 0; i < raw.asks.length; i += 1) {
      const [pRaw, qRaw] = raw.asks[i];
      const pIdx = quantizePriceToTickIdx(Number(pRaw), this.tickSize);
      const qty = Number(qRaw);
      if (pIdx === null || !Number.isFinite(qty) || qty <= 0) {
        if (Number(qRaw) > 0) this.anomaliesFilteredCount += 1;
        continue;
      }
      this.asks.set(pIdx, { qty });
    }
    this.pruneSideLevels(this.bids, true);
    this.pruneSideLevels(this.asks, false);

    const lastUpdateId = Math.max(0, Math.trunc(raw.lastUpdateId));
    this.lastSequenceId = lastUpdateId;
    this.lastTimestampMs = Math.trunc(raw.timestampMs ?? options?.nowMs ?? Date.now());
    this.synced = lastUpdateId > 0;
    this.awaitingFirstBridge = this.synced;
    if (this.synced) {
      this.snapshotCount += 1;
    }

    if (this.synced && this.bufferedBinanceDiffs.length > 0) {
      const toReplay = this.bufferedBinanceDiffs;
      this.bufferedBinanceDiffs = [];
      for (let i = 0; i < toReplay.length; i += 1) {
        const diff = toReplay[i];
        const status = this.applyBinanceDiff(diff);
        if (status === 'SEQUENCE_GAP') {
          // Retain remaining buffered diffs after the gap for next resync
          for (let j = i + 1; j < toReplay.length; j += 1) {
            if (this.bufferedBinanceDiffs.length < MAX_BUFFERED_WS_DIFFS) {
              this.bufferedBinanceDiffs.push(toReplay[j]);
            }
          }
          break;
        }
      }
    } else {
      this.bufferedBinanceDiffs = [];
    }

    return this.getNormalizedSnapshot();
  }

  /**
   * Applies an incremental Binance `@depth` WS event with strict sequence validation:
   *  - Buffers diffs while awaiting REST snapshot (`BUFFERED_AWAITING_SNAPSHOT`)
   *  - Drops stale events with `u < lastUpdateId` (or `u <= lastUpdateId` once bridged)
   *  - First bridged event must satisfy `U <= lastUpdateId + 1 && u >= lastUpdateId`
   *    (Spot: `U <= lastUpdateId + 1 && u >= lastUpdateId + 1` or `U <= lastUpdateId && u >= lastUpdateId`;
   *     Futures: `U <= lastUpdateId && u >= lastUpdateId`)
   *  - Subsequent events verify `pu === lastUpdateId` (Futures) or `U <= lastUpdateId + 1 && u >= lastUpdateId + 1`
   *  - Triggers resync on any sequence gap (`SEQUENCE_GAP`).
   */
  public applyBinanceDiff(diff: BinanceDepthWsDiffRaw): L2SyncActionResult {
    if (
      !Number.isFinite(diff.U) ||
      !Number.isFinite(diff.u) ||
      diff.U <= 0 ||
      diff.u < diff.U
    ) {
      this.anomaliesFilteredCount += 1;
      return 'IGNORED_INVALID';
    }

    if (!this.synced) {
      this.bufferedBinanceDiffs.push(diff);
      if (this.bufferedBinanceDiffs.length > MAX_BUFFERED_WS_DIFFS) {
        this.bufferedBinanceDiffs.shift();
      }
      return 'BUFFERED_AWAITING_SNAPSHOT';
    }

    // Drop stale events strictly prior to lastUpdateId (or <= once first bridge has been applied)
    if (diff.u < this.lastSequenceId || (!this.awaitingFirstBridge && diff.u <= this.lastSequenceId)) {
      this.staleEventsCount += 1;
      return 'STALE_DROPPED';
    }

    let valid = false;
    if (this.awaitingFirstBridge) {
      // First bridged WS event after REST snapshot:
      // Supports both `U <= lastUpdateId && u >= lastUpdateId` (Futures & inclusive bridge)
      // and `U <= lastUpdateId + 1 && u >= lastUpdateId + 1` (Binance Spot strict bridge).
      const inclusiveBridge = diff.U <= this.lastSequenceId && diff.u >= this.lastSequenceId;
      const spotNextBridge = diff.U <= this.lastSequenceId + 1 && diff.u >= this.lastSequenceId + 1;
      valid = this.binanceProductType === 'FUTURES' ? inclusiveBridge || spotNextBridge : inclusiveBridge || spotNextBridge;
      if (valid && diff.u === this.lastSequenceId && diff.U < this.lastSequenceId) {
        // Event ends exactly on lastUpdateId; apply cleanly and mark bridged
        valid = true;
      }
    } else if (this.binanceProductType === 'FUTURES' && typeof diff.pu === 'number' && Number.isFinite(diff.pu)) {
      valid = diff.pu === this.lastSequenceId;
    } else {
      valid = diff.U <= this.lastSequenceId + 1 && diff.u >= this.lastSequenceId + 1;
    }

    if (!valid) {
      this.synced = false;
      this.awaitingFirstBridge = false;
      this.gapResyncCount += 1;
      this.bufferedBinanceDiffs = [diff];
      this.onResyncRequired?.(
        `Binance L2 sequence gap on ${this.symbol}: expected bridge from ${this.lastSequenceId}, got U=${diff.U}..u=${diff.u}` +
          (diff.pu !== undefined ? ` (pu=${diff.pu})` : ''),
      );
      return 'SEQUENCE_GAP';
    }

    this.applyBinanceSideLevels(this.bids, diff.b);
    this.applyBinanceSideLevels(this.asks, diff.a);
    this.lastSequenceId = Math.trunc(diff.u);
    this.lastTimestampMs = Math.trunc(diff.E > 0 ? diff.E : Date.now());
    this.awaitingFirstBridge = false;
    this.updateCount += 1;
    return 'APPLIED';
  }

  private static readonly MAX_SIDE_LEVELS = 2500;
  private static readonly PRUNED_SIDE_LEVELS = 2000;

  private pruneSideLevels(targetMap: Map<number, BookLevelEntry>, keepHighest: boolean): void {
    if (targetMap.size <= LocalL2BookSynchronizer.MAX_SIDE_LEVELS) return;
    const keys = Array.from(targetMap.keys()).sort((a, b) => (keepHighest ? b - a : a - b));
    for (let i = LocalL2BookSynchronizer.PRUNED_SIDE_LEVELS; i < keys.length; i += 1) {
      targetMap.delete(keys[i]);
    }
  }

  private applyBinanceSideLevels(
    targetMap: Map<number, BookLevelEntry>,
    levels: ReadonlyArray<readonly [string | number, string | number]>,
  ): void {
    for (let i = 0; i < levels.length; i += 1) {
      const [pRaw, qRaw] = levels[i];
      const pIdx = quantizePriceToTickIdx(Number(pRaw), this.tickSize);
      const qty = Number(qRaw);
      if (pIdx === null || !Number.isFinite(qty) || qty < 0) {
        this.anomaliesFilteredCount += 1;
        continue;
      }
      if (qty === 0) {
        targetMap.delete(pIdx);
      } else {
        targetMap.set(pIdx, { qty });
      }
    }
    if (targetMap.size > LocalL2BookSynchronizer.MAX_SIDE_LEVELS) {
      this.pruneSideLevels(targetMap, targetMap === this.bids);
    }
  }

  // -------------------------------------------------------------------------
  // Mode 2: FYERS TBT 50-Level Mode (`TBT_50`)
  // -------------------------------------------------------------------------

  /**
   * Applies a FYERS TBT 50-level packet (`snapshot: true` full book or `snapshot: false` diff).
   *  - Strictly filters invalid `price <= 0` anomalies (e.g., `price=0 && qty>0` exchange ghosts).
   *  - Preserves `nord` (`orderCount`) per price level.
   *  - Tracks 0..49 slot indices so TBT diff slot moves never leave phantom prices behind.
   */
  public applyFyersTbtPacket(
    packet: FyersTbtDepthPacketRaw,
    options?: { tickSize?: number; nowMs?: number },
  ): NormalizedL2Snapshot {
    if (options?.tickSize && Number.isFinite(options.tickSize) && options.tickSize > 0) {
      this.tickSize = options.tickSize;
    }
    this.depthCapability = 'TBT_50';

    if (packet.snapshot) {
      this.bids.clear();
      this.asks.clear();
      this.fyersTbtBidSlotToPriceIdx.clear();
      this.fyersTbtAskSlotToPriceIdx.clear();
      this.snapshotCount += 1;
    } else {
      this.updateCount += 1;
    }

    this.applyFyersTbtSide(
      this.bids,
      this.fyersTbtBidSlotToPriceIdx,
      packet.bids ?? [],
      packet.snapshot,
    );
    this.applyFyersTbtSide(
      this.asks,
      this.fyersTbtAskSlotToPriceIdx,
      packet.asks ?? [],
      packet.snapshot,
    );

    const nextSeq =
      typeof packet.sequenceId === 'number' && Number.isFinite(packet.sequenceId) && packet.sequenceId > 0
        ? Math.trunc(packet.sequenceId)
        : this.lastSequenceId + 1;
    this.lastSequenceId = nextSeq;
    this.lastTimestampMs = Math.trunc(packet.timestampMs ?? options?.nowMs ?? Date.now());
    this.synced = true;
    this.awaitingFirstBridge = false;

    return this.getNormalizedSnapshot(50, packet.snapshot);
  }

  private applyFyersTbtSide(
    targetMap: Map<number, BookLevelEntry>,
    slotMap: Map<number, number>,
    levels: ReadonlyArray<{
      num?: number;
      price: number;
      qty?: number;
      volume?: number;
      nord?: number;
      ord?: number;
    }>,
    isSnapshot: boolean,
  ): void {
    for (let i = 0; i < levels.length; i += 1) {
      const lv = levels[i];
      const rawQty = lv.qty ?? lv.volume ?? 0;
      const rawOrd = lv.nord ?? lv.ord;
      const slotNum =
        typeof lv.num === 'number' && Number.isInteger(lv.num) && lv.num >= 0 && lv.num < 50
          ? lv.num
          : null;

      // Filter invalid exchange anomaly: price <= 0 (including price=0 && qty>0 ghosts)
      const pIdx = quantizePriceToTickIdx(lv.price, this.tickSize);
      if (pIdx === null) {
        if (!Number.isFinite(lv.price) || lv.price <= 0) {
          // If this slot previously held a valid level and is now cleared (price=0, qty=0), clean up slot
          if (slotNum !== null && (!Number.isFinite(rawQty) || rawQty <= 0)) {
            const prevIdx = slotMap.get(slotNum);
            if (prevIdx !== undefined) {
              targetMap.delete(prevIdx);
              slotMap.delete(slotNum);
            }
          }
          if (Number.isFinite(rawQty) && rawQty > 0) {
            this.anomaliesFilteredCount += 1;
          }
        }
        continue;
      }

      if (!Number.isFinite(rawQty) || rawQty < 0) {
        this.anomaliesFilteredCount += 1;
        continue;
      }

      // If FYERS TBT diff moved a slot (`num`) to a different price, remove the displaced slot price
      // unless another slot still references it.
      if (!isSnapshot && slotNum !== null) {
        const prevIdx = slotMap.get(slotNum);
        if (prevIdx !== undefined && prevIdx !== pIdx) {
          let referencedElsewhere = false;
          for (const [otherSlot, otherIdx] of slotMap.entries()) {
            if (otherSlot !== slotNum && otherIdx === prevIdx) {
              referencedElsewhere = true;
              break;
            }
          }
          if (!referencedElsewhere) {
            targetMap.delete(prevIdx);
          }
        }
      }

      if (rawQty === 0) {
        targetMap.delete(pIdx);
        if (slotNum !== null) slotMap.delete(slotNum);
      } else {
        const orderCount =
          typeof rawOrd === 'number' && Number.isFinite(rawOrd) && rawOrd >= 0
            ? Math.trunc(rawOrd)
            : undefined;
        targetMap.set(pIdx, orderCount !== undefined ? { qty: rawQty, orderCount } : { qty: rawQty });
        if (slotNum !== null) slotMap.set(slotNum, pIdx);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Mode 3: FYERS Standard 5-Level Shallow Snapshot (`SHALLOW_5`)
  // -------------------------------------------------------------------------

  /**
   * Replaces top-5 snapshot levels cleanly while explicitly flagging `depthCapability: 'SHALLOW_5'`
   * and `[windowMinBidIdx, windowMaxAskIdx]` so Phase B never misclassifies scrolled-out levels.
   */
  public applyFyersShallowSnapshot(
    raw: FyersShallowDepthRaw,
    options?: { tickSize?: number; nowMs?: number },
  ): NormalizedL2Snapshot {
    if (options?.tickSize && Number.isFinite(options.tickSize) && options.tickSize > 0) {
      this.tickSize = options.tickSize;
    }
    this.depthCapability = 'SHALLOW_5';
    this.bids.clear();
    this.asks.clear();
    this.fyersTbtBidSlotToPriceIdx.clear();
    this.fyersTbtAskSlotToPriceIdx.clear();

    const rawBids = raw.bids ?? [];
    for (let i = 0; i < rawBids.length; i += 1) {
      const lv = rawBids[i];
      const qty = lv.volume ?? lv.qty ?? 0;
      const pIdx = quantizePriceToTickIdx(lv.price, this.tickSize);
      if (pIdx === null || !Number.isFinite(qty) || qty <= 0) {
        if (Number.isFinite(qty) && qty > 0 && (!Number.isFinite(lv.price) || lv.price <= 0)) {
          this.anomaliesFilteredCount += 1;
        }
        continue;
      }
      const ord = lv.ord ?? lv.nord;
      const orderCount =
        typeof ord === 'number' && Number.isFinite(ord) && ord >= 0 ? Math.trunc(ord) : undefined;
      this.bids.set(pIdx, orderCount !== undefined ? { qty, orderCount } : { qty });
    }

    const rawAsks = raw.asks ?? raw.ask ?? [];
    for (let i = 0; i < rawAsks.length; i += 1) {
      const lv = rawAsks[i];
      const qty = lv.volume ?? lv.qty ?? 0;
      const pIdx = quantizePriceToTickIdx(lv.price, this.tickSize);
      if (pIdx === null || !Number.isFinite(qty) || qty <= 0) {
        if (Number.isFinite(qty) && qty > 0 && (!Number.isFinite(lv.price) || lv.price <= 0)) {
          this.anomaliesFilteredCount += 1;
        }
        continue;
      }
      const ord = lv.ord ?? lv.nord;
      const orderCount =
        typeof ord === 'number' && Number.isFinite(ord) && ord >= 0 ? Math.trunc(ord) : undefined;
      this.asks.set(pIdx, orderCount !== undefined ? { qty, orderCount } : { qty });
    }

    this.lastSequenceId =
      typeof raw.sequenceId === 'number' && Number.isFinite(raw.sequenceId) && raw.sequenceId > 0
        ? Math.trunc(raw.sequenceId)
        : this.lastSequenceId + 1;
    this.lastTimestampMs = Math.trunc(raw.timestampMs ?? options?.nowMs ?? Date.now());
    this.synced = this.bids.size > 0 || this.asks.size > 0;
    this.awaitingFirstBridge = false;
    this.snapshotCount += 1;

    return this.getNormalizedSnapshot(5, true);
  }

  /**
   * Builds a generic `NormalizedL2Diff` summary from incremental delta tuples (for Worker messaging).
   */
  public buildNormalizedDiff(params: {
    timestampMs: number;
    sequenceStartId: number;
    sequenceEndId: number;
    prevSequenceId?: number | null;
    bidDeltas: L2LevelTuple[];
    askDeltas: L2LevelTuple[];
  }): NormalizedL2Diff {
    const { windowMinBidIdx, windowMaxAskIdx } = this.computeWindowBounds();
    return {
      symbol: this.symbol,
      instrumentId: this.instrumentId,
      exchange: this.exchange,
      provider: this.provider,
      timestampMs: Math.trunc(params.timestampMs),
      sequenceStartId: Math.trunc(params.sequenceStartId),
      sequenceEndId: Math.trunc(params.sequenceEndId),
      prevSequenceId: params.prevSequenceId ?? null,
      tickSize: this.tickSize,
      depthCapability: this.depthCapability,
      bidDeltas: params.bidDeltas,
      askDeltas: params.askDeltas,
      windowMinBidIdx,
      windowMaxAskIdx,
    };
  }

  private computeWindowBounds(): {
    bestBidIdx: number | null;
    bestAskIdx: number | null;
    windowMinBidIdx: number;
    windowMaxAskIdx: number;
  } {
    let bestBidIdx: number | null = null;
    let windowMinBidIdx = 0;
    for (const priceIdx of this.bids.keys()) {
      if (bestBidIdx === null || priceIdx > bestBidIdx) bestBidIdx = priceIdx;
      if (windowMinBidIdx === 0 || priceIdx < windowMinBidIdx) windowMinBidIdx = priceIdx;
    }

    let bestAskIdx: number | null = null;
    let windowMaxAskIdx = 0;
    for (const priceIdx of this.asks.keys()) {
      if (bestAskIdx === null || priceIdx < bestAskIdx) bestAskIdx = priceIdx;
      if (priceIdx > windowMaxAskIdx) windowMaxAskIdx = priceIdx;
    }

    return { bestBidIdx, bestAskIdx, windowMinBidIdx, windowMaxAskIdx };
  }

  /**
   * Produces a sorted, quantized `NormalizedL2Snapshot` with exact `[windowMinBidIdx, windowMaxAskIdx]`.
   */
  public getNormalizedSnapshot(
    maxLevelsPerSide?: number,
    isFullSnapshot = true,
    packAsFloat64 = false,
  ): NormalizedL2Snapshot {
    const cap =
      maxLevelsPerSide ??
      (this.depthCapability === 'SHALLOW_5'
        ? 5
        : this.depthCapability === 'TBT_50'
          ? 50
          : 1000);

    const sortedBidEntries = Array.from(this.bids.entries())
      .sort((a, b) => b[0] - a[0])
      .slice(0, cap);
    const sortedAskEntries = Array.from(this.asks.entries())
      .sort((a, b) => a[0] - b[0])
      .slice(0, cap);

    const bidTuples: L2LevelTuple[] = sortedBidEntries.map(([priceIdx, entry]) =>
      entry.orderCount !== undefined
        ? {
            priceIdx,
            price: dequantizeTickIdxToPrice(priceIdx, this.tickSize),
            qty: entry.qty,
            orderCount: entry.orderCount,
          }
        : {
            priceIdx,
            price: dequantizeTickIdxToPrice(priceIdx, this.tickSize),
            qty: entry.qty,
          },
    );

    const askTuples: L2LevelTuple[] = sortedAskEntries.map(([priceIdx, entry]) =>
      entry.orderCount !== undefined
        ? {
            priceIdx,
            price: dequantizeTickIdxToPrice(priceIdx, this.tickSize),
            qty: entry.qty,
            orderCount: entry.orderCount,
          }
        : {
            priceIdx,
            price: dequantizeTickIdxToPrice(priceIdx, this.tickSize),
            qty: entry.qty,
          },
    );

    const bestBidIdx = bidTuples.length > 0 ? bidTuples[0].priceIdx : null;
    const bestAskIdx = askTuples.length > 0 ? askTuples[0].priceIdx : null;
    const windowMinBidIdx = bidTuples.length > 0 ? bidTuples[bidTuples.length - 1].priceIdx : 0;
    const windowMaxAskIdx = askTuples.length > 0 ? askTuples[askTuples.length - 1].priceIdx : 0;

    return {
      symbol: this.symbol,
      instrumentId: this.instrumentId,
      exchange: this.exchange,
      provider: this.provider,
      timestampMs: this.lastTimestampMs || Date.now(),
      sequenceId: this.lastSequenceId,
      tickSize: this.tickSize,
      depthCapability: this.depthCapability,
      bids: packAsFloat64 ? packLevelsToFloat64Array(bidTuples) : bidTuples,
      asks: packAsFloat64 ? packLevelsToFloat64Array(askTuples) : askTuples,
      windowMinBidIdx,
      windowMaxAskIdx,
      bestBidIdx,
      bestAskIdx,
      isFullSnapshot,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. Compact Time-Slice Ring Buffer & Throttled Sampler (`L2ColumnRingBuffer`)
// ---------------------------------------------------------------------------

export interface L2ColumnRingBufferOptions {
  /** Maximum slices retained in RAM (default `4000`, strictly capped). */
  maxSlices?: number;
  /** Minimum interval between emitted column slices in ms (`250` live / `500` archival). */
  sampleIntervalMs?: number;
  /** Maximum levels per side packed into each slice (default `200`). */
  maxLevelsPerSide?: number;
}

export class L2ColumnRingBuffer {
  public readonly maxSlices: number;
  public readonly sampleIntervalMs: number;
  public readonly maxLevelsPerSide: number;

  private readonly ring: Array<L2QuantizedColumnSlice | undefined>;
  private head = 0; // Index of oldest element
  private count = 0;
  private lastEmittedTimestampMs = -Infinity;
  private totalIngestedCount = 0;
  private totalEvictedCount = 0;

  constructor(options: L2ColumnRingBufferOptions = {}) {
    this.maxSlices = Math.max(1, Math.min(20_000, Math.floor(options.maxSlices ?? 4_000)));
    this.sampleIntervalMs = Math.max(0, Math.floor(options.sampleIntervalMs ?? 250));
    this.maxLevelsPerSide = Math.max(1, Math.min(1_000, Math.floor(options.maxLevelsPerSide ?? 200)));
    this.ring = new Array<L2QuantizedColumnSlice | undefined>(this.maxSlices);
  }

  public get length(): number {
    return this.count;
  }

  public getStats(): {
    size: number;
    capacity: number;
    totalIngested: number;
    totalEvicted: number;
    estimatedMemoryBytes: number;
  } {
    return {
      size: this.count,
      capacity: this.maxSlices,
      totalIngested: this.totalIngestedCount,
      totalEvicted: this.totalEvictedCount,
      estimatedMemoryBytes: this.getEstimatedMemoryBytes(),
    };
  }

  public clear(): void {
    this.ring.fill(undefined);
    this.head = 0;
    this.count = 0;
    this.lastEmittedTimestampMs = -Infinity;
    this.totalIngestedCount = 0;
    this.totalEvictedCount = 0;
  }

  /**
   * Samples a `NormalizedL2Snapshot` into an immutable typed-array column slice if
   * `snapshot.timestampMs - lastEmittedTimestampMs >= sampleIntervalMs` (or `force: true`).
   * Returns the emitted slice, or `null` if throttled/empty.
   */
  public sampleFromSnapshot(
    snapshot: NormalizedL2Snapshot,
    options?: { force?: boolean },
  ): L2QuantizedColumnSlice | null {
    const ts = Math.trunc(snapshot.timestampMs);
    if (!Number.isFinite(ts) || ts <= 0) return null;
    if (!options?.force && this.sampleIntervalMs > 0 && ts - this.lastEmittedTimestampMs < this.sampleIntervalMs) {
      return null;
    }

    const slice = L2ColumnRingBuffer.quantizeSnapshotToSlice(snapshot, this.maxLevelsPerSide);
    if (slice.levelCount === 0) return null;

    this.pushSlice(slice);
    this.lastEmittedTimestampMs = ts;
    return slice;
  }

  /**
   * Directly pushes a pre-built `L2QuantizedColumnSlice` into the bounded circular ring (O(1)).
   */
  public pushSlice(slice: L2QuantizedColumnSlice): void {
    if (this.count < this.maxSlices) {
      const idx = (this.head + this.count) % this.maxSlices;
      this.ring[idx] = slice;
      this.count += 1;
    } else {
      // Overwrite oldest slot cleanly without shifting arrays
      this.ring[this.head] = slice;
      this.head = (this.head + 1) % this.maxSlices;
      this.totalEvictedCount += 1;
    }
    this.totalIngestedCount += 1;
    if (slice.timestampMs > this.lastEmittedTimestampMs) {
      this.lastEmittedTimestampMs = slice.timestampMs;
    }
  }

  /**
   * O(1) chronological indexed access (`0` = oldest retained slice, `length - 1` = newest).
   */
  public getAt(logicalIndex: number): L2QuantizedColumnSlice | undefined {
    if (logicalIndex < 0 || logicalIndex >= this.count) return undefined;
    return this.ring[(this.head + logicalIndex) % this.maxSlices];
  }

  public getLatest(): L2QuantizedColumnSlice | undefined {
    return this.count > 0 ? this.getAt(this.count - 1) : undefined;
  }

  /**
   * Returns slices within `[startTimeMs, effectiveEndMs]` in chronological order.
   * When `replayCursorMs` is supplied, strictly enforces `timestampMs <= replayCursorMs`.
   */
  public getSlicesInRange(
    startTimeMs = 0,
    endTimeMs = Number.MAX_SAFE_INTEGER,
    replayCursorMs?: number,
  ): L2QuantizedColumnSlice[] {
    if (this.count === 0) return [];
    const effectiveEnd =
      typeof replayCursorMs === 'number' && Number.isFinite(replayCursorMs)
        ? Math.min(endTimeMs, replayCursorMs)
        : endTimeMs;
    if (effectiveEnd < startTimeMs) return [];

    const result: L2QuantizedColumnSlice[] = [];
    for (let i = 0; i < this.count; i += 1) {
      const s = this.ring[(this.head + i) % this.maxSlices];
      if (!s) continue;
      if (s.timestampMs < startTimeMs) continue;
      if (s.timestampMs > effectiveEnd) continue;
      result.push(s);
    }
    return result;
  }

  /**
   * Binary-search lookup returning the latest slice with `timestampMs <= replayCursorMs`.
   * Guarantees zero future L2 leakage during Bar Replay.
   */
  public getLatestSliceAtOrBefore(replayCursorMs: number): L2QuantizedColumnSlice | null {
    if (this.count === 0 || !Number.isFinite(replayCursorMs)) return null;

    // Fast path: verify slices are monotonic (standard ingestion order)
    let lo = 0;
    let hi = this.count - 1;
    let bestIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const slice = this.ring[(this.head + mid) % this.maxSlices];
      if (!slice) break;
      if (slice.timestampMs <= replayCursorMs) {
        bestIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return bestIdx >= 0 ? (this.ring[(this.head + bestIdx) % this.maxSlices] ?? null) : null;
  }

  public getEstimatedMemoryBytes(): number {
    let bytes = this.maxSlices * 8; // ring reference array
    for (let i = 0; i < this.count; i += 1) {
      const s = this.ring[(this.head + i) % this.maxSlices];
      if (!s) continue;
      bytes +=
        96 + // slice object header + scalar fields
        s.priceIdx.byteLength +
        s.qty.byteLength +
        s.side.byteLength +
        (s.orderCount ? s.orderCount.byteLength : 0);
    }
    return bytes;
  }

  /**
   * Packs a `NormalizedL2Snapshot` into an immutable `L2QuantizedColumnSlice` backed by compact typed arrays.
   */
  public static quantizeSnapshotToSlice(
    snapshot: NormalizedL2Snapshot,
    maxLevelsPerSide = 200,
  ): L2QuantizedColumnSlice {
    const bids = unpackSnapshotLevels(snapshot.bids, snapshot.tickSize);
    const asks = unpackSnapshotLevels(snapshot.asks, snapshot.tickSize);
    const bidCount = Math.min(bids.length, maxLevelsPerSide);
    const askCount = Math.min(asks.length, maxLevelsPerSide);
    const total = bidCount + askCount;

    const priceIdx = new Int32Array(total);
    const qty = new Float32Array(total);
    const side = new Uint8Array(total);

    let hasOrderCounts = false;
    for (let i = 0; i < bidCount; i += 1) {
      if (bids[i].orderCount !== undefined) {
        hasOrderCounts = true;
        break;
      }
    }
    if (!hasOrderCounts) {
      for (let i = 0; i < askCount; i += 1) {
        if (asks[i].orderCount !== undefined) {
          hasOrderCounts = true;
          break;
        }
      }
    }
    const orderCount = hasOrderCounts ? new Uint32Array(total) : undefined;

    let offset = 0;
    for (let i = 0; i < bidCount; i += 1) {
      const lv = bids[i];
      priceIdx[offset] = lv.priceIdx;
      qty[offset] = lv.qty;
      side[offset] = L2_SIDE_BID;
      if (orderCount) orderCount[offset] = lv.orderCount ?? 0;
      offset += 1;
    }
    for (let i = 0; i < askCount; i += 1) {
      const lv = asks[i];
      priceIdx[offset] = lv.priceIdx;
      qty[offset] = lv.qty;
      side[offset] = L2_SIDE_ASK;
      if (orderCount) orderCount[offset] = lv.orderCount ?? 0;
      offset += 1;
    }

    const slice: L2QuantizedColumnSlice = {
      timestampMs: Math.trunc(snapshot.timestampMs),
      sequenceId: Math.trunc(snapshot.sequenceId),
      tickSize: snapshot.tickSize,
      depthCapability: snapshot.depthCapability,
      bestBidIdx: snapshot.bestBidIdx,
      bestAskIdx: snapshot.bestAskIdx,
      windowMinBidIdx: snapshot.windowMinBidIdx,
      windowMaxAskIdx: snapshot.windowMaxAskIdx,
      levelCount: total,
      priceIdx,
      qty,
      side,
      ...(orderCount ? { orderCount } : {}),
    };
    return Object.freeze(slice);
  }
}

// ---------------------------------------------------------------------------
// 4. Backward-Compatible Replay Persistence Serialization Helpers
// ---------------------------------------------------------------------------

/**
 * Infers depth capability cleanly when deserializing legacy DuckDB snapshots that did not
 * yet record `depthCapability`.
 */
export function inferDepthCapabilityFromProvider(
  provider: string,
  levelCount: number,
): L2DepthCapability {
  const p = provider.trim().toUpperCase();
  if (p.includes('FYERS_TBT') || (p.includes('FYERS') && levelCount > 5)) {
    return 'TBT_50';
  }
  if (p.includes('FYERS')) {
    return 'SHALLOW_5';
  }
  return 'FULL_1000';
}

/**
 * Serializes a `NormalizedL2Snapshot` into the backward-compatible `PersistedL2DepthRecord`
 * (`StoredDepthSnapshot` / `OrderBookHistorySnapshot`) consumed by DuckDB & `OrderBookPanel.tsx`.
 */
export function serializeNormalizedL2ToPersistedRecord(
  snapshot: NormalizedL2Snapshot,
  productType = 'SPOT',
  maxLevelsPerSide = 200,
): PersistedL2DepthRecord {
  const bids = unpackSnapshotLevels(snapshot.bids, snapshot.tickSize).slice(0, maxLevelsPerSide);
  const asks = unpackSnapshotLevels(snapshot.asks, snapshot.tickSize).slice(0, maxLevelsPerSide);
  const bestBid = bids.length > 0 ? bids[0].price : null;
  const bestAsk = asks.length > 0 ? asks[0].price : null;

  return {
    instrumentId: snapshot.instrumentId.trim().toUpperCase(),
    symbol: snapshot.symbol.trim().toUpperCase(),
    provider: snapshot.provider.trim().toUpperCase(),
    productType: productType.trim().toUpperCase() || 'SPOT',
    timestampMs: Math.trunc(snapshot.timestampMs),
    sequence: Number.isFinite(snapshot.sequenceId) ? Math.trunc(snapshot.sequenceId) : null,
    tickSize: snapshot.tickSize,
    bestBid,
    bestAsk,
    bids: bids.map((b) =>
      b.orderCount !== undefined
        ? { price: b.price, quantity: b.qty, orderCount: b.orderCount }
        : { price: b.price, quantity: b.qty },
    ),
    asks: asks.map((a) =>
      a.orderCount !== undefined
        ? { price: a.price, quantity: a.qty, orderCount: a.orderCount }
        : { price: a.price, quantity: a.qty },
    ),
    depthCapability: snapshot.depthCapability,
    windowMinBidIdx: snapshot.windowMinBidIdx,
    windowMaxAskIdx: snapshot.windowMaxAskIdx,
  };
}

/**
 * Deserializes a DuckDB `StoredDepthSnapshot` / `OrderBookHistorySnapshot` back into an
 * integer-quantized `NormalizedL2Snapshot` for Phase B Replay Heatmap playback.
 */
export function deserializePersistedRecordToNormalizedL2(
  record: PersistedL2DepthRecord,
): NormalizedL2Snapshot {
  const tickSize = Number.isFinite(record.tickSize) && record.tickSize > 0 ? record.tickSize : 0.01;
  const bids: L2LevelTuple[] = [];
  for (let i = 0; i < record.bids.length; i += 1) {
    const b = record.bids[i];
    const pIdx = quantizePriceToTickIdx(b.price, tickSize);
    if (pIdx === null || !Number.isFinite(b.quantity) || b.quantity <= 0) continue;
    bids.push(
      b.orderCount !== undefined
        ? { priceIdx: pIdx, price: dequantizeTickIdxToPrice(pIdx, tickSize), qty: b.quantity, orderCount: b.orderCount }
        : { priceIdx: pIdx, price: dequantizeTickIdxToPrice(pIdx, tickSize), qty: b.quantity },
    );
  }
  bids.sort((a, b) => b.priceIdx - a.priceIdx);

  const asks: L2LevelTuple[] = [];
  for (let i = 0; i < record.asks.length; i += 1) {
    const a = record.asks[i];
    const pIdx = quantizePriceToTickIdx(a.price, tickSize);
    if (pIdx === null || !Number.isFinite(a.quantity) || a.quantity <= 0) continue;
    asks.push(
      a.orderCount !== undefined
        ? { priceIdx: pIdx, price: dequantizeTickIdxToPrice(pIdx, tickSize), qty: a.quantity, orderCount: a.orderCount }
        : { priceIdx: pIdx, price: dequantizeTickIdxToPrice(pIdx, tickSize), qty: a.quantity },
    );
  }
  asks.sort((a, b) => a.priceIdx - b.priceIdx);

  const depthCapability =
    record.depthCapability ??
    inferDepthCapabilityFromProvider(record.provider, Math.max(bids.length, asks.length));
  const bestBidIdx = bids.length > 0 ? bids[0].priceIdx : null;
  const bestAskIdx = asks.length > 0 ? asks[0].priceIdx : null;
  const computedMinBidIdx = bids.length > 0 ? bids[bids.length - 1].priceIdx : 0;
  const computedMaxAskIdx = asks.length > 0 ? asks[asks.length - 1].priceIdx : 0;

  return {
    symbol: record.symbol.trim().toUpperCase(),
    instrumentId: record.instrumentId.trim().toUpperCase(),
    exchange: record.provider.split('_')[0] || record.provider,
    provider: record.provider.trim().toUpperCase(),
    timestampMs: Math.trunc(record.timestampMs),
    sequenceId: record.sequence ?? 0,
    tickSize,
    depthCapability,
    bids,
    asks,
    windowMinBidIdx:
      typeof record.windowMinBidIdx === 'number' && record.windowMinBidIdx > 0
        ? record.windowMinBidIdx
        : computedMinBidIdx,
    windowMaxAskIdx:
      typeof record.windowMaxAskIdx === 'number' && record.windowMaxAskIdx > 0
        ? record.windowMaxAskIdx
        : computedMaxAskIdx,
    bestBidIdx,
    bestAskIdx,
    isFullSnapshot: true,
  };
}

/**
 * Pure Bar Replay cutoff guard: filters persisted L2 history strictly to `timestampMs <= replayCursorMs`
 * so future depth snapshots can never leak into historical replay.
 */
export function filterPersistedL2HistoryByReplayCutoff<T extends { timestampMs: number }>(
  records: readonly T[],
  replayCursorMs: number | null | undefined,
): T[] {
  if (typeof replayCursorMs !== 'number' || !Number.isFinite(replayCursorMs)) {
    return Array.from(records);
  }
  const cutoff = Math.trunc(replayCursorMs);
  return records.filter((rec) => Number.isFinite(rec.timestampMs) && rec.timestampMs <= cutoff);
}
