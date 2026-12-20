/**
 * TypeScript Market Data Feed & Broker Adapter Contracts (Zero-Server, Zero-WebSocket).
 *
 * Every market data provider (Binance Spot/Futures REST, and future FYERS / Exness / Samco REST)
 * implements `MarketFeedAdapter` so `MarketFeedManager` can backfill, poll, and ingest uniformly
 * into the 3-tier `StorageEngine` (Ring-Buffer + SQLite WAL + DuckDB/Parquet).
 */

import type { StoredCandle, TimeSalesTick } from '../storage/types';

export type FeedFetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface CatalogInstrument {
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

export interface InstrumentCatalogFilter {
  category?: string;
  provider?: string;
  productType?: string;
  search?: string;
}

export type L2DepthCapability = 'FULL_1000' | 'TBT_50' | 'SHALLOW_5';

export interface OrderBookLevelDTO {
  price: number;
  quantity: number;
  total: number;
  orderCount?: number;
}

export interface OrderBookSnapshotDTO {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType: string;
  tickSize: number;
  status: 'UNINITIALIZED' | 'SYNCHRONIZED' | 'STALE' | 'RESYNCING' | 'UNAVAILABLE';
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
  bids: OrderBookLevelDTO[];
  asks: OrderBookLevelDTO[];
  depthCapability?: L2DepthCapability;
  windowMinBidIdx?: number;
  windowMaxAskIdx?: number;
  metrics: {
    snapshotCount: number;
    updateCount: number;
    gapResyncCount: number;
    staleEventsCount: number;
  };
}

export interface FeedCandleRequest {
  instrumentId: string;
  symbol: string;
  timeframe: string;
  limit?: number;
  startTimeMs?: number;
  endTimeMs?: number;
  forceRefresh?: boolean;
  priority?: 'high' | 'low';
  signal?: AbortSignal;
}

export interface FeedTradesRequest {
  instrumentId: string;
  symbol: string;
  limit?: number;
  startTimeMs?: number;
  endTimeMs?: number;
}

export interface FeedOrderBookRequest {
  instrumentId: string;
  symbol: string;
  depth?: number;
  aggregationStep?: number;
}

export interface FeedProviderStatus {
  provider: string;
  productType: string;
  transport: 'HTTP_REST';
  status: 'READY' | 'OK' | 'DEGRADED' | 'OFFLINE';
  endpoint: string;
  instrumentCount: number;
  lastSyncAt: string | null;
  lastError: string | null;
  requestsSucceeded: number;
  requestsFailed: number;
}

export interface MarketFeedAdapter {
  readonly id: string;
  canHandle(instrumentIdOrSymbol: string, productType?: string): boolean;
  getDefaultInstruments(): CatalogInstrument[];
  fetchInstruments(): Promise<CatalogInstrument[]>;
  fetchCandles(req: FeedCandleRequest): Promise<StoredCandle[]>;
  fetchRecentTrades(req: FeedTradesRequest): Promise<TimeSalesTick[]>;
  fetchOrderBook(req: FeedOrderBookRequest): Promise<OrderBookSnapshotDTO>;
  getStatus(): FeedProviderStatus[];
  resetCircuitBreakers?(): void;
}
