/**
 * Builds compact, high-signal live market, open-position, and Trading Journal telemetry
 * for both Gemini API prompts and the built-in Free Assistant.
 */

import type {
  CanonicalCandle,
  JournalTradeEntry,
  LiveOrderRecord,
  PaperPosition,
} from '../types/market';

export interface AiLiveContextBundle {
  liveSnapshotText: string;
  positionsSummary: string;
  journalSummary: string;
}

export interface AiChartLevels {
  lastPrice: number;
  swingHigh: number;
  swingLow: number;
  pivot: number;
  vwap: number;
  vwapDistPct: number;
  ema9: number | null;
  ema21: number | null;
  rsi14: number | null;
  atr14: number | null;
  changePct: number;
  trendBias: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  anchorTimeSec: number;
}

export function formatAiPrice(v: number): string {
  if (!Number.isFinite(v)) return '0';
  if (Math.abs(v) >= 1000) return v.toFixed(2);
  if (Math.abs(v) >= 1) return v.toFixed(3);
  return v.toFixed(5);
}

export function computeAiChartLevels(candles: readonly CanonicalCandle[]): AiChartLevels | null {
  if (!Array.isArray(candles) || candles.length === 0) return null;
  const slice = candles.slice(-60);
  const last = slice[slice.length - 1];
  const first = slice[0];
  if (!last || !Number.isFinite(last.close) || last.close <= 0) return null;

  const closes = slice.map((c) => c.close);
  const ema9 = calcLastEma(closes, 9);
  const ema21 = calcLastEma(closes, 21);
  const rsi14 = calcLastRsi(closes, 14);
  const atr14 = calcLastAtr(slice, 14);

  let pv = 0;
  let volSum = 0;
  const vwapSlice = slice.slice(-30);
  for (const c of vwapSlice) {
    const tp = (c.high + c.low + c.close) / 3;
    const v = Math.max(0, Number(c.volume) || 0);
    pv += tp * v;
    volSum += v;
  }
  const vwap = volSum > 0 ? pv / volSum : last.close;
  const vwapDistPct = vwap > 0 ? ((last.close - vwap) / vwap) * 100 : 0;

  const swingSlice = slice.slice(-20);
  let swingHigh = Number.NEGATIVE_INFINITY;
  let swingLow = Number.POSITIVE_INFINITY;
  for (const c of swingSlice) {
    if (c.high > swingHigh) swingHigh = c.high;
    if (c.low < swingLow) swingLow = c.low;
  }
  if (!Number.isFinite(swingHigh)) swingHigh = last.high;
  if (!Number.isFinite(swingLow)) swingLow = last.low;

  const pivot = (swingHigh + swingLow + last.close) / 3;
  const changePct = first.open > 0 ? ((last.close - first.open) / first.open) * 100 : 0;
  const trendBias: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' =
    ema9 !== null && ema21 !== null
      ? ema9 > ema21 && last.close >= ema9
        ? 'BULLISH'
        : ema9 < ema21 && last.close <= ema9
          ? 'BEARISH'
          : 'SIDEWAYS'
      : last.close > last.open
        ? 'BULLISH'
        : last.close < last.open
          ? 'BEARISH'
          : 'SIDEWAYS';

  const anchorTimeSec = Math.floor((last.openTimeMs || Date.now()) / 1000);
  return {
    lastPrice: last.close,
    swingHigh,
    swingLow,
    pivot,
    vwap,
    vwapDistPct,
    ema9,
    ema21,
    rsi14,
    atr14,
    changePct,
    trendBias,
    anchorTimeSec,
  };
}

function calcLastEma(values: readonly number[], period: number): number | null {
  if (values.length < period) return null;
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += values[i];
  let ema = sum / period;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    ema = values[i] * k + ema * (1 - k);
  }
  return Number.isFinite(ema) ? ema : null;
}

