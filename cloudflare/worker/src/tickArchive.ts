/**
 * Server-Side 30-Day Cloud Tick Archive (Whale Prints & Tick-Exact Footprint Bars).
 *
 * D1 Free-Tier Safe Architecture:
 *  - Packs records into 1 compact JSON row per `(instrument_id, UTC day_bucket)` (and
 *    `(instrument_id, timeframe, UTC day_bucket)` for Footprint bars).
 *  - Reading 30 days of historical institutional prints or footprint bars touches <= 30 D1 rows.
 *  - Enforces strict 30-day TTL (`TICK_ARCHIVE_RETENTION_MS`) + bounded per-day / per-table caps.
 *  - Enforces strict `<= endTimeMs` filtering on every read so Bar Replay never leaks future ticks.
 */

import type { D1DatabaseLike, D1PreparedStatementLike } from './types';

export const TICK_ARCHIVE_RETENTION_DAYS = 30;
export const TICK_ARCHIVE_RETENTION_MS = TICK_ARCHIVE_RETENTION_DAYS * 86_400_000;
export const MAX_WHALES_PER_DAY = 150;
export const MAX_WHALE_PUSH_BATCH = 100;
export const MAX_FOOTPRINT_PUSH_BATCH = 60;
export const MAX_LEVELS_PER_FP_BAR = 24;
export const MAX_FP_BARS_PER_DAY = 480;
export const MAX_ARCHIVE_ROWS_PER_TABLE = 2_400;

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

export interface CloudFootprintArchiveLevel {
  priceLevel: number;
  bidVolume: number;
  askVolume: number;
  unclassifiedVolume: number;
  delta: number;
  totalVolume: number;
  tradeCount: number;
}

export interface CloudFootprintArchiveBar {
  instrumentId: string;
  symbol: string;
  provider: string;
  productType?: string;
  timeframe: string;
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
  levels: CloudFootprintArchiveLevel[];
}

type PackedWhaleTuple = [
  string, // 0: eventId
  number, // 1: timestampMs
  number, // 2: price
  number, // 3: qty
  number, // 4: notionalValue
  0 | 1, // 5: 1=BUY, 0=SELL
  string, // 6: eventType
  number, // 7: thresholdUsed
];

type PackedFpLevelTuple = [
  number, // 0: priceLevel
  number, // 1: bidVolume
  number, // 2: askVolume
  number, // 3: unclassifiedVolume
  number, // 4: tradeCount
];

interface PackedFpBar {
  t: number;
  ts: number;
  tb: number;
  ta: number;
  tu: number;
  d: number;
  v: number;
  n: number;
  c: 0 | 1;
  pt: string;
  p: string;
  a: string;
  l: PackedFpLevelTuple[];
}

interface CloudWhaleArchiveRow {
  archive_key: string;
  instrument_id: string;
  symbol: string;
  provider: string;
  day_bucket: string;
  events_json: string;
  event_count: number;
  oldest_ts_ms: number;
  newest_ts_ms: number;
  updated_at_ms: number;
  expires_at_ms: number;
}

interface CloudFootprintArchiveRow {
  archive_key: string;
  instrument_id: string;
  symbol: string;
  provider: string;
  timeframe: string;
  day_bucket: string;
  tick_size: number;
  bars_json: string;
  bar_count: number;
  oldest_bar_ms: number;
  newest_bar_ms: number;
  updated_at_ms: number;
  expires_at_ms: number;
}

export interface TickArchivePruneReport {
  deletedWhaleRows: number;
  deletedFootprintRows: number;
  evictedWhaleRows: number;
  evictedFootprintRows: number;
  cutoffMs: number;
}

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /no such table/i.test(msg);
}

export function normalizeArchiveInstrumentId(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9:._/-]/g, '')
    .slice(0, 80);
}

export function normalizeArchiveTimeframe(raw: string): string {
  const clean = String(raw || '1m')
    .trim()
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 12);
  return clean || '1m';
}

