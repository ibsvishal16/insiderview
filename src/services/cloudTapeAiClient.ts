/**
 * Client for Insiderview's isolated Market-Tape-Only Cloudflare Workers AI endpoints:
 *  - GET  /api/ai/quota
 *  - POST /api/ai/tape
 *
 * Proactively refreshes expiring 1h JWTs via `sharedCloudSyncClient.ensureFreshAccessToken()`
 * so authenticated users always hit their per-account quota and paid credits wallet, and
 * enforces strict request timeouts + AbortSignal forwarding.
 */

import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from './cloudSyncClient';
import type { ClientMarketTapeSnapshot } from '../utils/marketTapeSnapshot';

export interface CloudTapeAiQuota {
  dailyUsed: number;
  dailyLimit: number;
  dailyRemaining: number;
  paidCredits: number;
  dayUtc: string;
  resetsAtUtc: string;
}

export interface CloudTapeAiResponse {
  ok: boolean;
  reply?: string;
  modelUsed?: string;
  consumedFrom?: 'free_daily' | 'paid_credit' | 'none';
  blockedBySecurity?: boolean;
  securityCategory?: string | null;
  quotaExceeded?: boolean;
  rateLimited?: boolean;
  aiUnavailable?: boolean;
  quota?: CloudTapeAiQuota;
  error?: string;
}

export interface CloudStrategyCoderResponse {
  ok: boolean;
  code?: string;
  reply?: string;
  modelUsed?: string;
  consumedFrom?: 'free_daily' | 'paid_credit' | 'none';
  blockedBySecurity?: boolean;
  securityCategory?: string | null;
  quotaExceeded?: boolean;
  rateLimited?: boolean;
  aiUnavailable?: boolean;
  quota?: CloudTapeAiQuota;
  error?: string;
}

export interface CloudVoiceTranscribeResponse {
  ok: boolean;
  text?: string;
  blockedBySecurity?: boolean;
  rateLimited?: boolean;
  aiUnavailable?: boolean;
  error?: string;
}

const QUOTA_TIMEOUT_MS = 5_000;
const TAPE_AI_FAST_TIMEOUT_MS = 16_000;
const TAPE_AI_DEEP_TIMEOUT_MS = 24_000;
const STRATEGY_AI_TIMEOUT_MS = 22_000;
const VOICE_TRANSCRIBE_TIMEOUT_MS = 22_000;

function getWorkerBaseUrl(): string {
  const st = sharedCloudSyncClient.getState();
  return (st.serverUrl || DEFAULT_CLOUD_SYNC_URL).trim().replace(/\/+$/, '');
}

