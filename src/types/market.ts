export type AssetCategory = 'FOREX' | 'CRYPTO' | 'STOCK' | 'INDEX' | 'OPTIONS';
export type ProductType = 'SPOT' | 'FUTURES' | 'FOREX' | 'STOCK' | 'INDEX' | 'OPTIONS';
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
  | '10s'
  | '15s'
  | '30s'
  | '45s'
  | '1m'
  | '2m'
  | '3m'
  | '5m'
  | '10m'
  | '15m'
  | '30m'
  | '45m'
  | '1h'
  | '2h'
  | '3h'
  | '4h'
  | '6h'
  | '8h'
  | '12h'
  | '1D'
  | '1W'
  | '1M'
  | '3M'
  | '6M'
  | '12M'
  | '1T'
  | '10T'
  | '100T'
  | '250T'
  | '500T'
  | '1000T';

export type Timeframe = StandardTimeframe | (string & {});

export type ChartType =
  | 'candlestick'
  | 'volume-candles'
  | 'line'
  | 'hollow-candles'
  | 'heikin-ashi'
  | 'renko'
  | 'line-break'
  | 'range-bars'
  | 'tick-bars'
  | 'point-and-figure'
  | 'footprint';

export type RangeBarVariant = 'grid' | 'range-us' | 'range-x' | 'range-z' | 'range-xv';
export type RenkoVariant = 'classic' | 'mean' | 'unirenko';
export type RthEthSessionMode = 'ETH' | 'RTH';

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
  exchange?: ExchangeFilter;
  timeframe: Timeframe;
  chartType: ChartType;
  indicators?: IndicatorConfig[];
  visibleLogicalRange?: { from: number; to: number } | null;
  priceScaleMode?: PriceScaleModeId;
  autoScale?: boolean;
  tabType?: 'chart' | 'option-chain' | 'scanner' | 'journal' | 'calendar' | 'cot';
  optionChainUnderlying?: string;
  optionChainProvider?: string;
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

export type CanonicalIntegrityStatus =
  | 'PROVIDER_COMPLETENESS_UNKNOWN'
  | 'NO_KNOWN_LOCAL_LOSS'
  | 'DEGRADED_LOCAL_OVERFLOW'
  | 'DEGRADED_DISCONNECT_GAP'
  | 'DEGRADED_UNKNOWN_ATTRIBUTION'
  | 'UNCERTAIN_CRASH_GAP'
  | 'RECONCILED_OHLCV_CONDITIONAL';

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
  buyVolume?: number;
  sellVolume?: number;
  tradeCount?: number;
  volumeAvailable?: boolean;
  volumeUnit?: string;
  isComplete: boolean;
  source: string;
  ingestedAt: string;
  tickCount?: number;
  hasIncompleteVolume?: boolean;
  dataQuality?: string;
  integrityStatus?: CanonicalIntegrityStatus | string;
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
  integrityStatus?: CanonicalIntegrityStatus | string;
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

export type FootprintStyleMode =
  | 'volume'
  | 'bid-ask'
  | 'delta'
  | 'bid-ask-profile'
  | 'volume-delta'
  | 'trades'
  | 'profile-bid-ask'
  | 'delta-pct'
  | 'bid-ask-delta';

export type FootprintImbalanceMode = 'diagonal' | 'horizontal';

export type FootprintClusterAlignment = 'left' | 'center' | 'right';

export type FootprintBlockSizeMode = 'auto' | 'manual' | 'atr';

export type FootprintScalingMode = 'per-bar' | 'visible-viewport';

export interface StackedImbalanceZone {
  candleOpenMs: number;
  side: 'BUY' | 'SELL';
  priceTop: number;
  priceBottom: number;
  levelsCount: number;
  prices: number[];
  mitigatedAtMs?: number | null;
  isMitigated?: boolean;
}

export interface NakedPocLine {
  candleOpenMs: number;
  price: number;
  volume: number;
  mitigatedAtMs?: number | null;
  isMitigated?: boolean;
}

export interface UnfinishedBusinessLevel {
  candleOpenMs: number;
  extreme: 'HIGH' | 'LOW';
  price: number;
  bidVolume: number;
  askVolume: number;
  mitigatedAtMs?: number | null;
  isMitigated?: boolean;
}

export interface FootprintAuctionSignal {
  candleOpenMs: number;
  kind: 'ABSORPTION' | 'EXHAUSTION' | 'SINGLE_PRINT';
  side: 'BUY' | 'SELL';
  priceLevel: number;
  volume: number;
  delta: number;
  ratio: number;
  label: string;
}

export interface FootprintDisplaySettings {
  styleMode?: FootprintStyleMode;
  dataMode?: 'all' | 'executed-trades-only';
  clusterAlignment?: FootprintClusterAlignment;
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
  imbalanceMinDiff?: number;
  imbalanceMode?: FootprintImbalanceMode;
  imbalanceIgnoreZeroEdge?: boolean;
  highlightStackedImbalance?: boolean;
  stackedImbalanceMinLevels?: number;
  stackedBuyColor?: string;
  stackedSellColor?: string;
  extendStackedZones?: boolean;
  unmitigatedZonesOnly?: boolean;
  showNakedPoc?: boolean;
  nakedPocColor?: string;
  stackedZoneOpacity?: number;
  showUnfinishedBusiness?: boolean;
  unfinishedBusinessColor?: string;
  extendUnfinishedLines?: boolean;
  unmitigatedUnfinishedOnly?: boolean;
  showAbsorptionZones?: boolean;
  absorptionColor?: string;
  showExhaustionPrints?: boolean;
  exhaustionColor?: string;
  showSinglePrintNodes?: boolean;
  tickMultiplier: FootprintTickGroupingMode;
  fontSize: number;
  cellOpacity: number;
  showUnclassifiedBadge: boolean;
  showCellColor?: boolean;
  showVolumeHistogram?: boolean;
  showValueArea?: boolean;
  showClusterBorder?: boolean;
  buyCellColor?: string;
  sellCellColor?: string;
  showBarHeaderStats?: boolean;
  showBarDelta?: boolean;
  showBarTotalVolume?: boolean;
  showBarCvd?: boolean;
  showBarDeltaChange?: boolean;
  showBarMaxMinDelta?: boolean;
  showBarDeltaFinish?: boolean;
  showBarBuySellPct?: boolean;
  showBarTradeCount?: boolean;
  showBarDeltaPct?: boolean;
  showBarCotHighLow?: boolean;
  barStatsFontSize?: number;
  barStatsPlacement?: 'table' | 'candle';
  // Pro Cluster Features
  scalingMode?: FootprintScalingMode;
  minClusterVolumeFilter?: number;
  whaleClusterThreshold?: number;
  whaleClusterColor?: string;
  showClusterHoverInspector?: boolean;
  autoLodEnabled?: boolean;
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
  hidden?: boolean;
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
  pocColor: string; // default '#FACC15'
  pocLineStyle: 'solid' | 'dashed' | 'dotted'; // default 'solid'
  showDevelopingPoc: boolean; // default false
  developingPocColor: string; // default '#FACC15'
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

  // Institutional Pro Analytics (Noise Removal + Structural Levels)
  institutionalMode?: boolean; // default true: dims retail noise rows, highlights >= Z-score nodes
  smoothingStrength?: 0 | 3 | 5; // default 3: Gaussian kernel smoothing
  showHvnLvn?: boolean; // default true: render HVN acceptance & LVN rejection bands/tags
  showNakedPoc?: boolean; // default true: extend untested prior session/period POC rays until mitigated
  hvnZThreshold?: number; // default 1.2
  lvnZThreshold?: number; // default -0.6

  // Periodic Volume Profile options
  period?: PeriodicVolumeProfilePeriod;
  periodMultiplier?: number; // 1..12 multiplier (e.g., 2 x 1D = 2D, 2 x 1W = Bi-Weekly)
  periodBoundary?: PeriodicVolumeProfileBoundary; // 'auto' | 'utc' | 'ny_close' | 'ist'
  maxPeriods?: number; // 0 = all loaded, or 5/10/20/50 most recent periods
  showPeriodSeparators?: boolean; // vertical boundary line + period label
  extendPocRight?: boolean; // extend POC line right across subsequent bars

  // Coordinates Tab
  coordinateBar1: number; // e.g. 238
  coordinateBar2: number; // e.g. 299

  // Visibility Tab
  visibility: VolumeProfileVisibilitySettings;
}

export type PeriodicVolumeProfilePeriod =
  | '15m'
  | '30m'
  | '1h'
  | '2h'
  | '4h'
  | '1D'
  | '1W'
  | '1M'
  | '3M';

export type PeriodicVolumeProfileBoundary = 'auto' | 'utc' | 'ny_close' | 'ist';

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
  pocColor: '#FACC15',
  pocLineStyle: 'solid',
  showDevelopingPoc: false,
  developingPocColor: '#FACC15',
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
  institutionalMode: true,
  smoothingStrength: 3,
  showHvnLvn: true,
  showNakedPoc: true,
  hvnZThreshold: 0.95,
  lvnZThreshold: -0.55,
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
  widthPercent: 35,
  rowSize: 32,
  showVah: true,
  vahColor: '#A855F7',
  showVal: true,
  valColor: '#A855F7',
  vahValColor: '#A855F7',
  showPoc: true,
  pocColor: '#FACC15',
  showLabels: true,
  showNakedPoc: true,
  showHvnLvn: true,
  showDevelopingPoc: false,
  showDevelopingVa: false,
  period: '1W',
  periodMultiplier: 1,
  periodBoundary: 'auto',
  maxPeriods: 20,
  showPeriodSeparators: true,
  extendPocRight: false,
};

export type VolumeBubbleMode = 'auto' | 'scalp' | 'day' | 'swing';

export interface InstitutionalVolumeBubbleSettings {
  enabled: boolean;
  hidden?: boolean;
  /** 'auto' selects scalp (<1m), day (1m–5m), swing (>=15m); or pin explicitly */
  mode: VolumeBubbleMode;
  /** Rolling / time-of-day percentile cutoff (85..99.5) */
  percentileCutoff: number;
  /** Minimum relative volume vs session time-of-day baseline (1.0..5.0) */
  minRelativeVolume: number;
  /** Normalize against same time-of-day seasonality curve over last 10–20 sessions */
  useTimeOfDayNorm: boolean;
  /** Normalize volume to USD Notional (Volume × Price) */
  useNotionalUsd: boolean;
  /** Strict Top-N visible bubbles cap per viewport (anti-clutter LOD) */
  maxVisibleBubbles: number;
  /** Clamped bubble radius bounds in CSS px */
  minRadiusPx: number;
  maxRadiusPx: number;
  /** Pixel-space overlap ratio (0.40..0.90) for Dominant-Anchor collision lock */
  collisionMergeRatio: number;
  /** Delta pie split + neutral battle ring (Tier 1 real orderflow only) */
  showDeltaSplit: boolean;
  /** Stage 1 Live Absorption halo + Stage 2 Confirmed Trapped warning ring */
  showTrappedRing: boolean;
  /** Swing top-1% untested horizontal institutional rays (ATR body-close invalidation) */
  showInstitutionalRays: boolean;
  /** Boost bubbles near Session/Periodic VP or VWAP to 100%, dim mid-chop to 25% */
  contextKeyLevelDimming: boolean;
  /** Render compact formatted volume/notional text inside large bubbles */
  showVolumeText: boolean;
  opacity: number;
  buyColor: string;
  sellColor: string;
  neutralColor: string;
  trappedColor: string;
  rayColor: string;
}

export const VOLUME_BUBBLE_MODE_PRESETS: Record<
  Exclude<VolumeBubbleMode, 'auto'>,
  Pick<
    InstitutionalVolumeBubbleSettings,
    | 'percentileCutoff'
    | 'minRelativeVolume'
    | 'maxVisibleBubbles'
    | 'minRadiusPx'
    | 'maxRadiusPx'
    | 'showInstitutionalRays'
  >
> = {
  scalp: {
    percentileCutoff: 92,
    minRelativeVolume: 1.2,
    maxVisibleBubbles: 60,
    minRadiusPx: 4,
    maxRadiusPx: 18,
    showInstitutionalRays: false,
  },
  day: {
    percentileCutoff: 95,
    minRelativeVolume: 1.4,
    maxVisibleBubbles: 45,
    minRadiusPx: 4,
    maxRadiusPx: 22,
    showInstitutionalRays: false,
  },
  swing: {
    percentileCutoff: 98.5,
    minRelativeVolume: 2.0,
    maxVisibleBubbles: 22,
    minRadiusPx: 6,
    maxRadiusPx: 26,
    showInstitutionalRays: true,
  },
};

export const DEFAULT_VOLUME_BUBBLE_SETTINGS: InstitutionalVolumeBubbleSettings = {
  enabled: false,
  hidden: false,
  mode: 'auto',
  percentileCutoff: 95,
  minRelativeVolume: 1.3,
  useTimeOfDayNorm: true,
  useNotionalUsd: true,
  maxVisibleBubbles: 30,
  minRadiusPx: 5,
  maxRadiusPx: 24,
  collisionMergeRatio: 0.65,
  showDeltaSplit: true,
  showTrappedRing: true,
  showInstitutionalRays: true,
  contextKeyLevelDimming: false,
  showVolumeText: true,
  opacity: 0.88,
  buyColor: '#089981',
  sellColor: '#F23645',
  neutralColor: '#F59E0B',
  trappedColor: '#FACC15',
  rayColor: '#38BDF8',
};

export const DEFAULT_AVP_SETTINGS: VolumeProfileSettings = {
  ...DEFAULT_VOLUME_PROFILE_SETTINGS,
  enabled: false,
  isFixedRange: false,
  placement: 'left',
  widthPercent: 30,
};

export interface MarketProfileSettings {
  enabled: boolean;
  hidden?: boolean;
  mode: 'merged' | 'split';
  bracketPeriodMinutes: number;
  valueAreaPercent: number;
  tickSizeMultiplier: number;
  sessionMode: 'daily' | 'visible_range';

  // TPO Display
  showLetters: boolean;
  showTpoProfile: boolean;
  colorScheme: 'rainbow' | 'atas_dark' | 'monochrome' | 'gradient';

  // Levels
  showTpoPoc: boolean;
  tpoPocColor: string;
  extendTpoPoc: boolean;

  showValueArea: boolean;
  vahColor: string;
  valColor: string;
  valueAreaShading: boolean;
  valueAreaOpacity: number;

  // Dual Profile (Volume Profile alongside TPO)
  showVolumeProfile: boolean;
  showVPoc: boolean;
  vPocColor: string;
  extendVPoc: boolean;

  // Initial Balance (IB)
  showInitialBalance: boolean;
  ibColor: string;
  showIbExtensions: boolean;

  // Order Flow Advanced Signals
  showSinglePrints: boolean;
  singlePrintColor: string;
  showPoorExtremes: boolean;
  poorExtremeColor: string;

  widthPercent: number;
  placement: 'left' | 'right';
}

export const DEFAULT_MARKET_PROFILE_SETTINGS: MarketProfileSettings = {
  enabled: false,
  mode: 'merged',
  bracketPeriodMinutes: 30,
  valueAreaPercent: 70,
  tickSizeMultiplier: 1,
  sessionMode: 'daily',
  showLetters: true,
  showTpoProfile: true,
  colorScheme: 'rainbow',
  showTpoPoc: true,
  tpoPocColor: '#FF9800',
  extendTpoPoc: true,
  showValueArea: true,
  vahColor: '#00E5FF',
  valColor: '#00E5FF',
  valueAreaShading: true,
  valueAreaOpacity: 0.18,
  showVolumeProfile: false,
  showVPoc: true,
  vPocColor: '#E91E63',
  extendVPoc: true,
  showInitialBalance: true,
  ibColor: '#E040FB',
  showIbExtensions: true,
  showSinglePrints: true,
  singlePrintColor: '#00E676',
  showPoorExtremes: true,
  poorExtremeColor: '#FF5252',
  widthPercent: 40,
  placement: 'left',
};

export type VdtTripleProfileScopeMode = 'visible' | 'session' | 'periodic' | 'last_n';
export type VdtPeriodicPeriod = '15m' | '1h' | '4h' | '1D' | '1W' | '1M' | '3M';

