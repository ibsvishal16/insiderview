/**
 * Institutional ATAS-Grade Real-Time Tick Aggregator Engine
 *
 * Transforms incoming individual trade transactions (Crypto) and price quote updates (Forex / CFDs)
 * into deterministic, transaction-count-based OHLCV candles (e.g., 100T, 250T, 500T, 1000T).
 */

import type { CanonicalCandle, Timeframe } from '../types/market';
import { isTickTimeframe, parseTickCount } from '../utils/timeframe';

export interface RawTick {
  price: number;
  quantity?: number;
  timestampMs?: number;
  side?: 'BUY' | 'SELL' | 'UNKNOWN';
}

export interface TickAggregationProgress {
  currentTicks: number;
  targetTicks: number;
  progressPercent: number;
}

export interface TickAggregationResult {
  updatedCandle: CanonicalCandle;
  completedCandle?: CanonicalCandle;
  progress: TickAggregationProgress;
}

interface ActiveTickSeries {
  symbol: string;
  instrumentId?: string;
  timeframe: string;
  targetTicks: number;
  currentTickCount: number;
  currentCandle: CanonicalCandle | null;
  history: CanonicalCandle[];
  lastUpdatedAtMs: number;
}

export interface TickSeriesMeta {
  symbol?: string;
  instrumentId?: string;
}

const MAX_TRACKED_TICK_SERIES = 64;

export class TickAggregatorEngine {
  private seriesMap = new Map<string, ActiveTickSeries>();
  private readonly maxHistoryBars: number;

  constructor(maxHistoryBars = 1000) {
    this.maxHistoryBars = maxHistoryBars;
  }

  private getSeriesKey(symbol: string, timeframe: string): string {
    return `${symbol.trim().toUpperCase()}::${timeframe.trim()}`;
  }

  public getOrCreateSeries(
    seriesIdentity: string,
    timeframe: string,
    meta?: TickSeriesMeta,
  ): ActiveTickSeries | null {
    if (!isTickTimeframe(timeframe)) return null;
    const targetTicks = parseTickCount(timeframe);
    if (!targetTicks || targetTicks <= 0) return null;

    const key = this.getSeriesKey(seriesIdentity, timeframe);
    let series = this.seriesMap.get(key);
    const displaySymbol = (meta?.symbol || seriesIdentity).trim().toUpperCase();
    const normalizedInstId = meta?.instrumentId?.trim().toUpperCase() || undefined;
    if (!series) {
      if (this.seriesMap.size >= MAX_TRACKED_TICK_SERIES) {
        const oldestKey = this.seriesMap.keys().next().value;
        if (oldestKey !== undefined) this.seriesMap.delete(oldestKey);
      }
      series = {
        symbol: displaySymbol,
        ...(normalizedInstId ? { instrumentId: normalizedInstId } : {}),
        timeframe,
        targetTicks,
        currentTickCount: 0,
        currentCandle: null,
        history: [],
        lastUpdatedAtMs: Date.now(),
      };
      this.seriesMap.set(key, series);
    } else {
      // Touch LRU order
      this.seriesMap.delete(key);
      this.seriesMap.set(key, series);
      if (normalizedInstId && !series.instrumentId) {
        series.instrumentId = normalizedInstId;
        if (meta?.symbol) {
          series.symbol = displaySymbol;
        }
      }
    }
    return series;
  }

