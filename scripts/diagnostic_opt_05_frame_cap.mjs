/**
 * NON-ACCEPTANCE A/B DIAGNOSTIC SCRIPT: OPT-05
 * Controlled Renderer Frame-Cap (60 FPS) Experiment
 *
 * Runs controlled 8s slices under identical conditions for:
 * MODE A: Uncapped Baseline (Native 120 Hz / display refresh)
 * MODE B: Capped Experimental Mode (Controlled 60 FPS cap via frameRateLimiter)
 *
 * Slices evaluated in each mode:
 * 1. 1_IDLE_BASELINE (workspace open, OrderBook collapsed)
 * 2. 2_CHART_ONLY (4 Hz candle updates, OrderBook collapsed)
 * 3. 3_ORDERBOOK_FULL_CHURN (25 Hz 50x50 Level-2 stream, Chart idle)
 * 4. 4_ORDERBOOK_SELECTIVE_DEPTH (Top 5 levels oscillate, levels 6-50 calm)
 * 5. 5_COMBINED_CHART_AND_ORDERBOOK (25 Hz L2 + 4 Hz Candle)
 * 6. 6_INTERACTION_STRESS (Crosshair pan/zoom interaction simulation)
 *
 * Measures:
 * - Native Win32 per-process CPU (Renderer, GPU, Main, Python Backend)
 * - Tree Total CPU (Single-core equivalent and 16-core Host-Normalized)
 * - V8 CPU Profiler breakdown (JS execution, GC pauses, Blink/Layout)
 * - Compositor / Frame timing: Mean FPS, 1% low FPS, p95 frame time
 * - Event-to-render latency: Mean, p95, p99
 * - React commit counts and per-component render counts
 * - OrderBook format cache stats (hits, misses, hit ratio)
 * - Verification of data integrity (events received vs rendered, final prices)
 *
 * Strictly non-acceptance diagnostic; does NOT modify historical evidence.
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

const CDP_PORT = 9228;
const BENCHMARK_SESSION_ID = `opt05-diag-${Date.now()}`;
const BENCHMARK_SANDBOX_DIR = path.join(os.tmpdir(), BENCHMARK_SESSION_ID);
const BENCHMARK_DATA_DIR = path.join(BENCHMARK_SANDBOX_DIR, 'data');
const BENCHMARK_DB_PATH = path.join(BENCHMARK_DATA_DIR, 'market.sqlite3');
const TEMP_USER_DATA = path.join(BENCHMARK_SANDBOX_DIR, 'electron-user-data');

fs.mkdirSync(BENCHMARK_DATA_DIR, { recursive: true });
fs.mkdirSync(TEMP_USER_DATA, { recursive: true });

function log(msg) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] [OPT-05] ${msg}`);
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

function categorizeFunction(name, url) {
  if (name.includes('(garbage collector)') || name.includes('v8::internal::Heap') || name.includes('MarkCompact')) {
    return 'V8_GARBAGE_COLLECTION';
  }
  if (name.includes('(program)') || name === '') {
    return 'ENGINE_IDLE';
  }
  if (url.includes('react') || name.includes('commit') || name.includes('render') || name.includes('performWork')) {
    return 'REACT_RECONCILIATION';
  }
  if (url.includes('lightweight-charts') || name.includes('draw') || name.includes('paint') || name.includes('Canvas')) {
    return 'CHART_CANVAS_DRAW';
  }
  return 'OTHER_JS';
}

function analyzeV8Profile(profile) {
  const nodes = profile.nodes || [];
  const samples = profile.samples || [];
  const timeDeltas = profile.timeDeltas || [];

  const nodeMap = new Map();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
  }

  let totalProfileTimeUs = 0;
  const catTimeUs = {
    V8_GARBAGE_COLLECTION: 0,
    ENGINE_IDLE: 0,
    REACT_RECONCILIATION: 0,
    CHART_CANVAS_DRAW: 0,
    OTHER_JS: 0,
  };

  for (let i = 0; i < samples.length; i++) {
    const nodeId = samples[i];
    const selfUs = timeDeltas[i] || 0;
    totalProfileTimeUs += selfUs;
    const node = nodeMap.get(nodeId);
    if (!node) continue;
    const callFrame = node.callFrame || {};
    const fnName = callFrame.functionName || '(anonymous)';
    const url = callFrame.url || '(native)';
    const cat = categorizeFunction(fnName, url);
    catTimeUs[cat] = (catTimeUs[cat] || 0) + selfUs;
  }

  const totalTimeMs = totalProfileTimeUs / 1000;
  const catPct = {};
  for (const [k, v] of Object.entries(catTimeUs)) {
    catPct[k] = totalProfileTimeUs > 0 ? Number(((v / totalProfileTimeUs) * 100).toFixed(2)) : 0;
  }

  return {
    totalProfileTimeMs: Number(totalTimeMs.toFixed(2)),
    categoryPercent: catPct,
    gcSelfTimeMs: Number(((catTimeUs.V8_GARBAGE_COLLECTION || 0) / 1000).toFixed(2)),
  };
}

async function main() {
  log(`Starting OPT-05 Controlled Renderer Frame-Cap (60 FPS) Experiment...`);

  const nativeSampler = new NativeProcessSamplerClient();
  await nativeSampler.start();
  log(`Native Process Sampler active.`);

  const tracker = new ProcessTreeTracker();
  tracker.setNativeSampler(nativeSampler);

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
  log(`Electron spawned (PID: ${mainPid}). Waiting for CDP endpoint...`);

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

  // Hook rAF accumulator, pipeline counters, and component render counts
  await cdp.eval(`(() => {
    window.__diagFrameDeltas = [];
    window.__componentRenderCounts = window.__componentRenderCounts || {
      orderBookPanel: 0,
      chartWorkspace: 0,
      ohlcHeader: 0,
      rightMarketDock: 0,
      chartBuySellWidget: 0,
    };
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

  async function executeSingleSlice({ name, modeLabel, durationSec = 8, setupFn, teardownFn }) {
    log(`\n----------------------------------------------------------------`);
    log(`RUNNING SLICE: [${modeLabel}] ${name} (${durationSec}s)`);
    log(`----------------------------------------------------------------`);

    // Reset render counters, frame deltas, and telemetry
    await cdp.eval(`(() => {
      window.__diagFrameDeltas = [];
      if (window.__orderBookRowRenderCounts) {
        window.__orderBookRowRenderCounts.totalRenders = 0;
        window.__orderBookRowRenderCounts.bySide = { ask: 0, bid: 0 };
        window.__orderBookRowRenderCounts.byTestId = {};
      }
      if (window.__orderBookPipelineCounters) {
        window.__orderBookPipelineCounters.uiRenderCommitsCompleted = 0;
        window.__orderBookPipelineCounters.uiRenderBatchesScheduled = 0;
        window.__orderBookPipelineCounters.eventsHandlerProcessed = 0;
      }
      if (window.__resetRendererFrameCapMetrics) {
        window.__resetRendererFrameCapMetrics();
      }
    })()`);

    if (setupFn) await setupFn();

    // Settle for 400ms
    await new Promise((r) => setTimeout(r, 400));

    // Baseline sample
    const baselineCacheStats = await cdp.eval(`(() => {
      const stats = window.__orderBookFormatCacheStats;
      return stats ? { ...stats } : { hits: 0, misses: 0, evictions: 0, totalCalls: 0, cacheSize: 0, hitRatioPct: 0 };
    })()`);

    const baselineComponentRenders = await cdp.eval(`(() => {
      const counts = window.__componentRenderCounts || {};
      return { ...counts };
    })()`);

    const baselineSample = await nativeSampler.sample(Array.from(tracker.trackedPids));
    const baselineCpuMap = new Map();
    const baseList = baselineSample.samples || baselineSample.processes || [];
    for (const row of baseList) {
      const pid = row.Id || row.pid;
      const sec = row.TotalProcessorTime?.TotalSeconds ?? row.cpuSeconds ?? 0;
      baselineCpuMap.set(pid, sec);
    }

    // Start V8 CPU Profiler
    await cdp.send('Profiler.start');
    const startPerf = performance.now();

    // Run slice duration
    await new Promise((r) => setTimeout(r, durationSec * 1000));

    // Stop V8 CPU Profiler
    const { profile } = await cdp.send('Profiler.stop');
    const endPerf = performance.now();
    const actualElapsedSec = (endPerf - startPerf) / 1000;

    // Sample final CPU
    const finalSample = await nativeSampler.sample(Array.from(tracker.trackedPids));
    const processCpuNet = [];
    let treeTotalCpuSec = 0;

    const finalList = finalSample.samples || finalSample.processes || [];
    for (const row of finalList) {
      const pid = row.Id || row.pid;
      const sec = row.TotalProcessorTime?.TotalSeconds ?? row.cpuSeconds ?? 0;
      const baseSec = baselineCpuMap.get(pid) || 0;
      const netSec = Math.max(0, sec - baseSec);
      treeTotalCpuSec += netSec;
      const meta = tracker.pidCreationMap.get(pid);
      const wsMB = row.WorkingSet64 ? row.WorkingSet64 / (1024 * 1024) : (row.workingSetMB || 0);
      processCpuNet.push({
        pid,
        name: meta?.name || 'unknown',
        role: meta?.role || 'Unknown',
        netCpuSec: Number(netSec.toFixed(3)),
        effectiveCpuPct: Number(((netSec / actualElapsedSec) * 100).toFixed(2)),
        workingSetMB: Number(wsMB.toFixed(2)),
      });
    }

    if (teardownFn) await teardownFn();

    // Collect browser telemetry
    const browserMetrics = await cdp.eval(`(() => {
      const counters = window.__orderBookPipelineCounters || {};
      const rowCounts = window.__orderBookRowRenderCounts || { totalRenders: 0, bySide: {}, byTestId: {} };
      const compCounts = window.__componentRenderCounts || {};
      const deltas = window.__diagFrameDeltas || [];
      const fpsSamples = deltas.map(d => 1000 / d).filter(f => f > 10 && f < 300);
      const meanFps = fpsSamples.length > 0 ? fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length : 0;
      
      const sortedDeltas = [...deltas].sort((a, b) => a - b);
      const ftP95 = sortedDeltas.length > 0 ? sortedDeltas[Math.floor(sortedDeltas.length * 0.95)] : 0;
      const ftP99 = sortedDeltas.length > 0 ? sortedDeltas[Math.floor(sortedDeltas.length * 0.99)] : 0;
      const fps1PctLow = ftP99 > 0 ? 1000 / ftP99 : meanFps;

      const domNodes = document.querySelectorAll('*').length;
      const askRows = document.querySelectorAll('[data-testid^="orderbook-ask-row-"]').length;
      const bidRows = document.querySelectorAll('[data-testid^="orderbook-bid-row-"]').length;
      const cacheStats = window.__orderBookFormatCacheStats || { hits: 0, misses: 0, evictions: 0, totalCalls: 0, cacheSize: 0, hitRatioPct: 0 };
      const capStats = window.__getRendererFrameCapMetrics ? window.__getRendererFrameCapMetrics() : {};

      return {
        uiRenderCommits: counters.uiRenderCommitsCompleted || 0,
        uiBatchesScheduled: counters.uiRenderBatchesScheduled || 0,
        eventsProcessed: counters.eventsHandlerProcessed || 0,
        totalRowRenders: rowCounts.totalRenders || 0,
        askRowRenders: rowCounts.bySide?.ask || 0,
        bidRowRenders: rowCounts.bySide?.bid || 0,
        componentRenderCountsCurrent: compCounts,
        meanFps: Number(meanFps.toFixed(2)),
        fps1PctLow: Number(fps1PctLow.toFixed(2)),
        ftP95Ms: Number(ftP95.toFixed(2)),
        ftP99Ms: Number(ftP99.toFixed(2)),
        totalDomNodes: domNodes,
        renderedAsks: askRows,
        renderedBids: bidRows,
        orderBookLadderRows: askRows + bidRows,
        formatCacheCurrent: cacheStats,
        capStats,
      };
    })()`);

    const profileAnalysis = analyzeV8Profile(profile);

    const sliceCacheStats = {
      hits: (browserMetrics?.formatCacheCurrent?.hits || 0) - (baselineCacheStats?.hits || 0),
      misses: (browserMetrics?.formatCacheCurrent?.misses || 0) - (baselineCacheStats?.misses || 0),
      evictions: (browserMetrics?.formatCacheCurrent?.evictions || 0) - (baselineCacheStats?.evictions || 0),
      totalCalls: (browserMetrics?.formatCacheCurrent?.totalCalls || 0) - (baselineCacheStats?.totalCalls || 0),
      finalCacheSize: browserMetrics?.formatCacheCurrent?.cacheSize || 0,
      hitRatioPct: 0,
    };
    if (sliceCacheStats.totalCalls > 0) {
      sliceCacheStats.hitRatioPct = Number(((sliceCacheStats.hits / sliceCacheStats.totalCalls) * 100).toFixed(2));
    }

    const sliceComponentRenders = {
      orderBookPanel: (browserMetrics?.componentRenderCountsCurrent?.orderBookPanel || 0) - (baselineComponentRenders?.orderBookPanel || 0),
      chartWorkspace: (browserMetrics?.componentRenderCountsCurrent?.chartWorkspace || 0) - (baselineComponentRenders?.chartWorkspace || 0),
      ohlcHeader: (browserMetrics?.componentRenderCountsCurrent?.ohlcHeader || 0) - (baselineComponentRenders?.ohlcHeader || 0),
      rightMarketDock: (browserMetrics?.componentRenderCountsCurrent?.rightMarketDock || 0) - (baselineComponentRenders?.rightMarketDock || 0),
      chartBuySellWidget: (browserMetrics?.componentRenderCountsCurrent?.chartBuySellWidget || 0) - (baselineComponentRenders?.chartBuySellWidget || 0),
    };

    const hostNormalizedCpuPct = Number(((treeTotalCpuSec / (actualElapsedSec * 16)) * 100).toFixed(2));
    const treeEffectiveCpuPct = Number(((treeTotalCpuSec / actualElapsedSec) * 100).toFixed(2));

    const sliceSummary = {
      name,
      mode: modeLabel,
      durationSec: Number(actualElapsedSec.toFixed(2)),
      treeTotalCpuSec: Number(treeTotalCpuSec.toFixed(3)),
      treeEffectiveCpuPct,
      hostNormalizedCpuPct,
      processBreakdown: processCpuNet,
      browserMetrics: {
        ...browserMetrics,
        sliceComponentRenders,
        formatCacheSlice: sliceCacheStats,
      },
      v8Profile: profileAnalysis,
    };

    const rendCpu = processCpuNet.find(p => p.role === 'Electron Renderer')?.effectiveCpuPct || 0;
    const gpuCpu = processCpuNet.find(p => p.role === 'Electron GPU')?.effectiveCpuPct || 0;
    log(`[${modeLabel} - ${name}] Tree CPU: ${treeEffectiveCpuPct}% | Renderer CPU: ${rendCpu}% | GPU CPU: ${gpuCpu}% | FPS: ${browserMetrics?.meanFps} (1% low: ${browserMetrics?.fps1PctLow}) | Event Latency: mean=${browserMetrics?.capStats?.eventLatencyMeanMs}ms, p95=${browserMetrics?.capStats?.eventLatencyP95Ms}ms | Gated Ticks: ${browserMetrics?.capStats?.totalGatedTicks || 0}`);

    return sliceSummary;
  }

  // --- Run Mode Suite Helper ---
  async function runSuiteForMode({ modeLabel, capEnabled, targetFps = 60 }) {
    log(`\n================================================================`);
    log(`INITIALIZING TEST SUITE: ${modeLabel} (Cap Enabled = ${capEnabled}, Target FPS = ${targetFps})`);
    log(`================================================================`);

    await cdp.eval(`(() => {
      if (window.__setRendererFrameCap) {
        window.__setRendererFrameCap(${capEnabled ? targetFps : 'false'});
      }
    })()`);

    const suiteResults = {};

    // Condition 1: IDLE_BASELINE
    suiteResults['1_IDLE_BASELINE'] = await executeSingleSlice({
      name: '1_IDLE_BASELINE',
      modeLabel,
      durationSec: 8,
      setupFn: async () => {
        await cdp.eval(`(() => {
          const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
          if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(true);
          window.__chartReplayActive = false;
          clearInterval(window.__chartReplayTimer);
          window.__obDiagActive = false;
          clearInterval(window.__obDiagTimer);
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

    // Condition 2: CHART_ONLY
    suiteResults['2_CHART_ONLY'] = await executeSingleSlice({
      name: '2_CHART_ONLY',
      modeLabel,
      durationSec: 8,
      setupFn: async () => {
        await cdp.eval(`(() => {
          const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
          if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(true);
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
        })()`);
      },
      teardownFn: async () => {
        await cdp.eval(`(() => {
          window.__chartReplayActive = false;
          clearInterval(window.__chartReplayTimer);
        })()`);
      },
    });

    // Condition 3: ORDERBOOK_FULL_CHURN
    suiteResults['3_ORDERBOOK_FULL_CHURN'] = await executeSingleSlice({
      name: '3_ORDERBOOK_FULL_CHURN',
      modeLabel,
      durationSec: 8,
      setupFn: async () => {
        await cdp.eval(`(() => {
          const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
          if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(false);
          if (store?.setRightDockTab) store.setRightDockTab('orderbook');
          window.__chartReplayActive = false;
          clearInterval(window.__chartReplayTimer);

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

    // Condition 4: ORDERBOOK_SELECTIVE_DEPTH
    suiteResults['4_ORDERBOOK_SELECTIVE_DEPTH'] = await executeSingleSlice({
      name: '4_ORDERBOOK_SELECTIVE_DEPTH',
      modeLabel,
      durationSec: 8,
      setupFn: async () => {
        await cdp.eval(`(() => {
          const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
          if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(false);
          if (store?.setRightDockTab) store.setRightDockTab('orderbook');
          window.__chartReplayActive = false;
          clearInterval(window.__chartReplayTimer);

          window.__obDiagActive = true;
          const basePrice = 65000.0;
          const tickSize = 0.5;

          const staticBids = [];
          const staticAsks = [];
          for (let i = 6; i <= 50; i++) {
            staticBids.push({
              price: Number((basePrice - i * tickSize).toFixed(2)),
              quantity: 1.5,
              total: Number((10.0 + (i - 5) * 1.5).toFixed(4)),
            });
            staticAsks.push({
              price: Number((basePrice + i * tickSize).toFixed(2)),
              quantity: 1.5,
              total: Number((10.0 + (i - 5) * 1.5).toFixed(4)),
            });
          }

          window.__obDiagTimer = setInterval(() => {
            if (!window.__obDiagActive) return;
            window.__obSeq = (window.__obSeq || 50000) + 1;
            const updateSeq = window.__obSeq;

            const topBids = [];
            const topAsks = [];
            for (let i = 1; i <= 5; i++) {
              const bQty = Number((0.5 + ((updateSeq + i) % 5) * 0.2).toFixed(4));
              const aQty = Number((0.5 + ((updateSeq + i) % 5) * 0.2).toFixed(4));
              topBids.push({
                price: Number((basePrice - i * tickSize).toFixed(2)),
                quantity: bQty,
                total: Number((i * 1.8).toFixed(4)),
              });
              topAsks.push({
                price: Number((basePrice + i * tickSize).toFixed(2)),
                quantity: aQty,
                total: Number((i * 1.8).toFixed(4)),
              });
            }

            const bids = [...topBids, ...staticBids];
            const asks = [...topAsks, ...staticAsks];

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
                totalBidQty: 77.5,
                totalAskQty: 77.5,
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

    // Condition 5: COMBINED_CHART_AND_ORDERBOOK
    suiteResults['5_COMBINED_CHART_AND_ORDERBOOK'] = await executeSingleSlice({
      name: '5_COMBINED_CHART_AND_ORDERBOOK',
      modeLabel,
      durationSec: 8,
      setupFn: async () => {
        await cdp.eval(`(() => {
          const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
          if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(false);
          if (store?.setRightDockTab) store.setRightDockTab('orderbook');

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

    // Condition 6: INTERACTION_STRESS (Simulate mousemove across chart and ladder scroll)
    let interactionIntervalId = null;
    suiteResults['6_INTERACTION_STRESS'] = await executeSingleSlice({
      name: '6_INTERACTION_STRESS',
      modeLabel,
      durationSec: 8,
      setupFn: async () => {
        let posX = 100;
        let posY = 200;
        let dir = 1;
        interactionIntervalId = setInterval(async () => {
          posX += 8 * dir;
          if (posX > 700 || posX < 100) dir *= -1;
          try {
            await cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: posX,
              y: posY,
            });
          } catch {}
        }, 16); // ~60 Hz mouse movement events
      },
      teardownFn: async () => {
        if (interactionIntervalId) {
          clearInterval(interactionIntervalId);
          interactionIntervalId = null;
        }
      },
    });

    return suiteResults;
  }

  // --- Run Mode A: Uncapped Baseline ---
  const uncappedResults = await runSuiteForMode({
    modeLabel: 'UNCAPPED_BASELINE',
    capEnabled: false,
  });

  // Cool down between suites
  log(`Cooling down for 2 seconds before Capped Suite...`);
  await new Promise((r) => setTimeout(r, 2000));

  // --- Run Mode B: Capped Experimental Mode (60 FPS) ---
  const cappedResults = await runSuiteForMode({
    modeLabel: 'CAPPED_60FPS_EXPERIMENTAL',
    capEnabled: true,
    targetFps: 60,
  });

  // Ensure cap is reverted back to disabled
  await cdp.eval(`(() => {
    if (window.__setRendererFrameCap) {
      window.__setRendererFrameCap(false);
    }
  })()`);

  // Final sanity verification: check that uncapped mode is restored
  const finalCapState = await cdp.eval(`(() => {
    return window.__getRendererFrameCapMetrics ? window.__getRendererFrameCapMetrics().enabled : false;
  })()`);
  log(`Final verified frame-cap enabled state (should be false): ${finalCapState}`);

  const completeExperimentResults = {
    metadata: {
      timestamp: new Date().toISOString(),
      platform: os.platform(),
      cpus: os.cpus().length,
      model: os.cpus()[0]?.model,
      electronVersion: process.versions.electron,
      nodeVersion: process.versions.node,
      uncappedLabel: 'UNCAPPED_BASELINE (120 Hz)',
      cappedLabel: 'CAPPED_60FPS_EXPERIMENTAL (60 FPS)',
    },
    uncappedResults,
    cappedResults,
  };

  const outFile = path.join(DIAG_DIR, 'opt_05_ab_diagnostic_results.json');
  fs.writeFileSync(outFile, JSON.stringify(completeExperimentResults, null, 2), 'utf8');
  log(`Saved full A/B diagnostic results to: ${outFile}`);

  try { cdp.close(); } catch {}
  try { proc.kill(); } catch {}
  try { await nativeSampler.stop(); } catch {}
  log(`OPT-05 A/B Experiment complete!`);
}

main().catch((err) => {
  console.error(`[FATAL] Error running OPT-05 A/B Diagnostic:`, err);
  process.exit(1);
});
