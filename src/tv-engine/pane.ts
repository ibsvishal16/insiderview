/**
 * Multi-Pane Layout & Independent Price-Scale Manager.
 *
 * Supports Pane 0 (main price chart) + arbitrary oscillator sub-panes (RSI, MACD, CVD, Stoch)
 * with independent right/left/overlay price scales, explicit `setHeight`, and interactive divider resize.
 */

import { PriceScaleModel } from './price-scale';
import type { SeriesModel } from './series';
import type { IPaneApi, IPriceScaleApi, ISeriesApi, PriceScaleOptions, SeriesType, Time } from './types';

export class ChartPane implements IPaneApi {
  private index: number;
  private explicitHeight: number | null = null;
  private computedTop = 0;
  private computedHeight = 400;
  private readonly scales = new Map<string, PriceScaleModel>();
  private readonly seriesList: SeriesModel<SeriesType>[] = [];
  private readonly onChange: () => void;
  private readonly defaultRightOpts: Partial<PriceScaleOptions>;
  private readonly defaultLeftOpts: Partial<PriceScaleOptions>;

  constructor(
    index: number,
    defaultRightOpts: Partial<PriceScaleOptions>,
    defaultLeftOpts: Partial<PriceScaleOptions>,
    onChange: () => void,
  ) {
    this.index = index;
    this.defaultRightOpts = { ...defaultRightOpts };
    this.defaultLeftOpts = { ...defaultLeftOpts };
    this.onChange = onChange;

    this.scales.set(
      'right',
      new PriceScaleModel('right', { visible: true, ...this.defaultRightOpts }, this.onChange),
    );
    this.scales.set(
      'left',
      new PriceScaleModel('left', { visible: false, ...this.defaultLeftOpts }, this.onChange),
    );
  }

  public paneIndex(): number {
    return this.index;
  }

  public setIndex(nextIdx: number): void {
    this.index = nextIdx;
    for (const s of this.seriesList) {
      s.setPaneIndex(nextIdx);
    }
  }

  public getHeight(): number {
    return this.computedHeight;
  }

  public setHeight(height: number): void {
    if (!Number.isFinite(height) || height <= 0) return;
    this.explicitHeight = Math.max(60, Math.round(height));
    this.computedHeight = this.explicitHeight;
    this.syncScaleHeights();
    this.onChange();
  }

  public getExplicitHeight(): number | null {
    return this.explicitHeight;
  }

  public setLayoutBounds(top: number, height: number): void {
    this.computedTop = top;
    this.computedHeight = Math.max(40, height);
    this.syncScaleHeights();
  }

  public getTop(): number {
    return this.computedTop;
  }

  private syncScaleHeights(): void {
    for (const scale of this.scales.values()) {
      scale.setPaneHeight(this.computedHeight);
    }
  }

  public getOrCreatePriceScale(id: string): PriceScaleModel {
    const cleanId = id || 'right';
    let scale = this.scales.get(cleanId);
    if (!scale) {
      const isLeftOrRight = cleanId === 'left' || cleanId === 'right';
      scale = new PriceScaleModel(
        cleanId,
        {
          visible: isLeftOrRight ? cleanId === 'right' : false,
          autoScale: true,
          scaleMargins: cleanId === 'volume' ? { top: 0.8, bottom: 0 } : { top: 0.12, bottom: 0.10 },
        },
        this.onChange,
      );
      scale.setPaneHeight(this.computedHeight);
      this.scales.set(cleanId, scale);
    }
    return scale;
  }

  public priceScale(priceScaleId: string): IPriceScaleApi {
    return this.getOrCreatePriceScale(priceScaleId);
  }

  public getAllScales(): IterableIterator<PriceScaleModel> {
    return this.scales.values();
  }

  public addSeries(series: SeriesModel<SeriesType>): void {
    if (!this.seriesList.includes(series)) {
      this.seriesList.push(series);
    }
  }

  public removeSeries(series: SeriesModel<SeriesType>): boolean {
    const idx = this.seriesList.indexOf(series);
    if (idx >= 0) {
      this.seriesList.splice(idx, 1);
      return true;
    }
    return false;
  }

  public getSeriesModels(): readonly SeriesModel<SeriesType>[] {
    return this.seriesList;
  }

  public getSeries(): readonly ISeriesApi<SeriesType, Time>[] {
    return this.seriesList;
  }
}
