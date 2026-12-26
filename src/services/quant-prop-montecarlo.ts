/**
 * Quant 2.0 Prop Firm Challenge Evaluator & 2,000-Run Monte Carlo Stress-Test Engine.
 *
 * Replays real backtested strategy trades against real Prop Firm evaluation rules
 * (FTMO, The5ers, FundingPips, FundedNext, Alpha Capital, Topstep, Apex) with full
 * Phase 1 + Phase 2 verification for 2-Step plans, compounded equity returns,
 * 2,000 bootstrap-with-replacement Monte Carlo simulations (including funded-stage
 * payout survival), and 0.25x..2x position size risk sweeps.
 */

import type { PythonBacktestTrade } from '../types/market';

export interface PropFirmChallengeRule {
  id: string;
  firm: string;
  badgeColor: string;
  planName: string;
  accountSizeUsd: number;
  feeLabel: string;
  feeUsd: number;
  stepsLabel: '1-Step' | '2-Step';
  profitTargetPct: number;
  /** Phase 2 verification target % for 2-Step evaluations (defaults to 5% when omitted). */
  phase2ProfitTargetPct?: number;
  dailyLossLimitPct: number;
  maxDrawdownPct: number;
  trailingDrawdown: boolean;
  minTradingDays: number;
  maxDays: number;
  profitSplitPct: number;
}

export function getPhase2ProfitTargetPct(rule: PropFirmChallengeRule): number {
  if (rule.stepsLabel !== '2-Step') return 0;
  return typeof rule.phase2ProfitTargetPct === 'number' &&
    Number.isFinite(rule.phase2ProfitTargetPct) &&
    rule.phase2ProfitTargetPct > 0
    ? rule.phase2ProfitTargetPct
    : 5;
}