export function toUtcDayBucket(tsMs: number): string {
  const d = new Date(tsMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function roundSafe(val: number, decimals = 8): number {
  if (!Number.isFinite(val)) return 0;
  const p = Math.pow(10, decimals);
  return Math.round(val * p) / p;
}

function sanitizeWhaleEvent(
  raw: unknown,
  cutoffMs: number,
  maxFutureMs: number,
): CloudWhaleArchiveEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const instrumentId = normalizeArchiveInstrumentId(String(obj.instrumentId || ''));
  const symbol = normalizeArchiveInstrumentId(String(obj.symbol || instrumentId.split(':').pop() || ''));
  const provider = normalizeArchiveInstrumentId(String(obj.provider || instrumentId.split(':')[0] || 'UNKNOWN'));
  const timestampMs = Math.floor(Number(obj.timestampMs));
  const price = Number(obj.price);
  const qty = Number(obj.qty);
  const rawNotional = Number(obj.notionalValue);
  const notionalValue = Number.isFinite(rawNotional) && rawNotional > 0 ? rawNotional : price * qty;
  const sideRaw = String(obj.side || '').toUpperCase();
  const side: 'BUY' | 'SELL' = sideRaw === 'SELL' ? 'SELL' : 'BUY';

  if (
    !instrumentId ||
    !symbol ||
    !Number.isFinite(timestampMs) ||
    timestampMs < cutoffMs ||
    timestampMs > maxFutureMs ||
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isFinite(qty) ||
    qty <= 0 ||
    !Number.isFinite(notionalValue) ||
    notionalValue <= 0
  ) {
    return null;
  }

  const rawId = String(obj.eventId || '').trim().slice(0, 96);
  const eventId =
    rawId || `wh:${instrumentId}:${timestampMs}:${side}:${roundSafe(price, 6)}:${roundSafe(qty, 6)}`;
  const eventType = String(obj.eventType || 'WHALE').trim().slice(0, 32) || 'WHALE';
  const thresholdUsed = Number(obj.thresholdUsed);

  return {
    eventId,
    instrumentId,
    symbol,
    provider,
    timestampMs,
    price: roundSafe(price, 8),
    qty: roundSafe(qty, 8),
    notionalValue: roundSafe(notionalValue, 4),
    side,
    eventType,
    thresholdUsed: Number.isFinite(thresholdUsed) && thresholdUsed >= 0 ? roundSafe(thresholdUsed, 4) : 0,
  };
}

function packWhale(e: CloudWhaleArchiveEvent): PackedWhaleTuple {
  return [
    e.eventId,
    e.timestampMs,
    e.price,
    e.qty,
    e.notionalValue,
    e.side === 'BUY' ? 1 : 0,
    e.eventType || 'WHALE',
    e.thresholdUsed ?? 0,
  ];
}

function unpackWhale(
  tuple: unknown,
  instrumentId: string,
  symbol: string,
  provider: string,
): CloudWhaleArchiveEvent | null {
  if (!Array.isArray(tuple) || tuple.length < 6) return null;
  const eventId = String(tuple[0] || '');
  const timestampMs = Number(tuple[1]);
  const price = Number(tuple[2]);
  const qty = Number(tuple[3]);
  const notionalValue = Number(tuple[4]);
  const side: 'BUY' | 'SELL' = Number(tuple[5]) === 0 ? 'SELL' : 'BUY';
  if (
    !eventId ||
    !Number.isFinite(timestampMs) ||
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isFinite(qty) ||
    qty <= 0
  ) {
    return null;
  }
  return {
    eventId,
    instrumentId,
    symbol,
    provider,
    timestampMs,
    price,
    qty,
    notionalValue: Number.isFinite(notionalValue) && notionalValue > 0 ? notionalValue : price * qty,
    side,
    eventType: typeof tuple[6] === 'string' && tuple[6] ? tuple[6] : 'WHALE',
    thresholdUsed: Number.isFinite(Number(tuple[7])) ? Number(tuple[7]) : 0,
  };
}

function parsePackedWhales(
  json: string,
  instrumentId: string,
  symbol: string,
  provider: string,
): CloudWhaleArchiveEvent[] {
  try {
    const raw = JSON.parse(json);
    if (!Array.isArray(raw)) return [];
    const out: CloudWhaleArchiveEvent[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const ev = unpackWhale(raw[i], instrumentId, symbol, provider);
      if (ev) out.push(ev);
    }
    return out;
  } catch {
    return [];
  }
}

export async function upsertCloudWhaleArchive(
  db: D1DatabaseLike,
  rawEvents: readonly unknown[],
  nowMs = Date.now(),
): Promise<{ accepted: number; updatedBuckets: number; retentionDays: number }> {
  const cutoffMs = nowMs - TICK_ARCHIVE_RETENTION_MS;
  const maxFutureMs = nowMs + 5 * 60_000;
  const grouped = new Map<
    string,
    {
      archiveKey: string;
      instrumentId: string;
      symbol: string;
      provider: string;
      dayBucket: string;
      events: CloudWhaleArchiveEvent[];
    }
  >();

  let accepted = 0;
  const capped = rawEvents.slice(0, MAX_WHALE_PUSH_BATCH);
  for (let i = 0; i < capped.length; i += 1) {
    const clean = sanitizeWhaleEvent(capped[i], cutoffMs, maxFutureMs);
    if (!clean) continue;
    accepted += 1;
    const dayBucket = toUtcDayBucket(clean.timestampMs);
    const archiveKey = `${clean.instrumentId}::${dayBucket}`;
    let bucket = grouped.get(archiveKey);
    if (!bucket) {
      bucket = {
        archiveKey,
        instrumentId: clean.instrumentId,
        symbol: clean.symbol,
        provider: clean.provider,
        dayBucket,
        events: [],
      };
      grouped.set(archiveKey, bucket);
    }
    bucket.events.push(clean);
  }

  if (grouped.size === 0) {
    return { accepted: 0, updatedBuckets: 0, retentionDays: TICK_ARCHIVE_RETENTION_DAYS };
  }

  const statements: D1PreparedStatementLike[] = [];
  for (const bucket of grouped.values()) {
    let existingEvents: CloudWhaleArchiveEvent[] = [];
    try {
      const existing = await db
        .prepare('SELECT events_json FROM cloud_whale_archive WHERE archive_key = ?')
        .bind(bucket.archiveKey)
        .first<{ events_json: string }>();
      if (existing?.events_json) {
        existingEvents = parsePackedWhales(
          existing.events_json,
          bucket.instrumentId,
          bucket.symbol,
          bucket.provider,
        );
      }
    } catch (err) {
      if (isMissingTableError(err)) {
        return { accepted: 0, updatedBuckets: 0, retentionDays: TICK_ARCHIVE_RETENTION_DAYS };
      }
      throw err;
    }

    const dedup = new Map<string, CloudWhaleArchiveEvent>();
    for (const ev of existingEvents) {
      if (ev.timestampMs >= cutoffMs) dedup.set(ev.eventId, ev);
    }
    for (const ev of bucket.events) {
      dedup.set(ev.eventId, ev);
    }

    // Keep highest-notional whales up to MAX_WHALES_PER_DAY, then order by timestampMs DESC
    const retained = Array.from(dedup.values())
      .sort((a, b) => b.notionalValue - a.notionalValue || b.timestampMs - a.timestampMs)
      .slice(0, MAX_WHALES_PER_DAY)
      .sort((a, b) => b.timestampMs - a.timestampMs);

    if (retained.length === 0) continue;

    let oldestTs = retained[0].timestampMs;
    let newestTs = retained[0].timestampMs;
    for (let i = 1; i < retained.length; i += 1) {
      const t = retained[i].timestampMs;
      if (t < oldestTs) oldestTs = t;
      if (t > newestTs) newestTs = t;
    }

    const expiresAtMs = newestTs + TICK_ARCHIVE_RETENTION_MS;
    const packedJson = JSON.stringify(retained.map(packWhale));

    statements.push(
      db
        .prepare(
          `INSERT INTO cloud_whale_archive (
             archive_key, instrument_id, symbol, provider, day_bucket,
             events_json, event_count, oldest_ts_ms, newest_ts_ms, updated_at_ms, expires_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(archive_key) DO UPDATE SET
             symbol = excluded.symbol,
             provider = excluded.provider,
             events_json = excluded.events_json,
             event_count = excluded.event_count,
             oldest_ts_ms = excluded.oldest_ts_ms,
             newest_ts_ms = excluded.newest_ts_ms,
             updated_at_ms = excluded.updated_at_ms,
             expires_at_ms = excluded.expires_at_ms`,
        )
        .bind(
          bucket.archiveKey,
          bucket.instrumentId,
          bucket.symbol,
          bucket.provider,
          bucket.dayBucket,
          packedJson,
          retained.length,
          oldestTs,
          newestTs,
          nowMs,
          expiresAtMs,
        ),
    );
  }

  if (statements.length > 0) {
    try {
      await db.batch(statements);
    } catch (err) {
      if (isMissingTableError(err)) {
        return { accepted: 0, updatedBuckets: 0, retentionDays: TICK_ARCHIVE_RETENTION_DAYS };
      }
      throw err;
    }
  }

  return {
    accepted,
    updatedBuckets: statements.length,
    retentionDays: TICK_ARCHIVE_RETENTION_DAYS,
  };
}

export async function queryCloudWhaleArchive(
  db: D1DatabaseLike,
  params: {
    instrumentId: string;
    startTimeMs?: number;
    endTimeMs?: number;
    minNotionalValue?: number;
    side?: 'BUY' | 'SELL';
    limit?: number;
  },
  nowMs = Date.now(),
): Promise<{
  instrumentId: string;
  retentionDays: number;
  cutoffMs: number;
  count: number;
  events: CloudWhaleArchiveEvent[];
}> {
  const instrumentId = normalizeArchiveInstrumentId(params.instrumentId);
  const cutoffMs = nowMs - TICK_ARCHIVE_RETENTION_MS;
  const effectiveStartMs =
    typeof params.startTimeMs === 'number' && Number.isFinite(params.startTimeMs)
      ? Math.max(cutoffMs, Math.floor(params.startTimeMs))
      : cutoffMs;
  const effectiveEndMs =
    typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0
      ? Math.floor(params.endTimeMs)
      : Number.POSITIVE_INFINITY;
  const minNotional =
    typeof params.minNotionalValue === 'number' && Number.isFinite(params.minNotionalValue) && params.minNotionalValue > 0
      ? params.minNotionalValue
      : 0;
  const sideFilter = params.side === 'BUY' || params.side === 'SELL' ? params.side : undefined;
  const limit = Math.max(1, Math.min(400, Math.floor(params.limit ?? 200)));

  if (!instrumentId) {
    return { instrumentId: '', retentionDays: TICK_ARCHIVE_RETENTION_DAYS, cutoffMs, count: 0, events: [] };
  }

  let rows: CloudWhaleArchiveRow[] = [];
  try {
    const res = await db
      .prepare(
        `SELECT archive_key, instrument_id, symbol, provider, day_bucket,
                events_json, event_count, oldest_ts_ms, newest_ts_ms, updated_at_ms, expires_at_ms
         FROM cloud_whale_archive
         WHERE instrument_id = ?
           AND expires_at_ms > ?
           AND newest_ts_ms >= ?
           AND oldest_ts_ms <= ?
         ORDER BY day_bucket DESC
         LIMIT 32`,
      )
      .bind(
        instrumentId,
        nowMs,
        effectiveStartMs,
        Number.isFinite(effectiveEndMs) ? effectiveEndMs : nowMs + 86_400_000,
      )
      .all<CloudWhaleArchiveRow>();
    rows = Array.isArray(res.results) ? res.results : [];
  } catch (err) {
    if (isMissingTableError(err)) {
      return { instrumentId, retentionDays: TICK_ARCHIVE_RETENTION_DAYS, cutoffMs, count: 0, events: [] };
    }
    throw err;
  }

  const events: CloudWhaleArchiveEvent[] = [];
  const seen = new Set<string>();
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    const parsed = parsePackedWhales(row.events_json, row.instrument_id, row.symbol, row.provider);
    for (let i = 0; i < parsed.length; i += 1) {
      const ev = parsed[i];
      if (ev.timestampMs < effectiveStartMs || ev.timestampMs > effectiveEndMs) continue;
      if (minNotional > 0 && ev.notionalValue < minNotional) continue;
      if (sideFilter && ev.side !== sideFilter) continue;
      if (seen.has(ev.eventId)) continue;
      seen.add(ev.eventId);
      events.push(ev);
    }
  }

  events.sort((a, b) => b.timestampMs - a.timestampMs || b.notionalValue - a.notionalValue);
  const sliced = events.slice(0, limit);

  return {
    instrumentId,
    retentionDays: TICK_ARCHIVE_RETENTION_DAYS,
    cutoffMs,
    count: sliced.length,
    events: sliced,
  };
}

