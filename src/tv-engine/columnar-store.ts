/**
 * High-Performance Columnar TypedArray Series Store (`Float64Array`).
 *
 * Stores 100,000+ OHLCV / line / histogram bars in contiguous Float64Arrays
 * for L1-cache-friendly min/max scans, O(log N) timestamp lookup, and O(1) live tail updates
 * with minimal JS heap allocation and GC pressure.
 */

import type { CandlestickData, HistogramData, LineData, SeriesType, Time } from './types';

export interface BarStyleOverride {
  color?: string;
  borderColor?: string;
  wickColor?: string;
  widthScale?: number;
}

export function normalizeTimeToSec(time: Time): number {
  if (typeof time === 'number') {
    return Number.isFinite(time) ? time : NaN;
  }
  if (typeof time === 'string') {
    const parsed = Date.parse(time);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : NaN;
  }
  if (time && typeof time === 'object' && 'year' in time && 'month' in time && 'day' in time) {
    return Math.floor(Date.UTC(time.year, time.month - 1, time.day) / 1000);
  }
  return NaN;
}

export class ColumnarSeriesStore {
  public readonly kind: SeriesType;
  public length = 0;
  private capacity = 0;

  public times: Float64Array = new Float64Array(0);
  public opens: Float64Array = new Float64Array(0);
  public highs: Float64Array = new Float64Array(0);
  public lows: Float64Array = new Float64Array(0);
  public closes: Float64Array = new Float64Array(0);

  /** Sparse per-index visual overrides (zero overhead when default series colors are used). */
  public styles = new Map<number, BarStyleOverride>();

  /** Lazily materialized snapshot for callers invoking `series.data()`. */
  private rawCache: Array<CandlestickData<Time> | LineData<Time> | HistogramData<Time>> | null = null;

  constructor(kind: SeriesType) {
    this.kind = kind;
  }

  public isOhlc(): boolean {
    return this.kind === 'Candlestick' || this.kind === 'Bar';
  }

  private ensureCapacity(required: number): void {
    if (required <= this.capacity) return;
    const nextCap = Math.max(256, required, this.capacity * 2);
    const grow = (src: Float64Array): Float64Array => {
      const dst = new Float64Array(nextCap);
      if (this.length > 0) {
        dst.set(src.subarray(0, this.length));
      }
      return dst;
    };
    this.times = grow(this.times);
    this.closes = grow(this.closes);
    if (this.isOhlc()) {
      this.opens = grow(this.opens);
      this.highs = grow(this.highs);
      this.lows = grow(this.lows);
    }
    this.capacity = nextCap;
  }

  public clear(): void {
    this.length = 0;
    this.styles.clear();
    this.rawCache = null;
  }

