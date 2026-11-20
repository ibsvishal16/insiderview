export type AssetCategory = 'FOREX' | 'CRYPTO' | 'STOCK' | 'INDEX';
export type ProductType = 'SPOT' | 'FUTURES' | 'FOREX' | 'STOCK' | 'INDEX';
export type CategoryFilter = 'ALL' | 'SPOT' | 'FUTURES' | 'US_STOCKS' | 'NSE_STOCKS' | AssetCategory;
export type BackendConnectionState = 'STARTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
export type StreamConnectionState =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'ERROR';

export interface AdapterStreamStatus {
  product_type: 'SPOT' | 'FUTURES';
  state: StreamConnectionState;
  endpoint: string;
  sid: string | null;
  active_subscriptions: string[];
  active_channels: string[];
  reconnect_attempts: number;
  last_connected_at: string | null;
  last_message_at: string | null;
  last_pong_at: string | null;
  last_disconnect_ms: number | null;
  last_error: string | null;
  queue_size: number;
  queue_max_size: number;
  dropped_messages_count: number;
  stale_disconnects_count: number;
}

export interface MarketStreamStatus {
  spot: AdapterStreamStatus;
  futures: AdapterStreamStatus;
  activeViewTimeframes: Record<string, string[]>;
  tradeStats: Record<string, number>;
}

export type StandardTimeframe =
  | '1s'
  | '5s'
  | '15s'
  | '30s'
  | '1m'
  | '3m'
  | '5m'
  | '15m'
  | '30m'
  | '1h'
  | '2h'
  | '4h'
  | '6h'
  | '12h'
  | '1D'
  | '1W'
  | '1M';

export type Timeframe = StandardTimeframe | (string & {});

export type ChartType =
  | 'candlestick'
  | 'volume-candles'
  | 'line'
  | 'area'
  | 'bar'
  | 'baseline'
  | 'hollow-candles'
  | 'heikin-ashi'
  | 'renko'
  | 'footprint'
  | 'footprint-inner';

export interface Instrument {
  id: string;
  symbol: string;
  displayName: string;
  assetCategory: AssetCategory;
  baseCurrency: string;
  quoteCurrency: string;
  dataProvider: string;
  productType?: ProductType;
  providerSymbol?: string;
  providerPair?: string;
  marginCurrency?: string | null;
  pipSize: number;
  pricePrecision: number;
  quantityPrecision?: number;
  isActive: boolean;
  feedStatus: string;
  lastDiscoveredAt?: string | null;
}

export interface ChartTabItem {
  id: string;
  title: string;
  instrumentId: string;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  indicators?: IndicatorConfig[];
  visibleLogicalRange?: { from: number; to: number } | null;
}

export interface CandleCoverageMetadata {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: ProductType;
  timeframe: string;
  isAggregated: boolean;
  sourceTimeframe: string;
  requestedStartMs?: number | null;
  requestedEndMs?: number | null;
  earliestCandleMs?: number | null;
  latestCandleMs?: number | null;
  retrievedCount: number;
  persistedCount?: number;
  completeCandlesCount?: number;
  incompleteBucketsCount?: number;
  gapsDetected: number;
  hasIncompleteVolume?: boolean;
  isRangeFullyCovered?: boolean;
  volumeUnit?: string;
  volumeComparableAcrossProducts?: boolean;
}

export interface CanonicalCandle {
  instrumentId?: string;
  symbol: string;
  provider?: string;
  productType?: ProductType;
  timeframe: Timeframe;
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
  source: string;
  ingestedAt: string;
}

export interface DataGap {
  id: number;
  instrumentId?: string;
  symbol: string;
  timeframe: Timeframe;
  gapStartMs: number;
  gapEndMs: number;
  detectedAt: string;
  resolved: boolean;
  notes: string | null;
}

export type FootprintAggressorClassification =
  | 'EXCHANGE_MAKER_FLAG'
  | 'PARTIAL_UNCLASSIFIED'
  | 'UNAVAILABLE';

export interface FootprintClusterLevel {
  priceLevel: number;
  bidVolume: number;
  askVolume: number;
  unclassifiedVolume: number;
  delta: number;
  totalVolume: number;
  tradeCount: number;
  unclassifiedTradeCount: number;
}

export interface FootprintCandle {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: ProductType;
  timeframe: Timeframe;
  candleOpenMs: number;
  tickSize: number;
  captureStartMs: number | null;
  lastTradeMs: number | null;
  totalBidVolume: number;
  totalAskVolume: number;
  totalUnclassifiedVolume: number;
  candleDelta: number;
  totalVolume: number;
  tradeCount: number;
  unclassifiedTradeCount: number;
  provenance: string;
  aggressorClassification: FootprintAggressorClassification | string;
  completenessStatus: string;
  isComplete: boolean;
  hasMissingData: boolean;
  isEstimated?: boolean;
  expectedInnerCount?: number;
  observedInnerCount?: number;
  missingInnerCount?: number;
  updatedAtMs: number;
  levels: FootprintClusterLevel[];
}

export interface FootprintAvailability {
  instrumentId: string;
  symbol?: string;
  provider?: string;
  productType?: ProductType;
  timeframe: Timeframe;
  tickSize?: number;
  hasCapturedFootprint: boolean;
  capturedCandleCount: number;
  capturedClusterCount: number;
  inMemoryCandleCount?: number;
  earliestCandleMs: number | null;
  latestCandleMs: number | null;
  retentionDays: number;
  retentionCutoffMs: number;
  historicalFootprintAvailable: boolean;
  historicalLimitation: string;
  requestedStartMs?: number | null;
  requestedEndMs?: number | null;
  requestedRangeHasMissingHistory: boolean;
  aggressorMethod?: string;
  recordedGaps: DataGap[];
}

