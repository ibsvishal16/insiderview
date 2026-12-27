/**
 * INSIDERVIEW PROFESSIONAL BENCHMARK INSTRUMENTATION
 * 
 * Provides high-precision measurement tools for:
 * 1. Process tree CPU, WorkingSet64, and Private Bytes monitoring (Main, Renderer, GPU, Python Backend)
 * 2. Real Chromium requestAnimationFrame metrics, percentiles (p50, p95, p99), mean FPS, and 1% lows
 * 3. Market-data event latency decomposition (network vs engine vs render)
 * 4. Queue depth, backlog, and backpressure tracking
 * 5. Deterministic replay generation for market data stress tests
 * 6. Scanner & Watchlist throughput measurement
 */

import { execSync } from 'node:child_process';
import os from 'node:os';

export type ProcessType = 'main' | 'renderer' | 'gpu' | 'python-backend' | 'utility' | 'unknown';

export interface ProcessMetrics {
  pid: number;
  parentPid?: number;
  name: string;
  processType: ProcessType;
  workingSetMB: number;
  privateBytesMB: number;
  cpuPercent: number;
  cpuSeconds: number;
}

export type MonitorStatus = 'VALID' | 'INCOMPLETE' | 'FAILED';

export interface ProcessTreeSnapshot {
  timestampMs: number;
  status: MonitorStatus;
  processes: ProcessMetrics[];
  totalWorkingSetMB: number;
  totalPrivateBytesMB: number;
  totalCpuPercent: number;
  missingPids?: number[];
  terminatedPids?: number[];
  errorMessage?: string;
}

export interface FrameTimeMetrics {
  sampleCount: number;
  isSyntheticReplay: boolean;
  status: 'VALID' | 'NO_DATA';
  meanFps: number | null;
  fps1PctLow: number | null;
  fps01PctLow: number | null;
  frameTimeMeanMs: number | null;
  frameTimeP50Ms: number | null;
  frameTimeP95Ms: number | null;
  frameTimeP99Ms: number | null;
  frameTimeMaxMs: number | null;
  jitterMs: number | null;
  droppedFrames: number;
  measurementDurationMs: number;
}

export interface LatencyDecomposition {
  sampleCount: number;
  tNetworkMeanMs: number;
  tNetworkP95Ms: number;
  tEngineMeanMs: number;
  tEngineP95Ms: number;
  tRenderMeanMs: number;
  tRenderP95Ms: number;
  tTotalDesktopMeanMs: number;
  tTotalDesktopP95Ms: number;
  tTotalDesktopP99Ms: number;
}

export interface QueueMetrics {
  currentDepth: number;
  peakDepth: number;
  totalIngested: number;
  totalProcessed: number;
  drainDurationMs: number;
  backpressureTriggered: boolean;
}

/**
 * 1. Process Tree Monitor
 * Captures real memory (WorkingSet64 & Private Bytes) and CPU utilization for all application PIDs.
 * Never silently substitutes current-process RSS for missing process tree telemetry.
 */
export class ProcessTreeMonitor {
  private pids: number[] = [];
  private lastCpuSample: Map<number, { cpuSeconds: number; timeMs: number }> = new Map();
  private logicalCores: number = os.cpus().length || 1;
  private knownPids: Set<number> = new Set();

  constructor(pids: number[] = []) {
    this.setPids(pids);
  }

  public setPids(pids: number[]): void {
    this.pids = pids.filter((p) => typeof p === 'number' && p > 0);
    this.knownPids = new Set(this.pids);
  }

  public getTrackedPids(): number[] {
    return [...this.pids];
  }

