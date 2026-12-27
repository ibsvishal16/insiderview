/**
 * Insider Pulse — Real-Time Institutional Orderflow, Whale, Sweep, Absorption & Liquidation Engine.
 *
 * Architecture & Data Honesty:
 * - Crypto (Binance Public Combined WS with 3-tier India/ISP-resilient mirror fallback):
 *   1. `wss://fstream.binance.com` — Futures `@aggTrade` + global `!forceOrder@arr` forced liquidations.
 *   2. `wss://data-stream.binance.vision` — Globally unblocked CloudFront CDN Spot `@aggTrade` fallback.
 *   3. `wss://stream.binance.com:9443` — Secondary Spot mirror.
 *   Automatic 5s handshake timeout ensures blocked ISPs fail over smoothly without hanging on CONNECTING.
 * - NSE / India (FYERS live quotes) & Forex / Metals / Oil (Swissquote / Dukascopy live quotes):
 *   Polled cleanly when Insider Pulse is active (even while Watchlist drawer is closed) and honestly
 *   tagged `FYERS_LIVE` / `FOREX_TICK_FLOW` (zero fake orderbooks, zero fake Forex USD notional).
 * - Deduplication & Math Accuracy:
 *   - Tracks `flowCountedUsd` per event so a Whale trade followed by a Sweep from the same burst window
 *     NEVER double-counts `buyFlowUsd` / `sellFlowUsd`.
 *   - Absorption requires tight high-low total range containment (`rangePct <= 0.04%`), rejecting whip-saws.
 *   - Rapid liquidation micro-fills on the same symbol+side within 1.5s coalesce into clean cascade rows.
 * - Lifecycle & Memory Safety:
 *   Zero idle overhead — connects ONLY when at least one UI subscriber is mounted, auto-stops after 3s
 *   grace window, fixed 250-event FIFO cap, pruned symbol maps, and 220ms UI notification batching.
 */

import { backendClient } from './backend-client';
import { useAppStore } from '../store/useAppStore';
import type { Instrument, InstrumentTickerSnapshot } from '../types/market';

export type InsiderPulseEventKind =
  | 'WHALE'
  | 'SWEEP'
  | 'ABSORPTION'
  | 'LIQUIDATION'
  | 'TICK_FLOW';

export type InsiderPulseMarket = 'CRYPTO' | 'FOREX' | 'NSE';
export type InsiderPulseSide = 'BUY' | 'SELL';

export interface InsiderPulseEvent {
  id: string;
  timestampMs: number;
  symbol: string;
  instrumentId?: string;
  market: InsiderPulseMarket;
  kind: InsiderPulseEventKind;
  side: InsiderPulseSide;
  price: number;
  quantity: number;
  notionalUsd: number;
  /** Non-duplicated incremental USD flow contributed to session buyFlowUsd/sellFlowUsd */
  flowCountedUsd?: number;
  /** Percentage move during the burst window (for sweeps, absorption, tick flow) */
  priceMovePct?: number;
  /** Number of consecutive price levels, trades, or coalesced liquidation fills */
  burstCount?: number;
  /** Intensity score normalized 1..100 for visual strength meter */
  intensity: number;
  /** Source authenticity badge */
  dataSource: 'BINANCE_FUTURES' | 'BINANCE_SPOT' | 'FYERS_LIVE' | 'FOREX_TICK_FLOW';
  summary: string;
}

export interface InsiderPulseHotSymbol {
  symbol: string;
  instrumentId?: string;
  market: InsiderPulseMarket;
  eventCount: number;
  buyUsd: number;
  sellUsd: number;
  netUsd: number;
  lastPrice: number;
  lastTimestampMs: number;
}

export interface InsiderPulseStats {
  totalEvents: number;
  buyFlowUsd: number;
  sellFlowUsd: number;
  longLiqUsd: number;
  shortLiqUsd: number;
  whaleCount: number;
  sweepCount: number;
  absorptionCount: number;
  liquidationCount: number;
  tickFlowCount: number;
  hotSymbols: InsiderPulseHotSymbol[];
}

export type InsiderPulseConnectionStatus = 'IDLE' | 'CONNECTING' | 'LIVE' | 'PAUSED' | 'RECONNECTING';

export interface InsiderPulseSnapshot {
  events: readonly InsiderPulseEvent[];
  stats: InsiderPulseStats;
  status: InsiderPulseConnectionStatus;
  feedLabel: string;
  paused: boolean;
  trackedCryptoCount: number;
}

export const DEFAULT_PULSE_CRYPTO_SYMBOLS: readonly string[] = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'XRPUSDT',
  'BNBUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'AVAXUSDT',
  'LINKUSDT',
  'SUIUSDT',
  'LTCUSDT',
  'NEARUSDT',
];

const DEFAULT_PULSE_FX_NSE_SYMBOLS: readonly string[] = [
  'XAUUSD',
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'USOIL',
  'XAGUSD',
  'NIFTY50',
  'BANKNIFTY',
];

interface WsEndpointTier {
  label: string;
  includeForceOrder: boolean;
  dataSource: 'BINANCE_FUTURES' | 'BINANCE_SPOT';
  productPrefix: 'BINANCE:FUTURES' | 'BINANCE:SPOT';
  buildUrl: (streams: string[]) => string;
}