export interface VdtTripleProfileSettings {
  enabled: boolean;
  hidden?: boolean;
  scope: VdtTripleProfileScopeMode;
  periodicPeriod: VdtPeriodicPeriod;
  lookbackBars: number;
  rowCount: number;
  widthPercent: number;
  confluenceThreshold: number;
  showTopHud: boolean;
  showConfluenceZones: boolean;
  showTimeBracket: boolean;
  showVwapLine: boolean;
  dimLvnRows: boolean;
}

export const DEFAULT_VDT_TRIPLE_PROFILE_SETTINGS: VdtTripleProfileSettings = {
  enabled: false,
  hidden: false,
  scope: 'visible',
  periodicPeriod: '1D',
  lookbackBars: 200,
  rowCount: 44,
  widthPercent: 24,
  confluenceThreshold: 0.58,
  showTopHud: false,
  showConfluenceZones: true,
  showTimeBracket: true,
  showVwapLine: true,
  dimLvnRows: true,
};

export type LiquidityRadarSensitivity = 'conservative' | 'balanced' | 'aggressive';
export type LiquidityRadarGhostWindowSec = 30 | 60 | 90 | 180;

export interface LiquidityRadarSettings {
  enabled: boolean;
  hidden?: boolean;
  showGhostDom: boolean;
  showWhaleRails: boolean;
  showSpoofAlerts: boolean;
  showIcebergBadges: boolean;
  /** Aggregate 5 public crypto venues (Binance 5000 + Coinbase + Kraken + OKX + Bitfinex) with zoom-adaptive wide-range clustering. */
  multiVenueWideRange?: boolean;
  /** Draw subtle historical 2D Price×Time resting-liquidity heatmap bands behind candles (DuckDB + live trail). */
  showHistoricalHeatmapRibbon?: boolean;
  /** Opacity of historical 2D heatmap ribbon bands (0.15..0.85, default 0.38 keeps candles crystal clear). */
  ribbonOpacity?: number;
  /** Overlay real-time Crypto Futures liquidation diamonds (Shorts / Longs -$K) via public @forceOrder stream. */
  showLiquidations?: boolean;
  sensitivity: LiquidityRadarSensitivity;
  ghostWindowSec: LiquidityRadarGhostWindowSec;
  domWidthPx: number;
  maxRailsPerSide: number;
}

export interface WideLiquidityBookLevel {
  price: number;
  quantity: number;
}

export interface WideLiquidityBookSnapshot {
  symbol: string;
  baseAsset: string;
  venues: string[];
  venueCount: number;
  midpoint: number;
  minPrice: number;
  maxPrice: number;
  bids: WideLiquidityBookLevel[];
  asks: WideLiquidityBookLevel[];
  updatedAtMs: number;
  source: 'WORKER_MULTI_VENUE' | 'DIRECT_MULTI_VENUE' | 'BINANCE_DEEP_5000';
}

export const DEFAULT_LIQUIDITY_RADAR_SETTINGS: LiquidityRadarSettings = {
  enabled: false,
  hidden: false,
  showGhostDom: true,
  showWhaleRails: true,
  showSpoofAlerts: true,
  showIcebergBadges: true,
  multiVenueWideRange: true,
  showHistoricalHeatmapRibbon: true,
  ribbonOpacity: 0.38,
  showLiquidations: true,
  sensitivity: 'balanced',
  ghostWindowSec: 90,
  domWidthPx: 76,
  maxRailsPerSide: 6,
};

export type FiftyTwoWeekLineStyle = 'solid' | 'dashed' | 'dotted';
export type FiftyTwoWeekSource = 'hl' | 'close';
export type FiftyTwoWeekLabelPosition = 'right' | 'left';
export type FiftyTwoWeekLineExtend = 'full' | 'from_level' | 'right_half';

export interface FiftyTwoWeekTimeframeBand {
  enabled: boolean;
  min: number;
  max: number;
}

export interface FiftyTwoWeekTimeframeVisibility {
  seconds: FiftyTwoWeekTimeframeBand;
  minutes: FiftyTwoWeekTimeframeBand;
  hours: FiftyTwoWeekTimeframeBand;
  days: FiftyTwoWeekTimeframeBand;
  weeks: FiftyTwoWeekTimeframeBand;
  months: FiftyTwoWeekTimeframeBand;
}

export interface FiftyTwoWeekLineConfig {
  enabled: boolean;
  color: string;
  lineWidth: number;
  lineStyle: FiftyTwoWeekLineStyle;
  opacity: number;
  labelText: string;
}

export interface FiftyTwoWeekHighLowSettings {
  enabled: boolean;
  hidden?: boolean;
  /** Lookback window in weeks (default 52) */
  lookbackWeeks: number;
  /** Calculation source: High/Low wicks or Close */
  source: FiftyTwoWeekSource;
  /** Horizontal span: full chart, from exact 52W bar to right, or right-half */
  extendMode: FiftyTwoWeekLineExtend;
  /** Label alignment on chart */
  labelPosition: FiftyTwoWeekLabelPosition;
  showLabels: boolean;
  showPriceInLabel: boolean;
  showDistancePct: boolean;
  showDateInLabel: boolean;
  showShadedZone: boolean;
  shadedZoneOpacity: number;
  highLine: FiftyTwoWeekLineConfig;
  lowLine: FiftyTwoWeekLineConfig;
  midLine: FiftyTwoWeekLineConfig;
  /** Coordinate mode: live auto-computed 52W levels or manually pinned custom coordinates */
  coordinateMode: 'auto' | 'custom';
  customHighPrice: number | null;
  customHighTimeSec: number | null;
  customLowPrice: number | null;
  customLowTimeSec: number | null;
  /** Timeframe visibility matrix (Seconds / Minutes / Hours / Days / Weeks / Months) */
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_FIFTY_TWO_WEEK_HL_SETTINGS: FiftyTwoWeekHighLowSettings = {
  enabled: false,
  hidden: false,
  lookbackWeeks: 52,
  source: 'hl',
  extendMode: 'full',
  labelPosition: 'right',
  showLabels: true,
  showPriceInLabel: true,
  showDistancePct: true,
  showDateInLabel: true,
  showShadedZone: false,
  shadedZoneOpacity: 0.06,
  highLine: {
    enabled: true,
    color: '#10B981',
    lineWidth: 2,
    lineStyle: 'dashed',
    opacity: 0.92,
    labelText: '52W H',
  },
  lowLine: {
    enabled: true,
    color: '#EF4444',
    lineWidth: 2,
    lineStyle: 'dashed',
    opacity: 0.92,
    labelText: '52W L',
  },
  midLine: {
    enabled: false,
    color: '#64748B',
    lineWidth: 1,
    lineStyle: 'dotted',
    opacity: 0.72,
    labelText: '52W 50%',
  },
  coordinateMode: 'auto',
  customHighPrice: null,
  customHighTimeSec: null,
  customLowPrice: null,
  customLowTimeSec: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  },
};

// ---------------------------------------------------------------------------
// Tier 1 Institutional Session-Level Indicators: CPR Pivots, Prev H/L/C, ORB
// ---------------------------------------------------------------------------

export type CprPivotMethod = 'cpr_standard' | 'cpr_only' | 'camarilla' | 'fibonacci';
export type CprPivotPeriod = 'daily' | 'weekly' | 'monthly';
export type SessionTimezoneMode = 'auto' | 'ist' | 'utc' | 'ny' | 'london';

export interface CprPivotsSettings {
  enabled: boolean;
  hidden?: boolean;
  pivotMethod: CprPivotMethod;
  period: CprPivotPeriod;
  sessionTimezone: SessionTimezoneMode;
  extendMode: FiftyTwoWeekLineExtend;
  labelPosition: FiftyTwoWeekLabelPosition;
  showLabels: boolean;
  showPriceInLabel: boolean;
  showCprCloud: boolean;
  cprCloudOpacity: number;
  showVirginCpr: boolean;
  showS3R3: boolean;
  cprLine: FiftyTwoWeekLineConfig;
  pivotLine: FiftyTwoWeekLineConfig;
  resistanceLine: FiftyTwoWeekLineConfig;
  supportLine: FiftyTwoWeekLineConfig;
  virginCprLine: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customPrevHigh: number | null;
  customPrevLow: number | null;
  customPrevClose: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_CPR_PIVOTS_SETTINGS: CprPivotsSettings = {
  enabled: false,
  hidden: false,
  pivotMethod: 'cpr_standard',
  period: 'daily',
  sessionTimezone: 'auto',
  extendMode: 'from_level',
  labelPosition: 'right',
  showLabels: true,
  showPriceInLabel: true,
  showCprCloud: true,
  cprCloudOpacity: 0.12,
  showVirginCpr: true,
  showS3R3: true,
  cprLine: {
    enabled: true,
    color: '#3B82F6',
    lineWidth: 2,
    lineStyle: 'dashed',
    opacity: 0.9,
    labelText: 'CPR',
  },
  pivotLine: {
    enabled: true,
    color: '#F59E0B',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.95,
    labelText: 'PP',
  },
  resistanceLine: {
    enabled: true,
    color: '#EF4444',
    lineWidth: 1,
    lineStyle: 'dashed',
    opacity: 0.85,
    labelText: 'R',
  },
  supportLine: {
    enabled: true,
    color: '#10B981',
    lineWidth: 1,
    lineStyle: 'dashed',
    opacity: 0.85,
    labelText: 'S',
  },
  virginCprLine: {
    enabled: true,
    color: '#A855F7',
    lineWidth: 1,
    lineStyle: 'dotted',
    opacity: 0.85,
    labelText: 'Virgin CPR',
  },
  coordinateMode: 'auto',
  customPrevHigh: null,
  customPrevLow: null,
  customPrevClose: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 4 },
    days: { enabled: false, min: 1, max: 366 },
    weeks: { enabled: false, min: 1, max: 52 },
    months: { enabled: false, min: 1, max: 12 },
  },
};

export interface PrevHighLowSettings {
  enabled: boolean;
  hidden?: boolean;
  sessionTimezone: SessionTimezoneMode;
  extendMode: FiftyTwoWeekLineExtend;
  labelPosition: FiftyTwoWeekLabelPosition;
  showLabels: boolean;
  showPriceInLabel: boolean;
  showDistancePct: boolean;
  pdhLine: FiftyTwoWeekLineConfig;
  pdlLine: FiftyTwoWeekLineConfig;
  pdcLine: FiftyTwoWeekLineConfig;
  pwhLine: FiftyTwoWeekLineConfig;
  pwlLine: FiftyTwoWeekLineConfig;
  pmhLine: FiftyTwoWeekLineConfig;
  pmlLine: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customPdh: number | null;
  customPdl: number | null;
  customPdc: number | null;
  customPwh: number | null;
  customPwl: number | null;
  customPmh: number | null;
  customPml: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_PREV_HLC_SETTINGS: PrevHighLowSettings = {
  enabled: false,
  hidden: false,
  sessionTimezone: 'auto',
  extendMode: 'full',
  labelPosition: 'right',
  showLabels: true,
  showPriceInLabel: true,
  showDistancePct: true,
  pdhLine: {
    enabled: true,
    color: '#10B981',
    lineWidth: 2,
    lineStyle: 'dashed',
    opacity: 0.92,
    labelText: 'PDH',
  },
  pdlLine: {
    enabled: true,
    color: '#EF4444',
    lineWidth: 2,
    lineStyle: 'dashed',
    opacity: 0.92,
    labelText: 'PDL',
  },
  pdcLine: {
    enabled: true,
    color: '#94A3B8',
    lineWidth: 1,
    lineStyle: 'dotted',
    opacity: 0.8,
    labelText: 'PDC',
  },
  pwhLine: {
    enabled: true,
    color: '#38BDF8',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.88,
    labelText: 'PWH',
  },
  pwlLine: {
    enabled: true,
    color: '#F97316',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.88,
    labelText: 'PWL',
  },
  pmhLine: {
    enabled: false,
    color: '#A855F7',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.88,
    labelText: 'PMH',
  },
  pmlLine: {
    enabled: false,
    color: '#EC4899',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.88,
    labelText: 'PML',
  },
  coordinateMode: 'auto',
  customPdh: null,
  customPdl: null,
  customPdc: null,
  customPwh: null,
  customPwl: null,
  customPmh: null,
  customPml: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: false, min: 1, max: 52 },
    months: { enabled: false, min: 1, max: 12 },
  },
};

export type OrbDurationMinutes = 5 | 15 | 30 | 60;

export interface OrbSettings {
  enabled: boolean;
  hidden?: boolean;
  durationMinutes: OrbDurationMinutes;
  sessionTimezone: SessionTimezoneMode;
  extendMode: FiftyTwoWeekLineExtend;
  labelPosition: FiftyTwoWeekLabelPosition;
  showLabels: boolean;
  showPriceInLabel: boolean;
  showOrbBox: boolean;
  orbBoxOpacity: number;
  showTargets: boolean;
  targetMultiplier1: number;
  targetMultiplier2: number;
  highLine: FiftyTwoWeekLineConfig;
  lowLine: FiftyTwoWeekLineConfig;
  midLine: FiftyTwoWeekLineConfig;
  targetLine: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customOrh: number | null;
  customOrl: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_ORB_SETTINGS: OrbSettings = {
  enabled: false,
  hidden: false,
  durationMinutes: 15,
  sessionTimezone: 'auto',
  extendMode: 'from_level',
  labelPosition: 'right',
  showLabels: true,
  showPriceInLabel: true,
  showOrbBox: true,
  orbBoxOpacity: 0.1,
  showTargets: true,
  targetMultiplier1: 1,
  targetMultiplier2: 2,
  highLine: {
    enabled: true,
    color: '#10B981',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.94,
    labelText: 'ORH',
  },
  lowLine: {
    enabled: true,
    color: '#EF4444',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.94,
    labelText: 'ORL',
  },
  midLine: {
    enabled: true,
    color: '#F59E0B',
    lineWidth: 1,
    lineStyle: 'dotted',
    opacity: 0.78,
    labelText: 'ORM',
  },
  targetLine: {
    enabled: true,
    color: '#38BDF8',
    lineWidth: 1,
    lineStyle: 'dashed',
    opacity: 0.75,
    labelText: 'ORB',
  },
  coordinateMode: 'auto',
  customOrh: null,
  customOrl: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 1 },
    days: { enabled: false, min: 1, max: 366 },
    weeks: { enabled: false, min: 1, max: 52 },
    months: { enabled: false, min: 1, max: 12 },
  },
};

// ---------------------------------------------------------------------------
// Tier 2 Smart Money & Price Action Indicators
//   1. Market Structure (BOS & CHoCH + HH/HL/LH/LL)
//   2. Fair Value Gaps (FVG + 50% CE + Auto-Mitigation)
//   3. Order Blocks & Equal Highs/Lows (OB + EQH/EQL + Liquidity Sweeps)
//   4. Auto Support & Resistance (Multi-Touch Pivot Zones + Role Reversal)
// ---------------------------------------------------------------------------

export type Tier2SmcTarget = 'bos_choch' | 'fvg' | 'ob_eqhl' | 'auto_sr';

export type SmcBreakConfirmMode = 'close' | 'wick';
export type SmcMitigationMode = 'wick' | 'midpoint' | 'full';
export type OrderBlockSourceMode = 'wick' | 'body';

export interface BosChochSettings {
  enabled: boolean;
  hidden?: boolean;
  swingLength: number; // 3 | 5 | 8 | 10 | 15
  confirmMode: SmcBreakConfirmMode; // 'close' | 'wick'
  showBos: boolean;
  showChoch: boolean;
  showSwingLabels: boolean; // HH / HL / LH / LL
  maxEvents: number; // 8 | 15 | 25 | 40
  bullishLine: FiftyTwoWeekLineConfig;
  bearishLine: FiftyTwoWeekLineConfig;
  chochLine: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customLookbackBars: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_BOS_CHOCH_SETTINGS: BosChochSettings = {
  enabled: false,
  hidden: false,
  swingLength: 5,
  confirmMode: 'close',
  showBos: true,
  showChoch: true,
  showSwingLabels: true,
  maxEvents: 15,
  bullishLine: {
    enabled: true,
    color: '#10B981',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.9,
    labelText: 'BOS',
  },
  bearishLine: {
    enabled: true,
    color: '#EF4444',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.9,
    labelText: 'BOS',
  },
  chochLine: {
    enabled: true,
    color: '#F59E0B',
    lineWidth: 2,
    lineStyle: 'dashed',
    opacity: 0.94,
    labelText: 'CHoCH',
  },
  coordinateMode: 'auto',
  customLookbackBars: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  },
};

