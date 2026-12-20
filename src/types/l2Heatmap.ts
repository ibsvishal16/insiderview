/**
 * Unified Bookmap-Grade L2 Heatmap & Absorption Engine — Ingestion Schema (Phase A).
 *
 * Shared pure-TypeScript contract across:
 *  - Live Feed Adapters (Binance Spot/Futures FULL_1000, FYERS TBT_50, FYERS SHALLOW_5)
 *  - Deterministic Local Orderbook Synchronizer (`LocalL2BookSynchronizer`)
 *  - Web Workers & Bounded Time-Slice Ring Buffer (`L2ColumnRingBuffer`)
 *  - Bar Replay Historical Depth Playback (strict `timestampMs <= replayCursorMs`)
 */

export type L2DepthCapability = 'FULL_1000' | 'TBT_50' | 'SHALLOW_5';

export type L2BookSide = 'BID' | 'ASK';

/** Compact side encoding inside `Uint8Array` column slices. */
export const L2_SIDE_BID = 0;
export const L2_SIDE_ASK = 1;

/**
 * Stride of packed flat `Float64Array` bid/ask buffers when transferring snapshots across
 * Web Workers (`[priceIdx, qty, orderCount]` per level; `orderCount` is `0` when unknown).
 */
export const L2_PACKED_LEVEL_STRIDE = 3;

export interface L2LevelTuple {
  /** Integer quantized tick index: `Math.round(price / tickSize)`. Never use raw floats as Map keys. */
  priceIdx: number;
  /** Canonical price derived from `priceIdx * tickSize` (finite, > 0). */
  price: number;
  /** Resting quantity (> 0 for active snapshot levels; 0 denotes level deletion in diffs). */
  qty: number;
  /** Optional exchange-reported resting order count (e.g. FYERS TBT `nord` or 5-level `ord`). */
  orderCount?: number;
}

export interface NormalizedL2Snapshot {
  symbol: string;
  instrumentId: string;
  exchange: string;
  provider: string;
  timestampMs: number;
  sequenceId: number;
  tickSize: number;
  depthCapability: L2DepthCapability;
  /**
   * Sorted bid levels (highest priceIdx -> lowest priceIdx), either as `L2LevelTuple[]`
   * or packed flat `Float64Array` (`[priceIdx, qty, orderCount, ...]`, stride = 3).
   */
  bids: Float64Array | L2LevelTuple[];
  /**
   * Sorted ask levels (lowest priceIdx -> highest priceIdx), either as `L2LevelTuple[]`
   * or packed flat `Float64Array` (`[priceIdx, qty, orderCount, ...]`, stride = 3).
   */
  asks: Float64Array | L2LevelTuple[];
  /** Lowest reported bid `priceIdx` within this snapshot's depth horizon (`0` when no bids). */
  windowMinBidIdx: number;
  /** Highest reported ask `priceIdx` within this snapshot's depth horizon (`0` when no asks). */
  windowMaxAskIdx: number;
  /** Best bid integer tick index (`null` when bid side is empty). */
  bestBidIdx: number | null;
  /** Best ask integer tick index (`null` when ask side is empty). */
  bestAskIdx: number | null;
  isFullSnapshot: boolean;
}

export interface NormalizedL2Diff {
  symbol: string;
  instrumentId: string;
  exchange: string;
  provider: string;
  timestampMs: number;
  sequenceStartId: number;
  sequenceEndId: number;
  prevSequenceId?: number | null;
  tickSize: number;
  depthCapability: L2DepthCapability;
  bidDeltas: L2LevelTuple[];
  askDeltas: L2LevelTuple[];
  windowMinBidIdx: number;
  windowMaxAskIdx: number;
}

export interface NormalizedTradeTick {
  symbol: string;
  instrumentId: string;
  timestampMs: number;
  priceIdx: number;
  price: number;
  qty: number;
  aggressorSide: 'BUY' | 'SELL' | 'UNKNOWN';
}

/**
 * Immutable quantized column slice stored inside `L2ColumnRingBuffer` for zero-GC-churn
 * Bookmap heatmap rendering and bounded in-memory replay.
 */
