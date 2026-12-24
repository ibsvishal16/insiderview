import type { OptionChainSnapshot, OptionContractQuote } from '../../types/market';

export type StrategyTemplateId =
  | 'SHORT_STRANGLE'
  | 'SHORT_STRADDLE'
  | 'IRON_CONDOR'
  | 'IRON_FLY'
  | 'BULL_PUT_SPREAD'
  | 'BEAR_CALL_SPREAD'
  | 'BULL_CALL_DEBIT'
  | 'BEAR_PUT_DEBIT'
  | 'CUSTOM';

export interface StrategyLeg {
  id: string;
  action: 'BUY' | 'SELL';
  side: 'CALL' | 'PUT';
  strike: number;
  lots: number;
  premium: number;
  iv: number;
  enabled: boolean;
}

export interface PayoffSamplePoint {
  spot: number;
  expiryPnl: number;
  targetPnl: number;
}

export interface PayoffSummaryMetrics {
  points: PayoffSamplePoint[];
  minSpot: number;
  maxSpot: number;
  maxProfit: number | null; // null = Unlimited
  maxLoss: number | null; // null = Unlimited (magnitude positive when bounded? Wait: stored as signed negative P&L, e.g. -12500)
  netPremiumTotal: number; // +ve = Net Credit received, -ve = Net Debit paid
  breakevens: number[];
  popPct: number;
  netDelta: number;
  netThetaPerDay: number;
  netGamma: number;
  netVega: number;
  riskRewardRatio: string;
}

/** Standard Normal CDF approximation (Abramowitz & Stegun 7.1.26). */
export function normCdf(x: number): number {
  if (!Number.isFinite(x)) return x > 0 ? 1 : 0;
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;
  const t = 1.0 / (1.0 + 0.3275911 * absX);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const erf = 1.0 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-absX * absX);
  return 0.5 * (1.0 + sign * erf);
}

function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/** Black-Scholes European Option Price + Greeks (r = 6% annualized risk-free rate). */
export function bsPriceAndGreeks(
  spot: number,
  strike: number,
  tYears: number,
  ivPct: number,
  side: 'CALL' | 'PUT',
  r = 0.06,
): {
  price: number;
  delta: number;
  gamma: number;
  thetaPerDay: number;
  vega: number;
} {
  if (spot <= 0 || strike <= 0) {
    return { price: 0, delta: 0, gamma: 0, thetaPerDay: 0, vega: 0 };
  }
  const sigma = Math.max(0.02, (Number.isFinite(ivPct) && ivPct > 0 ? ivPct : 20) / 100);
  if (tYears <= 1e-6) {
    const intrinsic = side === 'CALL' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
    const delta =
      side === 'CALL' ? (spot > strike ? 1 : 0) : spot < strike ? -1 : 0;
    return { price: intrinsic, delta, gamma: 0, thetaPerDay: 0, vega: 0 };
  }

  const sqrtT = Math.sqrt(tYears);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * tYears) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const disc = Math.exp(-r * tYears);

  const nd1 = normCdf(d1);
  const nd2 = normCdf(d2);
  const pdf1 = normPdf(d1);

  const price =
    side === 'CALL'
      ? Math.max(0, spot * nd1 - strike * disc * nd2)
      : Math.max(0, strike * disc * normCdf(-d2) - spot * normCdf(-d1));

  const delta = side === 'CALL' ? nd1 : nd1 - 1;
  const gamma = pdf1 / (spot * sigma * sqrtT);
  const thetaAnnual =
    side === 'CALL'
      ? -(spot * pdf1 * sigma) / (2 * sqrtT) - r * strike * disc * nd2
      : -(spot * pdf1 * sigma) / (2 * sqrtT) + r * strike * disc * normCdf(-d2);
  const vega = (spot * pdf1 * sqrtT) / 100; // per 1% IV change

  return {
    price,
    delta,
    gamma,
    thetaPerDay: thetaAnnual / 365,
    vega,
  };
}