function sanitizeFootprintBar(
  raw: unknown,
  cutoffMs: number,
  maxFutureMs: number,
): CloudFootprintArchiveBar | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const instrumentId = normalizeArchiveInstrumentId(String(obj.instrumentId || ''));
  const symbol = normalizeArchiveInstrumentId(String(obj.symbol || instrumentId.split(':').pop() || ''));
  const provider = normalizeArchiveInstrumentId(String(obj.provider || instrumentId.split(':')[0] || 'UNKNOWN'));
  const timeframe = normalizeArchiveTimeframe(String(obj.timeframe || '1m'));
  const candleOpenMs = Math.floor(Number(obj.candleOpenMs));
  const tickSizeRaw = Number(obj.tickSize);
  const tickSize = Number.isFinite(tickSizeRaw) && tickSizeRaw > 0 ? tickSizeRaw : 0.01;
  const rawLevels = Array.isArray(obj.levels) ? obj.levels : [];

  if (
    !instrumentId ||
    !symbol ||
    !Number.isFinite(candleOpenMs) ||
    candleOpenMs < cutoffMs ||
    candleOpenMs > maxFutureMs ||
    rawLevels.length === 0
  ) {
    return null;
  }

  const levels: CloudFootprintArchiveLevel[] = [];
  const maxRawLevels = Math.min(rawLevels.length, 250);
  for (let i = 0; i < maxRawLevels; i += 1) {
    const lv = rawLevels[i] as Record<string, unknown> | null;
    if (!lv || typeof lv !== 'object') continue;
    const priceLevel = Number(lv.priceLevel);
    const bidVolume = Math.max(0, Number(lv.bidVolume) || 0);
    const askVolume = Math.max(0, Number(lv.askVolume) || 0);
    const unclassifiedVolume = Math.max(0, Number(lv.unclassifiedVolume) || 0);
    const totalVolume = bidVolume + askVolume + unclassifiedVolume;
    const tradeCount = Math.max(0, Math.floor(Number(lv.tradeCount) || 0));
    if (!Number.isFinite(priceLevel) || priceLevel <= 0 || totalVolume <= 0) continue;
    levels.push({
      priceLevel: roundSafe(priceLevel, 8),
      bidVolume: roundSafe(bidVolume, 6),
      askVolume: roundSafe(askVolume, 6),
      unclassifiedVolume: roundSafe(unclassifiedVolume, 6),
      delta: roundSafe(askVolume - bidVolume, 6),
      totalVolume: roundSafe(totalVolume, 6),
      tradeCount,
    });
  }

  if (levels.length === 0) return null;

  // Retain the top MAX_LEVELS_PER_FP_BAR highest-volume levels, sorted ascending by price
  const retainedLevels = levels
    .sort((a, b) => b.totalVolume - a.totalVolume)
    .slice(0, MAX_LEVELS_PER_FP_BAR)
    .sort((a, b) => a.priceLevel - b.priceLevel);

  let totalBidVolume = 0;
  let totalAskVolume = 0;
  let totalUnclassifiedVolume = 0;
  let tradeCount = 0;
  for (const lv of retainedLevels) {
    totalBidVolume += lv.bidVolume;
    totalAskVolume += lv.askVolume;
    totalUnclassifiedVolume += lv.unclassifiedVolume;
    tradeCount += lv.tradeCount;
  }
  const reportedBid = Number(obj.totalBidVolume);
  const reportedAsk = Number(obj.totalAskVolume);
  const reportedUnclass = Number(obj.totalUnclassifiedVolume);
  const reportedTrades = Number(obj.tradeCount);

  const finalBid = Number.isFinite(reportedBid) && reportedBid >= totalBidVolume ? reportedBid : totalBidVolume;
  const finalAsk = Number.isFinite(reportedAsk) && reportedAsk >= totalAskVolume ? reportedAsk : totalAskVolume;
  const finalUnclass =
    Number.isFinite(reportedUnclass) && reportedUnclass >= totalUnclassifiedVolume
      ? reportedUnclass
      : totalUnclassifiedVolume;
  const finalTrades =
    Number.isFinite(reportedTrades) && reportedTrades >= tradeCount ? Math.floor(reportedTrades) : tradeCount;

  return {
    instrumentId,
    symbol,
    provider,
    productType: String(obj.productType || 'SPOT').toUpperCase().slice(0, 24),
    timeframe,
    candleOpenMs,
    tickSize: roundSafe(tickSize, 8),
    totalBidVolume: roundSafe(finalBid, 6),
    totalAskVolume: roundSafe(finalAsk, 6),
    totalUnclassifiedVolume: roundSafe(finalUnclass, 6),
    candleDelta: roundSafe(finalAsk - finalBid, 6),
    totalVolume: roundSafe(finalBid + finalAsk + finalUnclass, 6),
    tradeCount: finalTrades,
    provenance: String(obj.provenance || 'CLOUD_TICK_ARCHIVE_30D').slice(0, 48),
    aggressorClassification: String(obj.aggressorClassification || 'EXCHANGE_MAKER_FLAG').slice(0, 40),
    isComplete: obj.isComplete !== false,
    levels: retainedLevels,
  };
}

