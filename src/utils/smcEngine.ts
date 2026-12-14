import {
  DEFAULT_SMC_SETTINGS,
  type CanonicalCandle,
  type SmcSettings,
} from '../types/market';

export interface SmcStructureBreak {
  id: string;
  kind: 'BOS' | 'CHoCH';
  direction: 'BULLISH' | 'BEARISH';
  price: number;
  pivotTimeSec: number;
  breakTimeSec: number;
  breakIndex: number;
}

export interface SmcFvgZone {
  id: string;
  direction: 'BULLISH' | 'BEARISH';
  topPrice: number;
  bottomPrice: number;
  startTimeSec: number;
  endTimeSec: number;
  mitigated: boolean;
  mitigatedTimeSec: number | null;
}

export interface SmcOrderBlock {
  id: string;
  direction: 'BULLISH' | 'BEARISH';
  topPrice: number;
  bottomPrice: number;
  startTimeSec: number;
  endTimeSec: number;
  mitigated: boolean;
  mitigatedTimeSec: number | null;
  triggerKind: 'BOS' | 'CHoCH';
}

export interface SmcLiquidityLevel {
  id: string;
  kind: 'EQH' | 'EQL';
  price: number;
  startTimeSec: number;
  endTimeSec: number;
  swept: boolean;
}

export interface SmcAnalysisResult {
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  structures: SmcStructureBreak[];
  fvgs: SmcFvgZone[];
  orderBlocks: SmcOrderBlock[];
  liquidityLevels: SmcLiquidityLevel[];
}

interface SwingPivot {
  index: number;
  timeSec: number;
  price: number;
  kind: 'HIGH' | 'LOW';
  broken: boolean;
}

export function sanitizeSmcSettings(
  raw: Partial<SmcSettings> | null | undefined,
): SmcSettings {
  const base = { ...DEFAULT_SMC_SETTINGS };
  if (!raw || typeof raw !== 'object') return base;
  const swingLookback =
    typeof raw.swingLookback === 'number' && Number.isFinite(raw.swingLookback)
      ? Math.max(2, Math.min(20, Math.round(raw.swingLookback)))
      : base.swingLookback;
  const maxActiveZones =
    typeof raw.maxActiveZones === 'number' && Number.isFinite(raw.maxActiveZones)
      ? Math.max(2, Math.min(25, Math.round(raw.maxActiveZones)))
      : base.maxActiveZones;
  const fvgMinAtrRatio =
    typeof raw.fvgMinAtrRatio === 'number' && Number.isFinite(raw.fvgMinAtrRatio)
      ? Math.max(0, Math.min(3, Number(raw.fvgMinAtrRatio.toFixed(2))))
      : base.fvgMinAtrRatio;

  return {
    enabled: Boolean(raw.enabled),
    hidden: Boolean(raw.hidden),
    showStructure: raw.showStructure !== false,
    showFvg: raw.showFvg !== false,
    fvgOnlyUnmitigated: raw.fvgOnlyUnmitigated !== false,
    fvgMinAtrRatio,
    showOrderBlocks: raw.showOrderBlocks !== false,
    obOnlyUnmitigated: raw.obOnlyUnmitigated !== false,
    showEqualHighsLows: raw.showEqualHighsLows !== false,
    swingLookback,
    maxActiveZones,
    bullishColor:
      typeof raw.bullishColor === 'string' && raw.bullishColor.startsWith('#')
        ? raw.bullishColor
        : base.bullishColor,
    bearishColor:
      typeof raw.bearishColor === 'string' && raw.bearishColor.startsWith('#')
        ? raw.bearishColor
        : base.bearishColor,
  };
}

function computeRollingAtr(candles: readonly CanonicalCandle[], period = 14): Float64Array {
  const n = candles.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  let atr = Math.max(0, candles[0].high - candles[0].low);
  out[0] = atr;
  for (let i = 1; i < n; i += 1) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose),
    );
    atr = i < period ? (atr * i + tr) / (i + 1) : (atr * (period - 1) + tr) / period;
    out[i] = atr;
  }
  return out;
}

