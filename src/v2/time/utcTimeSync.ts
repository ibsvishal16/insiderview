/**
 * Single Source of Truth for UTC millisecond synchronization:
 * - Normalizes incoming EXNESS_API ticks strictly to integer UTC ms
 * - Aligns bucket boundaries mathematically via `ts - (ts % timeframeMs)`
 * - Applies user-selectable timezone offsets strictly at the UI render layer
 *   without ever mutating underlying UTC candle timestamps
 */

import {
  CanonicalUtcCandle,
  NormalizedExnessTick,
  RawExnessTick,
  TIMEFRAME_MS,
  TimeframeLabel,
  TimezoneDisplaySelection,
} from '../types/marketSync';

/** Normalize s / ms / us / ns epochs, Date objects, or tz-aware ISO strings strictly to UTC ms. */
export function normalizeExnessTickTimestampMs(rawTs: unknown): number {
  if (rawTs instanceof Date) {
    const ms = rawTs.getTime();
    if (!Number.isFinite(ms) || ms <= 0) {
      throw new RangeError(`Invalid Date timestamp for EXNESS_API tick`);
    }
    return Math.trunc(ms);
  }

  if (typeof rawTs === 'number') {
    if (!Number.isFinite(rawTs) || rawTs <= 0) {
      throw new RangeError(`Invalid numeric EXNESS_API timestamp: ${String(rawTs)}`);
    }
    if (rawTs >= 1e17) return Math.trunc(rawTs / 1_000_000); // nanoseconds -> ms
    if (rawTs >= 1e14) return Math.trunc(rawTs / 1_000); // microseconds -> ms
    if (rawTs >= 1e11) return Math.trunc(rawTs); // milliseconds
    return Math.trunc(rawTs * 1_000); // seconds -> ms
  }

  if (typeof rawTs === 'string') {
    const trimmed = rawTs.trim();
    if (!trimmed) {
      throw new RangeError('Empty timestamp string on EXNESS_API tick');
    }
    if (/^[+-]?\d+(\.\d+)?$/.test(trimmed)) {
      return normalizeExnessTickTimestampMs(Number(trimmed));
    }
    // Require explicit UTC designator ('Z') or numeric offset ('+HH:MM' / '-HH:MM') so naive strings never shift local TZ
    const hasTzDesignator = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
    if (!hasTzDesignator) {
      throw new RangeError(`Naive EXNESS_API timestamp rejected (timezone required): ${trimmed}`);
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new RangeError(`Unparseable ISO-8601 EXNESS_API timestamp: ${trimmed}`);
    }
    return Math.trunc(parsed);
  }

  throw new RangeError(`Unsupported EXNESS_API timestamp type: ${typeof rawTs}`);
}

export function normalizeExnessTick(raw: RawExnessTick): NormalizedExnessTick {
  const symRaw = String(raw.instrumentId || raw.symbol || '').trim().toUpperCase();
  if (!symRaw) {
    throw new RangeError('EXNESS_API tick missing symbol/instrumentId');
  }
  const instrumentId = symRaw.includes(':')
    ? symRaw.startsWith('EXNESS:FOREX:') || symRaw.startsWith('EXNESS:CRYPTO:')
      ? `EXNESS:${symRaw.split(':').pop()}`
      : symRaw
    : `EXNESS:${symRaw}`;

  const rawTs = raw.timestamp_ms ?? raw.ts_ms ?? raw.ts ?? raw.exchange_ts ?? raw.time;
  const exchangeTsMs = normalizeExnessTickTimestampMs(rawTs);

  const bid = typeof raw.bid === 'number' && Number.isFinite(raw.bid) && raw.bid > 0 ? raw.bid : null;
  const ask = typeof raw.ask === 'number' && Number.isFinite(raw.ask) && raw.ask > 0 ? raw.ask : null;
  const explicitPx = raw.mid ?? raw.price;
  const price =
    typeof explicitPx === 'number' && Number.isFinite(explicitPx) && explicitPx > 0
      ? explicitPx
      : bid !== null && ask !== null
        ? (bid + ask) / 2
        : NaN;
  if (!Number.isFinite(price) || price <= 0) {
    throw new RangeError(`Invalid EXNESS_API price/bid/ask on ${instrumentId}`);
  }

  return {
    instrumentId,
    exchange: 'EXNESS',
    broker: 'EXNESS_API',
    price,
    bid,
    ask,
    exchangeTsMs,
    tradeId: raw.tick_id !== undefined && raw.tick_id !== null ? String(raw.tick_id) : null,
  };
}