export interface FvgSettings {
  enabled: boolean;
  hidden?: boolean;
  minGapAtrMult: number; // 0 | 0.1 | 0.25 | 0.5
  mitigationMode: SmcMitigationMode; // 'wick' | 'midpoint' | 'full'
  showMitigated: boolean;
  showMidline: boolean; // 50% Consequent Encroachment (CE)
  showLabels: boolean;
  maxBoxes: number; // 5 | 10 | 15 | 25
  fillOpacity: number; // 0.05..0.45
  bullishZone: FiftyTwoWeekLineConfig;
  bearishZone: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customLookbackBars: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_FVG_SETTINGS: FvgSettings = {
  enabled: false,
  hidden: false,
  minGapAtrMult: 0.1,
  mitigationMode: 'midpoint',
  showMitigated: false,
  showMidline: true,
  showLabels: true,
  maxBoxes: 12,
  fillOpacity: 0.16,
  bullishZone: {
    enabled: true,
    color: '#10B981',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.85,
    labelText: 'Bull FVG',
  },
  bearishZone: {
    enabled: true,
    color: '#EF4444',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.85,
    labelText: 'Bear FVG',
  },
  coordinateMode: 'auto',
  customLookbackBars: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  },
};

export interface ObEqhlSettings {
  enabled: boolean;
  hidden?: boolean;
  swingLength: number; // 3 | 5 | 8 | 10
  obSourceMode: OrderBlockSourceMode; // 'wick' | 'body'
  mitigationMode: SmcMitigationMode; // 'wick' | 'midpoint' | 'full'
  showOrderBlocks: boolean;
  showMitigatedOb: boolean;
  showObMidline: boolean;
  maxOrderBlocks: number; // 3 | 5 | 8 | 12
  obFillOpacity: number; // 0.06..0.45
  showEqhl: boolean;
  eqhlToleranceAtr: number; // 0.1 | 0.15 | 0.25 | 0.4
  showSweeps: boolean;
  maxEqhl: number; // 4 | 6 | 10
  showLabels: boolean;
  bullObLine: FiftyTwoWeekLineConfig;
  bearObLine: FiftyTwoWeekLineConfig;
  eqhLine: FiftyTwoWeekLineConfig;
  eqlLine: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customLookbackBars: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_OB_EQHL_SETTINGS: ObEqhlSettings = {
  enabled: false,
  hidden: false,
  swingLength: 5,
  obSourceMode: 'wick',
  mitigationMode: 'wick',
  showOrderBlocks: true,
  showMitigatedOb: false,
  showObMidline: true,
  maxOrderBlocks: 6,
  obFillOpacity: 0.16,
  showEqhl: true,
  eqhlToleranceAtr: 0.2,
  showSweeps: true,
  maxEqhl: 6,
  showLabels: true,
  bullObLine: {
    enabled: true,
    color: '#06B6D4',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.9,
    labelText: 'Bull OB',
  },
  bearObLine: {
    enabled: true,
    color: '#F43F5E',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.9,
    labelText: 'Bear OB',
  },
  eqhLine: {
    enabled: true,
    color: '#F59E0B',
    lineWidth: 1,
    lineStyle: 'dotted',
    opacity: 0.92,
    labelText: 'EQH',
  },
  eqlLine: {
    enabled: true,
    color: '#38BDF8',
    lineWidth: 1,
    lineStyle: 'dotted',
    opacity: 0.92,
    labelText: 'EQL',
  },
  coordinateMode: 'auto',
  customLookbackBars: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  },
};

export interface AutoSrSettings {
  enabled: boolean;
  hidden?: boolean;
  pivotStrength: number; // 5 | 8 | 10 | 15 | 20
  lookbackBars: number; // 150 | 300 | 500 | 1000
  zoneWidthAtr: number; // 0.3 | 0.5 | 0.75 | 1.0
  minTouches: number; // 1 | 2 | 3
  maxZones: number; // 4 | 6 | 8 | 10
  extendMode: FiftyTwoWeekLineExtend;
  labelPosition: FiftyTwoWeekLabelPosition;
  showZones: boolean;
  zoneOpacity: number; // 0.05..0.35
  showLabels: boolean;
  showTouchCount: boolean;
  showPriceInLabel: boolean;
  showRoleReversal: boolean;
  supportLine: FiftyTwoWeekLineConfig;
  resistanceLine: FiftyTwoWeekLineConfig;
  flipLine: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customResistancePrice: number | null;
  customSupportPrice: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_AUTO_SR_SETTINGS: AutoSrSettings = {
  enabled: false,
  hidden: false,
  pivotStrength: 8,
  lookbackBars: 300,
  zoneWidthAtr: 0.5,
  minTouches: 2,
  maxZones: 6,
  extendMode: 'from_level',
  labelPosition: 'right',
  showZones: true,
  zoneOpacity: 0.12,
  showLabels: true,
  showTouchCount: true,
  showPriceInLabel: true,
  showRoleReversal: true,
  supportLine: {
    enabled: true,
    color: '#10B981',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.9,
    labelText: 'S',
  },
  resistanceLine: {
    enabled: true,
    color: '#EF4444',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.9,
    labelText: 'R',
  },
  flipLine: {
    enabled: true,
    color: '#A855F7',
    lineWidth: 1,
    lineStyle: 'dashed',
    opacity: 0.9,
    labelText: 'S/R Flip',
  },
  coordinateMode: 'auto',
  customResistancePrice: null,
  customSupportPrice: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  },
};

// ---------------------------------------------------------------------------
// Tier 4 Pro Geometric & Price-Action Overlays
//   1. Auto Fibonacci Retracement & Extensions (`auto_fib`)
//   2. Candlestick Pattern Recognition (`candle_patterns`)
//   3. Linear Regression Channel (`linreg_channel`)
//   4. ZigZag with % Move & Price Tags (`zigzag`)
// ---------------------------------------------------------------------------

export type Tier4OverlayTarget = 'auto_fib' | 'candle_patterns' | 'linreg_channel' | 'zigzag';

export type LinRegSourceMode = 'close' | 'hlc3' | 'hl2' | 'ohlc4';
export type ZigZagMode = 'percent' | 'atr';
export type CandlePatternDirectionFilter = 'all' | 'bullish' | 'bearish';

export interface AutoFibSettings {
  enabled: boolean;
  hidden?: boolean;
  lookbackBars: number; // 50 | 100 | 120 | 200 | 300
  reverseDirection: boolean;
  extendRight: boolean;
  showGoldenPocket: boolean;
  showExtensions: boolean; // 1.272 & 1.618
  showDiagonalLeg: boolean;
  showPrices: boolean;
  showLabels: boolean;
  labelPosition: FiftyTwoWeekLabelPosition;
  goldenPocketOpacity: number; // 0.04..0.35
  anchorLine: FiftyTwoWeekLineConfig;
  goldenLine: FiftyTwoWeekLineConfig;
  retracementLine: FiftyTwoWeekLineConfig;
  extensionLine: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customHighPrice: number | null;
  customLowPrice: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_AUTO_FIB_SETTINGS: AutoFibSettings = {
  enabled: false,
  hidden: false,
  lookbackBars: 120,
  reverseDirection: false,
  extendRight: true,
  showGoldenPocket: true,
  showExtensions: true,
  showDiagonalLeg: true,
  showPrices: true,
  showLabels: true,
  labelPosition: 'right',
  goldenPocketOpacity: 0.14,
  anchorLine: {
    enabled: true,
    color: '#94A3B8',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.85,
    labelText: '0 / 1',
  },
  goldenLine: {
    enabled: true,
    color: '#F59E0B',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.95,
    labelText: '0.618',
  },
  retracementLine: {
    enabled: true,
    color: '#38BDF8',
    lineWidth: 1,
    lineStyle: 'dashed',
    opacity: 0.85,
    labelText: 'Fib',
  },
  extensionLine: {
    enabled: true,
    color: '#A855F7',
    lineWidth: 1,
    lineStyle: 'dotted',
    opacity: 0.85,
    labelText: 'Ext',
  },
  coordinateMode: 'auto',
  customHighPrice: null,
  customLowPrice: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  },
};

export interface CandlePatternsSettings {
  enabled: boolean;
  hidden?: boolean;
  directionFilter: CandlePatternDirectionFilter;
  showEngulfing: boolean;
  showHammerStar: boolean;
  showDoji: boolean;
  showMorningEveningStar: boolean;
  showInsideBar: boolean;
  trendFilter: boolean;
  maxLabels: number; // 10 | 25 | 40 | 60
  bullishStyle: FiftyTwoWeekLineConfig;
  bearishStyle: FiftyTwoWeekLineConfig;
  neutralStyle: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customLookbackBars: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_CANDLE_PATTERNS_SETTINGS: CandlePatternsSettings = {
  enabled: false,
  hidden: false,
  directionFilter: 'all',
  showEngulfing: true,
  showHammerStar: true,
  showDoji: true,
  showMorningEveningStar: true,
  showInsideBar: true,
  trendFilter: true,
  maxLabels: 25,
  bullishStyle: {
    enabled: true,
    color: '#10B981',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.95,
    labelText: 'Bull',
  },
  bearishStyle: {
    enabled: true,
    color: '#EF4444',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.95,
    labelText: 'Bear',
  },
  neutralStyle: {
    enabled: true,
    color: '#F59E0B',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.9,
    labelText: 'Neutral',
  },
  coordinateMode: 'auto',
  customLookbackBars: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  },
};

export interface LinRegChannelSettings {
  enabled: boolean;
  hidden?: boolean;
  length: number; // 30 | 50 | 100 | 150 | 200 | 300
  source: LinRegSourceMode;
  upperMult: number; // 1.0..4.0
  lowerMult: number; // 1.0..4.0
  showInnerBands: boolean; // ±1σ inner dotted rails
  extendRight: boolean;
  showFill: boolean;
  fillOpacity: number; // 0.03..0.35
  showRSquared: boolean;
  midLine: FiftyTwoWeekLineConfig;
  upperLine: FiftyTwoWeekLineConfig;
  lowerLine: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customLength: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_LINREG_CHANNEL_SETTINGS: LinRegChannelSettings = {
  enabled: false,
  hidden: false,
  length: 100,
  source: 'close',
  upperMult: 2.0,
  lowerMult: 2.0,
  showInnerBands: true,
  extendRight: true,
  showFill: true,
  fillOpacity: 0.09,
  showRSquared: true,
  midLine: {
    enabled: true,
    color: '#3B82F6',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.95,
    labelText: 'Reg Mid',
  },
  upperLine: {
    enabled: true,
    color: '#EF4444',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.9,
    labelText: 'Reg Upper',
  },
  lowerLine: {
    enabled: true,
    color: '#10B981',
    lineWidth: 1,
    lineStyle: 'solid',
    opacity: 0.9,
    labelText: 'Reg Lower',
  },
  coordinateMode: 'auto',
  customLength: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  },
};

export interface ZigZagSettings {
  enabled: boolean;
  hidden?: boolean;
  mode: ZigZagMode; // 'percent' | 'atr'
  deviationPct: number; // 0.25..20
  atrMult: number; // 0.5..10
  depth: number; // 2..20
  showPercentLabels: boolean;
  showPriceLabels: boolean;
  showPointsDelta: boolean;
  showUnconfirmedLeg: boolean;
  bullishLeg: FiftyTwoWeekLineConfig;
  bearishLeg: FiftyTwoWeekLineConfig;
  coordinateMode: 'auto' | 'custom';
  customLookbackBars: number | null;
  visibility: FiftyTwoWeekTimeframeVisibility;
}

export const DEFAULT_ZIGZAG_SETTINGS: ZigZagSettings = {
  enabled: false,
  hidden: false,
  mode: 'percent',
  deviationPct: 3.0,
  atrMult: 2.5,
  depth: 5,
  showPercentLabels: true,
  showPriceLabels: true,
  showPointsDelta: false,
  showUnconfirmedLeg: true,
  bullishLeg: {
    enabled: true,
    color: '#10B981',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.92,
    labelText: 'Up Leg',
  },
  bearishLeg: {
    enabled: true,
    color: '#EF4444',
    lineWidth: 2,
    lineStyle: 'solid',
    opacity: 0.92,
    labelText: 'Down Leg',
  },
  coordinateMode: 'auto',
  customLookbackBars: null,
  visibility: {
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
  },
};

export type DeltaProfileCalculationMode = 'real_volume' | 'intrabar_1m' | 'auto';
export type DeltaProfileScopeMode = 'visible' | 'session' | 'periodic';
export type DeltaProfileDisplayMode =
  | 'net_delta'
  | 'bid_ask_butterfly'
  | 'delta_pct'
  | 'cumulative';
export type DeltaProfileRowLayout = 'auto_rows' | 'ticks_per_row';

export interface DeltaProfileSettings {
  enabled: boolean;
  hidden?: boolean;
  positiveColor: string; // default '#22C55E'
  negativeColor: string; // default '#EF4444'
  widthPercent: number; // default 30 (range 10 - 100)
  opacity: number; // default 0.85 (range 0.1 - 1.0)
  ticksPerRow: number; // default 1 (1, 2, 5, 10, etc.)
  rowLayout?: DeltaProfileRowLayout; // default 'auto_rows' for indicator, 'ticks_per_row' for ADP/FRDP
  rowsCount?: number; // default 48 (range 16 - 160) when rowLayout === 'auto_rows'
  scopeMode?: DeltaProfileScopeMode; // default 'visible' ('visible' | 'session' | 'periodic')
  periodicInterval?: '1h' | '4h' | '1D' | '1W'; // default '4h'
  sessionTimezone?: string; // 'UTC' | 'Exchange' | 'Asia/Kolkata' | 'America/New_York' | 'Europe/London'
  displayMode?: DeltaProfileDisplayMode; // default 'net_delta'
  placement?: 'right' | 'left'; // default 'right'
  valueAreaPercent?: number; // default 70 (range 50 - 95)
  showValueArea?: boolean; // default true (Δ-VAH / Δ-VAL)
  vaColor?: string; // default '#38BDF8'
  imbalanceRatio?: number; // default 3.0 (300% diagonal bid/ask dominance)
  zScoreThreshold?: number; // default 2.0 (2σ institutional climax node)
  showImbalances?: boolean; // default true
  showAbsorption?: boolean; // default true
  showCentroids?: boolean; // default true (VW-Δ buying/selling centroids)
  showDeltaValues: boolean; // default true
  showDeltaPoc: boolean; // default true
  pocColor: string; // default '#FACC15'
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
  rowLayout: 'auto_rows',
  rowsCount: 48,
  scopeMode: 'visible',
  periodicInterval: '4h',
  sessionTimezone: 'UTC',
  displayMode: 'net_delta',
  placement: 'right',
  valueAreaPercent: 70,
  showValueArea: true,
  vaColor: '#38BDF8',
  imbalanceRatio: 3.0,
  zScoreThreshold: 2.0,
  showImbalances: true,
  showAbsorption: true,
  showCentroids: true,
  showDeltaValues: true,
  showDeltaPoc: true,
  pocColor: '#FACC15',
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
  rowLayout: 'auto_rows',
  rowsCount: 48,
  showBox: true,
  placement: 'right',
};

