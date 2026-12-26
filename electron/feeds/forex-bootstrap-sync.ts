/**
 * Resumable Background Forex Historical Data Sync Engine (`ForexBootstrapSyncService`).
 *
 * Automatically hydrates local DuckDB + Parquet storage right after app install/startup
 * without ever slowing down live chart switching (all HTTP calls run at `priority: 'low'`
 * behind live chart requests):
 *  - Stage 1 (`daily_2y`):   Last 2 years of `1D` OHLC for all 32 Forex/Metals/Oil pairs (~20s total)
 *  - Stage 2 (`hourly_2y`):  Last 2 years of `1h` OHLC per pair (DuckDB resamples 2h/4h/6h/8h/12h locally)
 *  - Stage 3 (`bidask_30d`): Last 30 days of `1m` Real Bid+Ask (`offer_side=B` + `offer_side=A`) per pair
 *                            (DuckDB resamples 3m/5m/15m/30m + powers 30-day Real Bid/Ask Footprint locally)
 *
 * Progress is checkpointed to SQLite (`forex_bootstrap_sync_v1`) so app restarts resume
 * from the exact timestamp cursor without re-downloading.
 */

import type { StorageEngine } from '../storage/storage-engine';
import { EXNESS_ALLOWED_SCRIPTS, type ExnessRestAdapter } from './exness-rest-adapter';

export type ForexSyncStage =
  | 'idle'
  | 'daily_2y'
  | 'hourly_2y'
  | 'bidask_30d'
  | 'delta_catchup'
  | 'completed'
  | 'paused';

export interface ForexSymbolCheckpoint {
  dailyCursorMs: number | null;
  dailyDone: boolean;
  hourlyCursorMs: number | null;
  hourlyDone: boolean;
  bidAskCursorMs: number | null;
  bidAskDone: boolean;
  /** High-water UTC timestamp up to which this symbol has been synced (used for PC-off/sleep delta catch-up). */
  lastDeltaSyncedAtMs: number | null;
  barsDownloaded: number;
  updatedAtMs: number;
}

interface PersistedForexSyncState {
  version: 1;
  paused: boolean;
  anchorNowMs: number;
  symbols: Record<string, ForexSymbolCheckpoint>;
}

export interface ForexBootstrapSyncStatus {
  enabled: boolean;
  running: boolean;
  paused: boolean;
  stage: ForexSyncStage;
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

export interface ForexBootstrapSyncOptions {
  storage: StorageEngine;
  exnessAdapter: ExnessRestAdapter;
  symbols?: string[];
  ohlcLookbackDays?: number;
  bidAskLookbackDays?: number;
  chunkDelayMs?: number;
  startupDelayMs?: number;
  /** Minimum downtime gap before triggering forward delta catch-up for completed symbols (default: 15 min). */
  minDeltaGapMs?: number;
  onStatusChange?: (status: ForexBootstrapSyncStatus) => void;
}

const SETTING_KEY = 'forex_bootstrap_sync_v1';
const DEFAULT_OHLC_LOOKBACK_DAYS = 730; // 2 years
const DEFAULT_BIDASK_LOOKBACK_DAYS = 30; // 30 days
const DEFAULT_CHUNK_DELAY_MS = 8_000; // Gentle background pacing to keep CPU/disk/DuckDB and Dukascopy rate limits light
const DEFAULT_STARTUP_DELAY_MS = 20_000;
const DEFAULT_MIN_DELTA_GAP_MS = 15 * 60_000; // 15 minutes
const PERIODIC_DELTA_CHECK_MS = 60 * 60_000; // Check every 60 min (catches sleep/hibernate wakes too)
const CHUNK_BARS = 1_000; // Dukascopy & Binance both support 1,000 bars/req (~2.85x fewer HTTP calls & 3x faster sync)
const SYMBOL_ERROR_DEFER_MS = 90_000; // Rotate to next symbol for 90s if one symbol hits repeated failures

const PRIORITY_MAJOR_SYMBOLS = [
  'XAUUSD',
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'GBPAUD',
  'XAGUSD',
  'USOIL',
  'AUDUSD',
  'USDCAD',
  'USDCHF',
  'GBPJPY',
  'EURJPY',
  'BTCUSD',
  'ETHUSD',
];

function buildOrderedSymbolList(custom?: string[]): string[] {
  if (custom && custom.length > 0) {
    return Array.from(new Set(custom.map((s) => s.trim().toUpperCase()).filter(Boolean)));
  }
  const all = EXNESS_ALLOWED_SCRIPTS.map((s) => s.symbol.toUpperCase());
  const allSet = new Set(all);
  const ordered: string[] = [];
  for (const maj of PRIORITY_MAJOR_SYMBOLS) {
    if (allSet.has(maj)) ordered.push(maj);
  }
  for (const sym of all) {
    if (!ordered.includes(sym)) ordered.push(sym);
  }
  return ordered;
}

function emptyCheckpoint(nowMs: number): ForexSymbolCheckpoint {
  return {
    dailyCursorMs: null,
    dailyDone: false,
    hourlyCursorMs: null,
    hourlyDone: false,
    bidAskCursorMs: null,
    bidAskDone: false,
    lastDeltaSyncedAtMs: null,
    barsDownloaded: 0,
    updatedAtMs: nowMs,
  };
}

export class ForexBootstrapSyncService {
  private readonly storage: StorageEngine;
  private readonly exnessAdapter: ExnessRestAdapter;
  private readonly orderedSymbols: string[];
  private readonly ohlcLookbackMs: number;
  private readonly bidAskLookbackMs: number;
  private readonly chunkDelayMs: number;
  private readonly startupDelayMs: number;
  private readonly minDeltaGapMs: number;
  private readonly onStatusChange?: (status: ForexBootstrapSyncStatus) => void;

