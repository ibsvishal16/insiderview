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
    let data: Record<string, unknown> | null = null;
    let parseFailed = false;
    if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>;
        } else {
          parseFailed = true;
        }
      } catch {
        parseFailed = true;
      }
    }

    if (!resp.ok) {
      const rawErr = data?.error;
      if (typeof rawErr === 'string' && rawErr.trim()) {
        throw new BacktestClientError('BACKTEST_ERROR', rawErr.trim(), resp.status);
      }
      const errObj =
        rawErr && typeof rawErr === 'object'
          ? (rawErr as Record<string, unknown>)
          : {};
      throw new BacktestClientError(
        String(errObj.code ?? (parseFailed ? 'INVALID_RESPONSE' : 'BACKTEST_ERROR')),
        String(
          errObj.message ??
            (parseFailed
              ? `Backtest service returned non-JSON response (HTTP ${resp.status})`
              : `Backtest failed with HTTP ${resp.status}`),
        ),
        resp.status,
      );
    }

    if (parseFailed || !data) {
      throw new BacktestClientError(
        'INVALID_RESPONSE',
        `Backtest service returned invalid or empty JSON response (HTTP ${resp.status})`,
        resp.status,
      );
    }

    const metricsObj = data.metrics;
    if (
      !metricsObj ||
      typeof metricsObj !== 'object' ||
      !Array.isArray(data.equity_curve) ||
      !Array.isArray(data.trades)
    ) {
      throw new BacktestClientError(
        'INVALID_RESPONSE',
        'Backtest response is missing required metrics, equity_curve, or trades fields.',
        resp.status,
      );
    }

    return data as unknown as BacktestRunResult;
  }
}
