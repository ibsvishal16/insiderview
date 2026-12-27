/**
 * TradingView-Style Price Scale Engine.
 *
 * Features:
 * - Normal, Logarithmic, Percentage, and IndexedTo100 modes
 * - Auto-scaling with configurable top/bottom margins + manual range locking (`setVisibleRange`)
 * - Institutional step harmonization (`[1, 2, 2.5, 5]` * 10^n) for clean round axis ticks
 * - Inverted scale support and precision-aware price formatting
 */

import {
  PriceScaleMode,
  type IPriceScaleApi,
  type IRange,
  type PriceFormatOptions,
  type PriceScaleOptions,
} from './types';

export interface PriceTickMark {
  price: number;
  y: number;
  label: string;
}

const NICE_STEP_FACTORS = [1, 2, 2.5, 5, 10];
const LOG_WIDE_TICK_MULTIPLIERS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8];
const LOG_MIN_EPSILON = 1e-9;

function toLogSpace(val: number): number {
  const safe = Number.isFinite(val) && val > LOG_MIN_EPSILON ? val : LOG_MIN_EPSILON;
  return Math.log10(safe);
}

function fromLogSpace(logVal: number): number {
  if (!Number.isFinite(logVal)) return LOG_MIN_EPSILON;
  return Math.pow(10, Math.max(-15, Math.min(15, logVal)));
}

export class PriceScaleModel implements IPriceScaleApi {
  public readonly id: string;
  private opts: Required<
    Pick<
      PriceScaleOptions,
      | 'visible'
      | 'autoScale'
      | 'mode'
      | 'invertScale'
      | 'alignLabels'
      | 'borderVisible'
      | 'borderColor'
      | 'entireTextOnly'
      | 'ticksVisible'
      | 'minimumWidth'
      | 'tickMarkDensity'
      | 'labelAlign'
      | 'compactPadding'
    >
  > & {
    textColor?: string;
    scaleMargins: { top: number; bottom: number };
  };

  private minPrice = 0;
  private maxPrice = 100;
  private hasRange = false;
  private baseValue = 1; // Anchor for Percentage / IndexedTo100 modes
  private paneHeight = 400;
  private measuredWidth = 68;
  private priceFormat: PriceFormatOptions = { type: 'price', precision: 2, minMove: 0.01 };
  private readonly onChange: () => void;

  constructor(id: string, initial: Partial<PriceScaleOptions>, onChange: () => void) {
    this.id = id;
    this.onChange = onChange;
    this.opts = {
      visible: initial.visible ?? id === 'right',
      autoScale: initial.autoScale ?? true,
      mode: initial.mode ?? PriceScaleMode.Normal,
      invertScale: initial.invertScale ?? false,
      alignLabels: initial.alignLabels ?? true,
      borderVisible: initial.borderVisible ?? true,
      borderColor: initial.borderColor ?? '#1C2230',
      textColor: initial.textColor,
      entireTextOnly: initial.entireTextOnly ?? true,
      ticksVisible: initial.ticksVisible ?? false,
      minimumWidth: initial.minimumWidth ?? 68,
      tickMarkDensity: initial.tickMarkDensity ?? 4.2,
      labelAlign: initial.labelAlign ?? 'inner',
      compactPadding: initial.compactPadding ?? false,
      scaleMargins: (() => {
        let top = Number.isFinite(initial.scaleMargins?.top)
          ? Math.max(0, Math.min(0.95, initial.scaleMargins!.top))
          : 0.12;
        let bottom = Number.isFinite(initial.scaleMargins?.bottom)
          ? Math.max(0, Math.min(0.95, initial.scaleMargins!.bottom))
          : 0.10;
        if (top + bottom > 0.95) {
          const k = 0.95 / (top + bottom);
          top *= k;
          bottom *= k;
        }
        return { top, bottom };
      })(),
    };
    const minFloor = this.opts.compactPadding ? 44 : 56;
    this.measuredWidth = this.opts.visible ? Math.max(minFloor, this.opts.minimumWidth) : 0;
  }

