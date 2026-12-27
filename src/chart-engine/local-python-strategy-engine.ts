/**
 * Zero-Server Local Python-DSL Strategy & Indicator Execution Engine.
 *
 * Pure TypeScript, zero `eval` / zero `new Function`, deterministic sandbox interpreter
 * supporting InsiderView Python Studio scripts directly inside Electron & Browser without
 * requiring any external Python runtime sidecar.
 *
 * Supported DSL:
 * - Series: open, high, low, close, volume, delta, time
 * - TA library: ta.sma, ta.ema, ta.rsi, ta.vwap, ta.atr, ta.macd, ta.bollinger / ta.bbands,
 *   ta.supertrend, ta.crossover, ta.crossunder, ta.highest, ta.lowest, ta.stdev, ta.shift, ta.roc
 * - Builtins: plot(...), signal(...), backtest(...), print(...), len, abs, round, float, int, min, max
 * - Expressions: arithmetic, comparisons, &, |, ~, and, or, not, indexing, ternary `a if c else b`,
 *   tuple unpacking (`st_line, st_dir = ta.supertrend(...)`), keyword args, multi-line calls.
 */

import type {
  PythonBacktestMetrics,
  PythonBacktestResult,
  PythonBacktestTrade,
  PythonScriptMarker,
  PythonScriptPlotSeries,
  PythonScriptRunResponse,
} from '../types/market';

export interface LocalPythonCandleInput {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVolume?: number;
  sellVolume?: number;
}

export interface LocalPythonRunInput {
  code: string;
  candles: readonly LocalPythonCandleInput[];
  symbol?: string;
  timeframe?: string;
  mode?: 'indicator' | 'backtest';
  initialCapital?: number;
  feeBps?: number;
  slippageBps?: number;
}

type SeriesVal = { kind: 'series'; data: number[] };
type BoolSeriesVal = { kind: 'bool_series'; data: boolean[] };
type TupleVal = { kind: 'tuple'; items: RuntimeVal[] };
type RuntimeVal =
  | number
  | string
  | boolean
  | null
  | SeriesVal
  | BoolSeriesVal
  | TupleVal;

interface Token {
  type:
    | 'IDENT'
    | 'NUMBER'
    | 'STRING'
    | 'OP'
    | 'LPAREN'
    | 'RPAREN'
    | 'LBRACKET'
    | 'RBRACKET'
    | 'COMMA'
    | 'DOT'
    | 'EQ'
    | 'EOF';
  value: string;
}

const MAX_CODE_CHARS = 32_000;
const MAX_STATEMENTS = 200;
const MAX_PLOTS = 16;

function isSeries(v: RuntimeVal): v is SeriesVal {
  return typeof v === 'object' && v !== null && v.kind === 'series';
}

function isBoolSeries(v: RuntimeVal): v is BoolSeriesVal {
  return typeof v === 'object' && v !== null && v.kind === 'bool_series';
}

function isTuple(v: RuntimeVal): v is TupleVal {
  return typeof v === 'object' && v !== null && v.kind === 'tuple';
}

function unwrapPrimary(v: RuntimeVal): RuntimeVal {
  return isTuple(v) && v.items.length > 0 ? v.items[0] : v;
}

function toNumArray(v: RuntimeVal, len: number): number[] {
  const u = unwrapPrimary(v);
  if (isSeries(u)) return u.data;
  if (isBoolSeries(u)) return u.data.map((b) => (b ? 1 : 0));
  if (typeof u === 'number') return new Array<number>(len).fill(u);
  if (typeof u === 'boolean') return new Array<number>(len).fill(u ? 1 : 0);
  const parsed = Number(u);
  return new Array<number>(len).fill(Number.isFinite(parsed) ? parsed : Number.NaN);
}

function toBoolArray(v: RuntimeVal, len: number): boolean[] {
  const u = unwrapPrimary(v);
  if (isBoolSeries(u)) return u.data;
  if (isSeries(u)) return u.data.map((n) => Number.isFinite(n) && n !== 0);
  if (typeof u === 'boolean') return new Array<boolean>(len).fill(u);
  if (typeof u === 'number') return new Array<boolean>(len).fill(Number.isFinite(u) && u !== 0);
  return new Array<boolean>(len).fill(false);
}

function toScalarNumber(v: RuntimeVal, fallback: number): number {
  const u = unwrapPrimary(v);
  if (typeof u === 'number' && Number.isFinite(u)) return u;
  if (typeof u === 'boolean') return u ? 1 : 0;
  if (typeof u === 'string') {
    const n = Number(u);
    if (Number.isFinite(n)) return n;
  }
  if (isSeries(u) && u.data.length > 0) {
    const last = u.data[u.data.length - 1];
    if (Number.isFinite(last)) return last;
  }
  return fallback;
}

function toScalarBool(v: RuntimeVal, fallback: boolean): boolean {
  const u = unwrapPrimary(v);
  if (typeof u === 'boolean') return u;
  if (typeof u === 'number') return Number.isFinite(u) && u !== 0;
  if (typeof u === 'string') {
    const lower = u.toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0' || lower === '') return false;
    return true;
  }
  if (isSeries(u)) return u.data.length > 0;
  if (isBoolSeries(u)) return u.data.length > 0;
  return fallback;
}

function toScalarString(v: RuntimeVal, fallback = ''): string {
  const u = unwrapPrimary(v);
  if (typeof u === 'string') return u;
  if (typeof u === 'number') return Number.isFinite(u) ? String(u) : 'NaN';
  if (typeof u === 'boolean') return u ? 'True' : 'False';
  if (u === null) return 'None';
  if (isSeries(u)) return `Series(len=${u.data.length})`;
  if (isBoolSeries(u)) return `Mask(len=${u.data.length})`;
  return fallback;
}

// ---------------------------------------------------------------------------
// Technical Analysis Functions (Pure, NaN-Safe, Deterministic)
// ---------------------------------------------------------------------------

function calcSma(src: readonly number[], period: number): number[] {
  const p = Math.max(1, Math.min(5000, Math.round(period)));
  const out = new Array<number>(src.length).fill(Number.NaN);
  let sum = 0;
  let valid = 0;
  for (let i = 0; i < src.length; i += 1) {
    const v = src[i];
    if (Number.isFinite(v)) {
      sum += v;
      valid += 1;
    }
    if (i >= p) {
      const old = src[i - p];
      if (Number.isFinite(old)) {
        sum -= old;
        valid -= 1;
      }
    }
    if (i >= p - 1 && valid === p) {
      out[i] = sum / p;
    }
  }
  return out;
}

function calcEma(src: readonly number[], period: number): number[] {
  const p = Math.max(1, Math.min(5000, Math.round(period)));
  const out = new Array<number>(src.length).fill(Number.NaN);
  const k = 2 / (p + 1);
  let ema = Number.NaN;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < src.length; i += 1) {
    const v = src[i];
    if (!Number.isFinite(v)) continue;
    if (!Number.isFinite(ema)) {
      seedSum += v;
      seedCount += 1;
      if (seedCount === p) {
        ema = seedSum / p;
        out[i] = ema;
      }
    } else {
      ema = v * k + ema * (1 - k);
      out[i] = ema;
    }
  }
  return out;
}

