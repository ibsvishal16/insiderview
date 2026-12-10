/**
 * Dukascopy Swiss ECN `.bi5` Real-Tick Decoder & Lee-Ready Quote-Rule Footprint Classifier.
 *
 * Zero external npm dependencies:
 *  - Pure TypeScript standard LZMA1 raw decoder (`decompressLzmaRaw`) for Dukascopy `.bi5` files
 *  - 20-byte big-endian record parser (`uint32 deltaMs, uint32 askInt, uint32 bidInt, float32 askVol, float32 bidVol`)
 *  - Lee-Ready / Quote-Rule aggressor classifier (`classifySwissEcnTicks`) converting millisecond
 *    ECN Bid/Ask quotes into `TimeSalesTick[]` with `provider: 'EXNESS_API'`
 *  - Bounded LRU hourly `.bi5` cache (`maxHours = 96`) so repeated pan/zoom never re-downloads
 */

import type { TimeSalesTick } from '../storage/types';
import type { FeedFetchFn } from './types';

export interface RawSwissEcnTick {
  timestampMs: number;
  ask: number;
  bid: number;
  askVol: number;
  bidVol: number;
}

const DEFAULT_DUKASCOPY_BI5_BASE_URL = 'https://datafeed.dukascopy.com/datafeed';
const MAX_UNPACKED_BYTES = 32 * 1024 * 1024; // 32 MB safety cap against corrupt headers
const MAX_DICT_BYTES = 32 * 1024 * 1024;

// ============================================================================
// Pure TypeScript Standard LZMA1 Raw Decoder (for `.bi5` files)
// ============================================================================

const K_NUM_POS_BITS_MAX = 4;
const K_NUM_STATES = 12;
const K_NUM_LEN_TO_POS_STATES = 4;
const K_NUM_ALIGN_BITS = 4;
const K_START_POS_MODEL_INDEX = 4;
const K_END_POS_MODEL_INDEX = 14;
const K_NUM_FULL_DISTANCES = 1 << (K_END_POS_MODEL_INDEX >> 1);
const K_NUM_LOW_LEN_BITS = 3;
const K_NUM_MID_LEN_BITS = 3;
const K_NUM_HIGH_LEN_BITS = 8;
const K_NUM_LOW_LEN_SYMBOLS = 1 << K_NUM_LOW_LEN_BITS;
const K_NUM_MID_LEN_SYMBOLS = 1 << K_NUM_MID_LEN_BITS;
const K_MATCH_MIN_LEN = 2;
const K_BIT_MODEL_TOTAL_BITS = 11;
const K_BIT_MODEL_TOTAL = 1 << K_BIT_MODEL_TOTAL_BITS;
const K_NUM_MOVE_BITS = 5;
const K_TOP_VALUE = 0x01000000;

class LzmaRangeDecoder {
  private readonly buf: Uint8Array;
  private pos: number;
  private overrunBytes = 0;
  private range = 0xffffffff;
  private code = 0;

  constructor(buf: Uint8Array, offset: number) {
    this.buf = buf;
    this.pos = offset;
    for (let i = 0; i < 5; i += 1) {
      this.code = ((this.code << 8) | this.readByte()) >>> 0;
    }
  }

  private readByte(): number {
    if (this.pos < this.buf.length) {
      return this.buf[this.pos++];
    }
    this.overrunBytes += 1;
    return 0;
  }

  public isTruncated(): boolean {
    return this.overrunBytes > 16;
  }

  private normalize(): void {
    if (this.range < K_TOP_VALUE) {
      this.range = (this.range << 8) >>> 0;
      this.code = ((this.code << 8) | this.readByte()) >>> 0;
    }
  }

