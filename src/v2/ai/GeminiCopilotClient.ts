/**
 * Streaming SSE client for `POST /api/v2/ai/analyze` with AbortController cancellation
 * and automatic chart/position/backtest context attachment.
 */

import {
  AiAnalyzeRequest,
  AiSseEvent,
  BacktestRunResult,
} from '../types/backtestAi';
import { CanonicalUtcCandle } from '../types/marketSync';
import { TradingAccount, TradingPosition } from '../types/trading';
import { FetchLike } from '../backtest/BacktestClient';

export interface CopilotAnalyzeCallbacks {
  onContext?: (event: Extract<AiSseEvent, { type: 'context' }>) => void;
  onChunk?: (textDelta: string, accumulatedText: string) => void;
  onDone?: () => void;
  onError?: (code: string, message: string) => void;
}

export interface ClientChartContextInput {
  instrumentId: string;
  timeframe: string;
  prompt: string;
  candles?: readonly CanonicalUtcCandle[];
  positions?: readonly TradingPosition[];
  account?: TradingAccount | null;
  backtestResult?: BacktestRunResult | null;
  sessionId?: string;
}

export class GeminiCopilotClient {
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private activeAbortController: AbortController | null = null;

  constructor(options?: { baseUrl?: string; fetchFn?: FetchLike }) {
    this.baseUrl = (options?.baseUrl ?? '').replace(/\/+$/, '');
    this.fetchFn =
      options?.fetchFn ??
      ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
  }

  public cancelActiveRequest(): void {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
  }

  public buildAnalyzePayload(input: ClientChartContextInput): AiAnalyzeRequest {
    const cleanInst = input.instrumentId.trim().toUpperCase();
    const btSummary = input.backtestResult
      ? {
          instrument_id: input.backtestResult.instrument_id,
          timeframe: input.backtestResult.timeframe,
          ...input.backtestResult.metrics,
        }
      : null;

    // Include lightweight client-side candle & position count metadata cleanly inside request
    const openPosCount = (input.positions ?? []).filter(
      (p) => p.status === 'OPEN' && p.instrumentId === cleanInst,
    ).length;
    const suffixParts: string[] = [];
    if (input.candles && input.candles.length > 0) {
      const latest = input.candles[input.candles.length - 1];
      suffixParts.push(`clientLatestClose=${latest.close}`);
    }
    if (openPosCount > 0) {
      suffixParts.push(`clientOpenPositions=${openPosCount}`);
    }
    if (input.account) {
      suffixParts.push(`clientEquity=${input.account.equity}`);
    }
    const promptWithHint =
      suffixParts.length > 0
        ? `${input.prompt.trim()} [context: ${suffixParts.join(', ')}]`
        : input.prompt.trim();

    return {
      instrument_id: cleanInst,
      timeframe: input.timeframe.trim(),
      prompt: promptWithHint,
      candle_limit: input.candles ? Math.max(5, Math.min(500, input.candles.length)) : 60,
      account_id: input.account?.accountId ?? 'default',
      session_id: input.sessionId ?? 'default_session',
      backtest_summary: btSummary,
    };
  }

  public async streamAnalysis(
    input: ClientChartContextInput,
    callbacks: CopilotAnalyzeCallbacks = {},
    externalSignal?: AbortSignal,
  ): Promise<string> {
    this.cancelActiveRequest();
    const controller = new AbortController();
    this.activeAbortController = controller;

    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const payload = this.buildAnalyzePayload(input);
    let resp: Response;
    try {
      resp = await this.fetchFn(`${this.baseUrl}/api/v2/ai/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
      throw err;
    }

    if (!resp.ok) {
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
      const textErr = await resp.text();
      callbacks.onError?.('HTTP_ERROR', `HTTP ${resp.status}: ${textErr}`);
      throw new Error(`AI analyze failed (${resp.status}): ${textErr}`);
    }

    if (!resp.body) {
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
      throw new Error('AI analyze response missing SSE ReadableStream body');
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let accumulated = '';

    const processEventBlock = (rawEvent: string) => {
      for (const line of rawEvent.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const jsonText = line.slice(5).trim();
        if (!jsonText) continue;
        let evt: AiSseEvent;
        try {
          evt = JSON.parse(jsonText) as AiSseEvent;
        } catch {
          continue;
        }

        if (evt.type === 'context') {
          callbacks.onContext?.(evt);
        } else if (evt.type === 'chunk') {
          accumulated += evt.text;
          callbacks.onChunk?.(evt.text, accumulated);
        } else if (evt.type === 'error') {
          callbacks.onError?.(evt.code, evt.message);
        } else if (evt.type === 'done') {
          callbacks.onDone?.();
        }
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        // Handle both LF (\n\n) and CRLF (\r\n\r\n) SSE event delimiters
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';
        for (const rawEvent of parts) {
          if (rawEvent.trim()) processEventBlock(rawEvent);
        }
      }
      if (buffer.trim()) {
        processEventBlock(buffer);
      }
    } finally {
      reader.releaseLock();
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }

    return accumulated;
  }
}