export const PROP_FIRM_CHALLENGES: PropFirmChallengeRule[] = [
  {
    id: 'ftmo-100k-2step',
    firm: 'FTMO',
    badgeColor: '#38BDF8',
    planName: '$100K · Normal Challenge · 2-Step',
    accountSizeUsd: 100_000,
    feeLabel: '€540',
    feeUsd: 580,
    stepsLabel: '2-Step',
    profitTargetPct: 10,
    phase2ProfitTargetPct: 5,
    dailyLossLimitPct: 5,
    maxDrawdownPct: 10,
    trailingDrawdown: false,
    minTradingDays: 4,
    maxDays: 180,
    profitSplitPct: 80,
  },
  {
    id: 'ftmo-200k-1step',
    firm: 'FTMO',
    badgeColor: '#38BDF8',
    planName: '$200K · 1-Step Challenge',
    accountSizeUsd: 200_000,
    feeLabel: '€1,080',
    feeUsd: 1160,
    stepsLabel: '1-Step',
    profitTargetPct: 10,
    dailyLossLimitPct: 5,
    maxDrawdownPct: 10,
    trailingDrawdown: false,
    minTradingDays: 4,
    maxDays: 180,
    profitSplitPct: 80,
  },
  {
    id: 'the5ers-100k',
    firm: 'The5ers',
    badgeColor: '#F59E0B',
    planName: '$100K · High Stakes · 2-Step',
    accountSizeUsd: 100_000,
    feeLabel: '$495',
    feeUsd: 495,
    stepsLabel: '2-Step',
    profitTargetPct: 8,
    phase2ProfitTargetPct: 5,
    dailyLossLimitPct: 5,
    maxDrawdownPct: 10,
    trailingDrawdown: false,
    minTradingDays: 3,
    maxDays: 180,
    profitSplitPct: 80,
  },
  {
    id: 'fundingpips-100k',
    firm: 'FundingPips',
    badgeColor: '#8B5CF6',
    planName: '$100K · 2-Step Evaluation',
    accountSizeUsd: 100_000,
    feeLabel: '$399',
    feeUsd: 399,
    stepsLabel: '2-Step',
    profitTargetPct: 8,
    phase2ProfitTargetPct: 5,
    dailyLossLimitPct: 5,
    maxDrawdownPct: 10,
    trailingDrawdown: false,
    minTradingDays: 3,
    maxDays: 180,
    profitSplitPct: 80,
  },
  {
    id: 'fundednext-100k',
    firm: 'FundedNext',
    badgeColor: '#10B981',
    planName: '$100K · Stellar 2-Step',
    accountSizeUsd: 100_000,
    feeLabel: '$549',
    feeUsd: 549,
    stepsLabel: '2-Step',
    profitTargetPct: 8,
    phase2ProfitTargetPct: 5,
    dailyLossLimitPct: 5,
    maxDrawdownPct: 10,
    trailingDrawdown: false,
    minTradingDays: 5,
    maxDays: 180,
    profitSplitPct: 85,
  },
  {
    id: 'fundednext-1step',
    firm: 'FundedNext',
    badgeColor: '#10B981',
    planName: '$100K · Stellar 1-Step',
    accountSizeUsd: 100_000,
    feeLabel: '$569',
    feeUsd: 569,
    stepsLabel: '1-Step',
    profitTargetPct: 10,
    dailyLossLimitPct: 3,
    maxDrawdownPct: 6,
    trailingDrawdown: false,
    minTradingDays: 2,
    maxDays: 180,
    profitSplitPct: 90,
  },
  {
    id: 'alpha-100k',
    firm: 'Alpha Capital',
    badgeColor: '#06B6D4',
    planName: '$100K · Alpha Pro · 2-Step',
    accountSizeUsd: 100_000,
    feeLabel: '$497',
    feeUsd: 497,
    stepsLabel: '2-Step',
    profitTargetPct: 8,
    phase2ProfitTargetPct: 5,
    dailyLossLimitPct: 5,
    maxDrawdownPct: 10,
    trailingDrawdown: false,
    minTradingDays: 3,
    maxDays: 180,
    profitSplitPct: 80,
  },
  {
    id: 'topstep-50k',
    firm: 'Topstep',
    badgeColor: '#EC4899',
    planName: '$50K · Trading Combine · 1-Step',
    accountSizeUsd: 50_000,
    feeLabel: '$49/mo',
    feeUsd: 49,
    stepsLabel: '1-Step',
    profitTargetPct: 6,
    dailyLossLimitPct: 2,
    maxDrawdownPct: 4,
    trailingDrawdown: true,
    minTradingDays: 2,
    maxDays: 90,
    profitSplitPct: 90,
  },
  {
    id: 'apex-50k',
    firm: 'Apex Trader',
    badgeColor: '#F97316',
    planName: '$50K · Full Evaluation · 1-Step',
    accountSizeUsd: 50_000,
    feeLabel: '$167/mo',
    feeUsd: 167,
    stepsLabel: '1-Step',
    profitTargetPct: 6,
    dailyLossLimitPct: 3,
    maxDrawdownPct: 5,
    trailingDrawdown: true,
    minTradingDays: 7,
    maxDays: 90,
    profitSplitPct: 90,
  },
];

export interface PropFirmEvaluationResult {
  rule: PropFirmChallengeRule;
  status: 'PASS' | 'ALMOST' | 'NO_FIT';
  passedInDays: number | null;
  closestCallRoomPct: number;
  startDatesPassed: number;
  startDatesTotal: number;
  finalReturnPct: number;
  maxDrawdownObservedPct: number;
  worstDayLossPct: number;
  failReason: string | null;
  equityPctSeries: number[];
  drawdownPctSeries: number[];
}

export interface PropFirmSuiteSummary {
  totalChallenges: number;
  passedCount: number;
  almostCount: number;
  noFitCount: number;
  passedFirmsCount: number;
  totalFirmsCount: number;
  results: PropFirmEvaluationResult[];
}

export interface MonteCarloSamplePath {
  passed: boolean;
  points: number[]; // Equity % change from 0 (e.g., -10 .. +12)
}