  public applyOptions(options: Partial<PriceScaleOptions>): void {
    if (!options) return;
    if (typeof options.visible === 'boolean') this.opts.visible = options.visible;
    if (typeof options.autoScale === 'boolean') this.opts.autoScale = options.autoScale;
    if (typeof options.mode === 'number') {
      this.opts.mode = options.mode;
      if (
        this.opts.mode === PriceScaleMode.Logarithmic &&
        this.hasRange &&
        this.maxPrice > 0 &&
        this.minPrice <= 0
      ) {
        this.minPrice = Math.max(LOG_MIN_EPSILON, this.maxPrice * 1e-4);
      }
    }
    if (typeof options.invertScale === 'boolean') this.opts.invertScale = options.invertScale;
    if (typeof options.alignLabels === 'boolean') this.opts.alignLabels = options.alignLabels;
    if (typeof options.borderVisible === 'boolean') this.opts.borderVisible = options.borderVisible;
    if (typeof options.borderColor === 'string') this.opts.borderColor = options.borderColor;
    if (typeof options.textColor === 'string') this.opts.textColor = options.textColor;
    if (typeof options.entireTextOnly === 'boolean') this.opts.entireTextOnly = options.entireTextOnly;
    if (typeof options.ticksVisible === 'boolean') this.opts.ticksVisible = options.ticksVisible;
    const prevMinW = this.opts.minimumWidth;
    const prevCompact = this.opts.compactPadding;
    if (typeof options.minimumWidth === 'number' && Number.isFinite(options.minimumWidth)) {
      this.opts.minimumWidth = Math.max(0, options.minimumWidth);
    }
    if (typeof options.tickMarkDensity === 'number' && Number.isFinite(options.tickMarkDensity)) {
      this.opts.tickMarkDensity = Math.max(0.5, options.tickMarkDensity);
    }
    if (options.labelAlign === 'edge' || options.labelAlign === 'inner') {
      this.opts.labelAlign = options.labelAlign;
    }
    if (typeof options.compactPadding === 'boolean') {
      this.opts.compactPadding = options.compactPadding;
    }
    if (options.scaleMargins) {
      let top = Number.isFinite(options.scaleMargins.top)
        ? Math.max(0, Math.min(0.95, options.scaleMargins.top))
        : this.opts.scaleMargins.top;
      let bottom = Number.isFinite(options.scaleMargins.bottom)
        ? Math.max(0, Math.min(0.95, options.scaleMargins.bottom))
        : this.opts.scaleMargins.bottom;
      if (top + bottom > 0.95) {
        const k = 0.95 / (top + bottom);
        top *= k;
        bottom *= k;
      }
      this.opts.scaleMargins = { top, bottom };
    }
    const minFloor = this.opts.compactPadding ? 44 : 56;
    const layoutWidthShrank =
      this.opts.compactPadding !== prevCompact || this.opts.minimumWidth < prevMinW;
    this.measuredWidth = this.opts.visible
      ? layoutWidthShrank
        ? Math.max(this.opts.minimumWidth, minFloor)
        : Math.max(this.measuredWidth, this.opts.minimumWidth, minFloor)
      : 0;
    this.onChange();
  }

  public options(): Readonly<PriceScaleOptions> {
    return {
      ...this.opts,
      scaleMargins: { ...this.opts.scaleMargins },
    };
  }

  public width(): number {
    const minFloor = this.opts.compactPadding ? 44 : 56;
    return this.opts.visible ? Math.max(this.measuredWidth, this.opts.minimumWidth, minFloor) : 0;
  }

  public setMeasuredWidth(w: number): void {
    if (!this.opts.visible) {
      this.measuredWidth = 0;
      return;
    }
    const minFloor = this.opts.compactPadding ? 44 : 56;
    this.measuredWidth = Math.max(this.opts.minimumWidth, minFloor, Math.ceil(w));
  }

  public setPaneHeight(height: number): void {
    if (Number.isFinite(height) && height > 0) {
      this.paneHeight = height;
    }
  }

  public getPaneHeight(): number {
    return this.paneHeight;
  }

  public setPriceFormat(format?: PriceFormatOptions): void {
    if (!format) return;
    this.priceFormat = { ...this.priceFormat, ...format };
  }

