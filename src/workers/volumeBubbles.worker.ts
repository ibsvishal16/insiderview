import {
  computeInstitutionalVolumeBubbles,
  type ComputeBubblesInput,
  type InstitutionalBubbleEngineResult,
} from '../chart-engine/institutional-volume-bubbles';

export interface VolumeBubblesWorkerRequest {
  requestId: number;
  payload: ComputeBubblesInput;
}

export interface VolumeBubblesWorkerResponse {
  requestId: number;
  result: InstitutionalBubbleEngineResult;
}

self.onmessage = (event: MessageEvent<VolumeBubblesWorkerRequest>) => {
  const { requestId, payload } = event.data;
  try {
    const result = computeInstitutionalVolumeBubbles(payload);
    const response: VolumeBubblesWorkerResponse = { requestId, result };
    self.postMessage(response);
  } catch {
    const fallback: VolumeBubblesWorkerResponse = {
      requestId,
      result: {
        resolvedMode: 'swing',
        dataTier: 'OHLC_EFFORT',
        bubbles: [],
        totalBarsScanned: 0,
        pCutoffValue: 0,
        p99Value: 0,
      },
    };
    self.postMessage(fallback);
  }
};