function legExpiryPnlPerUnit(leg: StrategyLeg, terminalSpot: number): number {
  const intrinsic =
    leg.side === 'CALL'
      ? Math.max(0, terminalSpot - leg.strike)
      : Math.max(0, leg.strike - terminalSpot);
  return leg.action === 'BUY' ? intrinsic - leg.premium : leg.premium - intrinsic;
}

/** Build default Option Seller / Spread template legs from live chain strikes. */
export function buildStrategyTemplateLegs(
  template: StrategyTemplateId,
  chain: OptionChainSnapshot | null,
): StrategyLeg[] {
  if (!chain || !Array.isArray(chain.strikes) || chain.strikes.length === 0) {
    return [];
  }
  const sorted = [...chain.strikes].sort((a, b) => a.strike - b.strike);
  const spot = chain.spotPrice > 0 ? chain.spotPrice : sorted[Math.floor(sorted.length / 2)].strike;

  let atmIdx = 0;
  let minDiff = Infinity;
  sorted.forEach((row, idx) => {
    const diff = Math.abs(row.strike - spot);
    if (diff < minDiff) {
      minDiff = diff;
      atmIdx = idx;
    }
  });

  const otmStep = Math.max(1, Math.min(4, Math.round(sorted.length * 0.08)));
  const wingStep = Math.max(1, Math.min(4, Math.round(sorted.length * 0.08)));

  const clampIdx = (idx: number) => Math.max(0, Math.min(sorted.length - 1, idx));
  const pickQuote = (idx: number, side: 'CALL' | 'PUT'): { strike: number; q: OptionContractQuote | null } => {
    const row = sorted[clampIdx(idx)];
    const q = (side === 'CALL' ? row.call : row.put) ?? null;
    return { strike: row.strike, q };
  };

  const makeLeg = (
    idx: number,
    action: 'BUY' | 'SELL',
    side: 'CALL' | 'PUT',
    tag: string,
  ): StrategyLeg => {
    const { strike, q } = pickQuote(idx, side);
    const ltp = q && q.ltp > 0 ? q.ltp : q && q.ask > 0 ? q.ask : 10;
    const isNse = chain.provider === 'NSE' || chain.provider === 'FYERS' || chain.quoteCurrency === 'INR';
    const iv = q && q.iv > 0 ? q.iv : isNse ? 16 : 50;
    return {
      id: `leg-${tag}-${strike}-${side}`,
      action,
      side,
      strike,
      lots: 1,
      premium: Number(ltp.toFixed(2)),
      iv: Number(iv.toFixed(2)),
      enabled: true,
    };
  };

  switch (template) {
    case 'SHORT_STRADDLE':
      return [
        makeLeg(atmIdx, 'SELL', 'CALL', '1'),
        makeLeg(atmIdx, 'SELL', 'PUT', '2'),
      ];
    case 'SHORT_STRANGLE':
      return [
        makeLeg(atmIdx + otmStep, 'SELL', 'CALL', '1'),
        makeLeg(atmIdx - otmStep, 'SELL', 'PUT', '2'),
      ];
    case 'IRON_CONDOR':
      return [
        makeLeg(atmIdx - otmStep - wingStep, 'BUY', 'PUT', '1'),
        makeLeg(atmIdx - otmStep, 'SELL', 'PUT', '2'),
        makeLeg(atmIdx + otmStep, 'SELL', 'CALL', '3'),
        makeLeg(atmIdx + otmStep + wingStep, 'BUY', 'CALL', '4'),
      ];
    case 'IRON_FLY':
      return [
        makeLeg(atmIdx - wingStep, 'BUY', 'PUT', '1'),
        makeLeg(atmIdx, 'SELL', 'PUT', '2'),
        makeLeg(atmIdx, 'SELL', 'CALL', '3'),
        makeLeg(atmIdx + wingStep, 'BUY', 'CALL', '4'),
      ];
    case 'BULL_PUT_SPREAD':
      return [
        makeLeg(atmIdx - Math.max(0, Math.floor(otmStep / 2)), 'SELL', 'PUT', '1'),
        makeLeg(atmIdx - Math.max(0, Math.floor(otmStep / 2)) - wingStep, 'BUY', 'PUT', '2'),
      ];
    case 'BEAR_CALL_SPREAD':
      return [
        makeLeg(atmIdx + Math.max(0, Math.floor(otmStep / 2)), 'SELL', 'CALL', '1'),
        makeLeg(atmIdx + Math.max(0, Math.floor(otmStep / 2)) + wingStep, 'BUY', 'CALL', '2'),
      ];
    case 'BULL_CALL_DEBIT':
      return [
        makeLeg(atmIdx, 'BUY', 'CALL', '1'),
        makeLeg(atmIdx + wingStep, 'SELL', 'CALL', '2'),
      ];
    case 'BEAR_PUT_DEBIT':
      return [
        makeLeg(atmIdx, 'BUY', 'PUT', '1'),
        makeLeg(atmIdx - wingStep, 'SELL', 'PUT', '2'),
      ];
    case 'CUSTOM':
    default:
      return [];
  }
}

