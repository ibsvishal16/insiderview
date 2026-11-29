/**
 * NON-ACCEPTANCE DIAGNOSTIC SCRIPT: CPU-004
 * Renderer CPU Bottleneck Diagnostic & Controlled Component Isolation
 *
 * This script runs controlled, short diagnostic slices (8s each) to isolate
 * the exact CPU contributions of:
 * 1. Idle baseline (workspace open, no streams)
 * 2. Chart only (4 Hz candle updates, OrderBook hidden)
 * 3. OrderBook only (25 Hz 50x50 Level-2 stream, Chart idle)
 * 4. Combined Chart + OrderBook (the Rev11 benchmark configuration)
 * 5. Combined + Interactive Crosshair Movement (pointermove over canvas)
 *
 * Captures:
 * - Exact Win32 native per-process CPU seconds (Renderer, GPU, Main, Backend)
 * - V8 CPU Profiler flamegraph and function-level self/total execution time
 * - React commit counts and DOM node counts
 * - Compositor frame rate and rAF delta distributions
 *
 * Strictly non-acceptance diagnostic; does NOT modify or replace Rev11 evidence.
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
const DIAG_DIR = path.join(PROJECT_ROOT, 'docs', 'cpu_004_diagnostic');
if (!fs.existsSync(DIAG_DIR)) {
  fs.mkdirSync(DIAG_DIR, { recursive: true });
}

const CDP_PORT = 9225;
const BENCHMARK_SESSION_ID = `cpu004-diag-${Date.now()}`;
const BENCHMARK_SANDBOX_DIR = path.join(os.tmpdir(), BENCHMARK_SESSION_ID);
const BENCHMARK_DATA_DIR = path.join(BENCHMARK_SANDBOX_DIR, 'data');
const BENCHMARK_DB_PATH = path.join(BENCHMARK_DATA_DIR, 'market.sqlite3');
const TEMP_USER_DATA = path.join(BENCHMARK_SANDBOX_DIR, 'electron-user-data');

fs.mkdirSync(BENCHMARK_DATA_DIR, { recursive: true });
fs.mkdirSync(TEMP_USER_DATA, { recursive: true });

function log(msg) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] [CPU-004] ${msg}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.reqId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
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
          } else if (msg.method) {
            const listeners = this.eventListeners.get(msg.method) || [];
            for (const fn of listeners) fn(msg.params);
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
    return res?.result?.value;
  }

  close() {
    try {
      if (this.ws) this.ws.close();
    } catch {}
  }
}

/**
 * Summarizes a V8 CPU profile by function self-time and call-tree attribution
 */
function analyzeV8Profile(profile) {
  const { nodes, samples, timeDeltas } = profile;
  if (!nodes || !samples || !timeDeltas) {
    return { error: 'Empty profile data' };
  }

  const nodeMap = new Map();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
  }

  // Calculate self time per node (in microseconds)
  const nodeSelfTimeUs = new Map();
  for (let i = 0; i < samples.length; i++) {
    const nodeId = samples[i];
    const delta = timeDeltas[i] || 0;
    nodeSelfTimeUs.set(nodeId, (nodeSelfTimeUs.get(nodeId) || 0) + delta);
  }

  // Aggregate by function name and url
  const funcAgg = new Map();
  let totalProfileTimeUs = 0;

  for (const [nodeId, selfUs] of nodeSelfTimeUs.entries()) {
    totalProfileTimeUs += selfUs;
    const node = nodeMap.get(nodeId);
    if (!node) continue;
    const callFrame = node.callFrame || {};
    const fnName = callFrame.functionName || '(anonymous)';
    const url = callFrame.url || '(native)';
    const key = `${fnName} [${path.basename(url)}:${callFrame.lineNumber || 0}]`;

    if (!funcAgg.has(key)) {
      funcAgg.set(key, {
        functionName: fnName,
        url: path.basename(url),
        line: callFrame.lineNumber || 0,
        selfTimeMs: 0,
        category: categorizeFunction(fnName, url),
      });
    }
    funcAgg.get(key).selfTimeMs += selfUs / 1000;
  }

  const sorted = Array.from(funcAgg.values()).sort((a, b) => b.selfTimeMs - a.selfTimeMs);

  // Group by category
  const categoryTotals = {};
  for (const item of sorted) {
    categoryTotals[item.category] = (categoryTotals[item.category] || 0) + item.selfTimeMs;
  }

  return {
    totalProfileDurationMs: Number((totalProfileTimeUs / 1000).toFixed(2)),
    topFunctions: sorted.slice(0, 25).map((f) => ({
      ...f,
      selfTimeMs: Number(f.selfTimeMs.toFixed(2)),
      pctOfTotal: Number(((f.selfTimeMs / (totalProfileTimeUs / 1000 || 1)) * 100).toFixed(2)),
    })),
    categoryTotals: Object.fromEntries(
      Object.entries(categoryTotals).map(([k, v]) => [
        k,
        {
          totalMs: Number(v.toFixed(2)),
          pct: Number(((v / (totalProfileTimeUs / 1000 || 1)) * 100).toFixed(2)),
        },
      ])
    ),
  };
}