function packFpBar(bar: CloudFootprintArchiveBar): PackedFpBar {
  return {
    t: bar.candleOpenMs,
    ts: bar.tickSize,
    tb: bar.totalBidVolume,
    ta: bar.totalAskVolume,
    tu: bar.totalUnclassifiedVolume,
    d: bar.candleDelta,
    v: bar.totalVolume,
    n: bar.tradeCount,
    c: bar.isComplete === false ? 0 : 1,
    pt: bar.productType || 'SPOT',
    p: bar.provenance || 'CLOUD_TICK_ARCHIVE_30D',
    a: bar.aggressorClassification || 'EXCHANGE_MAKER_FLAG',
    l: bar.levels.map((lv) => [lv.priceLevel, lv.bidVolume, lv.askVolume, lv.unclassifiedVolume, lv.tradeCount]),
  };
}

function unpackFpBar(
  raw: unknown,
  instrumentId: string,
  symbol: string,
  provider: string,
  timeframe: string,
  fallbackTickSize: number,
): CloudFootprintArchiveBar | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Partial<PackedFpBar>;
  const candleOpenMs = Number(b.t);
  if (!Number.isFinite(candleOpenMs) || candleOpenMs <= 0 || !Array.isArray(b.l)) return null;
  const levels: CloudFootprintArchiveLevel[] = [];
  for (let i = 0; i < b.l.length; i += 1) {
    const tup = b.l[i];
    if (!Array.isArray(tup) || tup.length < 3) continue;
    const priceLevel = Number(tup[0]);
    const bidVolume = Math.max(0, Number(tup[1]) || 0);
    const askVolume = Math.max(0, Number(tup[2]) || 0);
    const unclassifiedVolume = Math.max(0, Number(tup[3]) || 0);
    const tradeCount = Math.max(0, Math.floor(Number(tup[4]) || 0));
    if (!Number.isFinite(priceLevel) || priceLevel <= 0) continue;
    levels.push({
      priceLevel,
      bidVolume,
      askVolume,
      unclassifiedVolume,
      delta: roundSafe(askVolume - bidVolume, 6),
      totalVolume: roundSafe(bidVolume + askVolume + unclassifiedVolume, 6),
      tradeCount,
    });
  }
  if (levels.length === 0) return null;
  const totalBidVolume = Number(b.tb) || 0;
  const totalAskVolume = Number(b.ta) || 0;
  const totalUnclassifiedVolume = Number(b.tu) || 0;
  return {
    instrumentId,
    symbol,
    provider,
    productType: typeof b.pt === 'string' && b.pt ? b.pt : 'SPOT',
    timeframe,
    candleOpenMs,
    tickSize: Number.isFinite(Number(b.ts)) && Number(b.ts) > 0 ? Number(b.ts) : fallbackTickSize,
    totalBidVolume,
    totalAskVolume,
    totalUnclassifiedVolume,
    candleDelta: Number.isFinite(Number(b.d)) ? Number(b.d) : roundSafe(totalAskVolume - totalBidVolume, 6),
    totalVolume:
      Number.isFinite(Number(b.v)) && Number(b.v) > 0
        ? Number(b.v)
        : roundSafe(totalBidVolume + totalAskVolume + totalUnclassifiedVolume, 6),
    tradeCount: Math.max(0, Math.floor(Number(b.n) || 0)),
    provenance: typeof b.p === 'string' && b.p ? b.p : 'CLOUD_TICK_ARCHIVE_30D',
    aggressorClassification: typeof b.a === 'string' && b.a ? b.a : 'EXCHANGE_MAKER_FLAG',
    isComplete: b.c !== 0,
    levels,
  };
}

