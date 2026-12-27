/**
 * Pre-Storage 3-Layer Institutional Candle Quality Gate (`candle-quality-gate.ts`).
 *
 * Enforces data hygiene BEFORE candles ever enter Tier-1 RAM (`MarketHotCache`) or
 * Tier-3 DuckDB/Parquet so dirty raw-BID rollover spikes, holiday barcodes, and
 * Bid/Midpoint boundary jumps never permanently poison local storage:
 *
 *  - Layer 1 (Integrity & Calendar Gate): drops malformed OHLCV and closed Forex
 *    weekend / NY-rollover holiday sub-daily barcode bars.
 *  - Layer 2 (Bid+Ask -> Canonical Midpoint Pairing): computes true `(Bid + Ask) / 2`
 *    OHLC from paired Dukascopy `offer_side=B` + `offer_side=A` chunks while rejecting
 *    spread blowouts (> 50 bps FX / > 80 bps metals & oil).
 *  - Layer 3 (Single-Bar Spike Wick & Mixed-Source Boundary Sanitizer): clamps isolated
 *    extreme rollover/bad-tick wicks (> 8x rolling ATR + asset percentage floor on small
 *    bodies that immediately revert) and smooths tiny mixed-source Bid<->Mid micro-gaps
 *    without touching genuine session, weekend, overnight, or news gaps.
 */

import type { StoredCandle } from './types';
import {
  isForexCrypto247Symbol,
  isForexNySeries,
  isForexWeekendSubDailyBar,
} from '../feeds/forex-session-utils';
import { getTimeframeDurationMs } from '../feeds/timeframe-utils';

export interface CandleQualityGateStats {
  droppedMalformed: number;
  droppedClosedCalendar: number;
  clampedSpikeWicks: number;
  smoothedMixedGaps: number;
}

export interface CandleQualityGateResult {
  candles: StoredCandle[];
  stats: CandleQualityGateStats;
}

export interface PairedMidpointRow {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  usedMidpoint: boolean;
  spreadBlowoutSkipped: boolean;
}

const METALS_OR_ENERGY_RE = /^(XAU|XAG|XPT|XPD|USOIL|UKOIL|WTI|BRENT|XNG|NGAS|USTEC|US500|US30|DE40|UK100|JP225)/i;

export function getMaxHealthySpreadRatio(symbol: string): number {
  const clean = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (METALS_OR_ENERGY_RE.test(clean)) {
    return 0.008; // 80 bps max healthy spread for metals/energy/indices
  }
  return 0.005; // 50 bps max healthy spread for FX pairs
}

function getMinSpikeWickRatio(instrumentId: string, symbol: string): number {
  const upperId = instrumentId.trim().toUpperCase();
  const cleanSym = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (isForexCrypto247Symbol(cleanSym) || upperId.startsWith('BINANCE:') || upperId.startsWith('COINDCX:')) {
    return 0.025; // 2.5% floor for 24/7 crypto so real liquidation cascades are preserved
  }
  if (METALS_OR_ENERGY_RE.test(cleanSym)) {
    return 0.012; // 1.2% floor for gold/silver/oil/indices
  }
  if (isForexNySeries(upperId) || isForexNySeries(cleanSym)) {
    return 0.0045; // 45 bps floor for FX pairs (never clips normal news volatility, catches 50-250 pip rollover spikes)
  }
  return 0.025; // 2.5% floor for NSE/BSE equities & derivatives
}

export function isValidStoredCandle(c: StoredCandle | null | undefined): c is StoredCandle {
  if (!c) return false;
  if (!Number.isFinite(c.openTimeMs) || c.openTimeMs <= 0) return false;
  if (
    !Number.isFinite(c.open) ||
    !Number.isFinite(c.high) ||
    !Number.isFinite(c.low) ||
    !Number.isFinite(c.close)
  ) {
    return false;
  }
  if (c.open <= 0 || c.high <= 0 || c.low <= 0 || c.close <= 0) {
    return false;
  }
  if (c.high < c.low) return false;
  return true;
}