function calcRsi(src: readonly number[], period = 14): number[] {
  const p = Math.max(1, Math.min(5000, Math.round(period)));
  const out = new Array<number>(src.length).fill(Number.NaN);
  if (src.length <= p) return out;
  // Skip leading NaNs (e.g. ta.rsi(ta.ema(close, 20), 14)) before seeding Wilder averages
  let seedStart = -1;
  let avgGain = 0;
  let avgLoss = 0;
  let validDiffs = 0;
  for (let i = 1; i < src.length; i += 1) {
    const prev = src[i - 1];
    const curr = src[i];
    if (!Number.isFinite(prev) || !Number.isFinite(curr)) {
      avgGain = 0;
      avgLoss = 0;
      validDiffs = 0;
      continue;
    }
    const diff = curr - prev;
    if (diff > 0) avgGain += diff;
    else avgLoss += -diff;
    validDiffs += 1;
    if (validDiffs === p) {
      avgGain /= p;
      avgLoss /= p;
      out[i] = avgGain === 0 && avgLoss === 0 ? 50 : avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
      seedStart = i + 1;
      break;
    }
  }
  if (seedStart < 0) return out;
  for (let i = seedStart; i < src.length; i += 1) {
    const prev = src[i - 1];
    const curr = src[i];
    if (!Number.isFinite(prev) || !Number.isFinite(curr)) continue;
    const diff = curr - prev;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (p - 1) + gain) / p;
    avgLoss = (avgLoss * (p - 1) + loss) / p;
    out[i] = avgGain === 0 && avgLoss === 0 ? 50 : avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function calcAtr(
  high: readonly number[],
  low: readonly number[],
  close: readonly number[],
  period = 14,
): number[] {
  const p = Math.max(1, Math.min(5000, Math.round(period)));
  const n = close.length;
  const tr = new Array<number>(n).fill(Number.NaN);
  for (let i = 0; i < n; i += 1) {
    const h = high[i];
    const l = low[i];
    if (!Number.isFinite(h) || !Number.isFinite(l)) continue;
    const hl = h - l;
    if (i === 0 || !Number.isFinite(close[i - 1])) {
      tr[i] = hl;
    } else {
      const hc = Math.abs(h - close[i - 1]);
      const lc = Math.abs(l - close[i - 1]);
      tr[i] = Math.max(hl, hc, lc);
    }
  }
  const out = new Array<number>(n).fill(Number.NaN);
  if (n < p) return out;
  let atr = 0;
  let validCount = 0;
  let seedStart = -1;
  for (let i = 0; i < n; i += 1) {
    const v = tr[i];
    if (!Number.isFinite(v)) {
      atr = 0;
      validCount = 0;
      continue;
    }
    atr += v;
    validCount += 1;
    if (validCount === p) {
      atr /= p;
      out[i] = atr;
      seedStart = i + 1;
      break;
    }
  }
  if (seedStart < 0) return out;
  for (let i = seedStart; i < n; i += 1) {
    if (!Number.isFinite(tr[i])) continue;
    atr = (atr * (p - 1) + tr[i]) / p;
    out[i] = atr;
  }
  return out;
}

function calcVwap(
  high: readonly number[],
  low: readonly number[],
  close: readonly number[],
  volume: readonly number[],
  timesSec: readonly number[],
): number[] {
  const n = close.length;
  const out = new Array<number>(n).fill(Number.NaN);
  let cumPv = 0;
  let cumV = 0;
  let prevDay = -1;
  for (let i = 0; i < n; i += 1) {
    const dayKey = Math.floor(timesSec[i] / 86_400);
    if (dayKey !== prevDay) {
      cumPv = 0;
      cumV = 0;
      prevDay = dayKey;
    }
    const typical = (high[i] + low[i] + close[i]) / 3;
    const v = Math.max(0, Number.isFinite(volume[i]) ? volume[i] : 0);
    cumPv += typical * v;
    cumV += v;
    out[i] = cumV > 0 ? cumPv / cumV : typical;
  }
  return out;
}

function calcStdev(src: readonly number[], period: number): number[] {
  const n = src.length;
  const p = Math.max(1, Math.min(5000, Math.round(period)));
  const out = new Array<number>(n).fill(Number.NaN);
  if (n < p) return out;
  // O(N) sliding window with periodic exact resync (prevents catastrophic cancellation & O(N*P) UI hangs)
  let sum = 0;
  let sumSq = 0;
  let validCount = 0;
  for (let i = 0; i < n; i += 1) {
    const addV = src[i];
    if (Number.isFinite(addV)) {
      sum += addV;
      sumSq += addV * addV;
      validCount += 1;
    }
    if (i >= p) {
      const remV = src[i - p];
      if (Number.isFinite(remV)) {
        sum -= remV;
        sumSq -= remV * remV;
        validCount -= 1;
      }
    }
    if (i >= p - 1 && validCount === p) {
      if ((i - p + 1) % 256 === 0) {
        let rSum = 0;
        let rSq = 0;
        for (let j = i - p + 1; j <= i; j += 1) {
          const v = src[j];
          rSum += v;
          rSq += v * v;
        }
        sum = rSum;
        sumSq = rSq;
      }
      const mean = sum / p;
      const variance = Math.max(0, sumSq / p - mean * mean);
      out[i] = Math.sqrt(variance);
    }
  }
  return out;
}

function calcBollinger(
  src: readonly number[],
  period = 20,
  mult = 2.0,
): [number[], number[], number[]] {
  const mid = calcSma(src, period);
  const sd = calcStdev(src, period);
  const upper = mid.map((m, i) => (Number.isFinite(m) && Number.isFinite(sd[i]) ? m + mult * sd[i] : Number.NaN));
  const lower = mid.map((m, i) => (Number.isFinite(m) && Number.isFinite(sd[i]) ? m - mult * sd[i] : Number.NaN));
  return [upper, mid, lower];
}

function calcMacd(
  src: readonly number[],
  fast = 12,
  slow = 26,
  signalPeriod = 9,
): [number[], number[], number[]] {
  const fastEma = calcEma(src, fast);
  const slowEma = calcEma(src, slow);
  const macdLine = src.map((_, i) =>
    Number.isFinite(fastEma[i]) && Number.isFinite(slowEma[i])
      ? fastEma[i] - slowEma[i]
      : Number.NaN,
  );
  const signalLine = calcEma(macdLine, signalPeriod);
  const hist = macdLine.map((m, i) =>
    Number.isFinite(m) && Number.isFinite(signalLine[i]) ? m - signalLine[i] : Number.NaN,
  );
  return [macdLine, signalLine, hist];
}

function calcRollingVolumeProfile(
  high: readonly number[],
  low: readonly number[],
  close: readonly number[],
  volume: readonly number[],
  period = 30,
  bins = 20,
  vaPct = 0.7,
): [number[], number[], number[]] {
  const n = close.length;
  const p = Math.max(5, Math.min(200, Math.round(period)));
  const bCount = Math.max(6, Math.min(48, Math.round(bins)));
  const normVa = Number.isFinite(vaPct) ? (vaPct > 1 ? vaPct / 100 : vaPct) : 0.7;
  const targetFrac = Math.max(0.3, Math.min(0.95, normVa));
  const pocOut = new Array<number>(n).fill(Number.NaN);
  const vahOut = new Array<number>(n).fill(Number.NaN);
  const valOut = new Array<number>(n).fill(Number.NaN);
  const hist = new Float64Array(bCount);

  // Uses strictly prior completed bars [i - p, i - 1] so zero lookahead bias leaks into bar i signals
  for (let i = p; i < n; i += 1) {
    let minP = Infinity;
    let maxP = -Infinity;
    let windowHasPosVol = false;
    for (let j = i - p; j < i; j += 1) {
      if (Number.isFinite(low[j]) && low[j] < minP) minP = low[j];
      if (Number.isFinite(high[j]) && high[j] > maxP) maxP = high[j];
      if (Number.isFinite(volume[j]) && volume[j] > 0) windowHasPosVol = true;
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP)) continue;
    const span = maxP - minP;
    if (span <= 1e-12) {
      pocOut[i] = minP;
      vahOut[i] = minP;
      valOut[i] = minP;
      continue;
    }

    hist.fill(0);
    let totalVol = 0;
    for (let j = i - p; j < i; j += 1) {
      const tp = (high[j] + low[j] + close[j]) / 3;
      if (!Number.isFinite(tp)) continue;
      const v = windowHasPosVol
        ? (Number.isFinite(volume[j]) && volume[j] > 0 ? volume[j] : 0)
        : 1;
      if (v <= 0) continue;
      const idx = Math.max(0, Math.min(bCount - 1, Math.floor(((tp - minP) / span) * bCount)));
      hist[idx] += v;
      totalVol += v;
    }
    if (totalVol <= 0) continue;

    let pocIdx = 0;
    for (let k = 1; k < bCount; k += 1) {
      if (hist[k] > hist[pocIdx]) pocIdx = k;
    }
    let acc = hist[pocIdx];
    let lo = pocIdx;
    let hi = pocIdx;
    const targetVol = totalVol * targetFrac;
    while (acc < targetVol && (lo > 0 || hi < bCount - 1)) {
      const leftV = lo > 0 ? hist[lo - 1] : -1;
      const rightV = hi < bCount - 1 ? hist[hi + 1] : -1;
      if (rightV >= leftV && hi < bCount - 1) {
        hi += 1;
        acc += hist[hi];
      } else if (lo > 0) {
        lo -= 1;
        acc += hist[lo];
      } else {
        break;
      }
    }

    pocOut[i] = minP + ((pocIdx + 0.5) / bCount) * span;
    vahOut[i] = minP + ((hi + 1) / bCount) * span;
    valOut[i] = minP + (lo / bCount) * span;
  }

  return [pocOut, vahOut, valOut];
}

function calcSupertrend(
  high: readonly number[],
  low: readonly number[],
  close: readonly number[],
  period = 10,
  multiplier = 3.0,
): [number[], number[]] {
  const n = close.length;
  const atr = calcAtr(high, low, close, period);
  const finalUpper = new Array<number>(n).fill(Number.NaN);
  const finalLower = new Array<number>(n).fill(Number.NaN);
  const st = new Array<number>(n).fill(Number.NaN);
  // Warmup bars remain NaN so scripts checking `st_dir == 1` never fire false signals before ATR seeds
  const dir = new Array<number>(n).fill(Number.NaN);

  for (let i = 0; i < n; i += 1) {
    if (!Number.isFinite(atr[i])) continue;
    const hl2 = (high[i] + low[i]) * 0.5;
    const basicUpper = hl2 + multiplier * atr[i];
    const basicLower = hl2 - multiplier * atr[i];

    if (i === 0 || !Number.isFinite(finalUpper[i - 1])) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      dir[i] = close[i] >= hl2 ? 1 : -1;
      st[i] = dir[i] === 1 ? finalLower[i] : finalUpper[i];
      continue;
    }

    finalUpper[i] =
      basicUpper < finalUpper[i - 1] || close[i - 1] > finalUpper[i - 1]
        ? basicUpper
        : finalUpper[i - 1];
    finalLower[i] =
      basicLower > finalLower[i - 1] || close[i - 1] < finalLower[i - 1]
        ? basicLower
        : finalLower[i - 1];

    const prevDir = dir[i - 1];
    if (prevDir === -1 && close[i] > finalUpper[i]) {
      dir[i] = 1;
    } else if (prevDir === 1 && close[i] < finalLower[i]) {
      dir[i] = -1;
    } else {
      dir[i] = prevDir;
    }
    st[i] = dir[i] === 1 ? finalLower[i] : finalUpper[i];
  }
  return [st, dir];
}