/**
 * Institutional Smart Money Concepts (SMC) Engine:
 * - Confirmed non-repainting Swing High / Swing Low pivots
 * - Break of Structure (BOS) & Change of Character (CHoCH)
 * - 3-Candle Fair Value Gaps (FVG) with ATR noise filtering & auto-mitigation
 * - Institutional Demand / Supply Order Blocks anchored to BOS / CHoCH legs
 * - Equal Highs (EQH / Buy-Side Liquidity) & Equal Lows (EQL / Sell-Side Liquidity)
 */
export function computeSmcAnalysis(params: {
  candles: readonly CanonicalCandle[];
  settings: SmcSettings;
}): SmcAnalysisResult {
  const { candles, settings } = params;
  if (!settings.enabled || candles.length < 7) {
    return {
      trend: 'NEUTRAL',
      structures: [],
      fvgs: [],
      orderBlocks: [],
      liquidityLevels: [],
    };
  }

  const n = candles.length;
  const lb = Math.max(2, Math.min(20, Math.round(settings.swingLookback || 5)));
  const maxZones = Math.max(2, Math.min(25, Math.round(settings.maxActiveZones || 8)));
  const lastSec = Math.floor(candles[n - 1].openTimeMs / 1000);
  const atrArr = computeRollingAtr(candles, 14);

  // 1. Detect confirmed Swing Highs and Swing Lows (non-repainting: confirmed after `lb` bars to right)
  const swingHighsByConfirm = new Map<number, SwingPivot>();
  const swingLowsByConfirm = new Map<number, SwingPivot>();
  const allSwingHighs: SwingPivot[] = [];
  const allSwingLows: SwingPivot[] = [];

  for (let i = lb; i < n - lb; i += 1) {
    const cur = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= lb; k += 1) {
      if (candles[i - k].high >= cur.high || candles[i + k].high > cur.high) {
        isHigh = false;
      }
      if (candles[i - k].low <= cur.low || candles[i + k].low < cur.low) {
        isLow = false;
      }
      if (!isHigh && !isLow) break;
    }
    const timeSec = Math.floor(cur.openTimeMs / 1000);
    if (isHigh) {
      const p: SwingPivot = { index: i, timeSec, price: cur.high, kind: 'HIGH', broken: false };
      swingHighsByConfirm.set(i + lb, p);
      allSwingHighs.push(p);
    }
    if (isLow) {
      const p: SwingPivot = { index: i, timeSec, price: cur.low, kind: 'LOW', broken: false };
      swingLowsByConfirm.set(i + lb, p);
      allSwingLows.push(p);
    }
  }

  // 2. Track BOS / CHoCH and originate Institutional Order Blocks in strict chronological order
  let trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  let activeHigh: SwingPivot | null = null;
  let activeLow: SwingPivot | null = null;
  const structures: SmcStructureBreak[] = [];
  const rawOrderBlocks: Array<SmcOrderBlock & { originIndex: number }> = [];

  if (settings.showStructure || settings.showOrderBlocks) {
    for (let i = 0; i < n; i += 1) {
      const confirmedHigh = swingHighsByConfirm.get(i);
      if (confirmedHigh) activeHigh = confirmedHigh;
      const confirmedLow = swingLowsByConfirm.get(i);
      if (confirmedLow) activeLow = confirmedLow;

      const c = candles[i];
      const breakSec = Math.floor(c.openTimeMs / 1000);

      // Bullish structure break: candle closes decisively above last confirmed Swing High
      if (activeHigh && !activeHigh.broken && c.close > activeHigh.price) {
        activeHigh.broken = true;
        const kind: 'BOS' | 'CHoCH' = trend === 'BEARISH' ? 'CHoCH' : 'BOS';
        trend = 'BULLISH';
        structures.push({
          id: `smc-${kind}-bull-${activeHigh.timeSec}-${breakSec}`,
          kind,
          direction: 'BULLISH',
          price: activeHigh.price,
          pivotTimeSec: activeHigh.timeSec,
          breakTimeSec: breakSec,
          breakIndex: i,
        });

        // Bullish Demand Order Block: last bearish candle before the impulsive up leg
        if (settings.showOrderBlocks) {
          const searchStart = Math.max(activeHigh.index, i - 25);
          let obIdx = -1;
          for (let j = i - 1; j >= searchStart; j -= 1) {
            if (candles[j].close < candles[j].open) {
              obIdx = j;
              break;
            }
          }
          if (obIdx < 0 && i > 0) {
            // Fallback: lowest-low bar in the impulse origin leg
            let minLow = Infinity;
            for (let j = searchStart; j < i; j += 1) {
              if (candles[j].low < minLow) {
                minLow = candles[j].low;
                obIdx = j;
              }
            }
          }
          if (obIdx >= 0) {
            const obCandle = candles[obIdx];
            const obSec = Math.floor(obCandle.openTimeMs / 1000);
            rawOrderBlocks.push({
              id: `ob-bull-${obSec}-${breakSec}`,
              direction: 'BULLISH',
              topPrice: Math.max(obCandle.open, obCandle.close, obCandle.high),
              bottomPrice: obCandle.low,
              startTimeSec: obSec,
              endTimeSec: lastSec,
              mitigated: false,
              mitigatedTimeSec: null,
              triggerKind: kind,
              originIndex: i,
            });
          }
        }
      }

      // Bearish structure break: candle closes decisively below last confirmed Swing Low
      if (activeLow && !activeLow.broken && c.close < activeLow.price) {
        activeLow.broken = true;
        const kind: 'BOS' | 'CHoCH' = trend === 'BULLISH' ? 'CHoCH' : 'BOS';
        trend = 'BEARISH';
        structures.push({
          id: `smc-${kind}-bear-${activeLow.timeSec}-${breakSec}`,
          kind,
          direction: 'BEARISH',
          price: activeLow.price,
          pivotTimeSec: activeLow.timeSec,
          breakTimeSec: breakSec,
          breakIndex: i,
        });

        // Bearish Supply Order Block: last bullish candle before the impulsive down leg
        if (settings.showOrderBlocks) {
          const searchStart = Math.max(activeLow.index, i - 25);
          let obIdx = -1;
          for (let j = i - 1; j >= searchStart; j -= 1) {
            if (candles[j].close > candles[j].open) {
              obIdx = j;
              break;
            }
          }
          if (obIdx < 0 && i > 0) {
            let maxHigh = -Infinity;
            for (let j = searchStart; j < i; j += 1) {
              if (candles[j].high > maxHigh) {
                maxHigh = candles[j].high;
                obIdx = j;
              }
            }
          }
          if (obIdx >= 0) {
            const obCandle = candles[obIdx];
            const obSec = Math.floor(obCandle.openTimeMs / 1000);
            rawOrderBlocks.push({
              id: `ob-bear-${obSec}-${breakSec}`,
              direction: 'BEARISH',
              topPrice: obCandle.high,
              bottomPrice: Math.min(obCandle.open, obCandle.close, obCandle.low),
              startTimeSec: obSec,
              endTimeSec: lastSec,
              mitigated: false,
              mitigatedTimeSec: null,
              triggerKind: kind,
              originIndex: i,
            });
          }
        }
      }
    }
  }

  // Evaluate Order Block mitigation after origin break
  const orderBlocks: SmcOrderBlock[] = [];
  if (settings.showOrderBlocks && rawOrderBlocks.length > 0) {
    for (const ob of rawOrderBlocks) {
      let mitigated = false;
      let mitigatedTimeSec: number | null = null;
      for (let j = ob.originIndex + 1; j < n; j += 1) {
        const c = candles[j];
        const hit =
          ob.direction === 'BULLISH'
            ? c.low <= ob.topPrice
            : c.high >= ob.bottomPrice;
        if (hit) {
          mitigated = true;
          mitigatedTimeSec = Math.floor(c.openTimeMs / 1000);
          break;
        }
      }
      if (settings.obOnlyUnmitigated && mitigated) continue;
      orderBlocks.push({
        id: ob.id,
        direction: ob.direction,
        topPrice: ob.topPrice,
        bottomPrice: ob.bottomPrice,
        startTimeSec: ob.startTimeSec,
        endTimeSec: mitigated && mitigatedTimeSec !== null ? mitigatedTimeSec : lastSec,
        mitigated,
        mitigatedTimeSec,
        triggerKind: ob.triggerKind,
      });
    }
  }

  // 3. Detect 3-Candle Fair Value Gaps (FVG) + Auto-Mitigation
  const fvgs: SmcFvgZone[] = [];
  if (settings.showFvg && n >= 3) {
    const minRatio = Math.max(0, settings.fvgMinAtrRatio ?? 0.25);
    for (let i = 2; i < n; i += 1) {
      const c0 = candles[i - 2];
      const c1 = candles[i - 1];
      const c2 = candles[i];
      const minGap = atrArr[i - 1] * minRatio;

      let dir: 'BULLISH' | 'BEARISH' | null = null;
      let top = 0;
      let bot = 0;

      if (c2.low > c0.high && c2.low - c0.high >= minGap && c1.close >= c1.open) {
        dir = 'BULLISH';
        top = c2.low;
        bot = c0.high;
      } else if (c2.high < c0.low && c0.low - c2.high >= minGap && c1.close <= c1.open) {
        dir = 'BEARISH';
        top = c0.low;
        bot = c2.high;
      }

      if (!dir) continue;
      let mitigated = false;
      let mitigatedTimeSec: number | null = null;
      const midpoint = (top + bot) * 0.5;
      for (let j = i + 1; j < n; j += 1) {
        const fc = candles[j];
        // Consequent Encroachment (50% fill) or full touch mitigates the FVG cleanly
        const filled = dir === 'BULLISH' ? fc.low <= midpoint : fc.high >= midpoint;
        if (filled) {
          mitigated = true;
          mitigatedTimeSec = Math.floor(fc.openTimeMs / 1000);
          break;
        }
      }
      if (settings.fvgOnlyUnmitigated && mitigated) continue;
      const startSec = Math.floor(c1.openTimeMs / 1000);
      fvgs.push({
        id: `fvg-${dir}-${startSec}`,
        direction: dir,
        topPrice: top,
        bottomPrice: bot,
        startTimeSec: startSec,
        endTimeSec: mitigated && mitigatedTimeSec !== null ? mitigatedTimeSec : lastSec,
        mitigated,
        mitigatedTimeSec,
      });
    }
  }

  // 4. Detect Equal Highs (EQH / Buy-Side Liquidity) & Equal Lows (EQL / Sell-Side Liquidity)
  const liquidityLevels: SmcLiquidityLevel[] = [];
  if (settings.showEqualHighsLows) {
    for (let i = 1; i < allSwingHighs.length; i += 1) {
      const prev = allSwingHighs[i - 1];
      const cur = allSwingHighs[i];
      const tol = Math.max(atrArr[cur.index] * 0.18, cur.price * 0.0008);
      if (Math.abs(cur.price - prev.price) <= tol) {
        const avgPrice = Math.max(prev.price, cur.price);
        let swept = false;
        for (let j = cur.index + 1; j < n; j += 1) {
          if (candles[j].high > avgPrice + tol * 0.25) {
            swept = true;
            break;
          }
        }
        liquidityLevels.push({
          id: `eqh-${prev.timeSec}-${cur.timeSec}`,
          kind: 'EQH',
          price: avgPrice,
          startTimeSec: prev.timeSec,
          endTimeSec: cur.timeSec,
          swept,
        });
      }
    }
    for (let i = 1; i < allSwingLows.length; i += 1) {
      const prev = allSwingLows[i - 1];
      const cur = allSwingLows[i];
      const tol = Math.max(atrArr[cur.index] * 0.18, cur.price * 0.0008);
      if (Math.abs(cur.price - prev.price) <= tol) {
        const avgPrice = Math.min(prev.price, cur.price);
        let swept = false;
        for (let j = cur.index + 1; j < n; j += 1) {
          if (candles[j].low < avgPrice - tol * 0.25) {
            swept = true;
            break;
          }
        }
        liquidityLevels.push({
          id: `eql-${prev.timeSec}-${cur.timeSec}`,
          kind: 'EQL',
          price: avgPrice,
          startTimeSec: prev.timeSec,
          endTimeSec: cur.timeSec,
          swept,
        });
      }
    }
  }

  return {
    trend,
    structures: settings.showStructure ? structures.slice(-24) : [],
    fvgs: fvgs.slice(-maxZones),
    orderBlocks: orderBlocks.slice(-maxZones),
    liquidityLevels: liquidityLevels.slice(-maxZones),
  };
}