export const DEFAULT_VDP_SETTINGS: DeltaProfileSettings = {
  ...DEFAULT_ADP_SETTINGS,
  enabled: false,
  widthPercent: 26,
  opacity: 0.82,
  rowLayout: 'auto_rows',
  rowsCount: 48,
  ticksPerRow: 5,
  scopeMode: 'visible',
  periodicInterval: '4h',
  sessionTimezone: 'UTC',
  displayMode: 'net_delta',
  placement: 'right',
  valueAreaPercent: 70,
  showValueArea: true,
  vaColor: '#38BDF8',
  imbalanceRatio: 3.0,
  zScoreThreshold: 2.0,
  showImbalances: true,
  showAbsorption: true,
  showCentroids: true,
  showStats: true,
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
  orderCount?: number;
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
  depthCapability?: 'FULL_1000' | 'TBT_50' | 'SHALLOW_5';
  windowMinBidIdx?: number;
  windowMaxAskIdx?: number;
  metrics: {
    snapshotCount: number;
    updateCount: number;
    gapResyncCount: number;
    staleEventsCount: number;
  };
}

export interface OrderBookHistorySnapshot {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: ProductType | string;
  timestampMs: number;
  sequence: number | null;
  tickSize: number;
  bestBid: number | null;
  bestAsk: number | null;
  bids: Array<{ price: number; quantity: number; orderCount?: number }>;
  asks: Array<{ price: number; quantity: number; orderCount?: number }>;
  depthCapability?: 'FULL_1000' | 'TBT_50' | 'SHALLOW_5';
  windowMinBidIdx?: number;
  windowMaxAskIdx?: number;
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
export type RenkoAtrTimeframe = 'chart' | '1h' | '4h' | '1D';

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
  | 'Pacific/Honolulu'
  | 'America/Anchorage'
  | 'America/Juneau'
  | 'America/Los_Angeles'
  | 'America/Vancouver'
  | 'America/Denver'
  | 'America/Phoenix'
  | 'America/Chicago'
  | 'America/Mexico_City'
  | 'America/El_Salvador'
  | 'America/Bogota'
  | 'America/Lima'
  | 'America/New_York'
  | 'America/Toronto'
  | 'America/Caracas'
  | 'America/Halifax'
  | 'America/Argentina/Buenos_Aires'
  | 'America/Santiago'
  | 'America/Sao_Paulo'
  | 'Atlantic/Azores'
  | 'Africa/Casablanca'
  | 'Europe/Dublin'
  | 'Europe/Lisbon'
  | 'Europe/London'
  | 'Atlantic/Reykjavik'
  | 'Europe/Amsterdam'
  | 'Europe/Belgrade'
  | 'Europe/Berlin'
  | 'Europe/Bratislava'
  | 'Europe/Brussels'
  | 'Europe/Budapest'
  | 'Europe/Copenhagen'
  | 'Africa/Lagos'
  | 'Europe/Ljubljana'
  | 'Europe/Luxembourg'
  | 'Europe/Madrid'
  | 'Europe/Malta'
  | 'Europe/Oslo'
  | 'Europe/Paris'
  | 'Europe/Prague'
  | 'Europe/Rome'
  | 'Europe/Stockholm'
  | 'Africa/Tunis'
  | 'Europe/Vienna'
  | 'Europe/Warsaw'
  | 'Europe/Zagreb'
  | 'Europe/Zurich'
  | 'Europe/Athens'
  | 'Europe/Bucharest'
  | 'Africa/Cairo'
  | 'Europe/Helsinki'
  | 'Asia/Jerusalem'
  | 'Africa/Johannesburg'
  | 'Asia/Nicosia'
  | 'Europe/Riga'
  | 'Europe/Sofia'
  | 'Europe/Tallinn'
  | 'Europe/Vilnius'
  | 'Asia/Bahrain'
  | 'Europe/Istanbul'
  | 'Asia/Kuwait'
  | 'Europe/Moscow'
  | 'Africa/Nairobi'
  | 'Asia/Qatar'
  | 'Asia/Riyadh'
  | 'Asia/Tehran'
  | 'Asia/Dubai'
  | 'Asia/Muscat'
  | 'Asia/Ashgabat'
  | 'Asia/Karachi'
  | 'Asia/Colombo'
  | 'Asia/Kolkata'
  | 'Asia/Kathmandu'
  | 'Asia/Almaty'
  | 'Asia/Dhaka'
  | 'Asia/Yangon'
  | 'Asia/Bangkok'
  | 'Asia/Ho_Chi_Minh'
  | 'Asia/Jakarta'
  | 'Asia/Chongqing'
  | 'Asia/Hong_Kong'
  | 'Asia/Kuala_Lumpur'
  | 'Asia/Manila'
  | 'Australia/Perth'
  | 'Asia/Shanghai'
  | 'Asia/Singapore'
  | 'Asia/Taipei'
  | 'Asia/Seoul'
  | 'Asia/Tokyo'
  | 'Australia/Adelaide'
  | 'Australia/Brisbane'
  | 'Australia/Sydney'
  | 'Pacific/Auckland'
  | 'Pacific/Fiji'
  | 'Pacific/Chatham'
  | 'Pacific/Fakaofo';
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
  renkoVariant?: RenkoVariant; // Default 'classic' (preserves Traditional Renko); 'mean' = Median Renko; 'unirenko' = Hybrid/UniRenko
  renkoSource: RenkoPriceSource;
  renkoWicks?: boolean;
  renkoBoxSize: number; // Positive price distance (e.g., 100 for BTCUSDT); 0 = auto pipSize * 10
  renkoAtrPeriod: number; // Default 14
  renkoAtrMultiplier: number; // Default 1.0
  renkoAtrTimeframe?: RenkoAtrTimeframe; // Default 'chart'; '1h' matches CoinDCX/TV multi-month 15m Renko ATR
  unirenkoTrendStep?: number; // Multiplier of boxSize for trend continuation (default 1.0)
  unirenkoReversalStep?: number; // Multiplier of boxSize for reversal brick (default 2.0)
  unirenkoOpenOffsetPct?: number; // 0..100% of prior brick body where next brick opens (default 50)
  renkoBullishColor: string;
  renkoBearishColor: string;
  renkoLockedAtrBoxes?: Record<string, number>;
  renkoLockedAnchors?: Record<string, RenkoLockedAnchor>;
  tickExactNonTimeBars?: boolean; // Use real local SQLite trades for Range/Reversal/Renko when available (default true)
  nonTimeBarProgressVisible?: boolean; // Show live completion gauge on non-time bars (default true)
  sessionFilterMode?: RthEthSessionMode; // 'ETH' (all sessions) vs 'RTH' (Regular Trading Hours only)
  volumeCandlesProportionalWidth?: boolean; // Equivolume proportional width on Volume Candles (default true)
  rangeBarMode?: 'auto' | 'fixed';
  rangeBarVariant?: RangeBarVariant;
  rangeBarSize?: number;
  rangeBarMinVolume?: number;
  rangeBarReversalMultiplier?: number;
  rangeBarWickless?: boolean;
  volumeBarSize?: number;
  deltaBarSize?: number;
  tickBarSize?: number;
  reversalBarMinMove?: number;
  reversalBarReversalSize?: number;
  pnfBoxMethod?: 'ATR' | 'FIXED';
  pnfBoxSize?: number;
  pnfReversalBoxes?: number;
  pnfSource?: 'HL' | 'CLOSE';
  kagiReversalMode?: 'ATR' | 'FIXED' | 'PERCENT';
  kagiReversalAmount?: number;
  orderflowBarFootprintOverlay?: boolean;

  // Per-Chart-Style Parameters (Line, Area, Baseline, Bar)
  lineColor?: string;
  lineWidth?: number;
  areaLineColor?: string;
  areaTopColor?: string;
  areaBottomColor?: string;
  baselineBasePrice?: number;
  baselineTopLineColor?: string;
  baselineBottomLineColor?: string;
  barThinBars?: boolean;
  barOpenVisible?: boolean;
  lineBreakCount?: number;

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
  showMonthVertical: boolean;
  showMonthHorizontal: boolean;
  showWeekVertical: boolean;
  showWeekHorizontal: boolean;
  showDayVertical: boolean;
  showDayHorizontal: boolean;
  showYearVertical: boolean;
  showYearHorizontal: boolean;
  showDayOpen: boolean;
  showWeekOpen: boolean;
  showMonthOpen: boolean;
  showPrevDayHighLow: boolean;
  showPrevWeekHighLow: boolean;
  showPrevMonthHighLow: boolean;
  showPrevYearHighLow: boolean;
  daySeparatorColor: string;
  daySeparatorWidth: number;
  daySeparatorStyle: ChartLineStyleId;
  weekSeparatorColor: string;
  weekSeparatorWidth: number;
  weekSeparatorStyle: ChartLineStyleId;
  monthSeparatorColor: string;
  monthSeparatorWidth: number;
  monthSeparatorStyle: ChartLineStyleId;
  yearSeparatorColor: string;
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
  showYearBreak: boolean;
  periodSeparatorAutoMode: boolean;
  periodSeparatorOpacity: number;
  periodSeparatorAlignment: 'auto' | 'utc' | 'ny' | 'ist';
  showHtfCandles: boolean;
  htfCandlesHidden: boolean;
  htfCandlesMode: 'single' | 'custom' | 'auto';
  htfCandlesCustomTimeframes: string;
  htfCandlesCount: number;
  htfCandlesShowTimer: boolean;
  htfCandlesShowLevelsOnHover: boolean;
  htfCandlesShowOpenLine: boolean;
  htfCandlesOpacity: number;
  htfCandlesRightOffset: number;
  showTradingSessions?: boolean;
  showTokyoSession?: boolean;
  showLondonSession?: boolean;
  showNewYorkSession?: boolean;
  showSessionHighLow?: boolean;
  showHighLowPriceLabels?: boolean;
  showSessionBorders?: boolean;
  tokyoSessionColor?: string;
  londonSessionColor?: string;
  newYorkSessionColor?: string;
  sessionTimezoneOffsetHours?: number;
  tokyoStartHourUtc?: number;
  tokyoEndHourUtc?: number;
  londonStartHourUtc?: number;
  londonEndHourUtc?: number;
  newYorkStartHourUtc?: number;
  newYorkEndHourUtc?: number;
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
  economicNewsHidden: boolean;
  economicNewsImpactFilter: 'high' | 'high_medium' | 'all';
  economicNewsCurrencyScope: 'auto' | 'all_major';
  economicNewsShowVerticalLines: boolean;
  economicNewsShowCountdown: boolean;
  economicNewsShowPast: boolean;
  eventsShowEarnings: boolean;
  eventsShowDividends: boolean;
  eventsShowSplits: boolean;
  eventsShowOther: boolean;
  eventsMarkersVisible: boolean;
  eventsLabelsVisible: boolean;
  eventsColor: string;

  // COT (Commitments of Traders) Chart Indicator Sub-Pane
  showCotSubPane: boolean;
  cotSubPaneHidden: boolean;
  cotReportMode: 'legacy' | 'institutional';
  cotDisplayMetric: 'net' | 'cot_index';
  cotLookbackWeeks: 26 | 52 | 156;
  cotSubPaneHeight: number;
}

export interface ChartSettingsTemplate {
  id: string;
  name: string;
  settings: ChartSettings;
  createdAt: string;
  updatedAt: string;
}

export interface IndicatorTemplateOverlaySnapshot {
  volumeProfileEnabled: boolean;
  svpEnabled: boolean;
  pvpEnabled: boolean;
  vdpEnabled: boolean;
  marketProfileEnabled: boolean;
  vdtProfileEnabled?: boolean;
  volumeBubblesEnabled: boolean;
  htfCandlesEnabled: boolean;
  economicNewsEnabled: boolean;
  periodSeparatorsEnabled: boolean;
  tradingSessionsEnabled: boolean;
  showVolume: boolean;
  htfCandlesMode?: 'single' | 'custom' | 'auto';
  htfCandlesCustomTimeframes?: string;
  periodSeparatorAutoMode?: boolean;
  showDayBreak?: boolean;
  showWeekBreak?: boolean;
  showMonthBreak?: boolean;
  showYearBreak?: boolean;
  showPrevDayHighLow?: boolean;
  showPrevWeekHighLow?: boolean;
  showPrevMonthHighLow?: boolean;
  showPrevYearHighLow?: boolean;
  pvpPeriod?: VolumeProfileSettings['period'];
  pvpPeriodMultiplier?: number;
  volumeBubbleMode?: InstitutionalVolumeBubbleSettings['mode'];
  hvnProfileEnabled?: boolean;
  imbalanceLevelsEnabled?: boolean;
  heavyAbsorptionEnabled?: boolean;
  divergenceMarkersEnabled?: boolean;
  footprintEnabled?: boolean;
  fiftyTwoWeekEnabled?: boolean;
  cprPivotsEnabled?: boolean;
  prevHighLowEnabled?: boolean;
  orbEnabled?: boolean;
  bosChochEnabled?: boolean;
  fvgEnabled?: boolean;
  obEqhlEnabled?: boolean;
  autoSrEnabled?: boolean;
  autoFibEnabled?: boolean;
  candlePatternsEnabled?: boolean;
  linRegChannelEnabled?: boolean;
  zigZagEnabled?: boolean;
}

export interface IndicatorTemplate {
  id: string;
  name: string;
  favorite?: boolean;
  indicators: IndicatorConfig[];
  overlays: IndicatorTemplateOverlaySnapshot;
  rememberTimeframe?: boolean;
  timeframe?: Timeframe;
  rememberChartType?: boolean;
  chartType?: ChartType;
  createdAt: string;
  updatedAt: string;
}

export type AppThemeId = 'dark' | 'light' | 'midnight' | 'nebula';
export type RightDockTab =
  | 'watchlist'
  | 'orderbook'
  | 'timesales'
  | 'alerts'
  | 'pulse'
  | 'calendar'
  | 'objects'
  | 'indicators'
  | 'papertrading'
  | 'profile';

// Paper Trading Types
export type PaperOrderSide = 'BUY' | 'SELL';
export type PaperOrderType = 'MARKET' | 'LIMIT' | 'STOP' | 'STOP_LIMIT';
export type PaperOrderStatus = 'OPEN' | 'FILLED' | 'CANCELLED' | 'REJECTED';

export interface PaperOrderNotice {
  kind: 'error' | 'info' | 'success';
  text: string;
  timestampMs: number;
}

export interface PaperOrderActionResult {
  ok: boolean;
  isAmo?: boolean;
  orderId?: string;
  message?: string;
  reason?: string;
}

export interface OptionPositionMeta {
  strike: number;
  optionType: 'CALL' | 'PUT';
  expiryMs: number;
  iv?: number;
  delta?: number;
  gamma?: number;
  theta?: number;
  vega?: number;
  underlyingSymbol?: string;
  contractSymbol?: string;
  riskFreeRate?: number;
  entrySpotPrice?: number;
  lastExchangeQuote?: number;
  lastExchangeQuoteAtMs?: number;
  lastExchangeSpot?: number;
}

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
  isAmo?: boolean;
  stopPrice?: number | null;
  stopLossPrice?: number | null;
  stopTriggered?: boolean;
  currency?: string;
  exchange?: string;
  feesPaid?: number;
  optionDetails?: OptionPositionMeta;
  theta?: number;
  accountId?: 'nse_inr' | 'exness_usd' | 'coindcx_usd' | 'binance_usd';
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
  isAmo?: boolean;
  stopPrice?: number | null;
  stopLossPrice?: number | null;
  stopTriggered?: boolean;
  currency?: string;
  exchange?: string;
  feesPaid?: number;
  optionDetails?: OptionPositionMeta;
  accountId?: 'nse_inr' | 'exness_usd' | 'coindcx_usd' | 'binance_usd';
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
  isAmo?: boolean;
  stopPrice?: number | null;
  stopLossPrice?: number | null;
  stopTriggered?: boolean;
  currency?: string;
  exchange?: string;
  feesPaid?: number;
  optionDetails?: OptionPositionMeta;
  accountId?: 'nse_inr' | 'exness_usd' | 'coindcx_usd' | 'binance_usd';
}

export type JournalTradeSource = 'paper' | 'live' | 'manual';
export type JournalTradeSide = 'LONG' | 'SHORT';
export type BottomTradingMode = 'paper' | 'live' | 'connect' | 'journal' | 'ai' | 'python' | 'strategy_tester';

