/**
 * Native Multi-Broker Push WebSocket Engines for CoinDCX (Spot/Futures) & FYERS (NSE/BSE).
 *
 * Uses Node 22 / Electron 35 built-in `globalThis.WebSocket` (zero npm dependencies):
 *  - `CoinDcxWsStreamEngine`: Connects to CoinDCX public Socket.IO WebSocket
 *    (`wss://stream.coindcx.com/socket.io/?EIO=3&transport=websocket`), handles Socket.IO
 *    ping/pong (`2`/`3`), joins per-pair `candlestick`, `new-trade`, and `depth-update` channels,
 *    and emits normalized `StoredCandle`, `TimeSalesTick`, and `OrderBookSnapshotDTO`.
 *  - `FyersWsStreamEngine`: Connects to authenticated FYERS Data Socket v3 when user
 *    `appId` + `accessToken` are active, parses live quote/trade tick frames into
 *    `TimeSalesTick` & quote updates, with automatic exponential backoff and REST fallback.
 */

import type { StoredCandle, TimeSalesTick } from '../storage/types';
import { RollingTickRateMeter, type WebSocketCtorLike, type WsLike } from './binance-ws-stream';
import type { OrderBookLevelDTO, OrderBookSnapshotDTO } from './types';

export interface CoinDcxWsLease {
  instrumentId: string;
  symbol: string;
  productType: 'SPOT' | 'FUTURES';
  providerPair: string;
  timeframe: string;
  includeTrades: boolean;
  includeOrderBook: boolean;
}

export interface CoinDcxWsCallbacks {
  onCandleUpdate: (candle: StoredCandle, isClosed: boolean) => void;
  onTradeUpdate: (tick: TimeSalesTick) => void;
  onOrderBookUpdate: (snapshot: OrderBookSnapshotDTO) => void;
  onReconnectGapHeal?: () => void;
}

export interface MultiBrokerWsTelemetry {
  coindcx: {
    enabled: boolean;
    state: 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING';
    activeChannels: number;
    ticksReceived: number;
    ticksPerSec: number;
    candlesReceived: number;
    depthUpdatesReceived: number;
    reconnectCount: number;
    avgLatencyMs: number;
    lastMessageAtMs: number;
  };
  fyers: {
    enabled: boolean;
    state: 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING';
    activeSymbols: number;
    ticksReceived: number;
    ticksPerSec: number;
    reconnectCount: number;
    avgLatencyMs: number;
    lastMessageAtMs: number;
  };
}

const COINDCX_WS_TF_MAP: Record<string, string> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '4h': '4h',
  '8h': '8h',
  '1D': '1d',
  '1d': '1d',
  '1W': '1w',
  '1w': '1w',
  '1M': '1M',
};

export function isCoinDcxWsNativeTimeframe(timeframe: string): boolean {
  return Boolean(COINDCX_WS_TF_MAP[timeframe.trim()]);
}

const DEFAULT_MULTI_BROKER_CONNECT_TIMEOUT_MS = 15_000;

interface ParsedWsErrorDetail {
  message: string;
  statusCode: number | null;
  isAuthFailure: boolean;
  isRateLimited: boolean;
}

function redactWsSensitiveText(raw: string): string {
  return raw
    .replace(/([?&](?:access_token|token|apikey|api_key|secret|signature)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._:-]+/gi, '$1[REDACTED]')
    .replace(/\b[A-Z0-9]{6,16}-\d{2,4}:[A-Za-z0-9._-]{8,}\b/g, '[FYERS_TOKEN_REDACTED]')
    .slice(0, 260);
}

function sanitizeWsErrorDetail(ev: unknown): ParsedWsErrorDetail {
  if (!ev || typeof ev !== 'object') {
    const text = typeof ev === 'string' && ev.trim() ? redactWsSensitiveText(ev.trim()) : 'WebSocket error';
    const isAuth = /(401|403|unauthorized|invalid token|token expired|authentication failed|could not authenticate)/i.test(text);
    const isRate = /(429|too many requests|rate limit)/i.test(text);
    return { message: text, statusCode: null, isAuthFailure: isAuth, isRateLimited: isRate };
  }
  const obj = ev as {
    message?: unknown;
    error?: unknown;
    statusCode?: unknown;
    status?: unknown;
    code?: unknown;
    reason?: unknown;
  };
  const errObj = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : null;
  const rawStatus = obj.statusCode ?? obj.status ?? errObj?.statusCode;
  const statusCode = typeof rawStatus === 'number' && Number.isFinite(rawStatus) ? rawStatus : null;
  const code = obj.code ?? errObj?.code;
  const rawMsg =
    (typeof obj.message === 'string' && obj.message) ||
    (errObj && typeof errObj.message === 'string' && errObj.message) ||
    (typeof obj.reason === 'string' && obj.reason) ||
    'WebSocket error';
  const prefix = [statusCode ? `HTTP ${statusCode}` : '', code !== undefined && code !== '' ? String(code) : '']
    .filter(Boolean)
    .join('/');
  const combined = redactWsSensitiveText(prefix ? `${prefix}: ${rawMsg}` : rawMsg);
  const numericCode = typeof code === 'number' ? code : Number(code);
  const isAuthFailure =
    statusCode === 401 ||
    statusCode === 403 ||
    numericCode === 1008 ||
    numericCode === 4001 ||
    numericCode === 4003 ||
    numericCode === -16 ||
    numericCode === -17 ||
    numericCode === -8 ||
    /(401|403|unauthorized|invalid token|token expired|authentication failed|could not authenticate)/i.test(combined);
  const isRateLimited =
    statusCode === 429 || /(429|too many requests|rate limit)/i.test(combined);
  return { message: combined, statusCode, isAuthFailure, isRateLimited };
}

function isFyersWsTokenExpired(token: string | null | undefined): boolean {
  if (!token || typeof token !== 'string') return true;
  const trimmed = token.trim();
  if (!trimmed) return true;
  const rawToken = trimmed.includes(':') ? trimmed.split(':').slice(1).join(':').trim() : trimmed;
  if (!rawToken) return true;
  const parts = rawToken.split('.');
  if (parts.length === 3) {
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '==='.slice((b64.length + 3) % 4);
      const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as { exp?: unknown };
      if (typeof parsed?.exp === 'number' && Number.isFinite(parsed.exp)) {
        return Date.now() >= parsed.exp * 1000 - 10_000;
      }
    } catch {
      // Malformed JWT payload does not crash token check
    }
  }
  return false;
}

export class CoinDcxWsStreamEngine {
  private readonly callbacks: CoinDcxWsCallbacks;
  private readonly wsCtor: WebSocketCtorLike | null;
  private readonly wsUrl: string;
  private readonly connectTimeoutMs: number;
  private readonly leases = new Map<string, CoinDcxWsLease>();
  private readonly pairToLease = new Map<string, CoinDcxWsLease>();
  private readonly depthBooks = new Map<
    string,
    { bids: Map<number, number>; asks: Map<number, number> }
  >();
  private readonly lastInstrumentEventMs = new Map<string, number>();

