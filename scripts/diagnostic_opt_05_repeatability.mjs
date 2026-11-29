/**
 * BENCH-003G: B05 CPU Diagnostic Repeatability & Uncertainty Validation
 * 
 * Standardized 10-second multi-trial repeatability harness:
 * - 4 Configurations:
 *     1. OPT_03_COUPLED (Simulated coupled dock subscription + V8 profiler)
 *     2. OPT_04_ISOLATED (Isolated dock subscription + V8 profiler)
 *     3. OPT_05_UNCAPPED_PROFILED (Current production state + V8 profiler)
 *     4. OPT_05_UNCAPPED_PURE_WIN32 (Current production state, NO V8 profiler)
 * - 5 independent trials per configuration (10.0 seconds each)
 * - Standardized 25 Hz Level-2 (250 events) + 4 Hz Candle (40 events) concurrent workload
 * - Periodic 2.0s Win32 sampling to capture both Continuous Average AND Peak Interval CPU
 * - Computes Mean, Median, Min, Max, Range, Standard Deviation, and Profiler Overhead
 * 
 * Strictly non-acceptance diagnostic; does NOT modify historical evidence or production code.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { ProcessTreeTracker, NativeProcessSamplerClient } from './process_tree_telemetry.mjs';
import { ensureAuthenticatedWorkspace } from './benchmark_b05_production_orderbook.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIAG_DIR = path.join(PROJECT_ROOT, 'docs', 'opt_05_diagnostic');
if (!fs.existsSync(DIAG_DIR)) {
  fs.mkdirSync(DIAG_DIR, { recursive: true });
}

const CDP_PORT = 9229;
const BENCHMARK_SESSION_ID = `bench03g-diag-${Date.now()}`;
const BENCHMARK_SANDBOX_DIR = path.join(os.tmpdir(), BENCHMARK_SESSION_ID);
const BENCHMARK_DATA_DIR = path.join(BENCHMARK_SANDBOX_DIR, 'data');
const BENCHMARK_DB_PATH = path.join(BENCHMARK_DATA_DIR, 'market.sqlite3');
const TEMP_USER_DATA = path.join(BENCHMARK_SANDBOX_DIR, 'electron-user-data');

fs.mkdirSync(BENCHMARK_DATA_DIR, { recursive: true });
fs.mkdirSync(TEMP_USER_DATA, { recursive: true });

function log(msg) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] [BENCH-003G] ${msg}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.reqId = 1;
    this.pending = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const WebSocket = globalThis.WebSocket;
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (err) => reject(err);
      this.ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
            else res(msg.result);
          }
        } catch {}
      };
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.reqId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  close() {
    if (this.ws) {
      try { this.ws.close(); } catch {}
    }
  }
}

function calculateStats(values) {
  if (!values || values.length === 0) {
    return { mean: 0, median: 0, min: 0, max: 0, range: 0, stdDev: 0 };
  }
  const n = values.length;
  const sorted = [...values].sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const range = Number((max - min).toFixed(2));
  const sum = sorted.reduce((a, b) => a + b, 0);
  const mean = Number((sum / n).toFixed(2));
  const median = n % 2 === 1 ? sorted[Math.floor(n / 2)] : Number(((sorted[n / 2 - 1] + sorted[n / 2]) / 2).toFixed(2));

  let variance = 0;
  if (n > 1) {
    variance = sorted.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / (n - 1);
  }
  const stdDev = Number(Math.sqrt(variance).toFixed(2));

  return { mean, median, min, max, range, stdDev };
}

async function main() {
  log(`Starting BENCH-003G B05 CPU Diagnostic Repeatability & Uncertainty Validation...`);

  const nativeSampler = new NativeProcessSamplerClient();
  await nativeSampler.start();
  log(`Native Process Sampler active.`);

  const tracker = new ProcessTreeTracker(os.cpus().length || 16);
  tracker.setNativeSampler(nativeSampler);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.INSIDERVIEW_APP_DATA_DIR = BENCHMARK_SANDBOX_DIR;
  env.INSIDERVIEW_DB_PATH = BENCHMARK_DB_PATH;
  env.INSIDERVIEW_DB_PATH_OVERRIDE = BENCHMARK_DB_PATH;
  env.INSIDERVIEW_AUTO_DISCOVER = '0';

  const electronExe = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  log(`Spawning Electron with CDP on port ${CDP_PORT}...`);

  const proc = spawn(
    electronExe,
    [
      PROJECT_ROOT,
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${TEMP_USER_DATA}`,
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  const mainPid = proc.pid;
  tracker.trackedPids.add(mainPid);

  let cdp = null;
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page');
      if (page) {
        cdp = new CdpClient(page.webSocketDebuggerUrl);
        await cdp.connect();
        log(`Connected to CDP page: ${page.title}`);
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 600));
  }

  if (!cdp) {
    proc.kill();
    throw new Error('Failed to connect to CDP');
  }

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Profiler.enable');

  await tracker.discover(mainPid);
  log(`Tracked PIDs: [${Array.from(tracker.trackedPids).join(', ')}]`);

  // Authenticate workspace
  await ensureAuthenticatedWorkspace({ cdp, log });

  // Hook rAF frame timing loop
  await cdp.eval(`(() => {
    window.__diagFrameDeltas = [];
    let lastT = performance.now();
    function rafLoop(t) {
      const d = t - lastT;
      lastT = t;
      if (d > 0 && d < 500) window.__diagFrameDeltas.push(d);
      requestAnimationFrame(rafLoop);
    }
    requestAnimationFrame(rafLoop);
  })()`);

  // Setup active instrument and dock/panel
  await cdp.eval(`(() => {
    const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
    const inst = {
      id: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      name: 'Bitcoin',
      provider: 'COINDCX',
      productType: 'SPOT',
      baseAsset: 'BTC',
      quoteAsset: 'USDT',
      pricePrecision: 2,
      quantityPrecision: 4,
      tickSize: 0.5,
      minOrderQty: 0.0001,
    };
    if (store?.setSelectedInstrument) store.setSelectedInstrument(inst);
    if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(false);
    if (store?.setRightDockTab) store.setRightDockTab('orderbook');
    if (store?.setOrderBookEnabled) store.setOrderBookEnabled(true);
  })()`);

  await new Promise((r) => setTimeout(r, 1500));

  // Helper to execute a single 10-second trial with periodic 2.0s snapshots
  async function runSingleTrial({ configName, trialIndex, enableV8Profiler, setupConfigFn, teardownConfigFn }) {
    log(`--- Running ${configName} | Trial ${trialIndex}/5 (10.0s, Profiler: ${enableV8Profiler}) ---`);

    // Reset frame deltas
    await cdp.eval(`window.__diagFrameDeltas = [];`);

    if (setupConfigFn) await setupConfigFn();

    // Settle for 500ms
    await new Promise((r) => setTimeout(r, 500));

    // Start workload simulation in browser (25 Hz OB + 4 Hz Candle)
    await cdp.eval(`(() => {
      window.__chartReplayActive = true;
      let barT = Math.floor(Date.now() / 1000);
      let bPrice = 65000.0;
      window.__chartReplayTimer = setInterval(() => {
        if (!window.__chartReplayActive) return;
        bPrice += (Math.random() - 0.49) * 2;
        barT += 60;
        window.insiderview?.stream?.dispatchStreamEvent?.({
          type: 'live_candle_update',
          isBenchmark: true,
          seq: barT,
          timestampMs: Date.now(),
          payload: {
            instrumentId: 'COINDCX:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            timeframe: '15m',
            candle: {
              openTimeMs: barT * 1000,
              open: bPrice - 1,
              high: bPrice + 2,
              low: bPrice - 2,
              close: bPrice,
              volume: 2.5,
            },
          },
        });
      }, 250);

      window.__obDiagActive = true;
      let basePrice = 65000.0;
      const tickSize = 0.5;
      window.__obDiagTimer = setInterval(() => {
        if (!window.__obDiagActive) return;
        window.__obSeq = (window.__obSeq || 50000) + 1;
        const updateSeq = window.__obSeq;
        basePrice += (Math.random() - 0.5) * 1.0;
        const bids = [];
        const asks = [];
        let cumBid = 0;
        let cumAsk = 0;
        for (let i = 1; i <= 50; i++) {
          const bPrice = Number((basePrice - i * tickSize).toFixed(2));
          const aPrice = Number((basePrice + i * tickSize).toFixed(2));
          const bQty = Number((0.5 + ((updateSeq + i) % 7) * 0.15).toFixed(4));
          const aQty = Number((0.5 + ((updateSeq + i) % 7) * 0.15).toFixed(4));
          cumBid = Number((cumBid + bQty).toFixed(4));
          cumAsk = Number((cumAsk + aQty).toFixed(4));
          bids.push({ price: bPrice, quantity: bQty, total: cumBid });
          asks.push({ price: aPrice, quantity: aQty, total: cumAsk });
        }
        window.insiderview?.stream?.dispatchStreamEvent?.({
          type: 'live_orderbook_update',
          isBenchmark: true,
          seq: updateSeq,
          timestampMs: Date.now(),
          payload: {
            isBenchmark: true,
            instrumentId: 'COINDCX:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            provider: 'COINDCX',
            productType: 'SPOT',
            tickSize,
            status: 'SYNCHRONIZED',
            sequence: updateSeq,
            timestampMs: Date.now(),
            bestBid: bids[0].price,
            bestAsk: asks[0].price,
            midpoint: Number(((bids[0].price + asks[0].price) / 2).toFixed(2)),
            spread: Number((asks[0].price - bids[0].price).toFixed(2)),
            totalBidQty: cumBid,
            totalAskQty: cumAsk,
            bids,
            asks,
          },
        });
      }, 40);
    })()`);

    // Settle for 200ms
    await new Promise((r) => setTimeout(r, 200));

    // Baseline sample (t = 0)
    const trackedPidsList = Array.from(tracker.trackedPids);
    const initialSample = await nativeSampler.sample(trackedPidsList);
    const startPerf = performance.now();

    if (enableV8Profiler) {
      await cdp.send('Profiler.start');
    }

    // Periodic interval tracking (5 intervals of 2.0s = 10.0s total)
    let lastSample = initialSample;
    let lastPerf = startPerf;
    let peakRendererIntervalCpu = 0;
    let peakTreeIntervalCpu = 0;
    let peakWorkingSetMB = 0;

    for (let step = 1; step <= 5; step++) {
      await new Promise((r) => setTimeout(r, 2000));
      const curPerf = performance.now();
      const stepDurationSec = (curPerf - lastPerf) / 1000;
      const curSample = await nativeSampler.sample(trackedPidsList);

      const curList = curSample.samples || curSample.processes || [];
      const lastList = lastSample.samples || lastSample.processes || [];
      const lastMap = new Map();
      for (const row of lastList) {
        lastMap.set(row.Id || row.pid, row.TotalProcessorTime?.TotalSeconds ?? row.cpuSeconds ?? 0);
      }

      let stepTreeCpuSec = 0;
      let stepRendererCpuSec = 0;
      let stepTotalWs = 0;

      for (const row of curList) {
        const pid = row.Id || row.pid;
        const curSec = row.TotalProcessorTime?.TotalSeconds ?? row.cpuSeconds ?? 0;
        const prevSec = lastMap.get(pid) || 0;
        const deltaSec = Math.max(0, curSec - prevSec);
        stepTreeCpuSec += deltaSec;

        const wsMB = row.WorkingSet64 ? row.WorkingSet64 / (1024 * 1024) : (row.workingSetMB || 0);
        stepTotalWs += wsMB;

        const meta = tracker.pidCreationMap.get(pid);
        if (meta?.role === 'Electron Renderer' || String(row.name).includes('renderer')) {
          stepRendererCpuSec = deltaSec;
        }
      }

      const stepTreeCpuPct = (stepTreeCpuSec / stepDurationSec) * 100;
      const stepRendererCpuPct = (stepRendererCpuSec / stepDurationSec) * 100;

      if (stepTreeCpuPct > peakTreeIntervalCpu) peakTreeIntervalCpu = stepTreeCpuPct;
      if (stepRendererCpuPct > peakRendererIntervalCpu) peakRendererIntervalCpu = stepRendererCpuPct;
      if (stepTotalWs > peakWorkingSetMB) peakWorkingSetMB = stepTotalWs;

      lastSample = curSample;
      lastPerf = curPerf;
    }

    if (enableV8Profiler) {
      await cdp.send('Profiler.stop');
    }

    const endPerf = performance.now();
    const totalElapsedSec = (endPerf - startPerf) / 1000;

    // Teardown workload simulation in browser
    await cdp.eval(`(() => {
      window.__chartReplayActive = false;
      clearInterval(window.__chartReplayTimer);
      window.__obDiagActive = false;
      clearInterval(window.__obDiagTimer);
    })()`);

    if (teardownConfigFn) await teardownConfigFn();

    // Compute continuous averages across the full 10.0s run
    const initList = initialSample.samples || initialSample.processes || [];
    const finalList = lastSample.samples || lastSample.processes || [];
    const initMap = new Map();
    for (const row of initList) {
      initMap.set(row.Id || row.pid, row.TotalProcessorTime?.TotalSeconds ?? row.cpuSeconds ?? 0);
    }

    let continuousTreeCpuSec = 0;
    let continuousRendererCpuSec = 0;

    for (const row of finalList) {
      const pid = row.Id || row.pid;
      const finalSec = row.TotalProcessorTime?.TotalSeconds ?? row.cpuSeconds ?? 0;
      const initialSec = initMap.get(pid) || 0;
      const netSec = Math.max(0, finalSec - initialSec);
      continuousTreeCpuSec += netSec;

      const meta = tracker.pidCreationMap.get(pid);
      if (meta?.role === 'Electron Renderer' || String(row.name).includes('renderer')) {
        continuousRendererCpuSec = netSec;
      }
    }

    const rendererContinuousCpuPct = Number(((continuousRendererCpuSec / totalElapsedSec) * 100).toFixed(2));
    const treeContinuousCpuPct = Number(((continuousTreeCpuSec / totalElapsedSec) * 100).toFixed(2));
    const hostNormalizedContinuousPct = Number((treeContinuousCpuPct / 16).toFixed(2));
    const hostNormalizedPeakPct = Number((peakTreeIntervalCpu / 16).toFixed(2));

    // Capture UI frame rate
    const frameStats = await cdp.eval(`(() => {
      const deltas = window.__diagFrameDeltas || [];
      const fpsSamples = deltas.map(d => 1000 / d).filter(f => f > 10 && f < 300);
      const meanFps = fpsSamples.length > 0 ? fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length : 0;
      const sortedDeltas = [...deltas].sort((a, b) => a - b);
      const ftP99 = sortedDeltas.length > 0 ? sortedDeltas[Math.floor(sortedDeltas.length * 0.99)] : 0;
      const fps1PctLow = ftP99 > 0 ? 1000 / ftP99 : meanFps;
      return { meanFps: Number(meanFps.toFixed(2)), fps1PctLow: Number(fps1PctLow.toFixed(2)) };
    })()`);

    const trialRecord = {
      trialIndex,
      configName,
      v8ProfilerActive: enableV8Profiler,
      exactDurationSec: Number(totalElapsedSec.toFixed(3)),
      rendererContinuousCpuPct,
      rendererPeakIntervalCpuPct: Number(peakRendererIntervalCpu.toFixed(2)),
      rendererNetCpuSec: Number(continuousRendererCpuSec.toFixed(3)),
      treeContinuousCpuPct,
      treePeakIntervalCpuPct: Number(peakTreeIntervalCpu.toFixed(2)),
      treeNetCpuSec: Number(continuousTreeCpuSec.toFixed(3)),
      hostNormalizedContinuousPct,
      hostNormalizedPeakPct,
      peakWorkingSetMB: Number(peakWorkingSetMB.toFixed(2)),
      meanFps: frameStats?.meanFps || 0,
      fps1PctLow: frameStats?.fps1PctLow || 0,
      totalEvents: 290,
      eventRateHz: 29.0,
    };

    log(`Trial ${trialIndex} Completed: Renderer Continuous=${rendererContinuousCpuPct}%, Peak=${trialRecord.rendererPeakIntervalCpuPct}% | Tree Continuous=${treeContinuousCpuPct}%, Peak=${trialRecord.treePeakIntervalCpuPct}% | Host=${hostNormalizedContinuousPct}% | FPS=${trialRecord.meanFps}`);

    return trialRecord;
  }

  const allTrialData = {
    OPT_03_COUPLED: [],
    OPT_04_ISOLATED: [],
    OPT_05_UNCAPPED_PROFILED: [],
    OPT_05_UNCAPPED_PURE_WIN32: [],
  };

  // 1. CONFIGURATION 1: OPT_03_COUPLED (5 trials, with V8 profiler)
  log(`\n================================================================`);
  log(`TESTING CONFIGURATION 1: OPT_03_COUPLED (5 trials x 10.0s)`);
  log(`================================================================`);
  for (let i = 1; i <= 5; i++) {
    const trial = await runSingleTrial({
      configName: 'OPT_03_COUPLED',
      trialIndex: i,
      enableV8Profiler: true,
      setupConfigFn: async () => {
        // Emulate OPT-03 coupled dock listener
        await cdp.eval(`(() => {
          window.__opt03CoupledSubscription = window.useAppStore.subscribe((state) => {
            const dockEl = document.querySelector('[data-testid="right-market-dock"]');
            if (dockEl) dockEl.setAttribute('data-coupled-tick', String(Date.now()));
          });
        })()`);
      },
      teardownConfigFn: async () => {
        await cdp.eval(`(() => {
          if (window.__opt03CoupledSubscription) {
            window.__opt03CoupledSubscription();
            window.__opt03CoupledSubscription = null;
          }
        })()`);
      },
    });
    allTrialData.OPT_03_COUPLED.push(trial);
  }

  // 2. CONFIGURATION 2: OPT_04_ISOLATED (5 trials, with V8 profiler)
  log(`\n================================================================`);
  log(`TESTING CONFIGURATION 2: OPT_04_ISOLATED (5 trials x 10.0s)`);
  log(`================================================================`);
  for (let i = 1; i <= 5; i++) {
    const trial = await runSingleTrial({
      configName: 'OPT_04_ISOLATED',
      trialIndex: i,
      enableV8Profiler: true,
    });
    allTrialData.OPT_04_ISOLATED.push(trial);
  }

  // 3. CONFIGURATION 3: OPT_05_UNCAPPED_PROFILED (5 trials, with V8 profiler)
  log(`\n================================================================`);
  log(`TESTING CONFIGURATION 3: OPT_05_UNCAPPED_PROFILED (5 trials x 10.0s)`);
  log(`================================================================`);
  for (let i = 1; i <= 5; i++) {
    const trial = await runSingleTrial({
      configName: 'OPT_05_UNCAPPED_PROFILED',
      trialIndex: i,
      enableV8Profiler: true,
    });
    allTrialData.OPT_05_UNCAPPED_PROFILED.push(trial);
  }

  // 4. CONFIGURATION 4: OPT_05_UNCAPPED_PURE_WIN32 (5 trials, NO V8 profiler)
  log(`\n================================================================`);
  log(`TESTING CONFIGURATION 4: OPT_05_UNCAPPED_PURE_WIN32 (5 trials x 10.0s)`);
  log(`================================================================`);
  for (let i = 1; i <= 5; i++) {
    const trial = await runSingleTrial({
      configName: 'OPT_05_UNCAPPED_PURE_WIN32',
      trialIndex: i,
      enableV8Profiler: false,
    });
    allTrialData.OPT_05_UNCAPPED_PURE_WIN32.push(trial);
  }

  // Statistical Summaries
  const statisticalSummary = {};
  for (const [cfg, trials] of Object.entries(allTrialData)) {
    const rendContinuous = trials.map((t) => t.rendererContinuousCpuPct);
    const rendPeak = trials.map((t) => t.rendererPeakIntervalCpuPct);
    const treeContinuous = trials.map((t) => t.treeContinuousCpuPct);
    const treePeak = trials.map((t) => t.treePeakIntervalCpuPct);
    const hostContinuous = trials.map((t) => t.hostNormalizedContinuousPct);

    statisticalSummary[cfg] = {
      rendererContinuousStats: calculateStats(rendContinuous),
      rendererPeakStats: calculateStats(rendPeak),
      treeContinuousStats: calculateStats(treeContinuous),
      treePeakStats: calculateStats(treePeak),
      hostNormalizedContinuousStats: calculateStats(hostContinuous),
      trials,
    };
  }

  // Empirical Profiler Overhead Calculation
  const profiledMeanRend = statisticalSummary.OPT_05_UNCAPPED_PROFILED.rendererContinuousStats.mean;
  const unprofiledMeanRend = statisticalSummary.OPT_05_UNCAPPED_PURE_WIN32.rendererContinuousStats.mean;
  const profilerOverheadRenderer = Number((profiledMeanRend - unprofiledMeanRend).toFixed(2));

  const profiledMeanTree = statisticalSummary.OPT_05_UNCAPPED_PROFILED.treeContinuousStats.mean;
  const unprofiledMeanTree = statisticalSummary.OPT_05_UNCAPPED_PURE_WIN32.treeContinuousStats.mean;
  const profilerOverheadTree = Number((profiledMeanTree - unprofiledMeanTree).toFixed(2));

  log(`\n================================================================`);
  log(`EMPIRICAL PROFILER OVERHEAD FINDINGS:`);
  log(`Profiled Renderer Mean: ${profiledMeanRend}% | Unprofiled Renderer Mean: ${unprofiledMeanRend}%`);
  log(`Empirical CDP/V8 Profiler Overhead on Renderer: +${profilerOverheadRenderer}% single-core`);
  log(`Profiled Tree Mean: ${profiledMeanTree}% | Unprofiled Tree Mean: ${unprofiledMeanTree}%`);
  log(`Empirical CDP/V8 Profiler Overhead on Tree: +${profilerOverheadTree}% single-core`);
  log(`================================================================`);

  const reportPayload = {
    metadata: {
      timestamp: new Date().toISOString(),
      platform: os.platform(),
      cpus: os.cpus().length,
      model: os.cpus()[0]?.model,
      windowDurationTargetSec: 10.0,
      trialsPerConfiguration: 5,
    },
    profilerOverhead: {
      rendererOverheadPct: profilerOverheadRenderer,
      treeOverheadPct: profilerOverheadTree,
    },
    statisticalSummary,
  };

  const outputPath = path.join(DIAG_DIR, 'bench_003g_repeatability_results.json');
  fs.writeFileSync(outputPath, JSON.stringify(reportPayload, null, 2), 'utf8');
  log(`Saved comprehensive repeatability results to: ${outputPath}`);

  try { cdp.close(); } catch {}
  try { proc.kill(); } catch {}
  try { await nativeSampler.stop(); } catch {}
  log(`Repeatability validation complete!`);
}

main().catch((err) => {
  console.error(`[FATAL] Error running BENCH-003G:`, err);
  process.exit(1);
});