async function buildAuthHeaders(
  includeJsonContentType: boolean,
  forceRefresh = false,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  const st = sharedCloudSyncClient.getState();
  if (st.deviceId) {
    headers['X-Device-Id'] = st.deviceId;
  }
  let token: string | null = null;
  if (st.token || st.refreshToken) {
    try {
      if (forceRefresh && st.refreshToken) {
        const refreshed = await sharedCloudSyncClient.refreshSession();
        token = refreshed ? sharedCloudSyncClient.getState().token : null;
      } else {
        token = await sharedCloudSyncClient.ensureFreshAccessToken();
      }
    } catch {
      token = forceRefresh ? null : st.token || null;
    }
  }
  if (typeof token === 'string' && token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

function createTimedSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

export async function fetchCloudTapeAiQuota(externalSignal?: AbortSignal): Promise<{
  ok: boolean;
  aiAvailable: boolean;
  quota?: CloudTapeAiQuota;
}> {
  if (externalSignal?.aborted) return { ok: false, aiAvailable: false };
  const base = getWorkerBaseUrl();
  let headers = await buildAuthHeaders(false);
  if (externalSignal?.aborted) return { ok: false, aiAvailable: false };

  const attempt = async (hdrs: Record<string, string>) => {
    const { signal, cleanup } = createTimedSignal(QUOTA_TIMEOUT_MS, externalSignal);
    try {
      return await fetch(`${base}/api/ai/quota`, {
        method: 'GET',
        headers: hdrs,
        signal,
      });
    } finally {
      cleanup();
    }
  };

  try {
    let res = await attempt(headers);
    if (res.status === 401 && sharedCloudSyncClient.getState().refreshToken && !externalSignal?.aborted) {
      headers = await buildAuthHeaders(false, true);
      if (!externalSignal?.aborted) {
        res = await attempt(headers);
      }
    }
    if (!res.ok) return { ok: false, aiAvailable: false };
    const json = (await res.json()) as {
      ok?: boolean;
      aiAvailable?: boolean;
      quota?: CloudTapeAiQuota;
    };
    return {
      ok: Boolean(json?.ok),
      aiAvailable: Boolean(json?.aiAvailable),
      quota: json?.quota,
    };
  } catch {
    return { ok: false, aiAvailable: false };
  }
}

export async function requestCloudTapeAiAnalysis(params: {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  tapeSnapshot: ClientMarketTapeSnapshot;
  depth?: 'fast' | 'deep';
  signal?: AbortSignal;
}): Promise<CloudTapeAiResponse> {
  if (params.signal?.aborted) {
    return { ok: false, error: 'Request cancelled.' };
  }
  const base = getWorkerBaseUrl();
  let headers = await buildAuthHeaders(true);
  if (params.signal?.aborted) {
    return { ok: false, error: 'Request cancelled.' };
  }

  const payloadBody = JSON.stringify({
    message: params.message,
    history: (params.history || []).slice(-4),
    tapeSnapshot: params.tapeSnapshot,
    depth: params.depth === 'deep' ? 'deep' : 'fast',
  });

  const tapeTimeoutMs =
    params.depth === 'deep' ? TAPE_AI_DEEP_TIMEOUT_MS : TAPE_AI_FAST_TIMEOUT_MS;

  const attempt = async (hdrs: Record<string, string>) => {
    const { signal, cleanup } = createTimedSignal(tapeTimeoutMs, params.signal);
    try {
      return await fetch(`${base}/api/ai/tape`, {
        method: 'POST',
        headers: hdrs,
        body: payloadBody,
        signal,
      });
    } finally {
      cleanup();
    }
  };

  try {
    let res = await attempt(headers);
    if (res.status === 401 && sharedCloudSyncClient.getState().refreshToken && !params.signal?.aborted) {
      headers = await buildAuthHeaders(true, true);
      if (!params.signal?.aborted) {
        res = await attempt(headers);
      }
    }
    const json = (await res.json().catch(() => null)) as CloudTapeAiResponse | null;
    if (!json) {
      return {
        ok: false,
        rateLimited: res.status === 429,
        quotaExceeded: res.status === 402,
        aiUnavailable: res.status === 503,
        error:
          res.status === 429
            ? 'Too many AI requests. Please wait a few seconds and try again.'
            : `Edge AI returned HTTP ${res.status}`,
      };
    }
    if (res.status === 429) {
      return { ...json, ok: false, rateLimited: true };
    }
    if (res.status === 402) {
      return { ...json, ok: false, quotaExceeded: true };
    }
    if (res.status === 503) {
      return { ...json, ok: false, aiUnavailable: true };
    }
    return json;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Market Tape AI',
    };
  }
}

export async function requestCloudStrategyCoder(params: {
  prompt: string;
  symbol: string;
  timeframe: string;
  avgAtrPct?: number;
  brokenCode?: string;
  errorHint?: string;
  signal?: AbortSignal;
}): Promise<CloudStrategyCoderResponse> {
  if (params.signal?.aborted) {
    return { ok: false, error: 'Request cancelled.' };
  }
  const base = getWorkerBaseUrl();
  let headers = await buildAuthHeaders(true);
  if (params.signal?.aborted) {
    return { ok: false, error: 'Request cancelled.' };
  }

  const payloadBody = JSON.stringify({
    prompt: params.prompt,
    symbol: params.symbol,
    timeframe: params.timeframe,
    avgAtrPct: params.avgAtrPct,
    ...(params.brokenCode ? { brokenCode: params.brokenCode } : {}),
    ...(params.errorHint ? { errorHint: params.errorHint } : {}),
  });

  const attempt = async (hdrs: Record<string, string>) => {
    const { signal, cleanup } = createTimedSignal(STRATEGY_AI_TIMEOUT_MS, params.signal);
    try {
      return await fetch(`${base}/api/ai/strategy`, {
        method: 'POST',
        headers: hdrs,
        body: payloadBody,
        signal,
      });
    } finally {
      cleanup();
    }
  };

  try {
    let res = await attempt(headers);
    if (res.status === 401 && sharedCloudSyncClient.getState().refreshToken && !params.signal?.aborted) {
      headers = await buildAuthHeaders(true, true);
      if (!params.signal?.aborted) {
        res = await attempt(headers);
      }
    }
    const json = (await res.json().catch(() => null)) as CloudStrategyCoderResponse | null;
    if (!json) {
      return {
        ok: false,
        rateLimited: res.status === 429,
        quotaExceeded: res.status === 402,
        aiUnavailable: res.status === 503,
        error:
          res.status === 429
            ? 'Too many strategy AI requests. Please wait a few seconds.'
            : `Strategy Coder AI returned HTTP ${res.status}`,
      };
    }
    if (res.status === 429) {
      return { ...json, ok: false, rateLimited: true };
    }
    if (res.status === 402) {
      return { ...json, ok: false, quotaExceeded: true };
    }
    if (res.status === 503) {
      return { ...json, ok: false, aiUnavailable: true };
    }
    return json;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Strategy Coder AI',
    };
  }
}