export interface ActiveStrategyTesterSession {
  scriptId: string;
  scriptName: string;
  symbol: string;
  timeframe: string;
  code: string;
  runResult: PythonScriptRunResponse;
  updatedAtMs: number;
}
export type LiveBrokerId = 'FYERS' | 'EXNESS' | 'COINDCX';
export type ConnectedTradingAccount = 'NONE' | 'PAPER' | 'FYERS' | 'EXNESS' | 'COINDCX';
export type PaperBrokerProfile = 'AUTO' | 'FYERS' | 'COINDCX' | 'EXNESS';

export interface TradingBrokerAccountSummary {
  broker: LiveBrokerId;
  connected: boolean;
  accountId: string;
  displayName: string;
  authMode: 'oauth' | 'api' | 'partner_oauth';
  hasSessionToken: boolean;
  hasRefreshToken?: boolean;
  hasAppCredentials: boolean;
  hasApiCredentials: boolean;
  appIdMasked: string;
  apiKeyMasked: string;
  redirectUri: string;
  partnerLoginUrl: string;
  server: string;
  executionBaseUrl: string;
  balanceSummary: string;
  connectedAt: string | null;
  expiresAt: string | null;
  lastError: string | null;
  isolatedFromChartFeed: true;
}

export interface TradingBrokerVerifyResponse {
  ok: boolean;
  broker: LiveBrokerId;
  message: string;
  summary: TradingBrokerAccountSummary;
}

export type TradingBrokerOrderErrorCode =
  | 'ORDER_IN_FLIGHT'
  | 'DUPLICATE_TAP_GUARD'
  | 'RATE_LIMITED'
  | 'AMBIGUOUS_TIMEOUT'
  | 'AUTH_EXPIRED'
  | 'VALIDATION_ERROR'
  | 'BROKER_REJECTED';

export interface TradingBrokerOrderResponse {
  ok: boolean;
  broker: LiveBrokerId;
  executionMode: 'BROKER_LIVE' | 'LOCAL_DESK';
  code?: TradingBrokerOrderErrorCode;
  reauthRequired?: boolean;
  ambiguous?: boolean;
  brokerOrderId?: string;
  clientOrderId?: string;
  error?: string;
  message: string;
}

export interface TradingBrokerOpenOrdersResponse {
  ok: boolean;
  broker: LiveBrokerId;
  code?: TradingBrokerOrderErrorCode;
  reauthRequired?: boolean;
  orders: Array<{
    brokerOrderId: string;
    clientOrderId?: string;
    symbol: string;
    side?: 'BUY' | 'SELL';
    qty?: number;
    price?: number;
    status: string;
  }>;
  message: string;
}

export interface TradingBrokerPositionItem {
  positionId: string;
  broker: LiveBrokerId;
  symbol: string;
  side: 'BUY' | 'SELL';
  qty: number;
  avgPrice: number;
  ltp?: number;
  unrealizedPnl?: number;
  realizedPnl?: number;
  currency?: string;
  productType?: string;
  marketType?: 'SPOT' | 'FUTURES';
  leverage?: number;
  marginCurrency?: 'INR' | 'USDT';
}

export interface TradingBrokerPositionsResponse {
  ok: boolean;
  broker: LiveBrokerId;
  code?: TradingBrokerOrderErrorCode;
  reauthRequired?: boolean;
  positions: TradingBrokerPositionItem[];
  message: string;
}

export interface TradingBrokerModifyOrderResponse {
  ok: boolean;
  broker: LiveBrokerId;
  brokerOrderId?: string;
  code?: TradingBrokerOrderErrorCode;
  ambiguous?: boolean;
  reauthRequired?: boolean;
  message: string;
}

export interface JournalTradeEntry {
  id: string;
  source: JournalTradeSource;
  paperTradeId?: string;
  liveOrderId?: string;
  symbol: string;
  side: JournalTradeSide;
  qty: number;
  entryPrice: number;
  exitPrice: number;
  entryTime: number; // Unix seconds
  exitTime: number; // Unix seconds
  fees: number;
  netPnl: number;
  pnlPct: number;
  currency?: string;
  stopLossPrice?: number | null;
  plannedRisk?: number | null;
  rMultiple?: number | null;
  screenshotDataUrl?: string | null;
  setup: string;
  emotion: string;
  rating: 1 | 2 | 3 | 4 | 5;
  notes: string;
  createdAt: number;
}

export interface LiveOrderRecord {
  id: string;
  broker: LiveBrokerId;
  instrumentId: string;
  symbol: string;
  side: PaperOrderSide;
  orderType: PaperOrderType;
  qty: number;
  price: number;
  multiplier?: number;
  currentPrice?: number;
  feesPaid?: number;
  unrealizedPnl?: number;
  unrealizedPnlPercent?: number;
  stopLoss: number | null;
  takeProfit: number | null;
  status: 'OPEN' | 'FILLED' | 'CLOSED' | 'CANCELLED';
  exitPrice?: number | null;
  realizedPnl?: number | null;
  realizedPnlPercent?: number | null;
  currency: string;
  createdAtMs: number;
  filledAtMs?: number | null;
  closedAtMs?: number | null;
  note?: string;
  brokerOrderId?: string;
  clientOrderId?: string;
  marketType?: 'SPOT' | 'FUTURES';
  leverage?: number;
  marginCurrency?: 'INR' | 'USDT';
  executionState?:
    | 'SUBMITTING'
    | 'ACCEPTED'
    | 'LOCAL_DESK'
    | 'REJECTED'
    | 'CANCEL_PENDING'
    | 'CANCELLED'
    | 'AMBIGUOUS_PENDING'
    | 'AUTH_EXPIRED';
}

export interface DraftVisualOrder {
  side: PaperOrderSide;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  qty: number;
  activeDragHandle?: 'entry' | 'stopLoss' | 'takeProfit' | null;
}

export interface PaperAccount {
  initialBalance: number;
  balance: number;
  equity: number;
  currency: string;
  totalFeesPaid?: number;
}
export type ExchangeFilter = 'ALL' | 'BINANCE' | 'COINDCX' | 'EXNESS_API' | 'FYERS';
export type IndicatorTypeId =
  | 'sma'
  | 'ema'
  | 'ema_ribbon'
  | 'hma'
  | 'wma'
  | 'dema'
  | 'bb'
  | 'keltner'
  | 'donchian'
  | 'chandelier'
  | 'vwap'
  | 'ichimoku'
  | 'psar'
  | 'rsi'
  | 'macd'
  | 'atr'
  | 'adx'
  | 'stoch'
  | 'stoch_rsi'
  | 'ttm_squeeze'
  | 'mfi'
  | 'obv'
  | 'cci'
  | 'williams_r'
  | 'rvol'
  | 'cmf'
  | 'ad_line'
  | 'ao'
  | 'roc'
  | 'bbw'
  | 'bb_pct_b'
  | 'supertrend'
  | 'volume'
  | 'cvd'
  | 'pace_of_tape';

export interface IndicatorSubLineStyle {
  enabled?: boolean;
  color?: string;
  lineWidth?: 1 | 2 | 3 | 4;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
}

export interface UserWatchlistCollection {
  id: string;
  name: string;
  symbols: string[];
  updatedAtMs?: number;
}

export type PriceAlertCondition =
  | 'crossing'
  | 'crossing_up'
  | 'crossing_down'
  | 'greater_than'
  | 'less_than';

export type PriceAlertTriggerMode = 'once' | 'every_time';

export type AlertSourceKind =
  | 'price'
  | 'drawing_trendline'
  | 'indicator_rsi'
  | 'indicator_ema'
  | 'indicator_supertrend'
  | 'indicator_vwap'
  | 'indicator_macd';

export interface AlertTrendlineAnchor {
  timeSec1: number;
  price1: number;
  timeSec2: number;
  price2: number;
}

export interface TelegramAlertConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
}

export const DEFAULT_TELEGRAM_ALERT_CONFIG: TelegramAlertConfig = {
  enabled: false,
  botToken: '',
  chatId: '',
};

export type AlertSoundType = 'thin' | 'beep' | 'bell' | 'radar';