export interface PositionSizeSweepPoint {
  multiplier: number;
  label: string;
  passRatePct: number;
  expectedValueUsd: number;
}

export interface MonteCarloStressResult {
  rule: PropFirmChallengeRule;
  iterations: number;
  passRatePct: number;
  ci95LowPct: number;
  ci95HighPct: number;
  verdict: 'Robust' | 'Moderate' | 'Fragile';
  medianDaysToPass: number | null;
  avgAttemptsToPass: number;
  estFeeToFundedUsd: number;
  expectedValueUsd: number;
  payoutOddsPct: number;
  samplePaths: MonteCarloSamplePath[];
  medianPath: number[];
  positionSizeSweep: PositionSizeSweepPoint[];
  optimalMultiplier: number;
  failureBreakdown: {
    maxDrawdownPct: number;
    dailyLossPct: number;
    tooSlowPct: number;
  };
}

interface SimOutcome {
  passed: boolean;
  failType: 'max_dd' | 'daily_loss' | 'too_slow' | null;
  daysToPass: number | null;
  closestCallRoomPct: number;
  finalReturnPct: number;
  maxDdPct: number;
  worstDailyLossPct: number;
  equityPctSeries: number[];
  drawdownPctSeries: number[];
}

function simulateTradeSequence(
  trades: readonly PythonBacktestTrade[],
  rule: PropFirmChallengeRule,
  sizeMultiplier = 1,
  captureSeries = false,
): SimOutcome {
  if (trades.length === 0) {
    return {
      passed: false,
      failType: 'too_slow',
      daysToPass: null,
      closestCallRoomPct: 100,
      finalReturnPct: 0,
      maxDdPct: 0,
      worstDailyLossPct: 0,
      equityPctSeries: [0],
      drawdownPctSeries: [0],
    };
  }

  const isTwoStep = rule.stepsLabel === '2-Step';
  const phase2TargetPct = getPhase2ProfitTargetPct(rule);
  let phase: 1 | 2 = 1;
  let phaseTargetPct = rule.profitTargetPct;

  let eqMult = 1;
  let peakMult = 1;
  let dayStartMult = 1;
  let cumulativeReturnPct = 0;
  let maxDdPct = 0;
  let worstDailyLossPct = 0;
  let currentDayKey = -1;
  let phaseTradingDays = 0;
  let phaseFirstDaySec = trades[0].entryTimeSec || trades[0].exitTimeSec || 0;
  let completedPhaseDays = 0;

  const equitySeries: number[] = captureSeries ? [0] : [];
  const ddSeries: number[] = captureSeries ? [0] : [];

  for (let i = 0; i < trades.length; i += 1) {
    const t = trades[i];
    const ts = t.exitTimeSec || t.entryTimeSec || phaseFirstDaySec + i * 3600;
    if (phaseTradingDays === 0 && phase === 2) {
      phaseFirstDaySec = t.entryTimeSec || ts;
    }
    const dayKey = Math.floor(ts / 86_400);
    if (dayKey !== currentDayKey) {
      currentDayKey = dayKey;
      dayStartMult = eqMult;
      phaseTradingDays += 1;
    }

    const tradeRetPct = Number.isFinite(t.pnlPct) ? t.pnlPct * sizeMultiplier : 0;
    eqMult = Math.max(0.01, eqMult * (1 + tradeRetPct / 100));
    const equityPct = (eqMult - 1) * 100;

    if (eqMult > peakMult) peakMult = eqMult;
    const ddFromPeak = Math.max(0, ((peakMult - eqMult) / peakMult) * 100);
    const ddFromStart = Math.max(0, (1 - eqMult) * 100);
    const activeDd = rule.trailingDrawdown ? ddFromPeak : ddFromStart;
    if (activeDd > maxDdPct) maxDdPct = activeDd;

    const dailyLoss = Math.max(0, ((dayStartMult - eqMult) / Math.max(0.01, dayStartMult)) * 100);
    if (dailyLoss > worstDailyLossPct) worstDailyLossPct = dailyLoss;

    const totalReturnPct = cumulativeReturnPct + equityPct;
    if (captureSeries) {
      equitySeries.push(Number(totalReturnPct.toFixed(2)));
      ddSeries.push(Number((-activeDd).toFixed(2)));
    }

    const elapsedPhaseCalendarDays = Math.max(
      phaseTradingDays,
      Math.round(Math.max(0, ts - phaseFirstDaySec) / 86_400) || phaseTradingDays,
    );
    if (rule.maxDays > 0 && elapsedPhaseCalendarDays > rule.maxDays) {
      const ddRoom = Math.max(0, (1 - maxDdPct / rule.maxDrawdownPct) * 100);
      const dailyRoom = Math.max(0, (1 - worstDailyLossPct / rule.dailyLossLimitPct) * 100);
      return {
        passed: false,
        failType: 'too_slow',
        daysToPass: null,
        closestCallRoomPct: Math.round(Math.min(ddRoom, dailyRoom)),
        finalReturnPct: Number(totalReturnPct.toFixed(2)),
        maxDdPct: Number(maxDdPct.toFixed(2)),
        worstDailyLossPct: Number(worstDailyLossPct.toFixed(2)),
        equityPctSeries: equitySeries,
        drawdownPctSeries: ddSeries,
      };
    }

    if (dailyLoss >= rule.dailyLossLimitPct) {
      return {
        passed: false,
        failType: 'daily_loss',
        daysToPass: null,
        closestCallRoomPct: 0,
        finalReturnPct: Number(totalReturnPct.toFixed(2)),
        maxDdPct: Number(maxDdPct.toFixed(2)),
        worstDailyLossPct: Number(worstDailyLossPct.toFixed(2)),
        equityPctSeries: equitySeries,
        drawdownPctSeries: ddSeries,
      };
    }

    if (activeDd >= rule.maxDrawdownPct) {
      return {
        passed: false,
        failType: 'max_dd',
        daysToPass: null,
        closestCallRoomPct: 0,
        finalReturnPct: Number(totalReturnPct.toFixed(2)),
        maxDdPct: Number(maxDdPct.toFixed(2)),
        worstDailyLossPct: Number(worstDailyLossPct.toFixed(2)),
        equityPctSeries: equitySeries,
        drawdownPctSeries: ddSeries,
      };
    }

    if (equityPct >= phaseTargetPct && phaseTradingDays >= rule.minTradingDays) {
      const phaseDays = Math.max(rule.minTradingDays, elapsedPhaseCalendarDays);
      if (isTwoStep && phase === 1) {
        // Phase 1 passed — reset equity, drawdown, and day counters for Phase 2 Verification
        completedPhaseDays += phaseDays;
        cumulativeReturnPct += equityPct;
        phase = 2;
        phaseTargetPct = phase2TargetPct;
        eqMult = 1;
        peakMult = 1;
        dayStartMult = 1;
        currentDayKey = -1;
        phaseTradingDays = 0;
        continue;
      }

      const ddRoom = Math.max(0, (1 - maxDdPct / rule.maxDrawdownPct) * 100);
      const dailyRoom = Math.max(0, (1 - worstDailyLossPct / rule.dailyLossLimitPct) * 100);
      return {
        passed: true,
        failType: null,
        daysToPass: completedPhaseDays + phaseDays,
        closestCallRoomPct: Math.round(Math.min(ddRoom, dailyRoom)),
        finalReturnPct: Number(totalReturnPct.toFixed(2)),
        maxDdPct: Number(maxDdPct.toFixed(2)),
        worstDailyLossPct: Number(worstDailyLossPct.toFixed(2)),
        equityPctSeries: equitySeries,
        drawdownPctSeries: ddSeries,
      };
    }
  }

  const finalCombinedReturn = cumulativeReturnPct + (eqMult - 1) * 100;
  const ddRoom = Math.max(0, (1 - maxDdPct / rule.maxDrawdownPct) * 100);
  const dailyRoom = Math.max(0, (1 - worstDailyLossPct / rule.dailyLossLimitPct) * 100);
  return {
    passed: false,
    failType: 'too_slow',
    daysToPass: null,
    closestCallRoomPct: Math.round(Math.min(ddRoom, dailyRoom)),
    finalReturnPct: Number(finalCombinedReturn.toFixed(2)),
    maxDdPct: Number(maxDdPct.toFixed(2)),
    worstDailyLossPct: Number(worstDailyLossPct.toFixed(2)),
    equityPctSeries: equitySeries,
    drawdownPctSeries: ddSeries,
  };
}