const WS_ENDPOINT_TIERS: readonly WsEndpointTier[] = [
  {
    label: 'Futures + Liq',
    includeForceOrder: true,
    dataSource: 'BINANCE_FUTURES',
    productPrefix: 'BINANCE:FUTURES',
    buildUrl: (streams) => `wss://fstream.binance.com/stream?streams=${streams.join('/')}`,
  },
  {
    label: 'Spot CloudFront',
    includeForceOrder: false,
    dataSource: 'BINANCE_SPOT',
    productPrefix: 'BINANCE:SPOT',
    buildUrl: (streams) => `wss://data-stream.binance.vision/stream?streams=${streams.join('/')}`,
  },
  {
    label: 'Spot Mirror',
    includeForceOrder: false,
    dataSource: 'BINANCE_SPOT',
    productPrefix: 'BINANCE:SPOT',
    buildUrl: (streams) => `wss://stream.binance.com:9443/stream?streams=${streams.join('/')}`,
  },
];

const MAX_PULSE_EVENTS = 250;
const BURST_WINDOW_MS = 3_000;
const ABSORPTION_WINDOW_MS = 4_000;
const TICK_FLOW_WINDOW_MS = 12_000;
const LIQ_CASCADE_MERGE_MS = 1_500;
const NOTIFY_THROTTLE_MS = 220;
const IDLE_DISCONNECT_GRACE_MS = 3_000;
const COOLDOWN_PER_KEY_MS = 2_800;
const WS_CONNECT_TIMEOUT_MS = 5_000;
const QUOTE_POLL_INTERVAL_MS = 4_000;

interface SymbolTradeBucket {
  symbol: string;
  windowStartMs: number;
  firstPrice: number;
  lastPrice: number;
  minPrice: number;
  maxPrice: number;
  buyNotionalUsd: number;
  sellNotionalUsd: number;
  countedBuyUsd: number;
  countedSellUsd: number;
  buyQty: number;
  sellQty: number;
  tradeCount: number;
  distinctPrices: Set<number>;
  lastSeenMs: number;
}

interface QuoteVelocityEntry {
  symbol: string;
  instrumentId: string;
  market: InsiderPulseMarket;
  basePrice: number;
  lastPrice: number;
  baseVolume: number;
  lastVolume: number;
  windowStartMs: number;
  tickCount: number;
  lastSeenMs: number;
}

export function resolveCryptoWhaleThresholdUsd(symbol: string): number {
  const up = symbol.toUpperCase();
  if (up.startsWith('BTC')) return 150_000;
  if (up.startsWith('ETH')) return 100_000;
  if (up.startsWith('SOL') || up.startsWith('XRP') || up.startsWith('BNB') || up.startsWith('DOGE')) {
    return 50_000;
  }
  return 25_000;
}

export function resolveLiquidationThresholdUsd(symbol: string): number {
  const up = symbol.toUpperCase();
  if (up.startsWith('BTC')) return 40_000;
  if (up.startsWith('ETH')) return 25_000;
  return 10_000;
}

export function formatPulseNotional(usd: number, market: InsiderPulseMarket = 'CRYPTO'): string {
  if (!Number.isFinite(usd) || usd <= 0) return '—';
  const prefix = market === 'NSE' ? '₹' : '$';
  if (usd >= 1_000_000_000) return `${prefix}${(usd / 1_000_000_000).toFixed(2)}B`;
  if (usd >= 1_000_000) return `${prefix}${(usd / 1_000_000).toFixed(2)}M`;
  if (usd >= 1_000) return `${prefix}${(usd / 1_000).toFixed(usd >= 100_000 ? 0 : 1)}K`;
  return `${prefix}${usd.toFixed(0)}`;
}

export function computePulseIntensity(notionalUsd: number, thresholdUsd: number): number {
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) return 10;
  const ratio = notionalUsd / Math.max(1, thresholdUsd);
  const raw = 20 + Math.log2(Math.max(1, ratio)) * 22;
  return Math.max(15, Math.min(100, Math.round(raw)));
}

export function classifyInstrumentMarket(
  instrumentId?: string,
  symbol?: string,
  provider?: string,
): InsiderPulseMarket {
  const id = (instrumentId || '').toUpperCase();
  const sym = (symbol || '').toUpperCase();
  const prov = (provider || '').toUpperCase();
  if (
    id.startsWith('FYERS:') ||
    id.startsWith('NSE:') ||
    id.startsWith('BSE:') ||
    id.startsWith('MCX:') ||
    prov === 'FYERS' ||
    prov === 'NSE' ||
    sym === 'NIFTY50' ||
    sym === 'BANKNIFTY'
  ) {
    return 'NSE';
  }
  if (
    id.startsWith('EXNESS:') ||
    id.startsWith('SWISSQUOTE:') ||
    id.startsWith('DUKASCOPY:') ||
    prov.includes('EXNESS') ||
    prov.includes('SWISSQUOTE') ||
    prov.includes('DUKASCOPY') ||
    /^(EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY|XAU|XAG|USOIL|UKOIL)/.test(sym)
  ) {
    if (sym.endsWith('USDT')) return 'CRYPTO';
    return 'FOREX';
  }
  return 'CRYPTO';
}