/**
 * Pairs Dukascopy raw Bid (`offer_side=B`) and Ask (`offer_side=A`) rows into canonical
 * Midpoint `(Bid + Ask) / 2` OHLC with true Ask/Bid volume split.
 *
 * When a bucket exhibits an extreme spread blowout (`(ask - bid) / mid > maxSpreadRatio`),
 * the distorted spread side is rejected instead of printing an artificial rollover wick.
 */
export function pairDukascopyBidAskToMidpoint(params: {
  bidRows: ReadonlyArray<[number, number, number, number, number, number]>;
  askRows: ReadonlyArray<[number, number, number, number, number, number]>;
  symbol: string;
  bucketMs: number;
  pricePrecision: number;
}): Map<number, PairedMidpointRow> {
  const { bidRows, askRows, symbol, bucketMs, pricePrecision } = params;
  const roundFactor = 10 ** Math.max(0, Math.min(8, pricePrecision));
  const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;
  const maxSpreadRatio = getMaxHealthySpreadRatio(symbol);

  const askByBucket = new Map<number, { o: number; h: number; l: number; c: number; v: number }>();
  for (const row of askRows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const rawTs = Number(row[0]);
    const o = Number(row[1]);
    const h = Number(row[2]);
    const l = Number(row[3]);
    const c = Number(row[4]);
    const v = Number(row[5] ?? 0);
    if (!Number.isFinite(rawTs) || rawTs <= 0) continue;
    if (![o, h, l, c].every((x) => Number.isFinite(x) && x > 0)) continue;
    const tsMs = rawTs < 1e12 ? rawTs * 1000 : rawTs;
    const bOpen = Math.floor(tsMs / bucketMs) * bucketMs;
    askByBucket.set(bOpen, {
      o,
      h: Math.max(o, h, l, c),
      l: Math.min(o, h, l, c),
      c,
      v: Number.isFinite(v) && v >= 0 ? v : 0,
    });
  }

  const out = new Map<number, PairedMidpointRow>();
  for (const row of bidRows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const rawTs = Number(row[0]);
    const bo = Number(row[1]);
    const bh = Number(row[2]);
    const bl = Number(row[3]);
    const bc = Number(row[4]);
    const bvRaw = Number(row[5] ?? 0);
    if (!Number.isFinite(rawTs) || rawTs <= 0) continue;
    if (![bo, bh, bl, bc].every((x) => Number.isFinite(x) && x > 0)) continue;
    const tsMs = rawTs < 1e12 ? rawTs * 1000 : rawTs;
    const bOpen = Math.floor(tsMs / bucketMs) * bucketMs;
    const bHigh = Math.max(bo, bh, bl, bc);
    const bLow = Math.min(bo, bh, bl, bc);
    const bidVol = Number.isFinite(bvRaw) && bvRaw > 0 ? bvRaw : 0;

    const ask = askByBucket.get(bOpen);
    if (ask) {
      const midClose = (bc + ask.c) / 2;
      const midOpen = (bo + ask.o) / 2;
      const closeSpreadRatio = midClose > 0 ? Math.abs(ask.c - bc) / midClose : Infinity;
      const openSpreadRatio = midOpen > 0 ? Math.abs(ask.o - bo) / midOpen : Infinity;
      // Check extreme one-sided low/high spread divergence (classic NY rollover bid drop)
      const lowSpreadRatio = midClose > 0 ? Math.abs(ask.l - bLow) / midClose : Infinity;
      const highSpreadRatio = midClose > 0 ? Math.abs(ask.h - bHigh) / midClose : Infinity;

      const bodySpreadBlowout =
        closeSpreadRatio > maxSpreadRatio || openSpreadRatio > maxSpreadRatio || ask.c < bc * 0.995;

      if (!bodySpreadBlowout) {
        const safeOpen = snap(midOpen);
        const safeClose = snap(midClose);
        // If BID low plunged solely due to rollover spread widening (while ASK low stayed near body),
        // avoid dragging Midpoint low down by half the spread blowout.
        const rawMidLow =
          lowSpreadRatio > maxSpreadRatio && midClose > 0
            ? Math.min(safeOpen, safeClose, ask.l - (ask.c - bc) / 2)
            : (bLow + ask.l) / 2;
        const rawMidHigh =
          highSpreadRatio > maxSpreadRatio && midClose > 0
            ? Math.max(safeOpen, safeClose, bHigh + (ask.c - bc) / 2)
            : (bHigh + ask.h) / 2;
        const safeHigh = snap(Math.max(safeOpen, safeClose, rawMidHigh));
        const safeLow = snap(Math.min(safeOpen, safeClose, rawMidLow));
        const askVol = ask.v;
        out.set(bOpen, {
          openTimeMs: bOpen,
          open: safeOpen,
          high: safeHigh,
          low: safeLow,
          close: safeClose,
          volume: askVol + bidVol,
          buyVolume: askVol,
          sellVolume: bidVol,
          usedMidpoint: true,
          spreadBlowoutSkipped: lowSpreadRatio > maxSpreadRatio || highSpreadRatio > maxSpreadRatio,
        });
        continue;
      }

      // Spread blew out across the entire candle: keep volumes balanced and fall back to tightest body
      const safeOpen = snap(bo);
      const safeClose = snap(bc);
      out.set(bOpen, {
        openTimeMs: bOpen,
        open: safeOpen,
        high: snap(Math.max(safeOpen, safeClose)),
        low: snap(Math.min(safeOpen, safeClose)),
        close: safeClose,
        volume: ask.v + bidVol,
        buyVolume: ask.v,
        sellVolume: bidVol,
        usedMidpoint: false,
        spreadBlowoutSkipped: true,
      });
      continue;
    }

    // Bid-only fallback when Ask side wasn't fetched
    const range = bHigh - bLow;
    const buyRatio =
      range > 0
        ? Math.max(0.15, Math.min(0.85, (bc - bLow) / range))
        : bc >= bo
          ? 0.55
          : 0.45;
    const buyVol = bidVol > 0 ? Number((bidVol * buyRatio).toFixed(4)) : 0;
    const sellVol = bidVol > 0 ? Number(Math.max(0, bidVol - buyVol).toFixed(4)) : 0;
    out.set(bOpen, {
      openTimeMs: bOpen,
      open: snap(bo),
      high: snap(bHigh),
      low: snap(bLow),
      close: snap(bc),
      volume: bidVol,
      buyVolume: buyVol,
      sellVolume: sellVol,
      usedMidpoint: false,
      spreadBlowoutSkipped: false,
    });
  }

  return out;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isLiveOrMixedQuoteSource(source?: string | null): boolean {
  const s = String(source || '').trim().toUpperCase();
  return (
    s.includes('SWISSQUOTE') ||
    s.includes('LIVE') ||
    s === 'DUKASCOPY_ECN' ||
    s === 'EXNESS_REST'
  );
}

/**
 * Sanitizes a same-series batch of candles BEFORE writing to `MarketHotCache` and `DuckDbMarketStore`.
 *
 * @param incomingCandles Unsanitized candles belonging to a single `(instrumentId, timeframe)` series.
 * @param contextTail Optional recent clean candles already stored in `MarketHotCache` for rolling ATR context.
 */
export function sanitizeSeriesBatchBeforeStorage(
  incomingCandles: readonly StoredCandle[],
  contextTail: readonly StoredCandle[] = [],
): CandleQualityGateResult {
  const stats: CandleQualityGateStats = {
    droppedMalformed: 0,
    droppedClosedCalendar: 0,
    clampedSpikeWicks: 0,
    smoothedMixedGaps: 0,
  };
  if (incomingCandles.length === 0) {
    return { candles: [], stats };
  }

  const first = incomingCandles[0];
  const instrumentId = first.instrumentId.trim().toUpperCase();
  const symbol = first.symbol.trim().toUpperCase();
  const timeframe = first.timeframe.trim();
  const tfMs = getTimeframeDurationMs(timeframe);
  const isForexNy =
    (isForexNySeries(instrumentId) || isForexNySeries(symbol)) &&
    !isForexCrypto247Symbol(symbol);
  const minSpikeRatio = getMinSpikeWickRatio(instrumentId, symbol);

  // Layer 1: Integrity & Closed Calendar Gate
  const valid: StoredCandle[] = [];
  for (const raw of incomingCandles) {
    if (!isValidStoredCandle(raw)) {
      stats.droppedMalformed += 1;
      continue;
    }
    if (
      isForexNy &&
      tfMs > 0 &&
      tfMs < 86_400_000 &&
      isForexWeekendSubDailyBar(raw, tfMs, symbol)
    ) {
      stats.droppedClosedCalendar += 1;
      continue;
    }
    // Enforce basic OHLC envelope invariant + non-negative finite volume cleanly
    const fixedHigh = Math.max(raw.open, raw.high, raw.low, raw.close);
    const fixedLow = Math.min(raw.open, raw.high, raw.low, raw.close);
    const safeVol = Number.isFinite(raw.volume) && raw.volume >= 0 ? raw.volume : 0;
    const safeBuy =
      typeof raw.buyVolume === 'number'
        ? Number.isFinite(raw.buyVolume) && raw.buyVolume >= 0
          ? raw.buyVolume
          : 0
        : undefined;
    const safeSell =
      typeof raw.sellVolume === 'number'
        ? Number.isFinite(raw.sellVolume) && raw.sellVolume >= 0
          ? raw.sellVolume
          : 0
        : undefined;
    const needsFix =
      fixedHigh !== raw.high ||
      fixedLow !== raw.low ||
      safeVol !== raw.volume ||
      (safeBuy !== undefined && safeBuy !== raw.buyVolume) ||
      (safeSell !== undefined && safeSell !== raw.sellVolume);
    valid.push(
      needsFix
        ? {
            ...raw,
            high: fixedHigh,
            low: fixedLow,
            volume: safeVol,
            ...(safeBuy !== undefined ? { buyVolume: safeBuy } : {}),
            ...(safeSell !== undefined ? { sellVolume: safeSell } : {}),
          }
        : raw,
    );
  }

  if (valid.length === 0) {
    return { candles: [], stats };
  }

  // Sort chronologically and deduplicate identical openTimeMs (preferring completed / newer bar)
  // so duplicate bars in one batch never inject artificial TR=0 rows or bypass spike-wick checks.
  valid.sort((a, b) => a.openTimeMs - b.openTimeMs);
  const dedupedValid: StoredCandle[] = [];
  for (let i = 0; i < valid.length; i += 1) {
    const cur = valid[i];
    const prev = dedupedValid.length > 0 ? dedupedValid[dedupedValid.length - 1] : null;
    if (prev && prev.openTimeMs === cur.openTimeMs) {
      const preferCur =
        (cur.isComplete && !prev.isComplete) ||
        (cur.isComplete === prev.isComplete && (cur.updatedAtMs ?? 0) >= (prev.updatedAtMs ?? 0));
      if (preferCur) {
        dedupedValid[dedupedValid.length - 1] = cur;
      }
    } else {
      dedupedValid.push(cur);
    }
  }
  valid.length = 0;
  for (let i = 0; i < dedupedValid.length; i += 1) valid.push(dedupedValid[i]);

  // Build rolling True Range window from contextTail (exclude bars being overwritten)
  const incomingOpenSet = new Set(valid.map((c) => c.openTimeMs));
  const cleanContext = contextTail
    .filter((c) => isValidStoredCandle(c) && !incomingOpenSet.has(c.openTimeMs))
    .sort((a, b) => a.openTimeMs - b.openTimeMs)
    .slice(-24);

  const trWindow: number[] = [];
  let prevCloseForTr: number | null = null;
  for (const c of cleanContext) {
    const tr =
      prevCloseForTr !== null
        ? Math.max(c.high - c.low, Math.abs(c.high - prevCloseForTr), Math.abs(c.low - prevCloseForTr))
        : c.high - c.low;
    if (Number.isFinite(tr) && tr >= 0) {
      trWindow.push(tr);
    }
    prevCloseForTr = c.close;
  }

  let prevAccepted: StoredCandle | null =
    cleanContext.length > 0 ? cleanContext[cleanContext.length - 1] : null;

  const sanitized: StoredCandle[] = [];

  for (let i = 0; i < valid.length; i += 1) {
    let cur = valid[i];
    const next = i + 1 < valid.length ? valid[i + 1] : null;

    // Layer 3A: Mixed-source Bid<->Midpoint tiny intra-session micro-gap smoothing
    // Only applies on consecutive same-session Forex bars (exact 1*tfMs step) where source switched
    // (e.g., Dukascopy raw BID -> Swissquote Midpoint live) and gap is tiny (<= 4 bps).
    // Preserves 100% of genuine news (> 4 bps), rollover, weekend, holiday, and NSE overnight gaps!
    if (
      isForexNy &&
      tfMs > 0 &&
      tfMs <= 14_400_000 &&
      prevAccepted &&
      cur.openTimeMs === prevAccepted.openTimeMs + tfMs &&
      prevAccepted.source !== cur.source &&
      (isLiveOrMixedQuoteSource(prevAccepted.source) || isLiveOrMixedQuoteSource(cur.source))
    ) {
      const gapRatio = Math.abs(cur.open - prevAccepted.close) / Math.max(1e-9, prevAccepted.close);
      if (gapRatio > 0 && gapRatio <= 0.0004) {
        const bridgedOpen = prevAccepted.close;
        cur = {
          ...cur,
          open: bridgedOpen,
          high: Math.max(cur.high, bridgedOpen),
          low: Math.min(cur.low, bridgedOpen),
        };
        stats.smoothedMixedGaps += 1;
      }
    }

    // Layer 3B: Single-Bar Rollover / Bad-Tick Isolated Spike Wick Gate
    // Requires at least 5 reference bars so short synthetic test fixtures are never distorted.
    if (trWindow.length >= 5) {
      const refTr = median(trWindow.slice(-20));
      const midPrice = (cur.open + cur.close) / 2;
      const bodyTop = Math.max(cur.open, cur.close);
      const bodyBottom = Math.min(cur.open, cur.close);
      const bodySize = bodyTop - bodyBottom;
      const upperWick = cur.high - bodyTop;
      const lowerWick = bodyBottom - cur.low;
      const spikeThreshold = Math.max(refTr * 8, midPrice * minSpikeRatio);
      const isSmallBody = bodySize <= Math.max(refTr * 2.5, midPrice * (minSpikeRatio * 0.45));

      if (isSmallBody && spikeThreshold > 0) {
        let nextHigh = cur.high;
        let nextLow = cur.low;
        let clamped = false;

        // Check isolated upper spike (next bar, if present, does not sustain near the spike high)
        if (upperWick > spikeThreshold) {
          const prevSustained = prevAccepted !== null && prevAccepted.high >= bodyTop + upperWick * 0.5;
          const nextSustained = next !== null && next.high >= bodyTop + upperWick * 0.5;
          if (!prevSustained && !nextSustained) {
            const maxAllowedWick = Math.max(refTr * 3, bodySize * 1.5, midPrice * (minSpikeRatio * 0.35));
            nextHigh = Math.max(bodyTop, bodyTop + maxAllowedWick);
            clamped = true;
          }
        }

        // Check isolated lower spike (classic raw-BID NY rollover downward blowout wick)
        if (lowerWick > spikeThreshold) {
          const prevSustained = prevAccepted !== null && prevAccepted.low <= bodyBottom - lowerWick * 0.5;
          const nextSustained = next !== null && next.low <= bodyBottom - lowerWick * 0.5;
          if (!prevSustained && !nextSustained) {
            const maxAllowedWick = Math.max(refTr * 3, bodySize * 1.5, midPrice * (minSpikeRatio * 0.35));
            nextLow = Math.min(bodyBottom, bodyBottom - maxAllowedWick);
            clamped = true;
          }
        }

        if (clamped) {
          cur = { ...cur, high: nextHigh, low: nextLow };
          stats.clampedSpikeWicks += 1;
        }
      }
    }

    // Update rolling TR window with sanitized bar
    const barTr =
      prevAccepted !== null
        ? Math.max(
            cur.high - cur.low,
            Math.abs(cur.high - prevAccepted.close),
            Math.abs(cur.low - prevAccepted.close),
          )
        : cur.high - cur.low;
    if (Number.isFinite(barTr) && barTr >= 0) {
      trWindow.push(barTr);
      if (trWindow.length > 32) {
        trWindow.shift();
      }
    }

    prevAccepted = cur;
    sanitized.push(cur);
  }

  return { candles: sanitized, stats };
}