  /**
   * Process a single incoming tick (trade or quote update) for a specific symbol or instrument identity.
   */
  public processTick(
    seriesIdentity: string,
    timeframe: string,
    tick: RawTick,
    meta?: TickSeriesMeta,
  ): TickAggregationResult | null {
    const series = this.getOrCreateSeries(seriesIdentity, timeframe, meta);
    if (!series) return null;

    const price = tick.price;
    if (!Number.isFinite(price) || price <= 0) return null;

    const qty =
      typeof tick.quantity === 'number' && Number.isFinite(tick.quantity) && tick.quantity > 0
        ? tick.quantity
        : 1;
    const nowMs =
      typeof tick.timestampMs === 'number' && Number.isFinite(tick.timestampMs) && tick.timestampMs > 0
        ? tick.timestampMs
        : Date.now();

    let completedCandle: CanonicalCandle | undefined = undefined;

    if (!series.currentCandle) {
      // Start fresh candle (guarantee strictly monotonic second vs previous completed tick bar)
      const prevBar = series.history.length > 0 ? series.history[series.history.length - 1] : null;
      const minOpenMs = prevBar ? (Math.floor(prevBar.openTimeMs / 1000) + 1) * 1000 : 0;
      const safeOpenMs = Math.max(nowMs, minOpenMs);
      const buyVol = tick.side === 'BUY' ? qty : 0;
      const sellVol = tick.side === 'SELL' ? qty : 0;
      series.currentTickCount = 1;
      series.currentCandle = {
        ...(series.instrumentId ? { instrumentId: series.instrumentId } : {}),
        symbol: series.symbol,
        timeframe: series.timeframe as Timeframe,
        openTimeMs: safeOpenMs,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: qty,
        ...(buyVol > 0 || sellVol > 0 ? { buyVolume: buyVol, sellVolume: sellVol } : {}),
        isComplete: false,
        source: 'TICK_AGGREGATOR',
        ingestedAt: new Date(nowMs).toISOString(),
        tickCount: 1,
      };
    } else {
      // Accumulate into running candle
      series.currentTickCount += 1;
      const c = series.currentCandle;
      if (price > c.high) c.high = price;
      if (price < c.low) c.low = price;
      c.close = price;
      c.volume += qty;
      if (tick.side === 'BUY') {
        c.buyVolume = (c.buyVolume ?? 0) + qty;
      } else if (tick.side === 'SELL') {
        c.sellVolume = (c.sellVolume ?? 0) + qty;
      }
      c.tickCount = series.currentTickCount;
      c.ingestedAt = new Date(nowMs).toISOString();
    }

    // Check if candle completed
    if (series.currentTickCount >= series.targetTicks) {
      const finalized: CanonicalCandle = {
        ...series.currentCandle,
        symbol: series.symbol,
        timeframe: series.timeframe as Timeframe,
        isComplete: true,
      };
      completedCandle = finalized;
      series.history.push(finalized);
      if (series.history.length > this.maxHistoryBars) {
        series.history.shift();
      }

      // Reset for next tick candle
      series.currentTickCount = 0;
      series.currentCandle = null;
    }

    series.lastUpdatedAtMs = Date.now();

    const progress: TickAggregationProgress = {
      currentTicks: series.currentTickCount,
      targetTicks: series.targetTicks,
      progressPercent: Math.min(
        100,
        Math.round((series.currentTickCount / series.targetTicks) * 100),
      ),
    };

    return {
      updatedCandle: completedCandle || series.currentCandle!,
      completedCandle,
      progress,
    };
  }

  /**
   * Return full candle array (history + active partial bar) for chart plotting.
   */
  public getCandles(symbol: string, timeframe: string): CanonicalCandle[] {
    const series = this.seriesMap.get(this.getSeriesKey(symbol, timeframe));
    if (!series) return [];
    if (series.currentCandle) {
      return [...series.history, series.currentCandle];
    }
    return [...series.history];
  }

  /**
   * Return live progress of the currently forming tick bar.
   */
  public getLiveProgress(
    symbol: string,
    timeframe: string,
  ): TickAggregationProgress | null {
    const series = this.seriesMap.get(this.getSeriesKey(symbol, timeframe));
    if (!series) return null;
    return {
      currentTicks: series.currentTickCount,
      targetTicks: series.targetTicks,
      progressPercent: Math.min(
        100,
        Math.round((series.currentTickCount / series.targetTicks) * 100),
      ),
    };
  }

  /**
   * Returns true when a cached tick series has not received live ticks or seeding within `maxAgeMs`,
   * signalling callers to re-seed cleanly instead of showing stale frozen bars after switching away.
   */
  public isSeriesStale(symbol: string, timeframe: string, maxAgeMs = 30_000): boolean {
    const series = this.seriesMap.get(this.getSeriesKey(symbol, timeframe));
    if (!series) return true;
    if (series.history.length === 0 && !series.currentCandle) return true;
    return Date.now() - series.lastUpdatedAtMs > Math.max(1_000, maxAgeMs);
  }

