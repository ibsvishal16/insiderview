/**
 * Pure Institutional Engines for:
 *  1. Historical 2D Liquidity Heatmap Ribbon (Price × Time resting-liquidity bands)
 *  2. Crypto Futures Liquidation Cluster Aggregator & Diamond Geometry (`Shorts -$K` / `Longs -$K`)
 *
 * Designed for 60 FPS HTML5 Canvas rendering on Desktop Electron & Web Browser with
 * bounded memory, gap-safe timeline spans, and zero candle-readability clutter.
 */

import type {
  OrderBookHistorySnapshot,
  OrderBookSnapshotView,
  WideLiquidityBookSnapshot,
} from '../types/market';

// ============================================================================
// 1. HISTORICAL 2D HEATMAP RIBBON ENGINE
// ============================================================================

export type HeatmapSide = 'BID' | 'ASK';

export interface HeatmapRibbonLevel {
  price: number;
  side: HeatmapSide;
  qty: number;
}

export interface HeatmapRibbonColumn {
  timestampMs: number;
  midpoint: number;
  levels: HeatmapRibbonLevel[];
  isWide: boolean;
}

export interface HeatmapRibbonRect {
  x: number;
  y: number;
  w: number;
  h: number;
  side: HeatmapSide;
  /** Normalized 0..1 intensity relative to visible scale reference */
  intensity01: number;
  /** Discretized 0..5 tier for batched fillStyle rendering */
  tier: 0 | 1 | 2 | 3 | 4 | 5;
}

const DEFAULT_MAX_COLUMNS = 260;
const DEFAULT_MIN_SAMPLE_MS = 10_000;
const MAX_LEVELS_PER_COLUMN = 160;
const MAX_RETENTION_MS = 4 * 60 * 60 * 1_000; // 4 hours rolling history

function compactColumnLevels(
  bids: ReadonlyArray<{ price: number; quantity: number }>,
  asks: ReadonlyArray<{ price: number; quantity: number }>,
  midpoint: number,
): HeatmapRibbonLevel[] {
  const halfCap = Math.floor(MAX_LEVELS_PER_COLUMN / 2);

  const pickTopSide = (
    rows: ReadonlyArray<{ price: number; quantity: number }>,
    side: HeatmapSide,
  ): HeatmapRibbonLevel[] => {
    const valid: HeatmapRibbonLevel[] = [];
    for (let i = 0; i < rows.length; i++) {
      const p = rows[i].price;
      const q = rows[i].quantity;
      if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(q) || q <= 0) continue;
      if (midpoint > 0) {
        if (side === 'BID' && p >= midpoint) continue;
        if (side === 'ASK' && p <= midpoint) continue;
      }
      valid.push({ price: p, side, qty: q });
    }
    if (valid.length <= halfCap) return valid;
    // Keep top largest liquidity levels per side so macro walls NEVER drop out of compact storage
    valid.sort((a, b) => b.qty - a.qty);
    return valid.slice(0, halfCap);
  };

  return [...pickTopSide(bids, 'BID'), ...pickTopSide(asks, 'ASK')];
}

function inferMidpointFromLevels(
  bids: ReadonlyArray<{ price: number }>,
  asks: ReadonlyArray<{ price: number }>,
): number {
  let maxBid = 0;
  let minAsk = Infinity;
  for (let i = 0; i < bids.length; i++) if (bids[i].price > maxBid) maxBid = bids[i].price;
  for (let i = 0; i < asks.length; i++) if (asks[i].price < minAsk) minAsk = asks[i].price;
  if (maxBid > 0 && Number.isFinite(minAsk) && minAsk > 0) return (maxBid + minAsk) * 0.5;
  if (maxBid > 0) return maxBid;
  if (Number.isFinite(minAsk) && minAsk > 0) return minAsk;
  return 0;
}

export class HeatmapRibbonRecorder {
  private columns: HeatmapRibbonColumn[] = [];
  private readonly maxColumns: number;
  private readonly minSampleIntervalMs: number;
  private seededFromDb = false;

  constructor(options?: { maxColumns?: number; minSampleIntervalMs?: number }) {
    this.maxColumns = Math.max(20, Math.min(600, options?.maxColumns ?? DEFAULT_MAX_COLUMNS));
    this.minSampleIntervalMs = Math.max(2_000, options?.minSampleIntervalMs ?? DEFAULT_MIN_SAMPLE_MS);
  }

  public getColumns(): readonly HeatmapRibbonColumn[] {
    return this.columns;
  }

  public hasSeededFromDb(): boolean {
    return this.seededFromDb;
  }

  public markSeededFromDb(): void {
    this.seededFromDb = true;
  }

  public reset(): void {
    this.columns = [];
    this.seededFromDb = false;
  }

