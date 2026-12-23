/**
 * Typed client for `POST /api/v2/backtest/run` returning strategy metrics, equity curve,
 * and chart trade-marker overlays.
 */

import { BacktestRunRequest, BacktestRunResult, TradeMarker } from '../types/backtestAi';

export class BacktestClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus: number,
  ) {
    super(message);
    this.name = 'BacktestClientError';
  }
}

export interface ChartMarkerOverlay {
  timeMs: number;
  position: 'belowBar' | 'aboveBar';
  shape: 'arrowUp' | 'arrowDown';
  color: string;
  text: string;
  price: number;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function toChartMarkerOverlays(markers: readonly TradeMarker[]): ChartMarkerOverlay[] {
  return markers.map((m) => {
    const isBuy = m.side === 'BUY';
    return {
      timeMs: m.timestamp_ms,
      position: isBuy ? 'belowBar' : 'aboveBar',
      shape: isBuy ? 'arrowUp' : 'arrowDown',
      color: isBuy ? '#26a69a' : '#ef5350',
      text: `${m.side} (${m.reason})`,
      price: m.price,
    };
  });
}

export class BacktestClient {
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;

  constructor(options?: { baseUrl?: string; fetchFn?: FetchLike }) {
    this.baseUrl = (options?.baseUrl ?? '').replace(/\/+$/, '');
    this.fetchFn =
      options?.fetchFn ??
      ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
  }

  public async runBacktest(
    request: BacktestRunRequest,
    signal?: AbortSignal,
  ): Promise<BacktestRunResult> {
    const resp = await this.fetchFn(`${this.baseUrl}/api/v2/backtest/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    });

    const rawText = await resp.text();
    let data: Record<string, unknown> = {};
    if (rawText.trim()) {
      try {
        data = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        data = {
          error: {
            code: 'INVALID_RESPONSE',
            message: `Backtest service returned non-JSON response (HTTP ${resp.status})`,
          },
        };
      }
    }
    if (!resp.ok) {
      const errObj = (data.error as Record<string, unknown> | undefined) ?? {};
      throw new BacktestClientError(
        String(errObj.code ?? 'BACKTEST_ERROR'),
        String(errObj.message ?? `Backtest failed with HTTP ${resp.status}`),
        resp.status,
      );
    }
    return data as unknown as BacktestRunResult;
  }
}