export interface L2QuantizedColumnSlice {
  timestampMs: number;
  sequenceId: number;
  tickSize: number;
  depthCapability: L2DepthCapability;
  bestBidIdx: number | null;
  bestAskIdx: number | null;
  windowMinBidIdx: number;
  windowMaxAskIdx: number;
  /** Number of active quantized levels packed into the parallel typed arrays. */
  levelCount: number;
  /** Quantized integer price indices (`length === levelCount`). */
  priceIdx: Int32Array;
  /** Resting quantities (`length === levelCount`). */
  qty: Float32Array;
  /** Side flags: `0` = BID, `1` = ASK (`length === levelCount`). */
  side: Uint8Array;
  /** Optional resting order counts (`nord`/`ord`), present when provider supplies order counts. */
  orderCount?: Uint32Array;
}

export type L2SyncActionResult =
  | 'APPLIED'
  | 'STALE_DROPPED'
  | 'BUFFERED_AWAITING_SNAPSHOT'
  | 'SEQUENCE_GAP'
  | 'IGNORED_INVALID';

export interface L2SynchronizerMetrics {
  snapshotCount: number;
  updateCount: number;
  gapResyncCount: number;
  staleEventsCount: number;
  anomaliesFilteredCount: number;
  bufferedDiffCount: number;
}

// ---------------------------------------------------------------------------
// Raw Exchange Protocol Payloads (Normalized by LocalL2BookSynchronizer)
// ---------------------------------------------------------------------------

export interface BinanceDepthRestSnapshotRaw {
  lastUpdateId: number;
  timestampMs?: number;
  bids: ReadonlyArray<readonly [string | number, string | number]>;
  asks: ReadonlyArray<readonly [string | number, string | number]>;
}

export interface BinanceDepthWsDiffRaw {
  /** First update ID in event */
  U: number;
  /** Final update ID in event */
  u: number;
  /** Previous final update ID (USD-M Futures stream) */
  pu?: number;
  /** Event time (ms) */
  E: number;
  /** Bid level absolute updates `[price, qty]` (`qty === 0` removes level) */
  b: ReadonlyArray<readonly [string | number, string | number]>;
  /** Ask level absolute updates `[price, qty]` (`qty === 0` removes level) */
  a: ReadonlyArray<readonly [string | number, string | number]>;
}

export interface FyersTbtLevelRaw {
  /** 0..49 slot index in FYERS TBT 50-level depth */
  num?: number;
  price: number;
  qty?: number;
  volume?: number;
  /** Number of resting orders at this price level */
  nord?: number;
  ord?: number;
}

export interface FyersTbtDepthPacketRaw {
  /** `true` = full 50-level snapshot, `false` = incremental diff */
  snapshot: boolean;
  timestampMs?: number;
  sequenceId?: number;
  bids?: ReadonlyArray<FyersTbtLevelRaw>;
  asks?: ReadonlyArray<FyersTbtLevelRaw>;
  /** Alternate FYERS field naming (`tbq`/`tsq`) */
  tbq?: number;
  tsq?: number;
}

export interface FyersShallowLevelRaw {
  price: number;
  volume?: number;
  qty?: number;
  ord?: number;
  nord?: number;
}

export interface FyersShallowDepthRaw {
  timestampMs?: number;
  sequenceId?: number;
  bids?: ReadonlyArray<FyersShallowLevelRaw>;
  asks?: ReadonlyArray<FyersShallowLevelRaw>;
  ask?: ReadonlyArray<FyersShallowLevelRaw>;
}

/**
 * Backward-compatible persisted depth snapshot shape matching DuckDB `order_book_snapshots`
 * and `OrderBookHistorySnapshot` / `StoredDepthSnapshot`.
 */
export interface PersistedL2DepthRecord {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: string;
  timestampMs: number;
  sequence: number | null;
  tickSize: number;
  bestBid: number | null;
  bestAsk: number | null;
  bids: Array<{ price: number; quantity: number; orderCount?: number }>;
  asks: Array<{ price: number; quantity: number; orderCount?: number }>;
  depthCapability?: L2DepthCapability;
  windowMinBidIdx?: number;
  windowMaxAskIdx?: number;
}
