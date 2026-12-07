/**
 * NON-ACCEPTANCE DIAGNOSTIC SCRIPT: OPT-04
 * Subscription Isolation & Cross-Component Render Propagation Controlled Validation
 *
 * Runs controlled 8s slices under identical conditions to CPU-004, OPT-01, OPT-02 & OPT-03:
 * 1. 1_IDLE_BASELINE (workspace open, OrderBook collapsed)
 * 2. 2_CHART_ONLY (4 Hz candle updates, OrderBook collapsed)
 * 3. 3_ORDERBOOK_FULL_CHURN (25 Hz 50x50 Level-2 stream, Chart idle)
 * 4. 4_ORDERBOOK_SELECTIVE_DEPTH (Top 5 levels oscillate, levels 6-50 calm)
 * 5. 5_COMBINED_CHART_AND_ORDERBOOK (25 Hz L2 + 4 Hz Candle)
 *
 * Measures:
 * - Native Win32 per-process CPU (Renderer, GPU, Main, Backend)
 * - V8 CPU Profiler category breakdown and top functions
 * - Per-component React render counts:
 *     * orderBookPanel
 *     * chartWorkspace
 *     * ohlcHeader
 *     * rightMarketDock
 *     * chartBuySellWidget
 * - React commit counts and per-row render counts
 * - DOM node counts
 * - OrderBook formatting cache telemetry (hits, misses, evictions, totalCalls, cacheSize, hitRatioPct)
 * - Compositor FPS and rAF delta distributions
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
const DIAG_DIR = path.join(PROJECT_ROOT, 'docs', 'opt_04_diagnostic');
if (!fs.existsSync(DIAG_DIR)) {
  fs.mkdirSync(DIAG_DIR, { recursive: true });
}

const CDP_PORT = 9227;
const BENCHMARK_SESSION_ID = `opt04-diag-${Date.now()}`;
const BENCHMARK_SANDBOX_DIR = path.join(os.tmpdir(), BENCHMARK_SESSION_ID);
const BENCHMARK_DATA_DIR = path.join(BENCHMARK_SANDBOX_DIR, 'data');
const BENCHMARK_DB_PATH = path.join(BENCHMARK_DATA_DIR, 'market.sqlite3');
const TEMP_USER_DATA = path.join(BENCHMARK_SANDBOX_DIR, 'electron-user-data');

fs.mkdirSync(BENCHMARK_DATA_DIR, { recursive: true });
fs.mkdirSync(TEMP_USER_DATA, { recursive: true });

function log(msg) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] [OPT-04] ${msg}`);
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
    if (this.ws) {
      try { this.ws.close(); } catch {}
    }
  }
}

function analyzeV8Profile(profile) {
  const nodes = profile.nodes || [];
  const samples = profile.samples || [];
  const timeDeltas = profile.timeDeltas || [];

  const nodeMap = new Map();
  for (const node of nodes) {
    nodeMap.set(node.id, node);
  }

  const nodeSelfTimeUs = new Map();
  for (let i = 0; i < samples.length; i++) {
    const nodeId = samples[i];
    const delta = timeDeltas[i] || 0;
    nodeSelfTimeUs.set(nodeId, (nodeSelfTimeUs.get(nodeId) || 0) + delta);
  }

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

  if (
    lowerFn.includes('formatorderbooknumber') ||
    lowerFn.includes('orderbookformatcache') ||
    lowerUrl.includes('orderbookformatcache')
  ) {
    return 'FORMATTING_CACHE';
  }

  if (
    lowerUrl.includes('react') ||
    lowerFn.includes('reconcile') ||
    lowerFn.includes('commit') ||
    lowerFn.includes('workloop') ||
    lowerFn.includes('updatefunctioncomponent')
  ) {
    return 'REACT_RECONCILIATION';
  }

  if (
    lowerUrl.includes('orderbook') ||
    lowerFn.includes('orderbook') ||
    lowerFn.includes('orderbookrow') ||
    lowerFn.includes('virtualization') ||
    lowerFn.includes('displayasks') ||
    lowerFn.includes('displaybids')
  ) {
    return 'ORDERBOOK_COMPONENT';
  }

  if (
    lowerUrl.includes('chart') ||
    lowerUrl.includes('lightweight') ||
    lowerFn.includes('candle') ||
    lowerFn.includes('rendercurrentseries') ||
    lowerFn.includes('draw')
  ) {
    return 'CHART_ENGINE';
  }

  if (
    lowerFn.includes('style') ||
    lowerFn.includes('layout') ||
    lowerFn.includes('paint') ||
    lowerFn.includes('raf') ||
    lowerFn.includes('rafloop')
  ) {
    return 'BROWSER_LAYOUT_PAINT';
  }

  return 'OTHER_JAVASCRIPT';
}

async function main() {
  log('================================================================');
  log(' OPT-04: SUBSCRIPTION ISOLATION CONTROLLED VALIDATION');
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
      id: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      name: 'Bitcoin',
      provider: 'BINANCE',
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

  const discoveredMetadata = Array.from(tracker.pidCreationMap.values());
  log(`Identified process roles: ${JSON.stringify(discoveredMetadata.map(m => ({ pid: m.pid, name: m.name, role: m.role })))}`);

  const results = {};

  async function runDiagnosticSlice({ name, durationSec = 8, setupFn, teardownFn }) {
    log(`\n----------------------------------------------------------------`);
    log(`RUNNING TEST SLICE: ${name} (${durationSec}s)`);
    log(`----------------------------------------------------------------`);

    // Reset render counters and format cache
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
      window.__componentRenderCounts = window.__componentRenderCounts || {
        orderBookPanel: 0,
        chartWorkspace: 0,
        ohlcHeader: 0,
        rightMarketDock: 0,
        chartBuySellWidget: 0,
      };
    })()`);

    if (setupFn) await setupFn();

    // Settle for 500ms
    await new Promise((r) => setTimeout(r, 500));

    // Snapshot baseline telemetry
    const baselineCacheStats = await cdp.eval(`(() => {
      const stats = window.__orderBookFormatCacheStats;
      return stats ? { ...stats } : { hits: 0, misses: 0, evictions: 0, totalCalls: 0, cacheSize: 0, hitRatioPct: 0 };
    })()`);

    const baselineComponentRenders = await cdp.eval(`(() => {
      const counts = window.__componentRenderCounts || {};
      return { ...counts };
    })()`);

    // Baseline CPU sample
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

    // Browser metrics and format cache delta
    const browserMetrics = await cdp.eval(`(() => {
      const counters = window.__orderBookPipelineCounters || {};
      const rowCounts = window.__orderBookRowRenderCounts || { totalRenders: 0, bySide: {}, byTestId: {} };
      const compCounts = window.__componentRenderCounts || {};
      const deltas = window.__diagFrameDeltas || [];
      const fpsSamples = deltas.map(d => 1000 / d).filter(f => f > 10 && f < 300);
      const meanFps = fpsSamples.length > 0 ? fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length : 0;
      const domNodes = document.querySelectorAll('*').length;
      const askRows = document.querySelectorAll('[data-testid^="orderbook-ask-row-"]').length;
      const bidRows = document.querySelectorAll('[data-testid^="orderbook-bid-row-"]').length;
      const topAskSpacerH = document.querySelector('[data-testid="orderbook-asks-top-spacer"]')?.clientHeight || 0;
      const bottomAskSpacerH = document.querySelector('[data-testid="orderbook-asks-bottom-spacer"]')?.clientHeight || 0;
      const topBidSpacerH = document.querySelector('[data-testid="orderbook-bids-top-spacer"]')?.clientHeight || 0;
      const bottomBidSpacerH = document.querySelector('[data-testid="orderbook-bids-bottom-spacer"]')?.clientHeight || 0;
      const rawCacheStats = window.__orderBookFormatCacheStats || { hits: 0, misses: 0, evictions: 0, totalCalls: 0, cacheSize: 0, hitRatioPct: 0 };

      return {
        uiRenderCommits: counters.uiRenderCommitsCompleted || 0,
        uiBatchesScheduled: counters.uiRenderBatchesScheduled || 0,
        eventsProcessed: counters.eventsHandlerProcessed || 0,
        totalRowRenders: rowCounts.totalRenders || 0,
        askRowRenders: rowCounts.bySide?.ask || 0,
        bidRowRenders: rowCounts.bySide?.bid || 0,
        componentRenderCountsCurrent: compCounts,
        meanFps: Number(meanFps.toFixed(2)),
        totalDomNodes: domNodes,
        renderedAsks: askRows,
        renderedBids: bidRows,
        orderBookLadderRows: askRows + bidRows,
        spacers: {
          topAskSpacerH,
          bottomAskSpacerH,
          topBidSpacerH,
          bottomBidSpacerH,
        },
        formatCacheCurrent: rawCacheStats,
      };
    })()`);

    const finalRawStats = browserMetrics?.formatCacheCurrent || { hits: 0, misses: 0, evictions: 0, totalCalls: 0, cacheSize: 0 };
    const sliceCacheStats = {
      hits: Math.max(0, finalRawStats.hits - (baselineCacheStats?.hits || 0)),
      misses: Math.max(0, finalRawStats.misses - (baselineCacheStats?.misses || 0)),
      evictions: Math.max(0, finalRawStats.evictions - (baselineCacheStats?.evictions || 0)),
      totalCalls: Math.max(0, finalRawStats.totalCalls - (baselineCacheStats?.totalCalls || 0)),
      finalCacheSize: finalRawStats.cacheSize || 0,
      hitRatioPct: 0,
    };
    if (sliceCacheStats.totalCalls > 0) {
      sliceCacheStats.hitRatioPct = Number(((sliceCacheStats.hits / sliceCacheStats.totalCalls) * 100).toFixed(2));
    }

    const currentCompRenders = browserMetrics?.componentRenderCountsCurrent || {};
    const sliceComponentRenders = {
      orderBookPanel: Math.max(0, (currentCompRenders.orderBookPanel || 0) - (baselineComponentRenders?.orderBookPanel || 0)),
      chartWorkspace: Math.max(0, (currentCompRenders.chartWorkspace || 0) - (baselineComponentRenders?.chartWorkspace || 0)),
      ohlcHeader: Math.max(0, (currentCompRenders.ohlcHeader || 0) - (baselineComponentRenders?.ohlcHeader || 0)),
      rightMarketDock: Math.max(0, (currentCompRenders.rightMarketDock || 0) - (baselineComponentRenders?.rightMarketDock || 0)),
      chartBuySellWidget: Math.max(0, (currentCompRenders.chartBuySellWidget || 0) - (baselineComponentRenders?.chartBuySellWidget || 0)),
    };

    const v8Analysis = analyzeV8Profile(profile);

    const sliceSummary = {
      name,
      durationSec: Number(actualElapsedSec.toFixed(2)),
      treeTotalCpuSec: Number(treeTotalCpuSec.toFixed(3)),
      treeEffectiveCpuPct: Number(((treeTotalCpuSec / actualElapsedSec) * 100).toFixed(2)),
      hostNormalizedCpuPct: Number((((treeTotalCpuSec / actualElapsedSec) * 100) / tracker.logicalCores).toFixed(2)),
      processBreakdown: processCpuNet,
      browserMetrics: {
        ...browserMetrics,
        sliceComponentRenders,
        formatCacheSlice: sliceCacheStats,
      },
      v8CategoryBreakdown: v8Analysis.categoryTotals,
      topFunctions: v8Analysis.topFunctions?.slice(0, 15),
    };

    const rendCpu = processCpuNet.find(p => p.role === 'Electron Renderer')?.effectiveCpuPct || 0;
    log(`[${name} RESULTS] Tree CPU: ${sliceSummary.treeEffectiveCpuPct}% | Renderer CPU: ${rendCpu}% | Commits: ${browserMetrics?.uiRenderCommits} | Component Renders: OBPanel=${sliceComponentRenders.orderBookPanel}, Dock=${sliceComponentRenders.rightMarketDock}, OHLC=${sliceComponentRenders.ohlcHeader}, ChartWS=${sliceComponentRenders.chartWorkspace} | Ladder Rows: ${browserMetrics?.orderBookLadderRows} | Cache Hits: ${sliceCacheStats.hits} | Misses: ${sliceCacheStats.misses} | Hit Ratio: ${sliceCacheStats.hitRatioPct}% | FPS: ${browserMetrics?.meanFps}`);
    results[name] = sliceSummary;
  }

  // =========================================================================
  // CONDITION 1: IDLE BASELINE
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
  // CONDITION 2: CHART ONLY (4 Hz candle updates, OrderBook collapsed)
  // =========================================================================
  await runDiagnosticSlice({
    name: '2_CHART_ONLY',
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
              instrumentId: 'BINANCE:SPOT:BTCUSDT',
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
  // CONDITION 3: ORDERBOOK FULL CHURN (50x50 Level-2 stream at 25 Hz, all levels update, Chart idle)
  // =========================================================================
  await runDiagnosticSlice({
    name: '3_ORDERBOOK_FULL_CHURN',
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
              instrumentId: 'BINANCE:SPOT:BTCUSDT',
              symbol: 'BTCUSDT',
              provider: 'BINANCE',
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
  // CONDITION 4: ORDERBOOK SELECTIVE DEPTH (Top 5 levels oscillate, levels 6-50 stable, Chart idle)
  // =========================================================================
  await runDiagnosticSlice({
    name: '4_ORDERBOOK_SELECTIVE_DEPTH',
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

        // Precalculate stable outer book levels 6-50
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

          // Only top 5 levels fluctuate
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
              instrumentId: 'BINANCE:SPOT:BTCUSDT',
              symbol: 'BTCUSDT',
              provider: 'BINANCE',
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

  // =========================================================================
  // CONDITION 5: COMBINED CHART + ORDERBOOK (Rev11 Benchmark Configuration)
  // =========================================================================
  await runDiagnosticSlice({
    name: '5_COMBINED_CHART_AND_ORDERBOOK',
    durationSec: 8,
    setupFn: async () => {
      await cdp.eval(`(() => {
        const store = (window.__APP_STORE__ || window.__appStore)?.getState?.();
        if (store?.setWatchlistCollapsed) store.setWatchlistCollapsed(false);
        if (store?.setRightDockTab) store.setRightDockTab('orderbook');

        // Start chart ticks at 4 Hz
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
              instrumentId: 'BINANCE:SPOT:BTCUSDT',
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

        // Start 25 Hz orderbook stream
        window.__obDiagActive = true;
        let obPrice = 65000.0;
        const tickSize = 0.5;
        window.__obDiagTimer = setInterval(() => {
          if (!window.__obDiagActive) return;
          window.__obSeq = (window.__obSeq || 50000) + 1;
          const updateSeq = window.__obSeq;
          obPrice += (Math.random() - 0.5) * 0.25;
          const bids = [];
          const asks = [];
          let cumBid = 0;
          let cumAsk = 0;
          for (let i = 1; i <= 50; i++) {
            const bp = Number((obPrice - i * tickSize).toFixed(2));
            const ap = Number((obPrice + i * tickSize).toFixed(2));
            const qtyNoise = ((updateSeq + i) % 7) * 0.15;
            const bQty = Number((0.5 + qtyNoise).toFixed(4));
            const aQty = Number((0.5 + qtyNoise).toFixed(4));
            cumBid = Number((cumBid + bQty).toFixed(4));
            cumAsk = Number((cumAsk + aQty).toFixed(4));
            bids.push({ price: bp, quantity: bQty, total: cumBid });
            asks.push({ price: ap, quantity: aQty, total: cumAsk });
          }
          window.insiderview?.stream?.dispatchStreamEvent?.({
            type: 'live_orderbook_update',
            isBenchmark: true,
            seq: updateSeq,
            timestampMs: Date.now(),
            payload: {
              isBenchmark: true,
              instrumentId: 'BINANCE:SPOT:BTCUSDT',
              symbol: 'BTCUSDT',
              provider: 'BINANCE',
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

  // Save diagnostic output
  const outputPath = path.join(DIAG_DIR, 'opt_04_diagnostic_results.json');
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