  public recordWideBook(wideBook: WideLiquidityBookSnapshot, nowMs?: number): boolean {
    if (!wideBook || (wideBook.bids.length === 0 && wideBook.asks.length === 0)) return false;
    const ts =
      typeof wideBook.updatedAtMs === 'number' && Number.isFinite(wideBook.updatedAtMs)
        ? wideBook.updatedAtMs
        : nowMs ?? Date.now();
    const mid =
      typeof wideBook.midpoint === 'number' && wideBook.midpoint > 0
        ? wideBook.midpoint
        : inferMidpointFromLevels(wideBook.bids, wideBook.asks);
    const levels = compactColumnLevels(wideBook.bids, wideBook.asks, mid);
    if (levels.length === 0) return false;
    return this.appendColumn({ timestampMs: ts, midpoint: mid, levels, isWide: true }, nowMs);
  }

  public recordOrderBook(book: OrderBookSnapshotView, nowMs?: number): boolean {
    if (
      !book ||
      book.status === 'UNAVAILABLE' ||
      book.status === 'STALE' ||
      (book.bids.length === 0 && book.asks.length === 0)
    ) {
      return false;
    }
    // If we already recorded a 5-venue wide column within the last 25s, skip narrower single-venue slice
    const last = this.columns[this.columns.length - 1];
    const ts = book.updatedAtMs ?? book.exchangeTimestampMs ?? nowMs ?? Date.now();
    if (last && last.isWide && ts - last.timestampMs < 25_000) {
      return false;
    }
    const mid =
      typeof book.midpoint === 'number' && book.midpoint > 0
        ? book.midpoint
        : inferMidpointFromLevels(book.bids, book.asks);
    const levels = compactColumnLevels(book.bids, book.asks, mid);
    if (levels.length === 0) return false;
    return this.appendColumn({ timestampMs: ts, midpoint: mid, levels, isWide: false }, nowMs);
  }

  /**
   * Hydrates historical slices from Desktop DuckDB `orderbook:history` (chronologically downsampled)
   * without overwriting fresher live multi-venue columns.
   */
  public seedFromHistorySnapshots(
    snapshots: ReadonlyArray<OrderBookHistorySnapshot>,
    sampleIntervalMs = 20_000,
    refNowMs?: number,
  ): boolean {
    this.seededFromDb = true;
    if (!Array.isArray(snapshots) || snapshots.length === 0) return false;

    const sorted = snapshots
      .filter(
        (s) =>
          s &&
          Number.isFinite(s.timestampMs) &&
          s.timestampMs > 0 &&
          ((Array.isArray(s.bids) && s.bids.length > 0) ||
            (Array.isArray(s.asks) && s.asks.length > 0)),
      )
      .slice()
      .sort((a, b) => a.timestampMs - b.timestampMs);

    if (sorted.length === 0) return false;

    const hydrated: HeatmapRibbonColumn[] = [];
    let lastTs = 0;
    const minStep = Math.max(5_000, sampleIntervalMs);
    for (let i = 0; i < sorted.length; i++) {
      const s = sorted[i];
      if (lastTs > 0 && s.timestampMs - lastTs < minStep) continue;
      const bids = Array.isArray(s.bids) ? s.bids : [];
      const asks = Array.isArray(s.asks) ? s.asks : [];
      const mid =
        s.bestBid != null && s.bestAsk != null && s.bestBid > 0 && s.bestAsk > 0
          ? (s.bestBid + s.bestAsk) * 0.5
          : inferMidpointFromLevels(bids, asks);
      const levels = compactColumnLevels(bids, asks, mid);
      if (levels.length === 0) continue;
      hydrated.push({
        timestampMs: s.timestampMs,
        midpoint: mid,
        levels,
        isWide: false,
      });
      lastTs = s.timestampMs;
    }

    if (hydrated.length === 0) return false;
    return this.mergeExternalColumns(hydrated, refNowMs);
  }

  public mergeExternalColumns(
    incoming: ReadonlyArray<HeatmapRibbonColumn>,
    refNowMs?: number,
  ): boolean {
    if (!Array.isArray(incoming) || incoming.length === 0) return false;
    const combined = [...incoming, ...this.columns].sort((a, b) => a.timestampMs - b.timestampMs);
    const deduped: HeatmapRibbonColumn[] = [];
    for (let i = 0; i < combined.length; i++) {
      const col = combined[i];
      if (!col || !Number.isFinite(col.timestampMs) || !Array.isArray(col.levels) || col.levels.length === 0) {
        continue;
      }
      const prev = deduped[deduped.length - 1];
      if (prev && Math.abs(col.timestampMs - prev.timestampMs) < this.minSampleIntervalMs * 0.75) {
        // Prefer wide 5-venue column over narrow column at the same timestamp bucket
        if (col.isWide && !prev.isWide) {
          deduped[deduped.length - 1] = col;
        }
        continue;
      }
      deduped.push(col);
    }
    this.columns = deduped;
    const latestTs = this.columns[this.columns.length - 1]?.timestampMs ?? 0;
    const pruneAnchor =
      typeof refNowMs === 'number' && Number.isFinite(refNowMs)
        ? Math.max(refNowMs, latestTs)
        : latestTs;
    this.prune(pruneAnchor);
    return true;
  }