export function computePulseStats(events: readonly InsiderPulseEvent[]): InsiderPulseStats {
  let buyFlowUsd = 0;
  let sellFlowUsd = 0;
  let longLiqUsd = 0;
  let shortLiqUsd = 0;
  let whaleCount = 0;
  let sweepCount = 0;
  let absorptionCount = 0;
  let liquidationCount = 0;
  let tickFlowCount = 0;

  const bySym = new Map<string, InsiderPulseHotSymbol>();

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev.kind === 'WHALE') whaleCount += 1;
    else if (ev.kind === 'SWEEP') sweepCount += 1;
    else if (ev.kind === 'ABSORPTION') absorptionCount += 1;
    else if (ev.kind === 'LIQUIDATION') liquidationCount += 1;
    else if (ev.kind === 'TICK_FLOW') tickFlowCount += 1;

    const rawVal = Number.isFinite(ev.notionalUsd) && ev.notionalUsd > 0 ? ev.notionalUsd : 0;
    const flowVal =
      typeof ev.flowCountedUsd === 'number' && Number.isFinite(ev.flowCountedUsd)
        ? Math.max(0, ev.flowCountedUsd)
        : rawVal;

    if (ev.kind === 'LIQUIDATION') {
      // Binance forceOrder: side === 'SELL' -> LONG position forcibly liquidated; 'BUY' -> SHORT liquidated
      if (ev.side === 'SELL') longLiqUsd += rawVal;
      else shortLiqUsd += rawVal;
    } else if (ev.kind !== 'TICK_FLOW') {
      if (ev.side === 'BUY') buyFlowUsd += flowVal;
      else sellFlowUsd += flowVal;
    }

    const symKey = ev.symbol.toUpperCase();
    let agg = bySym.get(symKey);
    if (!agg) {
      agg = {
        symbol: symKey,
        instrumentId: ev.instrumentId,
        market: ev.market,
        eventCount: 0,
        buyUsd: 0,
        sellUsd: 0,
        netUsd: 0,
        lastPrice: ev.price,
        lastTimestampMs: ev.timestampMs,
      };
      bySym.set(symKey, agg);
    }
    agg.eventCount += 1;
    if (ev.kind !== 'TICK_FLOW') {
      const symFlow = ev.kind === 'LIQUIDATION' ? rawVal : flowVal;
      if (ev.side === 'BUY') agg.buyUsd += symFlow;
      else agg.sellUsd += symFlow;
      agg.netUsd = agg.buyUsd - agg.sellUsd;
    } else {
      // For Forex/NSE tick velocity without USD notional, preserve directional bias sign via event count
      if (agg.buyUsd === 0 && agg.sellUsd === 0) {
        agg.netUsd += ev.side === 'BUY' ? 1 : -1;
      }
    }
    if (ev.timestampMs >= agg.lastTimestampMs) {
      agg.lastTimestampMs = ev.timestampMs;
      agg.lastPrice = ev.price;
      if (ev.instrumentId) agg.instrumentId = ev.instrumentId;
    }
  }

  const hotSymbols = Array.from(bySym.values())
    .sort((a, b) => {
      const volA = a.buyUsd + a.sellUsd;
      const volB = b.buyUsd + b.sellUsd;
      if (volA !== volB) return volB - volA;
      return b.eventCount - a.eventCount;
    })
    .slice(0, 6);

  return {
    totalEvents: events.length,
    buyFlowUsd,
    sellFlowUsd,
    longLiqUsd,
    shortLiqUsd,
    whaleCount,
    sweepCount,
    absorptionCount,
    liquidationCount,
    tickFlowCount,
    hotSymbols,
  };
}

export interface RawAggTradeInput {
  symbol: string;
  price: number;
  quantity: number;
  timestampMs: number;
  /** Binance `m` flag: true = buyer was maker (aggressive SELL); false = aggressive BUY */
  isBuyerMaker: boolean;
  /** Source feed tier (defaults to BINANCE_FUTURES) */
  dataSource?: 'BINANCE_FUTURES' | 'BINANCE_SPOT';
}

export interface RawForceOrderInput {
  symbol: string;
  /** Order side executed by liquidation engine: 'SELL' = Long liquidated, 'BUY' = Short liquidated */
  orderSide: 'BUY' | 'SELL';
  price: number;
  quantity: number;
  timestampMs: number;
}

class InsiderPulseEngine {
  private events: InsiderPulseEvent[] = [];
  private listeners = new Set<() => void>();
  private status: InsiderPulseConnectionStatus = 'IDLE';
  private activeTierIdx = 0;
  private paused = false;
  private ws: WebSocket | null = null;
  private connectTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private idleShutdownTimer: ReturnType<typeof setTimeout> | null = null;
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private quotePollTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt = 0;
  private eventSeq = 0;
  private storeUnsub: (() => void) | null = null;
  private onlineHandler: (() => void) | null = null;
  private visibilityHandler: (() => void) | null = null;

