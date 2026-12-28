/**
 * Insiderview Native TradingView-Style Chart Engine — Public Types & Constants.
 *
 * Zero-dependency, dual-layer High-DPI Canvas2D + Float64Array columnar architecture,
 * engineered for 100,000+ bars at 60–120 FPS and single-pass ATAS orderflow primitives.
 */

export type UTCTimestamp = number & { readonly __utcTimestampBrand?: unique symbol };
export interface BusinessDay {
  year: number;
  month: number;
  day: number;
}
export type Time = UTCTimestamp | number | string | BusinessDay;

export interface IRange<T> {
  from: T;
  to: T;
}

export type LogicalRange = IRange<number>;

export enum ColorType {
  Solid = 'solid',
  VerticalGradient = 'gradient',
}

export enum CrosshairMode {
  Normal = 0,
  Magnet = 1,
  Hidden = 2,
  MagnetOHLC = 3,
}

export enum LineStyle {
  Solid = 0,
  Dotted = 1,
  Dashed = 2,
  LargeDashed = 3,
  SparseDotted = 4,
}

export enum PriceLineSource {
  LastBar = 0,
  LastVisible = 1,
}

export enum PriceScaleMode {
  Normal = 0,
  Logarithmic = 1,
  Percentage = 2,
  IndexedTo100 = 3,
}

export enum TickMarkType {
  Year = 0,
  Month = 1,
  DayOfMonth = 2,
  Time = 3,
  TimeWithSeconds = 4,
}

export type SeriesType = 'Candlestick' | 'Bar' | 'Line' | 'Area' | 'Baseline' | 'Histogram';

export interface SeriesDefinition<T extends SeriesType> {
  readonly type: T;
}

export const CandlestickSeries: SeriesDefinition<'Candlestick'> = Object.freeze({ type: 'Candlestick' });
export const BarSeries: SeriesDefinition<'Bar'> = Object.freeze({ type: 'Bar' });
export const LineSeries: SeriesDefinition<'Line'> = Object.freeze({ type: 'Line' });
export const AreaSeries: SeriesDefinition<'Area'> = Object.freeze({ type: 'Area' });
export const BaselineSeries: SeriesDefinition<'Baseline'> = Object.freeze({ type: 'Baseline' });
export const HistogramSeries: SeriesDefinition<'Histogram'> = Object.freeze({ type: 'Histogram' });

export interface CandlestickData<TTime = Time> {
  time: TTime;
  open: number;
  high: number;
  low: number;
  close: number;
  color?: string;
  borderColor?: string;
  wickColor?: string;
  /** Optional Equivolume proportional body width multiplier (e.g., 0.35 .. 1.45) */
  widthScale?: number;
}

export type BarData<TTime = Time> = CandlestickData<TTime>;

export interface LineData<TTime = Time> {
  time: TTime;
  value: number;
  color?: string;
}

export type AreaData<TTime = Time> = LineData<TTime>;
export type BaselineData<TTime = Time> = LineData<TTime>;

export interface HistogramData<TTime = Time> {
  time: TTime;
  value: number;
  color?: string;
}

export type SeriesDataItemTypeMap<TTime = Time> = {
  Candlestick: CandlestickData<TTime>;
  Bar: BarData<TTime>;
  Line: LineData<TTime>;
  Area: AreaData<TTime>;
  Baseline: BaselineData<TTime>;
  Histogram: HistogramData<TTime>;
};

export interface SeriesMarker<TTime = Time> {
  time: TTime;
  position: 'aboveBar' | 'belowBar' | 'inBar';
  shape: 'circle' | 'square' | 'arrowUp' | 'arrowDown';
  color: string;
  text?: string;
  size?: number;
  id?: string;
}

export interface ISeriesMarkersPluginApi<TTime = Time> {
  setMarkers(markers: SeriesMarker<TTime>[]): void;
  markers(): readonly SeriesMarker<TTime>[];
  detach(): void;
}

export interface PriceFormatOptions {
  type?: 'price' | 'volume' | 'percent' | 'custom';
  precision?: number;
  minMove?: number;
  formatter?: (price: number) => string;
}