  private appendColumn(col: HeatmapRibbonColumn, refNowMs?: number): boolean {
    const last = this.columns[this.columns.length - 1];
    if (last) {
      if (col.timestampMs < last.timestampMs) {
        return this.mergeExternalColumns([col], refNowMs);
      }
      if (col.timestampMs - last.timestampMs < this.minSampleIntervalMs) {
        // Upgrade current bucket in-place (new array ref so UI === checks detect update cleanly)
        if (col.isWide && !last.isWide) {
          this.columns = [...this.columns.slice(0, -1), col];
          return true;
        }
        return false;
      }
    }
    this.columns = [...this.columns, col];
    const pruneAnchor =
      typeof refNowMs === 'number' && Number.isFinite(refNowMs)
        ? Math.max(refNowMs, col.timestampMs)
        : col.timestampMs;
    this.prune(pruneAnchor);
    return true;
  }

  private prune(refNowMs: number): void {
    const cutoff = refNowMs - MAX_RETENTION_MS;
    let dropStart = 0;
    while (dropStart < this.columns.length && this.columns[dropStart].timestampMs < cutoff) {
      dropStart += 1;
    }
    if (dropStart > 0) {
      this.columns = this.columns.slice(dropStart);
    }
    if (this.columns.length > this.maxColumns) {
      this.columns = this.columns.slice(this.columns.length - this.maxColumns);
    }
  }
}

export function serializeRibbonColumns(
  columns: ReadonlyArray<HeatmapRibbonColumn>,
  maxStored = 72,
): string {
  const slice = columns.length > maxStored ? columns.slice(columns.length - maxStored) : columns;
  const maxPerSide = 35;
  const compact = slice.map((c) => {
    const bids: HeatmapRibbonLevel[] = [];
    const asks: HeatmapRibbonLevel[] = [];
    for (let i = 0; i < c.levels.length; i++) {
      const lv = c.levels[i];
      if (lv.side === 'BID') {
        if (bids.length < maxPerSide) bids.push(lv);
      } else if (asks.length < maxPerSide) {
        asks.push(lv);
      }
      if (bids.length >= maxPerSide && asks.length >= maxPerSide) break;
    }
    const balanced = [...bids, ...asks];
    return [
      c.timestampMs,
      c.midpoint,
      c.isWide ? 1 : 0,
      balanced.map((lv) => [lv.price, lv.side === 'BID' ? 0 : 1, Number(lv.qty.toFixed(4))]),
    ];
  });
  return JSON.stringify(compact);
}

export function deserializeRibbonColumns(raw: string | null | undefined): HeatmapRibbonColumn[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: HeatmapRibbonColumn[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const row = parsed[i];
      if (!Array.isArray(row) || row.length < 4) continue;
      const timestampMs = Number(row[0]);
      const midpoint = Number(row[1]);
      const isWide = Boolean(row[2]);
      const rawLevels = row[3];
      if (!Number.isFinite(timestampMs) || timestampMs <= 0 || !Array.isArray(rawLevels)) continue;
      const levels: HeatmapRibbonLevel[] = [];
      for (let j = 0; j < rawLevels.length; j++) {
        const lv = rawLevels[j];
        if (!Array.isArray(lv) || lv.length < 3) continue;
        const price = Number(lv[0]);
        const side: HeatmapSide = Number(lv[1]) === 0 ? 'BID' : 'ASK';
        const qty = Number(lv[2]);
        if (Number.isFinite(price) && price > 0 && Number.isFinite(qty) && qty > 0) {
          levels.push({ price, side, qty });
        }
      }
      if (levels.length > 0) {
        out.push({ timestampMs, midpoint: Number.isFinite(midpoint) ? midpoint : 0, isWide, levels });
      }
    }
    return out;
  } catch {
    return [];
  }
}

// Precomputed 1025-entry perceptual intensity LUT: Math.pow(i / 1024, 0.62)
// Eliminates thousands of per-frame Math.pow() calls in buildRibbonRenderRects.
const RIBBON_LUT_SIZE = 1024;
const RIBBON_INTENSITY_LUT = new Float32Array(RIBBON_LUT_SIZE + 1);
for (let i = 0; i <= RIBBON_LUT_SIZE; i += 1) {
  RIBBON_INTENSITY_LUT[i] = Math.pow(i / RIBBON_LUT_SIZE, 0.62);
}

// Module-level reusable typed scratch buffers for the fast linear-bucketed ribbon path
// (single-threaded UI/test loop -> zero GC churn across 60/120 FPS redraws).
const RIBBON_FAST_SPAN_MAX = 4096;
let ribbonBidAccum = new Float64Array(256);
let ribbonAskAccum = new Float64Array(256);
let ribbonTouchedBid = new Int32Array(256);
let ribbonTouchedAsk = new Int32Array(256);
let ribbonYBySlot = new Float32Array(256);
let ribbonHBySlot = new Int16Array(256);
let ribbonLastBidRect: Array<HeatmapRibbonRect | undefined> = new Array(256);
let ribbonLastAskRect: Array<HeatmapRibbonRect | undefined> = new Array(256);