  public setData(items: readonly (CandlestickData<Time> | LineData<Time> | HistogramData<Time>)[]): void {
    this.styles.clear();
    this.rawCache = null;
    const n = items.length;
    if (n === 0) {
      this.length = 0;
      return;
    }

    this.ensureCapacity(n);
    const ohlc = this.isOhlc();
    let outIdx = 0;
    let lastTime = -Infinity;
    let needsSort = false;

    for (let i = 0; i < n; i += 1) {
      const raw = items[i];
      if (!raw) continue;
      const t = normalizeTimeToSec(raw.time);
      if (!Number.isFinite(t)) continue;
      if (t < lastTime) {
        needsSort = true;
        break;
      }

      if (ohlc) {
        const c = raw as CandlestickData<Time>;
        if (
          !Number.isFinite(c.open) ||
          !Number.isFinite(c.high) ||
          !Number.isFinite(c.low) ||
          !Number.isFinite(c.close)
        ) {
          continue;
        }
        // Collapse duplicate timestamp by overwriting prior slot (guarantees strict monotonicity)
        const targetIdx = t === lastTime && outIdx > 0 ? outIdx - 1 : outIdx;
        if (targetIdx === outIdx) outIdx += 1;
        lastTime = t;
        this.writeAt(targetIdx, t, c);
      } else {
        const pt = raw as LineData<Time> | HistogramData<Time>;
        if (!Number.isFinite(pt.value)) continue;
        const targetIdx = t === lastTime && outIdx > 0 ? outIdx - 1 : outIdx;
        if (targetIdx === outIdx) outIdx += 1;
        lastTime = t;
        this.writeAt(targetIdx, t, pt);
      }
    }

    if (!needsSort) {
      this.length = outIdx;
      return;
    }

    // Fallback when input timestamps are out of ascending order: deduplicate and sort ascending
    this.styles.clear();
    const deduped = new Map<number, CandlestickData<Time> | LineData<Time> | HistogramData<Time>>();
    for (let i = 0; i < n; i += 1) {
      const raw = items[i];
      if (!raw) continue;
      const t = normalizeTimeToSec(raw.time);
      if (!Number.isFinite(t)) continue;
      if (ohlc) {
        const c = raw as CandlestickData<Time>;
        if (
          !Number.isFinite(c.open) ||
          !Number.isFinite(c.high) ||
          !Number.isFinite(c.low) ||
          !Number.isFinite(c.close)
        ) {
          continue;
        }
        deduped.set(t, c);
      } else {
        const pt = raw as LineData<Time> | HistogramData<Time>;
        if (!Number.isFinite(pt.value)) continue;
        deduped.set(t, pt);
      }
    }

    const sortedEntries = Array.from(deduped.entries()).sort((a, b) => a[0] - b[0]);
    this.ensureCapacity(sortedEntries.length);
    for (let i = 0; i < sortedEntries.length; i += 1) {
      this.writeAt(i, sortedEntries[i][0], sortedEntries[i][1]);
    }
    this.length = sortedEntries.length;
  }

  /**
   * O(1) live tail update or append; inserts out-of-order timestamps at sorted position.
   * Returns `true` only when a new bar was appended at the right tail.
   */
  public update(item: CandlestickData<Time> | LineData<Time> | HistogramData<Time>): boolean {
    if (!item) return false;
    const t = normalizeTimeToSec(item.time);
    if (!Number.isFinite(t)) return false;

    const ohlc = this.isOhlc();
    if (ohlc) {
      const c = item as CandlestickData<Time>;
      if (
        !Number.isFinite(c.open) ||
        !Number.isFinite(c.high) ||
        !Number.isFinite(c.low) ||
        !Number.isFinite(c.close)
      ) {
        return false;
      }
    } else {
      const pt = item as LineData<Time> | HistogramData<Time>;
      if (!Number.isFinite(pt.value)) return false;
    }

    this.rawCache = null;

    if (this.length > 0) {
      const lastIdx = this.length - 1;
      const lastT = this.times[lastIdx];
      if (t === lastT) {
        this.writeAt(lastIdx, t, item);
        return false;
      }
      if (t < lastT) {
        const insertIdx = this.lowerBound(t);
        if (insertIdx < this.length && this.times[insertIdx] === t) {
          this.writeAt(insertIdx, t, item);
          return false;
        }
        // Out-of-order new bar: shift tail elements right and insert at sorted position
        const prevLen = this.length;
        this.ensureCapacity(prevLen + 1);
        this.times.copyWithin(insertIdx + 1, insertIdx, prevLen);
        this.closes.copyWithin(insertIdx + 1, insertIdx, prevLen);
        if (ohlc) {
          this.opens.copyWithin(insertIdx + 1, insertIdx, prevLen);
          this.highs.copyWithin(insertIdx + 1, insertIdx, prevLen);
          this.lows.copyWithin(insertIdx + 1, insertIdx, prevLen);
        }
        if (this.styles.size > 0) {
          const shifted: Array<[number, BarStyleOverride]> = [];
          for (const [idx, style] of this.styles.entries()) {
            if (idx >= insertIdx) {
              shifted.push([idx, style]);
            }
          }
          for (const [idx] of shifted) {
            this.styles.delete(idx);
          }
          for (const [idx, style] of shifted) {
            this.styles.set(idx + 1, style);
          }
        }
        this.length = prevLen + 1;
        this.writeAt(insertIdx, t, item);
        return false;
      }
    }

    // Append new bar at tail
    this.ensureCapacity(this.length + 1);
    const idx = this.length;
    this.length += 1;
    this.writeAt(idx, t, item);
    return true;
  }