export interface SeriesOptionsCommon {
  visible?: boolean;
  priceScaleId?: string;
  priceLineVisible?: boolean;
  priceLineSource?: PriceLineSource;
  priceLineWidth?: number;
  priceLineColor?: string;
  priceLineStyle?: LineStyle;
  lastValueVisible?: boolean;
  /** Optional second-line countdown / status text rendered natively inside the unified live price pill. */
  lastValueSubText?: string | null;
  /** Optional override text color for `lastValueSubText` (defaults to subtle 86% contrast ink). */
  lastValueSubTextColor?: string;
  title?: string;
  priceFormat?: PriceFormatOptions;
  crosshairMarkerVisible?: boolean;
  crosshairMarkerRadius?: number;
  autoscaleInfoProvider?: unknown;
  // Candlestick / Bar options
  upColor?: string;
  downColor?: string;
  borderVisible?: boolean;
  borderColor?: string;
  borderUpColor?: string;
  borderDownColor?: string;
  wickVisible?: boolean;
  wickColor?: string;
  wickUpColor?: string;
  wickDownColor?: string;
  thinBars?: boolean;
  openVisible?: boolean;
  // Line / Area / Baseline / Histogram options
  color?: string;
  lineColor?: string;
  lineWidth?: number;
  lineStyle?: LineStyle;
  lineType?: number;
  /** When false, suppresses the connecting stroke (useful for dot-only plots like Parabolic SAR). */
  lineVisible?: boolean;
  /** Renders circular data-point markers at each visible bar (e.g. Parabolic SAR dots). */
  pointMarkersVisible?: boolean;
  /** Radius in CSS pixels for `pointMarkersVisible` dots (default ~2.2px). */
  pointMarkersRadius?: number;
  /** Excludes forward-projected series (e.g. Ichimoku Leading Spans) from distorting the master candle time axis. */
  excludeFromTimeScale?: boolean;
  topColor?: string;
  bottomColor?: string;
  topLineColor?: string;
  bottomLineColor?: string;
  topFillColor1?: string;
  topFillColor2?: string;
  bottomFillColor1?: string;
  bottomFillColor2?: string;
  baseValue?: { type: 'price'; price: number };
  base?: number;
  scaleMargins?: { top: number; bottom: number };
}

export type LineSeriesPartialOptions = Partial<SeriesOptionsCommon>;
export type HistogramSeriesPartialOptions = Partial<SeriesOptionsCommon>;

export interface PriceLineOptions {
  id?: string;
  price: number;
  color?: string;
  lineWidth?: number;
  lineStyle?: LineStyle;
  lineVisible?: boolean;
  axisLabelVisible?: boolean;
  axisLabelColor?: string;
  axisLabelTextColor?: string;
  title?: string;
}

export interface IPriceLine {
  applyOptions(options: Partial<PriceLineOptions>): void;
  options(): Readonly<PriceLineOptions>;
}

export interface PriceScaleOptions {
  visible?: boolean;
  autoScale?: boolean;
  mode?: PriceScaleMode;
  invertScale?: boolean;
  alignLabels?: boolean;
  borderVisible?: boolean;
  borderColor?: string;
  textColor?: string;
  entireTextOnly?: boolean;
  ticksVisible?: boolean;
  minimumWidth?: number;
  tickMarkDensity?: number;
  labelAlign?: 'inner' | 'edge';
  compactPadding?: boolean;
  scaleMargins?: { top: number; bottom: number };
}

export interface TimeScaleOptions {
  visible?: boolean;
  rightOffset?: number;
  barSpacing?: number;
  minBarSpacing?: number;
  maxBarSpacing?: number;
  fixLeftEdge?: boolean;
  fixRightEdge?: boolean;
  borderVisible?: boolean;
  borderColor?: string;
  timeVisible?: boolean;
  secondsVisible?: boolean;
  shiftVisibleRangeOnNewBar?: boolean;
  tickMarkFormatter?: (time: Time, tickMarkType: TickMarkType, locale: string) => string | null;
  /** Optional UTC offset in seconds for `timeSec` so axis ticks align to round clock multiples in active timezone */
  timezoneOffsetResolver?: (timeSec: number) => number;
}

