import {
  LiquidityRadarEngine,
  inferSafeBookTickSize,
  type LiquidityRadarDomLevel,
  type LiquidityRadarEngineConfig,
  type LiquidityRadarFrame,
} from '../chart-engine/liquidity-radar';
import {
  HeatmapRibbonRecorder,
  deserializeRibbonColumns,
  serializeRibbonColumns,
  type HeatmapRibbonColumn,
  type LiquidationCluster,
} from '../chart-engine/heatmap-ribbon';
import { dequantizeTickIdxToPrice } from '../chart-engine/l2-orderbook-engine';
import { backendClient } from './backend-client';
import { isSameInstrumentId } from './cloudSyncClient';
import { liquidationFeedClient } from './liquidationFeedClient';
import {
  extractCryptoBaseForMultiVenue,
  fetchMultiVenueWideBook,
} from './multiVenueDepthClient';
import { useAppStore } from '../store/useAppStore';
import type {
  OrderBookLevel,
  OrderBookSnapshotView,
  TimeSalesAggressorSide,
  TimeSalesTradeRecord,
  WideLiquidityBookSnapshot,
} from '../types/market';

const MAX_BUFFERED_TRADES = 150;
const REST_POLL_INTERVAL_MS = 850;
const WIDE_BOOK_POLL_INTERVAL_MS = 10_000;
const PUSH_HEALTHY_HEARTBEAT_MS = 4_000;
const PUSH_FRESH_WINDOW_MS = 2_500;

export interface L2HubSnapshotEvent {
  instrumentId: string;
  symbol: string;
  orderBook: OrderBookSnapshotView | null;
  radarFrame: LiquidityRadarFrame | null;
  wideBook: WideLiquidityBookSnapshot | null;
  ribbonColumns: readonly HeatmapRibbonColumn[];
  liquidationClusters: readonly LiquidationCluster[];
  trades: TimeSalesTradeRecord[];
  tradesAvailable: boolean | null;
  tradesUnavailableReason: string | null;
  tradesPerSec: number;
  updatedAtMs: number;
}

export interface L2HubSubscriptionOptions {
  instrumentId: string;
  symbol: string;
  dataProvider?: string;
  timeframe?: string;
  needOrderBook: boolean;
  needTrades: boolean;
  needWideBook?: boolean;
  needRibbonHistory?: boolean;
  needLiquidations?: boolean;
  radarConfig?: Partial<LiquidityRadarEngineConfig>;
}

type L2HubListener = (event: L2HubSnapshotEvent) => void;

interface SubscriberEntry {
  id: number;
  needOrderBook: boolean;
  needTrades: boolean;
  needWideBook: boolean;
  needRibbonHistory: boolean;
  needLiquidations: boolean;
  listener: L2HubListener;
}

interface InstrumentChannel {
  key: string;
  instrumentId: string;
  symbol: string;
  dataProvider?: string;
  timeframe: string;
  ownerId: string;
  engine: LiquidityRadarEngine;
  ribbonRecorder: HeatmapRibbonRecorder;
  subscribers: Map<number, SubscriberEntry>;
  latestBook: OrderBookSnapshotView | null;
  latestRadarFrame: LiquidityRadarFrame | null;
  latestWideBook: WideLiquidityBookSnapshot | null;
  liquidationClusters: readonly LiquidationCluster[];
  wideBookSupported: boolean;
  trades: TimeSalesTradeRecord[];
  tradeKeySet: Set<string>;
  tradesAvailable: boolean | null;
  tradesUnavailableReason: string | null;
  inFlightBook: boolean;
  inFlightTrades: boolean;
  inFlightWideBook: boolean;
  inFlightRibbonSeed: boolean;
  lastPushBookMs: number;
  lastPushTradeMs: number;
  lastPollBookMs: number;
  lastPollTradeMs: number;
  lastPollWideBookMs: number;
  lastRibbonPersistMs: number;
  hasLeasedBook: boolean;
  hasLeasedTrades: boolean;
  pollTimerId: number | null;
  unsubscribeStream: (() => void) | null;
  unsubscribeLiquidations: (() => void) | null;
  visibilityHandler: (() => void) | null;
  updatedAtMs: number;
}

const RIBBON_STORAGE_PREFIX = 'insiderview:heatmap_ribbon:v1:';

function normalizeChannelKey(instrumentId: string, symbol: string): string {
  return (instrumentId || symbol).trim().toUpperCase();
}

function tradeDedupKey(t: Pick<TimeSalesTradeRecord, 'tradeId' | 'timestampMs' | 'price' | 'quantity'>): string {
  return t.tradeId ? String(t.tradeId) : `${t.timestampMs}:${t.price}:${t.quantity}`;
}

function computeTradesPerSec(trades: ReadonlyArray<TimeSalesTradeRecord>, nowMs: number): number {
  if (trades.length === 0) return 0;
  const windowMs = 10_000;
  const cutoff = nowMs - windowMs;
  let count = 0;
  for (let i = 0; i < trades.length; i++) {
    if (trades[i].timestampMs >= cutoff) count += 1;
    else break;
  }
  return Number((count / (windowMs / 1000)).toFixed(1));
}