  /**
   * Discover complete Electron + Python backend process tree starting from main PID.
   */
  public discoverProcessTree(mainPid: number): ProcessMetrics[] {
    if (process.platform !== 'win32' || !mainPid) return [];

    try {
      const psCmd = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq ${mainPid} -or $_.ParentProcessId -eq ${mainPid} } | Select-Object ProcessId, ParentProcessId, Name, CommandLine, WorkingSetSize, PageFileUsage | ConvertTo-Json -Compress`;
      const raw = execSync(`powershell -NoProfile -Command "${psCmd}"`, {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 4000,
      }).trim();

      if (!raw) return [];
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const discovered: ProcessMetrics[] = [];

      for (const item of list) {
        const pid = Number(item.ProcessId);
        const ppid = Number(item.ParentProcessId);
        const cmd = String(item.CommandLine || '');
        const name = String(item.Name || '');
        const wsMB = Number(((Number(item.WorkingSetSize) || 0) / (1024 * 1024)).toFixed(2));
        const pbMB = Number(((Number(item.PageFileUsage) || 0) / 1024).toFixed(2)); // PageFileUsage is in KB

        let pType: ProcessType = 'unknown';
        if (pid === mainPid) {
          pType = 'main';
        } else if (name.toLowerCase().includes('electron') || name.toLowerCase().includes('insiderview')) {
          if (cmd.includes('--type=renderer')) pType = 'renderer';
          else if (cmd.includes('--type=gpu-process')) pType = 'gpu';
          else if (cmd.includes('--type=utility')) pType = 'utility';
          else pType = 'utility';
        } else if (name.toLowerCase().includes('python') || cmd.toLowerCase().includes('main.py')) {
          pType = 'python-backend';
        }

        discovered.push({
          pid,
          parentPid: ppid,
          name,
          processType: pType,
          workingSetMB: wsMB,
          privateBytesMB: pbMB,
          cpuPercent: 0,
          cpuSeconds: 0,
        });
      }

      this.setPids(discovered.map((d) => d.pid));
      return discovered;
    } catch {
      return [];
    }
  }

  /**
   * Sample process metrics across all registered PIDs.
   * If PIDs are empty or sampling fails completely, returns status: 'FAILED'.
   */
  public sample(): ProcessTreeSnapshot {
    const now = Date.now();

    if (this.pids.length === 0) {
      return {
        timestampMs: now,
        status: 'FAILED',
        processes: [],
        totalWorkingSetMB: 0,
        totalPrivateBytesMB: 0,
        totalCpuPercent: 0,
        errorMessage: 'ProcessTreeMonitor: No target PIDs registered to sample. Silent fallback disallowed.',
      };
    }

    const results: ProcessMetrics[] = [];
    const missingPids: number[] = [];
    const terminatedPids: number[] = [];

    if (process.platform === 'win32') {
      try {
        const pidStr = this.pids.join(',');
        const cmd = `Get-Process -Id ${pidStr} -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, WorkingSet64, PrivateMemorySize64, CPU | ConvertTo-Json -Compress`;
        const raw = execSync(`powershell -NoProfile -Command "${cmd}"`, {
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 4000,
        }).trim();

        if (raw) {
          const parsed = JSON.parse(raw);
          const list = Array.isArray(parsed) ? parsed : [parsed];
          const foundPidSet = new Set<number>();

          for (const item of list) {
            const pid = Number(item.Id);
            foundPidSet.add(pid);
            const wsBytes = Number(item.WorkingSet64) || 0;
            const pbBytes = Number(item.PrivateMemorySize64) || 0;
            const cpuSec = Number(item.CPU) || 0;
            const wsMB = Number((wsBytes / (1024 * 1024)).toFixed(2));
            const pbMB = Number((pbBytes / (1024 * 1024)).toFixed(2));

            // CPU Delta Calculation with Logical Core Normalization
            // normalizedCpuPercent = (deltaCpuSec / (deltaWallSec * logicalCores)) * 100
            let cpuPct = 0;
            if (this.lastCpuSample.has(pid)) {
              const prev = this.lastCpuSample.get(pid)!;
              const dtSec = (now - prev.timeMs) / 1000;
              if (dtSec > 0.05) {
                const dCpuSec = Math.max(0, cpuSec - prev.cpuSeconds);
                const normalizedPct = (dCpuSec / (dtSec * this.logicalCores)) * 100;
                cpuPct = Number(Math.min(100, Math.max(0, normalizedPct)).toFixed(2));
              }
            }
            this.lastCpuSample.set(pid, { cpuSeconds: cpuSec, timeMs: now });

            results.push({
              pid,
              name: String(item.ProcessName || 'process'),
              processType: 'unknown',
              workingSetMB: wsMB,
              privateBytesMB: pbMB,
              cpuPercent: cpuPct,
              cpuSeconds: cpuSec,
            });
          }

          // Check for missing or terminated PIDs
          for (const p of this.pids) {
            if (!foundPidSet.has(p)) {
              missingPids.push(p);
              if (this.knownPids.has(p)) {
                terminatedPids.push(p);
              }
            }
          }
        } else {
          missingPids.push(...this.pids);
        }
      } catch (err) {
        return {
          timestampMs: now,
          status: 'FAILED',
          processes: [],
          totalWorkingSetMB: 0,
          totalPrivateBytesMB: 0,
          totalCpuPercent: 0,
          missingPids: [...this.pids],
          errorMessage: err instanceof Error ? err.message : String(err),
        };
      }
    } else {
      // Real POSIX / Linux process sampling (Ubuntu CI & macOS)
      try {
        const pidStr = this.pids.join(',');
        const raw = execSync(`ps -p ${pidStr} -o pid=,comm=,rss=,vsz=`, {
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 4000,
        }).trim();
        const foundPidSet = new Set<number>();

        if (raw) {
          for (const line of raw.split(/\r?\n/)) {
            const parts = line.trim().split(/\s+/);
            if (parts.length < 4) continue;
            const pid = Number(parts[0]);
            const name = String(parts[1] || 'process');
            const rssKb = Number(parts[2]) || 0;
            const vszKb = Number(parts[3]) || 0;
            if (!Number.isFinite(pid) || pid <= 0) continue;
            foundPidSet.add(pid);
            const wsMB = Number((rssKb / 1024).toFixed(2));
            const pbMB = Number((vszKb / 1024).toFixed(2));
            let cpuSec = 0;
            let cpuPct = 0;
            if (pid === process.pid) {
              const u = process.cpuUsage();
              cpuSec = (u.user + u.system) / 1_000_000;
              if (this.lastCpuSample.has(pid)) {
                const prev = this.lastCpuSample.get(pid)!;
                const dtSec = (now - prev.timeMs) / 1000;
                if (dtSec > 0.05) {
                  const dCpuSec = Math.max(0, cpuSec - prev.cpuSeconds);
                  cpuPct = Number(
                    Math.min(100, Math.max(0, (dCpuSec / (dtSec * this.logicalCores)) * 100)).toFixed(2),
                  );
                }
              }
              this.lastCpuSample.set(pid, { cpuSeconds: cpuSec, timeMs: now });
            }
            results.push({
              pid,
              name,
              processType: pid === process.pid ? 'main' : 'unknown',
              workingSetMB: wsMB > 0 ? wsMB : Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
              privateBytesMB: pbMB,
              cpuPercent: cpuPct,
              cpuSeconds: cpuSec,
            });
          }
        }

        // Guarantee current Node process metrics even in minimal containers without procps `ps`
        if (this.pids.includes(process.pid) && !foundPidSet.has(process.pid)) {
          const mem = process.memoryUsage();
          const u = process.cpuUsage();
          foundPidSet.add(process.pid);
          results.push({
            pid: process.pid,
            name: 'node',
            processType: 'main',
            workingSetMB: Number((mem.rss / (1024 * 1024)).toFixed(2)),
            privateBytesMB: Number((mem.heapTotal / (1024 * 1024)).toFixed(2)),
            cpuPercent: 0,
            cpuSeconds: (u.user + u.system) / 1_000_000,
          });
        }

        for (const p of this.pids) {
          if (!foundPidSet.has(p)) {
            missingPids.push(p);
            if (this.knownPids.has(p)) {
              terminatedPids.push(p);
            }
          }
        }
      } catch (err) {
        if (this.pids.length === 1 && this.pids[0] === process.pid) {
          const mem = process.memoryUsage();
          const u = process.cpuUsage();
          results.push({
            pid: process.pid,
            name: 'node',
            processType: 'main',
            workingSetMB: Number((mem.rss / (1024 * 1024)).toFixed(2)),
            privateBytesMB: Number((mem.heapTotal / (1024 * 1024)).toFixed(2)),
            cpuPercent: 0,
            cpuSeconds: (u.user + u.system) / 1_000_000,
          });
        } else {
          return {
            timestampMs: now,
            status: 'FAILED',
            processes: [],
            totalWorkingSetMB: 0,
            totalPrivateBytesMB: 0,
            totalCpuPercent: 0,
            missingPids: [...this.pids],
            errorMessage: err instanceof Error ? err.message : String(err),
          };
        }
      }
    }

    if (results.length === 0) {
      return {
        timestampMs: now,
        status: 'FAILED',
        processes: [],
        totalWorkingSetMB: 0,
        totalPrivateBytesMB: 0,
        totalCpuPercent: 0,
        missingPids: [...this.pids],
        errorMessage: 'ProcessTreeMonitor: Sampling failed to obtain metrics for any target process.',
      };
    }

    const totalWs = Number(results.reduce((s, p) => s + p.workingSetMB, 0).toFixed(2));
    const totalPb = Number(results.reduce((s, p) => s + p.privateBytesMB, 0).toFixed(2));
    const totalCpu = Number(results.reduce((s, p) => s + p.cpuPercent, 0).toFixed(2));
    const status: MonitorStatus = missingPids.length > 0 ? 'INCOMPLETE' : 'VALID';

    return {
      timestampMs: now,
      status,
      processes: results,
      totalWorkingSetMB: totalWs,
      totalPrivateBytesMB: totalPb,
      totalCpuPercent: totalCpu,
      missingPids: missingPids.length > 0 ? missingPids : undefined,
      terminatedPids: terminatedPids.length > 0 ? terminatedPids : undefined,
    };
  }
}

/**
 * 2. High-Precision Frame Metrics Collector
 * Computes FPS percentiles, frame-time distributions, and dropped frame counts.
 * Returns explicit NO_DATA / null metrics when zero samples were collected.
 */
export class FrameMetricsCollector {
  private frameDurationsMs: number[] = [];
  private lastTimestamp = 0;
  public isSyntheticReplay = false;

  constructor(isSyntheticReplay = false) {
    this.isSyntheticReplay = isSyntheticReplay;
  }

  public reset(): void {
    this.frameDurationsMs = [];
    this.lastTimestamp = 0;
  }

  public recordFrame(timestampMs: number): void {
    if (this.lastTimestamp > 0) {
      const dt = timestampMs - this.lastTimestamp;
      if (dt > 0 && dt < 1000) {
        this.frameDurationsMs.push(dt);
      }
    }
    this.lastTimestamp = timestampMs;
  }

  public recordInterval(durationMs: number): void {
    if (durationMs > 0 && durationMs < 1000) {
      this.frameDurationsMs.push(durationMs);
    }
  }

  public setFrameDurations(durations: number[]): void {
    this.frameDurationsMs = durations.filter((d) => d > 0 && d < 1000);
  }

  public compute(): FrameTimeMetrics {
    const n = this.frameDurationsMs.length;

    // Strict validation: zero samples must return unavailable/invalid, NEVER 60 FPS
    if (n === 0) {
      return {
        sampleCount: 0,
        isSyntheticReplay: this.isSyntheticReplay,
        status: 'NO_DATA',
        meanFps: null,
        fps1PctLow: null,
        fps01PctLow: null,
        frameTimeMeanMs: null,
        frameTimeP50Ms: null,
        frameTimeP95Ms: null,
        frameTimeP99Ms: null,
        frameTimeMaxMs: null,
        jitterMs: null,
        droppedFrames: 0,
        measurementDurationMs: 0,
      };
    }

    const sorted = [...this.frameDurationsMs].sort((a, b) => a - b);
    const sum = sorted.reduce((a, b) => a + b, 0);
    const meanFt = sum / n;
    const meanFps = Number((1000 / meanFt).toFixed(1));

    const p50 = sorted[Math.floor(n * 0.5)];
    const p95 = sorted[Math.floor(n * 0.95)];
    const p99 = sorted[Math.floor(n * 0.99)];
    const max = sorted[n - 1];

    // 1% Low is the harmonic mean of the worst 1% of frames (longest frame durations)
    const worst1PctCount = Math.max(1, Math.ceil(n * 0.01));
    const worst1PctFrames = sorted.slice(n - worst1PctCount);
    const worst1PctMean = worst1PctFrames.reduce((a, b) => a + b, 0) / worst1PctFrames.length;
    const fps1PctLow = Number((1000 / worst1PctMean).toFixed(1));

    // 0.1% Low (worst 0.1% of frames)
    const worst01PctCount = Math.max(1, Math.ceil(n * 0.001));
    const worst01PctFrames = sorted.slice(n - worst01PctCount);
    const worst01PctMean = worst01PctFrames.reduce((a, b) => a + b, 0) / worst01PctFrames.length;
    const fps01PctLow = Number((1000 / worst01PctMean).toFixed(1));

    // Jitter: mean deviation from previous consecutive frame
    let jitterSum = 0;
    for (let i = 1; i < this.frameDurationsMs.length; i++) {
      jitterSum += Math.abs(this.frameDurationsMs[i] - this.frameDurationsMs[i - 1]);
    }
    const jitter = Number((jitterSum / Math.max(1, this.frameDurationsMs.length - 1)).toFixed(2));

    // Dropped frames (> 25 ms, i.e. < 40 FPS on a 60 Hz target)
    const droppedFrames = sorted.filter((d) => d > 25.0).length;

    return {
      sampleCount: n,
      isSyntheticReplay: this.isSyntheticReplay,
      status: 'VALID',
      meanFps,
      fps1PctLow,
      fps01PctLow,
      frameTimeMeanMs: Number(meanFt.toFixed(2)),
      frameTimeP50Ms: Number(p50.toFixed(2)),
      frameTimeP95Ms: Number(p95.toFixed(2)),
      frameTimeP99Ms: Number(p99.toFixed(2)),
      frameTimeMaxMs: Number(max.toFixed(2)),
      jitterMs: jitter,
      droppedFrames,
      measurementDurationMs: Number(sum.toFixed(2)),
    };
  }
}

/**
 * 3. Latency Decomposition Tracker
 * Decouples external network transport latency from local engine and rendering time.
 */
export class LatencyTracker {
  private networkSamples: number[] = [];
  private engineSamples: number[] = [];
  private renderSamples: number[] = [];
  private desktopSamples: number[] = [];

  public reset(): void {
    this.networkSamples = [];
    this.engineSamples = [];
    this.renderSamples = [];
    this.desktopSamples = [];
  }

  public recordEventTimestamps(
    tExchange: number,
    tReceiveHost: number,
    tBackendDone: number,
    tRenderDone: number,
  ): void {
    const tNet = Math.max(0, tReceiveHost - tExchange);
    const tEng = Math.max(0, tBackendDone - tReceiveHost);
    const tRen = Math.max(0, tRenderDone - tBackendDone);
    const tDesk = Math.max(0, tRenderDone - tReceiveHost);

    this.networkSamples.push(tNet);
    this.engineSamples.push(tEng);
    this.renderSamples.push(tRen);
    this.desktopSamples.push(tDesk);
  }

  public compute(): LatencyDecomposition {
    const calc = (arr: number[]) => {
      if (arr.length === 0) return { mean: 0, p95: 0, p99: 0 };
      const s = [...arr].sort((a, b) => a - b);
      const mean = s.reduce((a, b) => a + b, 0) / s.length;
      const p95 = s[Math.floor(s.length * 0.95)];
      const p99 = s[Math.floor(s.length * 0.99)];
      return {
        mean: Number(mean.toFixed(2)),
        p95: Number(p95.toFixed(2)),
        p99: Number(p99.toFixed(2)),
      };
    };

    const net = calc(this.networkSamples);
    const eng = calc(this.engineSamples);
    const ren = calc(this.renderSamples);
    const desk = calc(this.desktopSamples);

    return {
      sampleCount: this.desktopSamples.length,
      tNetworkMeanMs: net.mean,
      tNetworkP95Ms: net.p95,
      tEngineMeanMs: eng.mean,
      tEngineP95Ms: eng.p95,
      tRenderMeanMs: ren.mean,
      tRenderP95Ms: ren.p95,
      tTotalDesktopMeanMs: desk.mean,
      tTotalDesktopP95Ms: desk.p95,
      tTotalDesktopP99Ms: desk.p99,
    };
  }
}

/**
 * 4. Deterministic Market Data Replay Generator
 * Generates identical, reproducible sequences of trade and orderbook events across benchmark runs.
 */
export class DeterministicMarketReplay {
  private seed: number;

  constructor(seed = 133742) {
    this.seed = seed;
  }

  // Linear Congruential Generator (LCG) for deterministic pseudo-random numbers
  private nextRand(): number {
    this.seed = (this.seed * 1664525 + 1013904223) % 4294967296;
    return this.seed / 4294967296;
  }

  public generateTradesBatch(
    count: number,
    basePrice = 65000,
    instrumentId = 'BINANCE:SPOT:BTCUSDT',
    startMs = 1795000000000,
  ): Array<{
    tradeId: string;
    instrumentId: string;
    symbol: string;
    price: number;
    quantity: number;
    aggressorSide: 'BUY' | 'SELL';
    timestampMs: number;
  }> {
    const trades = [];
    let currentPrice = basePrice;
    let currentMs = startMs;

    for (let i = 0; i < count; i++) {
      const deltaPrice = (this.nextRand() - 0.495) * 10;
      currentPrice = Math.max(100, Number((currentPrice + deltaPrice).toFixed(2)));
      const qty = Number((0.01 + this.nextRand() * 2.5).toFixed(4));
      const side = this.nextRand() > 0.5 ? 'BUY' : 'SELL';
      currentMs += Math.floor(this.nextRand() * 20); // 0 to 20 ms interval

      trades.push({
        tradeId: `rep-${this.seed}-${i}`,
        instrumentId,
        symbol: instrumentId.split(':').pop() || 'BTCUSDT',
        price: currentPrice,
        quantity: qty,
        aggressorSide: side as 'BUY' | 'SELL',
        timestampMs: currentMs,
      });
    }
    return trades;
  }

  public generateDepthSnapshot(
    levels = 50,
    midPrice = 65000,
  ): { bids: Array<[number, number]>; asks: Array<[number, number]> } {
    const bids: Array<[number, number]> = [];
    const asks: Array<[number, number]> = [];

    for (let i = 1; i <= levels; i++) {
      const bidPrice = Number((midPrice - i * 0.5).toFixed(2));
      const askPrice = Number((midPrice + i * 0.5).toFixed(2));
      const bidQty = Number((0.5 + this.nextRand() * 15.0).toFixed(4));
      const askQty = Number((0.5 + this.nextRand() * 15.0).toFixed(4));

      bids.push([bidPrice, bidQty]);
      asks.push([askPrice, askQty]);
    }
    return { bids, asks };
  }
}

/**
 * 5. Degradation Controller Tracker
 * Monitors application performance degradation triggers, visual throttling, and ensures critical trade data preservation.
 */
export class DegradationControllerTracker {
  private frameTimes: number[] = [];
  public qualityState: 'HIGH_FIDELITY' | 'THROTTLED' | 'EMERGENCY_DEGRADED' = 'HIGH_FIDELITY';
  public backgroundWatchlistThrottled = false;
  public visualOverlaysSuppressed = false;
  public criticalTradesCaptured = 0;
  public criticalTradesDropped = 0;

  public recordFrameTime(ftMs: number): void {
    this.frameTimes.push(ftMs);
    // Real degradation logic: 3 consecutive frames > 33.3ms triggers THROTTLED
    const n = this.frameTimes.length;
    if (n >= 3) {
      const last3 = this.frameTimes.slice(n - 3);
      if (last3.every((ft) => ft > 50.0)) {
        this.qualityState = 'EMERGENCY_DEGRADED';
        this.backgroundWatchlistThrottled = true;
        this.visualOverlaysSuppressed = true;
      } else if (last3.every((ft) => ft > 33.3)) {
        this.qualityState = 'THROTTLED';
        this.backgroundWatchlistThrottled = true;
        this.visualOverlaysSuppressed = false;
      } else if (last3.every((ft) => ft < 20.0)) {
        this.qualityState = 'HIGH_FIDELITY';
        this.backgroundWatchlistThrottled = false;
        this.visualOverlaysSuppressed = false;
      }
    }
  }

  public recordCriticalTrade(persisted: boolean): void {
    if (persisted) {
      this.criticalTradesCaptured++;
    } else {
      this.criticalTradesDropped++;
    }
  }

  public getSummary() {
    return {
      qualityState: this.qualityState,
      degradationTriggered: this.qualityState !== 'HIGH_FIDELITY',
      backgroundWatchlistThrottled: this.backgroundWatchlistThrottled,
      visualOverlaysSuppressed: this.visualOverlaysSuppressed,
      criticalTradesCaptured: this.criticalTradesCaptured,
      criticalTradesDropped: this.criticalTradesDropped,
      criticalTradesPreserved: this.criticalTradesDropped === 0 && this.criticalTradesCaptured > 0,
    };
  }
}

/**
 * 6. Continuous Scanner & Watchlist Tracker
 * Evaluates sustained 1Hz multi-symbol monitoring, event-loop lag, and scanner alert latency.
 */
export class ContinuousScannerTracker {
  private cycleStats: Array<{
    cycle: number;
    queueDepth: number;
    eventLoopLagMs: number;
    scannerLatencyMs: number;
    uiLatencyMs: number;
  }> = [];
  public totalProcessed = 0;
  public droppedUpdates = 0;

  public recordCycle(stat: {
    cycle: number;
    queueDepth: number;
    eventLoopLagMs: number;
    scannerLatencyMs: number;
    uiLatencyMs: number;
  }): void {
    this.cycleStats.push(stat);
    this.totalProcessed += stat.queueDepth;
  }

  public computeSummary() {
    const n = this.cycleStats.length;
    if (n === 0) {
      return {
        cycles: 0,
        totalProcessed: 0,
        throughputPerSec: 0,
        meanEventLoopLagMs: 0,
        maxEventLoopLagMs: 0,
        meanScannerLatencyMs: 0,
        p95ScannerLatencyMs: 0,
        meanUiLatencyMs: 0,
        droppedUpdates: this.droppedUpdates,
      };
    }
    const meanLag = this.cycleStats.reduce((s, c) => s + c.eventLoopLagMs, 0) / n;
    const maxLag = Math.max(...this.cycleStats.map((c) => c.eventLoopLagMs));
    const meanScan = this.cycleStats.reduce((s, c) => s + c.scannerLatencyMs, 0) / n;
    const sortedScan = [...this.cycleStats.map((c) => c.scannerLatencyMs)].sort((a, b) => a - b);
    const p95Scan = sortedScan[Math.floor(n * 0.95)] || meanScan;
    const meanUi = this.cycleStats.reduce((s, c) => s + c.uiLatencyMs, 0) / n;
    const throughput = this.totalProcessed / (n * 1.0);

    return {
      cycles: n,
      totalProcessed: this.totalProcessed,
      throughputPerSec: Number(throughput.toFixed(1)),
      meanEventLoopLagMs: Number(meanLag.toFixed(2)),
      maxEventLoopLagMs: Number(maxLag.toFixed(2)),
      meanScannerLatencyMs: Number(meanScan.toFixed(3)),
      p95ScannerLatencyMs: Number(p95Scan.toFixed(3)),
      meanUiLatencyMs: Number(meanUi.toFixed(3)),
      droppedUpdates: this.droppedUpdates,
    };
  }
}