/** Mathematical UTC boundary alignment: `timestampMs - (timestampMs % timeframeMs)`. */
export function resolveTimeframeMs(timeframeOrMs: TimeframeLabel | string | number): number {
  if (typeof timeframeOrMs === 'number') {
    if (!Number.isFinite(timeframeOrMs) || timeframeOrMs <= 0) {
      throw new RangeError(`Invalid timeframeMs: ${timeframeOrMs}`);
    }
    return Math.trunc(timeframeOrMs);
  }
  const key = timeframeOrMs.trim() as TimeframeLabel;
  const resolved = TIMEFRAME_MS[key];
  if (!resolved) {
    throw new RangeError(`Unsupported timeframe for UTC alignment: ${timeframeOrMs}`);
  }
  return resolved;
}

export function alignUtcBucketMs(
  timestampMs: number,
  timeframeOrMs: TimeframeLabel | string | number,
): number {
  if (!Number.isFinite(timestampMs)) {
    throw new RangeError(`Invalid timestampMs: ${timestampMs}`);
  }
  const ts = Math.trunc(timestampMs);
  const tfMs = resolveTimeframeMs(timeframeOrMs);
  const rem = ((ts % tfMs) + tfMs) % tfMs;
  return ts - rem;
}

/** Parse serialized REST/WS candle object safely into strict numeric UTC ms fields. */
export function parseSerializedCandle(raw: Record<string, unknown>): CanonicalUtcCandle | null {
  const inst = String(raw.instrument_id || raw.instrumentId || '').trim().toUpperCase();
  const tf = String(raw.timeframe || '').trim();
  if (!inst || !tf) return null;

  const bucketRaw = raw.bucket_start_ms ?? raw.openTimeMs ?? raw.bucket_start;
  const updatedRaw = raw.updated_at_ms ?? raw.updatedAtMs ?? raw.updated_at ?? bucketRaw;
  let bucketStartMs: number;
  let updatedAtMs: number;
  try {
    bucketStartMs = normalizeExnessTickTimestampMs(bucketRaw);
    updatedAtMs = normalizeExnessTickTimestampMs(updatedRaw);
  } catch {
    return null;
  }

  const open = Number(raw.open);
  const high = Number(raw.high);
  const low = Number(raw.low);
  const close = Number(raw.close);
  const volume = Number(raw.volume ?? 0);
  const tradeCount = Number(raw.trade_count ?? raw.tradeCount ?? 0);
  if (
    ![open, high, low, close].every((v) => Number.isFinite(v) && v > 0) ||
    !Number.isFinite(volume) ||
    volume < 0
  ) {
    return null;
  }

  const seqRaw = raw.seq;
  return {
    instrumentId: inst,
    timeframe: tf,
    bucketStartMs,
    updatedAtMs,
    open,
    high,
    low,
    close,
    volume,
    tradeCount: Number.isFinite(tradeCount) && tradeCount >= 0 ? Math.trunc(tradeCount) : 0,
    isFinal: Boolean(raw.is_final ?? raw.isFinal ?? false),
    seq: typeof seqRaw === 'number' && Number.isFinite(seqRaw) ? seqRaw : undefined,
  };
}

/**
 * UI-layer-only X-axis / footer timestamp formatting.
 * Never mutates the underlying UTC millisecond timestamp on any candle.
 */
export function formatChartAxisTimestamp(
  utcMs: number,
  timeframe: TimeframeLabel | string,
  selection: TimezoneDisplaySelection = { mode: 'UTC' },
): string {
  const cleanMs = Math.trunc(utcMs);
  const isDaily = timeframe.trim().toUpperCase() === '1D';

  if (selection.mode === 'IANA') {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: selection.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(cleanMs));
    const map = new Map(parts.map((p) => [p.type, p.value]));
    const dateStr = `${map.get('year')}-${map.get('month')}-${map.get('day')}`;
    if (isDaily) return dateStr;
    return `${dateStr} ${map.get('hour')}:${map.get('minute')}`;
  }

  const offsetMin = selection.mode === 'OFFSET' ? Math.trunc(selection.offsetMinutes) : 0;
  const shifted = new Date(cleanMs + offsetMin * 60_000);
  const iso = shifted.toISOString();
  if (isDaily) {
    return iso.slice(0, 10);
  }
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