  private state: PersistedForexSyncState;
  private priorityQueue: string[] = [];
  private running = false;
  private stopped = false;
  private stage: ForexSyncStage = 'idle';
  private currentSymbol: string | null = null;
  private lastError: string | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicDeltaTimer: ReturnType<typeof setInterval> | null = null;
  private loopPromise: Promise<void> | null = null;
  private lastPersistMs = 0;
  private deltaTotalCount = 0;
  private deltaDoneCount = 0;
  private adaptiveDelayMs: number;
  private consecutiveCleanChunks = 0;
  private readonly deferredUntilMs = new Map<string, number>();

  constructor(options: ForexBootstrapSyncOptions) {
    this.storage = options.storage;
    this.exnessAdapter = options.exnessAdapter;
    this.orderedSymbols = buildOrderedSymbolList(options.symbols);
    this.ohlcLookbackMs = Math.max(1, options.ohlcLookbackDays ?? DEFAULT_OHLC_LOOKBACK_DAYS) * 86_400_000;
    this.bidAskLookbackMs = Math.max(1, options.bidAskLookbackDays ?? DEFAULT_BIDASK_LOOKBACK_DAYS) * 86_400_000;
    this.chunkDelayMs = Math.max(0, options.chunkDelayMs ?? DEFAULT_CHUNK_DELAY_MS);
    this.adaptiveDelayMs = this.chunkDelayMs;
    this.startupDelayMs = Math.max(0, options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS);
    this.minDeltaGapMs = Math.max(1_000, options.minDeltaGapMs ?? DEFAULT_MIN_DELTA_GAP_MS);
    this.onStatusChange = options.onStatusChange;
    this.state = this.loadState();
  }

  private loadState(): PersistedForexSyncState {
    const nowMs = Date.now();
    try {
      if (this.storage.isStarted()) {
        const raw = this.storage.appStore.getSetting(SETTING_KEY).value as Partial<PersistedForexSyncState> | null;
        if (raw && raw.version === 1 && raw.symbols && typeof raw.symbols === 'object') {
          const symbols: Record<string, ForexSymbolCheckpoint> = {};
          for (const sym of this.orderedSymbols) {
            const existing = raw.symbols[sym];
            symbols[sym] = existing
              ? {
                  dailyCursorMs: typeof existing.dailyCursorMs === 'number' ? existing.dailyCursorMs : null,
                  dailyDone: Boolean(existing.dailyDone),
                  hourlyCursorMs: typeof existing.hourlyCursorMs === 'number' ? existing.hourlyCursorMs : null,
                  hourlyDone: Boolean(existing.hourlyDone),
                  bidAskCursorMs: typeof existing.bidAskCursorMs === 'number' ? existing.bidAskCursorMs : null,
                  bidAskDone: Boolean(existing.bidAskDone),
                  lastDeltaSyncedAtMs:
                    typeof existing.lastDeltaSyncedAtMs === 'number' && existing.lastDeltaSyncedAtMs > 0
                      ? existing.lastDeltaSyncedAtMs
                      : Boolean(existing.dailyDone && existing.hourlyDone && existing.bidAskDone)
                        ? typeof existing.updatedAtMs === 'number' && existing.updatedAtMs > 0
                          ? existing.updatedAtMs
                          : typeof raw.anchorNowMs === 'number' && raw.anchorNowMs > 0
                            ? raw.anchorNowMs
                            : nowMs
                        : null,
                  barsDownloaded: Number.isFinite(existing.barsDownloaded) ? existing.barsDownloaded : 0,
                  updatedAtMs: typeof existing.updatedAtMs === 'number' ? existing.updatedAtMs : nowMs,
                }
              : emptyCheckpoint(nowMs);
          }
          return {
            version: 1,
            paused: Boolean(raw.paused),
            anchorNowMs: typeof raw.anchorNowMs === 'number' && raw.anchorNowMs > 0 ? raw.anchorNowMs : nowMs,
            symbols,
          };
        }
      }
    } catch {
      // Fresh state fallback if SQLite setting isn't present yet
    }
    const symbols: Record<string, ForexSymbolCheckpoint> = {};
    for (const sym of this.orderedSymbols) {
      symbols[sym] = emptyCheckpoint(nowMs);
    }
    return {
      version: 1,
      paused: false,
      anchorNowMs: nowMs,
      symbols,
    };
  }