function parsePackedFpBars(
  json: string,
  instrumentId: string,
  symbol: string,
  provider: string,
  timeframe: string,
  tickSize: number,
): CloudFootprintArchiveBar[] {
  try {
    const raw = JSON.parse(json);
    if (!Array.isArray(raw)) return [];
    const out: CloudFootprintArchiveBar[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const bar = unpackFpBar(raw[i], instrumentId, symbol, provider, timeframe, tickSize);
      if (bar) out.push(bar);
    }
    return out;
  } catch {
    return [];
  }
}

export async function upsertCloudFootprintArchive(
  db: D1DatabaseLike,
  rawBars: readonly unknown[],
  nowMs = Date.now(),
): Promise<{ accepted: number; updatedBuckets: number; retentionDays: number }> {
  const cutoffMs = nowMs - TICK_ARCHIVE_RETENTION_MS;
  const maxFutureMs = nowMs + 5 * 60_000;
  const grouped = new Map<
    string,
    {
      archiveKey: string;
      instrumentId: string;
      symbol: string;
      provider: string;
      timeframe: string;
      dayBucket: string;
      tickSize: number;
      bars: CloudFootprintArchiveBar[];
    }
  >();

  let accepted = 0;
  const capped = rawBars.slice(0, MAX_FOOTPRINT_PUSH_BATCH);
  for (let i = 0; i < capped.length; i += 1) {
    const clean = sanitizeFootprintBar(capped[i], cutoffMs, maxFutureMs);
    if (!clean) continue;
    accepted += 1;
    const dayBucket = toUtcDayBucket(clean.candleOpenMs);
    const archiveKey = `${clean.instrumentId}::${clean.timeframe}::${dayBucket}`;
    let bucket = grouped.get(archiveKey);
    if (!bucket) {
      bucket = {
        archiveKey,
        instrumentId: clean.instrumentId,
        symbol: clean.symbol,
        provider: clean.provider,
        timeframe: clean.timeframe,
        dayBucket,
        tickSize: clean.tickSize,
        bars: [],
      };
      grouped.set(archiveKey, bucket);
    }
    bucket.tickSize = clean.tickSize;
    bucket.bars.push(clean);
  }

  if (grouped.size === 0) {
    return { accepted: 0, updatedBuckets: 0, retentionDays: TICK_ARCHIVE_RETENTION_DAYS };
  }

  const statements: D1PreparedStatementLike[] = [];
  for (const bucket of grouped.values()) {
    let existingBars: CloudFootprintArchiveBar[] = [];
    try {
      const existing = await db
        .prepare('SELECT tick_size, bars_json FROM cloud_footprint_archive WHERE archive_key = ?')
        .bind(bucket.archiveKey)
        .first<{ tick_size: number; bars_json: string }>();
      if (existing?.bars_json) {
        existingBars = parsePackedFpBars(
          existing.bars_json,
          bucket.instrumentId,
          bucket.symbol,
          bucket.provider,
          bucket.timeframe,
          existing.tick_size || bucket.tickSize,
        );
      }
    } catch (err) {
      if (isMissingTableError(err)) {
        return { accepted: 0, updatedBuckets: 0, retentionDays: TICK_ARCHIVE_RETENTION_DAYS };
      }
      throw err;
    }

    const byOpenMs = new Map<number, CloudFootprintArchiveBar>();
    for (const bar of existingBars) {
      if (bar.candleOpenMs >= cutoffMs) byOpenMs.set(bar.candleOpenMs, bar);
    }
    for (const bar of bucket.bars) {
      const prev = byOpenMs.get(bar.candleOpenMs);
      // Prefer more complete / higher trade-count bar when merging same candleOpenMs
      if (!prev || bar.tradeCount >= prev.tradeCount || (bar.isComplete && !prev.isComplete)) {
        byOpenMs.set(bar.candleOpenMs, bar);
      }
    }

    const sortedAsc = Array.from(byOpenMs.values()).sort((a, b) => a.candleOpenMs - b.candleOpenMs);
    const retained =
      sortedAsc.length > MAX_FP_BARS_PER_DAY
        ? sortedAsc.slice(sortedAsc.length - MAX_FP_BARS_PER_DAY)
        : sortedAsc;
    if (retained.length === 0) continue;

    const oldestBarMs = retained[0].candleOpenMs;
    const newestBarMs = retained[retained.length - 1].candleOpenMs;
    const expiresAtMs = newestBarMs + TICK_ARCHIVE_RETENTION_MS;
    const packedJson = JSON.stringify(retained.map(packFpBar));

    statements.push(
      db
        .prepare(
          `INSERT INTO cloud_footprint_archive (
             archive_key, instrument_id, symbol, provider, timeframe, day_bucket, tick_size,
             bars_json, bar_count, oldest_bar_ms, newest_bar_ms, updated_at_ms, expires_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(archive_key) DO UPDATE SET
             symbol = excluded.symbol,
             provider = excluded.provider,
             tick_size = excluded.tick_size,
             bars_json = excluded.bars_json,
             bar_count = excluded.bar_count,
             oldest_bar_ms = excluded.oldest_bar_ms,
             newest_bar_ms = excluded.newest_bar_ms,
             updated_at_ms = excluded.updated_at_ms,
             expires_at_ms = excluded.expires_at_ms`,
        )
        .bind(
          bucket.archiveKey,
          bucket.instrumentId,
          bucket.symbol,
          bucket.provider,
          bucket.timeframe,
          bucket.dayBucket,
          bucket.tickSize,
          packedJson,
          retained.length,
          oldestBarMs,
          newestBarMs,
          nowMs,
          expiresAtMs,
        ),
    );
  }

  if (statements.length > 0) {
    try {
      await db.batch(statements);
    } catch (err) {
      if (isMissingTableError(err)) {
        return { accepted: 0, updatedBuckets: 0, retentionDays: TICK_ARCHIVE_RETENTION_DAYS };
      }
      throw err;
    }
  }

  return {
    accepted,
    updatedBuckets: statements.length,
    retentionDays: TICK_ARCHIVE_RETENTION_DAYS,
  };
}