export interface FootprintQueryResponse {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: ProductType;
  timeframe: Timeframe;
  tickSize: number;
  count: number;
  candles: FootprintCandle[];
  hasData: boolean;
  historicalFootprintAvailable: boolean;
  aggressorMethod: string;
  provenance: string;
  limitation: string;
  availability: FootprintAvailability;
}

export interface FootprintLatestResponse {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: ProductType;
  timeframe: Timeframe;
  available: boolean;
  candle: FootprintCandle | null;
  provenance: string;
  historicalFootprintAvailable: boolean;
  limitation: string;
}

export interface FootprintLiveUpdateEvent {
  instrumentId: string;
  symbol: string;
  productType: ProductType;
  timeframe: Timeframe;
  candleOpenMs: number;
  priceLevel: number;
  tickSize: number;
  cluster: FootprintClusterLevel;
  candle: FootprintCandle;
  wasRollover: boolean;
  wasOutOfOrder: boolean;
}

export type FootprintTickGroupingMode =
  | 'auto'
  | 1
  | 2
  | 5
  | 10
  | 25
  | 50
  | 100
  | 250
  | 500
  | 1000;

export type FootprintStyleMode = 'volume' | 'bid-ask' | 'delta';

export type FootprintBlockSizeMode = 'auto' | 'manual' | 'atr';

export interface FootprintDisplaySettings {
  styleMode?: FootprintStyleMode;
  blockSizeMode?: FootprintBlockSizeMode;
  manualBlockSize?: number;
  atrMultiplier?: number;
  atrPeriod?: number;
  showBidAskCells: boolean;
  showDelta: boolean;
  highlightPoc: boolean;
  pocColor?: string;
  highlightImbalance: boolean;
  bidImbalanceColor?: string;
  askImbalanceColor?: string;
  imbalanceRatio: number;
  imbalanceMinVolume: number;
  tickMultiplier: FootprintTickGroupingMode;
  fontSize: number;
  cellOpacity: number;
  showUnclassifiedBadge: boolean;
  showCellColor?: boolean;
  buyCellColor?: string;
  sellCellColor?: string;
  showBarHeaderStats?: boolean;
  showBarDelta?: boolean;
  showBarTotalVolume?: boolean;
  showBarCvd?: boolean;
  showBarDeltaChange?: boolean;
  barStatsFontSize?: number;
}

export type VolumeProfileRowsLayout = 'number_of_rows' | 'ticks_per_row';
export type VolumeProfileVolumeMode = 'up_down' | 'total' | 'delta';

export interface VolumeProfileVisibilityBand {
  enabled: boolean;
  min: number;
  max: number;
}

export interface VolumeProfileVisibilitySettings {
  ticks: boolean;
  seconds: VolumeProfileVisibilityBand;
  minutes: VolumeProfileVisibilityBand;
  hours: VolumeProfileVisibilityBand;
  days: VolumeProfileVisibilityBand;
  weeks: VolumeProfileVisibilityBand;
  months: VolumeProfileVisibilityBand;
  ranges: boolean;
}

export interface VolumeProfileSettings {
  enabled: boolean;
  isFixedRange?: boolean;
  bar1?: number; // #1 (bar) coordinate
  bar2?: number; // #2 (bar) coordinate
  startTimeMs?: number;
  endTimeMs?: number;

  // Inputs Tab
  rowsLayout: VolumeProfileRowsLayout;
  rowSize: number; // default 130
  volumeMode: VolumeProfileVolumeMode; // default 'up_down'
  valueAreaPercent: number; // default 70
  extendRight: boolean; // default false

  // Style Tab
  showVolumeProfile: boolean; // default true
  showValues: boolean; // default false
  valuesColor: string; // default '#D1D4DC'
  widthPercent: number; // default 30
  placement: 'left' | 'right'; // default 'left' (in screenshot)
  upVolumeColor: string; // default '#00BCD4' or '#2962FF'
  downVolumeColor: string; // default '#E91E63' or '#E55604'
  vaUpColor: string; // default '#00BCD4'
  vaDownColor: string; // default '#E91E63'
  showVah: boolean; // default true
  vahColor: string; // default '#38BDF8'
  vahLineStyle: 'solid' | 'dashed' | 'dotted'; // default 'dashed'
  showVal: boolean; // default true
  valColor: string; // default '#38BDF8'
  valLineStyle: 'solid' | 'dashed' | 'dotted'; // default 'dashed'
  showPoc: boolean; // default true
  pocColor: string; // default '#F23645'
  pocLineStyle: 'solid' | 'dashed' | 'dotted'; // default 'solid'
  showDevelopingPoc: boolean; // default false
  developingPocColor: string; // default '#F23645'
  developingPocLineStyle: 'solid' | 'dashed' | 'dotted'; // default 'solid'
  showDevelopingVa: boolean; // default false
  developingVaColor: string; // default '#00BCD4'
  developingVaLineStyle: 'solid' | 'dashed' | 'dotted'; // default 'solid'
  showHistogramBox: boolean; // default false
  histogramBoxColor: string; // default 'rgba(41, 98, 255, 0.08)'
  showBoxBorder?: boolean; // default true (bounding box border on/off)
  boxBorderColor?: string; // default '#2962FF'
  valueAreaOpacity: number; // default 0.65
  outsideValueAreaOpacity: number; // default 0.22
  showLabels: boolean; // default true

  // Backward compatibility fields
  showPocLine?: boolean;
  showVahValLines?: boolean;
  vahValColor?: string;

  // Periodic Volume Profile options
  period?: '1D' | '1W' | '1M' | '4h' | '1h';

  // Coordinates Tab
  coordinateBar1: number; // e.g. 238
  coordinateBar2: number; // e.g. 299

  // Visibility Tab
  visibility: VolumeProfileVisibilitySettings;
}

export const DEFAULT_VOLUME_PROFILE_VISIBILITY: VolumeProfileVisibilitySettings = {
  ticks: true,
  seconds: { enabled: true, min: 1, max: 59 },
  minutes: { enabled: true, min: 1, max: 59 },
  hours: { enabled: true, min: 1, max: 24 },
  days: { enabled: true, min: 1, max: 366 },
  weeks: { enabled: true, min: 1, max: 52 },
  months: { enabled: true, min: 1, max: 12 },
  ranges: true,
};

