/**
 * Shared contracts across Insiderview's 3-Tier Local Storage Architecture:
 *  1. In-Memory Hot Cache (O(1) Circular Ring-Buffers + LRU Series Map)
 *  2. SQLite WAL App-State Store (node:sqlite — watchlists, layouts, drawings, alerts, settings, orders)
 *  3. DuckDB + ZSTD Apache Parquet Market-Data Engine (@duckdb/node-api — Candles, Time & Sales, Large Orders)
 */

export interface StoredCandle {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: string;
  timeframe: string;
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVolume?: number;
  sellVolume?: number;
  tradeCount?: number;
  isComplete: boolean;
  source: string;
  updatedAtMs: number;
}

export interface TimeSalesTick {
  tradeId: string;
  instrumentId: string;
  symbol: string;
  provider: string;
  timestampMs: number;
  price: number;
  qty: number;
  quoteValue: number;
  side: 'BUY' | 'SELL';
  isBuyerMaker?: boolean;
}

/** Persisted point-in-time L2 book, captured only while the provider reports a synchronized book. */
export interface StoredDepthSnapshot {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: string;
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

export interface DepthSnapshotQueryFilter {
  instrumentId: string;
  startTimeMs?: number;
  endTimeMs?: number;
  /** Strict Bar Replay cursor cutoff (`timestampMs <= replayCursorMs`) — never leaks future L2 depth. */
  replayCursorMs?: number;
  /** Optional SQL time-bucket downsampling interval in ms (e.g. 20000 for 4h heatmap ribbons). */
  sampleIntervalMs?: number;
  limit?: number;
}

export type LargeOrderType = 'WHALE_TRADE' | 'ICEBERG' | 'LIQUIDITY_WALL';

export interface LargeOrderEvent {
  eventId: string;
  instrumentId: string;
  symbol: string;
  provider: string;
  timestampMs: number;
  price: number;
  qty: number;
  notionalValue: number;
  side: 'BUY' | 'SELL';
  eventType: LargeOrderType;
  thresholdUsed: number;
}

export interface QuoteSnapshot {
  instrumentId: string;
  symbol: string;
  lastPrice: number;
  bid?: number;
  ask?: number;
  changeAbs: number;
  changePercent: number;
  volume24h: number;
  updatedAtMs: number;
}

export interface StoredWatchlist {
  id: string;
  name: string;
  symbols: string[];
  sortOrder: number;
  updatedAtMs: number;
}

export interface StoredPriceAlert {
  id: string;
  instrumentId: string;
  symbol: string;
  condition: 'CROSS_ABOVE' | 'CROSS_BELOW' | 'GREATER_EQUAL' | 'LESS_EQUAL';
  targetPrice: number;
  status: 'ACTIVE' | 'TRIGGERED' | 'CANCELLED';
  note: string | null;
  triggeredPrice: number | null;
  createdAtMs: number;
  triggeredAtMs: number | null;
  updatedAtMs: number;
}

export interface StoredPaperOrder {
  id: string;
  instrumentId: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT' | 'STOP';
  qty: number;
  price: number;
  stopLoss: number | null;
  takeProfit: number | null;
  status: 'PENDING' | 'OPEN' | 'FILLED' | 'CANCELLED' | 'REJECTED';
  fillPrice: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface StoredPaperPosition {
  id: string;
  instrumentId: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  qty: number;
  entryPrice: number;
  currentPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  realizedPnl: number;
  status: 'OPEN' | 'CLOSED';
  openedAtMs: number;
  closedAtMs: number | null;
  updatedAtMs: number;
}

export interface CandleQueryFilter {
  instrumentId: string;
  symbol?: string;
  timeframe: string;
  limit?: number;
  startTimeMs?: number;
  endTimeMs?: number;
}

export interface TimeSalesQueryFilter {
  instrumentId: string;
  limit?: number;
  startTimeMs?: number;
  endTimeMs?: number;
  side?: 'BUY' | 'SELL';
  minQty?: number;
  minQuoteValue?: number;
}

export interface LargeOrderQueryFilter {
  instrumentId?: string;
  limit?: number;
  startTimeMs?: number;
  endTimeMs?: number;
  side?: 'BUY' | 'SELL';
  minNotionalValue?: number;
  eventType?: LargeOrderType;
}

export interface StoredCatalogInstrument {
  id: string;
  symbol: string;
  displayName: string;
  assetCategory: 'FOREX' | 'CRYPTO' | 'STOCK' | 'INDEX' | 'OPTIONS';
  baseCurrency: string;
  quoteCurrency: string;
  dataProvider: string;
  productType: 'SPOT' | 'FUTURES' | 'FOREX' | 'STOCK' | 'INDEX' | 'OPTIONS';
  providerSymbol: string;
  providerPair: string;
  marginCurrency: string | null;
  pipSize: number;
  pricePrecision: number;
  quantityPrecision: number;
  isActive: boolean;
  feedStatus: string;
  lastDiscoveredAt: string | null;
}

export interface StoredFootprintCluster {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: string;
  timeframe: string;
  candleOpenMs: number;
  tickSize: number;
  totalBidVolume: number;
  totalAskVolume: number;
  totalUnclassifiedVolume: number;
  candleDelta: number;
  totalVolume: number;
  tradeCount: number;
  provenance: string;
  aggressorClassification: string;
  isEstimated: boolean;
  updatedAtMs: number;
  /** Compact tuple array: [priceLevel, bidVol, askVol, unclVol, tradeCount] */
  levelsPacked: Array<[number, number, number, number, number]>;
}

export interface FootprintClusterQueryFilter {
  instrumentId: string;
  timeframe: string;
  startTimeMs?: number;
  endTimeMs?: number;
  limit?: number;
}

export interface StorageDiskSizeSummary {
  totalBytes: number;
  sqliteBytes: number;
  duckdbBytes: number;
  parquetBytes: number;
  parquetFilesCount: number;
  updatedAtMs: number;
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

export interface StorageQuotaEnforcementResult {
  enforced: boolean;
  quotaBytes: number;
  evictedFiles: number;
  bytesFreed: number;
  totalBytesBefore: number;
  totalBytesAfter: number;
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
  summary: StorageDiskSizeSummary;
  quotaGb: number;
  quotaBytes: number;
  usagePercent: number;
  durability: NonNullable<StorageTelemetry['durability']>;
  symbols: SymbolStorageInventoryItem[];
}

export interface StorageTelemetry {
  sqlite: {
    connected: boolean;
    path: string;
    journalMode: string;
    foreignKeys: boolean;
    sizeBytes: number;
    walSizeBytes: number;
    watchlistCount: number;
    activeAlertCount: number;
    openPositionCount: number;
    instrumentCount: number;
  };
  duckdb: {
    connected: boolean;
    dbPath: string;
    parquetRootDir: string;
    dbSizeBytes: number;
    walSizeBytes: number;
    candleRows: number;
    timeSalesRows: number;
    largeOrderRows: number;
    footprintClusterRows: number;
    parquetFilesCount: number;
    parquetTotalBytes: number;
  };
  hotCache: {
    candleSeriesCount: number;
    totalCachedCandles: number;
    timeSalesStreamsCount: number;
    totalCachedTicks: number;
    largeOrderStreamsCount: number;
    totalCachedLargeOrders: number;
    quotesCount: number;
    cacheHits: number;
    cacheMisses: number;
  };
  writeBuffer: {
    pendingCandles: number;
    pendingTicks: number;
    pendingLargeOrders: number;
    flushesCompleted: number;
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
}