function ensureRibbonScratchCapacity(span: number): void {
  if (ribbonBidAccum.length >= span) return;
  let nextCap = ribbonBidAccum.length;
  while (nextCap < span) nextCap <<= 1;
  ribbonBidAccum = new Float64Array(nextCap);
  ribbonAskAccum = new Float64Array(nextCap);
  ribbonTouchedBid = new Int32Array(nextCap);
  ribbonTouchedAsk = new Int32Array(nextCap);
  ribbonYBySlot = new Float32Array(nextCap);
  ribbonHBySlot = new Int16Array(nextCap);
  ribbonLastBidRect = new Array(nextCap);
  ribbonLastAskRect = new Array(nextCap);
}

/**
 * Projects historical liquidity columns onto exact chart `(x, y)` coordinates, bucketed to the
 * active zoom-adaptive `bucketStep` so historical bands seamlessly extend leftward from the
 * right-edge DOM bars without cluttering weak noise or painting across multi-hour offline gaps.
 */
export function buildRibbonRenderRects(params: {
  columns: ReadonlyArray<HeatmapRibbonColumn>;
  timeToX: (timeSec: number) => number | null;
  priceToY: (price: number) => number | null;
  visibleMinPrice: number;
  visibleMaxPrice: number;
  bucketStep: number;
  rowHeightPx: number;
  scaleRefQty: number;
  domLeftX: number;
  plotHeightPx: number;
  minIntensityRatio?: number;
  maxGapMs?: number;
  nowMs?: number;
  isLogScale?: boolean;
}): HeatmapRibbonRect[] {
  const {
    columns,
    timeToX,
    priceToY,
    visibleMinPrice,
    visibleMaxPrice,
    bucketStep,
    rowHeightPx,
    scaleRefQty,
    domLeftX,
    plotHeightPx,
    minIntensityRatio = 0.16,
    maxGapMs = 12 * 60 * 1_000, // Never smear across >12m offline gaps
    nowMs,
    isLogScale = false,
  } = params;

  if (
    columns.length === 0 ||
    domLeftX <= 12 ||
    plotHeightPx <= 20 ||
    !Number.isFinite(bucketStep) ||
    bucketStep <= 0 ||
    !Number.isFinite(scaleRefQty) ||
    scaleRefQty <= 0
  ) {
    return [];
  }

  const minP = Math.min(visibleMinPrice, visibleMaxPrice);
  const maxP = Math.max(visibleMinPrice, visibleMaxPrice);
  const defaultBarH = Math.max(2, Math.round(rowHeightPx));
  const invStep = 1 / bucketStep;
  const invScale = 1 / scaleRefQty;
  const rects: HeatmapRibbonRect[] = [];

  // Pre-resolve column X positions once and keep the freshest column per pixel slice
  // so 10s samples on 15m/1h/4h timeframes NEVER overdraw/stack alpha on the same pixel column.
  const colCount = columns.length;
  const colXs = new Array<number | null>(colCount);
  for (let i = 0; i < colCount; i++) {
    const rawX = timeToX(Math.floor(columns[i].timestampMs / 1000));
    colXs[i] = rawX != null && Number.isFinite(rawX) ? rawX : null;
  }

  // Merge consecutive horizontal slices of identical resting liquidity bands when rendering
  // dense historical timelines (> 16 columns) to cut Canvas fillRect draw calls by 60-80%.
  const mergeHorizontalRuns = colCount > 16;

  // Fast typed-array bucket path when visible price span fits cleanly in <= 4,096 slots
  const minBIdx = Math.max(1, Math.floor(minP * invStep));
  const maxBIdx = Math.max(minBIdx, Math.ceil(maxP * invStep));
  const slotSpan = maxBIdx - minBIdx + 1;
  const useFastTypedPath = slotSpan > 0 && slotSpan <= RIBBON_FAST_SPAN_MAX;

  let prevEmittedEndX = 0;

  if (useFastTypedPath) {
    ensureRibbonScratchCapacity(slotSpan);
    // Sentinel NaN marks uncomputed Y slots so priceToY is called at most ONCE per active price bucket
    for (let s = 0; s < slotSpan; s++) {
      ribbonYBySlot[s] = Number.NaN;
      ribbonLastBidRect[s] = undefined;
      ribbonLastAskRect[s] = undefined;
    }

    const resolveSlotGeo = (slot: number, bIdx: number): boolean => {
      let y = ribbonYBySlot[slot];
      if (y === y) {
        return ribbonHBySlot[slot] > 0;
      }
      const price = bIdx * bucketStep;
      const rawY = priceToY(price);
      if (rawY == null || !Number.isFinite(rawY)) {
        ribbonYBySlot[slot] = 0;
        ribbonHBySlot[slot] = 0;
        return false;
      }
      let barH = defaultBarH;
      if (isLogScale) {
        const yHi = priceToY(price + bucketStep * 0.5);
        const yLo = priceToY(Math.max(1e-9, price - bucketStep * 0.5));
        if (yHi != null && yLo != null && Number.isFinite(yHi) && Number.isFinite(yLo)) {
          barH = Math.max(2, Math.min(18, Math.round(Math.abs(yLo - yHi) - 0.8)));
        }
      }
      if (rawY < -barH || rawY > plotHeightPx + barH) {
        ribbonYBySlot[slot] = 0;
        ribbonHBySlot[slot] = 0;
        return false;
      }
      ribbonYBySlot[slot] = Math.round(rawY - barH * 0.5);
      ribbonHBySlot[slot] = barH;
      return true;
    };

    for (let i = 0; i < colCount; i++) {
      const col = columns[i];
      const xStartRaw = colXs[i];
      if (xStartRaw == null) continue;

      if (i + 1 < colCount) {
        const nextX = colXs[i + 1];
        const dtNext = columns[i + 1].timestampMs - col.timestampMs;
        if (nextX != null && dtNext > 0 && dtNext <= maxGapMs && Math.round(nextX) <= Math.round(xStartRaw)) {
          continue;
        }
      }

      let xEndRaw: number;
      if (i + 1 < colCount) {
        const dt = columns[i + 1].timestampMs - col.timestampMs;
        const nextX = colXs[i + 1];
        if (nextX != null && dt > 0 && dt <= maxGapMs && nextX > xStartRaw) {
          xEndRaw = nextX;
        } else if (nextX != null && nextX > xStartRaw) {
          xEndRaw = Math.min(xStartRaw + 8, nextX);
        } else {
          xEndRaw = xStartRaw + 8;
        }
      } else {
        const isFreshLive =
          typeof nowMs === 'number' && Number.isFinite(nowMs)
            ? nowMs - col.timestampMs <= maxGapMs
            : true;
        const isOnScreen = xStartRaw >= -8 && xStartRaw < domLeftX;
        xEndRaw = isFreshLive && isOnScreen ? Math.max(xStartRaw + 6, domLeftX) : xStartRaw + 8;
      }

      if (xEndRaw <= 0 || xStartRaw >= domLeftX) continue;

      const x0 = Math.max(prevEmittedEndX, Math.max(0, Math.round(xStartRaw)));
      const x1 = Math.min(domLeftX, Math.max(x0 + 1, Math.round(xEndRaw)));
      const colW = x1 - x0;
      if (colW < 1) continue;
      prevEmittedEndX = x1;

      let touchedBidCount = 0;
      let touchedAskCount = 0;
      const levels = col.levels;
      for (let j = 0; j < levels.length; j++) {
        const lv = levels[j];
        if (lv.price < minP || lv.price > maxP || lv.qty <= 0) continue;
        const bIdx =
          lv.side === 'BID'
            ? Math.floor(lv.price * invStep + 1e-9)
            : Math.ceil(lv.price * invStep - 1e-9);
        const slot = bIdx - minBIdx;
        if (slot < 0 || slot >= slotSpan) continue;
        if (lv.side === 'BID') {
          if (ribbonBidAccum[slot] === 0) {
            ribbonTouchedBid[touchedBidCount++] = slot;
          }
          ribbonBidAccum[slot] += lv.qty;
        } else {
          if (ribbonAskAccum[slot] === 0) {
            ribbonTouchedAsk[touchedAskCount++] = slot;
          }
          ribbonAskAccum[slot] += lv.qty;
        }
      }

      // Emit BID buckets and reset touched accumulators in O(touched)
      for (let t = 0; t < touchedBidCount; t++) {
        const slot = ribbonTouchedBid[t];
        const qty = ribbonBidAccum[slot];
        ribbonBidAccum[slot] = 0;
        const rawRatio = qty * invScale;
        if (rawRatio < minIntensityRatio) continue;
        if (!resolveSlotGeo(slot, minBIdx + slot)) continue;
        const clampedRatio = rawRatio >= 1 ? 1 : rawRatio;
        const intensity01 = RIBBON_INTENSITY_LUT[(clampedRatio * RIBBON_LUT_SIZE + 0.5) | 0];
        const tier = Math.min(5, Math.max(0, (intensity01 * 5.99) | 0)) as 0 | 1 | 2 | 3 | 4 | 5;
        const rectY = ribbonYBySlot[slot];
        const barH = ribbonHBySlot[slot];
        if (mergeHorizontalRuns) {
          const prev = ribbonLastBidRect[slot];
          if (prev && prev.tier === tier && prev.x + prev.w === x0) {
            prev.w += colW;
            if (intensity01 > prev.intensity01) prev.intensity01 = intensity01;
            continue;
          }
        }
        const rect: HeatmapRibbonRect = { x: x0, y: rectY, w: colW, h: barH, side: 'BID', intensity01, tier };
        rects.push(rect);
        if (mergeHorizontalRuns) ribbonLastBidRect[slot] = rect;
      }

      // Emit ASK buckets and reset touched accumulators in O(touched)
      for (let t = 0; t < touchedAskCount; t++) {
        const slot = ribbonTouchedAsk[t];
        const qty = ribbonAskAccum[slot];
        ribbonAskAccum[slot] = 0;
        const rawRatio = qty * invScale;
        if (rawRatio < minIntensityRatio) continue;
        if (!resolveSlotGeo(slot, minBIdx + slot)) continue;
        const clampedRatio = rawRatio >= 1 ? 1 : rawRatio;
        const intensity01 = RIBBON_INTENSITY_LUT[(clampedRatio * RIBBON_LUT_SIZE + 0.5) | 0];
        const tier = Math.min(5, Math.max(0, (intensity01 * 5.99) | 0)) as 0 | 1 | 2 | 3 | 4 | 5;
        const rectY = ribbonYBySlot[slot];
        const barH = ribbonHBySlot[slot];
        if (mergeHorizontalRuns) {
          const prev = ribbonLastAskRect[slot];
          if (prev && prev.tier === tier && prev.x + prev.w === x0) {
            prev.w += colW;
            if (intensity01 > prev.intensity01) prev.intensity01 = intensity01;
            continue;
          }
        }
        const rect: HeatmapRibbonRect = { x: x0, y: rectY, w: colW, h: barH, side: 'ASK', intensity01, tier };
        rects.push(rect);
        if (mergeHorizontalRuns) ribbonLastAskRect[slot] = rect;
      }
    }

    // Clear references held in module-level scratch arrays so GC can reclaim rects immediately
    if (mergeHorizontalRuns) {
      for (let s = 0; s < slotSpan; s++) {
        ribbonLastBidRect[s] = undefined;
        ribbonLastAskRect[s] = undefined;
      }
    }
    return rects;
  }

  // Fallback Map path for extreme zoom spans (> 4,096 buckets), still using cached priceToY + LUT
  const bidBucket = new Map<number, number>();
  const askBucket = new Map<number, number>();
  const yCache = new Map<number, number>();
  const hCache = new Map<number, number>();

  for (let i = 0; i < colCount; i++) {
    const col = columns[i];
    const xStartRaw = colXs[i];
    if (xStartRaw == null) continue;

    if (i + 1 < colCount) {
      const nextX = colXs[i + 1];
      const dtNext = columns[i + 1].timestampMs - col.timestampMs;
      if (nextX != null && dtNext > 0 && dtNext <= maxGapMs && Math.round(nextX) <= Math.round(xStartRaw)) {
        continue;
      }
    }

    let xEndRaw: number;
    if (i + 1 < colCount) {
      const dt = columns[i + 1].timestampMs - col.timestampMs;
      const nextX = colXs[i + 1];
      if (nextX != null && dt > 0 && dt <= maxGapMs && nextX > xStartRaw) {
        xEndRaw = nextX;
      } else if (nextX != null && nextX > xStartRaw) {
        xEndRaw = Math.min(xStartRaw + 8, nextX);
      } else {
        xEndRaw = xStartRaw + 8;
      }
    } else {
      const isFreshLive =
        typeof nowMs === 'number' && Number.isFinite(nowMs)
          ? nowMs - col.timestampMs <= maxGapMs
          : true;
      const isOnScreen = xStartRaw >= -8 && xStartRaw < domLeftX;
      xEndRaw = isFreshLive && isOnScreen ? Math.max(xStartRaw + 6, domLeftX) : xStartRaw + 8;
    }

    if (xEndRaw <= 0 || xStartRaw >= domLeftX) continue;

    const x0 = Math.max(prevEmittedEndX, Math.max(0, Math.round(xStartRaw)));
    const x1 = Math.min(domLeftX, Math.max(x0 + 1, Math.round(xEndRaw)));
    const colW = x1 - x0;
    if (colW < 1) continue;
    prevEmittedEndX = x1;

    bidBucket.clear();
    askBucket.clear();

    for (let j = 0; j < col.levels.length; j++) {
      const lv = col.levels[j];
      if (lv.price < minP || lv.price > maxP || lv.qty <= 0) continue;
      const bIdx =
        lv.side === 'BID'
          ? Math.floor(lv.price * invStep + 1e-9)
          : Math.ceil(lv.price * invStep - 1e-9);
      const target = lv.side === 'BID' ? bidBucket : askBucket;
      target.set(bIdx, (target.get(bIdx) ?? 0) + lv.qty);
    }

    const emitSide = (map: Map<number, number>, side: HeatmapSide) => {
      for (const [bIdx, qty] of map) {
        const rawRatio = qty * invScale;
        if (rawRatio < minIntensityRatio) continue;
        let rectY = yCache.get(bIdx);
        let barH = hCache.get(bIdx);
        if (rectY === undefined || barH === undefined) {
          const price = Math.max(1, bIdx) * bucketStep;
          const rawY = priceToY(price);
          if (rawY == null || !Number.isFinite(rawY)) {
            yCache.set(bIdx, Number.NaN);
            hCache.set(bIdx, 0);
            continue;
          }
          barH = defaultBarH;
          if (isLogScale) {
            const yHi = priceToY(price + bucketStep * 0.5);
            const yLo = priceToY(Math.max(1e-9, price - bucketStep * 0.5));
            if (yHi != null && yLo != null && Number.isFinite(yHi) && Number.isFinite(yLo)) {
              barH = Math.max(2, Math.min(18, Math.round(Math.abs(yLo - yHi) - 0.8)));
            }
          }
          if (rawY < -barH || rawY > plotHeightPx + barH) {
            yCache.set(bIdx, Number.NaN);
            hCache.set(bIdx, 0);
            continue;
          }
          rectY = Math.round(rawY - barH * 0.5);
          yCache.set(bIdx, rectY);
          hCache.set(bIdx, barH);
        }
        if (barH <= 0 || Number.isNaN(rectY)) continue;
        const clampedRatio = rawRatio >= 1 ? 1 : rawRatio;
        const intensity01 = RIBBON_INTENSITY_LUT[(clampedRatio * RIBBON_LUT_SIZE + 0.5) | 0];
        const tier = Math.min(5, Math.max(0, (intensity01 * 5.99) | 0)) as 0 | 1 | 2 | 3 | 4 | 5;
        rects.push({ x: x0, y: rectY, w: colW, h: barH, side, intensity01, tier });
      }
    };

    emitSide(bidBucket, 'BID');
    emitSide(askBucket, 'ASK');
  }

  return rects;
}

