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
   * Seed tick history from base candles when first opening a tick timeframe
   * so the chart isn't empty before live ticks arrive.
   * Accurately groups source bars proportionally by targetTicks (e.g. 100T vs 1000T).
   */
  public seedFromCandles(
    seriesIdentity: string,
    timeframe: string,
    sourceCandles: readonly CanonicalCandle[],
    meta?: TickSeriesMeta,
  ): void {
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
