/**
 * Real-Time Crypto Futures Liquidation Feed Client (Desktop Electron + Web Browser).
 *
 * Connects to Binance Futures public `@forceOrder` WebSocket (`wss://fstream.binance.com`),
 * which requires ZERO API keys, is already allowlisted in BOTH Electron CSP and Web `_headers`,
 * and aggregates liquidation cascades into clean `LiquidationCluster` bubbles (`Shorts -$K` / `Longs -$K`).
 */

import {
  LiquidationClusterBuffer,
  type LiquidatedPositionSide,
  type LiquidationCluster,
  type LiquidationEvent,
} from '../chart-engine/heatmap-ribbon';
import { extractCryptoBaseForMultiVenue } from './multiVenueDepthClient';

const STORAGE_PREFIX = 'insiderview:liq_clusters:v1:';
const MAX_BACKOFF_MS = 30_000;
const BASE_BACKOFF_MS = 2_000;
const MAX_CONSECUTIVE_EMPTY_CLOSES = 6;

const BINANCE_FUTURES_1000_BASES = new Set([
  'PEPE', 'SHIB', 'BONK', 'FLOKI', 'LUNC', 'SATS', 'RATS', 'XEC', 'CAT', 'CHEEMS',
]);

export function resolveLiquidationStreamSpec(params: {
  instrumentId?: string;
  symbol?: string;
  dataProvider?: string;
}): { channelKey: string; baseAsset: string; streamSymbol: string; priceScaleDivisor: number } | null {
  const rawSym = String(params.symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const idUpper = String(params.instrumentId || '').trim().toUpperCase();
  const is1000Futures =
    /^1000[A-Z]{2,8}(?:USDT|USDC|USD)$/.test(rawSym) ||
    /:1000[A-Z]{2,8}(?:USDT|USDC|USD)$/.test(idUpper);
  if (is1000Futures) {
    const clean = rawSym.replace(/(?:USDT|USDC|USD)$/, '');
    const strippedBase = clean.slice(4);
    return {
      channelKey: `1000${strippedBase}`,
      baseAsset: strippedBase,
      streamSymbol: `1000${strippedBase.toLowerCase()}usdt`,
      priceScaleDivisor: 1, // Chart itself is already 1000x scaled
    };
  }
  const baseAsset = extractCryptoBaseForMultiVenue(params);
  if (!baseAsset) return null;
  if (BINANCE_FUTURES_1000_BASES.has(baseAsset)) {
    return {
      channelKey: baseAsset,
      baseAsset,
      streamSymbol: `1000${baseAsset.toLowerCase()}usdt`,
      priceScaleDivisor: 1_000, // Scale 1000PEPE Futures price down to match Spot PEPE chart
    };
  }
  return {
    channelKey: baseAsset,
    baseAsset,
    streamSymbol: `${baseAsset.toLowerCase()}usdt`,
    priceScaleDivisor: 1,
  };
}

export interface RawBinanceForceOrderPayload {
  e?: string;
  E?: number;
  o?: {
    s?: string;
    S?: string;
    p?: string | number;
    ap?: string | number;
    q?: string | number;
    l?: string | number;
    z?: string | number;
    T?: number;
  };
}

/**
 * Parses a Binance Futures `@forceOrder` WebSocket message into a canonical `LiquidationEvent`.
 *
 * Crucial Binance semantics:
 *  - `o.S === 'SELL'` -> Exchange force-sold a LONG position (`side = 'LONG'`)
 *  - `o.S === 'BUY'`  -> Exchange force-bought to close a SHORT position (`side = 'SHORT'`)
 */
export function parseForceOrderMessage(
  raw: unknown,
  expectedBaseAsset?: string,
  priceScaleDivisor = 1,
): LiquidationEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const msg = raw as RawBinanceForceOrderPayload;
  const order = msg.o;
  if (!order || typeof order !== 'object') return null;

  const rawSide = String(order.S || '').trim().toUpperCase();
  let liquidatedSide: LiquidatedPositionSide;
  if (rawSide === 'SELL') liquidatedSide = 'LONG';
  else if (rawSide === 'BUY') liquidatedSide = 'SHORT';
  else return null;

  const symbol = String(order.s || '').trim().toUpperCase();
  const baseAsset =
    expectedBaseAsset?.toUpperCase() ||
    extractCryptoBaseForMultiVenue({ symbol }) ||
    symbol.replace(/USDT$|USDC$|BUSD$|USD$/, '');
  if (!baseAsset) return null;

  const avgPrice = Number(order.ap);
  const limitPrice = Number(order.p);
  const rawPrice = Number.isFinite(avgPrice) && avgPrice > 0 ? avgPrice : limitPrice;
  const safeDivisor = Number.isFinite(priceScaleDivisor) && priceScaleDivisor > 0 ? priceScaleDivisor : 1;

  const filledQty = Number(order.z);
  const lastQty = Number(order.l);
  const origQty = Number(order.q);
  const rawQty =
    Number.isFinite(filledQty) && filledQty > 0
      ? filledQty
      : Number.isFinite(lastQty) && lastQty > 0
        ? lastQty
        : origQty;

  if (!Number.isFinite(rawPrice) || rawPrice <= 0 || !Number.isFinite(rawQty) || rawQty <= 0) {
    return null;
  }

  const price = Number((rawPrice / safeDivisor).toPrecision(8));
  const quantity = Number((rawQty * safeDivisor).toFixed(6));
  const notionalUsd = Number((rawPrice * rawQty).toFixed(2));

  const timestampMs =
    typeof order.T === 'number' && Number.isFinite(order.T) && order.T > 0
      ? order.T
      : typeof msg.E === 'number' && Number.isFinite(msg.E) && msg.E > 0
        ? msg.E
        : Date.now();

  const id = `${baseAsset}:${liquidatedSide}:${timestampMs}:${price}:${quantity}`;

  return {
    id,
    baseAsset,
    symbol: symbol || `${baseAsset}USDT`,
    side: liquidatedSide,
    price,
    quantity,
    notionalUsd,
    timestampMs,
  };
}

