/**
 * Dedicated Off-Main-Thread Compute Worker (`electron/workers/compute-worker.ts`).
 *
 * Isolates CPU-intensive orderflow binning, multi-symbol scanner ranking, and
 * heavy payload parsing onto a Node `worker_threads` thread so Electron's Main
 * process event loop stays responsive (< 10ms p95 lag) during live market bursts.
 */

import { parentPort } from 'node:worker_threads';

export interface ComputeWorkerRequest {
  id: number;
  type: 'ping' | 'aggregate_ticks_to_bins' | 'rank_scanner_rows';
  payload?: Record<string, unknown>;
}

export interface ComputeWorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
  durationMs: number;
}

export interface RawTickBinInput {
  price: number;
  qty: number;
  side: string;
}

export interface AggregatedPriceBin {
  priceLevel: number;
  bidVolume: number;
  askVolume: number;
  unclassifiedVolume: number;
  totalVolume: number;
  delta: number;
  tradeCount: number;
}

/**
 * Pure CPU-bound tick-to-price-bin aggregator (usable both inside worker and as inline fallback).
 */
export function aggregateTicksToBins(
  ticks: readonly RawTickBinInput[],
  tickSize: number,
): AggregatedPriceBin[] {
  const safeStep = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
  const bins = new Map<number, AggregatedPriceBin>();

  for (let i = 0; i < ticks.length; i += 1) {
    const t = ticks[i];
    const price = Number(t.price);
    const qty = Number(t.qty);
    if (!Number.isFinite(price) || !Number.isFinite(qty) || qty <= 0) continue;

    const bucketIdx = Math.floor(price / safeStep + 1e-9);
    const level = Math.round(bucketIdx * safeStep * 1e8) / 1e8;
    let entry = bins.get(bucketIdx);
    if (!entry) {
      entry = {
        priceLevel: level,
        bidVolume: 0,
        askVolume: 0,
        unclassifiedVolume: 0,
        totalVolume: 0,
        delta: 0,
        tradeCount: 0,
      };
      bins.set(bucketIdx, entry);
    }

    const sideUpper = String(t.side ?? '').toUpperCase();
    if (sideUpper === 'BUY' || sideUpper === 'ASK') {
      entry.askVolume += qty;
      entry.delta += qty;
    } else if (sideUpper === 'SELL' || sideUpper === 'BID') {
      entry.bidVolume += qty;
      entry.delta -= qty;
    } else {
      entry.unclassifiedVolume += qty;
    }
    entry.totalVolume += qty;
    entry.tradeCount += 1;
  }

  const out = Array.from(bins.values());
  out.sort((a, b) => a.priceLevel - b.priceLevel);
  return out;
}

export function rankScannerRows(
  rows: readonly Record<string, unknown>[],
  sortKey: string,
  direction: 'asc' | 'desc',
  limit: number,
): Record<string, unknown>[] {
  const dir = direction === 'asc' ? 1 : -1;
  const copy = rows.slice();
  copy.sort((a, b) => {
    const av = Number(a[sortKey] ?? 0);
    const bv = Number(b[sortKey] ?? 0);
    const safeA = Number.isFinite(av) ? av : 0;
    const safeB = Number.isFinite(bv) ? bv : 0;
    return (safeA - safeB) * dir;
  });
  return limit > 0 ? copy.slice(0, limit) : copy;
}

export function executeComputeTask(
  type: ComputeWorkerRequest['type'],
  payload?: Record<string, unknown>,
): unknown {
  if (type === 'ping') {
    const mem = process.memoryUsage();
    return {
      pong: true,
      uptimeSec: Math.round(process.uptime()),
      rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
    };
  }
  if (type === 'aggregate_ticks_to_bins') {
    const ticks = Array.isArray(payload?.ticks) ? (payload.ticks as RawTickBinInput[]) : [];
    const tickSize = Number(payload?.tickSize ?? 0.01);
    return aggregateTicksToBins(ticks, tickSize);
  }
  if (type === 'rank_scanner_rows') {
    const rows = Array.isArray(payload?.rows) ? (payload.rows as Record<string, unknown>[]) : [];
    const sortKey = String(payload?.sortKey ?? 'changePercent');
    const direction = payload?.direction === 'asc' ? 'asc' : 'desc';
    const limit = Number(payload?.limit ?? 50);
    return rankScannerRows(rows, sortKey, direction, limit);
  }
  throw new Error(`Unknown compute worker task: ${String(type)}`);
}

if (parentPort) {
  parentPort.on('message', (req: ComputeWorkerRequest) => {
    const started = performance.now();
    try {
      const result = executeComputeTask(req.type, req.payload);
      const response: ComputeWorkerResponse = {
        id: req.id,
        ok: true,
        result,
        durationMs: Math.round((performance.now() - started) * 100) / 100,
      };
      parentPort?.postMessage(response);
    } catch (err) {
      const response: ComputeWorkerResponse = {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Math.round((performance.now() - started) * 100) / 100,
      };
      parentPort?.postMessage(response);
    }
  });
}
