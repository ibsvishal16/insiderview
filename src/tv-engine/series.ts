/**
 * Series Model, Price Lines, and Series Markers Plugin for Insiderview Chart Engine.
 */

import { ColumnarSeriesStore, normalizeTimeToSec } from './columnar-store';
import type { PriceScaleModel } from './price-scale';
import {
  LineStyle,
  PriceLineSource,
  type IPriceLine,
  type IPriceScaleApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type PriceLineOptions,
  type SeriesDataItemTypeMap,
  type SeriesMarker,
  type SeriesOptionsCommon,
  type SeriesType,
  type Time,
} from './types';

export class PriceLineModel implements IPriceLine {
  private opts: PriceLineOptions;
  private readonly onChange: () => void;

  constructor(options: PriceLineOptions, onChange: () => void) {
    this.opts = {
      lineWidth: 1,
      lineStyle: LineStyle.Solid,
      lineVisible: true,
      axisLabelVisible: true,
      ...options,
    };
    this.onChange = onChange;
  }

  public applyOptions(options: Partial<PriceLineOptions>): void {
    this.opts = { ...this.opts, ...options };
    this.onChange();
  }

  public options(): Readonly<PriceLineOptions> {
    return this.opts;
  }
}

export class SeriesModel<T extends SeriesType = SeriesType> implements ISeriesApi<T, Time> {
  public readonly kind: T;
  public readonly store: ColumnarSeriesStore;
  private opts: SeriesOptionsCommon;
  private lines: PriceLineModel[] = [];
  private seriesMarkers: SeriesMarker<Time>[] = [];
  private paneIdx: number;
  private readonly resolvePriceScale: (scaleId: string, paneIdx: number) => PriceScaleModel;
  private readonly onDataMutated: (
    series: SeriesModel<SeriesType>,
    wasLiveAppend: boolean,
    wasTailOnlyUpdate?: boolean,
  ) => void;
  private readonly onVisualChange: (tailOnly?: boolean) => void;

  constructor(
    kind: T,
    options: Partial<SeriesOptionsCommon>,
    paneIdx: number,
    resolvePriceScale: (scaleId: string, paneIdx: number) => PriceScaleModel,
    onDataMutated: (
      series: SeriesModel<SeriesType>,
      wasLiveAppend: boolean,
      wasTailOnlyUpdate?: boolean,
    ) => void,
    onVisualChange: (tailOnly?: boolean) => void,
  ) {
    this.kind = kind;
    this.store = new ColumnarSeriesStore(kind);
    this.paneIdx = paneIdx;
    this.resolvePriceScale = resolvePriceScale;
    this.onDataMutated = onDataMutated;
    this.onVisualChange = onVisualChange;

    this.opts = {
      visible: true,
      priceScaleId: 'right',
      priceLineVisible: kind === 'Candlestick' || kind === 'Bar' || kind === 'Line' || kind === 'Area' || kind === 'Baseline',
      priceLineSource: PriceLineSource.LastBar,
      priceLineWidth: 1,
      priceLineStyle: LineStyle.Dashed,
      lastValueVisible: kind !== 'Histogram',
      upColor: '#089981',
      downColor: '#F23645',
      borderVisible: true,
      borderUpColor: '#089981',
      borderDownColor: '#F23645',
      wickVisible: true,
      wickUpColor: '#089981',
      wickDownColor: '#F23645',
      color: '#2962FF',
      lineWidth: 2,
      lineStyle: LineStyle.Solid,
      topLineColor: '#089981',
      bottomLineColor: '#F23645',
      topFillColor1: 'rgba(8, 153, 129, 0.28)',
      topFillColor2: 'rgba(8, 153, 129, 0.04)',
      bottomFillColor1: 'rgba(242, 54, 69, 0.04)',
      bottomFillColor2: 'rgba(242, 54, 69, 0.28)',
      topColor: 'rgba(41, 98, 255, 0.28)',
      bottomColor: 'rgba(41, 98, 255, 0.02)',
      openVisible: true,
      thinBars: false,
      base: 0,
      ...options,
    };

    if (this.opts.priceFormat) {
      this.getPriceScaleModel().setPriceFormat(this.opts.priceFormat);
    }
    if (this.opts.scaleMargins) {
      this.getPriceScaleModel().applyOptions({ scaleMargins: this.opts.scaleMargins });
    }
  }

  public seriesType(): T {
    return this.kind;
  }

  public paneIndex(): number {
    return this.paneIdx;
  }

  public setPaneIndex(idx: number): void {
    this.paneIdx = idx;
  }

  public getPriceScaleId(): string {
    return this.opts.priceScaleId || 'right';
  }

  public getPriceScaleModel(): PriceScaleModel {
    return this.resolvePriceScale(this.getPriceScaleId(), this.paneIdx);
  }

  public priceScale(): IPriceScaleApi {
    return this.getPriceScaleModel();
  }

  public setData(data: readonly SeriesDataItemTypeMap<Time>[T][]): void {
    this.store.setData(Array.isArray(data) ? data : []);
    this.onDataMutated(this as SeriesModel<SeriesType>, false);
  }