export const DEFAULT_VOLUME_PROFILE_SETTINGS: VolumeProfileSettings = {
  enabled: false,
  isFixedRange: false,
  bar1: 0,
  bar2: 0,
  rowsLayout: 'number_of_rows',
  rowSize: 24,
  volumeMode: 'up_down',
  valueAreaPercent: 70,
  extendRight: false,
  showVolumeProfile: true,
  showValues: false,
  valuesColor: '#D1D4DC',
  widthPercent: 30,
  placement: 'left',
  upVolumeColor: '#00BCD4',
  downVolumeColor: '#E91E63',
  vaUpColor: '#00BCD4',
  vaDownColor: '#E91E63',
  showVah: false,
  vahColor: '#38BDF8',
  vahLineStyle: 'dashed',
  showVal: false,
  valColor: '#38BDF8',
  valLineStyle: 'dashed',
  showPoc: true,
  pocColor: '#131722',
  pocLineStyle: 'solid',
  showDevelopingPoc: false,
  developingPocColor: '#131722',
  developingPocLineStyle: 'solid',
  showDevelopingVa: false,
  developingVaColor: '#00BCD4',
  developingVaLineStyle: 'solid',
  showHistogramBox: false,
  histogramBoxColor: 'rgba(41, 98, 255, 0.05)',
  showBoxBorder: false,
  boxBorderColor: '#2962FF',
  valueAreaOpacity: 0.65,
  outsideValueAreaOpacity: 0.22,
  showLabels: true,
  showPocLine: true,
  showVahValLines: false,
  vahValColor: '#38BDF8',
  coordinateBar1: 218,
  coordinateBar2: 252,
  visibility: DEFAULT_VOLUME_PROFILE_VISIBILITY,
};

export const DEFAULT_FRVP_SETTINGS: VolumeProfileSettings = {
  ...DEFAULT_VOLUME_PROFILE_SETTINGS,
  enabled: false,
  isFixedRange: true,
  placement: 'left',
  coordinateBar1: 218,
  coordinateBar2: 252,
};

export const DEFAULT_SVP_SETTINGS: VolumeProfileSettings = {
  ...DEFAULT_VOLUME_PROFILE_SETTINGS,
  enabled: false,
  isFixedRange: false,
  placement: 'left',
  widthPercent: 30,
};

export const DEFAULT_PVP_SETTINGS: VolumeProfileSettings = {
  ...DEFAULT_VOLUME_PROFILE_SETTINGS,
  enabled: false,
  isFixedRange: false,
  placement: 'left',
  widthPercent: 30,
  period: '1W',
};

export const DEFAULT_AVP_SETTINGS: VolumeProfileSettings = {
  ...DEFAULT_VOLUME_PROFILE_SETTINGS,
  enabled: false,
  isFixedRange: false,
  placement: 'left',
  widthPercent: 30,
};

export type DeltaProfileCalculationMode = 'real_volume' | 'intrabar_1m' | 'auto';

export interface DeltaProfileSettings {
  enabled: boolean;
  positiveColor: string; // default '#22C55E'
  negativeColor: string; // default '#EF4444'
  widthPercent: number; // default 30 (range 10 - 100)
  opacity: number; // default 0.85 (range 0.1 - 1.0)
  ticksPerRow: number; // default 1 (1, 2, 5, 10, etc.)
  showDeltaValues: boolean; // default true
  showDeltaPoc: boolean; // default true
  pocColor: string; // default '#F59E0B'
  pocLineStyle: 'solid' | 'dashed'; // default 'solid'
  showStats: boolean; // default true
  extendRight: boolean; // default false
  showBox: boolean; // default true
  boxColor: string; // default 'rgba(34, 197, 94, 0.05)'
  showBorder: boolean; // default true
  borderColor: string; // default '#22C55E'
  calculationMode?: DeltaProfileCalculationMode; // default 'auto' ('real_volume' | 'intrabar_1m' | 'auto')
  coordinateBar1?: number;
  coordinateBar2?: number;
  time1Sec?: number;
  time2Sec?: number;
  visibility?: VolumeProfileVisibilitySettings;
}

export const DEFAULT_ADP_SETTINGS: DeltaProfileSettings = {
  enabled: false,
  positiveColor: '#22C55E',
  negativeColor: '#EF4444',
  widthPercent: 30,
  opacity: 0.85,
  ticksPerRow: 1,
  showDeltaValues: true,
  showDeltaPoc: true,
  pocColor: '#F59E0B',
  pocLineStyle: 'solid',
  showStats: true,
  extendRight: false,
  showBox: false,
  boxColor: 'rgba(34, 197, 94, 0.05)',
  showBorder: true,
  borderColor: '#22C55E',
  calculationMode: 'auto',
  visibility: DEFAULT_VOLUME_PROFILE_VISIBILITY,
};

export const DEFAULT_FRDP_SETTINGS: DeltaProfileSettings = {
  ...DEFAULT_ADP_SETTINGS,
  enabled: false,
  showBox: true,
  coordinateBar1: 218,
  coordinateBar2: 252,
};

export type OrderBookSyncStatus =
  | 'UNINITIALIZED'
  | 'SYNCHRONIZED'
  | 'STALE'
  | 'RESYNCING'
  | 'UNAVAILABLE';

export interface OrderBookLevel {
  price: number;
  quantity: number;
  total: number;
}

export interface ChartVisiblePriceRange {
  instrumentId: string;
  minPrice: number;
  maxPrice: number;
  inverted: boolean;
}

