/**
 * Dedicated Off-Main-Thread Web Worker for Institutional Orderflow & Chart Compute.
 *
 * Keeps the main Electron Canvas2D thread free for 60-120 FPS rendering across
 * multi-chart layouts while computing Footprint Imbalances, Volume/Delta Profiles,
 * and high-depth Renko Brick series in parallel.
 */

import {
  buildRenkoBricksKernel,
  computeVolumeProfileKernel,
  scanFootprintImbalancesKernel,
  type WorkerFootprintCandleInput,
  type WorkerProfileCandleInput,
  type WorkerRenkoCandleInput,
} from './orderflow-kernels';

export type OrderflowWorkerRequest =
  | {
      id: number;
      op: 'scanFootprintImbalances';
      laneKey?: string;
      payload: {
        candles: readonly WorkerFootprintCandleInput[];
        imbalanceRatioPct: number;
        minImbalanceVolume: number;
        stackedMinCount: number;
      };
    }
  | {
      id: number;
      op: 'computeVolumeProfile';
      laneKey?: string;
      payload: {
        candles: readonly WorkerProfileCandleInput[];
        rowCount?: number;
        valueAreaPct?: number;
      };
    }
  | {
      id: number;
      op: 'buildRenkoBricks';
      laneKey?: string;
      payload: {
        candles: readonly WorkerRenkoCandleInput[];
        brickSize: number;
        maxBricks?: number;
      };
    };

export type OrderflowWorkerResponse =
  | { id: number; ok: true; result: unknown; durationMs: number }
  | { id: number; ok: false; error: string; durationMs: number; cancelled?: boolean };

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<OrderflowWorkerRequest>) => void) | null;
  postMessage: (msg: OrderflowWorkerResponse) => void;
};

interface QueuedTask {
  lane: string;
  seq: number;
  req: OrderflowWorkerRequest;
}

const latestSeqByLane = new Map<string, number>();
const queuedByLane = new Map<string, QueuedTask>();
let nextSeq = 0;
let drainScheduled = false;

function getLaneKey(req: OrderflowWorkerRequest): string {
  const customLane = typeof req.laneKey === 'string' && req.laneKey.trim().length > 0 ? req.laneKey.trim() : '';
  return customLane ? `${req.op}:${customLane}` : req.op;
}

function postSuperseded(id: number, durationMs = 0): void {
  workerScope.postMessage({
    id,
    ok: false,
    cancelled: true,
    error: 'Superseded by newer request',
    durationMs,
  });
}

function executeRequest(req: OrderflowWorkerRequest): unknown {
  switch (req.op) {
    case 'scanFootprintImbalances':
      return scanFootprintImbalancesKernel(req.payload);
    case 'computeVolumeProfile':
      return computeVolumeProfileKernel(req.payload);
    case 'buildRenkoBricks':
      return buildRenkoBricksKernel(req.payload);
    default:
      throw new Error(`Unknown worker op: ${String((req as { op?: unknown }).op)}`);
  }
}

function scheduleDrain(): void {
  if (drainScheduled || queuedByLane.size === 0) return;
  drainScheduled = true;
  setTimeout(drainNextQueuedTask, 0);
}

function drainNextQueuedTask(): void {
  drainScheduled = false;
  const firstEntry = queuedByLane.entries().next();
  if (firstEntry.done) return;

  const [lane, task] = firstEntry.value;
  queuedByLane.delete(lane);

  // Yield between lanes via macrotask so newer burst requests can supersede waiting lanes first
  if (queuedByLane.size > 0) {
    scheduleDrain();
  }

  if (latestSeqByLane.get(lane) !== task.seq) {
    postSuperseded(task.req.id, 0);
    return;
  }

  const t0 = performance.now();
  try {
    const result = executeRequest(task.req);
    const durationMs = Number((performance.now() - t0).toFixed(2));
    if (latestSeqByLane.get(lane) !== task.seq) {
      postSuperseded(task.req.id, durationMs);
      return;
    }
    workerScope.postMessage({
      id: task.req.id,
      ok: true,
      result,
      durationMs,
    });
  } catch (err) {
    const durationMs = Number((performance.now() - t0).toFixed(2));
    if (latestSeqByLane.get(lane) !== task.seq) {
      postSuperseded(task.req.id, durationMs);
      return;
    }
    workerScope.postMessage({
      id: task.req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      durationMs,
    });
  }
}

workerScope.onmessage = (ev: MessageEvent<OrderflowWorkerRequest>) => {
  const req = ev.data;
  if (!req || typeof req.id !== 'number') return;

  const lane = getLaneKey(req);
  const seq = ++nextSeq;
  latestSeqByLane.set(lane, seq);

  const prior = queuedByLane.get(lane);
  if (prior) {
    postSuperseded(prior.req.id, 0);
  }
  queuedByLane.set(lane, { lane, seq, req });
  scheduleDrain();
};