/**
 * Fast O(1)-prepend, O(N log N)-fallback deduplicating merge for live Time & Sales prints.
 */
export function mergeDeduplicatedTrades(
  existing: TimeSalesTradeRecord[],
  keySet: Set<string>,
  incoming: ReadonlyArray<TimeSalesTradeRecord>,
): { trades: TimeSalesTradeRecord[]; changed: boolean } {
  if (incoming.length === 0) return { trades: existing, changed: false };

  // O(1) hot path for a single newer real-time WebSocket trade tick
  if (incoming.length === 1) {
    const tr = incoming[0];
    if (!Number.isFinite(tr.price) || tr.price <= 0 || !Number.isFinite(tr.quantity) || tr.quantity <= 0) {
      return { trades: existing, changed: false };
    }
    const key = tradeDedupKey(tr);
    if (keySet.has(key)) return { trades: existing, changed: false };
    keySet.add(key);

    if (existing.length === 0 || tr.timestampMs >= existing[0].timestampMs) {
      const next = [tr, ...existing];
      if (next.length > MAX_BUFFERED_TRADES) {
        const dropped = next.splice(MAX_BUFFERED_TRADES);
        for (let i = 0; i < dropped.length; i++) {
          keySet.delete(tradeDedupKey(dropped[i]));
        }
      }
      return { trades: next, changed: true };
    }
  }

  let added = false;
  const merged = existing.slice();
  for (let i = 0; i < incoming.length; i++) {
    const tr = incoming[i];
    if (!Number.isFinite(tr.price) || tr.price <= 0 || !Number.isFinite(tr.quantity) || tr.quantity <= 0) {
      continue;
    }
    const key = tradeDedupKey(tr);
    if (keySet.has(key)) continue;
    keySet.add(key);
    merged.push(tr);
    added = true;
  }

  if (!added) return { trades: existing, changed: false };
  merged.sort((a, b) => b.timestampMs - a.timestampMs);
  if (merged.length > MAX_BUFFERED_TRADES) {
    const dropped = merged.splice(MAX_BUFFERED_TRADES);
    for (let i = 0; i < dropped.length; i++) {
      keySet.delete(tradeDedupKey(dropped[i]));
    }
  }
  return { trades: merged, changed: true };
}

export interface AggregatedOrderBookRow extends OrderBookLevel {
  ghostPeakQty: number;
  recentDeltaQty: number;
  isWall: boolean;
  isIceberg: boolean;
  hasSpoofGhost: boolean;
  pulledQty: number;
  pulledPct: number;
  ageMs: number;
}

export interface AggregatedOrderBookView {
  asks: AggregatedOrderBookRow[];
  bids: AggregatedOrderBookRow[];
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  spreadPct: number | null;
  midpoint: number | null;
  maxRowQty: number;
}

/**
 * Zero-latency O(N) client-side Order Book tick-grouping aggregator that preserves
 * Ghost-Shadow peak bars, Spoof alerts, Iceberg badges, wall age, and order counts.
 */
