/**
 * Client for InsiderView's Server-Side 30-Day Cloud Tick Archive
 * (`/api/archive/whales` & `/api/archive/footprint`).
 *
 * Enables:
 *  - First-time chart open on Desktop, Web, or Mobile APK to immediately hydrate 30-day
 *    tick-exact Whale Prints (Volume Bubbles) and Footprint clusters without needing the app
 *    running 24/7 locally.
 *  - Opportunistic authenticated mirror uploads from live Desktop sessions so the shared 30-day
 *    archive continuously stays warm with zero blocking on the chart UI.
 */

import { DEFAULT_CLOUD_SYNC_URL, sharedCloudSyncClient } from './cloudSyncClient';
import type { FootprintCandle, ProductType, Timeframe } from '../types/market';

export interface CloudWhaleArchiveEvent {
  eventId: string;
  instrumentId: string;
  symbol: string;
  provider: string;
  timestampMs: number;
  price: number;
  qty: number;
  notionalValue: number;
  side: 'BUY' | 'SELL';
  eventType?: string;
  thresholdUsed?: number;
}

export interface CloudFootprintArchiveBar {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType?: ProductType | string;
  timeframe: Timeframe | string;
  candleOpenMs: number;
  tickSize: number;
  totalBidVolume: number;
  totalAskVolume: number;
  totalUnclassifiedVolume: number;
  candleDelta: number;
  totalVolume: number;
  tradeCount: number;
  provenance?: string;
  aggressorClassification?: string;
  isComplete?: boolean;
  levels: Array<{
    priceLevel: number;
    bidVolume: number;
    askVolume: number;
    unclassifiedVolume: number;
    delta: number;
    totalVolume: number;
    tradeCount: number;
  }>;
}

type FetchFn = typeof fetch;

const CLOUD_ARCHIVE_FETCH_TIMEOUT_MS = 3_500;
const CLOUD_ARCHIVE_CACHE_TTL_MS = 20_000;
const whaleFetchCache = new Map<string, { atMs: number; events: CloudWhaleArchiveEvent[] }>();
const footprintFetchCache = new Map<
  string,
  { atMs: number; result: { tickSize: number; candles: FootprintCandle[] } }
>();

