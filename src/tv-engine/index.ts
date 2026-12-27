/**
 * Insiderview Native TradingView-Style Chart Engine.
 *
 * Zero external charting library dependency.
 * Dual-Layer High-DPI Canvas2D + Float64Array columnar store + native ATAS render hooks.
 */

export {
  AreaSeries,
  BarSeries,
  BaselineSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceLineSource,
  PriceScaleMode,
  TickMarkType,
  type AreaData,
  type BackgroundOptions,
  type BarData,
  type BaselineData,
  type CandlestickData,
  type ChartOptions,
  type ChartRenderContext,
  type ChartRenderHook,
  type ChartRenderStats,
  type CrosshairLineOptions,
  type HistogramData,
  type HistogramSeriesPartialOptions,
  type IChartApi,
  type IPaneApi,
  type IPriceLine,
  type IPriceScaleApi,
  type IRange,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type ITimeScaleApi,
  type LineData,
  type LineSeriesPartialOptions,
  type LogicalRange,
  type MouseEventParams,
  type PriceFormatOptions,
  type PriceLineOptions,
  type PriceScaleOptions,
  type SeriesDataItemTypeMap,
  type SeriesDefinition,
  type SeriesMarker,
  type SeriesOptionsCommon,
  type SeriesType,
  type Time,
  type TimeScaleOptions,
  type UTCTimestamp,
} from './types';

export { ColumnarSeriesStore, normalizeTimeToSec } from './columnar-store';
export { PriceScaleModel, type PriceTickMark } from './price-scale';
export { TimeScaleModel, type TimeTickMark } from './time-scale';
export { SeriesModel, PriceLineModel, createSeriesMarkers } from './series';
export {
  WebGL2RectBatchRenderer,
  getGpuRendererTelemetry,
  parseCssColorToRgba01,
  type GpuRendererTelemetry,
} from './webgl2-rect-renderer';
export { ChartPane } from './pane';
export {
  aggregateCandlesByPixelColumn,
  computeCandleGeometryPx,
  computeOptimalCandleBodyWidthPx,
  renderMainLayer,
  renderTopLayer,
  resolveMajorPriceAxisStep,
  resolvePriceAxisTickStyle,
  snapCssPixel,
  snapDeviceStrokeCenterPx,
  type CandlePixelLodColumn,
  type RenderMainLayerResult,
} from './renderers';
export { InsiderviewChart, createChart } from './chart';