  private tradeBuckets = new Map<string, SymbolTradeBucket>();
  private quoteVelocity = new Map<string, QuoteVelocityEntry>();
  private lastEmitByKey = new Map<string, number>();
  private cachedSnapshot: InsiderPulseSnapshot | null = null;
  private trackedSymbols: string[] = [...DEFAULT_PULSE_CRYPTO_SYMBOLS];

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (this.idleShutdownTimer) {
      clearTimeout(this.idleShutdownTimer);
      this.idleShutdownTimer = null;
    }
    if (this.listeners.size === 1) {
      this.start();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.scheduleIdleStop();
      }
    };
  }

  public getSnapshot(): InsiderPulseSnapshot {
    if (!this.cachedSnapshot) {
      const tier = WS_ENDPOINT_TIERS[this.activeTierIdx] ?? WS_ENDPOINT_TIERS[0];
      this.cachedSnapshot = {
        events: this.events,
        stats: computePulseStats(this.events),
        status: this.paused ? 'PAUSED' : this.status,
        feedLabel: tier.label,
        paused: this.paused,
        trackedCryptoCount: this.trackedSymbols.length,
      };
    }
    return this.cachedSnapshot;
  }

  public setPaused(next: boolean): void {
    if (this.paused === next) return;
    this.paused = next;
    this.invalidateAndNotify(true);
  }

  public clearEvents(): void {
    this.events = [];
    this.tradeBuckets.clear();
    this.lastEmitByKey.clear();
    this.invalidateAndNotify(true);
  }

  public ingestCryptoAggTrade(input: RawAggTradeInput): InsiderPulseEvent | null {
    if (this.paused) return null;
    const { price, quantity, isBuyerMaker } = input;
    const timestampMs =
      Number.isFinite(input.timestampMs) && input.timestampMs > 0 ? input.timestampMs : Date.now();
    const symbol = input.symbol.trim().toUpperCase();
    if (!symbol || !Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
      return null;
    }

    const dataSource = input.dataSource ?? 'BINANCE_FUTURES';
    const instPrefix = dataSource === 'BINANCE_SPOT' ? 'BINANCE:SPOT' : 'BINANCE:FUTURES';
    const side: InsiderPulseSide = isBuyerMaker ? 'SELL' : 'BUY';
    const notionalUsd = price * quantity;
    const whaleThreshold = resolveCryptoWhaleThresholdUsd(symbol);

    // 1. Per-symbol rolling burst bucket (3–4s) for Sweeps & Absorption
    let bucket = this.tradeBuckets.get(symbol);
    if (!bucket || timestampMs - bucket.windowStartMs > ABSORPTION_WINDOW_MS) {
      bucket = {
        symbol,
        windowStartMs: timestampMs,
        firstPrice: price,
        lastPrice: price,
        minPrice: price,
        maxPrice: price,
        buyNotionalUsd: 0,
        sellNotionalUsd: 0,
        countedBuyUsd: 0,
        countedSellUsd: 0,
        buyQty: 0,
        sellQty: 0,
        tradeCount: 0,
        distinctPrices: new Set<number>(),
        lastSeenMs: timestampMs,
      };
      this.tradeBuckets.set(symbol, bucket);
      if (this.tradeBuckets.size > 100) {
        this.pruneStaleBuckets(timestampMs);
      }
    }

    bucket.lastPrice = price;
    bucket.lastSeenMs = timestampMs;
    if (price < bucket.minPrice) bucket.minPrice = price;
    if (price > bucket.maxPrice) bucket.maxPrice = price;
    bucket.tradeCount += 1;
    if (bucket.distinctPrices.size < 32) {
      bucket.distinctPrices.add(price);
    }
    if (side === 'BUY') {
      bucket.buyNotionalUsd += notionalUsd;
      bucket.buyQty += quantity;
    } else {
      bucket.sellNotionalUsd += notionalUsd;
      bucket.sellQty += quantity;
    }

    let emitted: InsiderPulseEvent | null = null;

    // 2. Single-trade institutional Whale Print
    if (notionalUsd >= whaleThreshold) {
      const cdKey = `WHALE:${symbol}:${side}`;
      if (this.canEmit(cdKey, timestampMs, 1_200)) {
        if (side === 'BUY') bucket.countedBuyUsd += notionalUsd;
        else bucket.countedSellUsd += notionalUsd;
        emitted = this.pushEvent({
          timestampMs,
          symbol,
          instrumentId: `${instPrefix}:${symbol}`,
          market: 'CRYPTO',
          kind: 'WHALE',
          side,
          price,
          quantity,
          notionalUsd,
          flowCountedUsd: notionalUsd,
          intensity: computePulseIntensity(notionalUsd, whaleThreshold),
          dataSource,
          summary: `${side === 'BUY' ? 'Aggressive Buy' : 'Aggressive Sell'} block (${formatPulseNotional(notionalUsd)})`,
        });
      }
    }

    // 3. Burst Sweep & Institutional Absorption over rolling window
    const dominantSide: InsiderPulseSide =
      bucket.buyNotionalUsd >= bucket.sellNotionalUsd ? 'BUY' : 'SELL';
    const dominantUsd =
      dominantSide === 'BUY' ? bucket.buyNotionalUsd : bucket.sellNotionalUsd;
    const alreadyCountedUsd =
      dominantSide === 'BUY' ? bucket.countedBuyUsd : bucket.countedSellUsd;
    const totalUsd = bucket.buyNotionalUsd + bucket.sellNotionalUsd;
    const dominanceRatio = totalUsd > 0 ? dominantUsd / totalUsd : 0;
    const movePct =
      bucket.firstPrice > 0 ? ((bucket.lastPrice - bucket.firstPrice) / bucket.firstPrice) * 100 : 0;
    const absMovePct = Math.abs(movePct);
    const rangePct =
      bucket.firstPrice > 0 ? ((bucket.maxPrice - bucket.minPrice) / bucket.firstPrice) * 100 : 0;
    const windowElapsedMs = timestampMs - bucket.windowStartMs;

    // 3a. Aggressive Sweep: directional imbalance eating >= 3 price ticks with clear displacement
    if (
      windowElapsedMs <= BURST_WINDOW_MS &&
      dominantUsd >= whaleThreshold * 1.15 &&
      dominanceRatio >= 0.75 &&
      bucket.distinctPrices.size >= 3 &&
      absMovePct >= 0.05 &&
      ((dominantSide === 'BUY' && movePct > 0) || (dominantSide === 'SELL' && movePct < 0))
    ) {
      const cdKey = `SWEEP:${symbol}:${dominantSide}`;
      if (this.canEmit(cdKey, timestampMs, COOLDOWN_PER_KEY_MS)) {
        const incrementalFlowUsd = Math.max(0, dominantUsd - alreadyCountedUsd);
        emitted = this.pushEvent({
          timestampMs,
          symbol,
          instrumentId: `${instPrefix}:${symbol}`,
          market: 'CRYPTO',
          kind: 'SWEEP',
          side: dominantSide,
          price: bucket.lastPrice,
          quantity: dominantSide === 'BUY' ? bucket.buyQty : bucket.sellQty,
          notionalUsd: dominantUsd,
          flowCountedUsd: incrementalFlowUsd,
          priceMovePct: Number(movePct.toFixed(3)),
          burstCount: bucket.distinctPrices.size,
          intensity: computePulseIntensity(dominantUsd, whaleThreshold),
          dataSource,
          summary: `${bucket.distinctPrices.size}-level ${dominantSide === 'BUY' ? 'upside' : 'downside'} sweep (${movePct >= 0 ? '+' : ''}${movePct.toFixed(2)}%)`,
        });
        this.tradeBuckets.delete(symbol);
      }
    }
    // 3b. Institutional Absorption: massive one-sided flow pinned inside a TIGHT high-low range (rejects whip-saws!)
    else if (
      windowElapsedMs >= 1_200 &&
      dominantUsd >= whaleThreshold * 1.6 &&
      dominanceRatio >= 0.72 &&
      absMovePct <= 0.025 &&
      rangePct <= 0.04
    ) {
      const absorberSide: InsiderPulseSide = dominantSide === 'SELL' ? 'BUY' : 'SELL';
      const cdKey = `ABSORPTION:${symbol}:${absorberSide}`;
      if (this.canEmit(cdKey, timestampMs, COOLDOWN_PER_KEY_MS * 1.5)) {
        const incrementalFlowUsd = Math.max(0, dominantUsd - alreadyCountedUsd);
        emitted = this.pushEvent({
          timestampMs,
          symbol,
          instrumentId: `${instPrefix}:${symbol}`,
          market: 'CRYPTO',
          kind: 'ABSORPTION',
          side: absorberSide,
          price: bucket.lastPrice,
          quantity: dominantSide === 'BUY' ? bucket.buyQty : bucket.sellQty,
          notionalUsd: dominantUsd,
          flowCountedUsd: incrementalFlowUsd,
          priceMovePct: Number(movePct.toFixed(3)),
          burstCount: bucket.tradeCount,
          intensity: computePulseIntensity(dominantUsd, whaleThreshold),
          dataSource,
          summary:
            absorberSide === 'BUY'
              ? `Bid wall absorbing ${formatPulseNotional(dominantUsd)} aggressive sells`
              : `Ask wall absorbing ${formatPulseNotional(dominantUsd)} aggressive buys`,
        });
        this.tradeBuckets.delete(symbol);
      }
    }

    return emitted;
  }

  public ingestCryptoLiquidation(input: RawForceOrderInput): InsiderPulseEvent | null {
    if (this.paused) return null;
    const symbol = input.symbol.trim().toUpperCase();
    const { price, quantity, orderSide } = input;
    const timestampMs =
      Number.isFinite(input.timestampMs) && input.timestampMs > 0 ? input.timestampMs : Date.now();
    if (!symbol || !Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
      return null;
    }
    const notionalUsd = price * quantity;
    const minLiq = resolveLiquidationThresholdUsd(symbol);
    if (notionalUsd < minLiq) return null;

    const isLongLiq = orderSide === 'SELL';

    // Coalesce rapid cascade sub-fills on the exact same symbol+side within 1.5s to prevent UI flood
    const existingIdx = this.events.findIndex(
      (ev) =>
        ev.kind === 'LIQUIDATION' &&
        ev.symbol === symbol &&
        ev.side === orderSide &&
        Math.abs(timestampMs - ev.timestampMs) <= LIQ_CASCADE_MERGE_MS,
    );
    if (existingIdx >= 0 && existingIdx < 12) {
      const prev = this.events[existingIdx];
      const nextNotional = prev.notionalUsd + notionalUsd;
      const nextQty = prev.quantity + quantity;
      const nextCount = (prev.burstCount ?? 1) + 1;
      const merged: InsiderPulseEvent = {
        ...prev,
        timestampMs: Math.max(prev.timestampMs, timestampMs),
        price,
        quantity: nextQty,
        notionalUsd: nextNotional,
        burstCount: nextCount,
        intensity: computePulseIntensity(nextNotional, minLiq),
        summary: isLongLiq
          ? `Long Liquidated (${formatPulseNotional(nextNotional)} · ×${nextCount} cascade)`
          : `Short Liquidated (${formatPulseNotional(nextNotional)} · ×${nextCount} cascade)`,
      };
      const nextList = this.events.slice();
      nextList.splice(existingIdx, 1);
      this.events = [merged, ...nextList];
      this.invalidateAndNotify(false);
      return merged;
    }

    return this.pushEvent({
      timestampMs,
      symbol,
      instrumentId: `BINANCE:FUTURES:${symbol}`,
      market: 'CRYPTO',
      kind: 'LIQUIDATION',
      side: orderSide,
      price,
      quantity,
      notionalUsd,
      burstCount: 1,
      intensity: computePulseIntensity(notionalUsd, minLiq),
      dataSource: 'BINANCE_FUTURES',
      summary: isLongLiq
        ? `Long Liquidated (${formatPulseNotional(notionalUsd)})`
        : `Short Liquidated (${formatPulseNotional(notionalUsd)})`,
    });
  }

  public ingestQuoteSnapshot(
    snap: InstrumentTickerSnapshot,
    inst?: Instrument | null,
  ): InsiderPulseEvent | null {
    if (this.paused) return null;
    const price = snap.lastPrice;
    if (!Number.isFinite(price) || price <= 0) return null;

    const rawSymFromId = (snap.instrumentId || '').split(':').pop() || '';
    const symbol = (inst?.symbol || rawSymFromId).trim().toUpperCase();
    const instrumentId = inst?.id || snap.instrumentId || symbol;
    const market = classifyInstrumentMarket(instrumentId, symbol, inst?.dataProvider);
    if (market === 'CRYPTO' || !symbol) return null;

    const nowMs = snap.updatedAtMs && Number.isFinite(snap.updatedAtMs) ? snap.updatedAtMs : Date.now();
    const vol = Number.isFinite(snap.volume) ? snap.volume : 0;
    const key = `${market}:${symbol}`;
    let entry = this.quoteVelocity.get(key);

    if (!entry || nowMs - entry.windowStartMs > TICK_FLOW_WINDOW_MS) {
      entry = {
        symbol,
        instrumentId,
        market,
        basePrice: price,
        lastPrice: price,
        baseVolume: vol,
        lastVolume: vol,
        windowStartMs: nowMs,
        tickCount: 1,
        lastSeenMs: nowMs,
      };
      this.quoteVelocity.set(key, entry);
      if (this.quoteVelocity.size > 150) {
        const oldestKey = this.quoteVelocity.keys().next().value;
        if (oldestKey !== undefined) this.quoteVelocity.delete(oldestKey);
      }
      return null;
    }

    if (price === entry.lastPrice && vol === entry.lastVolume) {
      return null;
    }

    entry.lastPrice = price;
    entry.lastVolume = vol;
    entry.tickCount += 1;
    entry.lastSeenMs = nowMs;

    const movePct = entry.basePrice > 0 ? ((price - entry.basePrice) / entry.basePrice) * 100 : 0;
    const absMovePct = Math.abs(movePct);
    const isCommodity = /^(XAU|XAG|USOIL|UKOIL)/.test(symbol);
    const minMovePct = market === 'NSE' ? 0.12 : isCommodity ? 0.08 : 0.04;

    if (absMovePct < minMovePct || entry.tickCount < 2) {
      return null;
    }

    const side: InsiderPulseSide = movePct >= 0 ? 'BUY' : 'SELL';
    const cdKey = `TICK_FLOW:${key}:${side}`;
    if (!this.canEmit(cdKey, nowMs, 6_000)) {
      return null;
    }

    const volDelta = Math.max(0, vol - entry.baseVolume);
    // Keep Forex notionalUsd strictly 0 (honest — OTC FX has no centralized USD trade volume)
    const honestNotional = market === 'NSE' && volDelta > 0 ? volDelta * price : 0;
    const ev = this.pushEvent({
      timestampMs: nowMs,
      symbol,
      instrumentId,
      market,
      kind: 'TICK_FLOW',
      side,
      price,
      quantity: volDelta,
      notionalUsd: honestNotional,
      flowCountedUsd: 0,
      priceMovePct: Number(movePct.toFixed(3)),
      burstCount: entry.tickCount,
      intensity: Math.max(25, Math.min(98, Math.round((absMovePct / minMovePct) * 42))),
      dataSource: market === 'NSE' ? 'FYERS_LIVE' : 'FOREX_TICK_FLOW',
      summary:
        market === 'NSE'
          ? `NSE live ${side === 'BUY' ? 'bullish' : 'bearish'} momentum burst (${movePct >= 0 ? '+' : ''}${movePct.toFixed(2)}%)`
          : `Rapid ${side === 'BUY' ? 'upward' : 'downward'} tick velocity (${movePct >= 0 ? '+' : ''}${movePct.toFixed(2)}%)`,
    });

    entry.basePrice = price;
    entry.baseVolume = vol;
    entry.windowStartMs = nowMs;
    entry.tickCount = 1;
    return ev;
  }

  private canEmit(key: string, nowMs: number, cooldownMs: number): boolean {
    const prev = this.lastEmitByKey.get(key) ?? 0;
    if (nowMs - prev < cooldownMs) return false;
    this.lastEmitByKey.set(key, nowMs);
    if (this.lastEmitByKey.size > 300) {
      const oldest = this.lastEmitByKey.keys().next().value;
      if (oldest !== undefined) this.lastEmitByKey.delete(oldest);
    }
    return true;
  }

  private pushEvent(payload: Omit<InsiderPulseEvent, 'id'>): InsiderPulseEvent {
    this.eventSeq += 1;
    const ev: InsiderPulseEvent = {
      ...payload,
      id: `pulse-${payload.timestampMs}-${this.eventSeq}`,
    };
    this.events = [ev, ...this.events.slice(0, MAX_PULSE_EVENTS - 1)];
    this.invalidateAndNotify(false);
    return ev;
  }

  private pruneStaleBuckets(nowMs: number): void {
    for (const [k, b] of this.tradeBuckets.entries()) {
      if (nowMs - b.lastSeenMs > 25_000) {
        this.tradeBuckets.delete(k);
      }
    }
  }

  private invalidateAndNotify(immediate: boolean): void {
    this.cachedSnapshot = null;
    if (immediate) {
      if (this.notifyTimer) {
        clearTimeout(this.notifyTimer);
        this.notifyTimer = null;
      }
      this.flushListeners();
      return;
    }
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.flushListeners();
    }, NOTIFY_THROTTLE_MS);
  }

  private flushListeners(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private resolveCryptoStreamSymbols(): string[] {
    const set = new Set<string>(DEFAULT_PULSE_CRYPTO_SYMBOLS);
    try {
      const st = useAppStore.getState();
      const activeSym = (st.selectedSymbol || '').trim().toUpperCase();
      if (activeSym.endsWith('USDT') && /^[A-Z0-9]{4,16}$/.test(activeSym)) {
        set.add(activeSym);
      }
    } catch {
      // ignore if store not ready
    }
    return Array.from(set).slice(0, 16);
  }

  private isTestEnvironment(): boolean {
    return (
      (typeof process !== 'undefined' && Boolean(process.env?.VITEST || process.env?.NODE_ENV === 'test')) ||
      (typeof import.meta !== 'undefined' &&
        Boolean(
          (import.meta as unknown as { env?: { VITEST?: unknown; MODE?: string } }).env?.VITEST ||
            (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'test',
        ))
    );
  }

  private start(): void {
    // 1. Observe live Forex / NSE ticker & active candle updates from the store
    if (!this.storeUnsub) {
      let prevSnaps = useAppStore.getState().tickerSnapshots;
      let prevLiveCandle = useAppStore.getState().latestLiveCandle;
      let cachedInstrumentsRef: readonly Instrument[] | null = null;
      let cachedInstById = new Map<string, Instrument>();
      let cachedInstBySym = new Map<string, Instrument>();

      const getInstrumentMaps = (list: readonly Instrument[]) => {
        if (list !== cachedInstrumentsRef) {
          cachedInstrumentsRef = list;
          cachedInstById = new Map<string, Instrument>();
          cachedInstBySym = new Map<string, Instrument>();
          for (let i = 0; i < list.length; i += 1) {
            const inst = list[i];
            cachedInstById.set(inst.id, inst);
            cachedInstBySym.set(inst.symbol.toUpperCase(), inst);
          }
        }
        return { instById: cachedInstById, instBySym: cachedInstBySym };
      };

      this.storeUnsub = useAppStore.subscribe((state) => {
        if (this.paused) {
          prevSnaps = state.tickerSnapshots;
          prevLiveCandle = state.latestLiveCandle;
          return;
        }
        if (state.tickerSnapshots !== prevSnaps) {
          const nextSnaps = state.tickerSnapshots;
          const { instById, instBySym } = getInstrumentMaps(state.instruments);
          for (const [key, snap] of Object.entries(nextSnaps)) {
            if (prevSnaps[key] === snap) continue;
            const tailSym = (snap.instrumentId || key).split(':').pop()?.toUpperCase() || '';
            const inst = instById.get(snap.instrumentId) ?? instBySym.get(tailSym) ?? null;
            this.ingestQuoteSnapshot(snap, inst);
          }
          prevSnaps = nextSnaps;
        }
        if (state.latestLiveCandle && state.latestLiveCandle !== prevLiveCandle) {
          const c = state.latestLiveCandle;
          prevLiveCandle = c;
          const { instById, instBySym } = getInstrumentMaps(state.instruments);
          const activeInst =
            instById.get(state.selectedInstrumentId) ??
            instBySym.get((c.symbol || '').toUpperCase()) ??
            null;
          this.ingestQuoteSnapshot(
            {
              instrumentId: c.instrumentId || activeInst?.id || c.symbol,
              lastPrice: c.close,
              changePercent: 0,
              volume: c.volume,
              isPartial: !c.isComplete,
              updatedAtMs: Date.now(),
            },
            activeInst,
          );
        }
      });
    }

    if (this.isTestEnvironment() || typeof WebSocket === 'undefined') {
      if (this.status !== 'LIVE') {
        this.status = 'LIVE';
        this.cachedSnapshot = null;
      }
      return;
    }

    // 2. Immediately reconnect when network connectivity or tab visibility returns
    if (typeof window !== 'undefined' && !this.onlineHandler) {
      this.onlineHandler = () => {
        if (this.listeners.size === 0 || this.ws) return;
        this.reconnectAttempt = 0;
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.connectBinanceWs();
      };
      window.addEventListener('online', this.onlineHandler);
    }
    if (typeof document !== 'undefined' && !this.visibilityHandler) {
      this.visibilityHandler = () => {
        if (document.hidden) return;
        this.pruneStaleBuckets(Date.now());
        if (this.listeners.size > 0 && !this.ws && !this.paused) {
          this.reconnectAttempt = 0;
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
          }
          this.connectBinanceWs();
        }
      };
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }

    // 3. Lightweight background Forex/NSE quote poller so FX/NSE stay live even when Watchlist drawer is closed
    if (!this.quotePollTimer && typeof backendClient.fetchLiveQuotes === 'function') {
      const pollFxNse = () => {
        if (this.paused || this.listeners.size === 0) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        void backendClient
          .fetchLiveQuotes([...DEFAULT_PULSE_FX_NSE_SYMBOLS])
          .then((quotes) => {
            if (!quotes || this.paused || this.listeners.size === 0) return;
            const instruments = useAppStore.getState().instruments;
            for (const q of Object.values(quotes)) {
              if (!q || !Number.isFinite(q.lastPrice) || q.lastPrice <= 0) continue;
              const inst =
                instruments.find((i) => i.id === q.instrumentId) ??
                instruments.find((i) => i.symbol.toUpperCase() === (q.symbol || '').toUpperCase()) ??
                null;
              this.ingestQuoteSnapshot(
                {
                  instrumentId: q.instrumentId || q.symbol,
                  lastPrice: q.lastPrice,
                  changeAbs: q.changeAbs,
                  changePercent: q.changePercent,
                  volume: q.volume,
                  isPartial: false,
                  updatedAtMs: q.updatedAtMs || Date.now(),
                },
                inst,
              );
            }
          })
          .catch(() => {
            // non-fatal when local backend is offline
          });
      };
      pollFxNse();
      this.quotePollTimer = setInterval(pollFxNse, QUOTE_POLL_INTERVAL_MS);
    }

    this.connectBinanceWs();
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeoutTimer) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
  }

  private connectBinanceWs(): void {
    if (this.ws || this.listeners.size === 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.status = 'RECONNECTING';
      this.scheduleReconnect();
      this.invalidateAndNotify(true);
      return;
    }

    const tier = WS_ENDPOINT_TIERS[this.activeTierIdx] ?? WS_ENDPOINT_TIERS[0];
    this.trackedSymbols = this.resolveCryptoStreamSymbols();
    const streams = [
      ...(tier.includeForceOrder ? ['!forceOrder@arr'] : []),
      ...this.trackedSymbols.map((s) => `${s.toLowerCase()}@aggTrade`),
    ];
    const url = tier.buildUrl(streams);
    this.status = this.reconnectAttempt > 0 ? 'RECONNECTING' : 'CONNECTING';
    this.invalidateAndNotify(true);

    let didOpen = false;
    try {
      const sock = new WebSocket(url);
      this.ws = sock;

      // Handshake timeout: fail over swiftly to CloudFront mirror if primary endpoint is ISP-blocked
      this.clearConnectTimeout();
      this.connectTimeoutTimer = setTimeout(() => {
        if (this.ws === sock && !didOpen) {
          try {
            sock.close();
          } catch {
            // ignore
          }
        }
      }, WS_CONNECT_TIMEOUT_MS);

      sock.onopen = () => {
        if (this.ws !== sock) return;
        didOpen = true;
        this.clearConnectTimeout();
        this.reconnectAttempt = 0;
        this.status = 'LIVE';
        this.invalidateAndNotify(true);
      };

      sock.onmessage = (evt) => {
        if (this.ws !== sock || this.paused) return;
        try {
          const parsed = JSON.parse(String(evt.data)) as {
            stream?: string;
            data?: Record<string, unknown>;
          };
          const payload = parsed?.data;
          if (!payload || typeof payload !== 'object') return;

          if (payload.e === 'aggTrade') {
            this.ingestCryptoAggTrade({
              symbol: String(payload.s ?? ''),
              price: Number(payload.p),
              quantity: Number(payload.q),
              timestampMs: Number(payload.T ?? payload.E ?? Date.now()),
              isBuyerMaker: Boolean(payload.m),
              dataSource: tier.dataSource,
            });
          } else if (payload.e === 'forceOrder' && payload.o && typeof payload.o === 'object') {
            const ord = payload.o as Record<string, unknown>;
            const sideRaw = String(ord.S ?? '').toUpperCase();
            if (sideRaw === 'BUY' || sideRaw === 'SELL') {
              const avgPx = Number(ord.ap);
              const limPx = Number(ord.p);
              const px = Number.isFinite(avgPx) && avgPx > 0 ? avgPx : limPx;
              const filledQty = Number(ord.z);
              const origQty = Number(ord.q);
              const qty = Number.isFinite(filledQty) && filledQty > 0 ? filledQty : origQty;
              this.ingestCryptoLiquidation({
                symbol: String(ord.s ?? ''),
                orderSide: sideRaw,
                price: px,
                quantity: qty,
                timestampMs: Number(ord.T ?? payload.E ?? Date.now()),
              });
            }
          }
        } catch {
          // ignore malformed WS frames
        }
      };

      sock.onerror = () => {
        if (this.ws !== sock) return;
        try {
          sock.close();
        } catch {
          // ignore
        }
      };

      sock.onclose = () => {
        if (this.ws !== sock) return;
        this.clearConnectTimeout();
        this.ws = null;
        if (this.listeners.size > 0) {
          // If this endpoint never managed to open, immediately rotate to next mirror tier (e.g. CloudFront)
          if (!didOpen) {
            this.activeTierIdx = (this.activeTierIdx + 1) % WS_ENDPOINT_TIERS.length;
          }
          this.status = 'RECONNECTING';
          this.scheduleReconnect(!didOpen);
          this.invalidateAndNotify(true);
        } else {
          this.status = 'IDLE';
        }
      };
    } catch {
      this.clearConnectTimeout();
      this.ws = null;
      this.activeTierIdx = (this.activeTierIdx + 1) % WS_ENDPOINT_TIERS.length;
      this.status = 'RECONNECTING';
      this.scheduleReconnect(true);
      this.invalidateAndNotify(true);
    }
  }

  private scheduleReconnect(fastFailover = false): void {
    if (this.reconnectTimer || this.listeners.size === 0) return;
    const delayMs = fastFailover && this.reconnectAttempt < WS_ENDPOINT_TIERS.length
      ? 400
      : Math.min(15_000, 1_500 * Math.pow(2, Math.max(0, this.reconnectAttempt - WS_ENDPOINT_TIERS.length)));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectBinanceWs();
    }, delayMs);
  }

  private scheduleIdleStop(): void {
    if (this.idleShutdownTimer) return;
    this.idleShutdownTimer = setTimeout(() => {
      this.idleShutdownTimer = null;
      if (this.listeners.size === 0) {
        this.stop();
      }
    }, IDLE_DISCONNECT_GRACE_MS);
  }

  public stop(): void {
    this.clearConnectTimeout();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.idleShutdownTimer) {
      clearTimeout(this.idleShutdownTimer);
      this.idleShutdownTimer = null;
    }
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
    if (this.quotePollTimer) {
      clearInterval(this.quotePollTimer);
      this.quotePollTimer = null;
    }
    if (this.onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }
    if (this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try {
        sock.close();
      } catch {
        // ignore
      }
    }
    if (this.storeUnsub) {
      this.storeUnsub();
      this.storeUnsub = null;
    }
    this.activeTierIdx = 0;
    this.reconnectAttempt = 0;
    this.status = 'IDLE';
    this.cachedSnapshot = null;
  }
}

export const insiderPulseEngine = new InsiderPulseEngine();