function createTimeoutAbortSignal(
  parentSignal?: AbortSignal,
  timeoutMs = CLOUD_ARCHIVE_FETCH_TIMEOUT_MS,
): { signal: AbortSignal | undefined; cleanup: () => void } {
  if (typeof AbortController === 'undefined') {
    return { signal: parentSignal, cleanup: () => {} };
  }
  const ac = new AbortController();
  const onParentAbort = () => ac.abort();
  if (parentSignal) {
    if (parentSignal.aborted) {
      ac.abort();
      return { signal: ac.signal, cleanup: () => {} };
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  return {
    signal: ac.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

function isTestRuntime(): boolean {
  try {
    if (typeof process !== 'undefined' && (process.env?.VITEST || process.env?.NODE_ENV === 'test')) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function resolveCloudArchiveBaseUrl(overrideUrl?: string): string {
  const raw = (overrideUrl || sharedCloudSyncClient.getState().serverUrl || DEFAULT_CLOUD_SYNC_URL).trim();
  return raw.replace(/\/+$/, '');
}

export async function fetchCloudWhaleArchive(params: {
  instrumentId: string;
  startTimeMs?: number;
  endTimeMs?: number;
  minNotionalValue?: number;
  side?: 'BUY' | 'SELL';
  limit?: number;
  serverUrl?: string;
  fetchFn?: FetchFn;
  allowInTest?: boolean;
  signal?: AbortSignal;
}): Promise<CloudWhaleArchiveEvent[]> {
  if (isTestRuntime() && !params.allowInTest && !params.fetchFn) {
    return [];
  }
  const instrumentId = params.instrumentId.trim().toUpperCase();
  if (!instrumentId) return [];
  const fn: FetchFn | undefined =
    params.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  if (!fn) return [];

  const qs = new URLSearchParams({ instrumentId });
  if (typeof params.startTimeMs === 'number' && Number.isFinite(params.startTimeMs) && params.startTimeMs > 0) {
    qs.set('startTimeMs', String(Math.floor(params.startTimeMs)));
  }
  if (typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0) {
    qs.set('endTimeMs', String(Math.floor(params.endTimeMs)));
  }
  if (typeof params.minNotionalValue === 'number' && Number.isFinite(params.minNotionalValue) && params.minNotionalValue > 0) {
    qs.set('minNotionalValue', String(params.minNotionalValue));
  }
  if (params.side === 'BUY' || params.side === 'SELL') {
    qs.set('side', params.side);
  }
  if (typeof params.limit === 'number' && Number.isFinite(params.limit) && params.limit > 0) {
    qs.set('limit', String(Math.min(400, Math.floor(params.limit))));
  }

  const useCache = !params.fetchFn && !params.signal;
  const cacheKey = `${resolveCloudArchiveBaseUrl(params.serverUrl)}|${instrumentId}|${params.side ?? 'ALL'}|${params.minNotionalValue ?? 0}|${Math.floor((params.startTimeMs ?? 0) / 60_000)}|${Math.floor((params.endTimeMs ?? 0) / 60_000)}|${params.limit ?? 200}`;
  if (useCache) {
    const cached = whaleFetchCache.get(cacheKey);
    if (cached && Date.now() - cached.atMs < CLOUD_ARCHIVE_CACHE_TTL_MS) {
      return cached.events;
    }
  }

  const { signal, cleanup } = createTimeoutAbortSignal(params.signal);
  try {
    const res = await fn(`${resolveCloudArchiveBaseUrl(params.serverUrl)}/api/archive/whales?${qs.toString()}`, {
      method: 'GET',
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { ok?: boolean; events?: CloudWhaleArchiveEvent[] };
    const events = Array.isArray(data?.events) ? data.events : [];
    if (useCache) {
      if (whaleFetchCache.size > 64) whaleFetchCache.clear();
      whaleFetchCache.set(cacheKey, { atMs: Date.now(), events });
    }
    return events;
  } catch {
    return [];
  } finally {
    cleanup();
  }
}

export async function pushCloudWhaleArchive(
  events: readonly CloudWhaleArchiveEvent[],
  options?: {
    serverUrl?: string;
    token?: string | null;
    fetchFn?: FetchFn;
    allowInTest?: boolean;
  },
): Promise<{ ok: boolean; accepted: number }> {
  if (events.length === 0) return { ok: true, accepted: 0 };
  if (isTestRuntime() && !options?.allowInTest && !options?.fetchFn) {
    return { ok: false, accepted: 0 };
  }
  const token =
    options?.token !== undefined
      ? options.token
      : await sharedCloudSyncClient.ensureFreshAccessToken();
  if (!token) return { ok: false, accepted: 0 };
  const fn: FetchFn | undefined =
    options?.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  if (!fn) return { ok: false, accepted: 0 };

  try {
    const res = await fn(`${resolveCloudArchiveBaseUrl(options?.serverUrl)}/api/archive/whales`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ events: events.slice(0, 100) }),
    });
    if (!res.ok) return { ok: false, accepted: 0 };
    const data = (await res.json()) as { ok?: boolean; accepted?: number };
    return { ok: Boolean(data?.ok), accepted: Number(data?.accepted || 0) };
  } catch {
    return { ok: false, accepted: 0 };
  }
}

export async function fetchCloudFootprintArchive(params: {
  instrumentId: string;
  timeframe: Timeframe | string;
  startTimeMs?: number;
  endTimeMs?: number;
  limit?: number;
  serverUrl?: string;
  fetchFn?: FetchFn;
  allowInTest?: boolean;
  signal?: AbortSignal;
}): Promise<{ tickSize: number; candles: FootprintCandle[] }> {
  if (isTestRuntime() && !params.allowInTest && !params.fetchFn) {
    return { tickSize: 0.01, candles: [] };
  }
  const instrumentId = params.instrumentId.trim().toUpperCase();
  if (!instrumentId) return { tickSize: 0.01, candles: [] };
  const fn: FetchFn | undefined =
    params.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  if (!fn) return { tickSize: 0.01, candles: [] };

  const qs = new URLSearchParams({
    instrumentId,
    timeframe: String(params.timeframe || '1m'),
  });
  if (typeof params.startTimeMs === 'number' && Number.isFinite(params.startTimeMs) && params.startTimeMs > 0) {
    qs.set('startTimeMs', String(Math.floor(params.startTimeMs)));
  }
  if (typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0) {
    qs.set('endTimeMs', String(Math.floor(params.endTimeMs)));
  }
  if (typeof params.limit === 'number' && Number.isFinite(params.limit) && params.limit > 0) {
    qs.set('limit', String(Math.min(500, Math.floor(params.limit))));
  }

  const useCache = !params.fetchFn && !params.signal;
  const cacheKey = `${resolveCloudArchiveBaseUrl(params.serverUrl)}|${instrumentId}|${params.timeframe || '1m'}|${Math.floor((params.startTimeMs ?? 0) / 60_000)}|${Math.floor((params.endTimeMs ?? 0) / 60_000)}|${params.limit ?? 260}`;
  if (useCache) {
    const cached = footprintFetchCache.get(cacheKey);
    if (cached && Date.now() - cached.atMs < CLOUD_ARCHIVE_CACHE_TTL_MS) {
      return cached.result;
    }
  }

  const { signal, cleanup } = createTimeoutAbortSignal(params.signal);
  try {
    const res = await fn(`${resolveCloudArchiveBaseUrl(params.serverUrl)}/api/archive/footprint?${qs.toString()}`, {
      method: 'GET',
      signal,
    });
    if (!res.ok) return { tickSize: 0.01, candles: [] };
    const data = (await res.json()) as {
      ok?: boolean;
      tickSize?: number;
      candles?: CloudFootprintArchiveBar[];
    };
    const rawBars = Array.isArray(data?.candles) ? data.candles : [];
    const nowMs = Date.now();
    const mapped: FootprintCandle[] = rawBars.map((b) => ({
      instrumentId: b.instrumentId,
      symbol: b.symbol,
      provider: b.provider,
      productType: (b.productType as ProductType) || 'SPOT',
      timeframe: (b.timeframe as Timeframe) || (params.timeframe as Timeframe),
      candleOpenMs: b.candleOpenMs,
      tickSize: b.tickSize,
      captureStartMs: b.candleOpenMs,
      lastTradeMs: b.candleOpenMs,
      totalBidVolume: b.totalBidVolume,
      totalAskVolume: b.totalAskVolume,
      totalUnclassifiedVolume: b.totalUnclassifiedVolume || 0,
      candleDelta: b.candleDelta,
      totalVolume: b.totalVolume,
      tradeCount: b.tradeCount,
      unclassifiedTradeCount: 0,
      provenance: b.provenance || 'CLOUD_TICK_ARCHIVE_30D',
      aggressorClassification: b.aggressorClassification || 'EXCHANGE_MAKER_FLAG',
      completenessStatus: b.isComplete === false ? 'IN_PROGRESS' : 'COMPLETE',
      isComplete: b.isComplete !== false,
      hasMissingData: false,
      isEstimated: false,
      updatedAtMs: nowMs,
      levels: b.levels.map((lv) => ({
        priceLevel: lv.priceLevel,
        bidVolume: lv.bidVolume,
        askVolume: lv.askVolume,
        unclassifiedVolume: lv.unclassifiedVolume || 0,
        delta: lv.delta,
        totalVolume: lv.totalVolume,
        tradeCount: lv.tradeCount,
        unclassifiedTradeCount: 0,
      })),
    }));
    const result = {
      tickSize: Number.isFinite(Number(data?.tickSize)) && Number(data?.tickSize) > 0 ? Number(data?.tickSize) : 0.01,
      candles: mapped,
    };
    if (useCache) {
      if (footprintFetchCache.size > 64) footprintFetchCache.clear();
      footprintFetchCache.set(cacheKey, { atMs: Date.now(), result });
    }
    return result;
  } catch {
    return { tickSize: 0.01, candles: [] };
  } finally {
    cleanup();
  }
}

export async function pushCloudFootprintArchive(
  bars: readonly FootprintCandle[],
  options?: {
    serverUrl?: string;
    token?: string | null;
    fetchFn?: FetchFn;
    allowInTest?: boolean;
  },
): Promise<{ ok: boolean; accepted: number }> {
  if (bars.length === 0) return { ok: true, accepted: 0 };
  if (isTestRuntime() && !options?.allowInTest && !options?.fetchFn) {
    return { ok: false, accepted: 0 };
  }
  const token =
    options?.token !== undefined
      ? options.token
      : await sharedCloudSyncClient.ensureFreshAccessToken();
  if (!token) return { ok: false, accepted: 0 };
  const fn: FetchFn | undefined =
    options?.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  if (!fn) return { ok: false, accepted: 0 };

  const compact: CloudFootprintArchiveBar[] = bars
    .filter((b) => !b.isEstimated && Array.isArray(b.levels) && b.levels.length > 0)
    .slice(-60)
    .map((b) => ({
      instrumentId: b.instrumentId,
      symbol: b.symbol,
      provider: b.provider,
      productType: b.productType,
      timeframe: b.timeframe,
      candleOpenMs: b.candleOpenMs,
      tickSize: b.tickSize,
      totalBidVolume: b.totalBidVolume,
      totalAskVolume: b.totalAskVolume,
      totalUnclassifiedVolume: b.totalUnclassifiedVolume || 0,
      candleDelta: b.candleDelta,
      totalVolume: b.totalVolume,
      tradeCount: b.tradeCount,
      provenance: b.provenance,
      aggressorClassification: b.aggressorClassification,
      isComplete: b.isComplete,
      levels: b.levels.map((lv) => ({
        priceLevel: lv.priceLevel,
        bidVolume: lv.bidVolume,
        askVolume: lv.askVolume,
        unclassifiedVolume: lv.unclassifiedVolume || 0,
        delta: lv.delta,
        totalVolume: lv.totalVolume,
        tradeCount: lv.tradeCount,
      })),
    }));

  if (compact.length === 0) return { ok: true, accepted: 0 };

  try {
    const res = await fn(`${resolveCloudArchiveBaseUrl(options?.serverUrl)}/api/archive/footprint`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ bars: compact }),
    });
    if (!res.ok) return { ok: false, accepted: 0 };
    const data = (await res.json()) as { ok?: boolean; accepted?: number };
    return { ok: Boolean(data?.ok), accepted: Number(data?.accepted || 0) };
  } catch {
    return { ok: false, accepted: 0 };
  }
}

// Lightweight rate-limited fire-and-forget mirroring so local Desktop tick-exact captures keep
// the shared 30-day cloud archive warm without ever blocking chart renders or flooding D1.
const lastPushByKey = new Map<string, number>();
const MIRROR_COOLDOWN_MS = 45_000;

export function mirrorWhalesToCloudArchive(events: readonly CloudWhaleArchiveEvent[]): void {
  if (isTestRuntime() || events.length === 0) return;
  const syncState = sharedCloudSyncClient.getState();
  if (!syncState.token && !syncState.refreshToken) return;
  const key = `wh:${events[0].instrumentId}`;
  const now = Date.now();
  if (now - (lastPushByKey.get(key) ?? 0) < MIRROR_COOLDOWN_MS) return;
  lastPushByKey.set(key, now);
  void pushCloudWhaleArchive(events.slice(0, 60)).catch(() => undefined);
}

export function mirrorFootprintToCloudArchive(bars: readonly FootprintCandle[]): void {
  if (isTestRuntime() || bars.length === 0) return;
  const syncState = sharedCloudSyncClient.getState();
  if (!syncState.token && !syncState.refreshToken) return;
  const exact = bars.filter((b) => !b.isEstimated && b.levels.length > 0 && b.provenance !== 'CLOUD_TICK_ARCHIVE_30D');
  if (exact.length === 0) return;
  const key = `fp:${exact[0].instrumentId}:${exact[0].timeframe}`;
  const now = Date.now();
  if (now - (lastPushByKey.get(key) ?? 0) < MIRROR_COOLDOWN_MS) return;
  lastPushByKey.set(key, now);
  void pushCloudFootprintArchive(exact.slice(-40)).catch(() => undefined);
}