export interface OrderBookSnapshotView {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: ProductType | string;
  tickSize: number;
  status: OrderBookSyncStatus;
  statusReason: string | null;
  sequence: number | null;
  exchangeTimestampMs: number | null;
  updatedAtMs: number | null;
  requestedDepth: number;
  supportedMaxDepth: number;
  aggregationStep: number;
  rawBidCount: number;
  rawAskCount: number;
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  spreadPct: number | null;
  midpoint: number | null;
  totalBidQty: number;
  totalAskQty: number;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  metrics: {
    snapshotCount: number;
    updateCount: number;
    gapResyncCount: number;
    staleEventsCount: number;
  };
}

export type TimeSalesAggressorSide = 'BUY' | 'SELL' | 'UNCLASSIFIED';

export interface TimeSalesTradeRecord {
  tradeId: string;
  hasExplicitTradeId: boolean;
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: ProductType | string;
  price: number;
  quantity: number;
  timestampMs: number;
  receiveTimestampMs: number;
  aggressorSide: TimeSalesAggressorSide;
  isOutOfOrder: boolean;
  isDelayed: boolean;
  source: string;
}

export interface TimeSalesResponse {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: ProductType | string;
  available: boolean;
  reason: string | null;
  count: number;
  trades: TimeSalesTradeRecord[];
}

export type RenkoBoxMethod = 'FIXED' | 'ATR';
export type RenkoPriceSource = 'CLOSE' | 'OHLC';

export interface RenkoLockedAnchor {
  anchorTimeMs: number;
  anchorPrice: number;
}
export type ChartLineStyleId = 'solid' | 'dotted' | 'dashed';
export type PriceScalePosition = 'right' | 'left' | 'both' | 'none';
export type PriceScaleModeId = 'regular' | 'percentage' | 'logarithmic' | 'indexed100';
export type CanvasBackgroundType = 'solid' | 'gradient';
export type ChartButtonsVisibility = 'always' | 'hover' | 'hidden';
export type ChartTimezoneId =
  | 'UTC'
  | 'EXCHANGE'
  | 'LOCAL'
  | 'Asia/Kolkata'
  | 'America/New_York'
  | 'Europe/London'
  | 'Asia/Tokyo';
export type ChartPrecisionSetting =
  | 'default'
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '8';

export interface ChartSettings {
  // Core Appearance / Legacy Compatibility
  backgroundColor: string;
  bullishColor: string;
  bearishColor: string;
  showGrid: boolean;
  showHorizontalGrid: boolean;
  showVerticalGrid: boolean;
  gridOpacity: number;
  showCrosshair: boolean;

  // Core Price Scale / Legacy Compatibility
  autoScale: boolean;
  logScale: boolean;
  rightPriceScaleVisible: boolean;

  // Volume
  showVolume: boolean;
  volumeOpacity: number;

  // Renko Parameters
  renkoMethod: RenkoBoxMethod;
  renkoSource: RenkoPriceSource;
  renkoBoxSize: number; // Positive price distance (e.g., 100 for BTCUSDT); 0 = auto pipSize * 10
  renkoAtrPeriod: number; // Default 14
  renkoAtrMultiplier: number; // Default 1.0
  renkoBullishColor: string;
  renkoBearishColor: string;
  renkoLockedAtrBoxes?: Record<string, number>;
  renkoLockedAnchors?: Record<string, RenkoLockedAnchor>;

  // Section 1: Symbol
  colorBarsBasedOnPreviousClose: boolean;
  candleBodyVisible: boolean;
  candleBorderVisible: boolean;
  candleWickVisible: boolean;
  bullishColorOpacity: number;
  bearishColorOpacity: number;
  bullishBorderColor: string;
  bearishBorderColor: string;
  bullishWickColor: string;
  bearishWickColor: string;
  adjustDataForDividends: boolean;
  precision: ChartPrecisionSetting;
  timezone: ChartTimezoneId;

  // Section 2: Status line
  statusShowSymbol: boolean;
  statusShowExchange: boolean;
  statusShowDescription: boolean;
  statusShowMarketType: boolean;
  statusShowTimeframe: boolean;
  statusShowOhlc: boolean;
  statusShowPriceChange: boolean;
  statusShowPercentChange: boolean;
  statusShowCurrentPrice: boolean;
  statusShowLiveStatus: boolean;
  statusShowVolume: boolean;
  statusShowVolumeUnit: boolean;
  statusShowIndicatorValues: boolean;
  statusShowIndicatorTitles: boolean;
  statusShowIndicatorInputs: boolean;
  statusShowBidAsk: boolean;

  // Section 3: Scales and lines
  priceScalePosition: PriceScalePosition;
  lockPriceScale: boolean;
  invertPriceScale: boolean;
  priceScaleMode: PriceScaleModeId;
  scaleMarginTop: number;
  scaleMarginBottom: number;
  timeScaleVisible: boolean;
  showDateLabels: boolean;
  showTimeLabels: boolean;
  showSecondsOnAxis: boolean;
  showSessionBreaks: boolean;
  showPeriodSeparators: boolean;
  showOiLevels?: boolean;
  showGexLevels?: boolean;
  showLargeOrderBubbles?: boolean;
  showMonthVertical: boolean;
  showMonthHorizontal: boolean;
  showWeekVertical: boolean;
  showWeekHorizontal: boolean;
  showDayVertical: boolean;
  showDayHorizontal: boolean;
  showDayOpen: boolean;
  showWeekOpen: boolean;
  showMonthOpen: boolean;
  daySeparatorColor: string;
  daySeparatorWidth: number;
  daySeparatorStyle: ChartLineStyleId;
  weekSeparatorColor: string;
  weekSeparatorWidth: number;
  weekSeparatorStyle: ChartLineStyleId;
  monthSeparatorColor: string;
  monthSeparatorWidth: number;
  monthSeparatorStyle: ChartLineStyleId;
  showDayBreak: boolean;
  dayBreakColor: string;
  dayBreakWidth: number;
  dayBreakStyle: ChartLineStyleId;
  showWeekBreak: boolean;
  weekBreakColor: string;
  weekBreakWidth: number;
  weekBreakStyle: ChartLineStyleId;
  showMonthBreak: boolean;
  monthBreakColor: string;
  monthBreakWidth: number;
  monthBreakStyle: ChartLineStyleId;
  gridColor: string;
  gridLineStyle: ChartLineStyleId;
  showCurrentPriceLine: boolean;
  showPreviousCloseLine: boolean;
  crosshairLabelsVisible: boolean;
  crosshairColor: string;
  crosshairLineStyle: ChartLineStyleId;