  public decodeBit(probs: Uint16Array, index: number): number {
    const prob = probs[index];
    const bound = ((this.range >>> K_BIT_MODEL_TOTAL_BITS) * prob) >>> 0;
    if (this.code < bound) {
      this.range = bound;
      probs[index] = prob + ((K_BIT_MODEL_TOTAL - prob) >>> K_NUM_MOVE_BITS);
      this.normalize();
      return 0;
    }
    this.range = (this.range - bound) >>> 0;
    this.code = (this.code - bound) >>> 0;
    probs[index] = prob - (prob >>> K_NUM_MOVE_BITS);
    this.normalize();
    return 1;
  }

  public decodeDirectBits(numBits: number): number {
    let res = 0;
    for (let i = numBits; i > 0; i -= 1) {
      this.range = this.range >>> 1;
      const t = this.code >= this.range ? 1 : 0;
      if (t) {
        this.code = (this.code - this.range) >>> 0;
      }
      res = (res << 1) | t;
      this.normalize();
    }
    return res >>> 0;
  }

  public decodeBitTree(probs: Uint16Array, offset: number, numBits: number): number {
    let m = 1;
    for (let i = 0; i < numBits; i += 1) {
      m = (m << 1) | this.decodeBit(probs, offset + m);
    }
    return m - (1 << numBits);
  }

  public decodeReverseBitTree(probs: Uint16Array, offset: number, numBits: number): number {
    let m = 1;
    let symbol = 0;
    for (let i = 0; i < numBits; i += 1) {
      const bit = this.decodeBit(probs, offset + m);
      m = (m << 1) | bit;
      symbol |= bit << i;
    }
    return symbol;
  }
}

class LzmaLenDecoder {
  private readonly choice = new Uint16Array(2);
  private readonly lowCoder = new Uint16Array((1 << K_NUM_POS_BITS_MAX) * K_NUM_LOW_LEN_SYMBOLS);
  private readonly midCoder = new Uint16Array((1 << K_NUM_POS_BITS_MAX) * K_NUM_MID_LEN_SYMBOLS);
  private readonly highCoder = new Uint16Array(1 << K_NUM_HIGH_LEN_BITS);

  constructor() {
    this.choice.fill(K_BIT_MODEL_TOTAL >> 1);
    this.lowCoder.fill(K_BIT_MODEL_TOTAL >> 1);
    this.midCoder.fill(K_BIT_MODEL_TOTAL >> 1);
    this.highCoder.fill(K_BIT_MODEL_TOTAL >> 1);
  }

  public decode(rc: LzmaRangeDecoder, posState: number): number {
    if (rc.decodeBit(this.choice, 0) === 0) {
      return rc.decodeBitTree(this.lowCoder, posState * K_NUM_LOW_LEN_SYMBOLS, K_NUM_LOW_LEN_BITS);
    }
    if (rc.decodeBit(this.choice, 1) === 0) {
      return (
        K_NUM_LOW_LEN_SYMBOLS +
        rc.decodeBitTree(this.midCoder, posState * K_NUM_MID_LEN_SYMBOLS, K_NUM_MID_LEN_BITS)
      );
    }
    return (
      K_NUM_LOW_LEN_SYMBOLS +
      K_NUM_MID_LEN_SYMBOLS +
      rc.decodeBitTree(this.highCoder, 0, K_NUM_HIGH_LEN_BITS)
    );
  }
}

/**
 * Pure TypeScript LZMA1 raw decompressor (compatible with Dukascopy `.bi5` archives).
 * Expects standard 13-byte `.lzma` header (`props[1] + dictSize[4] + unpackedSize[8]`).
 */