export function buildAggregatedOrderBookView(
  snapshot: OrderBookSnapshotView | null,
  radarFrame: LiquidityRadarFrame | null,
  step: number,
  rowLimit: number,
): AggregatedOrderBookView {
  if (!snapshot || (snapshot.bids.length === 0 && snapshot.asks.length === 0)) {
    return {
      asks: [],
      bids: [],
      bestBid: snapshot?.bestBid ?? null,
      bestAsk: snapshot?.bestAsk ?? null,
      spread: snapshot?.spread ?? null,
      spreadPct: snapshot?.spreadPct ?? null,
      midpoint: snapshot?.midpoint ?? null,
      maxRowQty: 1,
    };
  }

  const rawTick =
    radarFrame && radarFrame.tickSize > 0
      ? radarFrame.tickSize
      : inferSafeBookTickSize(snapshot.bids, snapshot.asks, snapshot.tickSize);

  const radarByTick = new Map<number, LiquidityRadarDomLevel>();
  if (radarFrame) {
    for (let i = 0; i < radarFrame.domLevels.length; i++) {
      const lv = radarFrame.domLevels[i];
      radarByTick.set(lv.tickIdx, lv);
    }
  }

  const useAggregation = Number.isFinite(step) && step > rawTick * 1.05;

  const bucketSide = (
    levels: ReadonlyArray<OrderBookLevel>,
    side: 'BID' | 'ASK',
  ): AggregatedOrderBookRow[] => {
    if (!useAggregation) {
      let cum = 0;
      return levels.slice(0, rowLimit).map((lv) => {
        cum += lv.quantity;
        const tickIdx = Math.round(lv.price / rawTick);
        const meta = radarByTick.get(tickIdx);
        return {
          price: lv.price,
          quantity: lv.quantity,
          total: cum,
          orderCount: lv.orderCount,
          ghostPeakQty: meta ? Math.max(lv.quantity, meta.ghostPeakQty) : lv.quantity,
          recentDeltaQty: meta ? meta.recentDeltaQty : 0,
          isWall: Boolean(meta?.isWall),
          isIceberg: Boolean(meta?.isIceberg),
          hasSpoofGhost: Boolean(meta?.hasSpoofGhost),
          pulledQty: meta ? meta.pulledQty : 0,
          pulledPct: meta ? meta.pulledPct : 0,
          ageMs: meta ? meta.ageMs : 0,
        };
      });
    }

    const bucketMap = new Map<number, AggregatedOrderBookRow>();
    for (let i = 0; i < levels.length; i++) {
      const lv = levels[i];
      if (!Number.isFinite(lv.price) || lv.price <= 0 || !Number.isFinite(lv.quantity) || lv.quantity <= 0) {
        continue;
      }
      const bIdx =
        side === 'BID'
          ? Math.floor(lv.price / step + 1e-9)
          : Math.ceil(lv.price / step - 1e-9);
      const bPrice = dequantizeTickIdxToPrice(Math.max(1, bIdx), step);

      const rawTickIdx = Math.round(lv.price / rawTick);
      const meta = radarByTick.get(rawTickIdx);
      const lvGhost = meta ? Math.max(lv.quantity, meta.ghostPeakQty) : lv.quantity;

      const cur = bucketMap.get(bIdx);
      if (!cur) {
        bucketMap.set(bIdx, {
          price: bPrice,
          quantity: lv.quantity,
          total: 0,
          orderCount: lv.orderCount,
          ghostPeakQty: lvGhost,
          recentDeltaQty: meta ? meta.recentDeltaQty : 0,
          isWall: Boolean(meta?.isWall),
          isIceberg: Boolean(meta?.isIceberg),
          hasSpoofGhost: Boolean(meta?.hasSpoofGhost),
          pulledQty: meta ? meta.pulledQty : 0,
          pulledPct: meta ? meta.pulledPct : 0,
          ageMs: meta ? meta.ageMs : 0,
        });
      } else {
        cur.quantity += lv.quantity;
        cur.ghostPeakQty += lvGhost;
        if (typeof lv.orderCount === 'number') {
          cur.orderCount = (cur.orderCount ?? 0) + lv.orderCount;
        }
        if (meta) {
          cur.recentDeltaQty += meta.recentDeltaQty;
          if (meta.isWall) cur.isWall = true;
          if (meta.isIceberg) cur.isIceberg = true;
          if (meta.hasSpoofGhost) {
            cur.hasSpoofGhost = true;
            cur.pulledQty += meta.pulledQty;
            cur.pulledPct = Math.max(cur.pulledPct, meta.pulledPct);
          }
          if (meta.ageMs > cur.ageMs) cur.ageMs = meta.ageMs;
        }
      }
    }

    const sorted = Array.from(bucketMap.values())
      .sort((a, b) => (side === 'BID' ? b.price - a.price : a.price - b.price))
      .slice(0, rowLimit);

    let cum = 0;
    for (let i = 0; i < sorted.length; i++) {
      cum += sorted[i].quantity;
      sorted[i].total = cum;
    }
    return sorted;
  };

  const bids = bucketSide(snapshot.bids, 'BID');
  const asksAsc = bucketSide(snapshot.asks, 'ASK');
  const bestBid = bids[0]?.price ?? snapshot.bestBid ?? null;
  const bestAsk = asksAsc[0]?.price ?? snapshot.bestAsk ?? null;
  const spread =
    bestBid != null && bestAsk != null ? Math.max(0, Number((bestAsk - bestBid).toFixed(8))) : snapshot.spread;
  const midpoint =
    bestBid != null && bestAsk != null
      ? Number(((bestBid + bestAsk) * 0.5).toFixed(8))
      : snapshot.midpoint;
  const spreadPct =
    spread != null && midpoint != null && midpoint > 0
      ? Number(((spread / midpoint) * 100).toFixed(6))
      : snapshot.spreadPct;

  let maxRowQty = 0;
  for (let i = 0; i < bids.length; i++) {
    const q = Math.max(bids[i].quantity, bids[i].ghostPeakQty);
    if (q > maxRowQty) maxRowQty = q;
  }
  for (let i = 0; i < asksAsc.length; i++) {
    const q = Math.max(asksAsc[i].quantity, asksAsc[i].ghostPeakQty);
    if (q > maxRowQty) maxRowQty = q;
  }

  return {
    asks: asksAsc.reverse(),
    bids,
    bestBid,
    bestAsk,
    spread,
    spreadPct,
    midpoint,
    maxRowQty: maxRowQty > 0 ? maxRowQty : 1,
  };
}

/**
 * Coalesced singleton L2 Order Book, Time & Sales & Liquidity Radar Feed Hub.
 *
 * Eliminates duplicate REST/IPC polling and duplicate LiquidityRadarEngine state when
 * Chart Liquidity Radar, Right-Dock Order Book, and Right-Dock Time & Sales are used
 * simultaneously — while consuming live Electron `live_orderbook_update` & `live_trade_update`
 * push streams and pausing cleanly when backgrounded or in Bar Replay.
 */