function calcCrossover(a: readonly number[], b: readonly number[]): boolean[] {
  const out = new Array<boolean>(a.length).fill(false);
  for (let i = 1; i < a.length; i += 1) {
    if (
      Number.isFinite(a[i - 1]) &&
      Number.isFinite(b[i - 1]) &&
      Number.isFinite(a[i]) &&
      Number.isFinite(b[i])
    ) {
      out[i] = a[i - 1] <= b[i - 1] && a[i] > b[i];
    }
  }
  return out;
}

function calcCrossunder(a: readonly number[], b: readonly number[]): boolean[] {
  const out = new Array<boolean>(a.length).fill(false);
  for (let i = 1; i < a.length; i += 1) {
    if (
      Number.isFinite(a[i - 1]) &&
      Number.isFinite(b[i - 1]) &&
      Number.isFinite(a[i]) &&
      Number.isFinite(b[i])
    ) {
      out[i] = a[i - 1] >= b[i - 1] && a[i] < b[i];
    }
  }
  return out;
}

function calcRollingExtremum(src: readonly number[], period: number, isMax: boolean): number[] {
  const n = src.length;
  const p = Math.max(1, Math.min(5000, Math.round(period)));
  const out = new Array<number>(n).fill(Number.NaN);
  if (n < p) return out;
  // O(N) monotonic deque with finite-window tracking (no shrunk periods or incomplete NaN windows)
  const deque = new Int32Array(n);
  let head = 0;
  let tail = 0;
  let finiteInWindow = 0;
  for (let i = 0; i < n; i += 1) {
    const winStart = i - p + 1;
    while (head < tail && deque[head] < winStart) {
      head += 1;
    }
    if (i >= p && Number.isFinite(src[i - p])) {
      finiteInWindow -= 1;
    }
    const v = src[i];
    if (Number.isFinite(v)) {
      finiteInWindow += 1;
      while (head < tail) {
        const backVal = src[deque[tail - 1]];
        if (isMax ? backVal <= v : backVal >= v) {
          tail -= 1;
        } else {
          break;
        }
      }
      deque[tail++] = i;
    }
    if (i >= p - 1 && finiteInWindow === p && head < tail) {
      out[i] = src[deque[head]];
    }
  }
  return out;
}

function calcShift(src: readonly number[], offset: number): number[] {
  const k = Math.max(-5000, Math.min(5000, Math.round(offset)));
  const out = new Array<number>(src.length).fill(Number.NaN);
  for (let i = 0; i < src.length; i += 1) {
    const idx = i - k;
    if (idx >= 0 && idx < src.length) out[i] = src[idx];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Statement Splitter & Tokenizer (Safe Recursive-Descent Expression Parser)
// ---------------------------------------------------------------------------

function splitStatements(source: string): string[] {
  const statements: string[] = [];
  let buf = '';
  let depth = 0;
  let quote: '"' | "'" | null = null;
  const lines = source.replace(/\r\n/g, '\n').split('\n');

  for (const rawLine of lines) {
    let line = '';
    for (let i = 0; i < rawLine.length; i += 1) {
      const ch = rawLine[i];
      if (quote) {
        line += ch;
        if (ch === '\\' && i + 1 < rawLine.length) {
          i += 1;
          line += rawLine[i];
        } else if (ch === quote) {
          quote = null;
        }
      } else if (ch === '#') {
        break;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        line += ch;
      } else {
        if (ch === '(' || ch === '[' || ch === '{') depth += 1;
        else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
        line += ch;
      }
    }

    const trimmed = line.trim();
    if (!trimmed) continue;
    buf = buf ? `${buf} ${trimmed}` : trimmed;
    if (depth === 0) {
      // Handle semicolon-separated inline statements outside strings
      const parts = buf.split(/;(?=(?:[^"'\\]|\\.|"[^"]*"|'[^']*')*$)/);
      for (const p of parts) {
        const clean = p.trim();
        if (clean) statements.push(clean);
      }
      buf = '';
    }
  }
  if (buf.trim()) statements.push(buf.trim());
  return statements;
}

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      let str = '';
      i += 1;
      while (i < expr.length && expr[i] !== q) {
        if (expr[i] === '\\' && i + 1 < expr.length) {
          i += 1;
        }
        str += expr[i];
        i += 1;
      }
      if (i >= expr.length || expr[i] !== q) {
        throw new Error('Unterminated string literal in expression');
      }
      i += 1;
      tokens.push({ type: 'STRING', value: str });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < expr.length && /[0-9]/.test(expr[i + 1]))) {
      let num = '';
      while (i < expr.length && /[0-9._eE+-]/.test(expr[i])) {
        if ((expr[i] === '+' || expr[i] === '-') && !/[eE]/.test(num[num.length - 1] || '')) break;
        num += expr[i];
        i += 1;
      }
      tokens.push({ type: 'NUMBER', value: num.replace(/_/g, '') });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let id = '';
      while (i < expr.length && /[a-zA-Z0-9_]/.test(expr[i])) {
        id += expr[i];
        i += 1;
      }
      tokens.push({ type: 'IDENT', value: id });
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '//' || two === '**') {
      tokens.push({ type: 'OP', value: two });
      i += 2;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')' });
      i += 1;
      continue;
    }
    if (ch === '[') {
      tokens.push({ type: 'LBRACKET', value: '[' });
      i += 1;
      continue;
    }
    if (ch === ']') {
      tokens.push({ type: 'RBRACKET', value: ']' });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ',' });
      i += 1;
      continue;
    }
    if (ch === '.') {
      tokens.push({ type: 'DOT', value: '.' });
      i += 1;
      continue;
    }
    if (ch === '=') {
      tokens.push({ type: 'EQ', value: '=' });
      i += 1;
      continue;
    }
    if ('+-*/%<>|&~'.includes(ch)) {
      tokens.push({ type: 'OP', value: ch });
      i += 1;
      continue;
    }
    throw new Error(`Unsupported character "${ch}" in expression`);
  }
  tokens.push({ type: 'EOF', value: '' });
  return tokens;
}

// ---------------------------------------------------------------------------
// Backtest Simulator (Long/Short + SL/TP/Trailing + Fees & Slippage + Metrics)
// ---------------------------------------------------------------------------

function estimateBarsPerYear(timeframe: string | undefined, timesSec: readonly number[]): number {
  if (timesSec.length >= 3) {
    const deltas: number[] = [];
    const sampleStep = Math.max(1, Math.floor(timesSec.length / 200));
    for (let i = sampleStep; i < timesSec.length; i += sampleStep) {
      const dt = timesSec[i] - timesSec[i - sampleStep];
      const perBar = dt / sampleStep;
      if (Number.isFinite(perBar) && perBar > 0) deltas.push(perBar);
    }
    if (deltas.length > 0) {
      deltas.sort((a, b) => a - b);
      const medianSec = deltas[Math.floor(deltas.length / 2)];
      if (medianSec > 0) {
        const inferred = (365.25 * 86_400) / medianSec;
        return Math.max(1, Math.min(525_600, inferred));
      }
    }
  }
  const tf = String(timeframe || '').trim().toLowerCase();
  const tfMap: Record<string, number> = {
    '1m': 525_600,
    '3m': 175_200,
    '5m': 105_120,
    '15m': 35_040,
    '30m': 17_520,
    '1h': 8_760,
    '2h': 4_380,
    '4h': 2_190,
    '6h': 1_460,
    '12h': 730,
    '1d': 365,
    '1w': 52,
    '1M': 12,
  };
  return tfMap[tf] ?? 252;
}