export function decompressLzmaRaw(input: Uint8Array): Uint8Array {
  if (input.length === 0) return new Uint8Array(0);
  if (input.length < 18) {
    throw new Error(`Invalid LZMA buffer: too short (${input.length} bytes)`);
  }

  const props = input[0];
  if (props >= 9 * 5 * 5) {
    throw new Error(`Invalid LZMA properties byte: ${props}`);
  }
  const lc = props % 9;
  const rem = Math.floor(props / 9);
  const lp = rem % 5;
  const pb = Math.floor(rem / 5);

  const dv = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const rawDictSize = dv.getUint32(1, true);
  if (rawDictSize > MAX_DICT_BYTES) {
    throw new Error(`LZMA dictionary size exceeds safe limit: ${rawDictSize}`);
  }
  const dictSize = Math.max(4096, rawDictSize);

  const sizeLo = dv.getUint32(5, true);
  const sizeHi = dv.getUint32(9, true);
  const isUnknownSize = sizeLo === 0xffffffff && sizeHi === 0xffffffff;
  const unpackedSize = isUnknownSize ? MAX_UNPACKED_BYTES : sizeHi * 0x100000000 + sizeLo;
  if (!isUnknownSize && (unpackedSize < 0 || unpackedSize > MAX_UNPACKED_BYTES)) {
    throw new Error(`LZMA unpacked size out of safe bounds: ${unpackedSize}`);
  }
  if (unpackedSize === 0) return new Uint8Array(0);

  const posStateMask = (1 << pb) - 1;
  const litPosMask = (1 << lp) - 1;

  const isMatch = new Uint16Array(K_NUM_STATES << K_NUM_POS_BITS_MAX);
  const isRep = new Uint16Array(K_NUM_STATES);
  const isRepG0 = new Uint16Array(K_NUM_STATES);
  const isRepG1 = new Uint16Array(K_NUM_STATES);
  const isRepG2 = new Uint16Array(K_NUM_STATES);
  const isRep0Long = new Uint16Array(K_NUM_STATES << K_NUM_POS_BITS_MAX);
  const posSlot = new Uint16Array(K_NUM_LEN_TO_POS_STATES * 64);
  const posDecoders = new Uint16Array(K_NUM_FULL_DISTANCES);
  const alignDecoders = new Uint16Array(1 << K_NUM_ALIGN_BITS);
  const litProbs = new Uint16Array(0x300 << (lc + lp));

  const initHalf = K_BIT_MODEL_TOTAL >> 1;
  isMatch.fill(initHalf);
  isRep.fill(initHalf);
  isRepG0.fill(initHalf);
  isRepG1.fill(initHalf);
  isRepG2.fill(initHalf);
  isRep0Long.fill(initHalf);
  posSlot.fill(initHalf);
  posDecoders.fill(initHalf);
  alignDecoders.fill(initHalf);
  litProbs.fill(initHalf);

  const lenDecoder = new LzmaLenDecoder();
  const repLenDecoder = new LzmaLenDecoder();
  const rc = new LzmaRangeDecoder(input, 13);

  const outChunks: Uint8Array[] = [];
  let outBuf = new Uint8Array(isUnknownSize ? 65536 : unpackedSize);
  let outPos = 0;
  let totalWritten = 0;

  const dict = new Uint8Array(dictSize);
  let dictPos = 0;

  const putByte = (b: number): void => {
    dict[dictPos] = b;
    dictPos += 1;
    if (dictPos === dictSize) dictPos = 0;

    if (outPos === outBuf.length) {
      outChunks.push(outBuf);
      outBuf = new Uint8Array(Math.min(1024 * 1024, outBuf.length * 2));
      outPos = 0;
    }
    outBuf[outPos++] = b;
    totalWritten += 1;
  };

  const getByte = (dist: number): number => {
    let idx = dictPos - dist - 1;
    if (idx < 0) idx += dictSize;
    return dict[idx];
  };

  let state = 0;
  let rep0 = 0;
  let rep1 = 0;
  let rep2 = 0;
  let rep3 = 0;

  while (totalWritten < unpackedSize) {
    if (rc.isTruncated()) {
      if (isUnknownSize) break;
      throw new Error(`Truncated LZMA stream at output byte ${totalWritten}`);
    }
    const posState = totalWritten & posStateMask;
    const matchIdx = (state << K_NUM_POS_BITS_MAX) + posState;

    if (rc.decodeBit(isMatch, matchIdx) === 0) {
      const prevByte = totalWritten > 0 ? getByte(0) : 0;
      const litState = ((totalWritten & litPosMask) << lc) + (prevByte >>> (8 - lc));
      const litBase = litState * 0x300;
      let symbol = 1;

      if (state >= 7) {
        let matchByte = getByte(rep0);
        while (symbol < 0x100) {
          const matchBit = (matchByte >>> 7) & 1;
          matchByte = (matchByte << 1) & 0xff;
          const bit = rc.decodeBit(litProbs, litBase + ((1 + matchBit) << 8) + symbol);
          symbol = (symbol << 1) | bit;
          if (matchBit !== bit) break;
        }
      }
      while (symbol < 0x100) {
        symbol = (symbol << 1) | rc.decodeBit(litProbs, litBase + symbol);
      }
      putByte(symbol & 0xff);
      state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
    } else {
      let len: number;
      if (rc.decodeBit(isRep, state) === 1) {
        if (rc.decodeBit(isRepG0, state) === 0) {
          if (rc.decodeBit(isRep0Long, matchIdx) === 0) {
            if (rep0 >= dictSize || rep0 >= totalWritten) {
              throw new Error(`Corrupt LZMA ShortRep distance: ${rep0} at pos ${totalWritten}`);
            }
            state = state < 7 ? 9 : 11;
            putByte(getByte(rep0));
            continue;
          }
        } else {
          let dist: number;
          if (rc.decodeBit(isRepG1, state) === 0) {
            dist = rep1;
          } else {
            if (rc.decodeBit(isRepG2, state) === 0) {
              dist = rep2;
            } else {
              dist = rep3;
              rep3 = rep2;
            }
            rep2 = rep1;
          }
          rep1 = rep0;
          rep0 = dist;
        }
        len = repLenDecoder.decode(rc, posState) + K_MATCH_MIN_LEN;
        state = state < 7 ? 8 : 11;
      } else {
        rep3 = rep2;
        rep2 = rep1;
        rep1 = rep0;
        len = lenDecoder.decode(rc, posState) + K_MATCH_MIN_LEN;
        state = state < 7 ? 7 : 10;

        const lenToPosState = Math.min(len - K_MATCH_MIN_LEN, K_NUM_LEN_TO_POS_STATES - 1);
        const slot = rc.decodeBitTree(posSlot, lenToPosState * 64, 6);
        if (slot >= K_START_POS_MODEL_INDEX) {
          const numDirectBits = (slot >> 1) - 1;
          rep0 = (((2 | (slot & 1)) << numDirectBits) >>> 0);
          if (slot < K_END_POS_MODEL_INDEX) {
            rep0 = (rep0 + rc.decodeReverseBitTree(posDecoders, rep0 - slot - 1, numDirectBits)) >>> 0;
          } else {
            rep0 =
              (rep0 + ((rc.decodeDirectBits(numDirectBits - K_NUM_ALIGN_BITS) << K_NUM_ALIGN_BITS) >>> 0)) >>>
              0;
            rep0 = (rep0 + rc.decodeReverseBitTree(alignDecoders, 0, K_NUM_ALIGN_BITS)) >>> 0;
          }
        } else {
          rep0 = slot;
        }
        // End-of-stream marker
        if (rep0 === 0xffffffff) {
          break;
        }
      }

      if (rep0 >= dictSize || rep0 >= totalWritten) {
        throw new Error(`Corrupt LZMA back-reference distance: ${rep0} at pos ${totalWritten}`);
      }
      for (let i = 0; i < len && totalWritten < unpackedSize; i += 1) {
        putByte(getByte(rep0));
      }
    }
  }

  if (outChunks.length === 0) {
    return outBuf.subarray(0, outPos);
  }
  const merged = new Uint8Array(totalWritten);
  let cursor = 0;
  for (const chunk of outChunks) {
    merged.set(chunk, cursor);
    cursor += chunk.length;
  }
  merged.set(outBuf.subarray(0, outPos), cursor);
  return merged;
}