export async function requestCloudVoiceTranscribe(params: {
  audioBase64: string;
  audioMimeType?: string;
  signal?: AbortSignal;
}): Promise<CloudVoiceTranscribeResponse> {
  if (params.signal?.aborted) {
    return { ok: false, error: 'Request cancelled.' };
  }
  const base = getWorkerBaseUrl();
  let headers = await buildAuthHeaders(true);
  if (params.signal?.aborted) {
    return { ok: false, error: 'Request cancelled.' };
  }

  const payloadBody = JSON.stringify({
    audioBase64: params.audioBase64,
    audioMimeType: params.audioMimeType || 'audio/webm',
  });

  const attempt = async (hdrs: Record<string, string>) => {
    const { signal, cleanup } = createTimedSignal(VOICE_TRANSCRIBE_TIMEOUT_MS, params.signal);
    try {
      return await fetch(`${base}/api/ai/transcribe`, {
        method: 'POST',
        headers: hdrs,
        body: payloadBody,
        signal,
      });
    } finally {
      cleanup();
    }
  };

  try {
    let res = await attempt(headers);
    if (res.status === 401 && sharedCloudSyncClient.getState().refreshToken && !params.signal?.aborted) {
      headers = await buildAuthHeaders(true, true);
      if (!params.signal?.aborted) {
        res = await attempt(headers);
      }
    }
    const json = (await res.json().catch(() => null)) as CloudVoiceTranscribeResponse | null;
    if (!json) {
      return {
        ok: false,
        rateLimited: res.status === 429,
        aiUnavailable: res.status === 503,
        error:
          res.status === 429
            ? 'Too many voice requests. Please wait a few seconds.'
            : `Voice AI returned HTTP ${res.status}`,
      };
    }
    if (res.status === 429) return { ...json, ok: false, rateLimited: true };
    if (res.status === 503) return { ...json, ok: false, aiUnavailable: true };
    return json;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Voice Transcription AI',
    };
  }
}