  public update(bar: SeriesDataItemTypeMap<Time>[T]): void {
    if (!bar) return;
    const prevLength = this.store.length;
    const prevLastTime = prevLength > 0 ? this.store.times[prevLength - 1] : NaN;
    const barTimeSec = normalizeTimeToSec((bar as { time: Time }).time);
    const wasTailAppend = this.store.update(bar);
    const wasTailOnlyUpdate =
      !wasTailAppend &&
      this.store.length === prevLength &&
      prevLength > 0 &&
      Number.isFinite(barTimeSec) &&
      barTimeSec === prevLastTime;
    // Out-of-order historical inserts also mutate store.length without shifting the live right edge;
    // ensure master times rebuild cleanly while reserving `wasLiveAppend` strictly for tail appends.
    if (wasTailAppend || this.store.length !== prevLength || this.store.length > 0) {
      this.onDataMutated(this as SeriesModel<SeriesType>, wasTailAppend, wasTailOnlyUpdate);
    }
  }

  public data(): readonly SeriesDataItemTypeMap<Time>[T][] {
    return this.store.toArray() as readonly SeriesDataItemTypeMap<Time>[T][];
  }

  public applyOptions(options: Partial<SeriesOptionsCommon>): void {
    if (!options) return;
    const keys = Object.keys(options);
    if (keys.length === 0) return;
    // Short-circuit pure countdown/subText no-op ticks (0 repaints, 0 allocations)
    if (
      keys.length === 1 &&
      keys[0] === 'lastValueSubText' &&
      (this.opts.lastValueSubText ?? null) === (options.lastValueSubText ?? null)
    ) {
      return;
    }
    const prevScaleId = this.opts.priceScaleId;
    let tailOnly = true;
    for (const k of keys) {
      if (
        k !== 'priceLineColor' &&
        k !== 'priceLineVisible' &&
        k !== 'priceLineWidth' &&
        k !== 'priceLineStyle' &&
        k !== 'lastValueVisible' &&
        k !== 'lastValueSubText' &&
        k !== 'lastValueSubTextColor'
      ) {
        tailOnly = false;
        break;
      }
    }
    this.opts = {
      ...this.opts,
      ...options,
      ...(options.priceFormat
        ? { priceFormat: { ...(this.opts.priceFormat ?? {}), ...options.priceFormat } }
        : {}),
      ...(options.baseValue ? { baseValue: { ...options.baseValue } } : {}),
      ...(options.scaleMargins ? { scaleMargins: { ...options.scaleMargins } } : {}),
    };
    const scale = this.getPriceScaleModel();
    if (options.priceFormat) {
      scale.setPriceFormat(this.opts.priceFormat);
    }
    if (options.scaleMargins) {
      scale.applyOptions({ scaleMargins: options.scaleMargins });
    }
    if (prevScaleId !== this.opts.priceScaleId) {
      this.onDataMutated(this as SeriesModel<SeriesType>, false, false);
    } else {
      this.onVisualChange(tailOnly);
    }
  }

  public options(): Readonly<SeriesOptionsCommon> {
    return this.opts;
  }

  public priceToCoordinate(price: number): number | null {
    return this.getPriceScaleModel().priceToCoordinate(price);
  }

  public coordinateToPrice(coordinate: number): number | null {
    return this.getPriceScaleModel().coordinateToPrice(coordinate);
  }

  public createPriceLine(options: PriceLineOptions): IPriceLine {
    const line = new PriceLineModel(options, this.onVisualChange);
    this.lines.push(line);
    this.onVisualChange();
    return line;
  }

  public removePriceLine(line: IPriceLine): void {
    const idx = this.lines.indexOf(line as PriceLineModel);
    if (idx >= 0) {
      this.lines.splice(idx, 1);
      this.onVisualChange();
    }
  }

  public priceLines(): readonly IPriceLine[] {
    return this.lines;
  }

  public setInternalMarkers(markers: SeriesMarker<Time>[]): void {
    this.seriesMarkers = markers.slice();
    this.onVisualChange();
  }

  public getInternalMarkers(): readonly SeriesMarker<Time>[] {
    return this.seriesMarkers;
  }
}

export function createSeriesMarkers<TTime = Time>(
  series: ISeriesApi<SeriesType, TTime>,
  markers: SeriesMarker<TTime>[] = [],
): ISeriesMarkersPluginApi<TTime> {
  const model = series as unknown as SeriesModel<SeriesType>;
  if (typeof model?.setInternalMarkers === 'function') {
    model.setInternalMarkers(markers as unknown as SeriesMarker<Time>[]);
  }
  return {
    setMarkers(next: SeriesMarker<TTime>[]) {
      if (typeof model?.setInternalMarkers === 'function') {
        model.setInternalMarkers(next as unknown as SeriesMarker<Time>[]);
      }
    },
    markers() {
      return (typeof model?.getInternalMarkers === 'function'
        ? model.getInternalMarkers()
        : []) as readonly SeriesMarker<TTime>[];
    },
    detach() {
      if (typeof model?.setInternalMarkers === 'function') {
        model.setInternalMarkers([]);
      }
    },
  };
}