function executeBacktest(params: {
  candles: readonly LocalPythonCandleInput[];
  timesSec: readonly number[];
  timeframe?: string;
  longEntry: readonly boolean[];
  longExit: readonly boolean[];
  shortEntry: readonly boolean[];
  shortExit: readonly boolean[];
  initialCapital: number;
  feeBps: number;
  slippageBps: number;
  stopLossPct: number | null;
  takeProfitPct: number | null;
  trailingStopPct: number | null;
  positionSizePct: number;
}): PythonBacktestResult {
  const {
    candles,
    timesSec,
    timeframe,
    longEntry,
    longExit,
    shortEntry,
    shortExit,
    initialCapital,
    feeBps,
    slippageBps,
    stopLossPct,
    takeProfitPct,
    trailingStopPct,
    positionSizePct,
  } = params;

  const feeRate = Math.max(0, Math.min(5000, feeBps)) / 10_000;
  const slipRate = Math.max(0, Math.min(5000, slippageBps)) / 10_000;
  const sizeFrac = Math.max(0.001, Math.min(1, positionSizePct / 100));

  const formatPx = (px: number): number => {
    const abs = Math.abs(px);
    const dec = abs > 0 && abs < 0.01 ? 8 : 6;
    return Number(px.toFixed(dec));
  };

  let cash = initialCapital;
  let totalFeesPaid = 0;
  let peakEquity = initialCapital;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;

  type OpenBacktestPos = {
    side: 'LONG' | 'SHORT';
    entryIdx: number;
    entryTimeSec: number;
    entryPrice: number;
    qty: number;
    entryFee: number;
    highWater: number;
    lowWater: number;
  };

  let pos: OpenBacktestPos | null = null;

  const trades: PythonBacktestTrade[] = [];
  const markers: PythonScriptMarker[] = [];
  const equityCurve: Array<{ timeSec: number; equity: number; drawdownPct: number }> = [];
  const barReturns: number[] = [];
  let prevEquity = initialCapital;

  const closePosition = (openPos: OpenBacktestPos, idx: number, rawExitPrice: number, exitReason: string) => {
    const safeRawExit = Math.max(1e-12, rawExitPrice);
    const fillExit =
      openPos.side === 'LONG' ? safeRawExit * (1 - slipRate) : safeRawExit * (1 + slipRate);
    const exitFee = fillExit * openPos.qty * feeRate;
    const grossPnl =
      openPos.side === 'LONG'
        ? (fillExit - openPos.entryPrice) * openPos.qty
        : (openPos.entryPrice - fillExit) * openPos.qty;
    const netPnl = grossPnl - openPos.entryFee - exitFee;
    totalFeesPaid += openPos.entryFee + exitFee;
    const notional = Math.max(1e-9, openPos.entryPrice * openPos.qty);
    const pnlPct = (netPnl / notional) * 100;
    cash = Math.max(0, cash + netPnl);

    trades.push({
      id: trades.length + 1,
      side: openPos.side,
      entryTimeSec: openPos.entryTimeSec,
      exitTimeSec: timesSec[idx],
      entryPrice: formatPx(openPos.entryPrice),
      exitPrice: formatPx(fillExit),
      qty: Number(openPos.qty.toFixed(6)),
      pnl: Number(netPnl.toFixed(2)),
      pnlPct: Number(pnlPct.toFixed(2)),
      exitReason,
      barsHeld: Math.max(1, idx - openPos.entryIdx),
    });
    markers.push({
      timeSec: timesSec[idx],
      side: openPos.side === 'LONG' ? 'SELL' : 'BUY',
      price: fillExit,
      label: `Exit ${openPos.side} (${exitReason})`,
      color: openPos.side === 'LONG' ? '#F59E0B' : '#38BDF8',
    });
  };

  const openPosition = (idx: number, side: 'LONG' | 'SHORT'): OpenBacktestPos | null => {
    if (cash <= 0) return null;
    const rawPx = candles[idx].close;
    if (!Number.isFinite(rawPx) || rawPx <= 0) return null;
    const fillPx = side === 'LONG' ? rawPx * (1 + slipRate) : rawPx * (1 - slipRate);
    if (!Number.isFinite(fillPx) || fillPx <= 0) return null;
    const alloc = cash * sizeFrac;
    const qty = alloc / (fillPx * (1 + feeRate));
    if (!Number.isFinite(qty) || qty <= 0) return null;
    const entryFee = fillPx * qty * feeRate;
    markers.push({
      timeSec: timesSec[idx],
      side: side === 'LONG' ? 'BUY' : 'SELL',
      price: fillPx,
      label: side === 'LONG' ? 'Long' : 'Short',
      color: side === 'LONG' ? '#089981' : '#F23645',
    });
    return {
      side,
      entryIdx: idx,
      entryTimeSec: timesSec[idx],
      entryPrice: fillPx,
      qty,
      entryFee,
      // Initialize watermarks to actual entry price (never entry bar's high/low which happened before close!)
      highWater: fillPx,
      lowWater: fillPx,
    };
  };

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    let closedSideOnBar: 'LONG' | 'SHORT' | null = null;
    if (pos !== null) {
      // 1. Intrabar Stop Loss / Trailing Stop / Take Profit evaluation
      // Evaluate using PRIOR-bar watermark first (zero lookahead), with open-gap priority & [low, high] clamping
      if (pos.side === 'LONG') {
        const fixedSl = stopLossPct && stopLossPct > 0 ? pos.entryPrice * (1 - stopLossPct / 100) : null;
        const trailSl =
          trailingStopPct && trailingStopPct > 0 ? pos.highWater * (1 - trailingStopPct / 100) : null;
        const effectiveSl =
          fixedSl !== null && trailSl !== null
            ? Math.max(fixedSl, trailSl)
            : (fixedSl ?? trailSl);
        const slReason = trailSl !== null && effectiveSl === trailSl ? 'TRAIL_SL' : 'SL';
        const tp = takeProfitPct && takeProfitPct > 0 ? pos.entryPrice * (1 + takeProfitPct / 100) : null;

        if (effectiveSl !== null && c.open <= effectiveSl) {
          closePosition(pos, i, c.open, slReason);
          closedSideOnBar = 'LONG';
          pos = null;
        } else if (tp !== null && c.open >= tp) {
          closePosition(pos, i, c.open, 'TP');
          closedSideOnBar = 'LONG';
          pos = null;
        } else if (effectiveSl !== null && c.low <= effectiveSl) {
          closePosition(pos, i, Math.min(c.high, Math.max(c.low, effectiveSl)), slReason);
          closedSideOnBar = 'LONG';
          pos = null;
        } else if (tp !== null && c.high >= tp) {
          closePosition(pos, i, Math.min(c.high, Math.max(c.low, tp)), 'TP');
          closedSideOnBar = 'LONG';
          pos = null;
        } else if (longExit[i] || shortEntry[i]) {
          closePosition(pos, i, c.close, 'SIGNAL');
          closedSideOnBar = 'LONG';
          pos = null;
        } else {
          // Position survived bar `i` — update watermark for bar `i + 1`
          pos.highWater = Math.max(pos.highWater, c.high);
          pos.lowWater = Math.min(pos.lowWater, c.low);
        }
      } else {
        const fixedSl = stopLossPct && stopLossPct > 0 ? pos.entryPrice * (1 + stopLossPct / 100) : null;
        const trailSl =
          trailingStopPct && trailingStopPct > 0 ? pos.lowWater * (1 + trailingStopPct / 100) : null;
        const effectiveSl =
          fixedSl !== null && trailSl !== null
            ? Math.min(fixedSl, trailSl)
            : (fixedSl ?? trailSl);
        const slReason = trailSl !== null && effectiveSl === trailSl ? 'TRAIL_SL' : 'SL';
        const tp = takeProfitPct && takeProfitPct > 0 ? pos.entryPrice * (1 - takeProfitPct / 100) : null;

        if (effectiveSl !== null && c.open >= effectiveSl) {
          closePosition(pos, i, c.open, slReason);
          closedSideOnBar = 'SHORT';
          pos = null;
        } else if (tp !== null && c.open <= tp) {
          closePosition(pos, i, c.open, 'TP');
          closedSideOnBar = 'SHORT';
          pos = null;
        } else if (effectiveSl !== null && c.high >= effectiveSl) {
          closePosition(pos, i, Math.min(c.high, Math.max(c.low, effectiveSl)), slReason);
          closedSideOnBar = 'SHORT';
          pos = null;
        } else if (tp !== null && c.low <= tp) {
          closePosition(pos, i, Math.min(c.high, Math.max(c.low, tp)), 'TP');
          closedSideOnBar = 'SHORT';
          pos = null;
        } else if (shortExit[i] || longEntry[i]) {
          closePosition(pos, i, c.close, 'SIGNAL');
          closedSideOnBar = 'SHORT';
          pos = null;
        } else {
          pos.highWater = Math.max(pos.highWater, c.high);
          pos.lowWater = Math.min(pos.lowWater, c.low);
        }
      }
    }

    // 2. New entry on signal (skip brand-new 0-bar entry on final bar; prevent same-bar same-direction re-entry churn)
    if (pos === null && i < candles.length - 1) {
      if (longEntry[i] && !shortEntry[i] && closedSideOnBar !== 'LONG') {
        pos = openPosition(i, 'LONG');
      } else if (shortEntry[i] && !longEntry[i] && closedSideOnBar !== 'SHORT') {
        pos = openPosition(i, 'SHORT');
      }
    }

    // 3. Mark-to-market equity & drawdown
    const unrealized = pos !== null
      ? (pos.side === 'LONG' ? c.close - pos.entryPrice : pos.entryPrice - c.close) * pos.qty - pos.entryFee
      : 0;
    const eq = Math.max(0, cash + unrealized);
    if (eq > peakEquity) peakEquity = eq;
    const dd = Math.max(0, peakEquity - eq);
    const ddPct = peakEquity > 0 ? (dd / peakEquity) * 100 : 0;
    if (dd > maxDrawdown) maxDrawdown = dd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    if (prevEquity > 0) {
      barReturns.push((eq - prevEquity) / prevEquity);
    }
    prevEquity = eq;

    equityCurve.push({
      timeSec: timesSec[i],
      equity: Number(eq.toFixed(2)),
      drawdownPct: Number(ddPct.toFixed(2)),
    });
  }

  // Close remaining open trade at final close and synchronize final equity, drawdown, and last bar return
  if (pos !== null && candles.length > 0) {
    const prevBeforeFinal =
      equityCurve.length >= 2 ? equityCurve[equityCurve.length - 2].equity : initialCapital;
    closePosition(pos, candles.length - 1, candles[candles.length - 1].close, 'EOD');
    pos = null;
    if (cash > peakEquity) peakEquity = cash;
    const eodDd = Math.max(0, peakEquity - cash);
    const eodDdPct = peakEquity > 0 ? (eodDd / peakEquity) * 100 : 0;
    if (eodDd > maxDrawdown) maxDrawdown = eodDd;
    if (eodDdPct > maxDrawdownPct) maxDrawdownPct = eodDdPct;
    if (equityCurve.length > 0) {
      equityCurve[equityCurve.length - 1].equity = Number(cash.toFixed(2));
      equityCurve[equityCurve.length - 1].drawdownPct = Number(eodDdPct.toFixed(2));
    }
    if (barReturns.length > 0 && prevBeforeFinal > 0) {
      barReturns[barReturns.length - 1] = (cash - prevBeforeFinal) / prevBeforeFinal;
    }
  }

  let winningTrades = 0;
  let losingTrades = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let totalHoldBars = 0;
  let curWinStreak = 0;
  let curLossStreak = 0;
  let maxConsecutiveWins = 0;
  let maxConsecutiveLosses = 0;
  for (const t of trades) {
    totalHoldBars += t.barsHeld;
    if (t.pnl > 0) {
      winningTrades += 1;
      grossProfit += t.pnl;
      curWinStreak += 1;
      curLossStreak = 0;
      if (curWinStreak > maxConsecutiveWins) maxConsecutiveWins = curWinStreak;
    } else if (t.pnl < 0) {
      losingTrades += 1;
      grossLoss += Math.abs(t.pnl);
      curLossStreak += 1;
      curWinStreak = 0;
      if (curLossStreak > maxConsecutiveLosses) maxConsecutiveLosses = curLossStreak;
    } else {
      // Exact breakeven (pnl === 0) resets streaks and counts neither as a win nor a loss
      curWinStreak = 0;
      curLossStreak = 0;
    }
  }

  const totalTrades = trades.length;
  const finalEquity = Number(cash.toFixed(2));
  const netProfit = Number((finalEquity - initialCapital).toFixed(2));
  const netProfitPct = initialCapital > 0 ? Number(((netProfit / initialCapital) * 100).toFixed(2)) : 0;
  const winRatePct = totalTrades > 0 ? Number(((winningTrades / totalTrades) * 100).toFixed(2)) : 0;
  const profitFactor =
    grossLoss > 0
      ? Number((grossProfit / grossLoss).toFixed(2))
      : grossProfit > 0
        ? 99.9
        : 0;
  const expectancy = totalTrades > 0 ? Number((netProfit / totalTrades).toFixed(2)) : 0;
  const avgWin = winningTrades > 0 ? Number((grossProfit / winningTrades).toFixed(2)) : 0;
  const avgLoss = losingTrades > 0 ? Number((-grossLoss / losingTrades).toFixed(2)) : 0;
  const avgHoldBars = totalTrades > 0 ? Number((totalHoldBars / totalTrades).toFixed(1)) : 0;

  // Timeframe-accurate annualized Sharpe & Sortino using sample variance (N - 1)
  let sharpeRatio = 0;
  let sortinoRatio = 0;
  if (barReturns.length > 5) {
    const barsPerYear = estimateBarsPerYear(timeframe, timesSec);
    const scaleFactor = Math.sqrt(barsPerYear);
    const meanRet = barReturns.reduce((a, b) => a + b, 0) / barReturns.length;
    const varRet =
      barReturns.reduce((a, b) => a + (b - meanRet) ** 2, 0) / Math.max(1, barReturns.length - 1);
    const stdRet = Math.sqrt(varRet);
    if (stdRet > 1e-9) {
      sharpeRatio = Number(((meanRet / stdRet) * scaleFactor).toFixed(2));
    }
    const downsideSq =
      barReturns.reduce((acc, r) => acc + (r < 0 ? r * r : 0), 0) / Math.max(1, barReturns.length - 1);
    const downsideDev = Math.sqrt(downsideSq);
    if (downsideDev > 1e-9) {
      sortinoRatio = Number(((meanRet / downsideDev) * scaleFactor).toFixed(2));
    }
  }
  const elapsedSec =
    timesSec.length >= 2 ? Math.max(0, timesSec[timesSec.length - 1] - timesSec[0]) : 0;
  const elapsedYears = elapsedSec / (365.25 * 86_400);
  const annualizedReturnPct =
    elapsedYears >= 30 / 365.25 && initialCapital > 0 && finalEquity > 0
      ? (Math.pow(finalEquity / initialCapital, 1 / elapsedYears) - 1) * 100
      : netProfitPct;
  const calmarRatio =
    maxDrawdownPct > 0.05
      ? Number((annualizedReturnPct / maxDrawdownPct).toFixed(2))
      : annualizedReturnPct > 0
        ? 9.9
        : 0;

  const metrics: PythonBacktestMetrics = {
    initialCapital,
    finalEquity,
    netProfit,
    netProfitPct,
    totalTrades,
    winningTrades,
    losingTrades,
    winRatePct,
    profitFactor,
    expectancy,
    grossProfit: Number(grossProfit.toFixed(2)),
    grossLoss: Number(grossLoss.toFixed(2)),
    maxDrawdown: Number(maxDrawdown.toFixed(2)),
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    sharpeRatio,
    sortinoRatio,
    calmarRatio,
    totalFeesPaid: Number(totalFeesPaid.toFixed(2)),
    maxConsecutiveWins,
    maxConsecutiveLosses,
    avgWin,
    avgLoss,
    avgHoldBars,
  };

  return {
    metrics,
    trades,
    equityCurve,
    markers,
  };
}