function calcLastRsi(values: readonly number[], period = 14): number | null {
  if (values.length <= period) return null;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = values[i] - values[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss += -diff;
  }
  avgGain /= period;
  avgLoss /= period;
  for (let i = period + 1; i < values.length; i += 1) {
    const diff = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

function calcLastAtr(candles: readonly CanonicalCandle[], period = 14): number | null {
  if (candles.length < period) return null;
  const tr: number[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const hl = candles[i].high - candles[i].low;
    if (i === 0) tr.push(hl);
    else {
      tr.push(
        Math.max(
          hl,
          Math.abs(candles[i].high - candles[i - 1].close),
          Math.abs(candles[i].low - candles[i - 1].close),
        ),
      );
    }
  }
  let atr = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < tr.length; i += 1) {
    atr = (atr * (period - 1) + tr[i]) / period;
  }
  return Number.isFinite(atr) ? atr : null;
}

function fmtPrice(v: number): string {
  if (!Number.isFinite(v)) return '0';
  if (Math.abs(v) >= 1000) return v.toFixed(2);
  if (Math.abs(v) >= 1) return v.toFixed(3);
  return v.toFixed(5);
}

export function buildAiLiveContext(params: {
  symbol: string;
  timeframe: string;
  candles: readonly CanonicalCandle[];
  paperPositions?: readonly PaperPosition[];
  liveOrders?: readonly LiveOrderRecord[];
  journalEntries?: readonly JournalTradeEntry[];
}): AiLiveContextBundle {
  const { symbol, timeframe } = params;
  const candles = Array.isArray(params.candles) ? params.candles : [];

  // 1. Live Chart Technical Snapshot
  let liveSnapshotText = '';
  if (candles.length > 0) {
    const slice = candles.slice(-60);
    const last = slice[slice.length - 1];
    const first = slice[0];
    const closes = slice.map((c) => c.close);
    const ema9 = calcLastEma(closes, 9);
    const ema21 = calcLastEma(closes, 21);
    const rsi14 = calcLastRsi(closes, 14);
    const atr14 = calcLastAtr(slice, 14);

    // Session/window VWAP
    let pv = 0;
    let volSum = 0;
    const vwapSlice = slice.slice(-30);
    for (const c of vwapSlice) {
      const tp = (c.high + c.low + c.close) / 3;
      const v = Math.max(0, Number(c.volume) || 0);
      pv += tp * v;
      volSum += v;
    }
    const vwap = volSum > 0 ? pv / volSum : last.close;
    const vwapDistPct = vwap > 0 ? ((last.close - vwap) / vwap) * 100 : 0;

    // 20-bar Swing High / Low
    const swingSlice = slice.slice(-20);
    let swingHigh = Number.NEGATIVE_INFINITY;
    let swingLow = Number.POSITIVE_INFINITY;
    for (const c of swingSlice) {
      if (c.high > swingHigh) swingHigh = c.high;
      if (c.low < swingLow) swingLow = c.low;
    }

    const changePct = first.open > 0 ? ((last.close - first.open) / first.open) * 100 : 0;
    const trendBias =
      ema9 !== null && ema21 !== null
        ? ema9 > ema21 && last.close >= ema9
          ? 'BULLISH (Price > EMA9 > EMA21)'
          : ema9 < ema21 && last.close <= ema9
            ? 'BEARISH (Price < EMA9 < EMA21)'
            : 'SIDEWAYS / TRANSITION'
        : last.close >= last.open
          ? 'SHORT-TERM BULLISH'
          : 'SHORT-TERM BEARISH';

    const recentBarsCompact = slice
      .slice(-8)
      .map(
        (c) =>
          `O:${fmtPrice(c.open)} H:${fmtPrice(c.high)} L:${fmtPrice(c.low)} C:${fmtPrice(c.close)} V:${Math.round(c.volume || 0)}`,
      )
      .join(' | ');

    liveSnapshotText = [
      `Symbol: ${symbol} (${timeframe}) | Last: ${fmtPrice(last.close)} (Window Chg: ${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%)`,
      `Trend Bias: ${trendBias}`,
      `Key Levels (20-bar): Swing High=${fmtPrice(swingHigh)}, Swing Low=${fmtPrice(swingLow)}, VWAP=${fmtPrice(vwap)} (${vwapDistPct >= 0 ? '+' : ''}${vwapDistPct.toFixed(2)}% from VWAP)`,
      `Indicators: EMA9=${ema9 !== null ? fmtPrice(ema9) : 'n/a'}, EMA21=${ema21 !== null ? fmtPrice(ema21) : 'n/a'}, RSI(14)=${rsi14 !== null ? rsi14.toFixed(1) : 'n/a'}, ATR(14)=${atr14 !== null ? fmtPrice(atr14) : 'n/a'}`,
      `Last 8 Bars: ${recentBarsCompact}`,
    ].join('\n');
  }

  // 2. Active Open Positions Summary
  const openLines: string[] = [];
  for (const p of (params.paperPositions || []).slice(0, 6)) {
    const sym = p.currency === 'INR' ? '₹' : '$';
    openLines.push(
      `[PAPER] ${p.symbol} ${p.side} qty=${p.qty} entry=${fmtPrice(p.entryPrice)} SL=${p.stopLoss ? fmtPrice(p.stopLoss) : 'none'} TP=${p.takeProfit ? fmtPrice(p.takeProfit) : 'none'} uPnL=${p.unrealizedPnl >= 0 ? '+' : '-'}${sym}${Math.abs(p.unrealizedPnl).toFixed(2)}`,
    );
  }
  for (const lo of (params.liveOrders || []).filter((o) => o.status === 'FILLED').slice(0, 6)) {
    const sym = lo.currency === 'INR' ? '₹' : '$';
    openLines.push(
      `[LIVE ${lo.broker}] ${lo.symbol} ${lo.side} qty=${lo.qty} entry=${fmtPrice(lo.price)} uPnL=${(lo.unrealizedPnl ?? 0) >= 0 ? '+' : '-'}${sym}${Math.abs(lo.unrealizedPnl ?? 0).toFixed(2)}`,
    );
  }
  const positionsSummary = openLines.length > 0 ? openLines.join(' ; ') : 'No open positions.';

  // 3. Trading Journal Analytics Summary
  const journal = Array.isArray(params.journalEntries) ? params.journalEntries : [];
  let journalSummary = 'No closed trades logged in Trading Journal yet.';
  if (journal.length > 0) {
    let wins = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let totalPnl = 0;
    let totalR = 0;
    let rCount = 0;
    const setupMap = new Map<string, { pnl: number; count: number; wins: number }>();
    const emotionMap = new Map<string, { pnl: number; count: number; wins: number }>();

    for (const e of journal) {
      totalPnl += e.netPnl;
      if (e.netPnl > 0) {
        wins += 1;
        grossWin += e.netPnl;
      } else {
        grossLoss += Math.abs(e.netPnl);
      }
      if (typeof e.rMultiple === 'number' && Number.isFinite(e.rMultiple)) {
        totalR += e.rMultiple;
        rCount += 1;
      }
      const sKey = e.setup || 'Other';
      const sCur = setupMap.get(sKey) ?? { pnl: 0, count: 0, wins: 0 };
      sCur.pnl += e.netPnl;
      sCur.count += 1;
      if (e.netPnl > 0) sCur.wins += 1;
      setupMap.set(sKey, sCur);

      const emKey = e.emotion || 'Neutral';
      const emCur = emotionMap.get(emKey) ?? { pnl: 0, count: 0, wins: 0 };
      emCur.pnl += e.netPnl;
      emCur.count += 1;
      if (e.netPnl > 0) emCur.wins += 1;
      emotionMap.set(emKey, emCur);
    }

    const winRate = (wins / journal.length) * 100;
    const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99.9 : 0;
    const setupsSorted = Array.from(setupMap.entries()).sort((a, b) => b[1].pnl - a[1].pnl);
    const emotionsSorted = Array.from(emotionMap.entries()).sort((a, b) => b[1].pnl - a[1].pnl);
    const bestSetup = setupsSorted[0];
    const worstSetup = setupsSorted[setupsSorted.length - 1];
    const worstEmotion = emotionsSorted[emotionsSorted.length - 1];
    const allInr = journal.every((e) => String(e.currency || '').toUpperCase() === 'INR');
    const cSym = allInr ? '₹' : '$';

    journalSummary = [
      `Total Logged Trades: ${journal.length} | Win Rate: ${winRate.toFixed(1)}% (${wins}W/${journal.length - wins}L) | Profit Factor: ${pf.toFixed(2)} | Net P&L: ${totalPnl >= 0 ? '+' : '-'}${cSym}${Math.abs(totalPnl).toFixed(2)}${rCount > 0 ? ` | Avg R: ${(totalR / rCount) >= 0 ? '+' : ''}${(totalR / rCount).toFixed(2)}R (${rCount} tracked)` : ''}`,
      bestSetup
        ? `Best Setup: ${bestSetup[0]} (${bestSetup[1].count}T, ${((bestSetup[1].wins / bestSetup[1].count) * 100).toFixed(0)}% Win, ${bestSetup[1].pnl >= 0 ? '+' : '-'}${cSym}${Math.abs(bestSetup[1].pnl).toFixed(0)})`
        : '',
      worstSetup && worstSetup[0] !== bestSetup?.[0]
        ? `Weakest Setup: ${worstSetup[0]} (${worstSetup[1].count}T, ${((worstSetup[1].wins / worstSetup[1].count) * 100).toFixed(0)}% Win, ${worstSetup[1].pnl >= 0 ? '+' : '-'}${cSym}${Math.abs(worstSetup[1].pnl).toFixed(0)})`
        : '',
      worstEmotion && worstEmotion[1].pnl < 0
        ? `Costliest Emotion: ${worstEmotion[0]} (${worstEmotion[1].count}T, -${cSym}${Math.abs(worstEmotion[1].pnl).toFixed(0)})`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  return {
    liveSnapshotText,
    positionsSummary,
    journalSummary,
  };
}