export async function queryCloudFootprintArchive(
  db: D1DatabaseLike,
  params: {
    instrumentId: string;
    timeframe: string;
    startTimeMs?: number;
    endTimeMs?: number;
    limit?: number;
  },
  nowMs = Date.now(),
): Promise<{
  instrumentId: string;
  timeframe: string;
  retentionDays: number;
  cutoffMs: number;
  tickSize: number;
  count: number;
  candles: CloudFootprintArchiveBar[];
}> {
  const instrumentId = normalizeArchiveInstrumentId(params.instrumentId);
  const timeframe = normalizeArchiveTimeframe(params.timeframe);
  const cutoffMs = nowMs - TICK_ARCHIVE_RETENTION_MS;
  const effectiveStartMs =
    typeof params.startTimeMs === 'number' && Number.isFinite(params.startTimeMs)
      ? Math.max(cutoffMs, Math.floor(params.startTimeMs))
      : cutoffMs;
  const effectiveEndMs =
    typeof params.endTimeMs === 'number' && Number.isFinite(params.endTimeMs) && params.endTimeMs > 0
      ? Math.floor(params.endTimeMs)
      : Number.POSITIVE_INFINITY;
  const limit = Math.max(1, Math.min(500, Math.floor(params.limit ?? 250)));

  if (!instrumentId) {
    return {
      instrumentId: '',
      timeframe,
      retentionDays: TICK_ARCHIVE_RETENTION_DAYS,
      cutoffMs,
      tickSize: 0.01,
      count: 0,
      candles: [],
    };
  }

  let rows: CloudFootprintArchiveRow[] = [];
  try {
    const res = await db
      .prepare(
        `SELECT archive_key, instrument_id, symbol, provider, timeframe, day_bucket, tick_size,
                bars_json, bar_count, oldest_bar_ms, newest_bar_ms, updated_at_ms, expires_at_ms
         FROM cloud_footprint_archive
         WHERE instrument_id = ?
           AND timeframe = ?
           AND expires_at_ms > ?
           AND newest_bar_ms >= ?
           AND oldest_bar_ms <= ?
         ORDER BY day_bucket DESC
         LIMIT 32`,
      )
      .bind(
        instrumentId,
        timeframe,
        nowMs,
        effectiveStartMs,
        Number.isFinite(effectiveEndMs) ? effectiveEndMs : nowMs + 86_400_000,
      )
      .all<CloudFootprintArchiveRow>();
    rows = Array.isArray(res.results) ? res.results : [];
  } catch (err) {
    if (isMissingTableError(err)) {
      return {
        instrumentId,
        timeframe,
        retentionDays: TICK_ARCHIVE_RETENTION_DAYS,
        cutoffMs,
        tickSize: 0.01,
        count: 0,
        candles: [],
      };
    }
    throw err;
  }

  const byOpenMs = new Map<number, CloudFootprintArchiveBar>();
  let tickSize = 0.01;
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    if (Number.isFinite(row.tick_size) && row.tick_size > 0) tickSize = row.tick_size;
    const parsed = parsePackedFpBars(
      row.bars_json,
      row.instrument_id,
      row.symbol,
      row.provider,
      row.timeframe,
      row.tick_size || 0.01,
    );
    for (let i = 0; i < parsed.length; i += 1) {
      const bar = parsed[i];
      if (bar.candleOpenMs < effectiveStartMs || bar.candleOpenMs > effectiveEndMs) continue;
      if (!byOpenMs.has(bar.candleOpenMs)) {
        byOpenMs.set(bar.candleOpenMs, bar);
      }
    }
  }

  const sortedAsc = Array.from(byOpenMs.values()).sort((a, b) => a.candleOpenMs - b.candleOpenMs);
  const sliced = sortedAsc.length > limit ? sortedAsc.slice(sortedAsc.length - limit) : sortedAsc;
  if (sliced.length > 0 && sliced[sliced.length - 1].tickSize > 0) {
    tickSize = sliced[sliced.length - 1].tickSize;
  }

  return {
    instrumentId,
    timeframe,
    retentionDays: TICK_ARCHIVE_RETENTION_DAYS,
    cutoffMs,
    tickSize,
    count: sliced.length,
    candles: sliced,
  };
}