function categorizeFunction(fnName, url) {
  const lowerFn = fnName.toLowerCase();
  const lowerUrl = url.toLowerCase();

  if (lowerFn === '(program)' || lowerFn === '(idle)') return 'ENGINE_IDLE';
  if (lowerFn === '(garbage collector)') return 'GARBAGE_COLLECTION';

  if (lowerUrl.includes('react') || lowerFn.includes('reconcile') || lowerFn.includes('commit') || lowerFn.includes('workloop') || lowerFn.includes('updatefunctioncomponent')) {
    return 'REACT_RECONCILIATION';
  }

  if (lowerUrl.includes('orderbook') || lowerFn.includes('orderbook') || lowerFn.includes('displayasks') || lowerFn.includes('displaybids')) {
    return 'ORDERBOOK_COMPONENT';
  }

  if (lowerUrl.includes('chart') || lowerUrl.includes('lightweight') || lowerFn.includes('candle') || lowerFn.includes('rendercurrentseries') || lowerFn.includes('draw')) {
    return 'CHART_ENGINE';
  }

  if (lowerFn.includes('style') || lowerFn.includes('layout') || lowerFn.includes('paint') || lowerFn.includes('raf') || lowerFn.includes('rafloop')) {
    return 'BROWSER_LAYOUT_PAINT';
  }

  return 'OTHER_JAVASCRIPT';
}