export interface BackgroundOptions {
  type?: ColorType;
  color?: string;
  topColor?: string;
  bottomColor?: string;
}

export interface CrosshairLineOptions {
  visible?: boolean;
  labelVisible?: boolean;
  color?: string;
  width?: number;
  style?: LineStyle;
  labelBackgroundColor?: string;
}

export interface ChartOptions {
  width?: number;
  height?: number;
  autoSize?: boolean;
  layout?: {
    attributionLogo?: boolean;
    background?: BackgroundOptions;
    textColor?: string;
    fontFamily?: string;
    fontSize?: number;
    panes?: {
      enableResize?: boolean;
      separatorColor?: string;
      separatorHoverColor?: string;
    };
  };
  localization?: {
    locale?: string;
    timeFormatter?: (time: Time) => string;
    priceFormatter?: (price: number) => string;
  };
  grid?: {
    vertLines?: { color?: string; style?: LineStyle; visible?: boolean };
    horzLines?: { color?: string; style?: LineStyle; visible?: boolean };
  };
  crosshair?: {
    mode?: CrosshairMode;
    vertLine?: CrosshairLineOptions;
    horzLine?: CrosshairLineOptions;
  };
  leftPriceScale?: PriceScaleOptions;
  rightPriceScale?: PriceScaleOptions;
  timeScale?: TimeScaleOptions;
  handleScroll?:
    | boolean
    | {
        mouseWheel?: boolean;
        pressedMouseMove?: boolean;
        horzTouchDrag?: boolean;
        vertTouchDrag?: boolean;
      };
  handleScale?:
    | boolean
    | {
        axisPressedMouseMove?: boolean | { time?: boolean; price?: boolean };
        axisDoubleClickReset?: boolean | { time?: boolean; price?: boolean };
        mouseWheel?: boolean;
        pinch?: boolean;
      };
  kineticScroll?: {
    touch?: boolean;
    mouse?: boolean;
  };
}

export interface MouseEventParams<TTime = Time> {
  time?: TTime;
  logical?: number;
  point?: { x: number; y: number };
  paneIndex?: number;
  seriesData: Map<ISeriesApi<SeriesType, TTime>, unknown>;
  sourceEvent?: MouseEvent;
}

export interface IPriceScaleApi {
  applyOptions(options: Partial<PriceScaleOptions>): void;
  options(): Readonly<PriceScaleOptions>;
  width(): number;
  setVisibleRange(range: IRange<number>): void;
  getVisibleRange(): IRange<number> | null;
  setAutoScale(on: boolean): void;
  panByPixels?(deltaYPx: number): boolean;
  scaleAroundRange?(initialRange: IRange<number>, factor: number): boolean;
}

export interface ResolvedTimeScaleOptions extends TimeScaleOptions {
  visible: boolean;
  rightOffset: number;
  barSpacing: number;
  minBarSpacing: number;
  maxBarSpacing: number;
}

export interface ChartRenderStats {
  baseRedrawCount: number;
  mainRedrawCount: number;
  topRedrawCount: number;
  lastFrameMs: number;
  lastLodColumns: number;
  dirtyRectBlitCount?: number;
  lastDirtyAreaRatio?: number;
}

export interface ITimeScaleApi<TTime = Time> {
  applyOptions(options: Partial<TimeScaleOptions>): void;
  options(): Readonly<ResolvedTimeScaleOptions>;
  width(): number;
  height(): number;
  getVisibleLogicalRange(): LogicalRange | null;
  setVisibleLogicalRange(range: LogicalRange): void;
  getVisibleRange(): IRange<TTime> | null;
  setVisibleRange(range: IRange<TTime>): void;
  fitContent(): void;
  resetDefaultRightEdge?(defaultVisibleBars?: number, rightOffsetBars?: number): void;
  scrollToPosition(position: number, animated?: boolean): void;
  scrollToRealTime(): void;
  scrollPosition(): number;
  timeToCoordinate(time: TTime): number | null;
  timeToCoordinateExtrapolated?(time: TTime): number | null;
  coordinateToTime(x: number): TTime | null;
  logicalToCoordinate(logical: number): number | null;
  coordinateToLogical(x: number): number | null;
  panByPixels?(deltaX: number): number;
  zoomAroundCoordinate?(factor: number, anchorX: number): void;
  subscribeVisibleLogicalRangeChange(handler: (range: LogicalRange | null) => void): void;
  unsubscribeVisibleLogicalRangeChange(handler: (range: LogicalRange | null) => void): void;
  subscribeVisibleTimeRangeChange(handler: (range: IRange<TTime> | null) => void): void;
  unsubscribeVisibleTimeRangeChange(handler: (range: IRange<TTime> | null) => void): void;
}

