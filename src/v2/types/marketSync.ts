/**
 * Strict TypeScript contracts for UTC synchronization, EXNESS_API ticks,
 * resilient multiplexed WebSocket streaming, and 60fps chart render buffering.
 */

export type TimeframeLabel = '1m' | '5m' | '15m' | '30m' | '1H' | '1h' | '1D';

export const TIMEFRAME_MS: Readonly<Record<TimeframeLabel, number>> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1H': 3_600_000,
  '1h': 3_600_000,
  '1D': 86_400_000,
};

export type FeedStatusCode = 'LIVE REST' | 'STALE FEED' | 'RECONNECTING' | 'DISCONNECTED';

export type FeedBadgeTone = 'green' | 'amber' | 'red' | 'neutral';

export interface FeedStatusBadgeState {
  status: FeedStatusCode;
  tone: FeedBadgeTone;
  reason?: string;
  updatedAtMs: number;
}

export type TimezoneDisplaySelection =
  | { mode: 'UTC'; label?: string }
  | { mode: 'OFFSET'; offsetMinutes: number; label?: string }
  | { mode: 'IANA'; timeZone: string; label?: string };

export interface RawExnessTick {
  instrumentId?: string;
  symbol?: string;
  price?: number | null;
  mid?: number | null;
  bid?: number | null;
  ask?: number | null;
  timestamp_ms?: number | string | null;
  ts_ms?: number | string | null;
  ts?: number | string | null;
  exchange_ts?: number | string | Date | null;
  time?: number | string | Date | null;
  tick_id?: string | number | null;
}

export interface NormalizedExnessTick {
  instrumentId: string;
  exchange: 'EXNESS';
  broker: 'EXNESS_API';
  price: number;
  bid: number | null;
  ask: number | null;
  exchangeTsMs: number;
  tradeId: string | null;
}

export interface CanonicalUtcCandle {
  instrumentId: string;
  timeframe: TimeframeLabel | string;
  bucketStartMs: number;
  updatedAtMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  tradeCount: number;
  isFinal: boolean;
  seq?: number;
}

export interface BackfillCandlesRequest {
  instrumentId: string;
  timeframe: TimeframeLabel | string;
  startTimeMs: number;
  endTimeMs: number;
}