  public getPriceFormat(): Readonly<PriceFormatOptions> {
    return this.priceFormat;
  }

  public setAutoScale(on: boolean): void {
    this.opts.autoScale = on;
    this.onChange();
  }

  public isAutoScale(): boolean {
    return this.opts.autoScale;
  }

  public setBaseValue(val: number): void {
    if (Number.isFinite(val) && Math.abs(val) > 1e-12) {
      this.baseValue = val;
    }
  }

  public getBaseValue(): number {
    return this.baseValue;
  }

  private isEffectiveLogMode(): boolean {
    return (
      this.opts.mode === PriceScaleMode.Logarithmic &&
      this.minPrice > 0 &&
      this.maxPrice > 0
    );
  }

  public setVisibleRange(range: IRange<number>): void {
    if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;
    let lo = Math.min(range.from, range.to);
    let hi = Math.max(range.from, range.to);
    if (this.opts.mode === PriceScaleMode.Logarithmic && hi > 0 && lo <= 0) {
      lo = Math.max(LOG_MIN_EPSILON, hi * 1e-6);
    }
    if (hi - lo < 1e-12) {
      const pad = Math.max(Math.abs(lo) * 0.005, this.priceFormat.minMove ?? 0.01, 1e-6);
      lo -= pad;
      hi += pad;
      if (this.opts.mode === PriceScaleMode.Logarithmic && hi > 0 && lo <= 0) {
        lo = Math.max(LOG_MIN_EPSILON, hi * 1e-6);
      }
    }
    this.minPrice = lo;
    this.maxPrice = hi;
    this.hasRange = true;
    this.onChange();
  }

  public getVisibleRange(): IRange<number> | null {
    if (!this.hasRange) return null;
    return { from: this.minPrice, to: this.maxPrice };
  }

  /**
   * Shifts the visible price range vertically by `deltaYPx` screen pixels in transformed space
   * (exact linear shift in Regular/Percentage/Indexed100, exact geometric shift in Logarithmic mode,
   * automatically honoring `invertScale`).
   */
  public panByPixels(deltaYPx: number): boolean {
    if (!this.hasRange || this.paneHeight <= 0 || !Number.isFinite(deltaYPx) || deltaYPx === 0) {
      return false;
    }
    const tMin = this.toTransformed(this.minPrice);
    const tMax = this.toTransformed(this.maxPrice);
    const tSpan = tMax - tMin;
    if (!Number.isFinite(tSpan) || tSpan <= 0) return false;
    const dir = this.opts.invertScale ? -1 : 1;
    const tDelta = (deltaYPx / this.paneHeight) * tSpan * dir;
    let nextTMin = tMin + tDelta;
    let nextTMax = tMax + tDelta;
    if (this.isEffectiveLogMode()) {
      const clampedSpan = Math.min(20, tSpan);
      nextTMin = Math.max(-12, Math.min(12 - clampedSpan, nextTMin));
      nextTMax = nextTMin + clampedSpan;
    }
    const nextMin = this.fromTransformed(nextTMin);
    const nextMax = this.fromTransformed(nextTMax);
    if (!Number.isFinite(nextMin) || !Number.isFinite(nextMax) || !(nextMax > nextMin)) {
      return false;
    }
    this.minPrice = nextMin;
    this.maxPrice = nextMax;
    this.onChange();
    return true;
  }