export interface PriceAlertItem {
  id: string;
  instrumentId: string;
  symbol: string;
  displayName: string;
  targetPrice: number;
  condition: PriceAlertCondition;
  triggerMode: PriceAlertTriggerMode;
  message?: string;
  drawingId?: string; // Connected horizontal line, ray, or trendline drawing
  /** Source type: standard price, sloped trendline drawing, or technical indicator condition */
  sourceKind?: AlertSourceKind;
  /** Anchor coordinates for sloped trendline/ray alerts (evaluated dynamically at current bar time) */
  trendlineAnchor?: AlertTrendlineAnchor;
  /** Optional indicator parameter (e.g. RSI period 14, EMA period 20, Supertrend mult 3) */
  indicatorPeriod?: number;
  /** Optional secondary threshold (e.g. RSI 70/30 level) */
  indicatorThreshold?: number;
  /** Send alert message via configured Telegram Bot */
  sendTelegram?: boolean;
  /** Send native OS desktop notification */
  sendDesktopNotification?: boolean;
  /** Dedup timestamp of last evaluated candle openTimeMs to prevent intra-bar alert spam */
  lastEvaluatedBarMs?: number;
  /** Previous indicator numeric value for clean crossing detection */
  lastEvaluatedIndicatorValue?: number;
  status: 'ACTIVE' | 'TRIGGERED' | 'DISABLED';
  playSound: boolean;
  showToast: boolean;
  soundType?: AlertSoundType;
  createdAtMs: number;
  updatedAtMs?: number;
  triggeredAtMs?: number;
  triggeredPrice?: number;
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

export type IndicatorMtfTimeframe = 'chart' | '5m' | '15m' | '30m' | '1h' | '4h' | '1D' | '1W';

export interface IndicatorConfig {
  id: string;
  typeId?: IndicatorTypeId;
  name: string;
  enabled: boolean;
  updatedAtMs?: number;
  mtfTimeframe?: IndicatorMtfTimeframe;
  color?: string;
  upColor?: string;
  downColor?: string;
  lineWidth?: 1 | 2 | 3 | 4;
  lineStyle?: 'solid' | 'dotted' | 'dashed' | 'dashDot';
  plotType?: 'line' | 'candles' | 'step' | 'histogram' | 'area';
  source?: 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'ohlc4' | 'haOpen' | 'haHigh' | 'haLow' | 'haClose';
  period?: 'Session' | 'Daily' | 'Weekly' | 'Monthly' | 'Quarterly' | 'Yearly';
  resetTimezone?: string;
  deviations?: number;
  showLastValue?: boolean;
  showName?: boolean;
  bands?: VwapBandsConfig;
  visibility?: IndicatorVisibilityConfig;
  lineStyles?: Record<string, IndicatorSubLineStyle>;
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
  favoriteTimeframesUpdatedAtMs?: number;
  customTimeframes: string[];
  customTimeframesUpdatedAtMs?: number;
  favoriteDrawingTools: string[];
  activeDrawingTool: string;
  magnetEnabled?: boolean;
  drawingsLocked?: boolean;
  drawingsHidden?: boolean;
  drawModeLocked?: boolean;
  showFavoriteBar?: boolean;
  isCandleVisible?: boolean;
  isZenMode?: boolean;
  indicators: IndicatorConfig[];
  footprintSettings?: FootprintDisplaySettings;
  isMarketProfileActive?: boolean;
  marketProfileSettings?: MarketProfileSettings;
  vdtProfileSettings?: VdtTripleProfileSettings;
  liquidityRadarSettings?: LiquidityRadarSettings;
  fiftyTwoWeekSettings?: FiftyTwoWeekHighLowSettings;
  cprPivotsSettings?: CprPivotsSettings;
  prevHighLowSettings?: PrevHighLowSettings;
  orbSettings?: OrbSettings;
  bosChochSettings?: BosChochSettings;
  fvgSettings?: FvgSettings;
  obEqhlSettings?: ObEqhlSettings;
  autoSrSettings?: AutoSrSettings;
  autoFibSettings?: AutoFibSettings;
  candlePatternsSettings?: CandlePatternsSettings;
  linRegChannelSettings?: LinRegChannelSettings;
  zigZagSettings?: ZigZagSettings;
  volumeProfileSettings?: VolumeProfileSettings;
  frvpSettings?: VolumeProfileSettings;
  svpSettings?: VolumeProfileSettings;
  pvpSettings?: VolumeProfileSettings;
  avpSettings?: VolumeProfileSettings;
  volumeBubbleSettings?: InstitutionalVolumeBubbleSettings;
  adpSettings?: DeltaProfileSettings;
  frdpSettings?: DeltaProfileSettings;
  vdpSettings?: DeltaProfileSettings;
  chartTabs?: ChartTabItem[];
  activeTabId?: string;
  multiChartLayout?: MultiChartLayoutMode;
  isPaperBottomPanelOpen?: boolean;
  bottomTradingMode?: BottomTradingMode;
  paperBottomPanelHeight?: number;
  paperDefaultQty?: number;
  optionChainUnderlying?: string;
  optionChainExpiry?: string;
  optionChainProvider?: string;
  oneClickRequireConfirmation?: boolean;
  v2TimezoneSelection?: { mode: string; label?: string; offsetMinutes?: number };
  chartVisibleLogicalRange?: { from: number; to: number } | null;
  savedLogicalRanges?: Record<string, { from: number; to: number }>;
  activeWorkspace?: 'chart' | 'options' | 'scanner' | 'journal' | 'calendar' | 'cot';
  scannerPreferences?: ScannerWorkspacePrefs;
  indicatorTemplates?: IndicatorTemplate[];
  compareOverlayConfig?: CompareOverlayConfig;
  telegramAlertConfig?: TelegramAlertConfig;
}

export type ScannerToolId =
  | 'smart-strike-picker'
  | 'nse-movers'
  | 'option-walls'
  | 'fii-dii'
  | 'sector-rotation'
  | 'fo-buildup'
  | 'delivery-scanner'
  | 'fo-ban'
  | 'event-calendar'
  | 'strategy-payoff'
  | 'insider-pulse'
  | 'orderflow-scanner';

export type StrategyPayoffTemplateId =
  | 'SHORT_STRANGLE'
  | 'SHORT_STRADDLE'
  | 'IRON_CONDOR'
  | 'IRON_FLY'
  | 'BULL_PUT_SPREAD'
  | 'BEAR_CALL_SPREAD'
  | 'BULL_CALL_DEBIT'
  | 'BEAR_PUT_DEBIT'
  | 'CUSTOM';

export interface ScannerPayoffLegPref {
  id: string;
  action: 'BUY' | 'SELL';
  side: 'CALL' | 'PUT';
  strike: number;
  lots: number;
  premium: number;
  iv: number;
  enabled: boolean;
}

export interface SavedPayoffStrategy {
  id: string;
  name: string;
  market: 'NSE' | 'CRYPTO';
  underlying: string;
  legs: ScannerPayoffLegPref[];
}

export interface ScannerStrategyPayoffPrefs {
  market: 'NSE' | 'CRYPTO';
  underlying: string;
  selectedExpiry: string;
  template: StrategyPayoffTemplateId;
  customLegs?: ScannerPayoffLegPref[];
  savedStrategies?: SavedPayoffStrategy[];
}

export type EventCalendarWindow = 7 | 15 | 30;
export type EventCalendarUniverse = 'ALL' | 'FO';
export type EventCalendarCategory =
  | 'ALL'
  | 'RESULTS'
  | 'BONUS_SPLIT'
  | 'DIVIDEND'
  | 'BOARD_MEETING';

export interface ScannerEventCalendarPrefs {
  windowDays: EventCalendarWindow;
  universe: EventCalendarUniverse;
  categoryFilter: EventCalendarCategory;
}

export type FoBanViewFilter =
  | 'ALL_WATCHLIST'
  | 'BANNED'
  | 'POSSIBLE_ENTRANT'
  | 'OI_SPURTS'
  | 'ALL_STOCKS';

export type FoBanSortBy = 'MWPL_PCT' | 'OI_SPURT';

export interface ScannerFoBanPrefs {
  viewFilter: FoBanViewFilter;
  sortBy: FoBanSortBy;
}

export type FoBuildupHorizon = '1D' | '5D';
export type FoBuildupBucketFilter =
  | 'ALL'
  | 'LONG_BUILDUP'
  | 'SHORT_COVERING'
  | 'SHORT_BUILDUP'
  | 'LONG_UNWINDING';
export type FoBuildupScope = 'ALL' | 'STOCKS' | 'INDICES';

export interface ScannerFoBuildupPrefs {
  horizon: FoBuildupHorizon;
  bucketFilter: FoBuildupBucketFilter;
  scope: FoBuildupScope;
}

export type DeliveryUniverse = 'FO' | 'ALL';
export type DeliverySignalFilter =
  | 'ALL'
  | 'STRONG_ACCUMULATION'
  | 'HIGH_DELIVERY'
  | 'DISTRIBUTION';

export interface ScannerDeliveryPrefs {
  universe: DeliveryUniverse;
  minDelivPct: number;
  minVolRatio: number;
  signalFilter: DeliverySignalFilter;
}

export type SectorRotationTimeframe = '1D' | '1W' | '1M';
export type SectorRotationFilter = 'ALL' | 'INFLOW' | 'OUTFLOW';

export interface ScannerSectorRotationPrefs {
  timeframe: SectorRotationTimeframe;
  flowFilter: SectorRotationFilter;
}

export type FiiDiiChartMode = 'FNO_IDX_NET' | 'FNO_IDX_LONG_PCT' | 'FNO_OPT_NET' | 'CASH_NET';

export interface ScannerFiiDiiPrefs {
  days: 10 | 15 | 30;
  chartMode: FiiDiiChartMode;
}

export interface ScannerStrikePickerPrefs {
  market: 'NSE' | 'CRYPTO';
  underlying: string;
  selectedExpiry: string;
  bias: 'BULLISH_BUY' | 'BEARISH_BUY' | 'NEUTRAL_SELL';
  style: 'SCALP' | 'SWING' | 'SAFE_ITM' | 'LOTTO';
  maxCapital: string;
}

export interface ScannerNseMoversPrefs {
  universe: 'NIFTY' | 'FOSec' | 'BANKNIFTY' | 'NIFTYNEXT50';
}

export interface ScannerOptionWallsPrefs {
  market: 'ALL' | 'NSE' | 'CRYPTO';
  wallFilter: 'ALL' | 'OI_SUPPORT' | 'OI_RESISTANCE' | 'GEX_PUT_WALL' | 'GEX_CALL_WALL';
  thresholdPct: number;
  onlyMatched: boolean;
}

export interface ScannerOrderflowPrefs {
  market: 'CRYPTO' | 'NSE';
  signalFilter: 'ALL' | 'STACKED' | 'ABSORPTION' | 'CVD' | 'LIQUIDITY_WALL' | 'PACE_BURST';
}

export interface OrderflowSignalBadge {
  code: string;
  label: string;
  side: 'BULLISH' | 'BEARISH';
}

export interface OrderflowScannerItem {
  symbol: string;
  instrumentId: string;
  market: 'CRYPTO' | 'NSE';
  lastPrice: number;
  changePct: number;
  barDelta: number;
  deltaPct: number;
  cvd: number;
  paceRatio: number;
  buyPct: number;
  wallSide: string | null;
  wallPrice: number | null;
  wallQty: number;
  signals: OrderflowSignalBadge[];
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  score: number;
  provenance: string;
}

export interface OrderflowScannerResponse {
  market: 'CRYPTO' | 'NSE';
  signalFilter: string;
  updatedAt: string;
  items: OrderflowScannerItem[];
  summary: {
    scannedCount: number;
    signalsCount: number;
    bullishCount: number;
    bearishCount: number;
    nseRecordedCandles: number;
    nseRecordedSymbols: number;
  };
  status: 'OK' | 'EMPTY';
}

export interface ScannerWorkspacePrefs {
  activeTool: ScannerToolId;
  strikePicker: ScannerStrikePickerPrefs;
  nseMovers: ScannerNseMoversPrefs;
  optionWalls: ScannerOptionWallsPrefs;
  fiiDii: ScannerFiiDiiPrefs;
  sectorRotation: ScannerSectorRotationPrefs;
  foBuildup: ScannerFoBuildupPrefs;
  delivery: ScannerDeliveryPrefs;
  foBan: ScannerFoBanPrefs;
  eventCalendar: ScannerEventCalendarPrefs;
  strategyPayoff: ScannerStrategyPayoffPrefs;
  orderflow: ScannerOrderflowPrefs;
}

export interface AuthSessionResponse {
  ok?: boolean;
  authenticated: boolean;
  hasRegisteredUsers?: boolean;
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
  cloudToken?: string;
  cloudRefreshToken?: string | null;
  cloudUser?: { id: string; email: string; displayName: string };
  error?: string;
  statusCode?: number;
}

export type MultiChartLayoutMode = '1x' | '2h' | '2v' | '3l' | '3c' | '4x';

export interface WorkspaceLayoutSettings {
  watchlistWidth: number;
  watchlistCollapsed: boolean;
  leftPanelWidth: number;
  leftPanelCollapsed: boolean;
  multiChartLayout?: MultiChartLayoutMode;
  paperBuySellWidgetOpen?: boolean;
}

export interface InstrumentTickerSnapshot {
  instrumentId: string;
  lastPrice: number;
  bidPrice?: number;
  askPrice?: number;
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
  totalSizeBytes?: number;
  sqliteSizeBytes?: number;
  duckdbSizeBytes?: number;
  parquetSizeBytes?: number;
  parquetFilesCount?: number;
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
  lastError?: string | null;
  cooldownRemainingSec?: number;
}

export interface FyersConfigPayload {
  appId?: string;
  secretKey?: string;
  fyersId?: string;
  pin?: string;
  totpKey?: string;
  accessToken?: string;
  redirectUri?: string;
  enabled?: boolean;
}

export interface FyersConnectionTestResult {
  success: boolean;
  message: string;
  authenticated?: boolean;
  pendingAuthCode?: boolean;
  authUrl?: string;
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
  quoteCurrency?: string;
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

export interface NseMoverRow {
  symbol: string;
  series: string;
  ltp: number;
  prevPrice: number;
  openPrice: number;
  highPrice: number;
  lowPrice: number;
  changeAbs: number;
  perChange: number;
  tradeQuantity: string;
  turnover: string;
  nearWKH?: number;
  nearWKL?: number;
}

export interface NseTopMoversResponse {
  universe: string;
  limit: number;
  gainers: NseMoverRow[];
  losers: NseMoverRow[];
  status: 'LIVE' | 'UNAVAILABLE';
  source: string;
  updatedAtMs: number;
  error?: string | null;
}

export type OptionWallType = 'OI_SUPPORT' | 'OI_RESISTANCE' | 'GEX_PUT_WALL' | 'GEX_CALL_WALL';

export interface OptionWallMatch {
  type: OptionWallType;
  label: string;
  strike: number;
  distancePct: number;
  signedDistancePct: number;
}

export interface OptionWallScanItem {
  underlying: string;
  market: 'NSE' | 'CRYPTO';
  provider: string;
  spotPrice: number;
  spotChange24hPct: number;
  selectedExpiry: string;
  dte?: number | null;
  pcrRatio: number;
  maxPainStrike?: number | null;
  oiSupportStrike?: number | null;
  oiResistanceStrike?: number | null;
  gexPutWallStrike?: number | null;
  gexCallWallStrike?: number | null;
  netGexUsd: number;
  nearestWallType: OptionWallType | null;
  nearestWallLabel: string | null;
  nearestWallStrike: number | null;
  nearestDistancePct: number | null;
  proximityStatus: 'AT_WALL' | 'NEAR_WALL' | 'WATCH';
  matchedWalls: OptionWallMatch[];
  allWalls: OptionWallMatch[];
  dataProvenance: string;
}

export interface OptionWallScanResponse {
  market: 'ALL' | 'NSE' | 'CRYPTO';
  wallFilter: string;
  thresholdPct: number;
  summary: {
    scannedCount: number;
    matchedCount: number;
    atOiSupport: number;
    atOiResistance: number;
    atGexPutWall: number;
    atGexCallWall: number;
  };
  results: OptionWallScanItem[];
  updatedAtMs: number;
  error?: string | null;
}

export interface FiiDiiCashFlowDay {
  date: string;
  label: string;
  fiiBuyCr: number;
  fiiSellCr: number;
  fiiNetCr: number;
  diiBuyCr: number;
  diiSellCr: number;
  diiNetCr: number;
  combinedNetCr: number;
}

export interface FiiDiiParticipantRow {
  participant: 'FII' | 'DII' | 'Client' | 'Pro';
  futIdxLong: number;
  futIdxShort: number;
  futIdxNet: number;
  futIdxLongPct: number;
  futStkLong: number;
  futStkShort: number;
  futStkNet: number;
  optIdxCallLong: number;
  optIdxCallShort: number;
  optIdxCallNet: number;
  optIdxPutLong: number;
  optIdxPutShort: number;
  optIdxPutNet: number;
  totalLong: number;
  totalShort: number;
  totalNet: number;
}

export interface FiiDiiFnoPoint {
  fiiFutIdxLong: number;
  fiiFutIdxShort: number;
  fiiFutIdxNet: number;
  fiiFutIdxLongPct: number;
  fiiFutStkNet: number;
  fiiOptCallNet: number;
  fiiOptPutNet: number;
  diiFutIdxNet: number;
  diiFutIdxLongPct: number;
  clientFutIdxNet: number;
  clientFutIdxLongPct: number;
  proFutIdxNet: number;
}

export interface FiiDiiHistoryPoint {
  date: string;
  label: string;
  cash: FiiDiiCashFlowDay | null;
  fno: FiiDiiFnoPoint | null;
}

export interface FiiDiiFlowResponse {
  days: number;
  latestCashDate: string | null;
  latestFnoDate: string | null;
  latestCash: FiiDiiCashFlowDay | null;
  latestParticipants: FiiDiiParticipantRow[];
  summary: {
    cashSessionCount: number;
    fnoSessionCount: number;
    fiiIdxFutLongPct: number;
    fiiIdxFutBias: 'BULLISH' | 'NEUTRAL' | 'BEARISH';
    fiiIdxFutNet: number;
    fiiIdxFutNetChange: number;
    diiIdxFutNet: number;
    clientIdxFutLongPct: number;
    fii5dCashNetCr: number;
    dii5dCashNetCr: number;
  };
  history: FiiDiiHistoryPoint[];
  dataProvenance: string;
  statusReason?: string | null;
  updatedAtMs: number;
  cached?: boolean;
}

export type SectorRotationQuadrant =
  | 'INFLOW_LEADING'
  | 'IMPROVING_INFLOW'
  | 'WEAKENING_OUTFLOW'
  | 'OUTFLOW_LAGGING';

export interface SectorRotationItem {
  index: string;
  shortName: string;
  last: number;
  pct1d: number;
  pct1w: number;
  pct1m: number;
  pct1y: number;
  activePct: number;
  rs1d: number;
  rs1w: number;
  rs1m: number;
  activeRs: number;
  trendRs: number;
  momentumRs: number;
  advances: number;
  declines: number;
  unchanged: number;
  breadthPct: number;
  dist52wHighPct: number;
  pe: number;
  pb: number;
  quadrant: SectorRotationQuadrant;
  flowDirection: 'INFLOW' | 'OUTFLOW';
  flowScore: number;
  keyStocks: string[];
}

export interface SectorRotationResponse {
  timeframe: SectorRotationTimeframe;
  indiaVix?: {
    last: number;
    pct1d: number;
  } | null;
  benchmark: {
    index: string;
    last: number;
    pct1d: number;
    pct1w: number;
    pct1m: number;
    pct1y: number;
    advances: number;
    declines: number;
  };
  summary: {
    totalSectors: number;
    inflowCount: number;
    outflowCount: number;
    topInflowSector: string | null;
    topOutflowSector: string | null;
  };
  sectors: SectorRotationItem[];
  dataProvenance: string;
  statusReason?: string | null;
  updatedAtMs: number;
  cached?: boolean;
}

export type FoBuildupBucket =
  | 'LONG_BUILDUP'
  | 'SHORT_COVERING'
  | 'SHORT_BUILDUP'
  | 'LONG_UNWINDING';

export interface FoBuildupScanItem {
  symbol: string;
  instrumentType: 'INDEX' | 'STOCK';
  spotPrice: number;
  futClose: number;
  priceChgPct: number;
  totalFutOi: number;
  futOiChg: number;
  oiChgPct: number;
  futTurnoverCr: number;
  pcrOi: number;
  buildupType: FoBuildupBucket;
  convictionScore: number;
  liveOiSpurtPct?: number | null;
}

export interface FoBuildupScanResponse {
  horizon: FoBuildupHorizon;
  bucketFilter: string;
  scope: string;
  tradeDate: string | null;
  baseDate: string | null;
  summary: {
    totalCount: number;
    longBuildupCount: number;
    shortCoveringCount: number;
    shortBuildupCount: number;
    longUnwindingCount: number;
  };
  items: FoBuildupScanItem[];
  dataProvenance: string;
  statusReason?: string | null;
  updatedAtMs: number;
  cached?: boolean;
}

export type DeliverySignalType =
  | 'STRONG_ACCUMULATION'
  | 'HIGH_DELIVERY'
  | 'DISTRIBUTION'
  | 'NORMAL';

export interface DeliveryScanItem {
  symbol: string;
  isFo: boolean;
  closePrice: number;
  priceChgPct: number;
  delivPct: number;
  avg5dDelivPct: number;
  delivDeltaPct: number;
  tradedQty: number;
  delivQty: number;
  volRatio: number;
  delivValueCr: number;
  turnoverCr: number;
  signal: DeliverySignalType;
  accumulationScore: number;
}

export interface DeliveryScanResponse {
  universe: DeliveryUniverse;
  minDelivPct: number;
  minVolRatio: number;
  signalFilter: string;
  tradeDate: string | null;
  baselineDays: number;
  summary: {
    scannedCount: number;
    matchedCount: number;
    strongAccumulationCount: number;
    highDeliveryCount: number;
    distributionCount: number;
    avgDelivPct: number;
  };
  items: DeliveryScanItem[];
  dataProvenance: string;
  statusReason?: string | null;
  updatedAtMs: number;
  cached?: boolean;
}

export type FoBanStatusTag = 'BANNED' | 'BAN_WATCH' | 'HIGH_MWPL' | 'SAFE';

export interface FoBanMwplItem {
  symbol: string;
  scripName: string;
  mwplLimit: number;
  futEqOi: number;
  mwplPct: number;
  limitNextDay: string;
  isBanned: boolean;
  nearBanExit: boolean;
  possibleEntrant: boolean;
  banStatus: FoBanStatusTag;
  liveOiSpurtPct: number | null;
  liveOiChgLots: number | null;
  spotPrice: number;
}

export interface FoBanMwplResponse {
  viewFilter: FoBanViewFilter;
  sortBy: FoBanSortBy;
  banTradeDate: string | null;
  mwplDate: string | null;
  bannedSymbols: string[];
  summary: {
    totalScripts: number;
    bannedCount: number;
    possibleEntrantCount: number;
    nearBanExitCount: number;
    oiSpurtsCount: number;
    topSpurtSymbol: string | null;
    topSpurtPct: number;
  };
  items: FoBanMwplItem[];
  dataProvenance: string;
  statusReason?: string | null;
  updatedAtMs: number;
  cached?: boolean;
}

export type CorporateEventUrgency = 'CRITICAL' | 'THIS_WEEK' | 'UPCOMING';

export interface CorporateEventItem {
  id: string;
  symbol: string;
  company: string;
  isFo: boolean;
  eventDate: string;
  dateLabel: string;
  daysRemaining: number;
  sourceType: 'BOARD_MEETING' | 'CORPORATE_ACTION';
  category: Exclude<EventCalendarCategory, 'ALL'>;
  title: string;
  details: string;
  urgency: CorporateEventUrgency;
}

export interface CorporateEventsResponse {
  windowDays: number;
  universe: EventCalendarUniverse;
  categoryFilter: EventCalendarCategory;
  summary: {
    totalCount: number;
    foCount: number;
    criticalCount: number;
    resultsCount: number;
    corpActionCount: number;
  };
  items: CorporateEventItem[];
  dataProvenance: string;
  statusReason?: string | null;
  updatedAtMs: number;
  cached?: boolean;
}

export interface SystemHealthTelemetry {
  watchdog: {
    startedAtMs: number;
    uptimeSec: number;
    eventLoopLagP50Ms: number;
    eventLoopLagP95Ms: number;
    eventLoopLagP99Ms: number;
    eventLoopLagMaxMs: number;
    mainRssMb: number;
    mainHeapUsedMb: number;
    rendererRssMb: number;
    memoryPressureState: 'NORMAL' | 'ELEVATED' | 'CRITICAL';
    memoryMitigationsTriggered: number;
    lastMitigationAtMs: number | null;
    workerState: 'DISABLED' | 'ONLINE' | 'RESTARTING' | 'FALLBACK_INLINE';
    workerRestarts: number;
    workerTasksCompleted: number;
    unresponsiveCount: number;
    isRendererUnresponsive: boolean;
    lastCheckedAtMs: number;
  } | null;
  storage: {
    duckdb?: {
      candleRows: number;
      timeSalesRows: number;
      largeOrderRows: number;
      footprintClusterRows?: number;
      parquetFilesCount: number;
      parquetTotalBytes: number;
    };
    durability?: {
      sqliteIntegrityOk: boolean;
      sqliteRestoredFromBackup: boolean;
      sqliteLastBackupAtMs: number | null;
      sqliteBackupCount: number;
      tickJournalEnabled: boolean;
      tickJournalBytes: number;
      tickJournalAppendedCount: number;
      tickJournalReplayedCount: number;
      tickJournalChecksumVerifiedCount?: number;
      tickJournalCorruptLinesSkipped?: number;
      diskQuotaGb?: number;
    };
  } | null;
  liveBatcher?: {
    totalEventsEmitted: number;
    totalBatchesEmitted?: number;
    avgEventsPerBatch?: number;
    binaryOrderBookPacking?: boolean;
    totalCoalescedDrops: number;
  } | null;
  timestampMs: number;
}

export interface AppAboutInfo {
  appName: string;
  version: string;
  setupType: string;
  commit: string;
  date: string;
  electron: string;
  electronBuildId?: string;
  chromium: string;
  node: string;
  v8: string;
  chartEngine: string;
  duckdb: string;
  os: string;
}

export interface InsiderviewBridge {
  /** True when running inside a standard Web Browser (Cloudflare Pages Web Edition) rather than Electron Desktop. */
  __isWebRuntime?: boolean;
  system: {
    getStatus: () => Promise<BackendStatus>;
    getDiagnostics: () => Promise<Record<string, unknown>>;
    getAboutInfo?: () => Promise<AppAboutInfo>;
    getHealthTelemetry?: () => Promise<SystemHealthTelemetry>;
    compactAndArchive?: (options?: { pruneOlderThanDays?: number }) => Promise<{
      exportedFiles: number;
      prunedRows: number;
      evictedQuotaFiles?: number;
      totalBytesAfter: number;
    }>;
    archiveCloudHotBuffer?: (params: {
      workerUrl: string;
      targets: Array<{
        instrumentId: string;
        provider: string;
        symbol: string;
        productType: string;
        timeframe: string;
      }>;
    }) => Promise<{
      ok: boolean;
      totalFetched: number;
      totalArchived: number;
      errors: string[];
    }>;
    clearFootprintClusters?: (instrumentId?: string) => Promise<{ deletedRows: number }>;
    forceReconnectFeeds?: () => Promise<{ polledCount: number }>;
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
    browserLogin?: (payload?: Partial<FyersConfigPayload>) => Promise<FyersConnectionTestResult>;
    completeAuthCode?: (
      payload?: Partial<FyersConfigPayload> & { authCodeOrUrl?: string },
    ) => Promise<FyersConnectionTestResult>;
    disconnect: () => Promise<FyersConfigView>;
    searchOptions?: (params?: {
      search?: string;
      underlying?: string;
      limit?: number;
    }) => Promise<{
      totalMatches: number;
      count: number;
      totalCatalog?: number;
      instruments: Instrument[];
    }>;
  };
  tradingBroker?: {
    listAccounts: () => Promise<Record<LiveBrokerId, TradingBrokerAccountSummary>>;
    saveCredentials: (
      broker: LiveBrokerId,
      payload: Record<string, unknown>,
    ) => Promise<TradingBrokerAccountSummary>;
    startOAuthLogin: (
      broker: LiveBrokerId,
      opts?: {
        appId?: string;
        appSecret?: string;
        redirectUri?: string;
        partnerLoginUrl?: string;
      },
    ) => Promise<TradingBrokerVerifyResponse>;
    verifyConnection: (broker: LiveBrokerId) => Promise<TradingBrokerVerifyResponse>;
    disconnectAccount: (
      broker: LiveBrokerId,
      wipeSecrets?: boolean,
    ) => Promise<TradingBrokerAccountSummary>;
    placeOrder: (params: {
      broker: LiveBrokerId;
      symbol: string;
      instrumentId?: string;
      side: PaperOrderSide;
      orderType: PaperOrderType;
      qty: number;
      price?: number;
      stopLoss?: number | null;
      takeProfit?: number | null;
      productType?: string;
      marketType?: 'SPOT' | 'FUTURES';
      leverage?: number;
      marginCurrency?: 'INR' | 'USDT';
      clientOrderId?: string;
      allowDuplicateTap?: boolean;
    }) => Promise<TradingBrokerOrderResponse>;
    getOpenOrders?: (broker: LiveBrokerId) => Promise<TradingBrokerOpenOrdersResponse>;
    getPositions?: (broker: LiveBrokerId) => Promise<TradingBrokerPositionsResponse>;
    modifyOrder?: (params: {
      broker: LiveBrokerId;
      brokerOrderId: string;
      qty?: number;
      price?: number;
      stopPrice?: number;
      stopLoss?: number | null;
      takeProfit?: number | null;
      orderType?: 'MARKET' | 'LIMIT' | 'STOP';
      marketType?: 'SPOT' | 'FUTURES';
    }) => Promise<TradingBrokerModifyOrderResponse>;
    refreshSession?: (broker: LiveBrokerId) => Promise<TradingBrokerVerifyResponse>;
    cancelOrder: (
      broker: LiveBrokerId,
      brokerOrderId: string,
    ) => Promise<{
      ok: boolean;
      code?: TradingBrokerOrderErrorCode;
      ambiguous?: boolean;
      reauthRequired?: boolean;
      message: string;
    }>;
    onAuthUpdated?: (callback: (result: TradingBrokerVerifyResponse) => void) => () => void;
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
      staleWhileRevalidate?: boolean;
      priority?: 'high' | 'low';
      ownerId?: string;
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
      perf?: {
        path: 'SWR_CACHE' | 'CACHE_HIT' | 'COLD_NETWORK';
        cacheMs: number;
        reconcileMs: number;
        networkMs: number;
        totalMs: number;
      };
    }>;
    cancel?: (ownerId: string) => Promise<{ ok: boolean } | void> | void;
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
    history: (params: {
      instrumentId: string;
      startTimeMs?: number;
      endTimeMs?: number;
      sampleIntervalMs?: number;
      limit?: number;
    }) => Promise<OrderBookHistorySnapshot[]>;
    wideBook?: (params: {
      instrumentId?: string;
      symbol?: string;
      dataProvider?: string;
      forceRefresh?: boolean;
    }) => Promise<WideLiquidityBookSnapshot | null>;
  };
  timesales?: {
    get: (params: {
      instrumentId?: string;
      symbol: string;
      limit?: number;
      seedRecent?: boolean;
      startTimeMs?: number;
      endTimeMs?: number;
    }) => Promise<TimeSalesResponse>;
  };
  quotes?: {
    batch?: (params?: { symbols?: string[] }) => Promise<{
      quotes: Record<
        string,
        {
          key: string;
          instrumentId: string;
          symbol: string;
          lastPrice: number;
          changeAbs: number;
          changePercent: number;
          volume: number;
          source: string;
          updatedAtMs: number;
        }
      >;
      updatedAtMs: number;
    }>;
  };
  scanner?: {
    nseMovers?: (params?: {
      universe?: string;
      limit?: number;
    }) => Promise<NseTopMoversResponse>;
    optionWalls?: (params?: {
      market?: string;
      thresholdPct?: number;
      wallFilter?: string;
      forceRefresh?: boolean;
    }) => Promise<OptionWallScanResponse>;
    fiiDii?: (params?: {
      days?: number;
      refresh?: boolean;
    }) => Promise<FiiDiiFlowResponse>;
    sectorRotation?: (params?: {
      timeframe?: string;
      refresh?: boolean;
    }) => Promise<SectorRotationResponse>;
    foBuildup?: (params?: {
      horizon?: string;
      bucketFilter?: string;
      scope?: string;
      refresh?: boolean;
    }) => Promise<FoBuildupScanResponse>;
    delivery?: (params?: {
      universe?: string;
      minDelivPct?: number;
      minVolRatio?: number;
      signalFilter?: string;
      refresh?: boolean;
    }) => Promise<DeliveryScanResponse>;
    foBan?: (params?: {
      viewFilter?: string;
      sortBy?: string;
      refresh?: boolean;
    }) => Promise<FoBanMwplResponse>;
    events?: (params?: {
      windowDays?: number;
      universe?: string;
      categoryFilter?: string;
      refresh?: boolean;
    }) => Promise<CorporateEventsResponse>;
    economicNews?: (params?: {
      refresh?: boolean;
    }) => Promise<{
      items: Array<{
        id: string;
        title: string;
        shortTitle: string;
        currency: string;
        impact: 'high' | 'medium' | 'low' | 'holiday';
        timeMs: number;
        isAllDay?: boolean;
        forecast?: string;
        previous?: string;
        actual?: string;
        source: 'LIVE_FEED' | 'SCHEDULED';
      }>;
      source: 'LIVE_FEED' | 'UNAVAILABLE';
      updatedAtMs: number;
    }>;
    cotReport?: (params?: {
      refresh?: boolean;
    }) => Promise<import('../chart-engine/cot-report').CotReportFeedResponse>;
    orderflow?: (params?: {
      market?: 'CRYPTO' | 'NSE' | string;
      signalFilter?: string;
      refresh?: boolean;
    }) => Promise<OrderflowScannerResponse>;
  };
  scripts?: {
    list?: () => Promise<PythonScriptListResponse>;
    save?: (payload: {
      id?: string;
      name: string;
      mode: 'indicator' | 'backtest';
      overlay?: boolean;
      description?: string;
      code: string;
    }) => Promise<{ ok: boolean; script?: PythonScriptDefinition; scripts: PythonScriptDefinition[] }>;
    remove?: (scriptId: string) => Promise<{ ok: boolean; deletedId: string; scripts: PythonScriptDefinition[] }>;
    run?: (payload: {
      code: string;
      candles: Array<{ openTimeMs: number; open: number; high: number; low: number; close: number; volume: number }>;
      symbol?: string;
      timeframe?: string;
      instrumentId?: string;
      mode?: 'indicator' | 'backtest';
      initialCapital?: number;
      feeBps?: number;
      slippageBps?: number;
      startTimeMs?: number;
      endTimeMs?: number;
      lookbackDays?: number;
    }) => Promise<PythonScriptRunResponse>;
  };
  ai?: {
    getConfig?: () => Promise<AiConfigStatus>;
    listModels?: (payload?: { apiKey?: string }) => Promise<{
      ok: boolean;
      synced: boolean;
      models: string[];
      error?: string;
    }>;
    saveConfig?: (payload: {
      apiKey?: string;
      clearApiKey?: boolean;
      model?: string;
      defaultMode?: 'api' | 'normal';
    }) => Promise<AiConfigStatus & { ok?: boolean }>;
    chat?: (payload: {
      message: string;
      mode?: 'auto' | 'api' | 'normal';
      apiKey?: string;
      model?: string;
      imageBase64?: string;
      imageMimeType?: string;
      audioBase64?: string;
      audioMimeType?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      chartContext?: {
        symbol?: string;
        timeframe?: string;
        chartType?: string;
        candleCount?: number;
        activeIndicators?: string[];
        marketTapeText?: string;
        liveSnapshotText?: string;
        positionsSummary?: string;
        journalSummary?: string;
      };
    }) => Promise<AiChatResponse>;
  };
  stream?: {
    subscribe: (params: {
      instrumentId?: string;
      symbol: string;
      timeframe: string;
      exclusiveView?: boolean;
      autoBackfill?: boolean;
      ownerId?: string;
      streamType?: 'BARS' | 'KLINE' | 'QUOTES' | 'DEPTH' | 'TRADES';
      reason?: string;
    }) => Promise<Record<string, unknown>>;
    unsubscribe: (params: {
      instrumentId: string;
      timeframe?: string;
      ownerId?: string;
    }) => Promise<Record<string, unknown>>;
    releaseOwner?: (params: {
      ownerId: string;
      instrumentId?: string;
      timeframe?: string;
    }) => Promise<Record<string, unknown>>;
    getLeases?: () => Promise<Record<string, unknown>>;
    getStatus: () => Promise<MarketStreamStatus>;
    notifyNetworkOnline?: (params?: {
      reason?: string;
    }) => Promise<{ ok: boolean; polledLeases: number }>;
    confirmAlertDelivery?: (params: {
      alertId: string;
      seq?: number;
    }) => Promise<{ acknowledged: boolean }>;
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
      serverUrl?: string;
    }) => Promise<AuthSessionResponse>;
    register: (params: {
      fullName: string;
      email: string;
      password: string;
      confirmPassword: string;
      acceptTerms: boolean;
      rememberMe?: boolean;
      serverUrl?: string;
    }) => Promise<AuthSessionResponse>;
    logout: () => Promise<{ status: string; revoked?: boolean }>;
    loginWithCloudToken?: (params: {
      cloudToken: string;
      serverUrl?: string;
      provider?: 'GOOGLE' | 'EMAIL_OTP' | 'CLOUD_SYNC';
      rememberMe?: boolean;
    }) => Promise<AuthSessionResponse>;
    verifyEmailOtpAndLogin?: (params: {
      email: string;
      code: string;
      serverUrl?: string;
      rememberMe?: boolean;
    }) => Promise<
      AuthSessionResponse & {
        cloudToken?: string;
        cloudRefreshToken?: string | null;
        cloudUser?: { id: string; email: string; displayName: string };
      }
    >;
    pollGoogleOAuthAndLogin?: (params: {
      state: string;
      serverUrl?: string;
      rememberMe?: boolean;
    }) => Promise<{
      ok?: boolean;
      status?: 'pending' | 'completed' | 'error' | 'expired';
      cloudToken?: string;
      cloudRefreshToken?: string | null;
      cloudUser?: { id: string; email: string; displayName: string };
      session?: AuthSessionResponse;
      error?: string;
    }>;
    resetPasswordWithEmailOtp?: (params: {
      email: string;
      code: string;
      newPassword: string;
      serverUrl?: string;
      rememberMe?: boolean;
    }) => Promise<
      AuthSessionResponse & {
        passwordReset?: boolean;
        cloudToken?: string;
        cloudRefreshToken?: string | null;
        cloudUser?: { id: string; email: string; displayName: string };
      }
    >;
    openExternalOAuth?: (url: string) => Promise<boolean>;
    importLegacyWorkspace: (
      importValues: boolean,
    ) => Promise<{
      imported: boolean;
      importedKeys: string[];
      workspace: Record<string, { value: Record<string, unknown>; version?: number; updatedAt?: string }>;
    }>;
    cloudFetch?: (params: {
      url: string;
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      timeoutMs?: number;
    }) => Promise<
      | {
          ok: true;
          status: number;
          statusText: string;
          headers: Record<string, string>;
          bodyText: string;
        }
      | {
          ok: false;
          timedOut?: boolean;
          error: string;
        }
    >;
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
    popoutTab?: (params: Record<string, unknown>) => Promise<boolean>;
    setAlwaysOnTop?: (enabled: boolean) => Promise<boolean>;
    isAlwaysOnTop?: () => Promise<boolean>;
    broadcastLinkEvent?: (payload: Record<string, unknown>) => Promise<boolean>;
    onLinkEvent?: (callback: (payload: Record<string, unknown>) => void) => () => void;
  };
  updater?: {
    getInfo: () => Promise<AppUpdaterState>;
    check: () => Promise<AppUpdaterState>;
    setGithubConfig?: (params: {
      repoInput?: string | null;
      token?: string | null;
      clearToken?: boolean;
      autoCheckGithub?: boolean;
    }) => Promise<AppUpdaterState>;
    checkGithub?: () => Promise<AppUpdaterState>;
    downloadGithub?: () => Promise<AppUpdaterState>;
    openReleaseUrl?: (url: string) => Promise<boolean>;
    onStateChanged?: (callback: (state: AppUpdaterState) => void) => () => void;
    selectFolder: () => Promise<AppUpdaterState>;
    selectInstaller: () => Promise<AppUpdaterState>;
    install: () => Promise<{ started: boolean; fileName: string; version: string | null }>;
  };
  storage?: {
    getTelemetry: () => Promise<Record<string, unknown> | null>;
    getInventory?: (params?: { limit?: number }) => Promise<StorageInventoryReport | null>;
    setQuota?: (params: { quotaGb: number }) => Promise<{
      quotaGb: number;
      quotaBytes: number;
      enforcement: {
        enforced: boolean;
        quotaBytes: number;
        evictedFiles: number;
        bytesFreed: number;
        totalBytesBefore: number;
        totalBytesAfter: number;
      };
    }>;
    purgeSymbol?: (params: { instrumentId: string }) => Promise<InstrumentPurgeResult>;
    backupWorkspace?: () => Promise<WorkspaceBackupResult>;
    compactAndArchive?: (options?: { pruneOlderThanDays?: number }) => Promise<{
      exportedFiles: number;
      prunedRows: number;
      evictedQuotaFiles?: number;
      totalBytesAfter: number;
    }>;
    archiveCloudHotBuffer?: (params: {
      workerUrl: string;
      targets: Array<{
        instrumentId: string;
        provider: string;
        symbol: string;
        productType: string;
        timeframe: string;
      }>;
    }) => Promise<{
      ok: boolean;
      totalFetched: number;
      totalArchived: number;
      errors: string[];
    }>;
    getLargeOrders: (filter?: {
      instrumentId?: string;
      limit?: number;
      startTimeMs?: number;
      endTimeMs?: number;
      side?: 'BUY' | 'SELL';
      minNotionalValue?: number;
    }) => Promise<Record<string, unknown>>;
    archiveParquet: (options?: {
      pruneBeforeMs?: number;
    }) => Promise<{ exportedFiles: string[]; prunedRows: number }>;
    ingestCandles: (candles: Array<Record<string, unknown>>) => Promise<{ ingested: number }>;
    ingestTimeSales: (params: {
      ticks: Array<Record<string, unknown>>;
      largeOrderThreshold?: number;
    }) => Promise<{ ingested: number }>;
  };
  forexSync?: {
    getStatus: () => Promise<ForexBootstrapSyncStatus | null>;
    pause: () => Promise<ForexBootstrapSyncStatus | null>;
    resume: () => Promise<ForexBootstrapSyncStatus | null>;
    prioritize: (symbol: string) => Promise<ForexBootstrapSyncStatus | null>;
  };
}