type LiquidationListener = (clusters: readonly LiquidationCluster[]) => void;

interface BaseAssetLiqChannel {
  channelKey: string;
  baseAsset: string;
  streamSymbol: string;
  priceScaleDivisor: number;
  buffer: LiquidationClusterBuffer;
  listeners: Set<LiquidationListener>;
  ws: WebSocket | null;
  reconnectTimer: number | null;
  reconnectAttempt: number;
  consecutiveEmptyCloses: number;
  everOpened: boolean;
  closed: boolean;
  lastPersistMs: number;
  onlineHandler: (() => void) | null;
  visibilityHandler: (() => void) | null;
}

class LiquidationFeedClient {
  private channels = new Map<string, BaseAssetLiqChannel>();

  public subscribe(
    params: { instrumentId?: string; symbol?: string; dataProvider?: string },
    listener: LiquidationListener,
  ): () => void {
    const spec = resolveLiquidationStreamSpec(params);
    if (!spec) {
      return () => {};
    }

    let channel = this.channels.get(spec.channelKey);
    if (!channel) {
      channel = this.createChannel(spec);
      this.channels.set(spec.channelKey, channel);
    }

    channel.listeners.add(listener);
    const existing = channel.buffer.getClusters();
    if (existing.length > 0) {
      listener(existing);
    }

    return () => {
      const ch = this.channels.get(spec.channelKey);
      if (!ch) return;
      ch.listeners.delete(listener);
      if (ch.listeners.size === 0) {
        this.destroyChannel(ch);
        this.channels.delete(spec.channelKey);
      }
    };
  }

  public getCachedClusters(baseAsset: string): readonly LiquidationCluster[] {
    return this.channels.get(baseAsset.toUpperCase())?.buffer.getClusters() ?? [];
  }

  /** Test helper to inject synthetic liquidation events into an active channel cleanly. */
  public injectEventForTests(event: LiquidationEvent): void {
    const ch = this.channels.get(event.baseAsset.toUpperCase());
    if (!ch) return;
    if (ch.buffer.ingest(event)) {
      this.notify(ch);
    }
  }

  public resetForTests(): void {
    this.channels.forEach((ch) => this.destroyChannel(ch));
    this.channels.clear();
  }