  private persistState(force = false): void {
    const nowMs = Date.now();
    if (!force && nowMs - this.lastPersistMs < 2_500) return;
    this.lastPersistMs = nowMs;
    try {
      if (this.storage.isStarted()) {
        this.storage.appStore.saveSetting(
          SETTING_KEY,
          this.state as unknown as Record<string, unknown>,
          'sync',
        );
      }
    } catch {
      // Non-fatal: checkpoint will retry on next batch
    }
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.getStatus());
  }

  public getStatus(): ForexBootstrapSyncStatus {
    const total = this.orderedSymbols.length;
    let dailyCompleted = 0;
    let hourlyCompleted = 0;
    let bidAskCompleted = 0;
    let totalBars = 0;
    let weightedUnits = 0;
    // Stage weights: daily=1, hourly=4, bidask=5 (total 10 per symbol)
    const maxUnits = Math.max(1, total * 10);

    const targetOhlcStartMs = this.state.anchorNowMs - this.ohlcLookbackMs;
    const targetBidAskStartMs = this.state.anchorNowMs - this.bidAskLookbackMs;

    for (const sym of this.orderedSymbols) {
      const cp = this.state.symbols[sym];
      if (!cp) continue;
      totalBars += cp.barsDownloaded;
      if (cp.dailyDone) {
        dailyCompleted += 1;
        weightedUnits += 1;
      } else if (cp.dailyCursorMs !== null) {
        const frac = Math.max(0, Math.min(1, (this.state.anchorNowMs - cp.dailyCursorMs) / Math.max(1, this.ohlcLookbackMs)));
        weightedUnits += frac * 1;
      }

      if (cp.hourlyDone) {
        hourlyCompleted += 1;
        weightedUnits += 4;
      } else if (cp.hourlyCursorMs !== null) {
        const frac = Math.max(0, Math.min(1, (this.state.anchorNowMs - cp.hourlyCursorMs) / Math.max(1, this.ohlcLookbackMs)));
        weightedUnits += frac * 4;
      }

      if (cp.bidAskDone) {
        bidAskCompleted += 1;
        weightedUnits += 5;
      } else if (cp.bidAskCursorMs !== null) {
        const frac = Math.max(0, Math.min(1, (this.state.anchorNowMs - cp.bidAskCursorMs) / Math.max(1, this.bidAskLookbackMs)));
        weightedUnits += frac * 5;
      }
    }
    void targetOhlcStartMs;
    void targetBidAskStartMs;

    const allDone =
      total > 0 &&
      dailyCompleted >= total &&
      hourlyCompleted >= total &&
      bidAskCompleted >= total;

    const isDeltaActive = this.stage === 'delta_catchup' && this.running;
    const percentComplete = isDeltaActive
      ? Math.min(99, Math.round((this.deltaDoneCount / Math.max(1, this.deltaTotalCount)) * 100))
      : allDone
        ? 100
        : Math.min(99, Math.round((weightedUnits / maxUnits) * 100));

    return {
      enabled: true,
      running: this.running,
      paused: this.state.paused,
      stage: this.state.paused
        ? 'paused'
        : isDeltaActive
          ? 'delta_catchup'
          : allDone
            ? 'completed'
            : this.stage,
      currentSymbol: this.currentSymbol,
      percentComplete,
      totalSymbols: total,
      dailyCompletedSymbols: dailyCompleted,
      hourlyCompletedSymbols: hourlyCompleted,
      bidAskCompletedSymbols: bidAskCompleted,
      totalBarsDownloaded: totalBars,
      lastError: this.lastError,
      updatedAtMs: Date.now(),
    };
  }

  public start(): void {
    this.stopped = false;
    if (this.state.paused || this.running) {
      this.emitStatus();
      return;
    }
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.startupDelayMs === 0) {
      this.kickLoop();
    } else {
      this.startupTimer = setTimeout(() => {
        this.startupTimer = null;
        if (!this.stopped && !this.state.paused) {
          this.kickLoop();
        }
      }, this.startupDelayMs);
    }