  /**
   * Scales an initial visible range by `factor` around its transformed midpoint.
   * Preserves true geometric symmetry in Logarithmic mode and exact linear symmetry in Regular mode.
   */
  public scaleAroundRange(initialRange: IRange<number>, factor: number): boolean {
    if (
      !initialRange ||
      !Number.isFinite(initialRange.from) ||
      !Number.isFinite(initialRange.to) ||
      !Number.isFinite(factor) ||
      factor <= 0
    ) {
      return false;
    }
    const lo = Math.min(initialRange.from, initialRange.to);
    const hi = Math.max(initialRange.from, initialRange.to);
    if (!(hi > lo)) return false;

    const useLog = this.opts.mode === PriceScaleMode.Logarithmic && lo > LOG_MIN_EPSILON && hi > 0;
    let nextFrom: number;
    let nextTo: number;
    if (useLog) {
      const logLo = toLogSpace(lo);
      const logHi = toLogSpace(hi);
      const logMid = (logLo + logHi) * 0.5;
      const logHalf = Math.max(1e-6, Math.min(6, (logHi - logLo) * 0.5 * factor));
      nextFrom = Math.max(LOG_MIN_EPSILON, fromLogSpace(logMid - logHalf));
      nextTo = Math.max(nextFrom * (1 + 1e-9), fromLogSpace(logMid + logHalf));
    } else {
      const mid = (lo + hi) * 0.5;
      const half = Math.max(1e-9, (hi - lo) * 0.5 * factor);
      nextFrom = mid - half;
      nextTo = mid + half;
    }
    if (!Number.isFinite(nextFrom) || !Number.isFinite(nextTo) || !(nextTo > nextFrom)) {
      return false;
    }
    this.minPrice = nextFrom;
    this.maxPrice = nextTo;
    this.hasRange = true;
    this.onChange();
    return true;
  }

  /**
   * Update auto-scaled bounds from raw visible data min/max, applying configured top/bottom margins.
   */
  public updateAutoRange(dataMin: number, dataMax: number): void {
    if (!this.opts.autoScale) return;
    if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) return;

    let lo = Math.min(dataMin, dataMax);
    let hi = Math.max(dataMin, dataMax);
    if (hi - lo < 1e-12) {
      const pad = Math.max(Math.abs(lo) * 0.005, (this.priceFormat.minMove ?? 0.01) * 5, 1e-6);
      lo -= pad;
      hi += pad;
    }

    const topM = this.opts.scaleMargins.top;
    const botM = this.opts.scaleMargins.bottom;
    const usable = Math.max(0.1, 1 - topM - botM);