  private ws: WsLike | null = null;
  private state: 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' = 'IDLE';
  private joinedChannels = new Set<string>();
  private sentInitialJoinsForSocket = false;
  private handshakeTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private lastError: string | null = null;
  private hadPreviousConnection = false;
  private stopped = false;

  private ticksReceived = 0;
  private readonly tickRateMeter = new RollingTickRateMeter();
  private candlesReceived = 0;
  private depthUpdatesReceived = 0;
  private reconnectCount = 0;
  private emaLatencyMs = 0;
  private lastPingSentMs = 0;
  private lastMessageAtMs = 0;

  constructor(options: {
    callbacks: CoinDcxWsCallbacks;
    webSocketCtor?: WebSocketCtorLike | null;
    wsUrl?: string;
    connectTimeoutMs?: number;
  }) {
    this.callbacks = options.callbacks;
    this.wsCtor =
      options.webSocketCtor !== undefined
        ? options.webSocketCtor
        : typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function'
          ? ((globalThis as unknown as { WebSocket: WebSocketCtorLike }).WebSocket)
          : null;
    this.wsUrl = options.wsUrl ?? 'wss://stream.coindcx.com/socket.io/?EIO=3&transport=websocket';
    this.connectTimeoutMs = Math.max(1_000, options.connectTimeoutMs ?? DEFAULT_MULTI_BROKER_CONNECT_TIMEOUT_MS);
  }

  public isInstrumentFresh(instrumentId: string, maxAgeMs = 8_000): boolean {
    const ts = this.lastInstrumentEventMs.get(instrumentId.toUpperCase()) ?? 0;
    return ts > 0 && Date.now() - ts <= maxAgeMs;
  }

  public syncLeases(activeLeases: readonly CoinDcxWsLease[]): void {
    if (this.stopped || !this.wsCtor) return;
    this.leases.clear();
    this.pairToLease.clear();
    const activeInsts = new Set<string>();
    const desiredChannels = new Set<string>();

    for (const lease of activeLeases) {
      const upperId = lease.instrumentId.toUpperCase();
      activeInsts.add(upperId);
      this.leases.set(`${upperId}::${lease.timeframe}`, lease);
      const pair = lease.providerPair;
      const scope = lease.productType === 'FUTURES' ? 'F' : 'S';
      // Index both providerPair ('B-BTC_USDT') and stripped symbol ('BTCUSDT') scoped by Spot vs Futures
      this.pairToLease.set(`${scope}:${pair.toUpperCase()}`, lease);
      this.pairToLease.set(`${scope}:${lease.symbol.toUpperCase()}`, lease);
      const suffix = lease.productType === 'FUTURES' ? '-futures' : '';

      const wsTf = COINDCX_WS_TF_MAP[lease.timeframe];
      if (wsTf) {
        desiredChannels.add(`${pair}_${wsTf}${suffix}`);
      }
      if (lease.includeTrades) {
        // CoinDCX Futures emits `new-trade` on `<pair>@trades-futures`, whereas Spot emits on `<pair>`
        desiredChannels.add(
          lease.productType === 'FUTURES' ? `${pair}@trades-futures` : `${pair}`,
        );
      }
      if (lease.includeOrderBook) {
        desiredChannels.add(`${pair}@orderbook@20${suffix}`);
      }
    }

    for (const id of this.lastInstrumentEventMs.keys()) {
      if (!activeInsts.has(id)) {
        this.lastInstrumentEventMs.delete(id);
        this.depthBooks.delete(id);
      }
    }

    if (desiredChannels.size === 0) {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.closeSocket();
      this.joinedChannels.clear();
      this.depthBooks.clear();
      this.state = 'IDLE';
      return;
    }

    if (!this.ws && this.state !== 'CONNECTING' && this.state !== 'RECONNECTING') {
      this.joinedChannels = desiredChannels;
      this.connect();
      return;
    }

    if (this.state === 'CONNECTED' && this.ws?.send) {
      for (const ch of desiredChannels) {
        if (!this.joinedChannels.has(ch)) {
          this.sendJoin(ch);
        }
      }
      for (const oldCh of this.joinedChannels) {
        if (!desiredChannels.has(oldCh)) {
          this.sendLeave(oldCh);
        }
      }
    }
    this.joinedChannels = desiredChannels;
  }

  public forceReconnect(): void {
    if (this.stopped || this.joinedChannels.size === 0) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeSocket();
    this.reconnectAttempts = 0;
    this.connect();
  }

  public stop(): void {
    this.stopped = true;
    this.closeSocket();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.leases.clear();
    this.pairToLease.clear();
    this.depthBooks.clear();
    this.joinedChannels.clear();
    this.lastInstrumentEventMs.clear();
    this.state = 'IDLE';
  }

  public getTelemetry(): MultiBrokerWsTelemetry['coindcx'] {
    return {
      enabled: this.wsCtor !== null && !this.stopped,
      state: this.state,
      activeChannels: this.joinedChannels.size,
      ticksReceived: this.ticksReceived,
      ticksPerSec: this.tickRateMeter.getRatePerSec(),
      candlesReceived: this.candlesReceived,
      depthUpdatesReceived: this.depthUpdatesReceived,
      reconnectCount: this.reconnectCount,
      avgLatencyMs: Math.round(this.emaLatencyMs),
      lastMessageAtMs: this.lastMessageAtMs,
    };
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private connect(): void {
    if (this.stopped || !this.wsCtor || this.joinedChannels.size === 0) return;
    this.clearHandshakeTimer();
    this.state = this.hadPreviousConnection ? 'RECONNECTING' : 'CONNECTING';
    let ws: WsLike;
    try {
      ws = new this.wsCtor(this.wsUrl);
    } catch (err) {
      this.lastError = sanitizeWsErrorDetail(err).message;
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.sentInitialJoinsForSocket = false;
    const isEio4 = this.wsUrl.includes('EIO=4');
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (this.ws !== ws || this.stopped || this.joinedChannels.size === 0) return;
      this.lastError = `CoinDCX WS connect handshake timed out after ${this.connectTimeoutMs}ms`;
      console.warn(`[CoinDcxWs] ${this.lastError}`);
      this.closeSocket();
      this.scheduleReconnect();
    }, this.connectTimeoutMs);
    if (typeof (this.handshakeTimer as { unref?: () => void }).unref === 'function') {
      (this.handshakeTimer as { unref: () => void }).unref();
    }

    ws.onopen = () => {
      if (this.ws !== ws || this.stopped) return;
      this.clearHandshakeTimer();
      const wasReconnect = this.hadPreviousConnection;
      this.hadPreviousConnection = true;
      this.state = 'CONNECTED';
      this.reconnectAttempts = 0;
      this.lastError = null;
      this.lastMessageAtMs = Date.now();
      // On Socket.IO EIO=3 (default CoinDCX endpoint), server auto-joins default namespace;
      // sending join immediately eliminates 1 RTT wait and avoids duplicate joins when `40` arrives.
      if (!isEio4) {
        for (const ch of this.joinedChannels) {
          this.sendJoin(ch);
        }
        this.sentInitialJoinsForSocket = true;
      }
      this.startPingLoop();
      if (wasReconnect) {
        this.callbacks.onReconnectGapHeal?.();
      }
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws || this.stopped) return;
      const now = Date.now();
      this.lastMessageAtMs = now;
      this.handleFrame(typeof ev?.data === 'string' ? ev.data : String(ev?.data ?? ''), now);
    };

