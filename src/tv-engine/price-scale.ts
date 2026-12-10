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

function toLogSpace(val: number): number {
  if (val <= 0) return -30;
  return Math.log10(val);
}

function fromLogSpace(logVal: number): number {
  return Math.pow(10, Math.max(-30, Math.min(30, logVal)));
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
      tickMarkDensity: initial.tickMarkDensity ?? 2.2,
      scaleMargins: {
        top: initial.scaleMargins?.top ?? 0.1,
        bottom: initial.scaleMargins?.bottom ?? 0.08,
      },
    };
    this.measuredWidth = this.opts.visible ? Math.max(56, this.opts.minimumWidth) : 0;
  }

  public applyOptions(options: Partial<PriceScaleOptions>): void {
    if (!options) return;
    if (typeof options.visible === 'boolean') this.opts.visible = options.visible;
    if (typeof options.autoScale === 'boolean') this.opts.autoScale = options.autoScale;
    if (typeof options.mode === 'number') this.opts.mode = options.mode;
    if (typeof options.invertScale === 'boolean') this.opts.invertScale = options.invertScale;
    if (typeof options.alignLabels === 'boolean') this.opts.alignLabels = options.alignLabels;
    if (typeof options.borderVisible === 'boolean') this.opts.borderVisible = options.borderVisible;
    if (typeof options.borderColor === 'string') this.opts.borderColor = options.borderColor;
    if (typeof options.textColor === 'string') this.opts.textColor = options.textColor;
    if (typeof options.entireTextOnly === 'boolean') this.opts.entireTextOnly = options.entireTextOnly;
    if (typeof options.ticksVisible === 'boolean') this.opts.ticksVisible = options.ticksVisible;
    if (typeof options.minimumWidth === 'number' && Number.isFinite(options.minimumWidth)) {
      this.opts.minimumWidth = Math.max(0, options.minimumWidth);
    }
    if (typeof options.tickMarkDensity === 'number' && Number.isFinite(options.tickMarkDensity)) {
      this.opts.tickMarkDensity = Math.max(0.5, options.tickMarkDensity);
    }
    if (options.scaleMargins) {
      const top = Number.isFinite(options.scaleMargins.top)
        ? Math.max(0, Math.min(0.45, options.scaleMargins.top))
        : this.opts.scaleMargins.top;
      const bottom = Number.isFinite(options.scaleMargins.bottom)
        ? Math.max(0, Math.min(0.45, options.scaleMargins.bottom))
        : this.opts.scaleMargins.bottom;
      this.opts.scaleMargins = { top, bottom };
    }
    this.measuredWidth = this.opts.visible ? Math.max(this.measuredWidth, this.opts.minimumWidth, 56) : 0;
    this.onChange();
  }

  public options(): Readonly<PriceScaleOptions> {
    return {
      ...this.opts,
      scaleMargins: { ...this.opts.scaleMargins },
    };
  }

  public width(): number {
    return this.opts.visible ? Math.max(this.measuredWidth, this.opts.minimumWidth, 56) : 0;
  }

  public setMeasuredWidth(w: number): void {
    if (!this.opts.visible) {
      this.measuredWidth = 0;
      return;
    }
    this.measuredWidth = Math.max(this.opts.minimumWidth, Math.ceil(w));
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
    if (Number.isFinite(val) && val !== 0) {
      this.baseValue = val;
    }
  }

  public setVisibleRange(range: IRange<number>): void {
    if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;
    let lo = Math.min(range.from, range.to);
    let hi = Math.max(range.from, range.to);
    if (hi - lo < 1e-12) {
      const pad = Math.max(Math.abs(lo) * 0.005, this.priceFormat.minMove ?? 0.01, 1e-6);
      lo -= pad;
      hi += pad;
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

    if (this.opts.mode === PriceScaleMode.Logarithmic && lo > 0 && hi > 0) {
      const logLo = toLogSpace(lo);
      const logHi = toLogSpace(hi);
      const logSpan = Math.max(1e-9, logHi - logLo);
      const totalLogSpan = logSpan / usable;
      const paddedLogLo = logLo - totalLogSpan * botM;
      const paddedLogHi = logHi + totalLogSpan * topM;
      this.minPrice = fromLogSpace(paddedLogLo);
      this.maxPrice = fromLogSpace(paddedLogHi);
    } else {
      const span = hi - lo;
      const totalSpan = span / usable;
      this.minPrice = lo - totalSpan * botM;
      this.maxPrice = hi + totalSpan * topM;
    }
    this.hasRange = true;
  }

  private toTransformed(price: number): number {
    if (this.opts.mode === PriceScaleMode.Logarithmic) {
      return toLogSpace(price);
    }
    if (this.opts.mode === PriceScaleMode.Percentage) {
      return ((price - this.baseValue) / Math.abs(this.baseValue || 1)) * 100;
    }
    if (this.opts.mode === PriceScaleMode.IndexedTo100) {
      return (price / (this.baseValue || 1)) * 100;
    }
    return price;
  }

  private fromTransformed(val: number): number {
    if (this.opts.mode === PriceScaleMode.Logarithmic) {
      return fromLogSpace(val);
    }
    if (this.opts.mode === PriceScaleMode.Percentage) {
      return this.baseValue + (val / 100) * Math.abs(this.baseValue || 1);
    }
    if (this.opts.mode === PriceScaleMode.IndexedTo100) {
      return (val / 100) * (this.baseValue || 1);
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
      const pct = ((price - this.baseValue) / Math.abs(this.baseValue || 1)) * 100;
      return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
    }
    if (this.opts.mode === PriceScaleMode.IndexedTo100) {
      const idx = (price / (this.baseValue || 1)) * 100;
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
    return price.toFixed(prec);
  }

  /**
   * Generate clean institutional price tick marks using `[1, 2, 2.5, 5] * 10^n` steps.
   */
  public computeTickMarks(fontSize = 11): PriceTickMark[] {
    if (!this.hasRange || this.paneHeight < 24) return [];

    const minPxSpacing = Math.max(26, fontSize * Math.max(1.8, this.opts.tickMarkDensity * 1.4));
    const targetTicks = Math.max(2, Math.min(20, Math.floor(this.paneHeight / minPxSpacing)));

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