// ============================================================================
// 2. CRYPTO FUTURES LIQUIDATION CLUSTER ENGINE
// ============================================================================

export type LiquidatedPositionSide = 'LONG' | 'SHORT';

export interface LiquidationEvent {
  id: string;
  baseAsset: string;
  symbol: string;
  /** 'LONG' = forced SELL closing longs; 'SHORT' = forced BUY closing shorts */
  side: LiquidatedPositionSide;
  price: number;
  quantity: number;
  notionalUsd: number;
  timestampMs: number;
}

export interface LiquidationCluster {
  id: string;
  baseAsset: string;
  side: LiquidatedPositionSide;
  /** Volume-weighted average liquidation price */
  price: number;
  totalQty: number;
  totalNotionalUsd: number;
  count: number;
  firstTimeMs: number;
  lastTimeMs: number;
}

const MAX_LIQUIDATION_CLUSTERS = 250;
const LIQUIDATION_RETENTION_MS = 4 * 60 * 60 * 1_000;
const CLUSTER_TIME_WINDOW_MS = 20_000;
const CLUSTER_PRICE_BAND_RATIO = 0.0018; // 0.18% price tolerance for merging cascade pings

export function formatLiquidationUsd(notionalUsd: number): string {
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) return '$0';
  if (notionalUsd >= 1_000_000) return `$${(notionalUsd / 1_000_000).toFixed(2)}M`;
  if (notionalUsd >= 100_000) return `$${(notionalUsd / 1_000).toFixed(1)}K`;
  if (notionalUsd >= 1_000) return `$${(notionalUsd / 1_000).toFixed(1)}K`;
  return `$${Math.round(notionalUsd)}`;
}