    if (!this.periodicDeltaTimer) {
      this.periodicDeltaTimer = setInterval(() => {
        this.triggerDeltaCatchUp();
      }, PERIODIC_DELTA_CHECK_MS);
      if (typeof (this.periodicDeltaTimer as { unref?: () => void }).unref === 'function') {
        (this.periodicDeltaTimer as { unref: () => void }).unref();
      }
    }
  }

  /**
   * Wake the background sync loop on system wake/sleep-resume or periodic sweep to fill
   * ONLY the missed downtime gap (`1D`, `1h`, `1m` Bid/Ask) for completed Forex symbols.
   */
  public triggerDeltaCatchUp(): void {
    if (this.stopped || this.state.paused || this.running) return;
    const nowMs = Date.now();
    const hasDue = this.orderedSymbols.some((sym) => {
      const cp = this.state.symbols[sym];
      if (!cp || !cp.dailyDone || !cp.hourlyDone || !cp.bidAskDone) return false;
      const lastSynced = cp.lastDeltaSyncedAtMs ?? this.state.anchorNowMs;
      return nowMs - lastSynced >= this.minDeltaGapMs;
    });
    if (hasDue) {
      this.kickLoop();
    }
  }

  public stop(): void {
    this.stopped = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.periodicDeltaTimer) {
      clearInterval(this.periodicDeltaTimer);
      this.periodicDeltaTimer = null;
    }
    this.persistState(true);
  }

  public pause(): ForexBootstrapSyncStatus {
    this.state.paused = true;
    this.stage = 'paused';
    this.persistState(true);
    this.emitStatus();
    return this.getStatus();
  }

  public resume(): ForexBootstrapSyncStatus {
    this.state.paused = false;
    this.stopped = false;
    this.persistState(true);
    this.kickLoop();
    this.emitStatus();
    return this.getStatus();
  }

  /**
   * Promote the user's active Forex symbol to the very front of the background sync queue
   * so its 2Y OHLC + 30D Bid/Ask downloads first.
   */
  public prioritizeSymbol(symbolOrInstrumentId: string): void {
    const raw = String(symbolOrInstrumentId || '').trim().toUpperCase();
    const bare = raw.includes(':') ? raw.split(':').pop() ?? raw : raw;
    if (!bare || !this.state.symbols[bare]) return;
    this.priorityQueue = [bare, ...this.priorityQueue.filter((s) => s !== bare)];
  }

  public async waitUntilIdle(): Promise<void> {
    if (this.loopPromise) {
      await this.loopPromise;
    }
  }

  private kickLoop(): void {
    if (this.running || this.stopped || this.state.paused) return;
    this.running = true;
    this.loopPromise = this.runLoop().finally(() => {
      this.running = false;
      this.currentSymbol = null;
      this.loopPromise = null;
      this.persistState(true);
      this.emitStatus();
    });
  }

  private getPrioritizedOrder(): string[] {
    if (this.priorityQueue.length === 0) return this.orderedSymbols;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of this.priorityQueue) {
      if (this.state.symbols[s] && !seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    for (const s of this.orderedSymbols) {
      if (!seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    return out;
  }

  private async sleepYield(ms: number): Promise<void> {
    if (ms <= 0) return;
    let remaining = ms;
    while (remaining > 0 && !this.stopped && !this.state.paused) {
      const slice = Math.min(remaining, 1_000);
      await new Promise((r) => setTimeout(r, slice));
      remaining -= slice;
    }
  }

  private recordCleanChunk(): void {
    this.consecutiveCleanChunks += 1;
    // Slow AIMD recovery: only tighten spacing after 12 consecutive clean chunks so we never re-trigger 429 loops
    if (this.chunkDelayMs > 0 && this.consecutiveCleanChunks >= 12 && this.adaptiveDelayMs > this.chunkDelayMs) {
      this.adaptiveDelayMs = Math.max(this.chunkDelayMs, this.adaptiveDelayMs - 500);
      this.consecutiveCleanChunks = 0;
    }
  }

  private async waitForDukascopyRateLimitCooldown(errMsg?: string): Promise<boolean> {
    // Keep background chunks out of the provider while the chart is actively paging history.
    // A single fixed pause still lets the bootstrap collide with a slow or multi-page chart load.
    if (this.chunkDelayMs > 0 && typeof this.exnessAdapter.isHighPriorityRecentlyActive === 'function') {
      while (
        !this.stopped &&
        !this.state.paused &&
        this.exnessAdapter.isHighPriorityRecentlyActive(8_000)
      ) {
        await this.sleepYield(1_000);
      }
    }
    const adapterCooldown =
      typeof this.exnessAdapter.getDukascopyRateLimitRemainingMs === 'function'
        ? this.exnessAdapter.getDukascopyRateLimitRemainingMs()
        : 0;
    const is429Msg = Boolean(errMsg && /\b429\b|too many requests|rate limited/i.test(errMsg));
    if (adapterCooldown <= 0 && !is429Msg) {
      return false;
    }
    this.consecutiveCleanChunks = 0;
    // Adaptively slow down background chunk spacing on any 429 (up to 12s) so we stay well below Dukascopy's limit
    if (this.chunkDelayMs > 0) {
      this.adaptiveDelayMs = Math.min(12_000, Math.max(this.adaptiveDelayMs + 2_000, 6_500));
    }
    const jitterMs = this.chunkDelayMs > 0 ? 1_500 + Math.floor(Math.random() * 2_000) : 0;
    const waitMs = Math.max(adapterCooldown, is429Msg ? (this.chunkDelayMs > 0 ? 45_000 : 50) : 0) + jitterMs;
    this.lastError = `Dukascopy rate-limit cooldown (${Math.ceil(waitMs / 1000)}s) — auto-resuming`;
    this.emitStatus();
    await this.sleepYield(waitMs);
    if (!this.stopped && !this.state.paused) {
      this.lastError = null;
      this.emitStatus();
    }
    return true;
  }

  private async runLoop(): Promise<void> {
    const ohlcTargetStartMs = this.state.anchorNowMs - this.ohlcLookbackMs;
    const bidAskTargetStartMs = this.state.anchorNowMs - this.bidAskLookbackMs;

    // ── Stage 1: Fast 2Y Daily OHLC for all 32 Forex pairs (~20s total) ──
    this.stage = 'daily_2y';
    for (const sym of this.getPrioritizedOrder()) {
      if (this.stopped || this.state.paused) return;
      const cp = this.state.symbols[sym];
      if (!cp || cp.dailyDone) continue;
      this.currentSymbol = sym;
      this.emitStatus();
      await this.syncOhlcSeries(sym, '1D', cp, ohlcTargetStartMs);
      this.persistState(true);
    }

    // ── Stage 2 & 3 interleaved per symbol (priority symbol gets 2Y 1h + 30D 1m Bid/Ask immediately!) ──
    while (!this.stopped && !this.state.paused) {
      const order = this.getPrioritizedOrder();
      const pendingSymbols = order.filter(
        (s) => !this.state.symbols[s]?.hourlyDone || !this.state.symbols[s]?.bidAskDone,
      );
      if (pendingSymbols.length === 0) {
        break;
      }

      const nowMs = Date.now();
      // Pick highest-priority pending symbol that is NOT temporarily deferred due to consecutive errors
      let targetSym = pendingSymbols.find((s) => (this.deferredUntilMs.get(s) ?? 0) <= nowMs);
      if (!targetSym) {
        // All remaining symbols are deferred — sleep until earliest retry time, then resume cleanly
        const earliestRetryMs = Math.min(...pendingSymbols.map((s) => this.deferredUntilMs.get(s) ?? nowMs));
        const waitMs = Math.max(this.chunkDelayMs > 0 ? 1_000 : 10, earliestRetryMs - nowMs);
        await this.sleepYield(waitMs);
        if (this.stopped || this.state.paused) return;
        targetSym = pendingSymbols[0];
        this.deferredUntilMs.delete(targetSym);
      }
      const cp = this.state.symbols[targetSym];
      this.currentSymbol = targetSym;

      const startedHourlyFromFresh = !cp.hourlyDone && cp.hourlyCursorMs === null;
      const startedBidAskFromFresh = !cp.bidAskDone && cp.bidAskCursorMs === null;

      let stalledOnSymbol = false;
      if (!cp.hourlyDone) {
        this.stage = 'hourly_2y';
        this.emitStatus();
        const ok = await this.syncOhlcSeries(targetSym, '1h', cp, ohlcTargetStartMs);
        this.persistState(true);
        if (this.stopped || this.state.paused) return;
        if (!ok && !cp.hourlyDone) {
          stalledOnSymbol = true;
        }
      }

      if (!stalledOnSymbol && !cp.bidAskDone) {
        this.stage = 'bidask_30d';
        this.emitStatus();
        const ok = await this.syncBidAsk1mSeries(targetSym, cp, bidAskTargetStartMs);
        this.persistState(true);
        if (this.stopped || this.state.paused) return;
        if (!ok && !cp.bidAskDone) {
          stalledOnSymbol = true;
        }
      }

      if (stalledOnSymbol) {
        // Rotate to the next pending symbol instead of pinning forever on one failing symbol!
        const deferMs = this.chunkDelayMs > 0 ? SYMBOL_ERROR_DEFER_MS : 50;
        this.deferredUntilMs.set(targetSym, Date.now() + deferMs);
        continue;
      }

      this.deferredUntilMs.delete(targetSym);
      if (cp.dailyDone && cp.hourlyDone && cp.bidAskDone && !cp.lastDeltaSyncedAtMs) {
        const completedNowMs = Date.now();
        const anchorLagMs = completedNowMs - this.state.anchorNowMs;
        if (anchorLagMs >= this.minDeltaGapMs) {
          // If bootstrap spanned multiple sessions/days, catch up any series whose head started
          // back at yesterday's anchorNowMs immediately instead of leaving 24h+ stale gaps until Stage 4!
          let catchUpOk = true;
          if (anchorLagMs >= 12 * 3_600_000) {
            const ok1d = await this.syncOhlcDeltaRange(targetSym, '1D', cp, this.state.anchorNowMs, completedNowMs);
            if (!ok1d) catchUpOk = false;
            if (this.stopped || this.state.paused) return;
          }
          if (!startedHourlyFromFresh && anchorLagMs >= 3_600_000) {
            const ok1h = await this.syncOhlcDeltaRange(targetSym, '1h', cp, this.state.anchorNowMs, completedNowMs);
            if (!ok1h) catchUpOk = false;
            if (this.stopped || this.state.paused) return;
          }
          if (!startedBidAskFromFresh) {
            const bidAskSinceMs = Math.max(this.state.anchorNowMs, completedNowMs - this.bidAskLookbackMs);
            const ok1m = await this.syncBidAskDeltaRange(targetSym, cp, bidAskSinceMs, completedNowMs);
            if (!ok1m) catchUpOk = false;
            if (this.stopped || this.state.paused) return;
          }
          cp.lastDeltaSyncedAtMs = catchUpOk ? completedNowMs : this.state.anchorNowMs;
        } else {
          cp.lastDeltaSyncedAtMs = Math.max(this.state.anchorNowMs, completedNowMs);
        }
        this.persistState(true);
      }
    }

    if (this.stopped || this.state.paused) return;

    // ── Stage 4: Auto Startup / Wake Forward Delta Catch-Up (fills exact PC-off / sleep downtime gap!) ──
    await this.runForwardDeltaCatchUp();

    if (!this.stopped && !this.state.paused) {
      this.stage = 'completed';
      this.currentSymbol = null;
      this.deltaTotalCount = 0;
      this.deltaDoneCount = 0;
      this.persistState(true);
      this.emitStatus();
    }
  }

  private async runForwardDeltaCatchUp(): Promise<void> {
    const catchUpNowMs = Date.now();
    const order = this.getPrioritizedOrder();
    const dueSymbols = order.filter((sym) => {
      const cp = this.state.symbols[sym];
      if (!cp || !cp.dailyDone || !cp.hourlyDone || !cp.bidAskDone) return false;
      const lastSynced = cp.lastDeltaSyncedAtMs ?? this.state.anchorNowMs;
      return catchUpNowMs - lastSynced >= this.minDeltaGapMs;
    });
    if (dueSymbols.length === 0) return;

    this.stage = 'delta_catchup';
    this.deltaTotalCount = dueSymbols.length;
    this.deltaDoneCount = 0;
    this.emitStatus();

    for (const sym of dueSymbols) {
      if (this.stopped || this.state.paused || !this.storage.isStarted()) return;
      const cp = this.state.symbols[sym];
      if (!cp) continue;
      const sinceMs = cp.lastDeltaSyncedAtMs ?? this.state.anchorNowMs;
      const gapMs = catchUpNowMs - sinceMs;
      if (gapMs < this.minDeltaGapMs) {
        this.deltaDoneCount += 1;
        continue;
      }

      this.currentSymbol = sym;
      this.emitStatus();

      let allOk = true;
      // 1. Daily delta (only if PC was off >= 12 hours)
      if (gapMs >= 12 * 3_600_000) {
        const ok1d = await this.syncOhlcDeltaRange(sym, '1D', cp, sinceMs, catchUpNowMs);
        if (!ok1d) allOk = false;
        if (this.stopped || this.state.paused) return;
      }

      // 2. Hourly delta (only if PC was off >= 1 hour)
      if (gapMs >= 3_600_000) {
        const ok1h = await this.syncOhlcDeltaRange(sym, '1h', cp, sinceMs, catchUpNowMs);
        if (!ok1h) allOk = false;
        if (this.stopped || this.state.paused) return;
      }

      // 3. 1m Real Bid/Ask delta (capped at configured bidAskLookbackMs = 30 days even after multi-month downtime)
      const bidAskSinceMs = Math.max(sinceMs, catchUpNowMs - this.bidAskLookbackMs);
      const ok1m = await this.syncBidAskDeltaRange(sym, cp, bidAskSinceMs, catchUpNowMs);
      if (!ok1m) allOk = false;
      if (this.stopped || this.state.paused) return;

      if (allOk) {
        cp.lastDeltaSyncedAtMs = catchUpNowMs;
        cp.updatedAtMs = Date.now();
      }
      this.deltaDoneCount += 1;
      this.persistState(true);
      this.emitStatus();
    }

    // FIFO rollover right after delta catch-up: drop old bars beyond 2Y OHLC / 30D 1m Bid/Ask so disk stays flat!
    try {
      await this.storage.flushWriteBuffer();
      await this.storage.enforceRollingWindowRollover({
        forexOhlcDays: Math.max(1, Math.round(this.ohlcLookbackMs / 86_400_000)),
        intradayDays: Math.max(1, Math.round(this.bidAskLookbackMs / 86_400_000)),
      });
    } catch {
      // Non-fatal: periodic maintenance will retry rollover
    }
  }

  private async syncOhlcDeltaRange(
    symbol: string,
    timeframe: '1D' | '1h',
    cp: ForexSymbolCheckpoint,
    sinceMs: number,
    untilMs: number,
  ): Promise<boolean> {
    const tfMs = timeframe === '1D' ? 86_400_000 : 3_600_000;
    let cursorEndMs = untilMs;
    let consecutiveErrors = 0;
    const maxChunksSafety = timeframe === '1D' ? 4 : 40;

    for (let step = 0; step < maxChunksSafety; step += 1) {
      if (this.stopped || this.state.paused || !this.storage.isStarted()) return false;
      if (cursorEndMs <= sinceMs) return true;

      const remainingBarsEst = Math.ceil((cursorEndMs - sinceMs) / tfMs) + 4;
      const reqLimit = Math.max(10, Math.min(CHUNK_BARS, remainingBarsEst));

      try {
        await this.waitForDukascopyRateLimitCooldown();
        if (this.stopped || this.state.paused || !this.storage.isStarted()) return false;

        const bars = await this.exnessAdapter.fetchBackgroundOhlcChunk({
          symbol,
          timeframe,
          endTimeMs: cursorEndMs,
          limit: reqLimit,
        });
        consecutiveErrors = 0;
        this.lastError = null;

        if (bars.length === 0) return true;
        this.storage.ingestCandles(bars, { skipHotCache: true });
        cp.barsDownloaded += bars.length;
        cp.updatedAtMs = Date.now();

        const earliestMs = bars[0].openTimeMs;
        if (earliestMs <= sinceMs || earliestMs >= cursorEndMs || bars.length < Math.floor(reqLimit * 0.5)) {
          await this.sleepYield(this.adaptiveDelayMs);
          return true;
        }
        cursorEndMs = earliestMs - 1;
        await this.sleepYield(this.adaptiveDelayMs);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (await this.waitForDukascopyRateLimitCooldown(msg)) {
          step -= 1;
          continue;
        }
        consecutiveErrors += 1;
        this.lastError = msg;
        this.emitStatus();
        if (consecutiveErrors >= 3) return false;
        await this.sleepYield(Math.min(15_000, Math.max(500, this.chunkDelayMs * 2)));
      }
    }
    return true;
  }

  private async syncBidAskDeltaRange(
    symbol: string,
    cp: ForexSymbolCheckpoint,
    sinceMs: number,
    untilMs: number,
  ): Promise<boolean> {
    let cursorEndMs = untilMs;
    let consecutiveErrors = 0;
    const maxChunksSafety = 120;

    for (let step = 0; step < maxChunksSafety; step += 1) {
      if (this.stopped || this.state.paused || !this.storage.isStarted()) return false;
      if (cursorEndMs <= sinceMs) return true;

      const remainingBarsEst = Math.ceil((cursorEndMs - sinceMs) / 60_000) + 10;
      const reqLimit = Math.max(10, Math.min(CHUNK_BARS, remainingBarsEst));

      try {
        await this.waitForDukascopyRateLimitCooldown();
        if (this.stopped || this.state.paused || !this.storage.isStarted()) return false;

        const bars = await this.exnessAdapter.fetchBackgroundBidAsk1mChunk({
          symbol,
          endTimeMs: cursorEndMs,
          limit: reqLimit,
        });
        consecutiveErrors = 0;
        this.lastError = null;

        if (bars.length === 0) return true;
        this.storage.ingestCandles(bars, { skipHotCache: true });
        cp.barsDownloaded += bars.length;
        cp.updatedAtMs = Date.now();

        const earliestMs = bars[0].openTimeMs;
        if (earliestMs <= sinceMs || earliestMs >= cursorEndMs || bars.length < Math.floor(reqLimit * 0.5)) {
          await this.sleepYield(this.adaptiveDelayMs);
          return true;
        }
        cursorEndMs = earliestMs - 1;
        await this.sleepYield(this.adaptiveDelayMs);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (await this.waitForDukascopyRateLimitCooldown(msg)) {
          step -= 1;
          continue;
        }
        consecutiveErrors += 1;
        this.lastError = msg;
        this.emitStatus();
        if (consecutiveErrors >= 3) return false;
        await this.sleepYield(Math.min(15_000, Math.max(500, this.chunkDelayMs * 2)));
      }
    }
    return true;
  }

  private async syncOhlcSeries(
    symbol: string,
    timeframe: '1D' | '1h',
    cp: ForexSymbolCheckpoint,
    targetStartMs: number,
  ): Promise<boolean> {
    // Always start fresh series from current wall-clock time (never yesterday's stale anchorNowMs!)
    // so multi-day bootstrap syncs never populate DuckDB with 24h+ stale tails.
    const freshAnchorMs = Math.max(this.state.anchorNowMs, Date.now());
    let cursorEndMs =
      timeframe === '1D'
        ? (cp.dailyCursorMs ?? freshAnchorMs)
        : (cp.hourlyCursorMs ?? freshAnchorMs);
    let consecutiveErrors = 0;
    let consecutiveEmpty = 0;
    let consecutive429s = 0;
    const maxChunksSafety = timeframe === '1D' ? 12 : 100;
    const minCompleteBars = Math.min(80, Math.floor(CHUNK_BARS * 0.25));

    for (let step = 0; step < maxChunksSafety; step += 1) {
      if (this.stopped || this.state.paused || !this.storage.isStarted()) return false;
      if (cursorEndMs <= targetStartMs) {
        if (timeframe === '1D') cp.dailyDone = true;
        else cp.hourlyDone = true;
        cp.updatedAtMs = Date.now();
        return true;
      }

      try {
        await this.waitForDukascopyRateLimitCooldown();
        if (this.stopped || this.state.paused || !this.storage.isStarted()) return false;
        const bars = await this.exnessAdapter.fetchBackgroundOhlcChunk({
          symbol,
          timeframe,
          endTimeMs: cursorEndMs,
          limit: CHUNK_BARS,
        });
        consecutiveErrors = 0;
        consecutive429s = 0;
        this.lastError = null;
        this.recordCleanChunk();

        if (bars.length === 0) {
          consecutiveEmpty += 1;
          if (consecutiveEmpty >= 2) {
            if (timeframe === '1D') cp.dailyDone = true;
            else cp.hourlyDone = true;
            cp.updatedAtMs = Date.now();
            return true;
          }
          await this.sleepYield(this.chunkDelayMs * 2);
          continue;
        }
        consecutiveEmpty = 0;

        this.storage.ingestCandles(bars, { skipHotCache: true });
        cp.barsDownloaded += bars.length;
        const earliestMs = bars[0].openTimeMs;
        if (earliestMs >= cursorEndMs) {
          if (timeframe === '1D') cp.dailyDone = true;
          else cp.hourlyDone = true;
          return true;
        }
        cursorEndMs = earliestMs - 1;
        if (timeframe === '1D') cp.dailyCursorMs = cursorEndMs;
        else cp.hourlyCursorMs = cursorEndMs;
        cp.updatedAtMs = Date.now();

        if (earliestMs <= targetStartMs || bars.length < minCompleteBars) {
          if (timeframe === '1D') cp.dailyDone = true;
          else cp.hourlyDone = true;
          this.persistState();
          this.emitStatus();
          return true;
        }

        this.persistState();
        this.emitStatus();
        await this.sleepYield(this.adaptiveDelayMs);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // On HTTP 429, sleep cleanly for the full Dukascopy cooldown; if 3 consecutive 429s happen
        // on the same symbol without progress, yield to the next symbol cleanly instead of pinning forever.
        if (await this.waitForDukascopyRateLimitCooldown(msg)) {
          consecutive429s += 1;
          if (consecutive429s >= 3) {
            return false;
          }
          step -= 1;
          continue;
        }
        consecutiveErrors += 1;
        this.lastError = msg;
        this.emitStatus();
        if (consecutiveErrors >= 3) {
          // Return false so runLoop defers this symbol and rotates cleanly to the next symbol
          return false;
        }
        await this.sleepYield(Math.min(15_000, Math.max(500, this.chunkDelayMs * 2)));
      }
    }
    return true;
  }

  private async syncBidAsk1mSeries(
    symbol: string,
    cp: ForexSymbolCheckpoint,
    targetStartMs: number,
  ): Promise<boolean> {
    const freshAnchorMs = Math.max(this.state.anchorNowMs, Date.now());
    let cursorEndMs = cp.bidAskCursorMs ?? freshAnchorMs;
    let consecutiveErrors = 0;
    let consecutiveEmpty = 0;
    let consecutive429s = 0;
    const maxChunksSafety = 220;
    const minCompleteBars = Math.min(80, Math.floor(CHUNK_BARS * 0.25));

    for (let step = 0; step < maxChunksSafety; step += 1) {
      if (this.stopped || this.state.paused || !this.storage.isStarted()) return false;
      if (cursorEndMs <= targetStartMs) {
        cp.bidAskDone = true;
        cp.updatedAtMs = Date.now();
        return true;
      }

      try {
        await this.waitForDukascopyRateLimitCooldown();
        if (this.stopped || this.state.paused || !this.storage.isStarted()) return false;
        const bars = await this.exnessAdapter.fetchBackgroundBidAsk1mChunk({
          symbol,
          endTimeMs: cursorEndMs,
          limit: CHUNK_BARS,
        });
        consecutiveErrors = 0;
        consecutive429s = 0;
        this.lastError = null;
        this.recordCleanChunk();

        if (bars.length === 0) {
          consecutiveEmpty += 1;
          if (consecutiveEmpty >= 2) {
            cp.bidAskDone = true;
            cp.updatedAtMs = Date.now();
            return true;
          }
          await this.sleepYield(this.chunkDelayMs * 2);
          continue;
        }
        consecutiveEmpty = 0;

        this.storage.ingestCandles(bars, { skipHotCache: true });
        cp.barsDownloaded += bars.length;
        const earliestMs = bars[0].openTimeMs;
        if (earliestMs >= cursorEndMs) {
          cp.bidAskDone = true;
          return true;
        }
        cursorEndMs = earliestMs - 1;
        cp.bidAskCursorMs = cursorEndMs;
        cp.updatedAtMs = Date.now();

        if (earliestMs <= targetStartMs || bars.length < minCompleteBars) {
          cp.bidAskDone = true;
          this.persistState();
          this.emitStatus();
          return true;
        }

        this.persistState();
        this.emitStatus();
        await this.sleepYield(this.adaptiveDelayMs);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (await this.waitForDukascopyRateLimitCooldown(msg)) {
          consecutive429s += 1;
          if (consecutive429s >= 3) {
            return false;
          }
          step -= 1;
          continue;
        }
        consecutiveErrors += 1;
        this.lastError = msg;
        this.emitStatus();
        if (consecutiveErrors >= 3) {
          return false;
        }
        await this.sleepYield(Math.min(15_000, Math.max(500, this.chunkDelayMs * 2)));
      }
    }
    return true;
  }
}