    ws.onerror = (ev) => {
      if (this.ws !== ws || this.stopped) return;
      const detail = sanitizeWsErrorDetail(ev);
      this.lastError = detail.message;
      console.warn(`[CoinDcxWs] WebSocket error: ${detail.message}`);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.clearHandshakeTimer();
      this.closeSocket();
      if (this.stopped || this.joinedChannels.size === 0) {
        this.state = 'IDLE';
        return;
      }
      this.scheduleReconnect();
    };
  }

  private sendJoin(channelName: string): void {
    try {
      this.ws?.send?.(`42${JSON.stringify(['join', { channelName }])}`);
    } catch {
      // Non-fatal
    }
  }

  private sendLeave(channelName: string): void {
    try {
      this.ws?.send?.(`42${JSON.stringify(['leave', { channelName }])}`);
    } catch {
      // Non-fatal
    }
  }

  private startPingLoop(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.state === 'CONNECTED' && this.lastMessageAtMs > 0 && Date.now() - this.lastMessageAtMs > 45_000) {
        this.closeSocket();
        this.scheduleReconnect();
        return;
      }
      try {
        this.lastPingSentMs = Date.now();
        this.ws?.send?.('2'); // Socket.IO EIO3 ping
      } catch {
        // Ignore
      }
    }, 20_000);
    if (typeof (this.pingTimer as { unref?: () => void }).unref === 'function') {
      (this.pingTimer as { unref: () => void }).unref();
    }
  }

  private closeSocket(): void {
    this.clearHandshakeTimer();
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      ws.close();
    } catch {
      // Ignore
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.joinedChannels.size === 0) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.state = 'RECONNECTING';
    this.reconnectAttempts += 1;
    this.reconnectCount += 1;
    const delayMs = Math.min(15_000, 1_000 * Math.pow(2, Math.min(4, this.reconnectAttempts - 1)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped && this.joinedChannels.size > 0) {
        this.connect();
      }
    }, delayMs);
    if (typeof (this.reconnectTimer as { unref?: () => void }).unref === 'function') {
      (this.reconnectTimer as { unref: () => void }).unref();
    }
  }

  private recordLatency(sampleMs: number): void {
    if (!Number.isFinite(sampleMs) || sampleMs < 0 || sampleMs > 60_000) return;
    this.emaLatencyMs = this.emaLatencyMs === 0 ? sampleMs : this.emaLatencyMs * 0.85 + sampleMs * 0.15;
  }

  private resolveLease(rawPair: string, preferFutures: boolean): CoinDcxWsLease | undefined {
    if (!rawPair) return undefined;
    const p = rawPair.toUpperCase();
    return (
      (preferFutures ? this.pairToLease.get(`F:${p}`) : undefined) ??
      this.pairToLease.get(`S:${p}`) ??
      this.pairToLease.get(`F:${p}`)
    );
  }

  private applyDepthObjSide(target: Map<number, number>, rawMap: Record<string, string> | undefined): void {
    if (!rawMap || typeof rawMap !== 'object') return;
    for (const pStr in rawMap) {
      if (!Object.prototype.hasOwnProperty.call(rawMap, pStr)) continue;
      const p = Number(pStr);
      const q = Number(rawMap[pStr]);
      if (!Number.isFinite(p) || p <= 0) continue;
      if (!Number.isFinite(q) || q <= 0) {
        target.delete(p);
      } else {
        target.set(p, q);
      }
    }
  }

  private applyDepthArrSide(target: Map<number, number>, rawArr: Array<[string, string]> | undefined): void {
    if (!rawArr) return;
    for (let i = 0; i < rawArr.length; i += 1) {
      const tupleEntry = rawArr[i];
      if (!Array.isArray(tupleEntry) || tupleEntry.length < 2) continue;
      const p = Number(tupleEntry[0]);
      const q = Number(tupleEntry[1]);
      if (!Number.isFinite(p) || p <= 0) continue;
      if (!Number.isFinite(q) || q <= 0) {
        target.delete(p);
      } else {
        target.set(p, q);
      }
    }
  }

  private mapToOrderBookLevels(map: Map<number, number>, desc: boolean): OrderBookLevelDTO[] {
    const size = map.size;
    if (size === 0) return [];
    const keys = Array.from(map.keys());
    keys.sort(desc ? (a, b) => b - a : (a, b) => a - b);
    const lim = size > 50 ? 50 : size;
    const out: OrderBookLevelDTO[] = new Array(lim);
    let cum = 0;
    for (let i = 0; i < lim; i += 1) {
      const price = keys[i];
      const quantity = map.get(price) ?? 0;
      cum += quantity;
      out[i] = { price, quantity, total: cum };
    }
    return out;
  }

  private emitParsedCandle(
    item: Record<string, unknown>,
    data: Record<string, unknown>,
    body: Record<string, unknown>,
    channelHint: string,
    prHint: string,
    isNestedArray: boolean,
    nowMs: number,
  ): void {
    const rawItemPair = item.pair ?? item.symbol ?? item.s ?? data.s ?? data.pair ?? body.pair ?? '';
    const itemPair = typeof rawItemPair === 'string' ? rawItemPair : String(rawItemPair);
    const rawItemPr = item.pr ?? prHint;
    const itemPr = typeof rawItemPr === 'string' ? rawItemPr.toLowerCase() : String(rawItemPr).toLowerCase();
    const isFuturesCandle =
      channelHint.includes('-futures') ||
      itemPr === 'f' ||
      itemPr === 'futures' ||
      isNestedArray;
    const lease = this.resolveLease(itemPair, isFuturesCandle);
    if (!lease) return;

    const provider = lease.productType === 'FUTURES' ? 'COINDCX_FUTURES' : 'COINDCX_SPOT';
    this.lastInstrumentEventMs.set(lease.instrumentId.toUpperCase(), nowMs);

    const openTimeMs = Number(item.open_time ?? item.t ?? item.time);
    const open = Number(item.open ?? item.o);
    const high = Number(item.high ?? item.h);
    const low = Number(item.low ?? item.l);
    const close = Number(item.close ?? item.c);
    const volume = Number(item.volume ?? item.v ?? 0);
    if (
      !Number.isFinite(openTimeMs) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close)
    ) {
      return;
    }
    const rawIvVal = item.duration ?? item.i ?? lease.timeframe;
    const rawIv = typeof rawIvVal === 'string' ? rawIvVal : String(rawIvVal);
    const canonicalTf = rawIv === '1d' ? '1D' : rawIv === '1w' ? '1W' : rawIv;
    const isClosed = Boolean(item.is_closed ?? item.x ?? false);
    const candle: StoredCandle = {
      instrumentId: lease.instrumentId,
      symbol: lease.symbol,
      provider,
      productType: lease.productType,
      timeframe: canonicalTf,
      openTimeMs: openTimeMs < 1e12 ? openTimeMs * 1000 : openTimeMs,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
      isComplete: isClosed,
      source: 'coindcx_ws',
      updatedAtMs: nowMs,
    };
    this.candlesReceived += 1;
    this.callbacks.onCandleUpdate(candle, isClosed);
  }

  private handleFrame(raw: string, nowMs: number): void {
    if (!raw) return;
    if (raw === '3') {
      if (this.lastPingSentMs > 0) {
        this.recordLatency(nowMs - this.lastPingSentMs);
        this.lastPingSentMs = 0;
      }
      return;
    }
    if (raw === '2') {
      try {
        this.ws?.send?.('3');
      } catch {
        // Ignore
      }
      return;
    }
    if (raw.charCodeAt(0) === 48 && raw.charCodeAt(1) === 123) {
      // Socket.IO open packet (`0{...}`):
      // - On EIO=3 (CoinDCX production), server auto-sends `40`; echoing `40` causes CLOSED_1005.
      // - On EIO=4, client must send `40` to connect default namespace.
      if (this.wsUrl.includes('EIO=4')) {
        try {
          this.ws?.send?.('40');
        } catch {
          // Ignore
        }
      }
      return;
    }
    if (raw === '40' || raw.startsWith('40{')) {
      if (!this.sentInitialJoinsForSocket) {
        for (const ch of this.joinedChannels) {
          this.sendJoin(ch);
        }
        this.sentInitialJoinsForSocket = true;
      }
      return;
    }
    if (raw.charCodeAt(0) !== 52 || raw.charCodeAt(1) !== 50) return; // fast check for '42'

    let tuple: unknown;
    try {
      tuple = JSON.parse(raw.slice(2));
    } catch {
      return;
    }
    if (!Array.isArray(tuple) || tuple.length < 2) return;
    const eventName = typeof tuple[0] === 'string' ? tuple[0] : String(tuple[0] ?? '');
    const rawBody = tuple[1];
    let body: Record<string, unknown>;
    if (typeof rawBody === 'string') {
      try {
        body = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        return;
      }
    } else {
      body = (rawBody ?? {}) as Record<string, unknown>;
    }

    let data: Record<string, unknown>;
    if (typeof body.data === 'string') {
      try {
        data = JSON.parse(body.data) as Record<string, unknown>;
      } catch {
        data = body;
      }
    } else if (body.data && typeof body.data === 'object') {
      data = body.data as Record<string, unknown>;
    } else {
      data = body;
    }

    const rawCh = body.channel ?? data.channel ?? body.channelName ?? '';
    const channelHint = (typeof rawCh === 'string' ? rawCh : String(rawCh)).toLowerCase();
    const rawPr = data.pr ?? data.pcode ?? '';
    const prHint = (typeof rawPr === 'string' ? rawPr : String(rawPr)).toLowerCase();

    if (eventName === 'candlestick') {
      // CoinDCX Futures wraps candlesticks inside `data.data: [...]`, Spot sends flat `{ t, o, h, l, c, v, i, s, x }`.
      const nestedArray = Array.isArray(data.data) ? (data.data as Array<Record<string, unknown>>) : null;
      if (nestedArray) {
        for (let i = 0; i < nestedArray.length; i += 1) {
          const item = nestedArray[i];
          if (item && typeof item === 'object') {
            this.emitParsedCandle(item, data, body, channelHint, prHint, true, nowMs);
          }
        }
      } else {
        this.emitParsedCandle(data, data, body, channelHint, prHint, false, nowMs);
      }
      return;
    }

    const rawPair = data.s ?? data.pair ?? body.pair ?? '';
    const pair = typeof rawPair === 'string' ? rawPair : String(rawPair);
    const isFuturesHint =
      channelHint.includes('-futures') || prHint === 'f' || prHint === 'futures';
    const lease = this.resolveLease(pair, isFuturesHint);
    if (!lease) return;

    const provider = lease.productType === 'FUTURES' ? 'COINDCX_FUTURES' : 'COINDCX_SPOT';
    const upperInstId = lease.instrumentId.toUpperCase();
    this.lastInstrumentEventMs.set(upperInstId, nowMs);

    if (eventName === 'new-trade') {
      const price = Number(data.p ?? data.price);
      const qty = Number(data.q ?? data.quantity);
      const rawTs = Number(data.T ?? data.timestamp);
      const hasExchTs = Number.isFinite(rawTs) && rawTs > 0;
      const tsMs = hasExchTs ? (rawTs < 1e12 ? rawTs * 1000 : rawTs) : nowMs;
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0) return;
      const isBuyerMaker = Boolean(data.m);
      const tick: TimeSalesTick = {
        tradeId: String(data.t ?? data.id ?? `${tsMs}`),
        instrumentId: lease.instrumentId,
        symbol: lease.symbol,
        provider,
        timestampMs: tsMs,
        price,
        qty,
        quoteValue: price * qty,
        side: isBuyerMaker ? 'SELL' : 'BUY',
        isBuyerMaker,
      };
      this.ticksReceived += 1;
      this.tickRateMeter.record(nowMs);
      if (hasExchTs) {
        this.recordLatency(nowMs - tsMs);
      }
      this.callbacks.onTradeUpdate(tick);
      return;
    }

    if (
      eventName === 'depth-update' ||
      eventName === 'depth-snapshot' ||
      eventName === 'depth-update-20' ||
      eventName === 'depth-update-10'
    ) {
      const rawBidsObj = data.bids as Record<string, string> | undefined;
      const rawAsksObj = data.asks as Record<string, string> | undefined;
      const rawBidsArr = Array.isArray(data.b) ? (data.b as Array<[string, string]>) : undefined;
      const rawAsksArr = Array.isArray(data.a) ? (data.a as Array<[string, string]>) : undefined;
      if (!rawBidsObj && !rawAsksObj && !rawBidsArr && !rawAsksArr) return;

      let localBook = this.depthBooks.get(upperInstId);
      if (!localBook) {
        localBook = { bids: new Map<number, number>(), asks: new Map<number, number>() };
        this.depthBooks.set(upperInstId, localBook);
      } else if (
        eventName === 'depth-snapshot' ||
        eventName === 'depth-update-20' ||
        eventName === 'depth-update-10'
      ) {
        // Reuse existing Map instances via clear() to eliminate 2 Map allocations per depth snapshot
        localBook.bids.clear();
        localBook.asks.clear();
      }
      this.applyDepthObjSide(localBook.bids, rawBidsObj);
      this.applyDepthObjSide(localBook.asks, rawAsksObj);
      this.applyDepthArrSide(localBook.bids, rawBidsArr);
      this.applyDepthArrSide(localBook.asks, rawAsksArr);

      // Bound local map size
      if (localBook.bids.size > 300) {
        const keys = Array.from(localBook.bids.keys()).sort((a, b) => b - a);
        for (let i = 150; i < keys.length; i += 1) localBook.bids.delete(keys[i]);
      }
      if (localBook.asks.size > 300) {
        const keys = Array.from(localBook.asks.keys()).sort((a, b) => a - b);
        for (let i = 150; i < keys.length; i += 1) localBook.asks.delete(keys[i]);
      }

      const bids = this.mapToOrderBookLevels(localBook.bids, true);
      const asks = this.mapToOrderBookLevels(localBook.asks, false);
      if (bids.length === 0 && asks.length === 0) return;

      const bestBid = bids.length > 0 ? bids[0].price : null;
      const bestAsk = asks.length > 0 ? asks[0].price : null;
      const spread = bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
      const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) * 0.5 : null;
      const spreadPct = spread !== null && midpoint && midpoint > 0 ? (spread / midpoint) * 100 : null;
      const seq = Number(data.vs ?? data.ts ?? nowMs);

      this.depthUpdatesReceived += 1;
      this.callbacks.onOrderBookUpdate({
        instrumentId: lease.instrumentId,
        symbol: lease.symbol,
        provider,
        productType: lease.productType,
        tickSize: 0.01,
        status: 'SYNCHRONIZED',
        statusReason: null,
        sequence: Number.isFinite(seq) ? seq : null,
        exchangeTimestampMs: nowMs,
        updatedAtMs: nowMs,
        requestedDepth: 50,
        supportedMaxDepth: 500,
        aggregationStep: 0,
        rawBidCount: bids.length,
        rawAskCount: asks.length,
        bestBid,
        bestAsk,
        spread,
        spreadPct,
        midpoint,
        totalBidQty: bids.length > 0 ? bids[bids.length - 1].total : 0,
        totalAskQty: asks.length > 0 ? asks[asks.length - 1].total : 0,
        bids,
        asks,
        metrics: {
          snapshotCount: 1,
          updateCount: this.depthUpdatesReceived,
          gapResyncCount: 0,
          staleEventsCount: 0,
        },
      });
    }
  }
}