// ---------------------------------------------------------------------------
// Main Engine Entry Point
// ---------------------------------------------------------------------------

export function runLocalPythonStrategy(input: LocalPythonRunInput): PythonScriptRunResponse {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const symbol = input.symbol || 'BTCUSDT';
  const timeframe = input.timeframe || '1h';
  const rawCode = String(input.code || '');
  const initialCapital = Math.max(100, Number(input.initialCapital) || 100_000);
  const feeBps = Math.max(0, Number(input.feeBps) || 0);
  const slippageBps = Math.max(0, Number(input.slippageBps) || 0);

  const candles = (Array.isArray(input.candles) ? input.candles : []).filter(
    (c) =>
      c &&
      Number.isFinite(c.openTimeMs) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.close > 0,
  );

  if (!rawCode.trim()) {
    return {
      ok: false,
      error: 'Script code is empty.',
      symbol,
      timeframe,
      candleCount: candles.length,
      plots: [],
      markers: [],
      logs: [],
      backtest: null,
    };
  }
  if (rawCode.length > MAX_CODE_CHARS) {
    return {
      ok: false,
      error: `Script exceeds maximum allowed length (${MAX_CODE_CHARS} chars).`,
      symbol,
      timeframe,
      candleCount: candles.length,
      plots: [],
      markers: [],
      logs: [],
      backtest: null,
    };
  }
  if (candles.length === 0) {
    return {
      ok: false,
      error: 'No candles available to evaluate script.',
      symbol,
      timeframe,
      candleCount: 0,
      plots: [],
      markers: [],
      logs: [],
      backtest: null,
    };
  }

  const n = candles.length;
  const timesSec = candles.map((c) => Math.floor(c.openTimeMs / 1000));
  const openArr = candles.map((c) => c.open);
  const highArr = candles.map((c) => c.high);
  const lowArr = candles.map((c) => c.low);
  const closeArr = candles.map((c) => c.close);
  const volArr = candles.map((c) => (Number.isFinite(c.volume) ? Math.max(0, c.volume) : 0));
  const deltaArr = candles.map((c) => {
    if (
      typeof c.buyVolume === 'number' &&
      typeof c.sellVolume === 'number' &&
      Number.isFinite(c.buyVolume) &&
      Number.isFinite(c.sellVolume)
    ) {
      return c.buyVolume - c.sellVolume;
    }
    const range = Math.max(1e-9, c.high - c.low);
    const ratio = ((c.close - c.open) / range);
    return (Number.isFinite(c.volume) ? c.volume : 0) * Math.max(-1, Math.min(1, ratio));
  });

  const env = new Map<string, RuntimeVal>([
    ['open', { kind: 'series', data: openArr }],
    ['high', { kind: 'series', data: highArr }],
    ['low', { kind: 'series', data: lowArr }],
    ['close', { kind: 'series', data: closeArr }],
    ['volume', { kind: 'series', data: volArr }],
    ['delta', { kind: 'series', data: deltaArr }],
    ['time', { kind: 'series', data: timesSec }],
    ['True', true],
    ['False', false],
    ['None', null],
  ]);

  const plots: PythonScriptPlotSeries[] = [];
  const signalMarkers: PythonScriptMarker[] = [];
  let backtestMarkers: PythonScriptMarker[] = [];
  const logs: string[] = [];
  let backtestResult: PythonBacktestResult | null = null;

  const invokeBuiltin = (
    callee: string,
    posArgs: RuntimeVal[],
    kwArgs: Record<string, RuntimeVal>,
  ): RuntimeVal => {
    const getArg = (idx: number, kwName: string, fallback: RuntimeVal = null): RuntimeVal =>
      kwArgs[kwName] !== undefined ? kwArgs[kwName] : posArgs[idx] !== undefined ? posArgs[idx] : fallback;

    switch (callee) {
      case 'ta.sma': {
        const src = toNumArray(getArg(0, 'series', env.get('close')!), n);
        const period = toScalarNumber(getArg(1, 'period', getArg(1, 'length', 14)), 14);
        return { kind: 'series', data: calcSma(src, period) };
      }
      case 'ta.ema': {
        const src = toNumArray(getArg(0, 'series', env.get('close')!), n);
        const period = toScalarNumber(getArg(1, 'period', getArg(1, 'length', 14)), 14);
        return { kind: 'series', data: calcEma(src, period) };
      }
      case 'ta.rsi': {
        const src = toNumArray(getArg(0, 'series', env.get('close')!), n);
        const period = toScalarNumber(getArg(1, 'period', getArg(1, 'length', 14)), 14);
        return { kind: 'series', data: calcRsi(src, period) };
      }
      case 'ta.vwap': {
        const h = toNumArray(getArg(0, 'high', env.get('high')!), n);
        const l = toNumArray(getArg(1, 'low', env.get('low')!), n);
        const c = toNumArray(getArg(2, 'close', env.get('close')!), n);
        const v = toNumArray(getArg(3, 'volume', env.get('volume')!), n);
        return { kind: 'series', data: calcVwap(h, l, c, v, timesSec) };
      }
      case 'ta.atr': {
        const h = toNumArray(getArg(0, 'high', env.get('high')!), n);
        const l = toNumArray(getArg(1, 'low', env.get('low')!), n);
        const c = toNumArray(getArg(2, 'close', env.get('close')!), n);
        const period = toScalarNumber(getArg(3, 'period', getArg(3, 'length', 14)), 14);
        return { kind: 'series', data: calcAtr(h, l, c, period) };
      }
      case 'ta.stdev': {
        const src = toNumArray(getArg(0, 'series', env.get('close')!), n);
        const period = toScalarNumber(getArg(1, 'period', 20), 20);
        return { kind: 'series', data: calcStdev(src, period) };
      }
      case 'ta.bollinger':
      case 'ta.bbands':
      case 'ta.bb': {
        const src = toNumArray(getArg(0, 'series', env.get('close')!), n);
        const period = toScalarNumber(getArg(1, 'period', getArg(1, 'length', 20)), 20);
        const stdDev = toScalarNumber(
          getArg(2, 'std_dev', getArg(2, 'multiplier', getArg(2, 'mult', 2.0))),
          2.0,
        );
        const [upper, mid, lower] = calcBollinger(src, period, stdDev);
        return {
          kind: 'tuple',
          items: [
            { kind: 'series', data: upper },
            { kind: 'series', data: mid },
            { kind: 'series', data: lower },
          ],
        };
      }
      case 'ta.macd': {
        const src = toNumArray(getArg(0, 'series', env.get('close')!), n);
        const fast = toScalarNumber(getArg(1, 'fast', 12), 12);
        const slow = toScalarNumber(getArg(2, 'slow', 26), 26);
        const sig = toScalarNumber(getArg(3, 'signal', 9), 9);
        const [m, s, h] = calcMacd(src, fast, slow, sig);
        return {
          kind: 'tuple',
          items: [
            { kind: 'series', data: m },
            { kind: 'series', data: s },
            { kind: 'series', data: h },
          ],
        };
      }
      case 'ta.rolling_vp':
      case 'ta.volume_profile':
      case 'ta.vp': {
        const h = toNumArray(getArg(0, 'high', env.get('high')!), n);
        const l = toNumArray(getArg(1, 'low', env.get('low')!), n);
        const c = toNumArray(getArg(2, 'close', env.get('close')!), n);
        const v = toNumArray(getArg(3, 'volume', env.get('volume')!), n);
        const period = toScalarNumber(getArg(4, 'period', getArg(4, 'length', 30)), 30);
        const bins = toScalarNumber(getArg(5, 'bins', 20), 20);
        const vaPct = toScalarNumber(getArg(6, 'va_pct', 0.7), 0.7);
        const [poc, vah, val] = calcRollingVolumeProfile(h, l, c, v, period, bins, vaPct);
        return {
          kind: 'tuple',
          items: [
            { kind: 'series', data: poc },
            { kind: 'series', data: vah },
            { kind: 'series', data: val },
          ],
        };
      }
      case 'ta.supertrend': {
        const h = toNumArray(getArg(0, 'high', env.get('high')!), n);
        const l = toNumArray(getArg(1, 'low', env.get('low')!), n);
        const c = toNumArray(getArg(2, 'close', env.get('close')!), n);
        const period = toScalarNumber(getArg(3, 'period', 10), 10);
        const mult = toScalarNumber(getArg(4, 'multiplier', getArg(4, 'mult', 3.0)), 3.0);
        const [line, dir] = calcSupertrend(h, l, c, period, mult);
        return {
          kind: 'tuple',
          items: [
            { kind: 'series', data: line },
            { kind: 'series', data: dir },
          ],
        };
      }
      case 'ta.crossover': {
        const a = toNumArray(getArg(0, 'a', 0), n);
        const b = toNumArray(getArg(1, 'b', 0), n);
        return { kind: 'bool_series', data: calcCrossover(a, b) };
      }
      case 'ta.crossunder': {
        const a = toNumArray(getArg(0, 'a', 0), n);
        const b = toNumArray(getArg(1, 'b', 0), n);
        return { kind: 'bool_series', data: calcCrossunder(a, b) };
      }
      case 'ta.highest': {
        const src = toNumArray(getArg(0, 'series', env.get('high')!), n);
        const period = toScalarNumber(getArg(1, 'period', 20), 20);
        return { kind: 'series', data: calcRollingExtremum(src, period, true) };
      }
      case 'ta.lowest': {
        const src = toNumArray(getArg(0, 'series', env.get('low')!), n);
        const period = toScalarNumber(getArg(1, 'period', 20), 20);
        return { kind: 'series', data: calcRollingExtremum(src, period, false) };
      }
      case 'ta.shift': {
        const src = toNumArray(getArg(0, 'series', env.get('close')!), n);
        const offset = toScalarNumber(getArg(1, 'periods', 1), 1);
        return { kind: 'series', data: calcShift(src, offset) };
      }
      case 'ta.roc': {
        const src = toNumArray(getArg(0, 'series', env.get('close')!), n);
        const period = Math.max(1, Math.min(5000, Math.round(toScalarNumber(getArg(1, 'period', 10), 10))));
        const out = src.map((v, i) =>
          i >= period && Number.isFinite(v) && Number.isFinite(src[i - period]) && src[i - period] !== 0
            ? ((v - src[i - period]) / src[i - period]) * 100
            : Number.NaN,
        );
        return { kind: 'series', data: out };
      }
      case 'plot': {
        if (plots.length >= MAX_PLOTS) return null;
        // Support both plot(series, name="...") and legacy plot("name", series, ...)
        let seriesArg: RuntimeVal;
        let nameArg: RuntimeVal;
        if (typeof posArgs[0] === 'string' && posArgs.length >= 2) {
          nameArg = posArgs[0];
          seriesArg = posArgs[1];
        } else {
          seriesArg = getArg(0, 'series', env.get('close')!);
          nameArg = kwArgs.name ?? posArgs[1] ?? `Plot ${plots.length + 1}`;
        }
        const arr = toNumArray(seriesArg, n);
        const name = toScalarString(nameArg, `Plot ${plots.length + 1}`);
        const color = toScalarString(kwArgs.color ?? '#22D3EE', '#22D3EE');
        const widthRaw = toScalarNumber(kwArgs.width ?? 2, 2);
        const lineWidth: 1 | 2 = widthRaw <= 1 ? 1 : 2;
        const styleStr = toScalarString(kwArgs.style ?? 'solid', 'solid').toLowerCase();
        const plotTypeRaw = toScalarString(kwArgs.plot_type ?? 'line', 'line').toLowerCase();
        const plotType: 'line' | 'bar' | 'histogram' =
          plotTypeRaw === 'bar' || plotTypeRaw === 'histogram' ? plotTypeRaw : 'line';
        const overlay = toScalarBool(kwArgs.overlay ?? true, true);
        const upColor = kwArgs.up_color ? toScalarString(kwArgs.up_color, '#089981') : '#089981';
        const downColor = kwArgs.down_color ? toScalarString(kwArgs.down_color, '#F23645') : '#F23645';

        const data: Array<{ time: number; value: number; color?: string }> = [];
        for (let i = 0; i < n; i += 1) {
          const v = arr[i];
          if (!Number.isFinite(v)) continue;
          data.push({
            time: timesSec[i],
            value: Number(v.toFixed(6)),
            ...(plotType !== 'line' ? { color: v >= 0 ? upColor : downColor } : {}),
          });
        }
        plots.push({
          key: `local_plot_${plots.length + 1}`,
          name,
          color,
          lineWidth,
          dashed: styleStr === 'dashed' || styleStr === 'dotted',
          overlay,
          plotType,
          upColor,
          downColor,
          data,
        });
        return null;
      }
      case 'signal': {
        let maskArg: RuntimeVal;
        let sideStr: string;
        let positionalLabel: RuntimeVal | undefined;
        if (typeof posArgs[0] === 'string' && posArgs.length >= 2) {
          sideStr = posArgs[0].toUpperCase();
          maskArg = posArgs[1];
          positionalLabel = posArgs[2];
        } else {
          maskArg = getArg(0, 'condition', getArg(0, 'mask', false));
          sideStr = toScalarString(kwArgs.side ?? 'BUY', 'BUY').toUpperCase();
          positionalLabel = posArgs[1];
        }
        const mask = toBoolArray(maskArg, n);
        const side: 'BUY' | 'SELL' = sideStr.includes('SELL') || sideStr.includes('SHORT') ? 'SELL' : 'BUY';
        const label = toScalarString(kwArgs.label ?? positionalLabel ?? (side === 'BUY' ? 'Buy' : 'Sell'), side);
        const color = toScalarString(kwArgs.color ?? (side === 'BUY' ? '#089981' : '#F23645'));
        for (let i = 0; i < n && signalMarkers.length < 2000; i += 1) {
          if (mask[i]) {
            signalMarkers.push({
              timeSec: timesSec[i],
              side,
              price: closeArr[i],
              label,
              color,
            });
          }
        }
        return null;
      }
      case 'backtest': {
        const longEntry = toBoolArray(
          kwArgs.long_entry ?? kwArgs.entries ?? posArgs[0] ?? false,
          n,
        );
        const longExit = toBoolArray(
          kwArgs.long_exit ?? kwArgs.exits ?? posArgs[1] ?? false,
          n,
        );
        const shortEntry = toBoolArray(kwArgs.short_entry ?? false, n);
        const shortExit = toBoolArray(kwArgs.short_exit ?? false, n);
        const stopLossPct =
          kwArgs.stop_loss_pct !== undefined ? toScalarNumber(kwArgs.stop_loss_pct, 0) : null;
        const takeProfitPct =
          kwArgs.take_profit_pct !== undefined ? toScalarNumber(kwArgs.take_profit_pct, 0) : null;
        const trailingStopPct =
          kwArgs.trailing_stop_pct !== undefined ? toScalarNumber(kwArgs.trailing_stop_pct, 0) : null;
        const positionSizePct =
          kwArgs.position_size_pct !== undefined ? toScalarNumber(kwArgs.position_size_pct, 100) : 100;

        backtestResult = executeBacktest({
          candles,
          timesSec,
          timeframe,
          longEntry,
          longExit,
          shortEntry,
          shortExit,
          initialCapital,
          feeBps,
          slippageBps,
          stopLossPct,
          takeProfitPct,
          trailingStopPct,
          positionSizePct,
        });
        // Replace prior backtest markers cleanly if a script invokes backtest() more than once
        backtestMarkers = backtestResult.markers.slice();
        return null;
      }
      case 'print': {
        const line = posArgs.map((a) => toScalarString(a)).join(' ');
        if (logs.length < 100) logs.push(line);
        return null;
      }
      case 'len': {
        const v = unwrapPrimary(posArgs[0] ?? null);
        if (isSeries(v)) return v.data.length;
        if (isBoolSeries(v)) return v.data.length;
        if (typeof v === 'string') return v.length;
        return 0;
      }
      case 'abs': {
        const v = unwrapPrimary(posArgs[0] ?? 0);
        if (isSeries(v)) return { kind: 'series', data: v.data.map((x) => Math.abs(x)) };
        return Math.abs(toScalarNumber(v, 0));
      }
      case 'float':
        return toScalarNumber(posArgs[0] ?? 0, 0);
      case 'int':
        return Math.trunc(toScalarNumber(posArgs[0] ?? 0, 0));
      case 'round': {
        const val = toScalarNumber(posArgs[0] ?? 0, 0);
        const digits = Math.max(0, Math.min(8, Math.round(toScalarNumber(posArgs[1] ?? 0, 0))));
        const factor = Math.pow(10, digits);
        return Math.round(val * factor) / factor;
      }
      case 'min': {
        if (posArgs.length === 1 && isSeries(posArgs[0])) {
          let best = Number.POSITIVE_INFINITY;
          for (const x of posArgs[0].data) {
            if (Number.isFinite(x) && x < best) best = x;
          }
          return Number.isFinite(best) ? best : Number.NaN;
        }
        let best = Number.POSITIVE_INFINITY;
        for (const a of posArgs) {
          const v = toScalarNumber(a, Number.POSITIVE_INFINITY);
          if (v < best) best = v;
        }
        return best;
      }
      case 'max': {
        if (posArgs.length === 1 && isSeries(posArgs[0])) {
          let best = Number.NEGATIVE_INFINITY;
          for (const x of posArgs[0].data) {
            if (Number.isFinite(x) && x > best) best = x;
          }
          return Number.isFinite(best) ? best : Number.NaN;
        }
        let best = Number.NEGATIVE_INFINITY;
        for (const a of posArgs) {
          const v = toScalarNumber(a, Number.NEGATIVE_INFINITY);
          if (v > best) best = v;
        }
        return best;
      }
      default:
        throw new Error(`Unsupported function "${callee}()" in local strategy sandbox`);
    }
  };

  const applyBinaryOp = (op: string, left: RuntimeVal, right: RuntimeVal): RuntimeVal => {
    const l = unwrapPrimary(left);
    const r = unwrapPrimary(right);

    if (op === '+' && (typeof l === 'string' || typeof r === 'string')) {
      return toScalarString(l) + toScalarString(r);
    }

    const involvesBool =
      op === '&' || op === '|' || op === 'and' || op === 'or';
    const involvesCmp =
      op === '>' || op === '>=' || op === '<' || op === '<=' || op === '==' || op === '!=';
    const isVector =
      isSeries(l) || isSeries(r) || isBoolSeries(l) || isBoolSeries(r);

    if (involvesBool) {
      if (isVector) {
        const lb = toBoolArray(l, n);
        const rb = toBoolArray(r, n);
        const out = new Array<boolean>(n);
        for (let i = 0; i < n; i += 1) {
          out[i] = op === '&' || op === 'and' ? lb[i] && rb[i] : lb[i] || rb[i];
        }
        return { kind: 'bool_series', data: out };
      }
      const lb = toScalarBool(l, false);
      const rb = toScalarBool(r, false);
      return op === '&' || op === 'and' ? lb && rb : lb || rb;
    }

    if (involvesCmp) {
      if (isVector) {
        const la = toNumArray(l, n);
        const ra = toNumArray(r, n);
        const out = new Array<boolean>(n);
        for (let i = 0; i < n; i += 1) {
          const a = la[i];
          const b = ra[i];
          if (!Number.isFinite(a) || !Number.isFinite(b)) {
            out[i] = false;
            continue;
          }
          if (op === '>') out[i] = a > b;
          else if (op === '>=') out[i] = a >= b;
          else if (op === '<') out[i] = a < b;
          else if (op === '<=') out[i] = a <= b;
          else if (op === '==') out[i] = a === b;
          else out[i] = a !== b;
        }
        return { kind: 'bool_series', data: out };
      }
      const a = toScalarNumber(l, Number.NaN);
      const b = toScalarNumber(r, Number.NaN);
      if (op === '>') return a > b;
      if (op === '>=') return a >= b;
      if (op === '<') return a < b;
      if (op === '<=') return a <= b;
      if (op === '==') return a === b;
      return a !== b;
    }

    // Arithmetic ops (+, -, *, /, //, %, **)
    const calcNum = (a: number, b: number): number => {
      if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
      let res = Number.NaN;
      if (op === '+') res = a + b;
      else if (op === '-') res = a - b;
      else if (op === '*') res = a * b;
      else if (op === '/') res = b === 0 ? Number.NaN : a / b;
      else if (op === '//') res = b === 0 ? Number.NaN : Math.floor(a / b);
      else if (op === '%') res = b === 0 ? Number.NaN : a % b;
      else if (op === '**') res = Math.pow(a, b);
      return Number.isFinite(res) ? res : Number.NaN;
    };

    if (isVector) {
      const la = toNumArray(l, n);
      const ra = toNumArray(r, n);
      const out = new Array<number>(n);
      for (let i = 0; i < n; i += 1) {
        out[i] = calcNum(la[i], ra[i]);
      }
      return { kind: 'series', data: out };
    }
    return calcNum(toScalarNumber(l, Number.NaN), toScalarNumber(r, Number.NaN));
  };

  const evalStartedMs = Date.now();
  const MAX_EXPR_DEPTH = 64;
  const MAX_EVAL_MS = 3_500;

  const evalExpression = (expr: string): RuntimeVal => {
    const tokens = tokenize(expr);
    let pos = 0;
    let depth = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];
    const checkBudget = () => {
      if (Date.now() - evalStartedMs > MAX_EVAL_MS) {
        throw new Error('Strategy execution exceeded 3.5s safety time limit');
      }
    };
    const enterDepth = () => {
      depth += 1;
      if (depth > MAX_EXPR_DEPTH) {
        throw new Error('Expression nesting depth exceeds safety limit (64)');
      }
      checkBudget();
    };
    const leaveDepth = () => {
      depth = Math.max(0, depth - 1);
    };

    const parseTernary = (): RuntimeVal => {
      enterDepth();
      try {
        const first = parseOr();
        if (peek().type === 'IDENT' && peek().value === 'if') {
          next();
          const cond = parseOr();
          if (!(peek().type === 'IDENT' && peek().value === 'else')) {
            throw new Error('Expected "else" in conditional expression');
          }
          next();
          const alt = parseTernary();
          const uCond = unwrapPrimary(cond);
          const uFirst = unwrapPrimary(first);
          const uAlt = unwrapPrimary(alt);
          // Elementwise vector ternary when condition or branches are series/bool_series
          if (isSeries(uCond) || isBoolSeries(uCond)) {
            const condMask = toBoolArray(uCond, n);
            const bothBool =
              (typeof uFirst === 'boolean' || isBoolSeries(uFirst)) &&
              (typeof uAlt === 'boolean' || isBoolSeries(uAlt));
            if (bothBool) {
              const fa = toBoolArray(uFirst, n);
              const aa = toBoolArray(uAlt, n);
              const out = new Array<boolean>(n);
              for (let i = 0; i < n; i += 1) out[i] = condMask[i] ? fa[i] : aa[i];
              return { kind: 'bool_series', data: out };
            }
            const fa = toNumArray(uFirst, n);
            const aa = toNumArray(uAlt, n);
            const out = new Array<number>(n);
            for (let i = 0; i < n; i += 1) out[i] = condMask[i] ? fa[i] : aa[i];
            return { kind: 'series', data: out };
          }
          return toScalarBool(uCond, false) ? first : alt;
        }
        return first;
      } finally {
        leaveDepth();
      }
    };

    const parseOr = (): RuntimeVal => {
      let left = parseAnd();
      while (
        (peek().type === 'OP' && peek().value === '|') ||
        (peek().type === 'IDENT' && peek().value === 'or')
      ) {
        const op = next().value;
        left = applyBinaryOp(op, left, parseAnd());
      }
      return left;
    };

    const parseAnd = (): RuntimeVal => {
      let left = parseComparison();
      while (
        (peek().type === 'OP' && peek().value === '&') ||
        (peek().type === 'IDENT' && peek().value === 'and')
      ) {
        const op = next().value;
        left = applyBinaryOp(op, left, parseComparison());
      }
      return left;
    };

    const isComparisonOp = (tok: Token): boolean =>
      tok.type === 'OP' &&
      (tok.value === '>' ||
        tok.value === '>=' ||
        tok.value === '<' ||
        tok.value === '<=' ||
        tok.value === '==' ||
        tok.value === '!=');

    const parseComparison = (): RuntimeVal => {
      let left = parseAddSub();
      if (!isComparisonOp(peek())) {
        return left;
      }
      // Support Python chained comparisons (e.g. `30 < rsi < 70` => `(30 < rsi) & (rsi < 70)`)
      let combined: RuntimeVal | null = null;
      while (isComparisonOp(peek())) {
        const op = next().value;
        const right = parseAddSub();
        const cmp = applyBinaryOp(op, left, right);
        combined = combined === null ? cmp : applyBinaryOp('&', combined, cmp);
        left = right;
      }
      return combined!;
    };

    const parseAddSub = (): RuntimeVal => {
      let left = parseMulDiv();
      while (peek().type === 'OP' && (peek().value === '+' || peek().value === '-')) {
        const op = next().value;
        left = applyBinaryOp(op, left, parseMulDiv());
      }
      return left;
    };

    const parseMulDiv = (): RuntimeVal => {
      let left = parseUnary();
      while (
        peek().type === 'OP' &&
        (peek().value === '*' ||
          peek().value === '/' ||
          peek().value === '//' ||
          peek().value === '%')
      ) {
        const op = next().value;
        left = applyBinaryOp(op, left, parseUnary());
      }
      return left;
    };

    const parseUnary = (): RuntimeVal => {
      enterDepth();
      try {
        if (peek().type === 'OP' && (peek().value === '-' || peek().value === '+' || peek().value === '~')) {
          const op = next().value;
          const val = unwrapPrimary(parseUnary());
          if (op === '+') return val;
          if (op === '-') {
            if (isSeries(val)) return { kind: 'series', data: val.data.map((x) => -x) };
            return -toScalarNumber(val, Number.NaN);
          }
          // Bitwise/logical invert ~
          if (isBoolSeries(val) || isSeries(val)) {
            return { kind: 'bool_series', data: toBoolArray(val, n).map((b) => !b) };
          }
          return !toScalarBool(val, false);
        }
        if (peek().type === 'IDENT' && peek().value === 'not') {
          next();
          const val = unwrapPrimary(parseUnary());
          if (isBoolSeries(val) || isSeries(val)) {
            return { kind: 'bool_series', data: toBoolArray(val, n).map((b) => !b) };
          }
          return !toScalarBool(val, false);
        }
        return parsePower();
      } finally {
        leaveDepth();
      }
    };

    // Python exponentiation (`**`): tighter than unary `-` (`-2 ** 2 == -4`) and right-associative (`2 ** 3 ** 2 == 512`)
    const parsePower = (): RuntimeVal => {
      let base = parsePostfix();
      if (peek().type === 'OP' && peek().value === '**') {
        next();
        const exp = parseUnary();
        base = applyBinaryOp('**', base, exp);
      }
      return base;
    };

    const parsePostfix = (): RuntimeVal => {
      let val = parsePrimary();
      while (peek().type === 'LBRACKET') {
        next();
        const idxVal = parseTernary();
        if (peek().type !== 'RBRACKET') {
          throw new Error('Expected "]" in subscript expression');
        }
        next();
        const rawIdx = Math.trunc(toScalarNumber(idxVal, 0));
        // Check Tuple BEFORE unwrapPrimary so ta.bollinger(close, 20, 2)[2] returns lower band instead of bar[2] of upper!
        if (isTuple(val)) {
          const resolved = rawIdx < 0 ? val.items.length + rawIdx : rawIdx;
          val = resolved >= 0 && resolved < val.items.length ? val.items[resolved] : null;
        } else {
          const u = unwrapPrimary(val);
          if (isSeries(u)) {
            const resolved = rawIdx < 0 ? u.data.length + rawIdx : rawIdx;
            val = resolved >= 0 && resolved < u.data.length ? u.data[resolved] : Number.NaN;
          } else if (isBoolSeries(u)) {
            const resolved = rawIdx < 0 ? u.data.length + rawIdx : rawIdx;
            val = resolved >= 0 && resolved < u.data.length ? u.data[resolved] : false;
          } else {
            val = null;
          }
        }
      }
      return val;
    };

    const parsePrimary = (): RuntimeVal => {
      const tok = peek();
      if (tok.type === 'NUMBER') {
        next();
        return Number(tok.value);
      }
      if (tok.type === 'STRING') {
        next();
        return tok.value;
      }
      if (tok.type === 'LPAREN') {
        next();
        const val = parseTernary();
        if (peek().type !== 'RPAREN') {
          throw new Error('Missing closing ")"');
        }
        next();
        return val;
      }
      if (tok.type === 'IDENT') {
        let name = next().value;
        while (peek().type === 'DOT') {
          next();
          if (peek().type !== 'IDENT') throw new Error('Expected attribute name after "."');
          name += `.${next().value}`;
        }
        if (peek().type === 'LPAREN') {
          next();
          const posArgs: RuntimeVal[] = [];
          const kwArgs: Record<string, RuntimeVal> = Object.create(null);
          while (peek().type !== 'RPAREN' && peek().type !== 'EOF') {
            if (peek().type === 'IDENT' && tokens[pos + 1]?.type === 'EQ') {
              const kwName = next().value;
              next(); // '='
              kwArgs[kwName] = parseTernary();
            } else {
              posArgs.push(parseTernary());
            }
            if (peek().type === 'COMMA') next();
            else break;
          }
          if (peek().type !== 'RPAREN') {
            throw new Error(`Missing closing ")" in call to ${name}`);
          }
          next();
          return invokeBuiltin(name, posArgs, kwArgs);
        }
        if (env.has(name)) {
          return env.get(name)!;
        }
        throw new Error(`Undefined identifier "${name}"`);
      }
      throw new Error(`Unexpected token "${tok.value || tok.type}"`);
    };

    const result = parseTernary();
    if (peek().type !== 'EOF') {
      throw new Error(`Unexpected trailing token "${peek().value}"`);
    }
    return result;
  };

  try {
    const statements = splitStatements(rawCode);
    if (statements.length > MAX_STATEMENTS) {
      throw new Error(`Script exceeds maximum ${MAX_STATEMENTS} statements`);
    }

    for (const stmt of statements) {
      // Ignore harmless python import lines (e.g., `import numpy as np`)
      if (/^(import|from)\s+/i.test(stmt)) {
        continue;
      }
      // Check for assignment `lhs = rhs` (excluding `==`, `!=`, `<=`, `>=` and `=` inside parens)
      let assignEqIdx = -1;
      let depth = 0;
      let q: '"' | "'" | null = null;
      for (let i = 0; i < stmt.length; i += 1) {
        const ch = stmt[i];
        if (q) {
          if (ch === '\\') i += 1;
          else if (ch === q) q = null;
          continue;
        }
        if (ch === '"' || ch === "'") {
          q = ch;
          continue;
        }
        if (ch === '(' || ch === '[') depth += 1;
        else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
        else if (
          depth === 0 &&
          ch === '=' &&
          stmt[i + 1] !== '=' &&
          stmt[i - 1] !== '=' &&
          stmt[i - 1] !== '!' &&
          stmt[i - 1] !== '<' &&
          stmt[i - 1] !== '>'
        ) {
          assignEqIdx = i;
          break;
        }
      }

      if (assignEqIdx > 0) {
        const lhsRaw = stmt.slice(0, assignEqIdx).trim();
        const rhsRaw = stmt.slice(assignEqIdx + 1).trim();
        const rhsVal = evalExpression(rhsRaw);
        const targets = lhsRaw.split(',').map((t) => t.trim()).filter(Boolean);
        if (targets.length === 0 || targets.some((t) => !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(t))) {
          throw new Error(`Invalid assignment target "${lhsRaw}"`);
        }
        if (targets.length === 1) {
          env.set(targets[0], rhsVal);
        } else {
          if (!isTuple(rhsVal) || rhsVal.items.length < targets.length) {
            throw new Error(`Cannot unpack ${targets.length} values from "${rhsRaw}"`);
          }
          for (let k = 0; k < targets.length; k += 1) {
            env.set(targets[k], rhsVal.items[k]);
          }
        }
      } else {
        evalExpression(stmt);
      }
    }

    const elapsedMs = Number(
      (((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)).toFixed(2),
    );
    if (logs.length === 0) {
      logs.push(`Local engine executed cleanly on ${n} bars in ${elapsedMs}ms.`);
    }

    return {
      ok: true,
      symbol,
      timeframe,
      candleCount: n,
      startTimeSec: timesSec[0] ?? null,
      endTimeSec: timesSec[n - 1] ?? null,
      elapsedMs,
      plots,
      markers: [...signalMarkers, ...backtestMarkers],
      logs,
      backtest: backtestResult,
    };
  } catch (err) {
    const elapsedMs = Number(
      (((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)).toFixed(2),
    );
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      symbol,
      timeframe,
      candleCount: n,
      startTimeSec: timesSec[0] ?? null,
      endTimeSec: timesSec[n - 1] ?? null,
      elapsedMs,
      plots,
      markers: [...signalMarkers, ...backtestMarkers],
      logs,
      backtest: null,
    };
  }
}