class L2MarketFeedHub {
  private channels = new Map<string, InstrumentChannel>();
  private nextSubId = 1;

  public subscribe(options: L2HubSubscriptionOptions, listener: L2HubListener): () => void {
    const key = normalizeChannelKey(options.instrumentId, options.symbol);
    let channel = this.channels.get(key);

    if (!channel) {
      channel = this.createChannel(key, options);
      this.channels.set(key, channel);
    } else if (options.radarConfig) {
      channel.engine.updateConfig(options.radarConfig);
    }

    const subId = this.nextSubId++;
    if (options.dataProvider && !channel.dataProvider) {
      channel.dataProvider = options.dataProvider;
      channel.wideBookSupported =
        extractCryptoBaseForMultiVenue({
          instrumentId: channel.instrumentId,
          symbol: channel.symbol,
          dataProvider: channel.dataProvider,
        }) !== null;
    }
    channel.subscribers.set(subId, {
      id: subId,
      needOrderBook: options.needOrderBook,
      needTrades: options.needTrades,
      needWideBook: Boolean(options.needWideBook),
      needRibbonHistory: Boolean(options.needRibbonHistory),
      needLiquidations: Boolean(options.needLiquidations),
      listener,
    });

    this.syncChannelLeases(channel);
    let emittedDuringSync = false;
    this.syncLiquidationFeed(channel, () => {
      emittedDuringSync = true;
    });
    if (options.needRibbonHistory) {
      void this.ensureRibbonHistorySeeded(channel);
    }

    // Emit cached state immediately so newly opened panels paint in 0ms (without duplicating sync liq replay)
    if (
      !emittedDuringSync &&
      (channel.latestBook ||
        channel.latestWideBook ||
        channel.ribbonRecorder.getColumns().length > 0 ||
        channel.liquidationClusters.length > 0 ||
        channel.trades.length > 0 ||
        channel.tradesAvailable !== null)
    ) {
      listener(this.buildEvent(channel));
    }

    // Trigger an immediate poll for any newly requested feed capability
    void this.pollChannel(channel, true);

    return () => {
      const ch = this.channels.get(key);
      if (!ch) return;
      ch.subscribers.delete(subId);
      if (ch.subscribers.size === 0) {
        this.destroyChannel(ch);
        this.channels.delete(key);
      } else {
        this.syncChannelLeases(ch);
        this.syncLiquidationFeed(ch);
      }
    };
  }

  public updateRadarConfig(
    instrumentId: string,
    symbol: string,
    config: Partial<LiquidityRadarEngineConfig>,
  ): void {
    const key = normalizeChannelKey(instrumentId, symbol);
    const ch = this.channels.get(key);
    if (!ch) return;
    ch.engine.updateConfig(config);
    if (ch.latestBook) {
      ch.latestRadarFrame = ch.engine.getFrame(Date.now());
      this.notifySubscribers(ch);
    }
  }

  public refreshRadarFrame(instrumentId: string, symbol: string): void {
    const key = normalizeChannelKey(instrumentId, symbol);
    const ch = this.channels.get(key);
    if (!ch || !ch.latestBook) return;
    ch.latestRadarFrame = ch.engine.getFrame(Date.now());
    this.notifySubscribers(ch);
  }

  public async resyncOrderBook(instrumentId: string, symbol: string): Promise<void> {
    const key = normalizeChannelKey(instrumentId, symbol);
    const ch = this.channels.get(key);
    if (!ch || useAppStore.getState().isReplayActive) return;
    const fresh = await backendClient.resyncOrderBook({
      instrumentId: ch.instrumentId,
      symbol: ch.symbol,
      depth: ch.wideBookSupported ? 100 : 500,
    });
    if (!this.channels.has(key) || !fresh) return;
    const nowMs = Date.now();
    ch.latestBook = fresh;
    ch.engine.ingestOrderBookSnapshot(fresh, nowMs);
    ch.latestRadarFrame = ch.engine.getFrame(nowMs);
    ch.updatedAtMs = nowMs;
    this.notifySubscribers(ch);
  }

  public async refreshTrades(instrumentId: string, symbol: string): Promise<void> {
    const key = normalizeChannelKey(instrumentId, symbol);
    const ch = this.channels.get(key);
    if (!ch || useAppStore.getState().isReplayActive) return;
    await this.fetchTradesForChannel(ch);
  }

  /** Test utility to guarantee clean isolation between unit tests. */
  public resetForTests(): void {
    this.channels.forEach((ch) => this.destroyChannel(ch));
    this.channels.clear();
  }