export function evaluatePropFirmChallenges(
  trades: readonly PythonBacktestTrade[],
  rules: readonly PropFirmChallengeRule[] = PROP_FIRM_CHALLENGES,
): PropFirmSuiteSummary {
  const results: PropFirmEvaluationResult[] = [];
  const passedFirms = new Set<string>();
  const allFirms = new Set<string>();

  // Rolling start-date windows (up to 7 evenly spaced start offsets in trade history)
  const startOffsets: number[] = [0];
  if (trades.length >= 12) {
    const step = Math.max(1, Math.floor((trades.length * 0.6) / 6));
    for (let s = step; s <= Math.floor(trades.length * 0.65); s += step) {
      startOffsets.push(s);
    }
  }

  for (const rule of rules) {
    allFirms.add(rule.firm);
    const primary = simulateTradeSequence(trades, rule, 1, true);
    let startPassed = primary.passed ? 1 : 0;
    for (let k = 1; k < startOffsets.length; k += 1) {
      const slice = trades.slice(startOffsets[k]);
      if (slice.length >= 3) {
        const sub = simulateTradeSequence(slice, rule, 1, false);
        if (sub.passed) startPassed += 1;
      }
    }

    let status: PropFirmEvaluationResult['status'] = 'NO_FIT';
    let failReason: string | null = null;
    if (primary.passed) {
      status = 'PASS';
      passedFirms.add(rule.firm);
    } else if (
      primary.failType === 'too_slow' &&
      primary.finalReturnPct >= rule.profitTargetPct * 0.45 &&
      primary.maxDdPct < rule.maxDrawdownPct
    ) {
      status = 'ALMOST';
      failReason = `Reached +${primary.finalReturnPct.toFixed(1)}% / +${rule.profitTargetPct}% target`;
    } else {
      status = 'NO_FIT';
      failReason =
        primary.failType === 'daily_loss'
          ? `Breached ${rule.dailyLossLimitPct}% daily loss (${primary.worstDailyLossPct.toFixed(1)}%)`
          : primary.failType === 'max_dd'
            ? `Breached ${rule.maxDrawdownPct}% max DD (${primary.maxDdPct.toFixed(1)}%)`
            : `Target +${rule.profitTargetPct}% not reached (+${primary.finalReturnPct.toFixed(1)}%)`;
    }

    results.push({
      rule,
      status,
      passedInDays: primary.daysToPass,
      closestCallRoomPct: primary.closestCallRoomPct,
      startDatesPassed: startPassed,
      startDatesTotal: startOffsets.length,
      finalReturnPct: primary.finalReturnPct,
      maxDrawdownObservedPct: primary.maxDdPct,
      worstDayLossPct: primary.worstDailyLossPct,
      failReason,
      equityPctSeries: primary.equityPctSeries,
      drawdownPctSeries: primary.drawdownPctSeries,
    });
  }

  // Sort PASS first, then ALMOST, then NO_FIT
  const order = { PASS: 0, ALMOST: 1, NO_FIT: 2 };
  results.sort((a, b) => {
    if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
    return b.closestCallRoomPct - a.closestCallRoomPct;
  });

  return {
    totalChallenges: results.length,
    passedCount: results.filter((r) => r.status === 'PASS').length,
    almostCount: results.filter((r) => r.status === 'ALMOST').length,
    noFitCount: results.filter((r) => r.status === 'NO_FIT').length,
    passedFirmsCount: passedFirms.size,
    totalFirmsCount: allFirms.size,
    results,
  };
}