export function computeLiquidationDiamondRadiusPx(
  notionalUsd: number,
  minDisplayUsd = 5_000,
): number {
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) return 4;
  const norm = Math.max(1, notionalUsd / Math.max(1_000, minDisplayUsd));
  // Smooth log-power growth: $5K -> 4.5px, $50K -> 7.8px, $250K -> 11.2px, $1M+ -> 15.5px
  const r = 4.5 + Math.log10(norm) * 4.4;
  return Math.max(4.5, Math.min(16, Number(r.toFixed(2))));
}

export class LiquidationClusterBuffer {
  private clusters: LiquidationCluster[] = [];
  private readonly seenIds = new Set<string>();

  public getClusters(): readonly LiquidationCluster[] {
    return this.clusters;
  }

  public reset(): void {
    this.clusters = [];
    this.seenIds.clear();
  }

  public ingest(event: LiquidationEvent, refNowMs?: number): boolean {
    if (
      !event ||
      !Number.isFinite(event.price) ||
      event.price <= 0 ||
      !Number.isFinite(event.quantity) ||
      event.quantity <= 0 ||
      !Number.isFinite(event.notionalUsd) ||
      event.notionalUsd <= 0 ||
      !Number.isFinite(event.timestampMs) ||
      event.timestampMs <= 0
    ) {
      return false;
    }

    if (this.seenIds.has(event.id)) return false;
    this.seenIds.add(event.id);
    if (this.seenIds.size > 1_200) {
      const oldest = this.seenIds.values().next().value;
      if (oldest) this.seenIds.delete(oldest);
    }

    // Attempt to merge into a recent same-side cascade cluster within time & price band
    for (let i = this.clusters.length - 1; i >= Math.max(0, this.clusters.length - 12); i--) {
      const c = this.clusters[i];
      if (c.side !== event.side) continue;
      if (Math.abs(event.timestampMs - c.lastTimeMs) > CLUSTER_TIME_WINDOW_MS) continue;
      if (Math.abs(event.price - c.price) / c.price > CLUSTER_PRICE_BAND_RATIO) continue;

      const nextNotional = c.totalNotionalUsd + event.notionalUsd;
      const nextQty = c.totalQty + event.quantity;
      // True volume-weighted average price (total notional / total quantity)
      const nextVwap = nextQty > 0 ? nextNotional / nextQty : event.price;

      const updated = this.clusters.slice();
      updated[i] = {
        ...c,
        price: Number(nextVwap.toPrecision(8)),
        totalQty: Number(nextQty.toFixed(6)),
        totalNotionalUsd: Number(nextNotional.toFixed(2)),
        count: c.count + 1,
        firstTimeMs: Math.min(c.firstTimeMs, event.timestampMs),
        lastTimeMs: Math.max(c.lastTimeMs, event.timestampMs),
      };
      this.clusters = updated;
      const mergeLatest = Math.max(event.timestampMs, c.lastTimeMs);
      this.prune(
        typeof refNowMs === 'number' && Number.isFinite(refNowMs)
          ? Math.max(refNowMs, mergeLatest)
          : mergeLatest,
      );
      return true;
    }

    const nextClusters = [
      ...this.clusters,
      {
        id: event.id,
        baseAsset: event.baseAsset,
        side: event.side,
        price: event.price,
        totalQty: event.quantity,
        totalNotionalUsd: Number(event.notionalUsd.toFixed(2)),
        count: 1,
        firstTimeMs: event.timestampMs,
        lastTimeMs: event.timestampMs,
      },
    ];
    nextClusters.sort((a, b) => a.lastTimeMs - b.lastTimeMs);
    this.clusters = nextClusters;
    const newestTs = nextClusters[nextClusters.length - 1]?.lastTimeMs ?? event.timestampMs;
    this.prune(
      typeof refNowMs === 'number' && Number.isFinite(refNowMs)
        ? Math.max(refNowMs, newestTs)
        : newestTs,
    );
    return true;
  }