  /**
   * Seed tick history directly from genuine individual trade executions (e.g. Binance aggTrades)
   * so low tick counts like 1T and 10T display real transaction-by-transaction OHLCV bars immediately.
   * Anchors the rightmost bar to the real latest trade timestamp (never drifting into the future!)
   * and enforces strictly increasing integer-second timestamps backward for tv-engine compatibility.
   */
  public seedFromTrades(
    seriesIdentity: string,
    timeframe: string,
    trades: readonly RawTick[],
    meta?: TickSeriesMeta,
    options?: { forceReset?: boolean },
  ): void {
    if (options?.forceReset) {
      this.reset(seriesIdentity, timeframe);
    }
    const series = this.getOrCreateSeries(seriesIdentity, timeframe, meta);
    if (!series || trades.length === 0) return;
    if (series.history.length > 0 || series.currentCandle) return;

    const ordered = trades
      .filter((t) => Number.isFinite(t.price) && t.price > 0)
      .sort((a, b) => (a.timestampMs ?? 0) - (b.timestampMs ?? 0));
    if (ordered.length === 0) return;

    const targetTicks = series.targetTicks;
    const rawBars: Array<{
      openTimeMs: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
      buyVolume: number;
      sellVolume: number;
      tickCount: number;
      isComplete: boolean;
    }> = [];

    let open = 0;
    let high = -Infinity;
    let low = Infinity;
    let close = 0;
    let vol = 0;
    let buyVol = 0;
    let sellVol = 0;
    let barOpenMs = 0;
    let countInBar = 0;

    for (let i = 0; i < ordered.length; i += 1) {
      const tr = ordered[i];
      const px = tr.price;
      const qty =
        typeof tr.quantity === 'number' && Number.isFinite(tr.quantity) && tr.quantity > 0
          ? tr.quantity
          : 1;
      const ts =
        typeof tr.timestampMs === 'number' && Number.isFinite(tr.timestampMs) && tr.timestampMs > 0
          ? tr.timestampMs
          : Date.now();

      if (countInBar === 0) {
        open = px;
        high = px;
        low = px;
        close = px;
        vol = qty;
        buyVol = tr.side === 'BUY' ? qty : 0;
        sellVol = tr.side === 'SELL' ? qty : 0;
        barOpenMs = ts;
        countInBar = 1;
      } else {
        if (px > high) high = px;
        if (px < low) low = px;
        close = px;
        vol += qty;
        if (tr.side === 'BUY') buyVol += qty;
        else if (tr.side === 'SELL') sellVol += qty;
        countInBar += 1;
      }

      if (countInBar >= targetTicks) {
        rawBars.push({
          openTimeMs: barOpenMs,
          open,
          high,
          low,
          close,
          volume: vol,
          buyVolume: buyVol,
          sellVolume: sellVol,
          tickCount: countInBar,
          isComplete: true,
        });
        countInBar = 0;
      }
    }

    if (countInBar > 0) {
      rawBars.push({
        openTimeMs: barOpenMs,
        open,
        high,
        low,
        close,
        volume: vol,
        buyVolume: buyVol,
        sellVolume: sellVol,
        tickCount: countInBar,
        isComplete: false,
      });
    }

    const bounded = rawBars.slice(-(this.maxHistoryBars + 1));
    if (bounded.length === 0) return;

    // Anchor rightmost bar at real trade timestamp (clamped <= now) and walk backward enforcing
    // strictly increasing integer seconds so 1T/10T charts NEVER drift into future clock times!
    const nowSec = Math.floor(Date.now() / 1000);
    const assignedSecs = new Array<number>(bounded.length);
    assignedSecs[bounded.length - 1] = Math.min(
      nowSec,
      Math.floor(bounded[bounded.length - 1].openTimeMs / 1000),
    );
    for (let i = bounded.length - 2; i >= 0; i -= 1) {
      const naturalSec = Math.floor(bounded[i].openTimeMs / 1000);
      assignedSecs[i] = Math.min(naturalSec, assignedSecs[i + 1] - 1);
    }

    const completedHistory: CanonicalCandle[] = [];
    for (let i = 0; i < bounded.length; i += 1) {
      const b = bounded[i];
      const safeOpenMs = assignedSecs[i] * 1000;
      const candle: CanonicalCandle = {
        ...(series.instrumentId ? { instrumentId: series.instrumentId } : {}),
        symbol: series.symbol,
        timeframe: timeframe as Timeframe,
        openTimeMs: safeOpenMs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: Number(b.volume.toFixed(6)),
        ...(b.buyVolume > 0 || b.sellVolume > 0
          ? {
              buyVolume: Number(b.buyVolume.toFixed(6)),
              sellVolume: Number(b.sellVolume.toFixed(6)),
            }
          : {}),
        isComplete: b.isComplete,
        source: 'TICK_AGGREGATOR_TRADES',
        tickCount: b.tickCount,
        ingestedAt: new Date(safeOpenMs).toISOString(),
      };
      if (b.isComplete) {
        completedHistory.push(candle);
      } else {
        series.currentCandle = candle;
        series.currentTickCount = b.tickCount;
      }
    }

    series.history = completedHistory.slice(-this.maxHistoryBars);
    series.lastUpdatedAtMs = Date.now();
  }