/** Analyze multi-leg strategy payoff curve, analytical breakevens, Black-Scholes T+N curve, exact POP%, & Net Greeks. */
export function analyzeStrategyPayoff(
  legs: StrategyLeg[],
  spotPrice: number,
  lotSize: number,
  dteDays: number,
  daysForward = 0,
  fallbackIvPct = 20,
  riskFreeRate = 0.065,
): PayoffSummaryMetrics {
  const activeLegs = legs.filter(
    (l) =>
      l.enabled &&
      Number.isFinite(l.lots) &&
      l.lots > 0 &&
      Number.isFinite(l.strike) &&
      l.strike > 0 &&
      Number.isFinite(l.premium),
  );
  const safeSpot = Number.isFinite(spotPrice) && spotPrice > 0 ? spotPrice : activeLegs[0]?.strike || 100;
  const mult = Number.isFinite(lotSize) && lotSize > 0 ? lotSize : 1;

  if (activeLegs.length === 0) {
    return {
      points: [],
      minSpot: safeSpot * 0.9,
      maxSpot: safeSpot * 1.1,
      maxProfit: 0,
      maxLoss: 0,
      netPremiumTotal: 0,
      breakevens: [],
      popPct: 0,
      netDelta: 0,
      netThetaPerDay: 0,
      netGamma: 0,
      netVega: 0,
      riskRewardRatio: '--',
    };
  }

  const evalExpiryPnl = (s: number): number => {
    let total = 0;
    for (let i = 0; i < activeLegs.length; i += 1) {
      const leg = activeLegs[i];
      total += legExpiryPnlPerUnit(leg, s) * (leg.lots * mult);
    }
    return total;
  };

  // Exact analytical piecewise-linear vertices: [0, K1, K2, ..., Kn]
  const uniqueStrikes = Array.from(new Set(activeLegs.map((l) => l.strike))).sort((a, b) => a - b);
  const vertices = [0, ...uniqueStrikes];

  let upsideCallUnits = 0;
  let netPremiumTotal = 0;
  for (const leg of activeLegs) {
    const qty = leg.lots * mult;
    const sign = leg.action === 'BUY' ? 1 : -1;
    netPremiumTotal += (leg.action === 'SELL' ? leg.premium : -leg.premium) * qty;
    if (leg.side === 'CALL') upsideCallUnits += sign * qty;
  }

  const vertexPnls = vertices.map((v) => evalExpiryPnl(v));
  const exactMaxVertex = Math.max(...vertexPnls);
  const exactMinVertex = Math.min(...vertexPnls);

  const maxProfit: number | null = upsideCallUnits > 0 ? null : Number(exactMaxVertex.toFixed(2));
  const maxLoss: number | null =
    upsideCallUnits < 0 ? null : Number(Math.min(0, exactMinVertex).toFixed(2));

  // Analytical breakevens across all finite segments [0..Kn] AND right ray [Kn..+∞)
  const priceDec = safeSpot < 1 ? 4 : 2;
  const breakevenSet: number[] = [];
  const pushBe = (val: number) => {
    const rounded = Number(val.toFixed(priceDec));
    if (rounded > 0 && !breakevenSet.some((b) => Math.abs(b - rounded) <= Math.pow(10, -priceDec))) {
      breakevenSet.push(rounded);
    }
  };

  for (let i = 0; i < vertices.length - 1; i += 1) {
    const s0 = vertices[i];
    const s1 = vertices[i + 1];
    const p0 = vertexPnls[i];
    const p1 = vertexPnls[i + 1];
    if (Math.abs(p0) < 1e-9 && s0 > 0) {
      pushBe(s0);
    } else if ((p0 < 0 && p1 > 0) || (p0 > 0 && p1 < 0)) {
      const t = -p0 / (p1 - p0);
      pushBe(s0 + t * (s1 - s0));
    }
  }
  const lastK = vertices[vertices.length - 1];
  const lastPnl = vertexPnls[vertexPnls.length - 1];
  if (Math.abs(lastPnl) < 1e-9 && lastK > 0) {
    pushBe(lastK);
  } else if (upsideCallUnits !== 0 && ((lastPnl < 0 && upsideCallUnits > 0) || (lastPnl > 0 && upsideCallUnits < 0))) {
    const rightBe = lastK - lastPnl / upsideCallUnits;
    if (rightBe > lastK) pushBe(rightBe);
  }
  breakevenSet.sort((a, b) => a - b);

  // Exact Log-Normal POP integration across ALL profitable piecewise-linear segments [0, +∞)
  const ivVals = activeLegs.map((l) => l.iv).filter((v) => Number.isFinite(v) && v > 0);
  const avgIv = ivVals.length > 0 ? ivVals.reduce((a, b) => a + b, 0) / ivVals.length : fallbackIvPct;
  const sigma = Math.max(0.05, avgIv / 100);
  const safeDteDays = Math.max(0, Number.isFinite(dteDays) ? dteDays : 0);
  // Consistent 0DTE time-to-expiry floor (intraday ~4h = 1/6 day) shared across POP, Greeks, and T+0 MTM
  const effectiveDteDays = safeDteDays > 0 ? safeDteDays : 1 / 6;
  const fullT = effectiveDteDays / 365;

  const cdfAtPrice = (targetS: number): number => {
    if (targetS <= 0) return 0;
    const z =
      (Math.log(targetS / safeSpot) - (riskFreeRate - 0.5 * sigma * sigma) * fullT) /
      (sigma * Math.sqrt(fullT));
    return normCdf(z);
  };

  const criticalPts = Array.from(new Set([0, ...uniqueStrikes, ...breakevenSet])).sort((a, b) => a - b);
  let popProb = 0;
  for (let i = 0; i < criticalPts.length - 1; i += 1) {
    const a = criticalPts[i];
    const b = criticalPts[i + 1];
    if (b <= a) continue;
    const midPnl = evalExpiryPnl(0.5 * (a + b));
    if (midPnl > 0) {
      popProb += Math.max(0, cdfAtPrice(b) - cdfAtPrice(a));
    }
  }
  const lastCrit = criticalPts[criticalPts.length - 1];
  const farRightPnl = evalExpiryPnl(lastCrit + Math.max(1, safeSpot * 0.25));
  if (farRightPnl > 0) {
    popProb += Math.max(0, 1 - cdfAtPrice(lastCrit));
  }
  const popPct = Number(Math.max(0, Math.min(99.9, popProb * 100)).toFixed(1));

  // Chart viewport bounds (scales cleanly for high-IV options AND sub-$1 assets without X-axis inversion!)
  const minK = Math.min(safeSpot, ...uniqueStrikes, ...(breakevenSet.length > 0 ? breakevenSet : [safeSpot]));
  const maxK = Math.max(safeSpot, ...uniqueStrikes, ...(breakevenSet.length > 0 ? breakevenSet : [safeSpot]));
  const sigmaSpan = safeSpot * sigma * Math.sqrt(fullT) * 1.4;
  const span = Math.max(safeSpot * 0.08, (maxK - minK) * 0.45, Math.min(safeSpot * 0.45, sigmaSpan));
  const minSpot = Math.max(Math.min(minK * 0.05, safeSpot * 0.05), minK - span);
  const maxSpot = Math.max(minSpot * 1.05, maxK + span);

  const clampedDaysForward = Math.max(0, Math.min(safeDteDays, Number.isFinite(daysForward) ? daysForward : 0));
  const remainingDte =
    safeDteDays === 0 ? (clampedDaysForward === 0 ? effectiveDteDays : 0) : Math.max(0, safeDteDays - clampedDaysForward);
  const tRemYears = remainingDte / 365;
  const steps = 100;

  // Include exact strike vertices inside sampled curve so visual peaks/troughs never clip
  const gridSpots: number[] = [];
  for (let i = 0; i <= steps; i++) {
    gridSpots.push(minSpot + (i / steps) * (maxSpot - minSpot));
  }
  for (const k of uniqueStrikes) {
    if (k > minSpot && k < maxSpot) gridSpots.push(k);
  }
  gridSpots.sort((a, b) => a - b);

  const points: PayoffSamplePoint[] = [];
  for (let i = 0; i < gridSpots.length; i += 1) {
    const s = gridSpots[i];
    if (i > 0 && Math.abs(s - gridSpots[i - 1]) < Math.max(1e-6, (maxSpot - minSpot) * 1e-4)) {
      continue;
    }
    let expiryPnl = 0;
    let targetPnl = 0;

    for (const leg of activeLegs) {
      const qty = leg.lots * mult;
      expiryPnl += legExpiryPnlPerUnit(leg, s) * qty;

      const bs = bsPriceAndGreeks(
        s,
        leg.strike,
        tRemYears,
        leg.iv > 0 ? leg.iv : fallbackIvPct,
        leg.side,
        riskFreeRate,
      );
      const mtmPerUnit = leg.action === 'BUY' ? bs.price - leg.premium : leg.premium - bs.price;
      targetPnl += mtmPerUnit * qty;
    }

    points.push({
      spot: Number(s.toFixed(priceDec)),
      expiryPnl: Number(expiryPnl.toFixed(2)),
      targetPnl: Number(targetPnl.toFixed(2)),
    });
  }

  // Net Portfolio Greeks at Current Spot
  let netDelta = 0;
  let netThetaPerDay = 0;
  let netGamma = 0;
  let netVega = 0;

  for (const leg of activeLegs) {
    const qty = leg.lots * mult;
    const sign = leg.action === 'BUY' ? 1 : -1;
    const g = bsPriceAndGreeks(
      safeSpot,
      leg.strike,
      fullT,
      leg.iv > 0 ? leg.iv : avgIv,
      leg.side,
      riskFreeRate,
    );
    netDelta += sign * g.delta * qty;
    netThetaPerDay += sign * g.thetaPerDay * qty;
    netGamma += sign * g.gamma * qty;
    netVega += sign * g.vega * qty;
  }

  // Correct Risk : Reward formatting -> `1 : (Reward / Risk)` (unit risk vs reward)
  let riskRewardRatio = '--';
  if (maxProfit !== null && maxLoss !== null && maxLoss < 0 && maxProfit > 0) {
    const rewardPerUnitRisk = maxProfit / Math.abs(maxLoss);
    riskRewardRatio = `1 : ${rewardPerUnitRisk.toFixed(2)}`;
  } else if (maxProfit === null || maxLoss === null) {
    riskRewardRatio = 'Unlimited';
  }

  return {
    points,
    minSpot: Number(minSpot.toFixed(priceDec)),
    maxSpot: Number(maxSpot.toFixed(priceDec)),
    maxProfit,
    maxLoss,
    netPremiumTotal: Number(netPremiumTotal.toFixed(2)),
    breakevens: breakevenSet,
    popPct,
    netDelta: Number(netDelta.toFixed(2)),
    netThetaPerDay: Number(netThetaPerDay.toFixed(2)),
    netGamma: Number(netGamma.toFixed(4)),
    netVega: Number(netVega.toFixed(2)),
    riskRewardRatio,
  };
}
