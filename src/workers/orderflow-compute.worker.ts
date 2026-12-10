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
      payload: {
        candles: readonly WorkerProfileCandleInput[];
        rowCount?: number;
        valueAreaPct?: number;
      };
    }
  | {
      id: number;
      op: 'buildRenkoBricks';
      payload: {
        candles: readonly WorkerRenkoCandleInput[];
        brickSize: number;
        maxBricks?: number;
      };
    };

export type OrderflowWorkerResponse =
  | { id: number; ok: true; result: unknown; durationMs: number }
  | { id: number; ok: false; error: string; durationMs: number };

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<OrderflowWorkerRequest>) => void) | null;
  postMessage: (msg: OrderflowWorkerResponse) => void;
};

workerScope.onmessage = (ev: MessageEvent<OrderflowWorkerRequest>) => {
  const req = ev.data;
  if (!req || typeof req.id !== 'number') return;
  const t0 = performance.now();
  try {
    let result: unknown;
    switch (req.op) {
      case 'scanFootprintImbalances':
        result = scanFootprintImbalancesKernel(req.payload);
        break;
      case 'computeVolumeProfile':
        result = computeVolumeProfileKernel(req.payload);
        break;
      case 'buildRenkoBricks':
        result = buildRenkoBricksKernel(req.payload);
        break;
      default:
        throw new Error(`Unknown worker op: ${String((req as { op?: unknown }).op)}`);
    }
    workerScope.postMessage({
      id: req.id,
      ok: true,
      result,
      durationMs: Number((performance.now() - t0).toFixed(2)),
    });
  } catch (err) {
    workerScope.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Number((performance.now() - t0).toFixed(2)),
    });
  }
};