export interface SymbolStorageInventoryItem {
  instrumentId: string;
  symbol: string;
  provider: string;
  candleRows: number;
  candleTimeframes: string[];
  earliestCandleMs: number | null;
  latestCandleMs: number | null;
  tickRows: number;
  earliestTickMs: number | null;
  latestTickMs: number | null;
  footprintClusterRows: number;
  parquetFilesCount: number;
  parquetBytes: number;
  estimatedTotalBytes: number;
}

export interface InstrumentPurgeResult {
  instrumentId: string;
  deletedCandleRows: number;
  deletedTickRows: number;
  deletedLargeOrderRows: number;
  deletedFootprintRows: number;
  deletedParquetFiles: number;
  bytesFreed: number;
}

export interface WorkspaceBackupResult {
  success: boolean;
  backupPath: string | null;
  sizeBytes: number;
  backupCount: number;
  createdAtMs: number;
  error?: string;
}

export interface StorageInventoryReport {
  summary: {
    totalBytes: number;
    sqliteBytes: number;
    duckdbBytes: number;
    parquetBytes: number;
    parquetFilesCount: number;
    updatedAtMs: number;
  };
  quotaGb: number;
  quotaBytes: number;
  usagePercent: number;
  durability: {
    sqliteIntegrityOk: boolean;
    sqliteRestoredFromBackup: boolean;
    sqliteLastBackupAtMs: number | null;
    sqliteBackupCount: number;
    tickJournalEnabled: boolean;
    tickJournalBytes: number;
    tickJournalAppendedCount: number;
    tickJournalReplayedCount: number;
    tickJournalChecksumVerifiedCount?: number;
    tickJournalCorruptLinesSkipped?: number;
    diskQuotaGb?: number;
  };
  symbols: SymbolStorageInventoryItem[];
}