// ============================================================================
// FYERS Authenticated Live Quote/Trade WebSocket Stream Engine
// ============================================================================

export interface FyersWsLease {
  instrumentId: string;
  symbol: string;
  fyersSymbol: string;
  productType?: string;
  tickSize?: number;
}

export interface FyersWsCallbacks {
  onTradeTick: (tick: TimeSalesTick, bid?: number, ask?: number) => void;
  onOrderBookUpdate?: (snapshot: OrderBookSnapshotDTO) => void;
  onReconnectGapHeal?: () => void;
}

export class FyersWsStreamEngine {
  private readonly callbacks: FyersWsCallbacks;
  private readonly wsCtor: WebSocketCtorLike | null;
  private readonly getAuthToken?: () => string | null;
  private readonly wsBaseUrl: string;

  private readonly fyersSymToLease = new Map<string, FyersWsLease>();
  private readonly subscribedSymbols = new Set<string>();
  private readonly topicIdToFyersSymbol = new Map<number, string>();
  private readonly lastPriceByInst = new Map<string, number>();
  private readonly lastInstrumentEventMs = new Map<string, number>();
  private ws: WsLike | null = null;
  private activeToken: string | null = null;
  private rejectedAuthToken: string | null = null;
  private authPaused = false;
  private lastError: string | null = null;
  private state: 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' = 'IDLE';
  private readonly connectTimeoutMs: number;
  private handshakeTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private hadPreviousConnection = false;
  private stopped = false;