async function main() {
  log('================================================================');
  log(' CPU-004: RENDERER CPU BOTTLENECK DIAGNOSTIC & PROFILING');
  log('================================================================');

  const nativeSampler = new NativeProcessSamplerClient();
  await nativeSampler.start();
  log('Native Process Sampler active.');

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

  proc.stderr.on('data', (d) => {
    log(`[ELECTRON STDERR] ${d.toString().trim()}`);
  });
  proc.stdout.on('data', (d) => {
    log(`[ELECTRON STDOUT] ${d.toString().trim()}`);
  });
  proc.on('exit', (code, sig) => {
    log(`[ELECTRON EXIT] code=${code}, signal=${sig}`);
  });

  const mainPid = proc.pid;
  tracker.trackedPids.add(mainPid);

  let cdp = null;
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      const targets = await res.json();
      log(`Poll targets: ${targets.length} targets`);
      const page = targets.find((t) => t.type === 'page');
      if (page) {
        cdp = new CdpClient(page.webSocketDebuggerUrl);
        await cdp.connect();
        log(`Connected to CDP page: ${page.title}`);
        break;
      }
    } catch (e) {
      log(`Poll error: ${e.message}`);
    }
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

  // Hook rAF accumulator and pipeline counters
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

  // Ensure instrument is set to BTCUSDT SPOT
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
  })()`);

  await new Promise((r) => setTimeout(r, 1500));

  // Identify roles for tracked PIDs
  const discoveredMetadata = Array.from(tracker.pidCreationMap.values());
  log(`Identified process roles: ${JSON.stringify(discoveredMetadata.map(m => ({ pid: m.pid, name: m.name, role: m.role })))}`);

  const rendererPid = discoveredMetadata.find(m => m.role === 'Electron Renderer')?.pid;
  const gpuPid = discoveredMetadata.find(m => m.role === 'Electron GPU')?.pid;
  const backendPid = discoveredMetadata.find(m => m.role === 'Python Sidecar' && m.name === 'python.exe')?.pid;
  log(`PIDs identified: Renderer=${rendererPid}, GPU=${gpuPid}, Backend=${backendPid}, Main=${mainPid}`);

  const results = {};

  /**
   * Helper: Runs an isolated diagnostic test slice
   */
  async function runDiagnosticSlice({ name, durationSec = 8, setupFn, teardownFn }) {
    log(`\n----------------------------------------------------------------`);
    log(`RUNNING TEST SLICE: ${name} (${durationSec}s)`);
    log(`----------------------------------------------------------------`);

    if (setupFn) await setupFn();
    await new Promise((r) => setTimeout(r, 400)); // Settle

    // Clear frame deltas
    await cdp.eval(`window.__diagFrameDeltas = []`);

    // Reset baseline CPU measurements
    const baselineSample = await nativeSampler.sample(Array.from(tracker.trackedPids));
    const baselineCpuMap = new Map();
    for (const row of baselineSample.processes || []) {
      baselineCpuMap.set(row.pid, row.cpuSeconds);
    }

    // Start V8 CPU Profiler
    await cdp.send('Profiler.start');
    const startPerf = performance.now();

    // Sleep for slice duration
    await new Promise((r) => setTimeout(r, durationSec * 1000));

    // Stop V8 CPU Profiler
    const { profile } = await cdp.send('Profiler.stop');
    const endPerf = performance.now();
    const actualElapsedSec = (endPerf - startPerf) / 1000;

    // Sample final CPU
    const finalSample = await nativeSampler.sample(Array.from(tracker.trackedPids));
    const processCpuNet = [];
    let treeTotalCpuSec = 0;

    for (const row of finalSample.processes || []) {
      const baseSec = baselineCpuMap.get(row.pid) || 0;
      const netSec = Math.max(0, row.cpuSeconds - baseSec);
      treeTotalCpuSec += netSec;
      const meta = tracker.pidCreationMap.get(row.pid);
      processCpuNet.push({
        pid: row.pid,
        name: row.name,
        role: meta?.role || 'Unknown',
        netCpuSec: Number(netSec.toFixed(3)),
        effectiveCpuPct: Number(((netSec / actualElapsedSec) * 100).toFixed(2)),
        workingSetMB: Number(row.workingSetMB.toFixed(2)),
      });
    }

    if (teardownFn) await teardownFn();

    // Browser metrics
    const browserMetrics = await cdp.eval(`(() => {
      const counters = window.__orderBookPipelineCounters || {};
      const deltas = window.__diagFrameDeltas || [];
      const fpsSamples = deltas.map(d => 1000 / d).filter(f => f > 10 && f < 300);
      const meanFps = fpsSamples.length > 0 ? fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length : 0;
      const domNodes = document.querySelectorAll('*').length;
      const ladderRows = document.querySelectorAll('[data-testid^="orderbook-ask-row-"], [data-testid^="orderbook-bid-row-"]').length;
      return {
        uiRenderCommits: counters.uiRenderCommitsCompleted || 0,
        uiBatchesScheduled: counters.uiRenderBatchesScheduled || 0,
        eventsProcessed: counters.eventsHandlerProcessed || 0,
        meanFps: Number(meanFps.toFixed(2)),
        totalDomNodes: domNodes,
        orderBookLadderRows: ladderRows,
      };
    })()`);

    const v8Analysis = analyzeV8Profile(profile);

    const sliceSummary = {
      name,
      durationSec: Number(actualElapsedSec.toFixed(2)),
      treeTotalCpuSec: Number(treeTotalCpuSec.toFixed(3)),
      treeEffectiveCpuPct: Number(((treeTotalCpuSec / actualElapsedSec) * 100).toFixed(2)),
      hostNormalizedCpuPct: Number((((treeTotalCpuSec / actualElapsedSec) * 100) / tracker.logicalCores).toFixed(2)),
      processBreakdown: processCpuNet,
      browserMetrics,
      v8CategoryBreakdown: v8Analysis.categoryTotals,
      topFunctions: v8Analysis.topFunctions?.slice(0, 15),
    };

    log(`[${name} RESULTS] Tree Effective CPU: ${sliceSummary.treeEffectiveCpuPct}% (Norm: ${sliceSummary.hostNormalizedCpuPct}%) | Renderer CPU: ${processCpuNet.find(p => p.role === 'Electron Renderer')?.effectiveCpuPct || 0}% | FPS: ${browserMetrics?.meanFps} | DOM Nodes: ${browserMetrics?.totalDomNodes}`);
    results[name] = sliceSummary;
  }

  // =========================================================================
  // CONDITION 1: IDLE BASELINE (Workspace open, OrderBook collapsed, Chart idle)
  // =========================================================================
  await runDiagnosticSlice({
    name: '1_IDLE_BASELINE',
    durationSec: 8,
    setupFn: async () => {
      await cdp.eval(`(() => {
        const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
        if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(true);
        window.__chartReplayActive = false;
        clearInterval(window.__chartReplayTimer);
      })()`);
    },
  });

  // =========================================================================
  // CONDITION 2: CHART ONLY (Chart ticks at 4 Hz, OrderBook collapsed)
  // =========================================================================
  await runDiagnosticSlice({
    name: '2_CHART_ONLY',
    durationSec: 8,
    setupFn: async () => {
      await cdp.eval(`(() => {
        const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
        if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(true);
        window.__chartReplayActive = true;
        let bPrice = 65000;
        const barT = Math.floor(Date.now() / 60000) * 60;
        window.__chartReplayTimer = setInterval(() => {
          if (!window.__chartReplayActive) return;
          bPrice += (Math.random() - 0.49) * 2;
          window.insiderview?.stream?.dispatchStreamEvent?.({
            type: 'live_candle_update',
            seq: Date.now(),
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
      })()`);
    },
    teardownFn: async () => {
      await cdp.eval(`(() => {
        window.__chartReplayActive = false;
        clearInterval(window.__chartReplayTimer);
      })()`);
    },
  });

  // =========================================================================
  // CONDITION 3: ORDERBOOK ONLY (OrderBook 50x50 at 25 Hz, Chart idle)
  // =========================================================================
  await runDiagnosticSlice({
    name: '3_ORDERBOOK_ONLY',
    durationSec: 8,
    setupFn: async () => {
      await cdp.eval(`(() => {
        const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
        if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(false);
        if (store?.setRightDockTab) store.setRightDockTab('orderbook');
        window.__chartReplayActive = false;
        clearInterval(window.__chartReplayTimer);

        // Start 25 Hz orderbook stream
        window.__obDiagActive = true;
        let updateSeq = 50000;
        let basePrice = 65000.0;
        const tickSize = 0.5;
        window.__obDiagTimer = setInterval(() => {
          if (!window.__obDiagActive) return;
          updateSeq++;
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
              statusReason: null,
              sequence: updateSeq,
              timestampMs: Date.now(),
              bestBid: bids[0].price,
              bestAsk: asks[0].price,
              midpoint: Number(((bids[0].price + asks[0].price) / 2).toFixed(2)),
              spread: Number((asks[0].price - bids[0].price).toFixed(2)),
              spreadPct: Number((((asks[0].price - bids[0].price) / asks[0].price) * 100).toFixed(4)),
              totalBidQty: cumBid,
              totalAskQty: cumAsk,
              bids,
              asks,
            },
          });
        }, 40);
      })()`);
    },
    teardownFn: async () => {
      await cdp.eval(`(() => {
        window.__obDiagActive = false;
        clearInterval(window.__obDiagTimer);
      })()`);
    },
  });

  // =========================================================================
  // CONDITION 4: COMBINED CHART + ORDERBOOK (The Rev11 Benchmark Workload)
  // =========================================================================
  await runDiagnosticSlice({
    name: '4_COMBINED_CHART_AND_ORDERBOOK',
    durationSec: 8,
    setupFn: async () => {
      await cdp.eval(`(() => {
        const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
        if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(false);
        if (store?.setRightDockTab) store.setRightDockTab('orderbook');

        // Chart streaming at 4 Hz
        window.__chartReplayActive = true;
        let bPrice = 65000;
        const barT = Math.floor(Date.now() / 60000) * 60;
        window.__chartReplayTimer = setInterval(() => {
          if (!window.__chartReplayActive) return;
          bPrice += (Math.random() - 0.49) * 2;
          window.insiderview?.stream?.dispatchStreamEvent?.({
            type: 'live_candle_update',
            seq: Date.now(),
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

        // OrderBook streaming at 25 Hz
        window.__obDiagActive = true;
        let updateSeq = 60000;
        let basePrice = 65000.0;
        const tickSize = 0.5;
        window.__obDiagTimer = setInterval(() => {
          if (!window.__obDiagActive) return;
          updateSeq++;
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
              statusReason: null,
              sequence: updateSeq,
              timestampMs: Date.now(),
              bestBid: bids[0].price,
              bestAsk: asks[0].price,
              midpoint: Number(((bids[0].price + asks[0].price) / 2).toFixed(2)),
              spread: Number((asks[0].price - bids[0].price).toFixed(2)),
              spreadPct: Number((((asks[0].price - bids[0].price) / asks[0].price) * 100).toFixed(4)),
              totalBidQty: cumBid,
              totalAskQty: cumAsk,
              bids,
              asks,
            },
          });
        }, 40);
      })()`);
    },
    teardownFn: async () => {
      await cdp.eval(`(() => {
        window.__chartReplayActive = false;
        clearInterval(window.__chartReplayTimer);
        window.__obDiagActive = false;
        clearInterval(window.__obDiagTimer);
      })()`);
    },
  });

  // =========================================================================
  // CONDITION 5: COMBINED + SYNTHETIC CROSSHAIR MOUSE MOVEMENT
  // =========================================================================
  await runDiagnosticSlice({
    name: '5_COMBINED_WITH_CROSSHAIR_MOTION',
    durationSec: 8,
    setupFn: async () => {
      await cdp.eval(`(() => {
        const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
        if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(false);
        if (store?.setRightDockTab) store.setRightDockTab('orderbook');

        // Chart streaming at 4 Hz
        window.__chartReplayActive = true;
        let bPrice = 65000;
        const barT = Math.floor(Date.now() / 60000) * 60;
        window.__chartReplayTimer = setInterval(() => {
          if (!window.__chartReplayActive) return;
          bPrice += (Math.random() - 0.49) * 2;
          window.insiderview?.stream?.dispatchStreamEvent?.({
            type: 'live_candle_update',
            seq: Date.now(),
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

        // OrderBook streaming at 25 Hz
        window.__obDiagActive = true;
        let updateSeq = 70000;
        let basePrice = 65000.0;
        const tickSize = 0.5;
        window.__obDiagTimer = setInterval(() => {
          if (!window.__obDiagActive) return;
          updateSeq++;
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
              statusReason: null,
              sequence: updateSeq,
              timestampMs: Date.now(),
              bestBid: bids[0].price,
              bestAsk: asks[0].price,
              midpoint: Number(((bids[0].price + asks[0].price) / 2).toFixed(2)),
              spread: Number((asks[0].price - bids[0].price).toFixed(2)),
              spreadPct: Number((((asks[0].price - bids[0].price) / asks[0].price) * 100).toFixed(4)),
              totalBidQty: cumBid,
              totalAskQty: cumAsk,
              bids,
              asks,
            },
          });
        }, 40);

        // Crosshair synthetic mouse move at 30 Hz
        window.__mouseDiagActive = true;
        let mouseX = 200;
        let mouseDir = 2;
        window.__mouseDiagTimer = setInterval(() => {
          if (!window.__mouseDiagActive) return;
          mouseX += mouseDir;
          if (mouseX > 600 || mouseX < 200) mouseDir = -mouseDir;
          const chartEl = document.querySelector('.tv-chart-container') || document.querySelector('canvas');
          if (chartEl) {
            const rect = chartEl.getBoundingClientRect();
            const evt = new MouseEvent('mousemove', {
              clientX: rect.left + mouseX,
              clientY: rect.top + 250,
              bubbles: true,
            });
            chartEl.dispatchEvent(evt);
          }
        }, 33);
      })()`);
    },
    teardownFn: async () => {
      await cdp.eval(`(() => {
        window.__chartReplayActive = false;
        clearInterval(window.__chartReplayTimer);
        window.__obDiagActive = false;
        clearInterval(window.__obDiagTimer);
        window.__mouseDiagActive = false;
        clearInterval(window.__mouseDiagTimer);
      })()`);
    },
  });

  // Save diagnostic output
  const outputPath = path.join(DIAG_DIR, 'cpu_004_diagnostic_results.json');
  fs.writeFileSync(outputPath, JSON.stringify(results, null, 2), 'utf8');
  log(`\nDiagnostic results saved to: ${outputPath}`);

  // Clean exit
  try { cdp.close(); } catch {}
  try { proc.kill(); } catch {}
  try { await nativeSampler.stop(); } catch {}
  log('Electron process and native sampler terminated cleanly.');
}

main().catch((err) => {
  console.error('DIAGNOSTIC ERROR:', err);
  process.exit(1);
});