  // Section 4: Canvas
  backgroundType: CanvasBackgroundType;
  backgroundGradientTopColor: string;
  backgroundGradientBottomColor: string;
  watermarkVisible: boolean;
  watermarkText: string;
  watermarkColor: string;
  watermarkOpacity: number;
  scaleTextColor: string;
  scaleTextSize: number;
  scaleLineColor: string;
  scaleLineVisible: boolean;
  navButtonsVisibility: ChartButtonsVisibility;

  // Section 5: Trading
  tradingShowBuySellButtons: boolean;
  tradingShowOpenPositions: boolean;
  tradingShowPendingOrders: boolean;
  tradingShowExecutedTrades: boolean;
  tradingShowOrderLines: boolean;
  tradingShowPositionLines: boolean;
  tradingShowStopLossLines: boolean;
  tradingShowTakeProfitLines: boolean;
  tradingShowAvgEntryPrice: boolean;
  tradingShowPositionQty: boolean;
  tradingShowUnrealizedPnl: boolean;
  tradingShowOrderLabels: boolean;
  tradingShowExecutionMarkers: boolean;

  // Section 6: Alerts
  alertsShowMarkers: boolean;
  alertsShowLabels: boolean;
  alertsShowPriceLines: boolean;
  alertsShowTriggerMarkers: boolean;
  alertsShowActive: boolean;
  alertsShowExpired: boolean;
  alertsMarkerColor: string;
  alertsLineStyle: ChartLineStyleId;
  alertsNotificationsVisible: boolean;

  // Section 7: Events
  eventsShowEconomic: boolean;
  eventsShowEarnings: boolean;
  eventsShowDividends: boolean;
  eventsShowSplits: boolean;
  eventsShowOther: boolean;
  eventsMarkersVisible: boolean;
  eventsLabelsVisible: boolean;
  eventsColor: string;
}

export interface ChartSettingsTemplate {
  id: string;
  name: string;
  settings: ChartSettings;
  createdAt: string;
  updatedAt: string;
}

export type AppThemeId = 'dark' | 'light' | 'midnight';
export type RightDockTab =
  | 'watchlist'
  | 'alerts'
  | 'indicators'
  | 'orderbook'
  | 'timesales'
  | 'papertrading'
  | 'profile';

// Paper Trading Types
export type PaperOrderSide = 'BUY' | 'SELL';
export type PaperOrderType = 'MARKET' | 'LIMIT' | 'STOP';
export type PaperOrderStatus = 'OPEN' | 'FILLED' | 'CANCELLED' | 'REJECTED';

export interface PaperPosition {
  id: string;
  instrumentId: string;
  symbol: string;
  side: PaperOrderSide;
  qty: number;
  entryPrice: number;
  entryTimeMs: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  currentPrice: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  multiplier?: number;
  isReplay?: boolean;
}

export interface PaperOrder {
  id: string;
  instrumentId: string;
  symbol: string;
  side: PaperOrderSide;
  type: PaperOrderType;
  price: number;
  qty: number;
  status: PaperOrderStatus;
  stopLoss?: number | null;
  takeProfit?: number | null;
  createdAtMs: number;
  filledAtMs?: number | null;
  fillPrice?: number | null;
  multiplier?: number;
  isReplay?: boolean;
}

export interface PaperTradeRecord {
  id: string;
  instrumentId: string;
  symbol: string;
  side: PaperOrderSide;
  qty: number;
  entryPrice: number;
  exitPrice: number;
  entryTimeMs: number;
  exitTimeMs: number;
  realizedPnl: number;
  realizedPnlPercent: number;
  reason: 'CLOSE_MARKET' | 'TAKE_PROFIT' | 'STOP_LOSS' | 'MANUAL' | 'REPLAY_EXIT' | string;
  multiplier?: number;
  isReplay?: boolean;
}

export interface PaperAccount {
  initialBalance: number;
  balance: number;
  equity: number;
  currency: string;
}
export type ExchangeFilter = 'ALL' | 'BINANCE' | 'COINDCX' | 'EXNESS_API' | 'FYERS' | 'SAMCO';
export type IndicatorTypeId =
  | 'sma'
  | 'ema'
  | 'wma'
  | 'hma'
  | 'bb'
  | 'vwap'
  | 'rsi'
  | 'macd'
  | 'atr'
  | 'supertrend'
  | 'stoch'
  | 'adx'
  | 'ichimoku'
  | 'obv'
  | 'pivot'
  | 'volume'
  | 'cvd';

export interface UserWatchlistCollection {
  id: string;
  name: string;
  symbols: string[];
}

export type PriceAlertCondition =
  | 'crossing'
  | 'crossing_up'
  | 'crossing_down'
  | 'greater_than'
  | 'less_than';

export type PriceAlertTriggerMode = 'once' | 'every_time';

export interface PriceAlertItem {
  id: string;
  instrumentId: string;
  symbol: string;
  displayName: string;
  targetPrice: number;
  condition: PriceAlertCondition;
  triggerMode: PriceAlertTriggerMode;
  message?: string;
  drawingId?: string; // Connected horizontal line or ray if created from drawing
  status: 'ACTIVE' | 'TRIGGERED' | 'DISABLED';
  playSound: boolean;
  showToast: boolean;
  soundType?: 'thin' | 'beep' | 'bell';
  createdAtMs: number;
  triggeredAtMs?: number;
  lastEvaluatedPrice?: number;
}

