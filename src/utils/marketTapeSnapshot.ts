/**
 * Insiderview Live 6-Channel Market Tape Snapshot Collector + Client Security Guardrail.
 *
 * STRICT PRIVACY & ISOLATION CONTRACT:
 *  - Collects ONLY live market microstructure data for the active chart:
 *      1. OHLC (recent bars, trend bias, VWAP, EMA9/21, RSI14, ATR14, Swing H/L)
 *      2. Order Bubbles (large volume spikes, buy%/sell% split, trapped-trader flags)
 *      3. Bid / Ask DOM (best bid/ask, spread bps, DOM imbalance %, top 5 levels)
 *      4. Liquidity Heatmap (persistent resting bid/ask walls from depth history)
 *      5. Orderflow / Footprint / Volume Profile (buy/sell vol, bar delta, CVD, POC/VAH/VAL)
 *      6. Time & Sales (recent aggressive buy/sell sweeps & largest prints)
 *  - NEVER reads or sends user emails, passwords, tokens, broker credentials, journal text,
 *    or internal software paths/config.
 */

import { backendClient } from '../services/backend-client';
import { computeAtasOrderflowTrio } from '../chart-engine/atas-orderflow-trio';
import {
  DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
  type CanonicalCandle,
  type FootprintCandle,
  type InstrumentTickerSnapshot,
  type OrderflowMarkersSettings,
} from '../types/market';
import { computeAiChartLevels } from './aiLiveContext';
export {
  CLIENT_SECURITY_REFUSAL_REPLY,
  checkClientSecurityGuardrail,
  isMarketTapeAiPrompt,
} from './aiSecurityGuard';

export interface ClientMarketTapeSnapshot {
  symbol: string;
  timeframe: string;
  ohlc?: {
    lastOpen?: number;
    lastHigh?: number;
    lastLow?: number;
    lastClose?: number;
    changePct?: number;
    trendBias?: string;
    vwap?: number;
    vwapDistPct?: number;
    ema9?: number | null;
    ema21?: number | null;
    rsi14?: number | null;
    atr14?: number | null;
    swingHigh?: number;
    swingLow?: number;
  };
  orderBubbles?: {
    count: number;
    dominantSide: 'BUY' | 'SELL' | 'BALANCED';
    trappedWarning: string | null;
    recent: Array<{
      side: 'BUY' | 'SELL' | 'BALANCED';
      price: number;
      size: number;
      buyPct: number;
      netDelta: number;
      trapped: boolean;
    }>;
  };
  bidAsk?: {
    bestBid: number | null;
    bestAsk: number | null;
    spreadBps: number | null;
    imbalancePct: number | null;
    topBids: Array<{ price: number; qty: number }>;
    topAsks: Array<{ price: number; qty: number }>;
  };
  heatmap?: {
    bidWalls: Array<{ price: number; strength: number }>;
    askWalls: Array<{ price: number; strength: number }>;
    notes?: string;
  };
  orderflow?: {
    lastBarBuyVol: number;
    lastBarSellVol: number;
    lastBarDelta: number;
    cvdTrend: 'BULLISH_RISING' | 'BEARISH_FALLING' | 'FLAT';
    poc: number | null;
    vah: number | null;
    val: number | null;
    stackedBuyImbalances?: number;
    stackedSellImbalances?: number;
    activeHvnZones?: Array<{
      side: 'BUY' | 'SELL';
      price: number;
      volume: number;
      dominantPct: number;
    }>;
    untestedImbalanceLevels?: Array<{
      side: 'BUY' | 'SELL';
      price: number;
      stackCount: number;
      volume: number;
    }>;
    recentHeavyAbsorption?: Array<{
      side: 'BUY_ABSORPTION' | 'SELL_ABSORPTION';
      price: number;
      volume: number;
      onZoneConfluence: boolean;
    }>;
  };
  timeAndSales?: {
    recentBuySweeps: number;
    recentSellSweeps: number;
    aggressionBias: 'BUYERS_AGGRESSIVE' | 'SELLERS_AGGRESSIVE' | 'BALANCED';
    largestPrints: Array<{ side: 'BUY' | 'SELL'; price: number; size: number }>;
  };
}