export interface IPaneApi {
  paneIndex(): number;
  getHeight(): number;
  setHeight(height: number): void;
  priceScale(priceScaleId: string): IPriceScaleApi;
  getSeries(): readonly ISeriesApi<SeriesType, Time>[];
}

export interface ISeriesApi<T extends SeriesType = SeriesType, TTime = Time> {
  seriesType(): T;
  setData(data: readonly SeriesDataItemTypeMap<TTime>[T][]): void;
  update(bar: SeriesDataItemTypeMap<TTime>[T]): void;
  data(): readonly SeriesDataItemTypeMap<TTime>[T][];
  applyOptions(options: Partial<SeriesOptionsCommon>): void;
  options(): Readonly<SeriesOptionsCommon>;
  priceToCoordinate(price: number): number | null;
  coordinateToPrice(coordinate: number): number | null;
  priceScale(): IPriceScaleApi;
  createPriceLine(options: PriceLineOptions): IPriceLine;
  removePriceLine(line: IPriceLine): void;
  priceLines(): readonly IPriceLine[];
  paneIndex(): number;
}

/**
 * Single-pass render hook context for ATAS-grade native orderflow primitives
 * (Footprint, Profiles, Liquidity Heatmap, Drawings) painted inside the engine's own frame.
 */
export interface ChartRenderContext {
  ctx: CanvasRenderingContext2D;
  dpr: number;
  paneIndex: number;
  plotLeft: number;
  plotTop: number;
  plotWidth: number;
  plotHeight: number;
  barSpacing: number;
  visibleLogicalRange: LogicalRange | null;
}

export interface ChartRenderHook {
  id: string;
  paneIndex?: number;
  beforeCandles?: (rc: ChartRenderContext) => void;
  afterCandles?: (rc: ChartRenderContext) => void;
  topLayer?: (rc: ChartRenderContext) => void;
}

export interface IChartApi {
  addSeries<T extends SeriesType>(
    definition: SeriesDefinition<T>,
    options?: Partial<SeriesOptionsCommon>,
    paneIndex?: number,
  ): ISeriesApi<T, Time>;
  removeSeries(series: ISeriesApi<SeriesType, Time>): void;
  applyOptions(options: Partial<ChartOptions>): void;
  options(): Readonly<ChartOptions>;
  resize(width: number, height: number, forceRepaint?: boolean): void;
  timeScale(): ITimeScaleApi<Time>;
  priceScale(priceScaleId: string, paneIndex?: number): IPriceScaleApi;
  panes(): IPaneApi[];
  paneSize(paneIndex?: number): { width: number; height: number };
  chartElement(): HTMLElement;
  subscribeCrosshairMove(handler: (param: MouseEventParams<Time>) => void): void;
  unsubscribeCrosshairMove(handler: (param: MouseEventParams<Time>) => void): void;
  subscribeClick(handler: (param: MouseEventParams<Time>) => void): void;
  unsubscribeClick(handler: (param: MouseEventParams<Time>) => void): void;
  clearCrosshairPosition(): void;
  setCrosshairPosition(price: number, horizontalPosition: Time, seriesApi: ISeriesApi<SeriesType, Time>): void;
  takeScreenshot(addTopLayer?: boolean, includeCrosshair?: boolean): HTMLCanvasElement;
  registerRenderHook?(hook: ChartRenderHook): () => void;
  requestRepaint?(main?: boolean, top?: boolean, base?: boolean): void;
  getRenderStats?(): ChartRenderStats;
  cancelKineticPan?(): void;
  remove(): void;
}