export interface VwapBandsConfig {
  band1Enabled: boolean;
  band1Mult: number;
  band1Color: string;
  band1Width?: number;
  band1Style?: 'solid' | 'dotted' | 'dashed';
  band2Enabled: boolean;
  band2Mult: number;
  band2Color: string;
  band2Width?: number;
  band2Style?: 'solid' | 'dotted' | 'dashed';
  band3Enabled: boolean;
  band3Mult: number;
  band3Color: string;
  band3Width?: number;
  band3Style?: 'solid' | 'dotted' | 'dashed';
  fillEnabled: boolean;
  fillColor: string;
  fillOpacity: number;
}

export interface IndicatorVisibilityConfig {
  seconds: boolean;
  minutes: { enabled: boolean; min: number; max: number };
  hours: { enabled: boolean; min: number; max: number };
  days: { enabled: boolean; min: number; max: number };
  weeks: { enabled: boolean; min: number; max: number };
  months: { enabled: boolean; min: number; max: number };
}

export interface IndicatorConfig {
  id: string;
  typeId?: IndicatorTypeId;
  name: string;
  enabled: boolean;
  color?: string;
  lineWidth?: 1 | 2 | 3 | 4;
  lineStyle?: 'solid' | 'dotted' | 'dashed' | 'dashDot';
  plotType?: 'line' | 'step' | 'histogram' | 'area';
  source?: 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'ohlc4' | 'haOpen' | 'haHigh' | 'haLow' | 'haClose';
  period?: 'Session' | 'Daily' | 'Weekly' | 'Monthly' | 'Quarterly' | 'Yearly';
  resetTimezone?: string;
  deviations?: number;
  showLastValue?: boolean;
  showName?: boolean;
  bands?: VwapBandsConfig;
  visibility?: IndicatorVisibilityConfig;
  params: Record<string, number>;
}

export interface UserProfile {
  id: string;
  fullName: string;
  email: string;
  termsAcceptedAt: string;
  termsVersion: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  version: number;
}

export interface WatchlistViewPrefs {
  tableView: boolean;
  showLast: boolean;
  showChange: boolean;
  showChangePct: boolean;
  showVolume: boolean;
  showLogo: boolean;
  symbolDisplay: 'ticker' | 'description';
  columnWidths?: {
    last?: number;
    change?: number;
    changePct?: number;
    volume?: number;
  };
}

export interface UserWorkspacePreferences {
  theme: AppThemeId;
  watchlists: UserWatchlistCollection[];
  activeWatchlistId: string;
  watchlistViewPrefs?: WatchlistViewPrefs;
  selectedExchange: ExchangeFilter;
  categoryFilter: CategoryFilter;
  selectedInstrumentId: string;
  selectedSymbol: string;
  rightDockTab: RightDockTab;
  activeChartType: ChartType;
  favoriteChartTypes: ChartType[];
  activeTimeframe: Timeframe;
  favoriteTimeframes: Timeframe[];
  customTimeframes: string[];
  favoriteDrawingTools: string[];
  activeDrawingTool: string;
  magnetEnabled?: boolean;
  drawingsLocked?: boolean;
  drawingsHidden?: boolean;
  indicators: IndicatorConfig[];
  footprintSettings?: FootprintDisplaySettings;
  volumeProfileSettings?: VolumeProfileSettings;
  frvpSettings?: VolumeProfileSettings;
  svpSettings?: VolumeProfileSettings;
  pvpSettings?: VolumeProfileSettings;
  avpSettings?: VolumeProfileSettings;
  adpSettings?: DeltaProfileSettings;
  frdpSettings?: DeltaProfileSettings;
  chartVisibleLogicalRange?: { from: number; to: number } | null;
  savedLogicalRanges?: Record<string, { from: number; to: number }>;
}

export interface AuthSessionResponse {
  ok?: boolean;
  authenticated: boolean;
  authProvider?: string;
  cloudSyncActive?: boolean;
  user?: UserProfile;
  expiresAt?: string;
  rememberMe?: boolean;
  legacyImportAvailable?: boolean;
  legacyKeys?: string[];
  workspace?: Record<
    string,
    {
      value: Record<string, unknown>;
      version?: number;
      updatedAt?: string;
    }
  >;
  error?: string;
  statusCode?: number;
}

export type MultiChartLayoutMode = '1x' | '2h' | '2v' | '4x';

export interface WorkspaceLayoutSettings {
  watchlistWidth: number;
  watchlistCollapsed: boolean;
  leftPanelWidth: number;
  leftPanelCollapsed: boolean;
  multiChartLayout?: MultiChartLayoutMode;
}

export interface InstrumentTickerSnapshot {
  instrumentId: string;
  lastPrice: number;
  changeAbs?: number;
  changePercent: number;
  volume: number;
  isPartial: boolean;
  updatedAtMs: number;
}

export interface CrosshairLegendData {
  timeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  change: number;
  changePercent: number;
  isBullish: boolean;
}

export interface BackendDatabaseInfo {
  connected: boolean;
  path: string;
  journalMode: string;
  foreignKeys: boolean;
  schemaVersion: string;
  instrumentCount: number;
}

export interface BackendStatus {
  state: BackendConnectionState;
  port: number | null;
  uptimeSeconds: number | null;
  database: BackendDatabaseInfo | null;
  lastCheckedAt: string;
  errorMessage: string | null;
}

export interface FyersConfigView {
  enabled: boolean;
  configured: boolean;
  appId: string;
  appIdMasked: string;
  fyersId: string;
  hasSecretKey: boolean;
  hasPin: boolean;
  hasTotpKey: boolean;
  hasSession: boolean;
  tokenMasked?: string | null;
  tokenExpiresAt: string | null;
  redirectUri: string;
}

export interface FyersConfigPayload {
  appId?: string;
  secretKey?: string;
  fyersId?: string;
  pin?: string;
  totpKey?: string;
  accessToken?: string;
  enabled?: boolean;
}