/** System UTC footer clock helper synced with candle bucket boundary math. */
export class UtcClockSync {
  private serverOffsetMs = 0;

  constructor(private readonly nowFn: () => number = () => Date.now()) {}

  public syncFromServerUtcMs(serverUtcMs: number, clientSampledMs: number = this.nowFn()): void {
    if (Number.isFinite(serverUtcMs) && Number.isFinite(clientSampledMs)) {
      this.serverOffsetMs = Math.trunc(serverUtcMs - clientSampledMs);
    }
  }

  public getUtcMs(): number {
    return Math.trunc(this.nowFn() + this.serverOffsetMs);
  }

  public getAlignedBucketMs(timeframe: TimeframeLabel | string | number): number {
    return alignUtcBucketMs(this.getUtcMs(), timeframe);
  }

  public formatFooterClock(selection: TimezoneDisplaySelection = { mode: 'UTC' }): string {
    const utcMs = this.getUtcMs();
    const offsetMin = selection.mode === 'OFFSET' ? Math.trunc(selection.offsetMinutes) : 0;
    const d = new Date(utcMs + offsetMin * 60_000);
    const iso = d.toISOString();
    if (selection.mode === 'OFFSET' && offsetMin !== 0) {
      const sign = offsetMin > 0 ? '+' : '-';
      const absMin = Math.abs(offsetMin);
      const hh = String(Math.floor(absMin / 60)).padStart(2, '0');
      const mm = String(absMin % 60).padStart(2, '0');
      return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC${sign}${hh}:${mm}`;
    }
    return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
  }
}

const CRYPTO_24_7_CFDS = new Set([
  'BTCUSD',
  'ETHUSD',
  'SOLUSD',
  'XRPUSD',
  'BNBUSD',
  'LTCUSD',
  'DOGEUSD',
  'ADAUSD',
]);

/**
 * Exchange-aware market hours predicate preventing false STALE FEED warnings on weekends.
 * Matches MarketCalendar rules in platform_v2:
 * - Binance / Deribit / Crypto CFDs: open 24/7
 * - EXNESS Forex/Metals: closed Fri 22:00 UTC -> Sun 22:00 UTC
 * - NSE/BSE: open Mon-Fri 03:45 UTC (09:15 IST) -> 10:00 UTC (15:30 IST)
 */
export function isMarketSessionOpen(instrumentId: string, nowUtcMs: number): boolean {
  const clean = instrumentId.trim().toUpperCase();
  const [exchangeRaw, symbolRaw = ''] = clean.split(':', 2);
  const exchange = exchangeRaw || '';
  const symbol = symbolRaw || clean;

  if (exchange === 'BINANCE' || exchange === 'DERIBIT') {
    return true;
  }

  const d = new Date(Math.trunc(nowUtcMs));
  const day = d.getUTCDay(); // 0=Sun .. 5=Fri, 6=Sat
  const minutesOfDay = d.getUTCHours() * 60 + d.getUTCMinutes();

  if (exchange === 'EXNESS' || exchange === 'EXNESS_API') {
    if (CRYPTO_24_7_CFDS.has(symbol)) return true;
    if (day === 6) return false; // Saturday always closed
    if (day === 5 && minutesOfDay >= 22 * 60) return false; // Fri >= 22:00 UTC closed
    if (day === 0 && minutesOfDay < 22 * 60) return false; // Sun < 22:00 UTC closed
    return true;
  }

  if (exchange === 'NSE' || exchange === 'BSE') {
    if (day === 0 || day === 6) return false;
    // IST is fixed UTC+5:30 -> 09:15 IST = 03:45 UTC (225m), 15:30 IST = 10:00 UTC (600m)
    return minutesOfDay >= 3 * 60 + 45 && minutesOfDay < 10 * 60;
  }

  return true;
}