function round(v: number, digits = 4): number {
  if (!Number.isFinite(v)) return 0;
  const effDigits = v !== 0 && Math.abs(v) < 0.01 ? Math.max(digits, 8) : digits;
  const p = 10 ** effDigits;
  return Math.round(v * p) / p;
}

function withSoftTimeout<T>(promise: Promise<T>, fallback: T, ms = 180): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

function deriveBuySellVol(c: CanonicalCandle): { buyVol: number; sellVol: number } {
  if (
    typeof c.buyVolume === 'number' &&
    typeof c.sellVolume === 'number' &&
    Number.isFinite(c.buyVolume) &&
    Number.isFinite(c.sellVolume)
  ) {
    return { buyVol: Math.max(0, c.buyVolume), sellVol: Math.max(0, c.sellVolume) };
  }
  const vol = Number.isFinite(Number(c.volume)) ? Math.max(0, Number(c.volume)) : 0;
  const open = Number.isFinite(c.open) ? c.open : 0;
  const high = Number.isFinite(c.high) ? c.high : open;
  const low = Number.isFinite(c.low) ? c.low : open;
  const close = Number.isFinite(c.close) ? c.close : open;
  const range = Math.max(1e-9, high - low);
  const rawRatio = 0.5 + ((close - open) / range) * 0.45;
  const ratio = Number.isFinite(rawRatio) ? Math.max(0.15, Math.min(0.85, rawRatio)) : 0.5;
  return { buyVol: vol * ratio, sellVol: vol * (1 - ratio) };
}