  private ticksReceived = 0;
  private readonly tickRateMeter = new RollingTickRateMeter();
  private reconnectCount = 0;
  private emaLatencyMs = 0;
  private lastPingSentMs = 0;
  private lastMessageAtMs = 0;

  constructor(options: {
    callbacks: FyersWsCallbacks;
    getAuthToken?: () => string | null;
    webSocketCtor?: WebSocketCtorLike | null;
    wsBaseUrl?: string;
    connectTimeoutMs?: number;
  }) {
    this.callbacks = options.callbacks;
    this.getAuthToken = options.getAuthToken;
    this.wsCtor =
      options.webSocketCtor !== undefined
        ? options.webSocketCtor
        : typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function'
          ? ((globalThis as unknown as { WebSocket: WebSocketCtorLike }).WebSocket)
          : null;
    this.wsBaseUrl = options.wsBaseUrl ?? 'wss://socket.fyers.in/hsm/v1-5/prod';
    this.connectTimeoutMs = Math.max(1_000, options.connectTimeoutMs ?? DEFAULT_MULTI_BROKER_CONNECT_TIMEOUT_MS);
  }

  public isInstrumentFresh(instrumentId: string, maxAgeMs = 8_000): boolean {
    const ts = this.lastInstrumentEventMs.get(instrumentId.toUpperCase()) ?? 0;
    return ts > 0 && Date.now() - ts <= maxAgeMs;
  }

  public syncLeases(activeLeases: readonly FyersWsLease[]): void {
    if (this.stopped || !this.wsCtor) return;
    const token = this.getAuthToken?.() ?? null;
    if (!token || isFyersWsTokenExpired(token)) {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.closeSocket();
      this.activeToken = null;
      this.fyersSymToLease.clear();
      this.topicIdToFyersSymbol.clear();
      this.lastPriceByInst.clear();
      this.state = 'IDLE';
      return;
    }

    if (this.authPaused && token !== this.rejectedAuthToken) {
      this.authPaused = false;
      this.rejectedAuthToken = null;
      this.lastError = null;
      this.reconnectAttempts = 0;
    }

    const prevSymbols = new Set(this.fyersSymToLease.keys());
    this.fyersSymToLease.clear();
    const activeInsts = new Set<string>();
    for (const lease of activeLeases) {
      this.fyersSymToLease.set(lease.fyersSymbol.toUpperCase(), lease);
      activeInsts.add(lease.instrumentId.toUpperCase());
    }
    // Prune topic_id mappings for removed symbols so stale topic IDs cannot leak or grow unbounded
    for (const [topicId, mappedSym] of this.topicIdToFyersSymbol.entries()) {
      if (!this.fyersSymToLease.has(mappedSym)) {
        this.topicIdToFyersSymbol.delete(topicId);
      }
    }
    for (const id of this.lastInstrumentEventMs.keys()) {
      if (!activeInsts.has(id)) this.lastInstrumentEventMs.delete(id);
    }
    for (const id of this.lastPriceByInst.keys()) {
      if (!activeInsts.has(id.toUpperCase())) this.lastPriceByInst.delete(id);
    }

    if (this.fyersSymToLease.size === 0) {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.closeSocket();
      this.activeToken = null;
      this.state = 'IDLE';
      return;
    }

    if (this.authPaused && token === this.rejectedAuthToken) {
      this.closeSocket();
      this.activeToken = null;
      this.state = 'IDLE';
      return;
    }

    // Reconnect immediately if TOTP/OAuth rotated the FYERS access token
    if (this.activeToken && this.activeToken !== token) {
      this.forceReconnect();
      return;
    }

    if (!this.ws && this.state !== 'CONNECTING' && this.state !== 'RECONNECTING') {
      this.connect(token);
      return;
    }

    if (this.state === 'CONNECTED' && this.ws?.send) {
      const removed = Array.from(prevSymbols).filter((s) => !this.fyersSymToLease.has(s));
      if (removed.length > 0) {
        for (const sym of removed) {
          this.subscribedSymbols.delete(sym);
        }
        try {
          this.ws.send(JSON.stringify({ T: 'UNSUB_L2', SLIST: removed, SUB_T: 1 }));
        } catch {
          // Non-fatal
        }
      }
      const added = Array.from(this.fyersSymToLease.keys()).filter(
        (s) => !this.subscribedSymbols.has(s),
      );
      if (added.length > 0) {
        this.sendSubscribe(added);
      }
    }
  }