  /**
   * Seed tick history from base candles when first opening a tick timeframe
   * so the chart isn't empty before live ticks arrive.
   * Accurately groups source bars proportionally by targetTicks (e.g. 100T vs 1000T).
   */
  public seedFromCandles(
    seriesIdentity: string,
    timeframe: string,
    sourceCandles: readonly CanonicalCandle[],
    meta?: TickSeriesMeta,
    options?: { forceReset?: boolean },
  ): void {
    if (options?.forceReset) {
      this.reset(seriesIdentity, timeframe);
    }
    const series = this.getOrCreateSeries(seriesIdentity, timeframe, meta);
    if (!series || sourceCandles.length === 0) return;
    if (series.history.length > 0) return; // Already has history

    const targetTicks = series.targetTicks;
    const seededHistory: CanonicalCandle[] = [];

    let currentOpen = 0;
    let currentHigh = -Infinity;
    let currentLow = Infinity;
    let currentClose = 0;
    let currentVol = 0;
    let currentOpenTimeMs = 0;
    let lastSeededSec = 0;
    let accumulatedTicks = 0;

    for (let i = 0; i < sourceCandles.length; i++) {
      const src = sourceCandles[i];
      if (
        !src ||
        !Number.isFinite(src.openTimeMs) ||
        src.openTimeMs <= 0 ||
        !Number.isFinite(src.open) ||
        !Number.isFinite(src.high) ||
        !Number.isFinite(src.low) ||
        !Number.isFinite(src.close)
      ) {
        continue;
      }
      const safeVol = Number.isFinite(src.volume) && src.volume >= 0 ? src.volume : 0;
      // Ticks in this base 1m candle (either explicit tickCount or estimated from trade volume)
      const ticksInSrc = Math.max(
        15,
        src.tickCount && Number.isFinite(src.tickCount) && src.tickCount > 0
          ? Math.round(src.tickCount)
          : Math.min(250, Math.round((safeVol || 5) * 10)),
      );

      if (accumulatedTicks === 0) {
        currentOpen = src.open;
        currentHigh = src.high;
        currentLow = src.low;
        currentClose = src.close;
        currentVol = safeVol;
        const minOpenMs = lastSeededSec > 0 ? (lastSeededSec + 1) * 1000 : 0;
        currentOpenTimeMs = Math.max(src.openTimeMs, minOpenMs);
      } else {
        if (src.high > currentHigh) currentHigh = src.high;
        if (src.low < currentLow) currentLow = src.low;
        currentClose = src.close;
        currentVol += safeVol;
      }

      accumulatedTicks += ticksInSrc;

      if (accumulatedTicks >= targetTicks) {
        lastSeededSec = Math.floor(currentOpenTimeMs / 1000);
        seededHistory.push({
          ...(series.instrumentId ? { instrumentId: series.instrumentId } : {}),
          symbol: series.symbol,
          timeframe: timeframe as Timeframe,
          openTimeMs: currentOpenTimeMs,
          open: currentOpen,
          high: currentHigh,
          low: currentLow,
          close: currentClose,
          volume: Number(currentVol.toFixed(4)),
          isComplete: true,
          source: 'TICK_AGGREGATOR_SEED',
          tickCount: accumulatedTicks,
          ingestedAt: new Date(currentOpenTimeMs).toISOString(),
        });
        accumulatedTicks = 0;
      }
    }

    if (accumulatedTicks > 0) {
      series.currentCandle = {
        ...(series.instrumentId ? { instrumentId: series.instrumentId } : {}),
        symbol: series.symbol,
        timeframe: timeframe as Timeframe,
        openTimeMs: currentOpenTimeMs,
        open: currentOpen,
        high: currentHigh,
        low: currentLow,
        close: currentClose,
        volume: Number(currentVol.toFixed(4)),
        isComplete: false,
        source: 'TICK_AGGREGATOR_SEED',
        tickCount: accumulatedTicks,
        ingestedAt: new Date(currentOpenTimeMs).toISOString(),
      };
      series.currentTickCount = Math.min(targetTicks - 1, accumulatedTicks);
    }

    series.history = seededHistory.slice(-this.maxHistoryBars);
    series.lastUpdatedAtMs = Date.now();
  }

  /**
   * Clear series memory
   */
  public reset(symbol?: string, timeframe?: string): void {
    if (symbol && timeframe) {
      this.seriesMap.delete(this.getSeriesKey(symbol, timeframe));
    } else {
      this.seriesMap.clear();
    }
  }
}

export const tickAggregator = new TickAggregatorEngine();