function toValidPositivePrice(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Assembles the compact 6-channel Market Tape JSON for the currently active symbol/timeframe.
 */
export async function collectLiveMarketTapeSnapshot(params: {
  symbol: string;
  instrumentId?: string;
  timeframe: string;
  candles: readonly CanonicalCandle[];
  tickerSnapshot?: InstrumentTickerSnapshot | null;
  footprintMap?: ReadonlyMap<number, FootprintCandle> | null;
  orderflowMarkersSettings?: Partial<OrderflowMarkersSettings> | null;
}): Promise<ClientMarketTapeSnapshot> {
  const symbol = (params.symbol || 'CHART').trim().toUpperCase();
  const instrumentId = (params.instrumentId || symbol).trim();
  const timeframe = params.timeframe || '15m';
  // Slice tail BEFORE filtering so 20k-bar charts never burn UI thread scanning ancient candles
  const rawTail = Array.isArray(params.candles)
    ? params.candles.length > 650
      ? params.candles.slice(params.candles.length - 650)
      : params.candles
    : [];
  const candles = rawTail.filter(
    (c) =>
      c &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.close > 0,
  );

  const snapshot: ClientMarketTapeSnapshot = { symbol, timeframe };

  // 1. OHLC + Key Technical Levels
  const levels = computeAiChartLevels(candles);
  if (levels && candles.length > 0) {
    const last = candles[candles.length - 1];
    snapshot.ohlc = {
      lastOpen: round(last.open, 5),
      lastHigh: round(last.high, 5),
      lastLow: round(last.low, 5),
      lastClose: round(last.close, 5),
      changePct: round(levels.changePct, 2),
      trendBias: levels.trendBias,
      vwap: round(levels.vwap, 5),
      vwapDistPct: round(levels.vwapDistPct, 2),
      ema9: levels.ema9 !== null ? round(levels.ema9, 5) : null,
      ema21: levels.ema21 !== null ? round(levels.ema21, 5) : null,
      rsi14: levels.rsi14 !== null ? round(levels.rsi14, 1) : null,
      atr14: levels.atr14 !== null ? round(levels.atr14, 5) : null,
      swingHigh: round(levels.swingHigh, 5),
      swingLow: round(levels.swingLow, 5),
    };
  }

  // 2. Order Bubbles + 5. Orderflow / Volume Profile (derived cleanly from live candles)
  if (candles.length >= 5) {
    const win = candles.slice(-60);
    const vols = win.map((c) => Math.max(0, Number(c.volume) || 0));
    const avgVol = vols.reduce((a, b) => a + b, 0) / Math.max(1, vols.length);
    const bubbleThreshold = Math.max(1e-6, avgVol * 1.65);

    const bubbles: NonNullable<ClientMarketTapeSnapshot['orderBubbles']>['recent'] = [];
    let trappedWarning: string | null = null;
    let buyBubbles = 0;
    let sellBubbles = 0;

    for (let i = 0; i < win.length; i += 1) {
      const c = win[i];
      const vol = vols[i];
      if (vol < bubbleThreshold) continue;
      const { buyVol, sellVol } = deriveBuySellVol(c);
      const total = Math.max(1e-9, buyVol + sellVol);
      const buyPct = (buyVol / total) * 100;
      const netDelta = buyVol - sellVol;
      const side: 'BUY' | 'SELL' | 'BALANCED' =
        buyPct >= 58 ? 'BUY' : buyPct <= 42 ? 'SELL' : 'BALANCED';
      if (side === 'BUY') buyBubbles += 1;
      else if (side === 'SELL') sellBubbles += 1;

      const futureBar = win[Math.min(win.length - 1, i + 2)];
      const trapped =
        i < win.length - 1 &&
        ((side === 'BUY' && futureBar.close < c.low) || (side === 'SELL' && futureBar.close > c.high));
      bubbles.push({
        side,
        price: round((c.high + c.low + c.close) / 3, 5),
        size: round(vol, 2),
        buyPct: round(buyPct, 1),
        netDelta: round(netDelta, 2),
        trapped,
      });
    }

    const recentBubbles = bubbles.slice(-6);
    const latestTrapped = [...recentBubbles].reverse().find((b) => b.trapped);
    if (latestTrapped) {
      trappedWarning = `${latestTrapped.side === 'BUY' ? 'Trapped Buyers' : 'Trapped Sellers'} near ${round(latestTrapped.price, 4)}`;
    }

    snapshot.orderBubbles = {
      count: bubbles.length,
      dominantSide:
        buyBubbles > sellBubbles ? 'BUY' : sellBubbles > buyBubbles ? 'SELL' : 'BALANCED',
      trappedWarning,
      recent: recentBubbles,
    };

    // Orderflow + Approximate Session Volume Profile (POC / VAH / VAL) + CVD
    const lastBar = win[win.length - 1];
    const lastFlow = deriveBuySellVol(lastBar);
    let cvdStart = 0;
    let cvdEnd = 0;
    const midIdx = Math.floor(win.length / 2);
    let minP = Infinity;
    let maxP = -Infinity;
    for (let i = 0; i < win.length; i += 1) {
      const c = win[i];
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
      const fl = deriveBuySellVol(c);
      cvdEnd += fl.buyVol - fl.sellVol;
      if (i === midIdx) cvdStart = cvdEnd;
    }

    const bins = 24;
    const span = Math.max(1e-9, maxP - minP);
    const hist = new Array<number>(bins).fill(0);
    for (let i = 0; i < win.length; i += 1) {
      const tp = (win[i].high + win[i].low + win[i].close) / 3;
      if (!Number.isFinite(tp)) continue;
      const idx = Math.max(0, Math.min(bins - 1, Math.floor(((tp - minP) / span) * bins)));
      hist[idx] += vols[i];
    }
    let pocIdx = 0;
    for (let i = 1; i < bins; i += 1) {
      if (hist[i] > hist[pocIdx]) pocIdx = i;
    }
    const totalHistVol = hist.reduce((a, b) => a + b, 0);
    let vaVol = hist[pocIdx];
    let loIdx = pocIdx;
    let hiIdx = pocIdx;
    while (vaVol < totalHistVol * 0.7 && (loIdx > 0 || hiIdx < bins - 1)) {
      const leftV = loIdx > 0 ? hist[loIdx - 1] : -1;
      const rightV = hiIdx < bins - 1 ? hist[hiIdx + 1] : -1;
      if (rightV >= leftV && hiIdx < bins - 1) {
        hiIdx += 1;
        vaVol += hist[hiIdx];
      } else if (loIdx > 0) {
        loIdx -= 1;
        vaVol += hist[loIdx];
      } else {
        break;
      }
    }
    const binPrice = (idx: number) => round(minP + ((idx + 0.5) / bins) * span, 5);
    const cvdDelta = cvdEnd - cvdStart;
    const cvdTrend: NonNullable<ClientMarketTapeSnapshot['orderflow']>['cvdTrend'] =
      cvdDelta > avgVol * 0.35
        ? 'BULLISH_RISING'
        : cvdDelta < -avgVol * 0.35
          ? 'BEARISH_FALLING'
          : 'FLAT';

    const atasSlice = candles.length > 600 ? candles.slice(candles.length - 600) : candles;
    const atasTrio = computeAtasOrderflowTrio({
      candles: atasSlice,
      footprintMap: params.footprintMap ?? null,
      settings: {
        ...DEFAULT_ORDERFLOW_MARKERS_SETTINGS,
        ...(params.orderflowMarkersSettings ?? {}),
        hvnProfileEnabled: true,
        imbalanceLevelsEnabled: true,
        heavyAbsorptionEnabled: true,
      },
    });
    const refClose = lastBar.close;
    const activeHvnZones = atasTrio.hvnZones
      .filter((z) => !z.mitigated)
      .slice()
      .sort((a, b) => Math.abs(a.centerPrice - refClose) - Math.abs(b.centerPrice - refClose))
      .slice(0, 3)
      .map((z) => ({
        side: z.dominantSide,
        price: round(z.centerPrice, 5),
        volume: round(z.totalVolume, 2),
        dominantPct: z.dominantPct,
      }));
    const untestedImbalanceLevels = atasTrio.imbalanceLevels
      .filter((lv) => !lv.mitigated)
      .slice()
      .sort((a, b) => Math.abs(a.price - refClose) - Math.abs(b.price - refClose))
      .slice(0, 4)
      .map((lv) => ({
        side: lv.side,
        price: round(lv.price, 5),
        stackCount: lv.stackCount,
        volume: round(lv.volume, 2),
      }));
    const recentCutoffBar = Math.max(0, atasSlice.length - 25);
    const recentHeavyAbsorption = atasTrio.absorptionCircles
      .filter((ab) => ab.barIndex >= recentCutoffBar)
      .slice(-3)
      .map((ab) => ({
        side: ab.side,
        price: round(ab.price, 5),
        volume: round(ab.absorbedVolume, 2),
        onZoneConfluence: ab.onZoneConfluence,
      }));

    snapshot.orderflow = {
      lastBarBuyVol: round(lastFlow.buyVol, 2),
      lastBarSellVol: round(lastFlow.sellVol, 2),
      lastBarDelta: round(lastFlow.buyVol - lastFlow.sellVol, 2),
      cvdTrend,
      poc: totalHistVol > 0 ? binPrice(pocIdx) : null,
      vah: totalHistVol > 0 ? binPrice(hiIdx) : null,
      val: totalHistVol > 0 ? binPrice(loIdx) : null,
      ...(activeHvnZones.length > 0 ? { activeHvnZones } : {}),
      ...(untestedImbalanceLevels.length > 0 ? { untestedImbalanceLevels } : {}),
      ...(recentHeavyAbsorption.length > 0 ? { recentHeavyAbsorption } : {}),
    };
  }

  // 3. Bid/Ask DOM + 4. Liquidity Heatmap + 6. Time & Sales (opportunistic parallel fetch)
  const isElectronRuntime =
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { insiderview?: { isDesktop?: boolean } }).insiderview?.isDesktop);
  const feedTimeoutMs = isElectronRuntime ? 220 : 650;
  const [obSnap, obHist, tsRes] = await Promise.all([
    withSoftTimeout(
      backendClient.fetchOrderBook({ instrumentId, symbol, depth: 20 }),
      null,
      feedTimeoutMs,
    ),
    withSoftTimeout(
      backendClient.fetchOrderBookHistory({ instrumentId, limit: 25 }),
      [],
      feedTimeoutMs,
    ),
    withSoftTimeout(
      backendClient.fetchTimeSales({ instrumentId, symbol, limit: 40, seedRecent: false }),
      null,
      feedTimeoutMs,
    ),
  ]);

  // Populate Bid/Ask DOM (with ticker BBO fallback)
  const bestBid =
    toValidPositivePrice(obSnap?.bestBid) ?? toValidPositivePrice(params.tickerSnapshot?.bidPrice);
  const bestAsk =
    toValidPositivePrice(obSnap?.bestAsk) ?? toValidPositivePrice(params.tickerSnapshot?.askPrice);
  const obBids = Array.isArray(obSnap?.bids) ? obSnap.bids : [];
  const obAsks = Array.isArray(obSnap?.asks) ? obSnap.asks : [];
  if (bestBid !== null || bestAsk !== null || obBids.length > 0 || obAsks.length > 0) {
    const mid = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : null;
    const spreadBps =
      mid && mid > 0 && bestBid !== null && bestAsk !== null
        ? round(((bestAsk - bestBid) / mid) * 10_000, 2)
        : null;
    const totBid = Number.isFinite(Number(obSnap?.totalBidQty)) ? Number(obSnap?.totalBidQty) : 0;
    const totAsk = Number.isFinite(Number(obSnap?.totalAskQty)) ? Number(obSnap?.totalAskQty) : 0;
    const imbalancePct =
      totBid + totAsk > 0 ? round(((totBid - totAsk) / (totBid + totAsk)) * 100, 1) : null;
    const priceDigits = (bestBid ?? bestAsk ?? 1) < 0.01 ? 8 : 5;
    snapshot.bidAsk = {
      bestBid: bestBid !== null ? round(bestBid, priceDigits) : null,
      bestAsk: bestAsk !== null ? round(bestAsk, priceDigits) : null,
      spreadBps,
      imbalancePct,
      topBids: obBids.slice(0, 5).map((lv) => ({
        price: round(lv.price, priceDigits),
        qty: round(lv.quantity, 2),
      })),
      topAsks: obAsks.slice(0, 5).map((lv) => ({
        price: round(lv.price, priceDigits),
        qty: round(lv.quantity, 2),
      })),
    };
  }

  // Populate Liquidity Heatmap Walls from Order Book History
  if (Array.isArray(obHist) && obHist.length > 0) {
    const bidMap = new Map<number, number>();
    const askMap = new Map<number, number>();
    for (const h of obHist) {
      for (const b of Array.isArray(h?.bids) ? h.bids : []) {
        const px = toValidPositivePrice(b.price);
        const qty = Number(b.quantity);
        if (px === null || !Number.isFinite(qty) || qty <= 0) continue;
        const key = round(px, px < 0.01 ? 8 : 4);
        bidMap.set(key, (bidMap.get(key) || 0) + qty);
      }
      for (const a of Array.isArray(h?.asks) ? h.asks : []) {
        const px = toValidPositivePrice(a.price);
        const qty = Number(a.quantity);
        if (px === null || !Number.isFinite(qty) || qty <= 0) continue;
        const key = round(px, px < 0.01 ? 8 : 4);
        askMap.set(key, (askMap.get(key) || 0) + qty);
      }
    }
    const topWalls = (m: Map<number, number>) =>
      Array.from(m.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([price, qty]) => ({ price, strength: round(qty / obHist.length, 2) }));
    const bidWalls = topWalls(bidMap);
    const askWalls = topWalls(askMap);
    if (bidWalls.length > 0 || askWalls.length > 0) {
      snapshot.heatmap = {
        bidWalls,
        askWalls,
        notes: `Aggregated from ${obHist.length} depth heatmap snapshots`,
      };
    }
  }

  // Populate Time & Sales Prints
  if (tsRes && tsRes.available && Array.isArray(tsRes.trades) && tsRes.trades.length > 0) {
    let buySweeps = 0;
    let sellSweeps = 0;
    for (const tr of tsRes.trades) {
      if (tr.aggressorSide === 'BUY') buySweeps += 1;
      else if (tr.aggressorSide === 'SELL') sellSweeps += 1;
    }
    const largestPrints = [...tsRes.trades]
      .filter(
        (tr) =>
          (tr.aggressorSide === 'BUY' || tr.aggressorSide === 'SELL') &&
          Number.isFinite(tr.quantity) &&
          tr.quantity > 0 &&
          Number.isFinite(tr.price) &&
          tr.price > 0,
      )
      .sort((a, b) => b.quantity - a.quantity)
      .slice(0, 6)
      .map((tr) => ({
        side: tr.aggressorSide as 'BUY' | 'SELL',
        price: round(tr.price, tr.price < 0.01 ? 8 : 5),
        size: round(tr.quantity, 3),
      }));
    snapshot.timeAndSales = {
      recentBuySweeps: buySweeps,
      recentSellSweeps: sellSweeps,
      aggressionBias:
        buySweeps > sellSweeps * 1.15
          ? 'BUYERS_AGGRESSIVE'
          : sellSweeps > buySweeps * 1.15
            ? 'SELLERS_AGGRESSIVE'
            : 'BALANCED',
      largestPrints,
    };
  }

  return snapshot;
}