  private createChannel(key: string, options: L2HubSubscriptionOptions): InstrumentChannel {
    const ribbonRecorder = new HeatmapRibbonRecorder();
    const baseForCache = extractCryptoBaseForMultiVenue({
      instrumentId: options.instrumentId || options.symbol,
      symbol: options.symbol || options.instrumentId,
      dataProvider: options.dataProvider,
    });
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        const storageKey = `${RIBBON_STORAGE_PREFIX}${key}`;
        const raw = window.sessionStorage.getItem(storageKey);
        const restored = deserializeRibbonColumns(raw);
        if (restored.length > 0) {
          ribbonRecorder.mergeExternalColumns(restored, Date.now());
        }
      }
    } catch {
      // Ignore sessionStorage errors
    }

    const channel: InstrumentChannel = {
      key,
      instrumentId: options.instrumentId || options.symbol,
      symbol: options.symbol || options.instrumentId,
      dataProvider: options.dataProvider,
      timeframe: options.timeframe || '1m',
      ownerId: `l2-hub:${key}`,
      engine: new LiquidityRadarEngine(options.radarConfig),
      ribbonRecorder,
      subscribers: new Map(),
      latestBook: null,
      latestRadarFrame: null,
      latestWideBook: null,
      liquidationClusters: [],
      wideBookSupported: baseForCache !== null,
      trades: [],
      tradeKeySet: new Set(),
      tradesAvailable: null,
      tradesUnavailableReason: null,
      inFlightBook: false,
      inFlightTrades: false,
      inFlightWideBook: false,
      inFlightRibbonSeed: false,
      lastPushBookMs: 0,
      lastPushTradeMs: 0,
      lastPollBookMs: 0,
      lastPollTradeMs: 0,
      lastPollWideBookMs: 0,
      lastRibbonPersistMs: 0,
      hasLeasedBook: false,
      hasLeasedTrades: false,
      pollTimerId: null,
      unsubscribeStream: null,
      unsubscribeLiquidations: null,
      visibilityHandler: null,
      updatedAtMs: 0,
    };

    // Single shared Electron/Web push listener for BOTH live_orderbook_update and live_trade_update
    if (typeof window !== 'undefined' && window.insiderview?.stream?.onEvent) {
      channel.unsubscribeStream = window.insiderview.stream.onEvent((event) => {
        if (useAppStore.getState().isReplayActive || !event?.payload) return;
        const p = event.payload as Record<string, unknown>;
        const pInst = String(p.instrumentId || p.symbol || '');
        if (
          pInst &&
          !isSameInstrumentId(pInst, channel.instrumentId) &&
          pInst.toUpperCase() !== channel.symbol.toUpperCase()
        ) {
          return;
        }

        const nowMs = Date.now();
        if (event.type === 'live_orderbook_update') {
          const snap = p as unknown as OrderBookSnapshotView;
          if (Array.isArray(snap.bids) || Array.isArray(snap.asks)) {
            const isEmptyUnavailable =
              snap.status === 'UNAVAILABLE' &&
              (!snap.bids || snap.bids.length === 0) &&
              (!snap.asks || snap.asks.length === 0);
            // Never let a degraded/unavailable push overwrite a healthy live book or suppress REST fallback
            if (isEmptyUnavailable && channel.latestBook && channel.latestBook.status === 'SYNCHRONIZED') {
              return;
            }
            if (!isEmptyUnavailable) {
              channel.lastPushBookMs = nowMs;
            }
            channel.latestBook = snap;
            channel.engine.ingestOrderBookSnapshot(snap, nowMs);
            channel.latestRadarFrame = channel.engine.getFrame(nowMs);
            if (!isEmptyUnavailable && channel.ribbonRecorder.recordOrderBook(snap, nowMs)) {
              this.persistRibbonThrottled(channel);
            }
            channel.updatedAtMs = nowMs;
            this.notifySubscribers(channel);
          }
          return;
        }

        if (
          event.type === 'live_trade_update' ||
          event.type === 'trade_tick' ||
          event.type === 'live_trade'
        ) {
          const price = Number(p.price ?? p.p);
          const qty = Number(p.quantity ?? p.qty ?? p.q ?? p.size);
          const ts = Number(p.timestampMs ?? p.ts ?? event.timestampMs ?? nowMs);
          if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0) return;

          const rawSide = String(p.aggressorSide ?? p.side ?? '').toUpperCase();
          const aggressorSide: TimeSalesAggressorSide =
            rawSide === 'BUY' || rawSide === 'B'
              ? 'BUY'
              : rawSide === 'SELL' || rawSide === 'S'
                ? 'SELL'
                : 'UNCLASSIFIED';
          const record: TimeSalesTradeRecord = {
            tradeId: String(p.tradeId ?? p.id ?? `${ts}:${price}:${qty}`),
            hasExplicitTradeId: Boolean(p.tradeId || p.id),
            instrumentId: channel.instrumentId,
            symbol: channel.symbol,
            provider: String(p.provider || 'STREAM'),
            productType: String(p.productType || 'SPOT'),
            price,
            quantity: qty,
            timestampMs: ts,
            receiveTimestampMs: nowMs,
            aggressorSide,
            isOutOfOrder: false,
            isDelayed: false,
            source: 'STREAM',
          };
          channel.lastPushTradeMs = nowMs;
          channel.tradesAvailable = true;
          channel.tradesUnavailableReason = null;
          channel.engine.ingestTrades([record], nowMs);
          const merged = mergeDeduplicatedTrades(channel.trades, channel.tradeKeySet, [record]);
          if (merged.changed) {
            channel.trades = merged.trades;
            channel.updatedAtMs = nowMs;
            this.notifySubscribers(channel);
          }
        }
      });
    }

    if (typeof document !== 'undefined') {
      channel.visibilityHandler = () => {
        if (!document.hidden) {
          void this.pollChannel(channel, true);
        }
      };
      document.addEventListener('visibilitychange', channel.visibilityHandler);
    }

    if (typeof window !== 'undefined') {
      channel.pollTimerId = window.setInterval(() => {
        void this.pollChannel(channel, false);
      }, REST_POLL_INTERVAL_MS);
    }

    return channel;
  }

  private getChannelNeeds(channel: InstrumentChannel): {
    needBook: boolean;
    needTrades: boolean;
    needWideBook: boolean;
    needRibbonHistory: boolean;
    needLiquidations: boolean;
  } {
    let needBook = false;
    let needTrades = false;
    let needWideBook = false;
    let needRibbonHistory = false;
    let needLiquidations = false;
    channel.subscribers.forEach((s) => {
      if (s.needOrderBook) needBook = true;
      if (s.needTrades) needTrades = true;
      if (s.needWideBook) needWideBook = true;
      if (s.needRibbonHistory) needRibbonHistory = true;
      if (s.needLiquidations) needLiquidations = true;
    });
    // OrderBook / Radar needs trades too for true Spoof vs Real Fill & Iceberg verification!
    if (needBook) needTrades = true;
    return { needBook, needTrades, needWideBook, needRibbonHistory, needLiquidations };
  }

  private syncLiquidationFeed(channel: InstrumentChannel, onSyncEmit?: () => void): void {
    const { needLiquidations } = this.getChannelNeeds(channel);
    if (needLiquidations && channel.wideBookSupported) {
      if (!channel.unsubscribeLiquidations) {
        let inSyncSubscribe = true;
        channel.unsubscribeLiquidations = liquidationFeedClient.subscribe(
          {
            instrumentId: channel.instrumentId,
            symbol: channel.symbol,
            dataProvider: channel.dataProvider,
          },
          (clusters) => {
            if (!this.channels.has(channel.key)) return;
            channel.liquidationClusters = clusters;
            channel.updatedAtMs = Date.now();
            if (inSyncSubscribe) onSyncEmit?.();
            this.notifySubscribers(channel);
          },
        );
        inSyncSubscribe = false;
      }
    } else if (channel.unsubscribeLiquidations) {
      channel.unsubscribeLiquidations();
      channel.unsubscribeLiquidations = null;
      channel.liquidationClusters = [];
    }
  }

  private async ensureRibbonHistorySeeded(channel: InstrumentChannel): Promise<void> {
    if (channel.ribbonRecorder.hasSeededFromDb() || channel.inFlightRibbonSeed) return;
    if (typeof window === 'undefined' || !window.insiderview?.orderbook?.history) {
      channel.ribbonRecorder.markSeededFromDb();
      return;
    }
    channel.inFlightRibbonSeed = true;
    try {
      const nowMs = Date.now();
      const history = await backendClient.fetchOrderBookHistory({
        instrumentId: channel.instrumentId,
        startTimeMs: nowMs - 4 * 60 * 60 * 1_000,
        endTimeMs: nowMs,
        sampleIntervalMs: 20_000,
        limit: 720,
      });
      if (!this.channels.has(channel.key)) return;
      if (Array.isArray(history) && history.length > 0) {
        const merged = channel.ribbonRecorder.seedFromHistorySnapshots(history, 20_000, Date.now());
        if (merged) {
          this.persistRibbonThrottled(channel);
          channel.updatedAtMs = Date.now();
          this.notifySubscribers(channel);
        }
      } else {
        channel.ribbonRecorder.markSeededFromDb();
      }
    } catch {
      // Allow retry on transient startup IPC/DuckDB error instead of permanently giving up
    } finally {
      channel.inFlightRibbonSeed = false;
    }
  }

  private persistRibbonThrottled(channel: InstrumentChannel, force = false): void {
    try {
      if (typeof window === 'undefined' || !window.sessionStorage) return;
      const now = Date.now();
      if (!force && now - channel.lastRibbonPersistMs < 15_000) return;
      const cols = channel.ribbonRecorder.getColumns();
      if (cols.length === 0) return;
      channel.lastRibbonPersistMs = now;
      window.sessionStorage.setItem(
        `${RIBBON_STORAGE_PREFIX}${channel.key}`,
        serializeRibbonColumns(cols),
      );
    } catch {
      // Ignore quota errors
    }
  }

  private syncChannelLeases(channel: InstrumentChannel): void {
    const stream = typeof window !== 'undefined' ? window.insiderview?.stream : undefined;
    if (!stream?.subscribe) return;

    const { needBook, needTrades } = this.getChannelNeeds(channel);
    if (needBook && !channel.hasLeasedBook) {
      channel.hasLeasedBook = true;
      void stream
        .subscribe({
          instrumentId: channel.instrumentId,
          symbol: channel.symbol,
          timeframe: channel.timeframe,
          ownerId: `${channel.ownerId}:depth`,
          streamType: 'DEPTH',
          reason: 'orderbook_liquidity_radar',
        })
        .catch(() => {
          // Non-fatal fallback to polling
        });
    } else if (!needBook && channel.hasLeasedBook) {
      channel.hasLeasedBook = false;
      if (stream.releaseOwner) {
        void stream.releaseOwner({ ownerId: `${channel.ownerId}:depth` }).catch(() => {});
      }
    }
    if (needTrades && !channel.hasLeasedTrades) {
      channel.hasLeasedTrades = true;
      void stream
        .subscribe({
          instrumentId: channel.instrumentId,
          symbol: channel.symbol,
          timeframe: channel.timeframe,
          ownerId: `${channel.ownerId}:trades`,
          streamType: 'TRADES',
          reason: 'timesales_liquidity_radar',
        })
        .catch(() => {
          // Non-fatal fallback to polling
        });
    } else if (!needTrades && channel.hasLeasedTrades) {
      channel.hasLeasedTrades = false;
      if (stream.releaseOwner) {
        void stream.releaseOwner({ ownerId: `${channel.ownerId}:trades` }).catch(() => {});
      }
    }
  }

  private destroyChannel(channel: InstrumentChannel): void {
    if (channel.pollTimerId != null && typeof window !== 'undefined') {
      window.clearInterval(channel.pollTimerId);
      channel.pollTimerId = null;
    }
    if (channel.unsubscribeStream) {
      channel.unsubscribeStream();
      channel.unsubscribeStream = null;
    }
    if (channel.unsubscribeLiquidations) {
      channel.unsubscribeLiquidations();
      channel.unsubscribeLiquidations = null;
    }
    this.persistRibbonThrottled(channel, true);
    if (channel.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', channel.visibilityHandler);
      channel.visibilityHandler = null;
    }
    const stream = typeof window !== 'undefined' ? window.insiderview?.stream : undefined;
    if (stream?.releaseOwner) {
      if (channel.hasLeasedBook) {
        void stream.releaseOwner({ ownerId: `${channel.ownerId}:depth` }).catch(() => {});
      }
      if (channel.hasLeasedTrades) {
        void stream.releaseOwner({ ownerId: `${channel.ownerId}:trades` }).catch(() => {});
      }
    }
    channel.engine.reset();
  }

  private async pollChannel(channel: InstrumentChannel, force: boolean): Promise<void> {
    if (channel.subscribers.size === 0) return;
    if (useAppStore.getState().isReplayActive) return;
    if (!force && typeof document !== 'undefined' && document.hidden) return;

    const nowMs = Date.now();
    const { needBook, needTrades, needWideBook } = this.getChannelNeeds(channel);

    const bookPushHealthy = nowMs - channel.lastPushBookMs < PUSH_FRESH_WINDOW_MS;
    const tradePushHealthy = nowMs - channel.lastPushTradeMs < PUSH_FRESH_WINDOW_MS;

    const shouldPollTrades =
      needTrades &&
      !channel.inFlightTrades &&
      (force ||
        !tradePushHealthy ||
        nowMs - channel.lastPollTradeMs >= PUSH_HEALTHY_HEARTBEAT_MS);

    const shouldPollBook =
      needBook &&
      !channel.inFlightBook &&
      (force ||
        !bookPushHealthy ||
        nowMs - channel.lastPollBookMs >= PUSH_HEALTHY_HEARTBEAT_MS);

    const shouldPollWideBook =
      needWideBook &&
      channel.wideBookSupported &&
      !channel.inFlightWideBook &&
      (channel.lastPollWideBookMs === 0 ||
        nowMs - channel.lastPollWideBookMs >= WIDE_BOOK_POLL_INTERVAL_MS);

    if (!shouldPollTrades && !shouldPollBook && !shouldPollWideBook) return;

    const tasks: Array<Promise<void>> = [];
    // Fetch trades in parallel, but ingest BEFORE book snapshot so spoof-vs-fill sees freshest executions
    let bookResult: OrderBookSnapshotView | null = null;
    let wideBookResult: WideLiquidityBookSnapshot | null = null;
    let tradesResult: {
      available: boolean;
      reason: string | null;
      trades: TimeSalesTradeRecord[];
    } | null = null;

    if (shouldPollWideBook) {
      channel.inFlightWideBook = true;
      channel.lastPollWideBookMs = nowMs;
      tasks.push(
        fetchMultiVenueWideBook({
          instrumentId: channel.instrumentId,
          symbol: channel.symbol,
          dataProvider: channel.dataProvider,
        })
          .then((res) => {
            if (res) wideBookResult = res;
          })
          .catch(() => {})
          .finally(() => {
            channel.inFlightWideBook = false;
          }),
      );
    }

    if (shouldPollTrades) {
      channel.inFlightTrades = true;
      channel.lastPollTradeMs = nowMs;
      tasks.push(
        backendClient
          .fetchTimeSales({
            instrumentId: channel.instrumentId,
            symbol: channel.symbol,
            limit: 100,
            seedRecent: true,
          })
          .then((res) => {
            if (res) {
              tradesResult = {
                available: Boolean(res.available),
                reason: res.reason ?? null,
                trades: Array.isArray(res.trades) ? res.trades : [],
              };
            }
          })
          .catch(() => {})
          .finally(() => {
            channel.inFlightTrades = false;
          }),
      );
    }

    if (shouldPollBook) {
      channel.inFlightBook = true;
      channel.lastPollBookMs = nowMs;
      // Fetch 500 levels (weight 10 on Binance, <2% of quota) so SuperDOM $5 rungs stay 100% populated
      // without alternating between shallow 50-level WS and deep 500-level REST snapshots.
      const fastBookDepth = 500;
      tasks.push(
        backendClient
          .fetchOrderBook({
            instrumentId: channel.instrumentId,
            symbol: channel.symbol,
            depth: fastBookDepth,
          })
          .then((res) => {
            if (res) bookResult = res;
          })
          .catch(() => {})
          .finally(() => {
            channel.inFlightBook = false;
          }),
      );
    }

    await Promise.all(tasks);
    if (!this.channels.has(channel.key)) return;

    const applyMs = Date.now();
    let changed = false;

    if (tradesResult) {
      const tr = tradesResult as {
        available: boolean;
        reason: string | null;
        trades: TimeSalesTradeRecord[];
      };
      if (
        channel.tradesAvailable !== tr.available ||
        channel.tradesUnavailableReason !== tr.reason
      ) {
        channel.tradesAvailable = tr.available;
        channel.tradesUnavailableReason = tr.reason;
        changed = true;
      }
      if (tr.available && tr.trades.length > 0) {
        channel.engine.ingestTrades(tr.trades, applyMs);
        const merged = mergeDeduplicatedTrades(channel.trades, channel.tradeKeySet, tr.trades);
        if (merged.changed) {
          channel.trades = merged.trades;
          changed = true;
        }
      }
    }

    if (bookResult) {
      channel.latestBook = bookResult;
      channel.engine.ingestOrderBookSnapshot(bookResult, applyMs);
      channel.latestRadarFrame = channel.engine.getFrame(applyMs);
      if (channel.ribbonRecorder.recordOrderBook(bookResult, applyMs)) {
        this.persistRibbonThrottled(channel);
      }
      changed = true;
    }

    if (wideBookResult) {
      channel.latestWideBook = wideBookResult;
      if (channel.ribbonRecorder.recordWideBook(wideBookResult, applyMs)) {
        this.persistRibbonThrottled(channel);
      }
      changed = true;
    }

    if (changed) {
      channel.updatedAtMs = applyMs;
      this.notifySubscribers(channel);
    }
  }

  private async fetchTradesForChannel(channel: InstrumentChannel): Promise<void> {
    if (channel.inFlightTrades) return;
    channel.inFlightTrades = true;
    try {
      const res = await backendClient.fetchTimeSales({
        instrumentId: channel.instrumentId,
        symbol: channel.symbol,
        limit: 100,
        seedRecent: true,
      });
      if (!this.channels.has(channel.key) || !res) return;
      const nowMs = Date.now();
      channel.tradesAvailable = Boolean(res.available);
      channel.tradesUnavailableReason = res.reason ?? null;
      if (res.available && Array.isArray(res.trades) && res.trades.length > 0) {
        channel.engine.ingestTrades(res.trades, nowMs);
        const merged = mergeDeduplicatedTrades(channel.trades, channel.tradeKeySet, res.trades);
        if (merged.changed) channel.trades = merged.trades;
      }
      channel.updatedAtMs = nowMs;
      this.notifySubscribers(channel);
    } finally {
      channel.inFlightTrades = false;
    }
  }

  private buildEvent(channel: InstrumentChannel): L2HubSnapshotEvent {
    const nowMs = Date.now();
    return {
      instrumentId: channel.instrumentId,
      symbol: channel.symbol,
      orderBook: channel.latestBook,
      radarFrame: channel.latestRadarFrame,
      wideBook: channel.latestWideBook,
      ribbonColumns: channel.ribbonRecorder.getColumns(),
      liquidationClusters: channel.liquidationClusters,
      trades: channel.trades,
      tradesAvailable: channel.tradesAvailable,
      tradesUnavailableReason: channel.tradesUnavailableReason,
      tradesPerSec: computeTradesPerSec(channel.trades, nowMs),
      updatedAtMs: channel.updatedAtMs,
    };
  }

  private notifySubscribers(channel: InstrumentChannel): void {
    const evt = this.buildEvent(channel);
    channel.subscribers.forEach((sub) => {
      try {
        sub.listener(evt);
      } catch {
        // Isolate subscriber UI exceptions
      }
    });
  }
}

export const l2MarketFeedHub = new L2MarketFeedHub();