export async function pruneExpiredTickArchive(
  db: D1DatabaseLike,
  nowMs = Date.now(),
): Promise<TickArchivePruneReport> {
  const cutoffMs = nowMs - TICK_ARCHIVE_RETENTION_MS;
  let deletedWhaleRows = 0;
  let deletedFootprintRows = 0;
  let evictedWhaleRows = 0;
  let evictedFootprintRows = 0;

  try {
    const delWhales = await db
      .prepare('DELETE FROM cloud_whale_archive WHERE expires_at_ms <= ? OR newest_ts_ms < ?')
      .bind(nowMs, cutoffMs)
      .run();
    deletedWhaleRows = Number((delWhales.meta as Record<string, unknown> | undefined)?.changes ?? 0);

    const countWhaleRow = await db
      .prepare('SELECT COUNT(*) AS cnt FROM cloud_whale_archive')
      .first<{ cnt: number }>();
    const whaleCount = Number(countWhaleRow?.cnt ?? 0);
    if (whaleCount > MAX_ARCHIVE_ROWS_PER_TABLE) {
      const overflow = whaleCount - MAX_ARCHIVE_ROWS_PER_TABLE;
      const evict = await db
        .prepare(
          `DELETE FROM cloud_whale_archive
           WHERE archive_key IN (
             SELECT archive_key FROM cloud_whale_archive
             ORDER BY updated_at_ms ASC
             LIMIT ?
           )`,
        )
        .bind(overflow)
        .run();
      evictedWhaleRows = Number((evict.meta as Record<string, unknown> | undefined)?.changes ?? 0);
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  try {
    const delFp = await db
      .prepare('DELETE FROM cloud_footprint_archive WHERE expires_at_ms <= ? OR newest_bar_ms < ?')
      .bind(nowMs, cutoffMs)
      .run();
    deletedFootprintRows = Number((delFp.meta as Record<string, unknown> | undefined)?.changes ?? 0);

    const countFpRow = await db
      .prepare('SELECT COUNT(*) AS cnt FROM cloud_footprint_archive')
      .first<{ cnt: number }>();
    const fpCount = Number(countFpRow?.cnt ?? 0);
    if (fpCount > MAX_ARCHIVE_ROWS_PER_TABLE) {
      const overflow = fpCount - MAX_ARCHIVE_ROWS_PER_TABLE;
      const evict = await db
        .prepare(
          `DELETE FROM cloud_footprint_archive
           WHERE archive_key IN (
             SELECT archive_key FROM cloud_footprint_archive
             ORDER BY updated_at_ms ASC
             LIMIT ?
           )`,
        )
        .bind(overflow)
        .run();
      evictedFootprintRows = Number((evict.meta as Record<string, unknown> | undefined)?.changes ?? 0);
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  return {
    deletedWhaleRows,
    deletedFootprintRows,
    evictedWhaleRows,
    evictedFootprintRows,
    cutoffMs,
  };
}