    if (this.opts.mode === PriceScaleMode.Logarithmic && hi > 0) {
      // Clamp non-positive lower bound (e.g. mixed series) safely above zero before log padding;
      // purely non-positive series (hi <= 0) gracefully fall back to linear space below.
      const safeLo = lo > LOG_MIN_EPSILON ? lo : Math.max(LOG_MIN_EPSILON, hi * 1e-4);
      const logLo = toLogSpace(safeLo);
      const logHi = toLogSpace(hi);
      const logSpan = Math.max(1e-9, logHi - logLo);
      const totalLogSpan = logSpan / usable;
      const paddedLogLo = logLo - totalLogSpan * botM;
      const paddedLogHi = logHi + totalLogSpan * topM;
      this.minPrice = Math.max(LOG_MIN_EPSILON, fromLogSpace(paddedLogLo));
      this.maxPrice = Math.max(this.minPrice * (1 + 1e-9), fromLogSpace(paddedLogHi));
    } else {
      const span = hi - lo;
      const totalSpan = span / usable;
      this.minPrice = lo - totalSpan * botM;
      this.maxPrice = hi + totalSpan * topM;
    }
    this.hasRange = true;
  }

  private toTransformed(price: number): number {
    if (this.isEffectiveLogMode()) {
      return toLogSpace(price);
    }
    if (this.opts.mode === PriceScaleMode.Percentage) {
      const denom = Math.abs(this.baseValue) > 1e-12 ? Math.abs(this.baseValue) : 1;
      return ((price - this.baseValue) / denom) * 100;
    }
    if (this.opts.mode === PriceScaleMode.IndexedTo100) {
      const denom = Math.abs(this.baseValue) > 1e-12 ? this.baseValue : 1;
      return (price / denom) * 100;
    }
    return price;
  }

  private fromTransformed(val: number): number {
    if (this.isEffectiveLogMode()) {
      return fromLogSpace(val);
    }
    if (this.opts.mode === PriceScaleMode.Percentage) {
      const denom = Math.abs(this.baseValue) > 1e-12 ? Math.abs(this.baseValue) : 1;
      return this.baseValue + (val / 100) * denom;
    }
    if (this.opts.mode === PriceScaleMode.IndexedTo100) {
      const denom = Math.abs(this.baseValue) > 1e-12 ? this.baseValue : 1;
      return (val / 100) * denom;
    }
    return val;
  }

  public priceToCoordinate(price: number): number | null {
    if (!this.hasRange || !Number.isFinite(price) || this.paneHeight <= 0) return null;
    const tMin = this.toTransformed(this.minPrice);
    const tMax = this.toTransformed(this.maxPrice);
    const span = tMax - tMin;
    if (!Number.isFinite(span) || Math.abs(span) < 1e-15) return this.paneHeight * 0.5;
    const tVal = this.toTransformed(price);
    const norm = (tVal - tMin) / span; // 0 = minPrice, 1 = maxPrice
    const y = this.opts.invertScale ? norm * this.paneHeight : (1 - norm) * this.paneHeight;
    return Number.isFinite(y) ? y : null;
  }

  public coordinateToPrice(y: number): number | null {
    if (!this.hasRange || !Number.isFinite(y) || this.paneHeight <= 0) return null;
    const tMin = this.toTransformed(this.minPrice);
    const tMax = this.toTransformed(this.maxPrice);
    const span = tMax - tMin;
    if (!Number.isFinite(span) || Math.abs(span) < 1e-15) return this.minPrice;
    const norm = this.opts.invertScale ? y / this.paneHeight : 1 - y / this.paneHeight;
    const price = this.fromTransformed(tMin + norm * span);
    return Number.isFinite(price) ? price : null;
  }

  public formatPrice(price: number): string {
    if (!Number.isFinite(price)) return '--';
    if (this.opts.mode === PriceScaleMode.Percentage) {
      const denom = Math.abs(this.baseValue) > 1e-12 ? Math.abs(this.baseValue) : 1;
      const pct = ((price - this.baseValue) / denom) * 100;
      if (Math.abs(pct) < 0.005) return '0.00%';
      return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`;
    }
    if (this.opts.mode === PriceScaleMode.IndexedTo100) {
      const denom = Math.abs(this.baseValue) > 1e-12 ? this.baseValue : 1;
      const idx = (price / denom) * 100;
      return idx.toFixed(2);
    }
    if (typeof this.priceFormat.formatter === 'function') {
      try {
        return this.priceFormat.formatter(price);
      } catch {
        // Fall through to precision formatting
      }
    }
    if (this.priceFormat.type === 'volume') {
      const abs = Math.abs(price);
      if (abs >= 1e9) return `${(price / 1e9).toFixed(2)}B`;
      if (abs >= 1e6) return `${(price / 1e6).toFixed(2)}M`;
      if (abs >= 1e3) return `${(price / 1e3).toFixed(1)}K`;
      return price.toFixed(0);
    }
    const prec =
      typeof this.priceFormat.precision === 'number' && Number.isFinite(this.priceFormat.precision)
        ? Math.max(0, Math.min(10, Math.round(this.priceFormat.precision)))
        : 2;
    const fixed = price.toFixed(prec);
    if (Math.abs(price) < 1000) {
      return fixed;
    }
    const dotIdx = fixed.indexOf('.');
    const intRaw = dotIdx >= 0 ? fixed.slice(0, dotIdx) : fixed;
    const fracPart = dotIdx >= 0 ? fixed.slice(dotIdx) : '';
    const isNeg = intRaw.startsWith('-');
    const digits = isNeg ? intRaw.slice(1) : intRaw;
    const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${isNeg ? '-' : ''}${grouped}${fracPart}`;
  }

  /**
   * Generate clean institutional price tick marks using `[1, 2, 2.5, 5] * 10^n` steps
   * (with round decade/sub-decade ticks in Logarithmic mode).
   */
  public computeTickMarks(fontSize = 11): PriceTickMark[] {
    if (!this.hasRange || this.paneHeight < 24) return [];

    const minPxSpacing = Math.max(52, fontSize * Math.max(4.2, this.opts.tickMarkDensity * 1.5));
    const targetTicks = Math.max(2, Math.min(14, Math.floor(this.paneHeight / minPxSpacing)));

    if (this.isEffectiveLogMode()) {
      const safeMin = Math.max(LOG_MIN_EPSILON, this.minPrice);
      const safeMax = Math.max(safeMin * (1 + 1e-9), this.maxPrice);
      const ratio = safeMax / safeMin;
      const ticks: PriceTickMark[] = [];

      if (ratio >= 2.0) {
        const minExp = Math.floor(Math.log10(safeMin));
        const maxExp = Math.ceil(Math.log10(safeMax));
        const candidates: number[] = [];
        for (let e = minExp; e <= maxExp && candidates.length < 200; e += 1) {
          const decade = Math.pow(10, e);
          for (const m of LOG_WIDE_TICK_MULTIPLIERS) {
            const p = m * decade;
            if (p >= safeMin && p <= safeMax) {
              candidates.push(p);
            }
          }
        }
        let lastAcceptedY: number | null = null;
        for (const price of candidates) {
          const y = this.priceToCoordinate(price);
          if (y === null || y < 8 || y > this.paneHeight - 8) continue;
          if (lastAcceptedY !== null && Math.abs(y - lastAcceptedY) < minPxSpacing) continue;
          ticks.push({ price, y, label: this.formatPrice(price) });
          lastAcceptedY = y;
        }
        if (ticks.length >= 2) return ticks;
      }

      // Tight intraday log ranges (ratio < 2): generate clean nice price increments projected via log10
      const linSpan = safeMax - safeMin;
      if (Number.isFinite(linSpan) && linSpan > 0) {
        const rawStep = linSpan / targetTicks;
        const exp = Math.floor(Math.log10(rawStep));
        const pow10 = Math.pow(10, exp);
        const frac = rawStep / pow10;
        let niceFactor = 10;
        for (const f of NICE_STEP_FACTORS) {
          if (f >= frac) {
            niceFactor = f;
            break;
          }
        }
        let step = niceFactor * pow10;
        const minMove =
          typeof this.priceFormat.minMove === 'number' && this.priceFormat.minMove > 0
            ? this.priceFormat.minMove
            : 0;
        if (minMove > 0 && step < minMove) step = minMove;
        const firstPrice = Math.ceil(safeMin / step) * step;
        const denseTicks: PriceTickMark[] = [];
        let lastAcceptedY: number | null = null;
        for (let i = 0; i < 40; i += 1) {
          const price = firstPrice + i * step;
          if (price > safeMax + step * 1e-6) break;
          if (price <= 0) continue;
          const y = this.priceToCoordinate(price);
          if (y === null || y < 8 || y > this.paneHeight - 8) continue;
          if (lastAcceptedY !== null && Math.abs(y - lastAcceptedY) < minPxSpacing * 0.85) continue;
          denseTicks.push({ price, y, label: this.formatPrice(price) });
          lastAcceptedY = y;
        }
        if (denseTicks.length > 0) return denseTicks;
      }
    }

    const tMin = this.toTransformed(this.minPrice);
    const tMax = this.toTransformed(this.maxPrice);
    const span = tMax - tMin;
    if (!Number.isFinite(span) || span <= 0) return [];

    const rawStep = span / targetTicks;
    const exp = Math.floor(Math.log10(rawStep));
    const pow10 = Math.pow(10, exp);
    const frac = rawStep / pow10;

    let niceFactor = 10;
    for (const f of NICE_STEP_FACTORS) {
      if (f >= frac) {
        niceFactor = f;
        break;
      }
    }
    let step = niceFactor * pow10;
    const minMove =
      this.opts.mode === PriceScaleMode.Normal &&
      typeof this.priceFormat.minMove === 'number' &&
      this.priceFormat.minMove > 0
        ? this.priceFormat.minMove
        : 0;
    if (minMove > 0 && step < minMove) {
      step = minMove;
    }

    const firstVal = Math.ceil(tMin / step) * step;
    const ticks: PriceTickMark[] = [];
    const maxIter = 40;
    for (let i = 0; i < maxIter; i += 1) {
      const tv = firstVal + i * step;
      if (tv > tMax + step * 1e-6) break;
      const price = this.fromTransformed(tv);
      const y = this.priceToCoordinate(price);
      if (y === null || y < 8 || y > this.paneHeight - 8) continue;
      ticks.push({
        price,
        y,
        label: this.formatPrice(price),
      });
    }
    return ticks;
  }
}