export interface FyersConnectionTestResult {
  success: boolean;
  message: string;
  authenticated?: boolean;
  tokenExpiresAt?: string;
  error?: string;
}

export interface SamcoConfigView {
  enabled: boolean;
  configured: boolean;
  userId: string;
  userIdMasked: string;
  hasPassword: boolean;
  hasYob: boolean;
  hasTotpSecret?: boolean;
  hasApiKey: boolean;
  hasApiSecret?: boolean;
  hasSession: boolean;
  tokenMasked?: string | null;
  tokenExpiresAt: string | null;
  autoLoginEnabled?: boolean;
  paperTradingMode?: boolean;
  isLoggedIn?: boolean;
  lastLoginAt?: string | null;
  lastError?: string | null;
}

export interface SamcoConfigPayload {
  userId?: string;
  password?: string;
  yob?: string;
  totpSecret?: string;
  apiKey?: string;
  apiSecret?: string;
  sessionToken?: string;
  autoLoginEnabled?: boolean;
  paperTradingMode?: boolean;
  enabled?: boolean;
}

export interface SamcoConnectionTestResult {
  success: boolean;
  ok?: boolean;
  status?: string;
  message: string;
  authenticated?: boolean;
  userId?: string;
  accountName?: string;
  tokenExpiresAt?: string;
  error?: string;
}

export interface ExnessConfigView {
  enabled: boolean;
  environment: 'real' | 'demo';
  accountId: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  hasApiSecret: boolean;
  maskedApiSecret: string;
  restBaseUrl: string;
  wsUrl: string;
  symbolSuffix: string;
  isReady: boolean;
  status: Record<string, unknown>;
}

export interface ExnessConfigPayload {
  accountId?: string;
  apiKey?: string;
  apiSecret?: string;
  restBaseUrl?: string;
  wsUrl?: string;
  environment?: 'real' | 'demo';
  symbolSuffix?: string;
  enabled?: boolean;
}

export interface ExnessConnectionTestResult {
  success: boolean;
  state: string;
  message: string;
  authenticatedAt?: string | null;
  tokenExpiresAt?: string | null;
  error?: string | null;
  resolvedRestUrl?: string | null;
  resolvedWsUrl?: string | null;
  keyType?: string | null;
}

export interface OptionContractQuote {
  symbol: string;
  strike: number;
  side: 'CALL' | 'PUT';
  expiry: string;
  expiryDateFormatted: string;
  dte: number;
  ltp: number;
  bid: number;
  ask: number;
  iv: number;
  delta: number;
  theta?: number;
  gamma?: number;
  vega?: number;
  oi: number;
  oiChange: number;
  oiChangePct?: number;
  volume: number;
  isItm: boolean;
}

export interface OptionStrikeRow {
  strike: number;
  isAtm: boolean;
  distanceFromSpotPct: number;
  call: OptionContractQuote;
  put: OptionContractQuote;
}

export interface OptionChainSnapshot {
  underlying: string;
  provider: string;
  exchange?: string;
  spotPrice: number;
  spotChange24hPct: number;
  status?: 'LIVE' | 'DELAYED' | 'STALE' | 'UNKNOWN_FRESHNESS' | 'PARTIAL' | 'UNAVAILABLE' | 'INVALID' | 'MODELLED';
  statusReason?: string | null;
  coverageStatus?: 'FULL' | 'PARTIAL' | 'UNAVAILABLE';
  availableExpiries: string[];
  availableExpiriesMeta?: Array<{ code: string; formatted: string; dte: number; label?: string }>;
  selectedExpiry: string;
  dte: number;
  strikes: OptionStrikeRow[];
  totalCallOi: number;
  totalPutOi: number;
  pcrRatio: number;
  maxPainStrike?: number | null;
  gammaFlipStrike?: number | null;
  estimatedGammaFlipStrike?: number | null;
  callGammaWallStrike?: number | null;
  callGexWallStrike?: number | null;
  putGammaWallStrike?: number | null;
  putGexWallStrike?: number | null;
  netGexUsd?: number;
  contractMultiplier?: number;
  updatedAtMs: number;
  source: string;
  dataProvenance: 'EXCHANGE_REAL' | 'UNAVAILABLE' | 'SYNTHETIC_MODEL';
  isStale?: boolean;
  priceStatus?: 'LIVE' | 'DELAYED' | 'STALE' | 'UNKNOWN_FRESHNESS' | 'PARTIAL' | 'UNAVAILABLE' | 'INVALID' | 'MODELLED';
  ivStatus?: 'LIVE' | 'DELAYED' | 'STALE' | 'UNKNOWN_FRESHNESS' | 'PARTIAL' | 'UNAVAILABLE' | 'INVALID' | 'MODELLED';
  oiStatus?: 'LIVE' | 'DELAYED' | 'STALE' | 'UNKNOWN_FRESHNESS' | 'PARTIAL' | 'UNAVAILABLE' | 'INVALID' | 'MODELLED';
  gexStatus?: 'LIVE' | 'DELAYED' | 'STALE' | 'UNKNOWN_FRESHNESS' | 'PARTIAL' | 'UNAVAILABLE' | 'INVALID' | 'MODELLED';
  oiFreshnessPolicy?: string;
  oiDelayHours?: number | null;
  providerTimestampMs?: number | null;
  observationTimeStatus?: 'CONFIRMED' | 'UNKNOWN' | 'UNAVAILABLE';
  gexMethodology?: Record<string, unknown>;
}