/** Fast deterministic PRNG (Mulberry32) so Monte Carlo stress tests are reproducible */
function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function resamplePoints(series: readonly number[], targetLen: number): number[] {
  if (series.length === 0) return Array.from({ length: targetLen }, () => 0);
  if (series.length === 1) return Array.from({ length: targetLen }, () => series[0]);
  const out: number[] = [];
  const step = (series.length - 1) / (targetLen - 1);
  for (let i = 0; i < targetLen; i += 1) {
    const idx = Math.min(series.length - 1, Math.round(i * step));
    out.push(series[idx]);
  }
  return out;
}

/**
 * 2,000-Run Bootstrap-With-Replacement Monte Carlo Stress-Test + Position Size Multiplier Optimizer.
 * Simulates compounded equity, full Phase 1 + Phase 2 verification on 2-Step plans,
 * and an empirical funded-stage first payout cycle.
 */
export function runMonteCarloStressTest(
  trades: readonly PythonBacktestTrade[],
  rule: PropFirmChallengeRule,
  options?: { iterations?: number; seed?: number },
): MonteCarloStressResult {
  const iterations = Math.max(100, Math.min(5000, options?.iterations ?? 2000));
  const rng = createSeededRng(options?.seed ?? 20261225);

  // Pre-extract compact trade return array + accurate fractional day pacing for 2,000 runs
  const n = trades.length;
  const returnsPct = trades.map((t) => (Number.isFinite(t.pnlPct) ? t.pnlPct : 0));
  const rawSpanDays =
    n >= 2
      ? Math.max(0, ((trades[n - 1].exitTimeSec || 0) - (trades[0].entryTimeSec || 0)) / 86_400)
      : 0;
  // Estimate realistic calendar days per trade without distorting swing or short-span strategies
  const totalSpanDays = rawSpanDays >= 1 ? rawSpanDays : Math.max(rule.minTradingDays, n * 0.5);
  const daysPerTrade = totalSpanDays / Math.max(1, n);
  const isTwoStep = rule.stepsLabel === '2-Step';
  const phase2TargetPct = getPhase2ProfitTargetPct(rule);
  // First funded payout target (capped conservatively at 5% or the rule's profit target)
  const fundedPayoutTargetPct = Math.min(5, rule.profitTargetPct);
  const fanHorizon = Math.max(1, isTwoStep ? Math.round(n * 1.5) : n);

  const simulateBootstrapPhase = (
    targetPct: number,
    mult: number,
    pts: number[] | null,
    baseOffsetPct: number,
  ): {
    outcome: 'pass' | 'max_dd' | 'daily_loss' | 'too_slow';
    elapsedDays: number;
    terminalPct: number;
  } => {
    if (n === 0) {
      return { outcome: 'too_slow', elapsedDays: 0, terminalPct: 0 };
    }
    let eqMult = 1;
    let peakMult = 1;
    let dayStartMult = 1;
    let dayClock = 0;
    let currentDayIndex = 0;
    let activeTradingDays = 1;

    for (let i = 0; i < n; i += 1) {
      if (i > 0) {
        dayClock += daysPerTrade;
        const nextDayIndex = Math.floor(dayClock);
        if (nextDayIndex > currentDayIndex) {
          currentDayIndex = nextDayIndex;
          activeTradingDays += 1;
          dayStartMult = eqMult;
        }
      }
      const elapsedDays = currentDayIndex + 1;
      if (rule.maxDays > 0 && elapsedDays > rule.maxDays) {
        return { outcome: 'too_slow', elapsedDays, terminalPct: (eqMult - 1) * 100 };
      }

      // i.i.d. bootstrap draw with replacement + compounded return
      const r = returnsPct[Math.floor(rng() * n)];
      eqMult = Math.max(0.01, eqMult * (1 + (r * mult) / 100));
      const eqPct = (eqMult - 1) * 100;
      if (eqMult > peakMult) peakMult = eqMult;
      const dd = rule.trailingDrawdown
        ? Math.max(0, ((peakMult - eqMult) / peakMult) * 100)
        : Math.max(0, (1 - eqMult) * 100);
      const dailyLoss = Math.max(0, ((dayStartMult - eqMult) / Math.max(0.01, dayStartMult)) * 100);

      if (pts) pts.push(Number((baseOffsetPct + eqPct).toFixed(2)));

      if (dailyLoss >= rule.dailyLossLimitPct) {
        return { outcome: 'daily_loss', elapsedDays, terminalPct: eqPct };
      }
      if (dd >= rule.maxDrawdownPct) {
        return { outcome: 'max_dd', elapsedDays, terminalPct: eqPct };
      }
      if (eqPct >= targetPct && activeTradingDays >= rule.minTradingDays) {
        return {
          outcome: 'pass',
          elapsedDays: Math.max(rule.minTradingDays, elapsedDays),
          terminalPct: eqPct,
        };
      }
    }

    return { outcome: 'too_slow', elapsedDays: currentDayIndex + 1, terminalPct: (eqMult - 1) * 100 };
  };

  const runBatch = (
    mult: number,
    runs: number,
    collectFan: boolean,
  ): {
    passCount: number;
    payoutCount: number;
    maxDdFails: number;
    dailyLossFails: number;
    tooSlowFails: number;
    passDays: number[];
    samplePaths: MonteCarloSamplePath[];
  } => {
    let passCount = 0;
    let payoutCount = 0;
    let maxDdFails = 0;
    let dailyLossFails = 0;
    let tooSlowFails = 0;
    const passDays: number[] = [];
    const samplePaths: MonteCarloSamplePath[] = [];
    const fanEvery = Math.max(1, Math.floor(runs / 40));

    for (let iter = 0; iter < runs; iter += 1) {
      const capture = collectFan && samplePaths.length < 40 && iter % fanEvery === 0;
      const pts: number[] | null = capture ? [0] : null;

      // Phase 1 Evaluation
      const p1 = simulateBootstrapPhase(rule.profitTargetPct, mult, pts, 0);
      let outcome = p1.outcome;
      let totalDays = p1.elapsedDays;

      // Phase 2 Verification for 2-Step plans (resets equity/DD/day clock)
      if (outcome === 'pass' && isTwoStep) {
        const p2 = simulateBootstrapPhase(phase2TargetPct, mult, pts, p1.terminalPct);
        outcome = p2.outcome;
        totalDays += p2.elapsedDays;
      }

      if (outcome === 'pass') {
        passCount += 1;
        passDays.push(totalDays);
        // Simulate empirical funded-account first payout cycle (same risk limits, reset equity)
        const funded = simulateBootstrapPhase(fundedPayoutTargetPct, mult, null, 0);
        if (funded.outcome === 'pass') {
          payoutCount += 1;
        }
      } else if (outcome === 'max_dd') {
        maxDdFails += 1;
      } else if (outcome === 'daily_loss') {
        dailyLossFails += 1;
      } else {
        tooSlowFails += 1;
      }

      if (pts) {
        // Hold terminal equity to common horizon so early blowups/passes align accurately in the fan chart
        const terminal = pts[pts.length - 1] ?? 0;
        while (pts.length <= fanHorizon) {
          pts.push(terminal);
        }
        samplePaths.push({
          passed: outcome === 'pass',
          points: resamplePoints(pts, 28),
        });
      }
    }

    return { passCount, payoutCount, maxDdFails, dailyLossFails, tooSlowFails, passDays, samplePaths };
  };

  const mainBatch = runBatch(1, iterations, true);
  const p = mainBatch.passCount / iterations;
  const pPayout = mainBatch.payoutCount / iterations;
  const passRatePct = Math.round(p * 100);
  // 95% normal confidence interval
  const se = Math.sqrt((p * (1 - p)) / iterations);
  const ci95LowPct = Math.max(0, Math.round((p - 1.96 * se) * 100));
  const ci95HighPct = Math.min(100, Math.round((p + 1.96 * se) * 100));

  const verdict: MonteCarloStressResult['verdict'] =
    passRatePct >= 65 ? 'Robust' : passRatePct >= 35 ? 'Moderate' : 'Fragile';

  mainBatch.passDays.sort((a, b) => a - b);
  const medianDaysToPass =
    mainBatch.passDays.length > 0
      ? mainBatch.passDays[Math.floor(mainBatch.passDays.length / 2)]
      : null;

  const avgAttemptsToPass = p > 0.005 ? Number((1 / p).toFixed(1)) : 0;
  const estFeeToFundedUsd =
    avgAttemptsToPass > 0 ? Math.round(avgAttemptsToPass * rule.feeUsd) : rule.feeUsd;
  // Empirical funded payout odds from simulated funded-stage survival (always <= passRatePct)
  const payoutOddsPct = Math.min(passRatePct, Math.round(pPayout * 100));
  const estFirstPayoutUsd =
    rule.accountSizeUsd * (fundedPayoutTargetPct / 100) * (rule.profitSplitPct / 100);
  // Per-attempt mathematical Expected Value = P(payout) * EstFirstPayout - ChallengeFee
  const expectedValueUsd = Math.round(pPayout * estFirstPayoutUsd - rule.feeUsd);

  // Median path across the 40 horizon-aligned trajectories
  const medianPath: number[] = [];
  if (mainBatch.samplePaths.length > 0) {
    const len = mainBatch.samplePaths[0].points.length;
    for (let i = 0; i < len; i += 1) {
      const col = mainBatch.samplePaths.map((sp) => sp.points[i]).sort((a, b) => a - b);
      medianPath.push(col[Math.floor(col.length / 2)]);
    }
  }

  // Position size sweep across 0.25x .. 2x (400 fast simulations per bucket)
  const multipliers = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const positionSizeSweep: PositionSizeSweepPoint[] = multipliers.map((mult) => {
    const res = mult === 1 ? mainBatch : runBatch(mult, 400, false);
    const total = mult === 1 ? iterations : 400;
    const rate = res.passCount / total;
    const payoutRate = res.payoutCount / total;
    const ev = Math.round(payoutRate * estFirstPayoutUsd - rule.feeUsd);
    return {
      multiplier: mult,
      label: `${mult}x`,
      passRatePct: Math.round(rate * 100),
      expectedValueUsd: ev,
    };
  });

  let bestSweep = positionSizeSweep[3];
  for (const pt of positionSizeSweep) {
    if (pt.passRatePct > bestSweep.passRatePct || (pt.passRatePct === bestSweep.passRatePct && pt.expectedValueUsd > bestSweep.expectedValueUsd)) {
      bestSweep = pt;
    }
  }

  const totalFails = Math.max(1, mainBatch.maxDdFails + mainBatch.dailyLossFails + mainBatch.tooSlowFails);
  const failureBreakdown = {
    maxDrawdownPct: Math.round((mainBatch.maxDdFails / totalFails) * 100),
    dailyLossPct: Math.round((mainBatch.dailyLossFails / totalFails) * 100),
    tooSlowPct: Math.round((mainBatch.tooSlowFails / totalFails) * 100),
  };

  return {
    rule,
    iterations,
    passRatePct,
    ci95LowPct,
    ci95HighPct,
    verdict,
    medianDaysToPass,
    avgAttemptsToPass,
    estFeeToFundedUsd,
    expectedValueUsd,
    payoutOddsPct,
    samplePaths: mainBatch.samplePaths,
    medianPath,
    positionSizeSweep,
    optimalMultiplier: bestSweep.multiplier,
    failureBreakdown,
  };
}