// ============================================================================
// Dukascopy `.bi5` Record Parser & Quote-Rule Aggressor Classifier
// ============================================================================

export function toDukascopyBi5Symbol(symbolOrDukascopy: string): string {
  const clean = symbolOrDukascopy.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean === 'USOIL' || clean === 'WTIUSD') return 'LIGHTCMDUSD';
  if (clean === 'UKOIL' || clean === 'BRENTUSD') return 'BRENTCMDUSD';
  return clean;
}

export function getDukascopyPointScale(symbol: string): number {
  const upper = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (upper.endsWith('JPY')) return 1_000;
  if (
    upper.startsWith('XAU') ||
    upper.startsWith('XAG') ||
    upper.includes('OIL') ||
    upper.includes('CMD')
  ) {
    return 1_000;
  }
  if (upper === 'BTCUSD' || upper === 'ETHUSD') return 10;
  return 100_000;
}

/**
 * Parse uncompressed 20-byte big-endian Dukascopy `.bi5` tick records for a UTC hour.
 */
export function parseDukascopyBi5Records(
  rawBytes: Uint8Array,
  hourStartMs: number,
  pointScale: number,
): RawSwissEcnTick[] {
  const recordCount = Math.floor(rawBytes.byteLength / 20);
  if (recordCount === 0) return [];
  const dv = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const scale = pointScale > 0 ? pointScale : 100_000;
  const out: RawSwissEcnTick[] = [];

  for (let i = 0; i < recordCount; i += 1) {
    const off = i * 20;
    const deltaMs = dv.getUint32(off, false);
    const askInt = dv.getUint32(off + 4, false);
    const bidInt = dv.getUint32(off + 8, false);
    const askVol = dv.getFloat32(off + 12, false);
    const bidVol = dv.getFloat32(off + 16, false);

    const ask = askInt / scale;
    const bid = bidInt / scale;
    if (!Number.isFinite(ask) || !Number.isFinite(bid) || ask <= 0 || bid <= 0) continue;

    out.push({
      timestampMs: hourStartMs + deltaMs,
      ask,
      bid,
      askVol: Number.isFinite(askVol) && askVol > 0 ? askVol : 0,
      bidVol: Number.isFinite(bidVol) && bidVol > 0 ? bidVol : 0,
    });
  }
  return out;
}