export interface InsiderviewBridge {
  system: {
    getStatus: () => Promise<BackendStatus>;
    getDiagnostics: () => Promise<Record<string, unknown>>;
    onStatusChanged: (callback: (status: BackendStatus) => void) => () => void;
  };
  instruments: {
    list: (filter?: {
      category?: string;
      provider?: string;
      productType?: string;
      search?: string;
    }) => Promise<{
      count: number;
      instruments: Instrument[];
    }>;
    refresh?: () => Promise<Record<string, unknown>>;
    providerStatus?: () => Promise<Record<string, unknown>>;
  };
  exness?: {
    getConfig: () => Promise<ExnessConfigView>;
    saveConfig: (payload: Partial<ExnessConfigPayload>) => Promise<ExnessConfigView>;
    testConnection: (payload?: Partial<ExnessConfigPayload>) => Promise<ExnessConnectionTestResult>;
    disconnect: () => Promise<ExnessConfigView>;
  };
  fyers?: {
    getConfig: () => Promise<FyersConfigView>;
    saveConfig: (payload: Partial<FyersConfigPayload>) => Promise<FyersConfigView>;
    testConnection: (payload?: Partial<FyersConfigPayload>) => Promise<FyersConnectionTestResult>;
    disconnect: () => Promise<FyersConfigView>;
  };
  samco?: {
    getConfig: () => Promise<SamcoConfigView>;
    saveConfig: (payload: Partial<SamcoConfigPayload>) => Promise<SamcoConfigView>;
    testConnection: (payload?: Partial<SamcoConfigPayload>) => Promise<SamcoConnectionTestResult>;
    disconnect: () => Promise<SamcoConfigView>;
  };
  candles: {
    get: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      limit?: number;
      startTimeMs?: number;
      endTimeMs?: number;
      autoBackfill?: boolean;
      forceRefresh?: boolean;
    }) => Promise<{
      instrumentId?: string;
      symbol: string;
      timeframe: Timeframe;
      count: number;
      candles: CanonicalCandle[];
      gaps: DataGap[];
      hasMoreBefore?: boolean;
      coverage?: CandleCoverageMetadata;
      error?: string;
    }>;
  };
  footprint?: {
    get: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      limit?: number;
      startTimeMs?: number;
      endTimeMs?: number;
    }) => Promise<FootprintQueryResponse>;
    getInner?: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      limit?: number;
      startTimeMs?: number;
      endTimeMs?: number;
    }) => Promise<FootprintQueryResponse>;
    latest: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
    }) => Promise<FootprintLatestResponse>;
    availability: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      startTimeMs?: number;
      endTimeMs?: number;
    }) => Promise<FootprintAvailability>;
  };
  volumeProfile?: {
    get: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      limit?: number;
      rows?: number;
      valueAreaPercent?: number;
      startTimeMs?: number;
      endTimeMs?: number;
    }) => Promise<Record<string, unknown>>;
  };
  deltaProfile?: {
    get: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      startTimeMs?: number;
      endTimeMs?: number;
      ticksPerRow?: number;
      limit?: number;
    }) => Promise<Record<string, unknown>>;
  };
  orderbook?: {
    get: (params: {
      instrumentId?: string;
      symbol: string;
      depth?: number;
      aggregationStep?: number;
      forceRefresh?: boolean;
    }) => Promise<OrderBookSnapshotView>;
    resync: (params: {
      instrumentId?: string;
      symbol: string;
      depth?: number;
      aggregationStep?: number;
    }) => Promise<OrderBookSnapshotView>;
  };
  timesales?: {
    get: (params: {
      instrumentId?: string;
      symbol: string;
      limit?: number;
      seedRecent?: boolean;
    }) => Promise<TimeSalesResponse>;
  };
  stream?: {
    subscribe: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      exclusiveView?: boolean;
      autoBackfill?: boolean;
    }) => Promise<Record<string, unknown>>;
    unsubscribe: (params: {
      instrumentId: string;
      timeframe?: string;
    }) => Promise<Record<string, unknown>>;
    getStatus: () => Promise<MarketStreamStatus>;
    onEvent: (
      callback: (event: {
        type: string;
        seq: number;
        timestampMs: number;
        payload: Record<string, unknown>;
      }) => void,
    ) => () => void;
    dispatchStreamEvent?: (event: {
      type: string;
      seq?: number;
      timestampMs?: number;
      payload: Record<string, unknown>;
    }) => void;
  };
  settings?: {
    get: (key: string) => Promise<{
      key: string;
      exists: boolean;
      value: Record<string, unknown> | null;
      updatedAt: string | null;
    }>;
    set: (
      key: string,
      value: Record<string, unknown>,
    ) => Promise<{
      key: string;
      value: Record<string, unknown>;
      category: string;
      updatedAt: string;
    }>;
  };
  auth?: {
    getSession: () => Promise<AuthSessionResponse>;
    login: (params: {
      email: string;
      password: string;
      rememberMe?: boolean;
    }) => Promise<AuthSessionResponse>;
    register: (params: {
      fullName: string;
      email: string;
      password: string;
      confirmPassword: string;
      acceptTerms: boolean;
      rememberMe?: boolean;
    }) => Promise<AuthSessionResponse>;
    logout: () => Promise<{ status: string; revoked?: boolean }>;
    importLegacyWorkspace: (
      importValues: boolean,
    ) => Promise<{
      imported: boolean;
      importedKeys: string[];
      workspace: Record<string, { value: Record<string, unknown>; version?: number; updatedAt?: string }>;
    }>;
  };
  workspace?: {
    getAll: () => Promise<{
      userId: string;
      settings: Record<string, { value: Record<string, unknown>; version?: number; updatedAt?: string }>;
    }>;
    saveKey: (params: {
      key: string;
      value: Record<string, unknown>;
      category?: string;
      expectedVersion?: number;
    }) => Promise<Record<string, unknown>>;
  };
  options?: {
    chain: (params: {
      underlying?: string;
      provider?: string;
      expiry?: string;
      spotPrice?: number;
      spot_price?: number;
    }) => Promise<OptionChainSnapshot>;
  };
  windowControls: {
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<boolean>;
    isMaximized: () => Promise<boolean>;
    close: () => Promise<void>;
  };
}

declare global {
  interface Window {
    insiderview?: InsiderviewBridge;
  }
}