  public forceReconnect(): void {
    if (this.stopped || this.fyersSymToLease.size === 0) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const token = this.getAuthToken?.();
    if (!token || isFyersWsTokenExpired(token)) {
      this.closeSocket();
      this.activeToken = null;
      this.state = 'IDLE';
      return;
    }
    if (this.authPaused && token === this.rejectedAuthToken) {
      this.closeSocket();
      this.activeToken = null;
      this.state = 'IDLE';
      return;
    }
    this.authPaused = false;
    this.rejectedAuthToken = null;
    this.closeSocket();
    this.reconnectAttempts = 0;
    this.connect(token);
  }

  public stop(): void {
    this.stopped = true;
    this.closeSocket();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.fyersSymToLease.clear();
    this.subscribedSymbols.clear();
    this.topicIdToFyersSymbol.clear();
    this.lastInstrumentEventMs.clear();
    this.lastPriceByInst.clear();
    this.activeToken = null;
    this.rejectedAuthToken = null;
    this.authPaused = false;
    this.lastError = null;
    this.state = 'IDLE';
  }

  public getTelemetry(): MultiBrokerWsTelemetry['fyers'] {
    const token = this.getAuthToken?.() ?? null;
    return {
      enabled:
        this.wsCtor !== null &&
        !this.stopped &&
        Boolean(token) &&
        !isFyersWsTokenExpired(token) &&
        !(this.authPaused && token === this.rejectedAuthToken),
      state: this.state,
      activeSymbols: this.fyersSymToLease.size,
      ticksReceived: this.ticksReceived,
      ticksPerSec: this.tickRateMeter.getRatePerSec(),
      reconnectCount: this.reconnectCount,
      avgLatencyMs: Math.round(this.emaLatencyMs),
      lastMessageAtMs: this.lastMessageAtMs,
    };
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private connect(token: string): void {
    if (
      this.stopped ||
      !this.wsCtor ||
      isFyersWsTokenExpired(token) ||
      (this.authPaused && token === this.rejectedAuthToken)
    ) {
      this.activeToken = null;
      this.state = 'IDLE';
      return;
    }
    this.clearHandshakeTimer();
    this.activeToken = token;
    this.state = this.hadPreviousConnection ? 'RECONNECTING' : 'CONNECTING';
    const sep = this.wsBaseUrl.includes('?') ? '&' : '?';
    const url = `${this.wsBaseUrl}${sep}access_token=${encodeURIComponent(token)}`;
    let ws: WsLike;
    try {
      ws = new this.wsCtor(url);
      // Force ArrayBuffer binary delivery on Node 22 / Electron 35 WebSocket (defaults to 'blob')
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      this.lastError = sanitizeWsErrorDetail(err).message;
      this.scheduleReconnect();
      return;
    }
    this.topicIdToFyersSymbol.clear();
    this.subscribedSymbols.clear();
    this.ws = ws;
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (this.ws !== ws || this.stopped || this.fyersSymToLease.size === 0) return;
      this.lastError = `FYERS WS connect handshake timed out after ${this.connectTimeoutMs}ms`;
      console.warn(`[FyersWs] ${this.lastError}`);
      this.closeSocket();
      this.scheduleReconnect();
    }, this.connectTimeoutMs);
    if (typeof (this.handshakeTimer as { unref?: () => void }).unref === 'function') {
      (this.handshakeTimer as { unref: () => void }).unref();
    }