/**
 * Convert raw Swiss ECN Bid/Ask ticks into `TimeSalesTick[]` using Lee-Ready / Quote-Rule:
 *  - Mid/Ask uptick -> aggressive BUY lifting Ask
 *  - Mid/Bid downtick -> aggressive SELL hitting Bid
 *  - Unchanged price -> liquidity pressure delta tiebreak, then tick-rule continuation
 */
export function classifySwissEcnTicks(
  rawTicks: readonly RawSwissEcnTick[],
  meta: {
    instrumentId: string;
    symbol: string;
    provider?: string;
    pricePrecision?: number;
  },
): TimeSalesTick[] {
  if (rawTicks.length === 0) return [];
  const provider = meta.provider ?? 'EXNESS_API';
  const prec = Math.max(0, Math.min(8, meta.pricePrecision ?? 5));
  const roundFactor = 10 ** prec;
  const snap = (v: number) => Math.round(v * roundFactor) / roundFactor;

  const out: TimeSalesTick[] = [];
  let prevMid = (rawTicks[0].bid + rawTicks[0].ask) * 0.5;
  let prevBid = rawTicks[0].bid;
  let prevAsk = rawTicks[0].ask;
  let lastSide: 'BUY' | 'SELL' = 'BUY';

  for (let i = 0; i < rawTicks.length; i += 1) {
    const rt = rawTicks[i];
    const mid = (rt.bid + rt.ask) * 0.5;
    let side: 'BUY' | 'SELL' = lastSide;

    if (mid > prevMid + 1e-12 || (rt.ask > prevAsk + 1e-12 && rt.bid >= prevBid - 1e-12)) {
      side = 'BUY';
    } else if (mid < prevMid - 1e-12 || (rt.bid < prevBid - 1e-12 && rt.ask <= prevAsk + 1e-12)) {
      side = 'SELL';
    } else if (rt.askVol > 0 || rt.bidVol > 0) {
      // Micro-liquidity shift tiebreak when price stays pinned on same quote
      if (rt.bidVol > rt.askVol * 1.15) side = 'BUY';
      else if (rt.askVol > rt.bidVol * 1.15) side = 'SELL';
    }

    lastSide = side;
    prevMid = mid;
    prevBid = rt.bid;
    prevAsk = rt.ask;

    const price = snap(mid);
    // Normalize ECN depth volume (Dukascopy stores millions; scale to clean institutional lot units)
    const rawSideVol = side === 'BUY' ? rt.askVol : rt.bidVol;
    const qty = rawSideVol > 0 ? Math.max(0.01, Math.round(rawSideVol * 100) / 100) : 1;

    out.push({
      tradeId: `swiss:${rt.timestampMs}:${i}`,
      instrumentId: meta.instrumentId,
      symbol: meta.symbol,
      provider,
      timestampMs: rt.timestampMs,
      price,
      qty,
      quoteValue: price * qty,
      side,
    });
  }
  return out;
}