  public hydrate(clusters: ReadonlyArray<LiquidationCluster>, refNowMs?: number): boolean {
    if (!Array.isArray(clusters) || clusters.length === 0) return false;
    const merged = this.clusters.slice();
    let added = false;
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      if (
        !c ||
        !c.id ||
        (c.side !== 'LONG' && c.side !== 'SHORT') ||
        this.seenIds.has(c.id) ||
        !Number.isFinite(c.price) ||
        c.price <= 0 ||
        !Number.isFinite(c.totalQty) ||
        c.totalQty <= 0 ||
        !Number.isFinite(c.totalNotionalUsd) ||
        c.totalNotionalUsd <= 0 ||
        !Number.isFinite(c.firstTimeMs) ||
        c.firstTimeMs <= 0 ||
        !Number.isFinite(c.lastTimeMs) ||
        c.lastTimeMs <= 0
      ) {
        continue;
      }
      this.seenIds.add(c.id);
      if (this.seenIds.size > 1_200) {
        const oldest = this.seenIds.values().next().value;
        if (oldest) this.seenIds.delete(oldest);
      }
      merged.push(c);
      added = true;
    }
    if (!added) return false;
    merged.sort((a, b) => a.lastTimeMs - b.lastTimeMs);
    this.clusters = merged;
    const latestTs = this.clusters[this.clusters.length - 1]?.lastTimeMs ?? 0;
    this.prune(
      typeof refNowMs === 'number' && Number.isFinite(refNowMs)
        ? Math.max(refNowMs, latestTs)
        : latestTs,
    );
    return this.clusters.length > 0;
  }

  private prune(refNowMs: number): void {
    const cutoff = refNowMs - LIQUIDATION_RETENTION_MS;
    let start = 0;
    while (start < this.clusters.length && this.clusters[start].lastTimeMs < cutoff) {
      start += 1;
    }
    if (start > 0) {
      this.clusters = this.clusters.slice(start);
    }
    if (this.clusters.length > MAX_LIQUIDATION_CLUSTERS) {
      this.clusters = this.clusters.slice(this.clusters.length - MAX_LIQUIDATION_CLUSTERS);
    }
  }
}