  private createChannel(spec: {
    channelKey: string;
    baseAsset: string;
    streamSymbol: string;
    priceScaleDivisor: number;
  }): BaseAssetLiqChannel {
    const buffer = new LiquidationClusterBuffer();
    this.hydrateFromSessionStorage(spec.channelKey, buffer);

    const channel: BaseAssetLiqChannel = {
      channelKey: spec.channelKey,
      baseAsset: spec.baseAsset,
      streamSymbol: spec.streamSymbol,
      priceScaleDivisor: spec.priceScaleDivisor,
      buffer,
      listeners: new Set(),
      ws: null,
      reconnectTimer: null,
      reconnectAttempt: 0,
      consecutiveEmptyCloses: 0,
      everOpened: false,
      closed: false,
      lastPersistMs: 0,
      onlineHandler: null,
      visibilityHandler: null,
    };

    const isTestEnv =
      typeof process !== 'undefined' && (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');
    if (!isTestEnv && typeof WebSocket !== 'undefined') {
      const resumeIfNeeded = () => {
        if (channel.closed) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (!channel.ws) {
          channel.reconnectAttempt = 0;
          channel.consecutiveEmptyCloses = 0;
          if (channel.reconnectTimer != null && typeof window !== 'undefined') {
            window.clearTimeout(channel.reconnectTimer);
            channel.reconnectTimer = null;
          }
          this.connectWebSocket(channel);
        }
      };

      if (typeof window !== 'undefined') {
        channel.onlineHandler = resumeIfNeeded;
        window.addEventListener('online', resumeIfNeeded);
      }
      if (typeof document !== 'undefined') {
        channel.visibilityHandler = resumeIfNeeded;
        document.addEventListener('visibilitychange', resumeIfNeeded);
      }
      this.connectWebSocket(channel);
    }

    return channel;
  }

  private connectWebSocket(channel: BaseAssetLiqChannel): void {
    if (channel.closed || typeof WebSocket === 'undefined') return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const streamName = `${channel.streamSymbol}@forceOrder`;
    const url = `wss://fstream.binance.com/ws/${encodeURIComponent(streamName)}`;

    try {
      const ws = new WebSocket(url);
      channel.ws = ws;
      let openedThisSocket = false;

      ws.onopen = () => {
        if (channel.closed) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          return;
        }
        openedThisSocket = true;
        channel.everOpened = true;
        channel.reconnectAttempt = 0;
        channel.consecutiveEmptyCloses = 0;
      };

      ws.onmessage = (evt) => {
        if (channel.closed) return;
        try {
          const parsed = typeof evt.data === 'string' ? JSON.parse(evt.data) : null;
          const liq = parseForceOrderMessage(parsed, channel.baseAsset, channel.priceScaleDivisor);
          if (!liq) return;
          if (channel.buffer.ingest(liq, Date.now())) {
            this.persistToSessionStorageThrottled(channel);
            this.notify(channel);
          }
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onerror = () => {
        // Handled cleanly by onclose backoff
      };

      ws.onclose = () => {
        if (channel.ws === ws) channel.ws = null;
        if (channel.closed) return;
        if (!openedThisSocket) {
          channel.consecutiveEmptyCloses += 1;
          if (channel.consecutiveEmptyCloses >= MAX_CONSECUTIVE_EMPTY_CLOSES && !channel.everOpened) {
            // Stop spinning forever on unlisted/spot-only streams; online/visibility resume can retry
            return;
          }
        }
        this.scheduleReconnect(channel);
      };
    } catch {
      this.scheduleReconnect(channel);
    }
  }

  private scheduleReconnect(channel: BaseAssetLiqChannel): void {
    if (channel.closed || typeof window === 'undefined') return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (channel.reconnectTimer != null) return;
    const delay = Math.min(
      MAX_BACKOFF_MS,
      BASE_BACKOFF_MS * Math.pow(2, Math.min(channel.reconnectAttempt, 4)),
    );
    channel.reconnectAttempt += 1;
    channel.reconnectTimer = window.setTimeout(() => {
      channel.reconnectTimer = null;
      if (!channel.closed) {
        this.connectWebSocket(channel);
      }
    }, delay);
  }

  private destroyChannel(channel: BaseAssetLiqChannel): void {
    channel.closed = true;
    this.persistToSessionStorage(channel);
    if (channel.onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', channel.onlineHandler);
      channel.onlineHandler = null;
    }
    if (channel.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', channel.visibilityHandler);
      channel.visibilityHandler = null;
    }
    if (channel.reconnectTimer != null && typeof window !== 'undefined') {
      window.clearTimeout(channel.reconnectTimer);
      channel.reconnectTimer = null;
    }
    if (channel.ws) {
      try {
        channel.ws.onopen = null;
        channel.ws.onmessage = null;
        channel.ws.onerror = null;
        channel.ws.onclose = null;
        channel.ws.close();
      } catch {
        // ignore
      }
      channel.ws = null;
    }
  }

  private hydrateFromSessionStorage(channelKey: string, buffer: LiquidationClusterBuffer): void {
    try {
      if (typeof window === 'undefined' || !window.sessionStorage) return;
      const raw = window.sessionStorage.getItem(`${STORAGE_PREFIX}${channelKey}`);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        buffer.hydrate(parsed as LiquidationCluster[], Date.now());
        if (buffer.getClusters().length === 0) {
          window.sessionStorage.removeItem(`${STORAGE_PREFIX}${channelKey}`);
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }

  private persistToSessionStorageThrottled(channel: BaseAssetLiqChannel): void {
    const now = Date.now();
    if (now - channel.lastPersistMs < 3_000) return;
    channel.lastPersistMs = now;
    this.persistToSessionStorage(channel);
  }

  private persistToSessionStorage(channel: BaseAssetLiqChannel): void {
    try {
      if (typeof window === 'undefined' || !window.sessionStorage) return;
      const clusters = channel.buffer.getClusters();
      if (clusters.length === 0) {
        window.sessionStorage.removeItem(`${STORAGE_PREFIX}${channel.channelKey}`);
        return;
      }
      const slice = clusters.length > 120 ? clusters.slice(clusters.length - 120) : clusters;
      window.sessionStorage.setItem(`${STORAGE_PREFIX}${channel.channelKey}`, JSON.stringify(slice));
    } catch {
      // Ignore quota errors
    }
  }

  private notify(channel: BaseAssetLiqChannel): void {
    const snapshot = channel.buffer.getClusters();
    channel.listeners.forEach((fn) => {
      try {
        fn(snapshot);
      } catch {
        // Isolate UI exceptions
      }
    });
  }
}

export const liquidationFeedClient = new LiquidationFeedClient();