export function buildDukascopyBi5Url(
  dukascopySymbol: string,
  hourStartMs: number,
  baseUrl = DEFAULT_DUKASCOPY_BI5_BASE_URL,
): string {
  const sym = toDukascopyBi5Symbol(dukascopySymbol);
  const d = new Date(hourStartMs);
  const yyyy = String(d.getUTCFullYear());
  const mm = String(d.getUTCMonth()).padStart(2, '0'); // Dukascopy uses 0-indexed month (00..11)!
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  return `${baseUrl.replace(/\/+$/, '')}/${sym}/${yyyy}/${mm}/${dd}/${hh}h_ticks.bi5`;
}

export class DukascopyBi5TickClient {
  private readonly fetchFn: FeedFetchFn;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly hourlyCache = new Map<string, { ticks: TimeSalesTick[]; fetchedAtMs: number }>();
  private readonly inFlightHours = new Map<string, Promise<TimeSalesTick[]>>();
  private readonly maxCachedHours = 96;

  constructor(options?: { fetchFn?: FeedFetchFn; baseUrl?: string; timeoutMs?: number }) {
    this.fetchFn = options?.fetchFn ?? ((input, init) => fetch(input, init));
    this.baseUrl = options?.baseUrl ?? DEFAULT_DUKASCOPY_BI5_BASE_URL;
    this.timeoutMs = Math.max(1_500, options?.timeoutMs ?? 6_000);
  }