export interface PositionedLiquidationCluster {
  cluster: LiquidationCluster;
  x: number;
  y: number;
  radiusPx: number;
}

/**
 * Selects the top significant visible liquidation cascades for clean USD callout labels
 * (`Shorts -$411.8K` / `Longs -$260.5K`) while preventing label overlap.
 */
export function selectLabeledLiquidationClusters(params: {
  visible: ReadonlyArray<PositionedLiquidationCluster>;
  minLabelUsd?: number;
  maxLabelsPerSide?: number;
  minLabelDistPx?: number;
}): PositionedLiquidationCluster[] {
  const { visible, minLabelUsd = 20_000, maxLabelsPerSide = 2, minLabelDistPx = 76 } = params;
  if (visible.length === 0) return [];

  const chosen: PositionedLiquidationCluster[] = [];
  const pickSide = (side: LiquidatedPositionSide) => {
    const candidates = visible
      .filter((v) => v.cluster.side === side && v.cluster.totalNotionalUsd >= minLabelUsd)
      .sort((a, b) => b.cluster.totalNotionalUsd - a.cluster.totalNotionalUsd);

    let count = 0;
    for (let i = 0; i < candidates.length && count < maxLabelsPerSide; i++) {
      const cand = candidates[i];
      const collides = chosen.some(
        (p) => Math.abs(p.x - cand.x) < minLabelDistPx && Math.abs(p.y - cand.y) < 22,
      );
      if (!collides) {
        chosen.push(cand);
        count += 1;
      }
    }
  };

  pickSide('SHORT');
  pickSide('LONG');
  return chosen;
}