  private writeAt(
    idx: number,
    t: number,
    item: CandlestickData<Time> | LineData<Time> | HistogramData<Time>,
  ): void {
    this.times[idx] = t;
    if (this.isOhlc()) {
      const c = item as CandlestickData<Time>;
      this.opens[idx] = c.open;
      this.highs[idx] = c.high;
      this.lows[idx] = c.low;
      this.closes[idx] = c.close;
      if (
        c.color !== undefined ||
        c.borderColor !== undefined ||
        c.wickColor !== undefined ||
        c.widthScale !== undefined
      ) {
        this.styles.set(idx, {
          color: c.color,
          borderColor: c.borderColor,
          wickColor: c.wickColor,
          widthScale: c.widthScale,
        });
      } else {
        this.styles.delete(idx);
      }
    } else {
      const pt = item as LineData<Time> | HistogramData<Time>;
      this.closes[idx] = pt.value;
      if (pt.color !== undefined) {
        this.styles.set(idx, { color: pt.color });
      } else {
        this.styles.delete(idx);
      }
    }
  }

  /** Binary search returning exact index for `timeSec`, or `-1` if not found. */
  public indexOfTime(timeSec: number): number {
    let lo = 0;
    let hi = this.length - 1;
    const times = this.times;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const mt = times[mid];
      if (mt === timeSec) return mid;
      if (mt < timeSec) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  /** First index `i` where `times[i] >= timeSec` (or `length`). */
  public lowerBound(timeSec: number): number {
    let lo = 0;
    let hi = this.length;
    const times = this.times;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (times[mid] < timeSec) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Last index `i` where `times[i] <= timeSec` (or `-1`). */
  public upperBoundInclusive(timeSec: number): number {
    let lo = 0;
    let hi = this.length;
    const times = this.times;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (times[mid] <= timeSec) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  /** Fast Float64Array min/max scan across inclusive index range `[startIdx, endIdx]`. */
  public getMinMaxInIndexRange(startIdx: number, endIdx: number): { min: number; max: number } | null {
    if (this.length === 0) return null;
    const lo = Math.max(0, startIdx);
    const hi = Math.min(this.length - 1, endIdx);
    if (lo > hi) return null;

    let min = Infinity;
    let max = -Infinity;
    if (this.isOhlc()) {
      const highs = this.highs;
      const lows = this.lows;
      for (let i = lo; i <= hi; i += 1) {
        const h = highs[i];
        const l = lows[i];
        if (h > max) max = h;
        if (l < min) min = l;
      }
    } else {
      const vals = this.closes;
      for (let i = lo; i <= hi; i += 1) {
        const v = vals[i];
        if (v > max) max = v;
        if (v < min) min = v;
      }
    }
    return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
  }

  public getItemAt(idx: number): CandlestickData<Time> | LineData<Time> | HistogramData<Time> | null {
    if (idx < 0 || idx >= this.length) return null;
    const st = this.styles.get(idx);
    if (this.isOhlc()) {
      const out: CandlestickData<Time> = {
        time: this.times[idx],
        open: this.opens[idx],
        high: this.highs[idx],
        low: this.lows[idx],
        close: this.closes[idx],
      };
      if (st?.color !== undefined) out.color = st.color;
      if (st?.borderColor !== undefined) out.borderColor = st.borderColor;
      if (st?.wickColor !== undefined) out.wickColor = st.wickColor;
      if (st?.widthScale !== undefined) out.widthScale = st.widthScale;
      return out;
    }
    const out: LineData<Time> = {
      time: this.times[idx],
      value: this.closes[idx],
    };
    if (st?.color !== undefined) out.color = st.color;
    return out;
  }

  public toArray(): readonly (CandlestickData<Time> | LineData<Time> | HistogramData<Time>)[] {
    if (this.rawCache) return this.rawCache;
    const arr = new Array<CandlestickData<Time> | LineData<Time> | HistogramData<Time>>(this.length);
    for (let i = 0; i < this.length; i += 1) {
      arr[i] = this.getItemAt(i)!;
    }
    this.rawCache = arr;
    return arr;
  }
}