  public async fetchHourlyTicks(params: {
    instrumentId: string;
    symbol: string;
    dukascopySymbol: string;
    pricePrecision: number;
    hourStartMs: number;
  }): Promise<TimeSalesTick[]> {
    const alignedHourMs = Math.floor(params.hourStartMs / 3_600_000) * 3_600_000;
    const cacheKey = `${params.instrumentId}::${alignedHourMs}`;
    const nowMs = Date.now();
    const cached = this.hourlyCache.get(cacheKey);
    if (cached) {
      const isRecentEmpty =
        cached.ticks.length === 0 &&
        nowMs - alignedHourMs < 3 * 3_600_000 &&
        nowMs - cached.fetchedAtMs >= 5 * 60_000;
      if (!isRecentEmpty) {
        this.hourlyCache.delete(cacheKey);
        this.hourlyCache.set(cacheKey, cached);
        return cached.ticks;
      }
    }

    const existingFlight = this.inFlightHours.get(cacheKey);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = (async (): Promise<TimeSalesTick[]> => {
      const url = buildDukascopyBi5Url(params.dukascopySymbol, alignedHourMs, this.baseUrl);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchFn(url, {
          method: 'GET',
          headers: {
            'User-Agent': 'Insiderview-Desktop/0.2',
          },
          signal: controller.signal,
        });
        if (!res.ok) {
          if (res.status === 404) {
            this.putCache(cacheKey, []);
          }
          return [];
        }
        const arrBuf = await res.arrayBuffer();
        if (!arrBuf || arrBuf.byteLength < 18) {
          this.putCache(cacheKey, []);
          return [];
        }
        const decompressed = decompressLzmaRaw(new Uint8Array(arrBuf));
        const scale = getDukascopyPointScale(params.symbol);
        const rawTicks = parseDukascopyBi5Records(decompressed, alignedHourMs, scale);
        const classified = classifySwissEcnTicks(rawTicks, {
          instrumentId: params.instrumentId,
          symbol: params.symbol,
          provider: 'EXNESS_API',
          pricePrecision: params.pricePrecision,
        });
        this.putCache(cacheKey, classified);
        return classified;
      } catch {
        return [];
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => {
      this.inFlightHours.delete(cacheKey);
    });

    this.inFlightHours.set(cacheKey, promise);
    return promise;
  }

  /**
   * Fetch recent completed UTC hourly `.bi5` archives covering `[startMs, endMs]` (capped to `maxHours`).
   */
  public async fetchTicksRange(params: {
    instrumentId: string;
    symbol: string;
    dukascopySymbol: string;
    pricePrecision: number;
    startMs: number;
    endMs: number;
    maxHours?: number;
  }): Promise<TimeSalesTick[]> {
    const cap = Math.max(1, Math.min(48, Math.floor(params.maxHours ?? 18)));
    const nowHourMs = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    // Dukascopy archives completed hours (latest completed hour = nowHourMs - 1h)
    const endHourMs = Math.min(Math.floor(params.endMs / 3_600_000) * 3_600_000, nowHourMs - 3_600_000);
    const startHourMs = Math.max(
      Math.floor(params.startMs / 3_600_000) * 3_600_000,
      endHourMs - (cap - 1) * 3_600_000,
    );
    if (endHourMs < startHourMs) return [];

    const hours: number[] = [];
    for (let h = startHourMs; h <= endHourMs && hours.length < cap; h += 3_600_000) {
      hours.push(h);
    }

    // Fetch in bounded concurrency batches of 4
    const allTicks: TimeSalesTick[] = [];
    for (let i = 0; i < hours.length; i += 4) {
      const batch = hours.slice(i, i + 4);
      const settled = await Promise.all(
        batch.map((hourStartMs) =>
          this.fetchHourlyTicks({
            instrumentId: params.instrumentId,
            symbol: params.symbol,
            dukascopySymbol: params.dukascopySymbol,
            pricePrecision: params.pricePrecision,
            hourStartMs,
          }),
        ),
      );
      for (const list of settled) {
        for (const t of list) {
          if (t.timestampMs >= params.startMs && t.timestampMs <= params.endMs) {
            allTicks.push(t);
          }
        }
      }
    }

    allTicks.sort((a, b) => a.timestampMs - b.timestampMs);
    return allTicks;
  }

  private putCache(key: string, ticks: TimeSalesTick[]): void {
    if (this.hourlyCache.has(key)) {
      this.hourlyCache.delete(key);
    } else if (this.hourlyCache.size >= this.maxCachedHours) {
      const oldest = this.hourlyCache.keys().next().value;
      if (oldest !== undefined) this.hourlyCache.delete(oldest);
    }
    this.hourlyCache.set(key, { ticks, fetchedAtMs: Date.now() });
  }
}