    ws.onopen = () => {
      if (this.ws !== ws || this.stopped) return;
      this.clearHandshakeTimer();
      const wasReconnect = this.hadPreviousConnection;
      this.hadPreviousConnection = true;
      this.state = 'CONNECTED';
      this.reconnectAttempts = 0;
      this.authPaused = false;
      this.rejectedAuthToken = null;
      this.lastError = null;
      this.lastMessageAtMs = Date.now();
      this.sendSubscribe();
      this.startHeartbeat();
      if (wasReconnect) {
        this.callbacks.onReconnectGapHeal?.();
      }
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws || this.stopped) return;
      const now = Date.now();
      this.lastMessageAtMs = now;
      this.handleMessage(ev?.data, now);
    };

    ws.onerror = (ev) => {
      if (this.ws !== ws || this.stopped) return;
      const detail = sanitizeWsErrorDetail(ev);
      this.lastError = detail.message;
      console.warn(`[FyersWs] WebSocket error: ${detail.message}`);
      if (detail.isAuthFailure) {
        this.authPaused = true;
        this.rejectedAuthToken = token;
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.clearHandshakeTimer();
      const closeDetail = sanitizeWsErrorDetail(ev);
      if (closeDetail.isAuthFailure) {
        this.authPaused = true;
        this.rejectedAuthToken = token;
        this.lastError = closeDetail.message;
      }
      this.closeSocket();
      if (
        this.stopped ||
        this.fyersSymToLease.size === 0 ||
        (this.authPaused && (this.getAuthToken?.() ?? token) === this.rejectedAuthToken)
      ) {
        this.state = 'IDLE';
        return;
      }
      this.scheduleReconnect();
    };
  }

  private sendSubscribe(symbolsOverride?: readonly string[]): void {
    const symbols = symbolsOverride ? Array.from(symbolsOverride) : Array.from(this.fyersSymToLease.keys());
    if (symbols.length === 0) return;
    try {
      this.ws?.send?.(
        JSON.stringify({
          T: 'SUB_L2',
          SLIST: symbols,
          SUB_T: 1,
        }),
      );
      for (const s of symbols) {
        this.subscribedSymbols.add(s);
      }
    } catch {
      // Non-fatal
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
    }
    // Official FYERS DataSocket v3 requires raw text "ping" every 10s (not JSON {"T":"PING"})
    this.heartbeatTimer = setInterval(() => {
      if (this.stopped || this.state !== 'CONNECTED') return;
      const now = Date.now();
      if (this.lastMessageAtMs > 0 && now - this.lastMessageAtMs > 45_000) {
        this.closeSocket();
        this.scheduleReconnect();
        return;
      }
      try {
        this.lastPingSentMs = now;
        this.ws?.send?.('ping');
      } catch {
        // Non-fatal
      }
    }, 10_000);
    if (typeof (this.heartbeatTimer as { unref?: () => void }).unref === 'function') {
      (this.heartbeatTimer as { unref: () => void }).unref();
    }
  }

  private closeSocket(): void {
    this.clearHandshakeTimer();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.subscribedSymbols.clear();
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      ws.close();
    } catch {
      // Ignore
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.fyersSymToLease.size === 0) return;
    const token = this.getAuthToken?.();
    if (
      !token ||
      isFyersWsTokenExpired(token) ||
      (this.authPaused && token === this.rejectedAuthToken)
    ) {
      this.activeToken = null;
      this.state = 'IDLE';
      return;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.state = 'RECONNECTING';
    this.reconnectAttempts += 1;
    this.reconnectCount += 1;
    const delayMs = Math.min(15_000, 1_500 * Math.pow(2, Math.min(4, this.reconnectAttempts - 1)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      const freshToken = this.getAuthToken?.();
      if (
        !this.stopped &&
        freshToken &&
        !isFyersWsTokenExpired(freshToken) &&
        !(this.authPaused && freshToken === this.rejectedAuthToken) &&
        this.fyersSymToLease.size > 0
      ) {
        this.connect(freshToken);
      } else {
        // Avoid permanent RECONNECTING deadlock when token expired or leases cleared mid-backoff
        this.activeToken = null;
        this.state = 'IDLE';
      }
    }, delayMs);
    if (typeof (this.reconnectTimer as { unref?: () => void }).unref === 'function') {
      (this.reconnectTimer as { unref: () => void }).unref();
    }
  }

  private recordLatency(sampleMs: number): void {
    if (!Number.isFinite(sampleMs) || sampleMs < 0 || sampleMs > 60_000) return;
    this.emaLatencyMs = this.emaLatencyMs === 0 ? sampleMs : this.emaLatencyMs * 0.85 + sampleMs * 0.15;
  }

  private handleMessage(rawData: unknown, nowMs: number): void {
    // Handle Blob binary frames if runtime/mock ignores binaryType='arraybuffer'
    if (
      rawData &&
      typeof rawData === 'object' &&
      typeof (rawData as { arrayBuffer?: unknown }).arrayBuffer === 'function'
    ) {
      void (rawData as Blob)
        .arrayBuffer()
        .then((buf) => {
          if (!this.stopped) this.handleMessage(buf, Date.now());
        })
        .catch(() => {});
      return;
    }
    let textPayload: string | null = null;
    if (typeof rawData === 'string') {
      const trimmed = rawData.trim();
      if (trimmed === 'pong' || trimmed === 'PONG') {
        if (this.lastPingSentMs > 0) {
          this.recordLatency(nowMs - this.lastPingSentMs);
          this.lastPingSentMs = 0;
        }
        return;
      }
      textPayload = trimmed;
    } else if (rawData instanceof ArrayBuffer) {
      const view = new Uint8Array(rawData);
      if (view.byteLength > 0 && view[0] === 0x7b) {
        textPayload = new TextDecoder('utf-8').decode(view);
      } else {
        this.handleBinaryHsmFrame(view, nowMs);
        return;
      }
    } else if (ArrayBuffer.isView(rawData)) {
      const view = new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength);
      if (view.byteLength > 0 && view[0] === 0x7b) {
        textPayload = new TextDecoder('utf-8').decode(view);
      } else {
        this.handleBinaryHsmFrame(view, nowMs);
        return;
      }
    }
    if (!textPayload || !textPayload.startsWith('{')) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(textPayload) as Record<string, unknown>;
    } catch {
      return;
    }
    // Register explicit topicId -> fyersSymbol mappings when FYERS HSM acks subscriptions
    if (typeof msg.topic_id === 'number' && typeof (msg.symbol ?? msg.n) === 'string') {
      this.topicIdToFyersSymbol.set(msg.topic_id, String(msg.symbol ?? msg.n).toUpperCase());
    }
    // Pause rapid reconnects if FYERS WebSocket pushes an authentication rejection frame
    if (msg.s === 'error' || msg.type === 'error' || msg.code === -16 || msg.code === -17 || msg.code === -8 || msg.code === 401 || msg.code === 403) {
      const errDetail = sanitizeWsErrorDetail(msg);
      this.lastError = errDetail.message;
      if (errDetail.isAuthFailure) {
        this.authPaused = true;
        this.rejectedAuthToken = this.activeToken;
        this.closeSocket();
        this.state = 'IDLE';
      }
      return;
    }
    const sym = String(msg.symbol ?? msg.n ?? '').toUpperCase();
    const lease = this.fyersSymToLease.get(sym);
    if (!lease) return;

    const ltp = Number(msg.ltp ?? msg.lp);
    const ltq = Number(msg.last_traded_qty ?? msg.last_traded_quantity ?? msg.ltq ?? 1);
    const bid = Number(msg.bid_price ?? msg.bp ?? 0);
    const ask = Number(msg.ask_price ?? msg.ap ?? 0);
    const rawTs = Number(msg.last_traded_time ?? msg.exch_feed_time);
    const hasExchTs = Number.isFinite(rawTs) && rawTs > 0;

    const tsMs = hasExchTs ? (rawTs < 1e12 ? rawTs * 1000 : rawTs) : nowMs;
    if (hasExchTs) {
      this.recordLatency(nowMs - tsMs);
    }

    // Emit FYERS 5-level `dp` shallow market depth whenever present on Data Socket frames
    const dpSource = (msg.dp && typeof msg.dp === 'object' ? (msg.dp as Record<string, unknown>) : msg);
    const rawBids = Array.isArray(dpSource.bids)
      ? dpSource.bids
      : Array.isArray(dpSource.bid)
        ? dpSource.bid
        : null;
    const rawAsks = Array.isArray(dpSource.asks)
      ? dpSource.asks
      : Array.isArray(dpSource.ask)
        ? dpSource.ask
        : null;
    if (this.callbacks.onOrderBookUpdate && (rawBids || rawAsks)) {
      this.emitShallowDepthUpdate(lease, rawBids ?? [], rawAsks ?? [], tsMs, nowMs);
    }

    if (Number.isFinite(ltp) && ltp > 0) {
      this.emitNormalizedTick(lease, ltp, ltq, bid, ask, tsMs, nowMs);
    }
  }

  private emitShallowDepthUpdate(
    lease: FyersWsLease,
    rawBids: readonly unknown[],
    rawAsks: readonly unknown[],
    tsMs: number,
    nowMs: number,
  ): void {
    const tickSize =
      typeof lease.tickSize === 'number' && Number.isFinite(lease.tickSize) && lease.tickSize > 0
        ? lease.tickSize
        : 0.05;
    const parseSide = (items: readonly unknown[], desc: boolean): { levels: OrderBookLevelDTO[]; total: number; edgeIdx: number } => {
      const byIdx = new Map<number, { qty: number; ord?: number }>();
      for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue;
        const lv = raw as Record<string, unknown>;
        const price = Number(lv.price ?? lv.p);
        const qty = Number(lv.volume ?? lv.qty ?? lv.v);
        if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0) continue;
        const pIdx = Math.round(price / tickSize);
        if (!Number.isSafeInteger(pIdx) || pIdx <= 0) continue;
        const ordRaw = Number(lv.ord ?? lv.nord);
        const ord = Number.isFinite(ordRaw) && ordRaw >= 0 ? Math.trunc(ordRaw) : undefined;
        byIdx.set(pIdx, ord !== undefined ? { qty, ord } : { qty });
      }
      const sorted = Array.from(byIdx.entries())
        .sort((a, b) => (desc ? b[0] - a[0] : a[0] - b[0]))
        .slice(0, 5);
      const factor = tickSize >= 1 ? 1 : Math.pow(10, Math.min(8, Math.ceil(-Math.log10(tickSize)) + 2));
      let cum = 0;
      const levels: OrderBookLevelDTO[] = sorted.map(([pIdx, entry]) => {
        cum += entry.qty;
        const cleanPx = Math.round(pIdx * tickSize * factor) / factor;
        return entry.ord !== undefined
          ? { price: cleanPx, quantity: entry.qty, total: cum, orderCount: entry.ord }
          : { price: cleanPx, quantity: entry.qty, total: cum };
      });
      const edgeIdx = sorted.length > 0 ? sorted[sorted.length - 1][0] : 0;
      return { levels, total: cum, edgeIdx };
    };

    const bidRes = parseSide(rawBids, true);
    const askRes = parseSide(rawAsks, false);
    if (bidRes.levels.length === 0 && askRes.levels.length === 0) return;

    const bestBid = bidRes.levels[0]?.price ?? null;
    const bestAsk = askRes.levels[0]?.price ?? null;
    const spread = bestBid !== null && bestAsk !== null ? Math.max(0, bestAsk - bestBid) : null;
    const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) * 0.5 : null;
    const spreadPct = spread !== null && midpoint && midpoint > 0 ? (spread / midpoint) * 100 : null;

    this.callbacks.onOrderBookUpdate?.({
      instrumentId: lease.instrumentId,
      symbol: lease.symbol,
      provider: 'FYERS',
      productType: lease.productType ?? 'STOCK',
      tickSize,
      status: 'SYNCHRONIZED',
      statusReason: null,
      sequence: null,
      exchangeTimestampMs: tsMs,
      updatedAtMs: nowMs,
      requestedDepth: 5,
      supportedMaxDepth: 5,
      aggregationStep: 0,
      rawBidCount: bidRes.levels.length,
      rawAskCount: askRes.levels.length,
      bestBid,
      bestAsk,
      spread,
      spreadPct,
      midpoint,
      totalBidQty: bidRes.total,
      totalAskQty: askRes.total,
      bids: bidRes.levels,
      asks: askRes.levels,
      depthCapability: 'SHALLOW_5',
      windowMinBidIdx: bidRes.edgeIdx,
      windowMaxAskIdx: askRes.edgeIdx,
      metrics: {
        snapshotCount: 1,
        updateCount: 1,
        gapResyncCount: 0,
        staleEventsCount: 0,
      },
    });
  }

  /**
   * Safely decodes verified FYERS DataSocket HSM binary snapshot frames (`respType === 6`, `dataType === 83`)
   * ONLY when `topicId` is explicitly mapped to a subscribed symbol (never modulo-routes across symbols).
   */
  private handleBinaryHsmFrame(bytes: Uint8Array, nowMs: number): void {
    if (bytes.byteLength < 12) return;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const respType = dv.getUint8(2);
    if (respType !== 6 || bytes.byteLength < 24) return;
    const scripCount = dv.getUint16(3, false);
    if (scripCount === 0 || scripCount > 50) return;
    let offset = 5;
    for (let i = 0; i < scripCount && offset + 4 <= bytes.byteLength; i += 1) {
      const dataType = dv.getUint8(offset);
      offset += 1;
      // Only decode full scrip snapshots ('S' = 83); variable-length delta frames ('U' = 85) use 5-byte field tuples
      if (dataType !== 83) break;
      const topicId = dv.getUint16(offset, false);
      offset += 2;
      const fieldCount = dv.getUint8(offset);
      offset += 1;
      if (fieldCount === 0 || offset + fieldCount * 4 > bytes.byteLength) break;
      const ltpRaw = dv.getInt32(offset, false);
      const ltqRaw = fieldCount >= 2 ? dv.getInt32(offset + 4, false) : 1;
      const bidRaw = fieldCount >= 4 ? dv.getInt32(offset + 12, false) : 0;
      const askRaw = fieldCount >= 5 ? dv.getInt32(offset + 16, false) : 0;
      offset += fieldCount * 4;
      const mappedSym = this.topicIdToFyersSymbol.get(topicId);
      if (!mappedSym) continue;
      const lease = this.fyersSymToLease.get(mappedSym);
      if (!lease || ltpRaw <= 0) continue;
      const ltp = ltpRaw / 100;
      const bid = bidRaw > 0 ? bidRaw / 100 : 0;
      const ask = askRaw > 0 ? askRaw / 100 : 0;
      this.emitNormalizedTick(lease, ltp, Math.max(1, ltqRaw), bid, ask, nowMs, nowMs);
    }
  }

  private emitNormalizedTick(
    lease: FyersWsLease,
    ltp: number,
    ltq: number,
    bid: number,
    ask: number,
    tsMs: number,
    nowMs: number,
  ): void {
    const prevLtp = this.lastPriceByInst.get(lease.instrumentId) ?? ltp;
    this.lastPriceByInst.set(lease.instrumentId, ltp);
    this.lastInstrumentEventMs.set(lease.instrumentId.toUpperCase(), nowMs);

    let side: 'BUY' | 'SELL' = 'BUY';
    if (ask > 0 && ltp >= ask) side = 'BUY';
    else if (bid > 0 && ltp <= bid) side = 'SELL';
    else if (ltp < prevLtp) side = 'SELL';

    const qty = Number.isFinite(ltq) && ltq > 0 ? ltq : 1;
    this.ticksReceived += 1;
    this.tickRateMeter.record(nowMs);
    this.callbacks.onTradeTick(
      {
        tradeId: `fyers:${tsMs}:${this.ticksReceived}`,
        instrumentId: lease.instrumentId,
        symbol: lease.symbol,
        provider: 'FYERS',
        timestampMs: tsMs,
        price: ltp,
        qty,
        quoteValue: ltp * qty,
        side,
      },
      bid > 0 ? bid : undefined,
      ask > 0 ? ask : undefined,
    );
  }
}
