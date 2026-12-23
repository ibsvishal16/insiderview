/**
 * TradingView-Style Time Scale & Logical Coordinate Engine.
 *
 * Manages:
 * - Master sorted timestamp axis (`Float64Array`) across all series
 * - Exact bar-center coordinate projection (`logicalToCoordinate`, `coordinateToLogical`, `timeToCoordinate`, `coordinateToTime`)
 * - Smooth `barSpacing` / `rightOffset` / `setVisibleLogicalRange` / `fitContent`
 * - Calendar-aware adaptive bottom axis ticks (`Year`, `Month`, `DayOfMonth`, `Time`, `TimeWithSeconds`)
 */

import {
  TickMarkType,
  type IRange,
  type ITimeScaleApi,
  type LogicalRange,
  type Time,
  type TimeScaleOptions,
} from './types';
import { normalizeTimeToSec } from './columnar-store';

export interface TimeTickMark {
  index: number;
  timeSec: number;
  x: number;
  label: string;
  weight: TickMarkType;
  isMajor?: boolean;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function defaultFormatTickMark(timeSec: number, type: TickMarkType): string {
  const d = new Date(timeSec * 1000);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  if (type === TickMarkType.Year) return String(d.getUTCFullYear());
  if (type === TickMarkType.Month) return MONTH_NAMES[d.getUTCMonth()] ?? '';
  if (type === TickMarkType.DayOfMonth) return `${d.getUTCDate()}`;
  if (type === TickMarkType.TimeWithSeconds) {
    return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
  }
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

export class TimeScaleModel implements ITimeScaleApi<Time> {
  private opts: Required<
    Pick<
      TimeScaleOptions,
      | 'visible'
      | 'rightOffset'
      | 'barSpacing'
      | 'minBarSpacing'
      | 'maxBarSpacing'
      | 'fixLeftEdge'
      | 'fixRightEdge'
      | 'borderVisible'
      | 'borderColor'
      | 'timeVisible'
      | 'secondsVisible'
      | 'shiftVisibleRangeOnNewBar'
    >
  > & {
    tickMarkFormatter?: TimeScaleOptions['tickMarkFormatter'];
    timezoneOffsetResolver?: TimeScaleOptions['timezoneOffsetResolver'];
  };

  private plotWidth = 800;
  private axisHeight = 28;
  private masterTimes: Float64Array = new Float64Array(0);
  private logicalListeners = new Set<(range: LogicalRange | null) => void>();
  private timeListeners = new Set<(range: IRange<Time> | null) => void>();
  private lastNotifiedFrom = NaN;
  private lastNotifiedTo = NaN;
  private rangeNotifyPending = false;
  private readonly onChange: () => void;

  constructor(initial: Partial<TimeScaleOptions>, onChange: () => void) {
    this.onChange = onChange;
    this.opts = {
      visible: initial.visible ?? true,
      rightOffset: initial.rightOffset ?? 10,
      barSpacing: initial.barSpacing ?? 6,
      minBarSpacing: initial.minBarSpacing ?? 0.05,
      maxBarSpacing: initial.maxBarSpacing ?? 150,
      fixLeftEdge: initial.fixLeftEdge ?? false,
      fixRightEdge: initial.fixRightEdge ?? false,
      borderVisible: initial.borderVisible ?? true,
      borderColor: initial.borderColor ?? '#1C2230',
      timeVisible: initial.timeVisible ?? true,
      secondsVisible: initial.secondsVisible ?? false,
      shiftVisibleRangeOnNewBar: initial.shiftVisibleRangeOnNewBar ?? false,
      tickMarkFormatter: initial.tickMarkFormatter,
      timezoneOffsetResolver: initial.timezoneOffsetResolver,
    };
  }

  public applyOptions(options: Partial<TimeScaleOptions>): void {
    if (!options) return;
    if (typeof options.visible === 'boolean') this.opts.visible = options.visible;
    if (typeof options.rightOffset === 'number' && Number.isFinite(options.rightOffset)) {
      this.opts.rightOffset = options.rightOffset;
    }
    if (typeof options.minBarSpacing === 'number' && Number.isFinite(options.minBarSpacing)) {
      this.opts.minBarSpacing = Math.max(0.01, options.minBarSpacing);
    }
    if (typeof options.maxBarSpacing === 'number' && Number.isFinite(options.maxBarSpacing)) {
      this.opts.maxBarSpacing = Math.max(this.opts.minBarSpacing, options.maxBarSpacing);
    }
    if (typeof options.barSpacing === 'number' && Number.isFinite(options.barSpacing)) {
      this.opts.barSpacing = Math.max(
        this.opts.minBarSpacing,
        Math.min(this.opts.maxBarSpacing, options.barSpacing),
      );
    }
    if (typeof options.fixLeftEdge === 'boolean') this.opts.fixLeftEdge = options.fixLeftEdge;
    if (typeof options.fixRightEdge === 'boolean') this.opts.fixRightEdge = options.fixRightEdge;
    if (typeof options.borderVisible === 'boolean') this.opts.borderVisible = options.borderVisible;
    if (typeof options.borderColor === 'string') this.opts.borderColor = options.borderColor;
    if (typeof options.timeVisible === 'boolean') this.opts.timeVisible = options.timeVisible;
    if (typeof options.secondsVisible === 'boolean') this.opts.secondsVisible = options.secondsVisible;
    if (typeof options.shiftVisibleRangeOnNewBar === 'boolean') {
      this.opts.shiftVisibleRangeOnNewBar = options.shiftVisibleRangeOnNewBar;
    }
    if (options.tickMarkFormatter !== undefined) {
      this.opts.tickMarkFormatter = options.tickMarkFormatter;
    }
    if (options.timezoneOffsetResolver !== undefined) {
      this.opts.timezoneOffsetResolver = options.timezoneOffsetResolver;
    }
    this.clampScroll();
    this.notifyRangeChange();
    this.onChange();
  }

  public options(): Readonly<import('./types').ResolvedTimeScaleOptions> {
    return { ...this.opts };
  }

  public setPlotWidth(width: number): void {
    const safeW = Math.max(1, width);
    if (safeW !== this.plotWidth) {
      this.plotWidth = safeW;
      this.notifyRangeChange();
    }
  }

  public width(): number {
    return this.plotWidth;
  }

  public height(): number {
    return this.opts.visible ? this.axisHeight : 0;
  }

  public barCount(): number {
    return this.masterTimes.length;
  }

  public getMasterTimes(): Float64Array {
    return this.masterTimes;
  }

  public getTimeAt(index: number): number | null {
    if (index < 0 || index >= this.masterTimes.length) return null;
    return this.masterTimes[index];
  }

  /**
   * Rebuild the master sorted timestamp axis from active series stores.
   * Preserves `rightOffset` semantics cleanly on live bar append.
   */
  public setMasterTimes(times: Float64Array, wasLiveAppend = false): void {
    const prevLen = this.masterTimes.length;
    this.masterTimes = times;
    if (wasLiveAppend && prevLen > 0 && times.length > prevLen && !this.opts.shiftVisibleRangeOnNewBar) {
      // Preserve exact visible logical range [from, to] when shiftVisibleRangeOnNewBar is false
      this.opts.rightOffset -= times.length - prevLen;
    }
    this.clampScroll();
    this.notifyRangeChange();
  }

  public indexOfTime(timeSec: number): number {
    const arr = this.masterTimes;
    let lo = 0;
    let hi = arr.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const mt = arr[mid];
      if (mt === timeSec) return mid;
      if (mt < timeSec) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  private clampScroll(): void {
    if (this.opts.fixRightEdge && this.opts.rightOffset > 0) {
      this.opts.rightOffset = 0;
    }
    if (this.opts.fixLeftEdge && this.masterTimes.length > 0) {
      const barsVisible = this.plotWidth / Math.max(0.05, this.opts.barSpacing);
      const maxRight = Math.max(0, barsVisible - this.masterTimes.length);
      if (this.opts.rightOffset > maxRight) {
        this.opts.rightOffset = maxRight;
      }
    }
  }

  public logicalToCoordinate(logical: number): number | null {
    if (!Number.isFinite(logical) || this.masterTimes.length === 0) return null;
    const lastIdx = this.masterTimes.length - 1;
    const rightEdgeLogical = lastIdx + this.opts.rightOffset;
    // Right edge of bar `rightEdgeLogical` aligns to `plotWidth - 1`; bar center is -0.5 * barSpacing
    const x = this.plotWidth - 1 - (rightEdgeLogical - logical + 0.5) * this.opts.barSpacing;
    return Number.isFinite(x) ? x : null;
  }

  public coordinateToLogical(x: number): number | null {
    if (!Number.isFinite(x) || this.masterTimes.length === 0) return null;
    const lastIdx = this.masterTimes.length - 1;
    const rightEdgeLogical = lastIdx + this.opts.rightOffset;
    const logical = rightEdgeLogical + 0.5 - (this.plotWidth - 1 - x) / this.opts.barSpacing;
    return Number.isFinite(logical) ? logical : null;
  }

  public timeToCoordinate(time: Time): number | null {
    const tSec = normalizeTimeToSec(time);
    if (!Number.isFinite(tSec) || this.masterTimes.length === 0) return null;
    const idx = this.indexOfTime(tSec);
    if (idx >= 0) {
      return this.logicalToCoordinate(idx);
    }
    return null;
  }

  private getTypicalBarIntervalSec(): number {
    const arr = this.masterTimes;
    const n = arr.length;
    if (n < 2) return 60;
    const sampleCount = Math.min(16, n - 1);
    const diffs: number[] = [];
    for (let i = n - sampleCount; i < n; i += 1) {
      const d = arr[i] - arr[i - 1];
      if (d > 0 && Number.isFinite(d)) {
        diffs.push(d);
      }
    }
    if (diffs.length === 0) return 60;
    diffs.sort((a, b) => a - b);
    return diffs[diffs.length >> 1];
  }

  /**
   * O(log N) timestamp -> X coordinate mapping with smooth intra-bar interpolation
   * and left/right extrapolation beyond the dataset boundaries (for anchored tools,
   * future projections, and session profiles).
   */
  public timeToCoordinateExtrapolated(time: Time): number | null {
    const tSec = normalizeTimeToSec(time);
    const arr = this.masterTimes;
    const n = arr.length;
    if (!Number.isFinite(tSec) || n === 0) return null;
    if (n === 1) {
      return tSec === arr[0] ? this.logicalToCoordinate(0) : null;
    }

    if (tSec <= arr[0]) {
      if (tSec === arr[0]) return this.logicalToCoordinate(0);
      const step = this.getTypicalBarIntervalSec();
      return this.logicalToCoordinate((tSec - arr[0]) / step);
    }
    if (tSec >= arr[n - 1]) {
      if (tSec === arr[n - 1]) return this.logicalToCoordinate(n - 1);
      const step = this.getTypicalBarIntervalSec();
      return this.logicalToCoordinate(n - 1 + (tSec - arr[n - 1]) / step);
    }

    let lo = 0;
    let hi = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const mt = arr[mid];
      if (mt === tSec) return this.logicalToCoordinate(mid);
      if (mt < tSec) lo = mid + 1;
      else hi = mid - 1;
    }

    // Now hi < lo and arr[hi] < tSec < arr[lo]
    const leftT = arr[hi];
    const rightT = arr[lo];
    const frac = (tSec - leftT) / Math.max(1e-9, rightT - leftT);
    return this.logicalToCoordinate(hi + frac);
  }

  public coordinateToTime(x: number): Time | null {
    const logical = this.coordinateToLogical(x);
    if (logical === null) return null;
    const idx = Math.round(logical);
    if (idx < 0 || idx >= this.masterTimes.length) return null;
    return this.masterTimes[idx];
  }

  public getVisibleLogicalRange(): LogicalRange | null {
    if (this.masterTimes.length === 0 || this.plotWidth <= 0) return null;
    const lastIdx = this.masterTimes.length - 1;
    const to = lastIdx + this.opts.rightOffset;
    const barsVisible = this.plotWidth / Math.max(0.01, this.opts.barSpacing);
    const from = to - barsVisible;
    return { from, to };
  }

  public setVisibleLogicalRange(range: LogicalRange): void {
    if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;
    if (this.masterTimes.length === 0) return;
    const span = Math.max(1, range.to - range.from);
    const rawSpacing = this.plotWidth / span;
    const nextSpacing = Math.max(this.opts.minBarSpacing, Math.min(this.opts.maxBarSpacing, rawSpacing));
    const lastIdx = this.masterTimes.length - 1;
    this.opts.barSpacing = nextSpacing;
    this.opts.rightOffset = range.to - lastIdx;
    this.clampScroll();
    this.notifyRangeChange();
    this.onChange();
  }

  public getVisibleRange(): IRange<Time> | null {
    const lr = this.getVisibleLogicalRange();
    if (!lr || this.masterTimes.length === 0) return null;
    const lo = Math.max(0, Math.min(this.masterTimes.length - 1, Math.floor(lr.from)));
    const hi = Math.max(0, Math.min(this.masterTimes.length - 1, Math.ceil(lr.to)));
    return {
      from: this.masterTimes[lo],
      to: this.masterTimes[hi],
    };
  }

  public setVisibleRange(range: IRange<Time>): void {
    if (!range || this.masterTimes.length === 0) return;
    const fromSec = normalizeTimeToSec(range.from);
    const toSec = normalizeTimeToSec(range.to);
    if (!Number.isFinite(fromSec) || !Number.isFinite(toSec)) return;

    const arr = this.masterTimes;
    let lo = 0;
    let hi = arr.length - 1;
    while (lo < arr.length && arr[lo] < fromSec) lo += 1;
    while (hi > 0 && arr[hi] > toSec) hi -= 1;
    if (lo <= hi) {
      this.setVisibleLogicalRange({ from: lo - 0.5, to: hi + 0.5 });
    }
  }

  public fitContent(): void {
    if (this.masterTimes.length === 0) return;
    const n = this.masterTimes.length;
    const padRight = Math.min(12, Math.max(2, Math.round(n * 0.04)));
    this.setVisibleLogicalRange({ from: -0.5, to: n - 1 + padRight });
  }

  public resetDefaultRightEdge(defaultVisibleBars = 280, rightOffsetBars = 12): void {
    if (this.masterTimes.length === 0) return;
    const n = this.masterTimes.length;
    if (n <= defaultVisibleBars - rightOffsetBars) {
      this.fitContent();
      return;
    }
    const rightBar = n - 1 + rightOffsetBars;
    const leftBar = rightBar - (defaultVisibleBars - 1);
    this.setVisibleLogicalRange({ from: leftBar, to: rightBar });
  }

  public scrollToPosition(position: number): void {
    if (!Number.isFinite(position)) return;
    this.opts.rightOffset = position;
    this.clampScroll();
    this.notifyRangeChange();
    this.onChange();
  }

  public scrollToRealTime(): void {
    this.scrollToPosition(0);
  }

  public scrollPosition(): number {
    return this.opts.rightOffset;
  }

  public panByPixels(deltaX: number): number {
    if (!Number.isFinite(deltaX) || deltaX === 0) return 0;
    const prevOffset = this.opts.rightOffset;
    const deltaBars = deltaX / Math.max(0.05, this.opts.barSpacing);
    // Dragging right (deltaX > 0) moves bars right => decreases rightOffset;
    // Dragging left (deltaX < 0) moves bars left => increases rightOffset.
    this.opts.rightOffset -= deltaBars;
    this.clampScroll();
    const appliedOffsetDelta = prevOffset - this.opts.rightOffset;
    if (Math.abs(appliedOffsetDelta) < 1e-9) {
      return 0;
    }
    this.notifyRangeChange();
    this.onChange();
    return appliedOffsetDelta * Math.max(0.05, this.opts.barSpacing);
  }

  public zoomAroundCoordinate(factor: number, anchorX: number): void {
    if (!Number.isFinite(factor) || factor <= 0 || this.masterTimes.length === 0) return;
    const oldSpacing = this.opts.barSpacing;
    const nextSpacing = Math.max(
      this.opts.minBarSpacing,
      Math.min(this.opts.maxBarSpacing, oldSpacing * factor),
    );
    if (Math.abs(nextSpacing - oldSpacing) < 1e-5) return;

    const clampedX = Math.max(0, Math.min(this.plotWidth, anchorX));
    const lastIdx = this.masterTimes.length - 1;
    const logicalAtAnchor =
      this.coordinateToLogical(clampedX) ??
      lastIdx + this.opts.rightOffset + 0.5 - (this.plotWidth - 1 - clampedX) / oldSpacing;
    this.opts.barSpacing = nextSpacing;
    // Solve directly from logicalAtAnchor so x === plotWidth - 1 - (lastIdx + rightOffset - logical + 0.5) * barSpacing
    this.opts.rightOffset =
      logicalAtAnchor - lastIdx - 0.5 + (this.plotWidth - 1 - clampedX) / nextSpacing;
    this.clampScroll();
    this.notifyRangeChange();
    this.onChange();
  }

  public subscribeVisibleLogicalRangeChange(handler: (range: LogicalRange | null) => void): void {
    this.logicalListeners.add(handler);
  }

  public unsubscribeVisibleLogicalRangeChange(handler: (range: LogicalRange | null) => void): void {
    this.logicalListeners.delete(handler);
  }

  public subscribeVisibleTimeRangeChange(handler: (range: IRange<Time> | null) => void): void {
    this.timeListeners.add(handler);
  }

  public unsubscribeVisibleTimeRangeChange(handler: (range: IRange<Time> | null) => void): void {
    this.timeListeners.delete(handler);
  }

  private notifyRangeChange(): void {
    // Coalesce logical/time range notifications into a single frame-level emission
    // (matches TradingView lightweight-charts InvalidateMask semantics and avoids
    // intermediate subscriber storms during batched setData + setVisibleLogicalRange).
    this.rangeNotifyPending = true;
  }

  /**
   * Emit coalesced visible logical/time range notifications if the settled range changed.
   * Called once per animation frame inside InsiderviewChart.flushPaint().
   */
  public flushRangeNotifications(): void {
    if (!this.rangeNotifyPending) return;
    this.rangeNotifyPending = false;
    if (this.logicalListeners.size === 0 && this.timeListeners.size === 0) return;
    const lr = this.getVisibleLogicalRange();
    const nextFrom = lr ? lr.from : NaN;
    const nextTo = lr ? lr.to : NaN;
    if (
      (Number.isNaN(nextFrom) && Number.isNaN(this.lastNotifiedFrom)) ||
      (Math.abs(nextFrom - this.lastNotifiedFrom) < 1e-6 && Math.abs(nextTo - this.lastNotifiedTo) < 1e-6)
    ) {
      return;
    }
    this.lastNotifiedFrom = nextFrom;
    this.lastNotifiedTo = nextTo;

    for (const fn of this.logicalListeners) {
      try {
        fn(lr);
      } catch {
        // Isolate subscriber errors
      }
    }
    if (this.timeListeners.size > 0) {
      const tr = this.getVisibleRange();
      for (const fn of this.timeListeners) {
        try {
          fn(tr);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
  }

  /**
   * Compute non-overlapping TradingView-style round clock & calendar axis ticks for the visible window.
   * Snaps intraday labels to clean multiples (:00, :05, :10, :15, :30, 1h, 2h, 3h, 6h, 12h) in the
   * user's active timezone and bolds major calendar boundaries (Year, Month, Day, and full hours on sub-hourly zoom).
   */
  public computeTickMarks(locale = 'en-US'): TimeTickMark[] {
    const n = this.masterTimes.length;
    if (!this.opts.visible || n === 0 || this.plotWidth < 40) return [];
    const lr = this.getVisibleLogicalRange();
    if (!lr) return [];

    const startIdx = Math.max(0, Math.floor(lr.from) - 1);
    const endIdx = Math.min(n - 1, Math.ceil(lr.to) + 1);
    if (startIdx > endIdx) return [];

    const minLabelGapPx = 66;
    const typicalBarSec = this.getTypicalBarIntervalSec();
    const tzResolver = this.opts.timezoneOffsetResolver;

    // Fast constant-offset path ONLY when window < 90 days and start, midpoint, and end share identical DST offset
    const offsetStart = tzResolver ? tzResolver(this.masterTimes[startIdx]) : 0;
    const offsetEnd = tzResolver ? tzResolver(this.masterTimes[endIdx]) : 0;
    const midIdx = (startIdx + endIdx) >>> 1;
    const offsetMid = tzResolver ? tzResolver(this.masterTimes[midIdx]) : 0;
    const spanSec = this.masterTimes[endIdx] - this.masterTimes[startIdx];
    const constantOffset =
      !tzResolver || (spanSec < 90 * 86400 && offsetStart === offsetEnd && offsetStart === offsetMid);
    const getOffsetSec = (timeSec: number): number =>
      constantOffset ? offsetStart : tzResolver ? tzResolver(timeSec) : 0;

    // Choose TradingView clean clock step from visible pixel density
    const minSecPerTick =
      (minLabelGapPx / Math.max(0.05, this.opts.barSpacing)) * Math.max(1, typicalBarSec);
    const stepLadder =
      this.opts.secondsVisible && typicalBarSec < 60
        ? [5, 10, 15, 30, 60, 120, 180, 300, 360, 600, 900, 1800, 3600, 7200, 10800, 14400, 21600, 28800, 43200, 86400]
        : [60, 120, 180, 300, 360, 600, 900, 1800, 3600, 7200, 10800, 14400, 21600, 28800, 43200, 86400];
    const isStandardIntradayBar =
      typicalBarSec >= 1 && typicalBarSec < 86400 && 86400 % typicalBarSec === 0;
    let targetStepSec = 86400;
    for (const candStep of stepLadder) {
      if (candStep < minSecPerTick * 0.92) continue;
      if ((candStep === 180 || candStep === 360) && typicalBarSec !== 180) continue;
      if (isStandardIntradayBar && candStep < 86400 && candStep % typicalBarSec !== 0) continue;
      targetStepSec = candStep;
      break;
    }

    const isIntradayGrid = typicalBarSec < 86400 && targetStepSec < 86400;
    // Compute local phase mode across recent bars (immune to irregular close bar or DST boundary flips)
    const phaseCounts = new Map<number, number>();
    let baseUtcPhase = 0;
    if (isStandardIntradayBar && typicalBarSec >= 60) {
      const sampleStart = Math.max(startIdx, endIdx - 11);
      let bestPhase = 0;
      let bestCount = -1;
      for (let s = sampleStart; s <= endIdx; s += 1) {
        const st = this.masterTimes[s];
        const ph = (((st % typicalBarSec) + typicalBarSec) % typicalBarSec);
        const nextC = (phaseCounts.get(ph) ?? 0) + 1;
        phaseCounts.set(ph, nextC);
        if (nextC > bestCount) {
          bestCount = nextC;
          bestPhase = ph;
        }
      }
      baseUtcPhase = bestPhase;
    }

    interface ScoredTick extends TimeTickMark {
      priority: number;
    }

    const alignedCandidates: ScoredTick[] = [];
    const fallbackCandidates: ScoredTick[] = [];

    let prevYear = -1;
    let prevMonth = -1;
    let prevDay = -1;

    if (startIdx > 0) {
      const pt = this.masterTimes[startIdx - 1];
      const pd = new Date((pt + getOffsetSec(pt)) * 1000);
      prevYear = pd.getUTCFullYear();
      prevMonth = pd.getUTCMonth();
      prevDay = pd.getUTCDate();
    }

    const formatTick = (t: number, weight: TickMarkType): string => {
      const formatted = this.opts.tickMarkFormatter
        ? this.opts.tickMarkFormatter(t, weight, locale)
        : defaultFormatTickMark(t, weight);
      return formatted ?? defaultFormatTickMark(t, weight);
    };

    // Keep iteration bounded when heavily zoomed out while never skipping calendar rollovers
    const maxScanBars = 12_000;
    const scanStep = endIdx - startIdx > maxScanBars
      ? Math.max(1, Math.floor((endIdx - startIdx) / maxScanBars))
      : 1;

    for (let i = startIdx; i <= endIdx; i += scanStep) {
      const t = this.masterTimes[i];
      const x = this.logicalToCoordinate(i);

      const offSec = getOffsetSec(t);
      const d = new Date((t + offSec) * 1000);
      const yr = d.getUTCFullYear();
      const mo = d.getUTCMonth();
      const dy = d.getUTCDate();
      const hr = d.getUTCHours();
      const mn = d.getUTCMinutes();
      const sc = d.getUTCSeconds();
      const dow = d.getUTCDay();

      let weight: TickMarkType;
      let priority: number;
      let isMajor = false;
      let isCleanAligned = false;

      if (prevYear !== -1 && yr !== prevYear) {
        weight = TickMarkType.Year;
        priority = 0;
        isMajor = true;
        isCleanAligned = true;
      } else if (prevMonth !== -1 && mo !== prevMonth) {
        weight = TickMarkType.Month;
        priority = 1;
        isMajor = true;
        isCleanAligned = true;
      } else if (prevDay !== -1 && dy !== prevDay) {
        weight = TickMarkType.DayOfMonth;
        if (typicalBarSec < 86400) {
          // Day rollover on intraday chart (e.g. bold `22`, `23`)
          priority = 2;
          isMajor = true;
          isCleanAligned = true;
        } else {
          // Daily/Weekly chart: prioritize Mondays & clean month dates (1, 8, 15, 22)
          priority = dow === 1 || dy === 1 || dy === 8 || dy === 15 || dy === 22 ? 3 : 5;
          isCleanAligned = true;
        }
      } else {
        weight = this.opts.secondsVisible ? TickMarkType.TimeWithSeconds : TickMarkType.Time;
        const secOfDay = hr * 3600 + mn * 60 + sc;
        const localBarPhase =
          isStandardIntradayBar && typicalBarSec >= 60
            ? (((baseUtcPhase + offSec) % typicalBarSec) + typicalBarSec) % typicalBarSec
            : 0;
        const alignedStepRem =
          (((secOfDay - localBarPhase) % targetStepSec) + targetStepSec) % targetStepSec;
        const alignedHourRem = (((secOfDay - localBarPhase) % 3600) + 3600) % 3600;
        if (isIntradayGrid && alignedStepRem === 0) {
          isCleanAligned = true;
          if (alignedHourRem === 0) {
            priority = 3;
            isMajor = targetStepSec <= 1800; // Bold exact full hours (`07:00`, `12:00`) on 1m–30m zoom!
          } else {
            priority = 4;
          }
        } else {
          // Non-aligned intraday bar (used ONLY as fallback for Renko/Tick bars with non-clock timestamps)
          priority = alignedHourRem === 0 ? 5 : secOfDay % 900 === 0 ? 6 : secOfDay % 300 === 0 ? 7 : 8;
        }
      }

      prevYear = yr;
      prevMonth = mo;
      prevDay = dy;

      if (x === null || x < 22 || x > this.plotWidth - 22) continue;

      if (isCleanAligned) {
        const label = formatTick(t, weight);
        if (label) {
          alignedCandidates.push({ index: i, timeSec: t, x, label, weight, isMajor, priority });
        }
      } else if (fallbackCandidates.length < 400 || i % Math.max(1, Math.floor((endIdx - startIdx) / 200)) === 0) {
        const label = formatTick(t, weight);
        if (label) {
          fallbackCandidates.push({ index: i, timeSec: t, x, label, weight, isMajor, priority });
        }
      }
    }

    // Place clean clock-aligned ticks first; if synthetic Renko/Tick/75m bars leave wide gaps, fill gaps from fallbackCandidates
    const placed: TimeTickMark[] = [];
    const tryPlaceCandidates = (cands: ScoredTick[], gapPx: number) => {
      const sorted = [...cands].sort((a, b) => a.priority - b.priority || a.x - b.x);
      for (const cand of sorted) {
        let overlaps = false;
        for (const p of placed) {
          if (Math.abs(p.x - cand.x) < gapPx) {
            overlaps = true;
            break;
          }
        }
        if (!overlaps) {
          placed.push({
            index: cand.index,
            timeSec: cand.timeSec,
            x: cand.x,
            label: cand.label,
            weight: cand.weight,
            isMajor: cand.isMajor,
          });
        }
      }
    };

    tryPlaceCandidates(alignedCandidates, minLabelGapPx);
    const minExpectedTicks = Math.max(2, Math.floor(this.plotWidth / (minLabelGapPx * 3.2)));
    if (placed.length < minExpectedTicks && fallbackCandidates.length > 0) {
      tryPlaceCandidates(fallbackCandidates, minLabelGapPx);
    }
    placed.sort((a, b) => a.x - b.x);
    return placed;
  }
}