export interface ForexBootstrapSyncStatus {
  enabled: boolean;
  running: boolean;
  paused: boolean;
  stage: 'idle' | 'daily_2y' | 'hourly_2y' | 'bidask_30d' | 'delta_catchup' | 'completed' | 'paused';
  currentSymbol: string | null;
  percentComplete: number;
  totalSymbols: number;
  dailyCompletedSymbols: number;
  hourlyCompletedSymbols: number;
  bidAskCompletedSymbols: number;
  totalBarsDownloaded: number;
  lastError: string | null;
  updatedAtMs: number;
}

export interface AppUpdateCandidate {
  version: string | null;
  fileName: string;
  filePath: string;
  fileSizeBytes: number;
  sha512Expected: string | null;
  sha512Verified: boolean;
  releaseDate: string | null;
  releaseNotes: string | null;
  source: 'folder-manifest' | 'folder-scan' | 'manual-file' | 'github-release';
  isNewerThanCurrent: boolean | null;
  releaseUrl?: string | null;
  downloadUrl?: string | null;
  latestYmlUrl?: string | null;
  downloaded?: boolean;
  downloadProgress?: number | null;
}

export interface AppUpdaterState {
  currentVersion: string;
  appName: string;
  platform: string;
  isPackaged: boolean;
  configuredFolder: string | null;
  lastCheckedAt: string | null;
  status:
    | 'idle'
    | 'checking'
    | 'up-to-date'
    | 'update-available'
    | 'downloading'
    | 'manual-ready'
    | 'installing'
    | 'error';
  candidate: AppUpdateCandidate | null;
  error: string | null;
  githubRepo?: string | null;
  githubOwner?: string | null;
  githubRepoName?: string | null;
  autoCheckGithub?: boolean;
  hasGithubToken?: boolean;
}

export interface PythonScriptDefinition {
  id: string;
  name: string;
  mode: 'indicator' | 'backtest';
  overlay: boolean;
  builtin?: boolean;
  description?: string;
  code: string;
  updatedAt?: string;
}

export interface PythonScriptPlotSeries {
  key: string;
  name: string;
  color: string;
  lineWidth: 1 | 2;
  dashed: boolean;
  overlay: boolean;
  plotType?: 'line' | 'bar' | 'histogram';
  upColor?: string;
  downColor?: string;
  data: Array<{ time: number; value: number; color?: string }>;
}

export interface PythonScriptMarker {
  timeSec: number;
  side: 'BUY' | 'SELL';
  price: number;
  label: string;
  color?: string;
}

export interface PythonBacktestMetrics {
  initialCapital: number;
  finalEquity: number;
  netProfit: number;
  netProfitPct: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePct: number;
  profitFactor: number;
  expectancy: number;
  grossProfit: number;
  grossLoss: number;
  maxDrawdown: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  sortinoRatio?: number;
  calmarRatio?: number;
  totalFeesPaid?: number;
  maxConsecutiveWins?: number;
  maxConsecutiveLosses?: number;
  avgWin: number;
  avgLoss: number;
  avgHoldBars: number;
}

export interface PythonBacktestTrade {
  id: number;
  side: 'LONG' | 'SHORT';
  entryTimeSec: number;
  exitTimeSec: number;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  pnl: number;
  pnlPct: number;
  exitReason: string;
  barsHeld: number;
}

export interface PythonBacktestEquityPoint {
  timeSec: number;
  equity: number;
  drawdownPct: number;
}

export interface PythonBacktestResult {
  metrics: PythonBacktestMetrics;
  trades: PythonBacktestTrade[];
  equityCurve: PythonBacktestEquityPoint[];
  markers: PythonScriptMarker[];
}

export interface PythonScriptRunResponse {
  ok: boolean;
  error?: string;
  symbol: string;
  timeframe: string;
  candleCount: number;
  startTimeSec?: number | null;
  endTimeSec?: number | null;
  elapsedMs?: number;
  plots: PythonScriptPlotSeries[];
  markers: PythonScriptMarker[];
  logs: string[];
  backtest: PythonBacktestResult | null;
}

export interface PythonScriptListResponse {
  templates: PythonScriptDefinition[];
  scripts: PythonScriptDefinition[];
}

export type TimezoneDisplaySelection =
  | { mode: 'UTC'; label?: string }
  | { mode: 'OFFSET'; offsetMinutes: number; label?: string }
  | { mode: 'IANA'; timeZone: string; label?: string };

export interface AiConfigStatus {
  hasApiKey: boolean;
  maskedKey: string;
  model: string;
  defaultMode: 'api' | 'normal';
  supportedModels?: string[];
}

export interface AiChatResponse {
  ok: boolean;
  modeUsed: 'api' | 'normal';
  reply: string;
  suggestedCode: string | null;
  suggestedMode: 'indicator' | 'backtest';
  followUps?: string[];
  blockedBySecurity?: boolean;
  /** True when the user asked for an advanced/paid LLM capability in Free Mode without a Gemini API key */
  requiresApiKey?: boolean;
  error?: string;
}

export type OrderflowMarkerShape = 'circle' | 'square' | 'diamond' | 'box';

export interface ChartIcebergMarker {
  id: string;
  instrumentId: string;
  symbol: string;
  price: number;
  side: 'BUY' | 'SELL' | 'MIXED';
  executedQty: number;
  reloadCount: number;
  timestampMs: number;
}

export interface ChartSweepMarker {
  id: string;
  instrumentId: string;
  symbol: string;
  price: number;
  side: 'BUY' | 'SELL';
  totalQty: number;
  fillCount: number;
  priceLevelsSwept: number;
  timestampMs: number;
}

export interface OrderflowMarkersSettings {
  // Legacy deprecated fields (always forced off in sanitizer)
  dynamicLevelsEnabled: boolean;
  dynamicLevelsHidden?: boolean;
  dynamicLevelsResetMode: 'daily' | 'visible';
  dynamicLevelsValueAreaPct: number; // default 70
  dynamicLevelsShowPoc: boolean;
  dynamicLevelsShowVa: boolean;
  dynamicLevelsShowFill: boolean;
  dynamicLevelsPocColor: string;
  dynamicLevelsVahColor: string;
  dynamicLevelsValColor: string;

  absorptionMarkersEnabled: boolean;
  absorptionMarkersHidden?: boolean;
  icebergMarkersEnabled: boolean;
  absorptionSupportColor: string;
  absorptionResistanceColor: string;
  icebergBuyColor: string;
  icebergSellColor: string;
  absorptionMinRatio: number; // default 1.8x median volume

  // On-Chart Delta Divergences & Speed of Tape
  sweepMarkersEnabled: boolean;
  divergenceMarkersEnabled: boolean;
  divergenceMarkersHidden?: boolean;
  divergenceLookback: number; // default 5 bars pivot window
  speedBurstEnabled: boolean;
  speedBurstMinRatio: number; // default 2.2x rolling median pace
  depthHeatmapSpoofEnabled: boolean; // default true when DOM Heatmap is active

  // ATAS Orderflow Trio — 1. HVN Profile (Unmitigated High Volume Node Bars with Vol | % Split)
  hvnProfileEnabled: boolean;
  hvnProfileHidden?: boolean;
  hvnMinRatio: number; // default 1.6x median bar volume
  hvnExtendUntilMitigated: boolean; // default true
  hvnMaxZones: number; // default 12
  hvnBuyColor: string; // default '#3B82F6'
  hvnSellColor: string; // default '#D97706'

  // ATAS Orderflow Trio — 2. Imbalance Levels (Unmitigated Stacked Imbalance Rays e.g. 5x | 29)
  imbalanceLevelsEnabled: boolean;
  imbalanceLevelsHidden?: boolean;
  imbalanceMinRatio: number; // default 3.0 (300%)
  imbalanceMinStack: number; // default 3 stacked levels
  imbalanceExtendUntilMitigated: boolean; // default true
  imbalanceMaxLevels: number; // default 14
  imbalanceBuyColor: string; // default '#10B981'
  imbalanceSellColor: string; // default '#EF4444'

  // ATAS Orderflow Trio — 3. Heavy Absorption (Glowing Wick-Anchored Absorption Circles)
  heavyAbsorptionEnabled: boolean;
  heavyAbsorptionHidden?: boolean;
  heavyAbsorptionMinRatio: number; // default 1.7x median volume
  heavyAbsorptionBuyColor: string; // default '#EF4444' (red circle at bottom wick = passive buy absorption)
  heavyAbsorptionSellColor: string; // default '#10B981' (green circle at top wick = passive sell absorption)
}

export const DEFAULT_ORDERFLOW_MARKERS_SETTINGS: OrderflowMarkersSettings = {
  dynamicLevelsEnabled: false,
  dynamicLevelsHidden: false,
  dynamicLevelsResetMode: 'daily',
  dynamicLevelsValueAreaPct: 70,
  dynamicLevelsShowPoc: true,
  dynamicLevelsShowVa: true,
  dynamicLevelsShowFill: true,
  dynamicLevelsPocColor: '#FACC15',
  dynamicLevelsVahColor: '#38BDF8',
  dynamicLevelsValColor: '#F97316',

  absorptionMarkersEnabled: false,
  absorptionMarkersHidden: false,
  icebergMarkersEnabled: false,
  absorptionSupportColor: '#22D3EE',
  absorptionResistanceColor: '#F59E0B',
  icebergBuyColor: '#34D399',
  icebergSellColor: '#FB7185',
  absorptionMinRatio: 1.8,

  sweepMarkersEnabled: false,
  divergenceMarkersEnabled: false,
  divergenceMarkersHidden: false,
  divergenceLookback: 5,
  speedBurstEnabled: false,
  speedBurstMinRatio: 2.2,
  depthHeatmapSpoofEnabled: true,

  hvnProfileEnabled: false,
  hvnProfileHidden: false,
  hvnMinRatio: 1.6,
  hvnExtendUntilMitigated: true,
  hvnMaxZones: 12,
  hvnBuyColor: '#3B82F6',
  hvnSellColor: '#D97706',

  imbalanceLevelsEnabled: false,
  imbalanceLevelsHidden: false,
  imbalanceMinRatio: 3.0,
  imbalanceMinStack: 3,
  imbalanceExtendUntilMitigated: true,
  imbalanceMaxLevels: 14,
  imbalanceBuyColor: '#10B981',
  imbalanceSellColor: '#EF4444',

  heavyAbsorptionEnabled: false,
  heavyAbsorptionHidden: false,
  heavyAbsorptionMinRatio: 1.7,
  heavyAbsorptionBuyColor: '#EF4444',
  heavyAbsorptionSellColor: '#10B981',
};

export interface CompareOverlayConfig {
  enabled: boolean;
  hidden?: boolean;
  benchmarkSymbol: string;
  benchmarkInstrumentId?: string;
  mode: 'rebased' | 'percent';
  color: string;
}

export const DEFAULT_COMPARE_OVERLAY_CONFIG: CompareOverlayConfig = {
  enabled: false,
  hidden: false,
  benchmarkSymbol: 'BTCUSDT',
  mode: 'rebased',
  color: '#F59E0B',
};

declare global {
  interface Window {
    insiderview?: InsiderviewBridge;
  }
}
