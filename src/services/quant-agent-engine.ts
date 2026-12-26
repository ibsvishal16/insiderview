/**
 * Insiderview Quant 2.0 Engine (Backtest Loop)
 *
 * Autonomous Strategy Generation, Self-Healing Code Repair, Multi-Gate Pass/Fail
 * Backtest Loop Gauntlet, Draggable Unseen Out-of-Sample Holdout Verification,
 * Volatility Squeeze + Orderflow Delta + 8 Institutional Families.
 *
 * Runs 100% locally in milliseconds using `runLocalPythonStrategy` (zero server cost,
 * works in both Free Mode without any API key and Gemini API Seed/Repair Mode).
 */

import {
  runLocalPythonStrategy,
  type LocalPythonCandleInput,
} from '../chart-engine/local-python-strategy-engine';
import type {
  PythonBacktestMetrics,
  PythonBacktestTrade,
  PythonScriptRunResponse,
} from '../types/market';
import { checkClientSecurityGuardrail } from '../utils/aiSecurityGuard';

export type QuantStrategyFamily =
  | 'auto_discover'
  | 'ema_cross'
  | 'supertrend'
  | 'donchian_breakout'
  | 'volatility_squeeze'
  | 'rsi_pullback'
  | 'bollinger_breakout'
  | 'vwap_reversion'
  | 'macd_momentum'
  | 'delta_orderflow'
  | 'custom_script';

export type QuantDirectionBias = 'both' | 'long_only' | 'short_only';
export type QuantSearchDepth = 'fast' | 'standard' | 'deep';
export type QuantRobustnessGrade = 'A+' | 'A' | 'B' | 'C';

export type QuantCriterionMetric =
  | 'profit_factor'
  | 'max_drawdown_pct'
  | 'win_rate_pct'
  | 'sharpe_ratio'
  | 'net_profit_pct'
  | 'min_trades'
  | 'recovery_factor';

export interface QuantCriterionGate {
  id: string;
  metric: QuantCriterionMetric;
  label: string;
  sublabel: string;
  operator: '>=' | '<=';
  threshold: number;
  unit?: string;
}

export const QUANT_AVAILABLE_CRITERIA: Array<{
  metric: QuantCriterionMetric;
  label: string;
  sublabel: string;
  defaultOperator: '>=' | '<=';
  defaultThreshold: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
}> = [
  {
    metric: 'profit_factor',
    label: 'PF',
    sublabel: 'Profit factor',
    defaultOperator: '>=',
    defaultThreshold: 1.5,
    min: 0.8,
    max: 4.0,
    step: 0.1,
  },
  {
    metric: 'max_drawdown_pct',
    label: 'DD',
    sublabel: 'Max drawdown',
    defaultOperator: '<=',
    defaultThreshold: 20,
    min: 2,
    max: 50,
    step: 1,
    unit: '%',
  },
  {
    metric: 'sharpe_ratio',
    label: 'Sharpe',
    sublabel: 'Sharpe ratio',
    defaultOperator: '>=',
    defaultThreshold: 1.0,
    min: 0.1,
    max: 4.0,
    step: 0.1,
  },
  {
    metric: 'win_rate_pct',
    label: 'Win',
    sublabel: 'Win rate',
    defaultOperator: '>=',
    defaultThreshold: 45,
    min: 20,
    max: 85,
    step: 1,
    unit: '%',
  },
  {
    metric: 'net_profit_pct',
    label: 'Return',
    sublabel: 'Net return',
    defaultOperator: '>=',
    defaultThreshold: 5,
    min: 0,
    max: 100,
    step: 1,
    unit: '%',
  },
  {
    metric: 'min_trades',
    label: 'Trades',
    sublabel: 'Closed trades',
    defaultOperator: '>=',
    defaultThreshold: 8,
    min: 3,
    max: 100,
    step: 1,
  },
  {
    metric: 'recovery_factor',
    label: 'Recovery',
    sublabel: 'Recovery factor',
    defaultOperator: '>=',
    defaultThreshold: 1.2,
    min: 0.2,
    max: 8.0,
    step: 0.1,
  },
];

export function formatGateHeadline(gate: QuantCriterionGate): string {
  const op = gate.operator === '>=' ? '≥' : '≤';
  const val = Number.isInteger(gate.threshold) ? String(gate.threshold) : gate.threshold.toFixed(1);
  return `${gate.label} ${op} ${val}${gate.unit || ''}`;
}

export function getDefaultCriteriaGates(goal?: QuantParsedGoal): [QuantCriterionGate, QuantCriterionGate] {
  const ddVal = goal?.targetMaxDrawdownPct ?? 20;
  // If trader explicitly targets Win Rate (e.g. "above 70% winrate") without specifying PF, make Gate 2 Win Rate!
  if (goal && goal.targetWinRatePct !== null && goal.targetProfitFactor === null) {
    return [
      {
        id: 'gate_2',
        metric: 'win_rate_pct',
        label: 'Win',
        sublabel: 'Win rate',
        operator: '>=',
        threshold: goal.targetWinRatePct,
        unit: '%',
      },
      {
        id: 'gate_3',
        metric: 'max_drawdown_pct',
        label: 'DD',
        sublabel: 'Max drawdown',
        operator: '<=',
        threshold: ddVal,
        unit: '%',
      },
    ];
  }
  const pfVal = goal?.targetProfitFactor ?? 1.5;
  return [
    {
      id: 'gate_2',
      metric: 'profit_factor',
      label: 'PF',
      sublabel: 'Profit factor',
      operator: '>=',
      threshold: pfVal,
    },
    {
      id: 'gate_3',
      metric: 'max_drawdown_pct',
      label: 'DD',
      sublabel: 'Max drawdown',
      operator: '<=',
      threshold: ddVal,
      unit: '%',
    },
  ];
}

export interface ChatQuantIntentResult {
  kind: 'backtest_loop' | 'normal_chat';
  goal: QuantParsedGoal;
  targetSummary: string;
  closerTargetPrompt: string;
}

/**
 * Detects when a trader's normal AI Chat prompt asks for a target-driven or multi-iteration
 * strategy search (e.g., "create a strategy above 70% winrate", "PF 1.5+ drawdown under 15%",
 * "find best profitable strategy") — routing it cleanly into the Quant 2.0 Backtest Loop card!
 */
export function detectChatQuantIntent(rawPrompt: string): ChatQuantIntentResult {
  const text = String(rawPrompt || '').trim();
  const goal = parseQuantGoal(text);
  const lower = text.toLowerCase();

  // Do not hijack pure software/how-to guide questions or explicit "code do / python code" requests
  const wantsRawCodeOnly = /\bpython\s*code\b|\bcode\s*do\b|\bwrite\s*script\b|\bindicator\s*code\b/i.test(lower);
  const isHowToGuideQuestion =
    /\bkaise\s+use\b|\bkaise\s+kaam\b|\bhow\s+to\s+use\b|\bhow\s+does\b|\bwhat\s+is\b|\bkya\s+hai\b|\bsamjhao\b|\bexplain\b|\bguide\b/i.test(
      lower,
    );
  const mentionsStrategy =
    /\bstrateg(y|ies)\b|\bbacktest\s*loop\b|\btrading\s*system\b|\bbot\b|\bsetup\b/i.test(lower);
  const hasExplicitMetricTarget =
    goal.targetProfitFactor !== null ||
    goal.targetWinRatePct !== null ||
    goal.targetMaxDrawdownPct !== null;
  const asksForIterativeSearch =
    /\bbacktest\s*loop\b|\bauto[- ]?(build|discover|find|optimize)\b|\bfind\s+(?:the\s+)?best\b|\bprofitable\s+strateg/i.test(
      lower,
    );

  if (!wantsRawCodeOnly && !isHowToGuideQuestion && (asksForIterativeSearch || (mentionsStrategy && hasExplicitMetricTarget))) {
    const parts: string[] = [];
    if (goal.targetWinRatePct !== null) parts.push(`${goal.targetWinRatePct}%+ win rate`);
    if (goal.targetProfitFactor !== null) parts.push(`${goal.targetProfitFactor}+ profit factor`);
    if (goal.targetMaxDrawdownPct !== null) parts.push(`under ${goal.targetMaxDrawdownPct}% drawdown`);
    const targetSummary = parts.length > 0 ? parts.join(', ') : 'strong risk-adjusted out-of-sample performance';
    const closerTargetPrompt =
      goal.targetWinRatePct !== null && goal.targetWinRatePct >= 65
        ? `Create a strategy above ${Math.max(52, goal.targetWinRatePct - 15)}% win rate with PF 1.4+`
        : 'Create a trend strategy with profit factor 1.4+ and drawdown under 15%';
    return {
      kind: 'backtest_loop',
      goal,
      targetSummary,
      closerTargetPrompt,
    };
  }

  return {
    kind: 'normal_chat',
    goal,
    targetSummary: '',
    closerTargetPrompt: '',
  };
}

export interface QuantParsedGoal {
  rawPrompt: string;
  family: QuantStrategyFamily;
  direction: QuantDirectionBias;
  targetProfitFactor: number | null;
  targetWinRatePct: number | null;
  targetMaxDrawdownPct: number | null;
  preferDeltaFilter: boolean;
  preferTrendFilter: boolean;
  preferAtrRisk: boolean;
  preferTrailingStop: boolean;
}

export interface QuantMarketRegime {
  symbol: string;
  timeframe: string;
  barCount: number;
  startTimeMs: number;
  endTimeMs: number;
  trendBias: 'UPTREND' | 'DOWNTREND' | 'RANGING';
  netChangePct: number;
  avgAtrPct: number;
  volatilityLabel: 'LOW' | 'NORMAL' | 'HIGH';
  hasRealOrderflowDelta: boolean;
}

export interface QuantRepairAttempt {
  round: number;
  source: 'local_rule' | 'llm_repair';
  errorBefore: string;
  fixSummary: string;
  succeeded: boolean;
}

export interface QuantSplitEvaluation {
  enabled: boolean;
  unseenPct: number;
  splitIndex: number;
  splitTimeMs: number;
  inSampleBars: number;
  outOfSampleBars: number;
  inSampleMetrics: PythonBacktestMetrics | null;
  outOfSampleMetrics: PythonBacktestMetrics | null;
}

/** Per-attempt telemetry powering the live 4-Pillar Pass-Gate Gauntlet & Score-by-Attempt scatter */
export interface QuantGauntletAttempt {
  attemptNumber: number;
  id: string;
  name: string;
  family: Exclude<QuantStrategyFamily, 'auto_discover'>;
  /** 1=Runs, 2=Gate2(PF/etc), 3=Gate3(DD/etc), 4=NeverSeen(OOS) */
  passedGates: number;
  failedAtGate: 1 | 2 | 3 | 4 | null;
  failTag: string | null;
  passedAll: boolean;
  score0to100: number;
  /** Normalized 0..1 equity path samples (length up to 28) used to shoot lines through the 4 pillars */
  normalizedPath: number[];
}

export interface QuantCandidateResult {
  id: string;
  attemptNumber: number;
  rank: number;
  name: string;
  family: Exclude<QuantStrategyFamily, 'auto_discover'>;
  source: 'ai_seed' | 'custom_seed' | 'quant_sweep';
  paramsSummary: string;
  plainEnglishSummary: string;
  code: string;
  score: number;
  score0to100: number;
  grade: QuantRobustnessGrade;
  passedAllGates: boolean;
  heldUpOutOfSample: boolean;
  failedAtGate: 1 | 2 | 3 | 4 | null;
  failTag: string | null;
  meetsTargets: boolean;
  targetNotes: string[];
  sortinoRatio: number;
  recoveryFactor: number;
  runResult: PythonScriptRunResponse;
  metrics: PythonBacktestMetrics;
  split: QuantSplitEvaluation;
  repairLog: QuantRepairAttempt[];
}

export interface QuantProgressStep {
  id: string;
  status: 'running' | 'done' | 'warn' | 'error';
  label: string;
  detail?: string;
}

export interface QuantProgressSnapshot {
  phase:
    | 'analyzing'
    | 'seeding'
    | 'repairing'
    | 'optimizing'
    | 'validating'
    | 'completed'
    | 'aborted';
  elapsedMs: number;
  testedCount: number;
  totalPlanned: number;
  passedCount: number;
  failedCount: number;
  unseenPct: number;
  gates: [QuantCriterionGate, QuantCriterionGate];
  recentAttempts: QuantGauntletAttempt[];
  latestAttempt: QuantGauntletAttempt | null;
  bestSoFar: QuantCandidateResult | null;
  steps: QuantProgressStep[];
}

export interface QuantAgentRunReport {
  id: string;
  startedAtMs: number;
  completedAtMs: number;
  elapsedMs: number;
  aborted: boolean;
  symbol: string;
  timeframe: string;
  goal: QuantParsedGoal;
  regime: QuantMarketRegime;
  unseenPct: number;
  gates: [QuantCriterionGate, QuantCriterionGate];
  totalTested: number;
  passedCount: number;
  failedCount: number;
  validCandidatesCount: number;
  winner: QuantCandidateResult | null;
  /** Strictly passing strategies first (up to 6), falling back to best-ranked if 0 passed all gates */
  passingStrategies: QuantCandidateResult[];
  leaderboard: QuantCandidateResult[];
  allAttempts: QuantGauntletAttempt[];
  steps: QuantProgressStep[];
  historyWarning: string | null;
  summaryText: string;
}

export type QuantLlmPromptFn = (prompt: string) => Promise<{
  reply: string;
  suggestedCode?: string | null;
  error?: string;
}>;

export interface QuantAgentRunOptions {
  prompt: string;
  candles: readonly LocalPythonCandleInput[];
  symbol: string;
  timeframe: string;
  familyOverride?: QuantStrategyFamily;
  directionOverride?: QuantDirectionBias;
  depth?: QuantSearchDepth;
  /** Percentage of tail bars held out as "Never seen" Out-of-Sample (0..50, default 30) */
  unseenPct?: number;
  /** Two customizable middle gauntlet gates (default PF >= 1.5 and DD <= 20%) */
  criteriaGates?: [QuantCriterionGate, QuantCriterionGate];
  initialCapital?: number;
  feeBps?: number;
  slippageBps?: number;
  customCode?: string;
  useAiSeed?: boolean;
  callLlm?: QuantLlmPromptFn;
  signal?: AbortSignal;
  onProgress?: (snapshot: QuantProgressSnapshot) => void;
}

interface CandidateBlueprint {
  id: string;
  name: string;
  family: Exclude<QuantStrategyFamily, 'auto_discover'>;
  source: 'ai_seed' | 'custom_seed' | 'quant_sweep';
  paramsSummary: string;
  plainEnglishSummary: string;
  code: string;
}

const QUANT_DSL_SYSTEM_GUIDE = `Write ONLY valid Insiderview Python-DSL strategy code inside a \`\`\`python code block.
Allowed variables: open, high, low, close, volume, delta, time.
Allowed TA functions:
- ta.sma(close, period), ta.ema(close, period), ta.rsi(close, period), ta.roc(close, period)
- ta.vwap(high, low, close, volume), ta.atr(high, low, close, period), ta.stdev(close, period)
- upper, mid, lower = ta.bollinger(close, period, mult)
- macd_line, sig_line, hist = ta.macd(close, fast, slow, signal)
- st_line, st_dir = ta.supertrend(high, low, close, period, mult)  # st_dir is 1 (bull) or -1 (bear)
- ta.highest(high, period), ta.lowest(low, period), ta.shift(series, 1)
- ta.crossover(a, b), ta.crossunder(a, b)
Allowed builtins: plot(series, name="...", color="#22D3EE", width=2, overlay=True), signal(...), backtest(long_entry=..., long_exit=..., short_entry=..., short_exit=..., stop_loss_pct=..., take_profit_pct=..., trailing_stop_pct=..., position_size_pct=100).
STRICT RULES:
- NO import statements, NO def functions, NO for/while loops, NO class definitions.
- Use & (and), | (or), ~ (not) for boolean series masks, with parentheses around comparisons like (close > ema_trend) & (rsi < 35).
- Always include at least 1 plot(...) call and exactly 1 backtest(...) call.`;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function roundNum(v: number, digits = 2): number {
  if (!Number.isFinite(v)) return 0;
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

export function extractPythonCodeBlock(text: string): string | null {
  if (!text || typeof text !== 'string') return null;
  const fenced = /```(?:python|py)?\s*\n([\s\S]*?)```/i.exec(text);
  if (fenced && fenced[1]?.trim()) {
    return fenced[1].trim();
  }
  if (/backtest\s*\(|ta\.\w+\s*\(/i.test(text) && text.split('\n').length >= 3) {
    return text.trim();
  }
  return null;
}

export function parseQuantGoal(
  rawPrompt: string,
  familyOverride?: QuantStrategyFamily,
  directionOverride?: QuantDirectionBias,
): QuantParsedGoal {
  const prompt = String(rawPrompt || '').trim();
  const lower = prompt.toLowerCase();

  let family: QuantStrategyFamily = familyOverride || 'auto_discover';
  if (!familyOverride || familyOverride === 'auto_discover') {
    if (/\bsqueeze\b|\bvolatility\s*squeeze\b|\bkeltner\b/i.test(lower))
      family = 'volatility_squeeze';
    else if (/\bsupertrend\b/i.test(lower)) family = 'supertrend';
    else if (/\bdonchian\b|\bchannel\s*breakout\b|\bbreakout\b.*\bhigh/i.test(lower))
      family = 'donchian_breakout';
    else if (/\bbollinger\b|\bbbands\b/i.test(lower)) family = 'bollinger_breakout';
    else if (/\bvwap\b/i.test(lower)) family = 'vwap_reversion';
    else if (/\bmacd\b/i.test(lower)) family = 'macd_momentum';
    else if (/\bdelta\b|\borderflow\b|\bcvd\b|\bvolume\s*imbalance\b/i.test(lower))
      family = 'delta_orderflow';
    else if (/\brsi\b|\bpullback\b|\bmean\s*reversion\b|\boversold\b/i.test(lower))
      family = 'rsi_pullback';
    else if (/\bema\b|\bsma\b|\bmoving\s*average\b|\bcrossover\b/i.test(lower))
      family = 'ema_cross';
    else family = 'auto_discover';
  }

  let direction: QuantDirectionBias = directionOverride || 'both';
  if (!directionOverride) {
    if (/\blong\s*only\b|\bsirf\s*buy\b|\bonly\s*buy\b|\bonly\s*long\b/i.test(lower)) {
      direction = 'long_only';
    } else if (/\bshort\s*only\b|\bsirf\s*sell\b|\bonly\s*sell\b|\bonly\s*short\b/i.test(lower)) {
      direction = 'short_only';
    }
  }

  const pfMatch = /\b(?:pf|profit\s*factor)\b\s*(?:>=|>|above|over|min|:)?\s*(\d+(?:\.\d+)?)\+?/i.exec(lower);
  const wrMatch =
    /\b(?:wr|win\s*rate|winrate|accuracy)\b\s*(?:>=|>|above|over|min|:)?\s*(\d+(?:\.\d+)?)\s*%?|\b(?:above|over|>=|>|at\s*least)\s*(\d+(?:\.\d+)?)\s*%?\s*(?:win\s*rate|winrate|wr|accuracy)\b/i.exec(
      lower,
    );
  const ddMatch =
    /\b(?:dd|drawdown|max\s*dd)\b\s*(?:<=|<|under|below|max|:)?\s*(\d+(?:\.\d+)?)\s*%?|\b(?:under|below|<=|<|max)\s*(\d+(?:\.\d+)?)\s*%?\s*(?:dd|drawdown)\b/i.exec(
      lower,
    );

  const wrRaw = wrMatch ? wrMatch[1] || wrMatch[2] : null;
  const ddRaw = ddMatch ? ddMatch[1] || ddMatch[2] : null;

  return {
    rawPrompt: prompt || 'Auto-discover the strongest risk-adjusted strategy for this chart',
    family,
    direction,
    targetProfitFactor: pfMatch ? clamp(Number(pfMatch[1]), 0.5, 10) : null,
    targetWinRatePct: wrRaw ? clamp(Number(wrRaw), 10, 95) : null,
    targetMaxDrawdownPct: ddRaw ? clamp(Number(ddRaw), 1, 80) : null,
    preferDeltaFilter: /\bdelta\b|\borderflow\b|\bvolume\b|\bfootprint\b|\bimbalance\b/i.test(lower),
    preferTrendFilter: /\btrend\b|\bema\s*200\b|\bfilter\b|\bpullback\b/i.test(lower),
    preferAtrRisk: /\batr\b|\bstop\b|\bsl\b|\brisk\b|\bvolatile\b/i.test(lower),
    preferTrailingStop: /\btrail/i.test(lower),
  };
}

export function analyzeMarketRegime(
  candles: readonly LocalPythonCandleInput[],
  symbol: string,
  timeframe: string,
): QuantMarketRegime {
  const n = candles.length;
  if (n < 2) {
    return {
      symbol,
      timeframe,
      barCount: n,
      startTimeMs: candles[0]?.openTimeMs ?? Date.now(),
      endTimeMs: candles[0]?.openTimeMs ?? Date.now(),
      trendBias: 'RANGING',
      netChangePct: 0,
      avgAtrPct: 0.6,
      volatilityLabel: 'NORMAL',
      hasRealOrderflowDelta: false,
    };
  }
  const firstClose = Math.max(1e-9, candles[0].close);
  const lastClose = candles[n - 1].close;
  const netChangePct = ((lastClose - firstClose) / firstClose) * 100;

  let trPctSum = 0;
  let trCount = 0;
  let realDeltaCount = 0;
  const windowStart = Math.max(1, n - 120);
  for (let i = windowStart; i < n; i += 1) {
    const c = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prev.close),
      Math.abs(c.low - prev.close),
    );
    if (c.close > 0 && Number.isFinite(tr)) {
      trPctSum += (tr / c.close) * 100;
      trCount += 1;
    }
    if (typeof c.buyVolume === 'number' && typeof c.sellVolume === 'number') {
      realDeltaCount += 1;
    }
  }
  const avgAtrPct = trCount > 0 ? trPctSum / trCount : 0.6;
  const trendThreshold = Math.max(1.2, avgAtrPct * 3.5);
  const trendBias: QuantMarketRegime['trendBias'] =
    netChangePct >= trendThreshold
      ? 'UPTREND'
      : netChangePct <= -trendThreshold
        ? 'DOWNTREND'
        : 'RANGING';

  const volatilityLabel: QuantMarketRegime['volatilityLabel'] =
    avgAtrPct < 0.25 ? 'LOW' : avgAtrPct > 1.0 ? 'HIGH' : 'NORMAL';

  return {
    symbol,
    timeframe,
    barCount: n,
    startTimeMs: candles[0].openTimeMs,
    endTimeMs: candles[n - 1].openTimeMs,
    trendBias,
    netChangePct: roundNum(netChangePct, 2),
    avgAtrPct: roundNum(avgAtrPct, 3),
    volatilityLabel,
    hasRealOrderflowDelta: realDeltaCount > Math.floor((n - windowStart) * 0.25),
  };
}

/**
 * Deterministic Self-Healing Code Normalizer for Insiderview Python-DSL.
 */
export function deterministicRepairPythonDsl(rawCode: string): {
  code: string;
  appliedFixes: string[];
} {
  let code = String(rawCode || '').trim();
  const appliedFixes: string[] = [];

  const extracted = extractPythonCodeBlock(code);
  if (extracted && extracted !== code) {
    code = extracted;
    appliedFixes.push('Stripped markdown code fences');
  }

  const withoutImports = code.replace(/^\s*(?:from\s+\S+\s+)?import\s+.*$/gim, '').trim();
  if (withoutImports !== code) {
    code = withoutImports;
    appliedFixes.push('Removed unsupported Python import statements');
  }

  const opsFixed = code
    .replace(/&&/g, '&')
    .replace(/\|\|/g, '|')
    .replace(/\btrue\b/g, 'True')
    .replace(/\bfalse\b/g, 'False');
  if (opsFixed !== code) {
    code = opsFixed;
    appliedFixes.push('Normalized boolean operators (& / | / True / False)');
  }

  const taNormalized = code
    .replace(/\bta\.cross_over\b/g, 'ta.crossover')
    .replace(/\bta\.cross_under\b/g, 'ta.crossunder')
    .replace(/\bta\.bband\b/g, 'ta.bollinger')
    .replace(/\bta\.std\b/g, 'ta.stdev')
    .replace(/\bta\.rma\b/g, 'ta.ema')
    .replace(/\bta\.wma\b/g, 'ta.ema')
    .replace(/\b([a-zA-Z_]\w*)\.shift\(\s*([^)]+?)\s*\)/g, 'ta.shift($1, $2)')
    .replace(/\bta\.vwap\(\s*(?:close\s*,\s*volume\s*)?\)/g, 'ta.vwap(high, low, close, volume)')
    .replace(/\bta\.atr\(\s*(\d+)\s*\)/g, 'ta.atr(high, low, close, $1)');
  if (taNormalized !== code) {
    code = taNormalized;
    appliedFixes.push('Mapped TA function aliases & argument signatures to Insiderview DSL');
  }

  const noSemi = code.replace(/;\s*$/gm, '');
  if (noSemi !== code) {
    code = noSemi;
    appliedFixes.push('Removed trailing semicolons');
  }

  if (!/\bbacktest\s*\(/i.test(code)) {
    const hasLongVar = /\blong_entry\s*=/i.test(code);
    const hasShortVar = /\bshort_entry\s*=/i.test(code);
    const hasBuyVar = /\bbuy_signal\s*=/i.test(code);
    const hasSellVar = /\bsell_signal\s*=/i.test(code);
    if (hasLongVar) {
      const longExitExpr = /\blong_exit\s*=/i.test(code)
        ? 'long_exit'
        : hasShortVar
          ? 'short_entry'
          : 'False';
      const shortEntryExpr = hasShortVar ? 'short_entry' : 'False';
      const shortExitExpr = /\bshort_exit\s*=/i.test(code)
        ? 'short_exit'
        : hasShortVar
          ? 'long_entry'
          : 'False';
      code = `${code}\nbacktest(long_entry=long_entry, long_exit=${longExitExpr}, short_entry=${shortEntryExpr}, short_exit=${shortExitExpr}, stop_loss_pct=1.2, take_profit_pct=2.4)\n`;
      appliedFixes.push('Auto-appended missing backtest(...) call using long_entry/short_entry');
    } else if (hasBuyVar) {
      const sellExpr = hasSellVar ? 'sell_signal' : 'False';
      code = `${code}\nbacktest(long_entry=buy_signal, long_exit=${sellExpr}, short_entry=${sellExpr}, short_exit=buy_signal, stop_loss_pct=1.2, take_profit_pct=2.4)\n`;
      appliedFixes.push('Auto-appended missing backtest(...) call using buy_signal/sell_signal');
    }
  }

  return { code: code.trim(), appliedFixes };
}

function sanitizeForQuantLlm(raw: string, maxChars: number): string {
  return String(raw || '')
    .trim()
    .slice(0, maxChars)
    .replace(/```/g, "'''");
}

export async function executeWithAutoRepair(params: {
  code: string;
  candles: readonly LocalPythonCandleInput[];
  symbol: string;
  timeframe: string;
  initialCapital: number;
  feeBps: number;
  slippageBps: number;
  callLlm?: QuantLlmPromptFn;
  maxRepairRounds?: number;
  signal?: AbortSignal;
}): Promise<{
  code: string;
  runResult: PythonScriptRunResponse;
  repairLog: QuantRepairAttempt[];
}> {
  const maxRounds = clamp(params.maxRepairRounds ?? 3, 1, 3);
  const repairLog: QuantRepairAttempt[] = [];
  let currentCode = String(params.code || '').trim();

  const runNow = (src: string) =>
    runLocalPythonStrategy({
      code: src,
      candles: params.candles,
      symbol: params.symbol,
      timeframe: params.timeframe,
      mode: 'backtest',
      initialCapital: params.initialCapital,
      feeBps: params.feeBps,
      slippageBps: params.slippageBps,
    });

  let res = runNow(currentCode);
  if (res.ok && res.backtest && res.backtest.metrics.totalTrades > 0) {
    return { code: currentCode, runResult: res, repairLog };
  }

  const localFix = deterministicRepairPythonDsl(currentCode);
  if (localFix.appliedFixes.length > 0 && localFix.code !== currentCode) {
    const errBefore = res.error || (res.backtest ? '0 trades triggered' : 'Missing backtest() call');
    currentCode = localFix.code;
    res = runNow(currentCode);
    repairLog.push({
      round: 1,
      source: 'local_rule',
      errorBefore: errBefore,
      fixSummary: localFix.appliedFixes.join('; '),
      succeeded: Boolean(res.ok && res.backtest),
    });
    if (res.ok && res.backtest && res.backtest.metrics.totalTrades > 0) {
      return { code: currentCode, runResult: res, repairLog };
    }
  }

  const codeTooLarge = currentCode.length > 32_000;
  const codeBlockedBySecurity = checkClientSecurityGuardrail(currentCode).blocked;
  if (params.callLlm && !codeTooLarge && !codeBlockedBySecurity && !params.signal?.aborted) {
    for (let round = repairLog.length + 1; round <= maxRounds; round += 1) {
      if (params.signal?.aborted) break;
      const problem = !res.ok
        ? `Execution error: ${res.error || 'Unknown syntax/runtime error'}`
        : !res.backtest
          ? 'The script ran without calling backtest(...).'
          : `The script executed cleanly on ${params.candles.length} bars of ${params.symbol} (${params.timeframe}) but generated 0 trades. Relax entry conditions slightly so valid trades trigger.`;

      const safeCodeForPrompt = sanitizeForQuantLlm(currentCode, 12_000);
      const repairPrompt =
        `Fix this Insiderview Python-DSL trading strategy script.\n\n` +
        `PROBLEM:\n${problem}\n\n` +
        `BROKEN CODE:\n\`\`\`python\n${safeCodeForPrompt}\n\`\`\`\n\n` +
        `${QUANT_DSL_SYSTEM_GUIDE}\n` +
        `Return ONLY the corrected strategy inside a \`\`\`python block.`;

      try {
        const llmResp = await params.callLlm(repairPrompt);
        if (params.signal?.aborted) break;
        const nextExtracted = llmResp.suggestedCode || extractPythonCodeBlock(llmResp.reply);
        if (!nextExtracted) {
          repairLog.push({
            round,
            source: 'llm_repair',
            errorBefore: problem,
            fixSummary: 'LLM did not return a valid code block',
            succeeded: false,
          });
          break;
        }
        const cleaned = deterministicRepairPythonDsl(nextExtracted).code;
        currentCode = cleaned;
        res = runNow(currentCode);
        repairLog.push({
          round,
          source: 'llm_repair',
          errorBefore: problem,
          fixSummary: res.ok
            ? `Repaired via AI (${res.backtest?.metrics.totalTrades ?? 0} trades)`
            : `AI repair attempted (${res.error || 'still invalid'})`,
          succeeded: Boolean(res.ok && res.backtest && res.backtest.metrics.totalTrades > 0),
        });
        if (res.ok && res.backtest && res.backtest.metrics.totalTrades > 0) {
          return { code: currentCode, runResult: res, repairLog };
        }
      } catch (err) {
        repairLog.push({
          round,
          source: 'llm_repair',
          errorBefore: problem,
          fixSummary: err instanceof Error ? err.message : 'LLM repair request failed',
          succeeded: false,
        });
        break;
      }
    }
  }

  return { code: currentCode, runResult: res, repairLog };
}

function buildRiskArgs(slPct: number, tpPct: number, trailingPct: number | null): string {
  const parts: string[] = [];
  if (slPct > 0) parts.push(`stop_loss_pct=${roundNum(slPct, 2)}`);
  if (tpPct > 0) parts.push(`take_profit_pct=${roundNum(tpPct, 2)}`);
  if (trailingPct && trailingPct > 0) parts.push(`trailing_stop_pct=${roundNum(trailingPct, 2)}`);
  parts.push('position_size_pct=100');
  return parts.join(', ');
}

function wrapDirectionEntries(
  longEntryExpr: string,
  longExitExpr: string,
  shortEntryExpr: string,
  shortExitExpr: string,
  direction: QuantDirectionBias,
): { longEntry: string; longExit: string; shortEntry: string; shortExit: string } {
  if (direction === 'long_only') {
    return {
      longEntry: longEntryExpr,
      longExit: longExitExpr,
      shortEntry: 'False',
      shortExit: 'False',
    };
  }
  if (direction === 'short_only') {
    return {
      longEntry: 'False',
      longExit: 'False',
      shortEntry: shortEntryExpr,
      shortExit: shortExitExpr,
    };
  }
  return {
    longEntry: longEntryExpr,
    longExit: longExitExpr,
    shortEntry: shortEntryExpr,
    shortExit: shortExitExpr,
  };
}

function scaleRiskToVolatility(avgAtrPct: number, slMult: number, tpMult: number): { sl: number; tp: number } {
  const baseAtr = clamp(avgAtrPct, 0.12, 3.5);
  return {
    sl: roundNum(clamp(baseAtr * slMult, 0.2, 12.0), 2),
    tp: roundNum(clamp(baseAtr * tpMult, 0.4, 28.0), 2),
  };
}

function buildEmaCrossCode(opts: {
  fast: number;
  slow: number;
  trend: number;
  deltaFilter: boolean;
  slPct: number;
  tpPct: number;
  trailingPct: number | null;
  direction: QuantDirectionBias;
}): string {
  const trendCondLong = opts.trend > 0 ? ` & (close > trend_ema)` : '';
  const trendCondShort = opts.trend > 0 ? ` & (close < trend_ema)` : '';
  const deltaCondLong = opts.deltaFilter ? ` & (delta > 0)` : '';
  const deltaCondShort = opts.deltaFilter ? ` & (delta < 0)` : '';
  const dir = wrapDirectionEntries(
    `ta.crossover(fast_ema, slow_ema)${trendCondLong}${deltaCondLong}`,
    `ta.crossunder(fast_ema, slow_ema)`,
    `ta.crossunder(fast_ema, slow_ema)${trendCondShort}${deltaCondShort}`,
    `ta.crossover(fast_ema, slow_ema)`,
    opts.direction,
  );
  return [
    `# Quant 2.0 · Trend Following EMA(${opts.fast}/${opts.slow})${opts.trend > 0 ? ` + EMA${opts.trend}` : ''}${opts.deltaFilter ? ' + Delta' : ''}`,
    `fast_ema = ta.ema(close, ${opts.fast})`,
    `slow_ema = ta.ema(close, ${opts.slow})`,
    ...(opts.trend > 0 ? [`trend_ema = ta.ema(close, ${opts.trend})`] : []),
    `plot(fast_ema, name="EMA ${opts.fast}", color="#22D3EE", width=2, overlay=True)`,
    `plot(slow_ema, name="EMA ${opts.slow}", color="#F59E0B", width=2, overlay=True)`,
    ...(opts.trend > 0
      ? [`plot(trend_ema, name="Trend EMA ${opts.trend}", color="#A855F7", width=1, overlay=True)`]
      : []),
    `long_entry = ${dir.longEntry}`,
    `long_exit = ${dir.longExit}`,
    `short_entry = ${dir.shortEntry}`,
    `short_exit = ${dir.shortExit}`,
    `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, ${buildRiskArgs(opts.slPct, opts.tpPct, opts.trailingPct)})`,
  ].join('\n');
}

function buildSupertrendCode(opts: {
  period: number;
  mult: number;
  trendEma: number;
  deltaFilter: boolean;
  slPct: number;
  tpPct: number;
  trailingPct: number | null;
  direction: QuantDirectionBias;
}): string {
  const trendLong = opts.trendEma > 0 ? ` & (close > trend_ema)` : '';
  const trendShort = opts.trendEma > 0 ? ` & (close < trend_ema)` : '';
  const deltaLong = opts.deltaFilter ? ` & (delta > 0)` : '';
  const deltaShort = opts.deltaFilter ? ` & (delta < 0)` : '';
  const dir = wrapDirectionEntries(
    `bull_flip${trendLong}${deltaLong}`,
    `bear_flip`,
    `bear_flip${trendShort}${deltaShort}`,
    `bull_flip`,
    opts.direction,
  );
  return [
    `# Quant 2.0 · Supertrend(${opts.period}, ${opts.mult})${opts.trendEma > 0 ? ` + EMA${opts.trendEma}` : ''}${opts.deltaFilter ? ' + Delta' : ''}`,
    `st_line, st_dir = ta.supertrend(high, low, close, ${opts.period}, ${opts.mult})`,
    `prev_dir = ta.shift(st_dir, 1)`,
    ...(opts.trendEma > 0 ? [`trend_ema = ta.ema(close, ${opts.trendEma})`] : []),
    `plot(st_line, name="Supertrend(${opts.period},${opts.mult})", color="#10B981", width=2, overlay=True)`,
    ...(opts.trendEma > 0
      ? [`plot(trend_ema, name="EMA ${opts.trendEma}", color="#A855F7", width=1, overlay=True)`]
      : []),
    `bull_flip = (st_dir == 1) & (prev_dir == -1)`,
    `bear_flip = (st_dir == -1) & (prev_dir == 1)`,
    `long_entry = ${dir.longEntry}`,
    `long_exit = ${dir.longExit}`,
    `short_entry = ${dir.shortEntry}`,
    `short_exit = ${dir.shortExit}`,
    `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, ${buildRiskArgs(opts.slPct, opts.tpPct, opts.trailingPct)})`,
  ].join('\n');
}

function buildDonchianBreakoutCode(opts: {
  entryLen: number;
  exitLen: number;
  deltaFilter: boolean;
  slPct: number;
  tpPct: number;
  trailingPct: number | null;
  direction: QuantDirectionBias;
}): string {
  const deltaLong = opts.deltaFilter ? ` & (delta > 0)` : '';
  const deltaShort = opts.deltaFilter ? ` & (delta < 0)` : '';
  const dir = wrapDirectionEntries(
    `(close > ch_high) & (prev_close <= ch_high)${deltaLong}`,
    `close < exit_low`,
    `(close < ch_low) & (prev_close >= ch_low)${deltaShort}`,
    `close > exit_high`,
    opts.direction,
  );
  return [
    `# Quant 2.0 · Breakout Donchian(${opts.entryLen}/${opts.exitLen})${opts.deltaFilter ? ' + Delta' : ''}`,
    `ch_high = ta.shift(ta.highest(high, ${opts.entryLen}), 1)`,
    `ch_low = ta.shift(ta.lowest(low, ${opts.entryLen}), 1)`,
    `exit_low = ta.shift(ta.lowest(low, ${opts.exitLen}), 1)`,
    `exit_high = ta.shift(ta.highest(high, ${opts.exitLen}), 1)`,
    `prev_close = ta.shift(close, 1)`,
    `plot(ch_high, name="Donchian High ${opts.entryLen}", color="#22D3EE", width=1, overlay=True)`,
    `plot(ch_low, name="Donchian Low ${opts.entryLen}", color="#F43F5E", width=1, overlay=True)`,
    `long_entry = ${dir.longEntry}`,
    `long_exit = ${dir.longExit}`,
    `short_entry = ${dir.shortEntry}`,
    `short_exit = ${dir.shortExit}`,
    `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, ${buildRiskArgs(opts.slPct, opts.tpPct, opts.trailingPct)})`,
  ].join('\n');
}

function buildVolatilitySqueezeCode(opts: {
  squeezeLen: number;
  breakLen: number;
  deltaFilter: boolean;
  slPct: number;
  tpPct: number;
  trailingPct: number | null;
  direction: QuantDirectionBias;
}): string {
  const deltaLong = opts.deltaFilter ? ` & (delta > 0)` : '';
  const deltaShort = opts.deltaFilter ? ` & (delta < 0)` : '';
  const dir = wrapDirectionEntries(
    `was_squeezed & (close > brk_hi)${deltaLong}`,
    `close < basis_ema`,
    `was_squeezed & (close < brk_lo)${deltaShort}`,
    `close > basis_ema`,
    opts.direction,
  );
  return [
    `# Quant 2.0 · Volatility Squeeze(${opts.squeezeLen}) -> ${opts.breakLen}-bar Breakout`,
    `bb_u, bb_m, bb_l = ta.bollinger(close, 20, 2.0)`,
    `bw = (bb_u - bb_l) / bb_m`,
    `bw_avg = ta.sma(bw, ${opts.squeezeLen})`,
    `was_squeezed = ta.shift(bw, 1) < (ta.shift(bw_avg, 1) * 0.95)`,
    `brk_hi = ta.shift(ta.highest(high, ${opts.breakLen}), 1)`,
    `brk_lo = ta.shift(ta.lowest(low, ${opts.breakLen}), 1)`,
    `basis_ema = ta.ema(close, 21)`,
    `plot(basis_ema, name="Squeeze Basis EMA 21", color="#A855F7", width=2, overlay=True)`,
    `plot(brk_hi, name="Squeeze Upper", color="#10B981", width=1, overlay=True)`,
    `plot(brk_lo, name="Squeeze Lower", color="#F43F5E", width=1, overlay=True)`,
    `long_entry = ${dir.longEntry}`,
    `long_exit = ${dir.longExit}`,
    `short_entry = ${dir.shortEntry}`,
    `short_exit = ${dir.shortExit}`,
    `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, ${buildRiskArgs(opts.slPct, opts.tpPct, opts.trailingPct)})`,
  ].join('\n');
}

function buildRsiPullbackCode(opts: {
  rsiPeriod: number;
  oversold: number;
  overbought: number;
  trendEma: number;
  deltaFilter: boolean;
  slPct: number;
  tpPct: number;
  direction: QuantDirectionBias;
}): string {
  const trendLong = opts.trendEma > 0 ? ` & (close > trend_ema)` : '';
  const trendShort = opts.trendEma > 0 ? ` & (close < trend_ema)` : '';
  const deltaLong = opts.deltaFilter ? ` & (delta > 0)` : '';
  const deltaShort = opts.deltaFilter ? ` & (delta < 0)` : '';
  const dir = wrapDirectionEntries(
    `(prev_rsi <= ${opts.oversold}) & (rsi_val > ${opts.oversold})${trendLong}${deltaLong}`,
    `rsi_val >= ${Math.min(72, opts.overbought - 5)}`,
    `(prev_rsi >= ${opts.overbought}) & (rsi_val < ${opts.overbought})${trendShort}${deltaShort}`,
    `rsi_val <= ${Math.max(28, opts.oversold + 5)}`,
    opts.direction,
  );
  return [
    `# Quant 2.0 · RSI(${opts.rsiPeriod}) Pullback (${opts.oversold}/${opts.overbought})${opts.trendEma > 0 ? ` + EMA${opts.trendEma}` : ''}`,
    `rsi_val = ta.rsi(close, ${opts.rsiPeriod})`,
    `prev_rsi = ta.shift(rsi_val, 1)`,
    ...(opts.trendEma > 0 ? [`trend_ema = ta.ema(close, ${opts.trendEma})`] : []),
    ...(opts.trendEma > 0
      ? [`plot(trend_ema, name="Trend EMA ${opts.trendEma}", color="#A855F7", width=2, overlay=True)`]
      : [`plot(ta.ema(close, 21), name="EMA 21", color="#38BDF8", width=1, overlay=True)`]),
    `long_entry = ${dir.longEntry}`,
    `long_exit = ${dir.longExit}`,
    `short_entry = ${dir.shortEntry}`,
    `short_exit = ${dir.shortExit}`,
    `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, ${buildRiskArgs(opts.slPct, opts.tpPct, null)})`,
  ].join('\n');
}

function buildBollingerCode(opts: {
  period: number;
  mult: number;
  mode: 'breakout' | 'reversion';
  deltaFilter: boolean;
  slPct: number;
  tpPct: number;
  direction: QuantDirectionBias;
}): string {
  const deltaLong = opts.deltaFilter ? ` & (delta > 0)` : '';
  const deltaShort = opts.deltaFilter ? ` & (delta < 0)` : '';
  const isBreakout = opts.mode === 'breakout';
  const dir = wrapDirectionEntries(
    isBreakout
      ? `ta.crossover(close, bb_upper)${deltaLong}`
      : `ta.crossover(close, bb_lower)${deltaLong}`,
    isBreakout ? `ta.crossunder(close, bb_mid)` : `close >= bb_mid`,
    isBreakout
      ? `ta.crossunder(close, bb_lower)${deltaShort}`
      : `ta.crossunder(close, bb_upper)${deltaShort}`,
    isBreakout ? `ta.crossover(close, bb_mid)` : `close <= bb_mid`,
    opts.direction,
  );
  return [
    `# Quant 2.0 · Bollinger ${isBreakout ? 'Breakout' : 'Reversion'}(${opts.period}, ${opts.mult})`,
    `bb_upper, bb_mid, bb_lower = ta.bollinger(close, ${opts.period}, ${opts.mult})`,
    `plot(bb_upper, name="BB Upper", color="#38BDF8", width=1, overlay=True)`,
    `plot(bb_mid, name="BB Basis", color="#F59E0B", width=1, overlay=True)`,
    `plot(bb_lower, name="BB Lower", color="#38BDF8", width=1, overlay=True)`,
    `long_entry = ${dir.longEntry}`,
    `long_exit = ${dir.longExit}`,
    `short_entry = ${dir.shortEntry}`,
    `short_exit = ${dir.shortExit}`,
    `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, ${buildRiskArgs(opts.slPct, opts.tpPct, null)})`,
  ].join('\n');
}

function buildVwapCode(opts: {
  emaFast: number;
  rsiMaxLong: number;
  deltaFilter: boolean;
  slPct: number;
  tpPct: number;
  direction: QuantDirectionBias;
}): string {
  const deltaLong = opts.deltaFilter ? ` & (delta > 0)` : '';
  const deltaShort = opts.deltaFilter ? ` & (delta < 0)` : '';
  const dir = wrapDirectionEntries(
    `ta.crossover(ema_f, vwap_line) & (rsi_v < ${opts.rsiMaxLong})${deltaLong}`,
    `ta.crossunder(close, vwap_line)`,
    `ta.crossunder(ema_f, vwap_line) & (rsi_v > ${100 - opts.rsiMaxLong})${deltaShort}`,
    `ta.crossover(close, vwap_line)`,
    opts.direction,
  );
  return [
    `# Quant 2.0 · VWAP + EMA(${opts.emaFast})${opts.deltaFilter ? ' + Delta' : ''}`,
    `vwap_line = ta.vwap(high, low, close, volume)`,
    `ema_f = ta.ema(close, ${opts.emaFast})`,
    `rsi_v = ta.rsi(close, 14)`,
    `plot(vwap_line, name="VWAP", color="#F59E0B", width=2, overlay=True)`,
    `plot(ema_f, name="EMA ${opts.emaFast}", color="#22D3EE", width=1, overlay=True)`,
    `long_entry = ${dir.longEntry}`,
    `long_exit = ${dir.longExit}`,
    `short_entry = ${dir.shortEntry}`,
    `short_exit = ${dir.shortExit}`,
    `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, ${buildRiskArgs(opts.slPct, opts.tpPct, null)})`,
  ].join('\n');
}

function buildMacdCode(opts: {
  fast: number;
  slow: number;
  signal: number;
  trendEma: number;
  slPct: number;
  tpPct: number;
  direction: QuantDirectionBias;
}): string {
  const trendLong = opts.trendEma > 0 ? ` & (close > trend_ema)` : '';
  const trendShort = opts.trendEma > 0 ? ` & (close < trend_ema)` : '';
  const dir = wrapDirectionEntries(
    `ta.crossover(macd_line, sig_line)${trendLong}`,
    `ta.crossunder(macd_line, sig_line)`,
    `ta.crossunder(macd_line, sig_line)${trendShort}`,
    `ta.crossover(macd_line, sig_line)`,
    opts.direction,
  );
  return [
    `# Quant 2.0 · MACD(${opts.fast},${opts.slow},${opts.signal})${opts.trendEma > 0 ? ` + EMA${opts.trendEma}` : ''}`,
    `macd_line, sig_line, hist = ta.macd(close, ${opts.fast}, ${opts.slow}, ${opts.signal})`,
    ...(opts.trendEma > 0 ? [`trend_ema = ta.ema(close, ${opts.trendEma})`] : []),
    ...(opts.trendEma > 0
      ? [`plot(trend_ema, name="EMA ${opts.trendEma}", color="#A855F7", width=2, overlay=True)`]
      : [`plot(ta.ema(close, ${opts.slow}), name="EMA ${opts.slow}", color="#38BDF8", width=1, overlay=True)`]),
    `long_entry = ${dir.longEntry}`,
    `long_exit = ${dir.longExit}`,
    `short_entry = ${dir.shortEntry}`,
    `short_exit = ${dir.shortExit}`,
    `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, ${buildRiskArgs(opts.slPct, opts.tpPct, null)})`,
  ].join('\n');
}

function buildDeltaOrderflowCode(opts: {
  emaLen: number;
  deltaMaLen: number;
  volMult: number;
  slPct: number;
  tpPct: number;
  direction: QuantDirectionBias;
}): string {
  const dir = wrapDirectionEntries(
    `(close > ema_base) & (delta > delta_ma) & (delta > 0) & (volume > vol_ma * ${opts.volMult})`,
    `(delta < 0) & (close < ema_base)`,
    `(close < ema_base) & (delta < delta_ma) & (delta < 0) & (volume > vol_ma * ${opts.volMult})`,
    `(delta > 0) & (close > ema_base)`,
    opts.direction,
  );
  return [
    `# Quant 2.0 · Orderflow Delta Impulse + EMA(${opts.emaLen})`,
    `ema_base = ta.ema(close, ${opts.emaLen})`,
    `delta_ma = ta.ema(delta, ${opts.deltaMaLen})`,
    `vol_ma = ta.sma(volume, 20)`,
    `plot(ema_base, name="Flow EMA ${opts.emaLen}", color="#06B6D4", width=2, overlay=True)`,
    `long_entry = ${dir.longEntry}`,
    `long_exit = ${dir.longExit}`,
    `short_entry = ${dir.shortEntry}`,
    `short_exit = ${dir.shortExit}`,
    `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, ${buildRiskArgs(opts.slPct, opts.tpPct, null)})`,
  ].join('\n');
}

/**
 * Quote-, comment-, and nesting-aware locator for the exact argument span of `backtest(...)`,
 * preventing accidental injection into trailing `plot(...)` calls or comments containing `)`.
 */
function findBacktestCallArgSpan(code: string): { openParen: number; closeParen: number } | null {
  const m = /\bbacktest\s*\(/i.exec(code);
  if (!m) return null;
  const openParen = m.index + m[0].length - 1;
  let depth = 1;
  let inSingle = false;
  let inDouble = false;
  let inComment = false;
  for (let i = openParen + 1; i < code.length; i += 1) {
    const ch = code[i];
    const prev = code[i - 1];
    if (inComment) {
      if (ch === '\n') inComment = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'" && prev !== '\\') inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"' && prev !== '\\') inDouble = false;
      continue;
    }
    if (ch === '#') {
      inComment = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return { openParen, closeParen: i };
      }
    }
  }
  return null;
}

function buildCustomRiskVariants(
  baseCode: string,
  avgAtrPct: number,
  maxVariants: number,
  idPrefix = 'custom',
): CandidateBlueprint[] {
  const span = findBacktestCallArgSpan(baseCode);
  if (!span) return [];
  const multipliers: Array<[number, number, number | null, string]> = [
    [1.2, 2.4, null, 'Tight 1:2 R:R'],
    [1.5, 3.0, null, 'Balanced 1:2 R:R'],
    [1.8, 4.0, null, 'Trend 1:2.2 R:R'],
    [2.2, 5.0, null, 'Wide Swing R:R'],
    [1.5, 3.6, 1.4, 'ATR Trail'],
    [2.0, 4.5, 1.8, 'Wide Trail'],
  ];

  const rawArgs = baseCode.slice(span.openParen + 1, span.closeParen);
  const strippedArgs = rawArgs
    .replace(/(?:^|,)\s*(?:stop_loss_pct|take_profit_pct|trailing_stop_pct)\s*=\s*[^,)]+/gi, '')
    .replace(/^\s*,\s*/, '')
    .replace(/,\s*$/, '')
    .trim();

  const variants: CandidateBlueprint[] = [];
  for (let i = 0; i < Math.min(maxVariants, multipliers.length); i += 1) {
    const [slM, tpM, trM, label] = multipliers[i];
    const risk = scaleRiskToVolatility(avgAtrPct, slM, tpM);
    const trailPct = trM ? roundNum(clamp(avgAtrPct * trM, 0.25, 10), 2) : null;
    const riskKwargs =
      `stop_loss_pct=${risk.sl}, take_profit_pct=${risk.tp}` +
      (trailPct ? `, trailing_stop_pct=${trailPct}` : '');
    const nextArgs = strippedArgs ? `${strippedArgs}, ${riskKwargs}` : riskKwargs;
    const mutated = `${baseCode.slice(0, span.openParen + 1)}${nextArgs}${baseCode.slice(span.closeParen)}`;

    variants.push({
      id: `${idPrefix}_risk_${i + 1}`,
      name: `Custom Strategy · ${label}`,
      family: 'custom_script',
      source: 'quant_sweep',
      paramsSummary: `SL ${risk.sl}% · TP ${risk.tp}%${trailPct ? ` · Trail ${trailPct}%` : ''}`,
      plainEnglishSummary: `Risk-tuned custom script with ${risk.sl}% stop-loss and ${risk.tp}% take-profit${trailPct ? ` plus ${trailPct}% trailing stop` : ''}.`,
      code: mutated,
    });
  }
  return variants;
}

function buildSweepBlueprints(
  goal: QuantParsedGoal,
  regime: QuantMarketRegime,
  depth: QuantSearchDepth,
): CandidateBlueprint[] {
  const targetCount = depth === 'fast' ? 24 : depth === 'deep' ? 76 : 44;
  const dir = goal.direction;
  const avgAtr = regime.avgAtrPct;
  const list: CandidateBlueprint[] = [];

  const include = (f: Exclude<QuantStrategyFamily, 'auto_discover' | 'custom_script'>) =>
    goal.family === 'auto_discover' || goal.family === f;

  // 1. EMA Trend Following (10 variants)
  if (include('ema_cross')) {
    const emaGrid: Array<[number, number, number, boolean, number, number, number | null]> = [
      [9, 21, 0, false, 1.5, 3.0, null],
      [9, 21, 50, false, 1.6, 3.4, null],
      [11, 36, 100, false, 1.8, 4.0, null],
      [9, 21, 100, true, 1.5, 3.2, null],
      [8, 21, 200, false, 1.8, 4.0, 1.5],
      [12, 26, 100, false, 1.8, 3.8, null],
      [5, 13, 50, true, 1.3, 2.8, null],
      [13, 34, 100, false, 2.0, 4.5, null],
      [20, 50, 200, false, 2.2, 5.0, 1.8],
      [7, 25, 0, true, 1.6, 3.6, 1.4],
    ];
    for (const [fast, slow, trend, dFlag, slM, tpM, trM] of emaGrid) {
      const risk = scaleRiskToVolatility(avgAtr, slM, tpM);
      const trail = trM || goal.preferTrailingStop ? roundNum(clamp(avgAtr * (trM || 1.5), 0.25, 10), 2) : null;
      const useDelta = dFlag || goal.preferDeltaFilter;
      list.push({
        id: `ema_${fast}_${slow}_${trend}_${useDelta ? 'd' : 'n'}`,
        name: `Trend following · EMA(${fast}/${slow})${trend > 0 ? ` + EMA${trend}` : ''}`,
        family: 'ema_cross',
        source: 'quant_sweep',
        paramsSummary: `SL ${risk.sl}% · TP ${risk.tp}%${trail ? ` · Trail ${trail}%` : ''}${useDelta ? ' · Delta' : ''}`,
        plainEnglishSummary: `Enters when the ${fast} EMA crosses the ${slow} EMA${trend > 0 ? ` aligned with the ${trend} EMA trend filter` : ''}${useDelta ? ' confirmed by orderflow delta' : ''}.`,
        code: buildEmaCrossCode({
          fast,
          slow,
          trend,
          deltaFilter: useDelta,
          slPct: risk.sl,
          tpPct: risk.tp,
          trailingPct: trail,
          direction: dir,
        }),
      });
    }
  }

  // 2. Supertrend (9 variants)
  if (include('supertrend')) {
    const stGrid: Array<[number, number, number, boolean, number, number, number | null]> = [
      [10, 2.0, 0, false, 1.8, 4.0, null],
      [10, 2.5, 50, false, 2.0, 4.4, null],
      [10, 3.0, 100, false, 2.2, 5.0, 1.8],
      [7, 2.0, 50, true, 1.6, 3.4, null],
      [14, 2.5, 100, true, 2.0, 4.5, null],
      [14, 3.5, 0, false, 2.4, 5.5, null],
      [10, 1.8, 200, false, 1.6, 3.6, null],
      [12, 2.2, 0, false, 1.9, 4.2, 1.6],
      [8, 2.8, 50, false, 2.0, 4.6, null],
    ];
    for (const [period, mult, trendEma, dFlag, slM, tpM, trM] of stGrid) {
      const risk = scaleRiskToVolatility(avgAtr, slM, tpM);
      const trail = trM || goal.preferTrailingStop ? roundNum(clamp(avgAtr * (trM || 1.6), 0.25, 10), 2) : null;
      const useDelta = dFlag || goal.preferDeltaFilter;
      list.push({
        id: `st_${period}_${mult}_${trendEma}_${useDelta ? 'd' : 'n'}`,
        name: `Supertrend(${period}, ${mult})${trendEma > 0 ? ` + EMA${trendEma}` : ''}`,
        family: 'supertrend',
        source: 'quant_sweep',
        paramsSummary: `SL ${risk.sl}% · TP ${risk.tp}%${trail ? ` · Trail ${trail}%` : ''}${useDelta ? ' · Delta' : ''}`,
        plainEnglishSummary: `Flips on ATR(${period}) × ${mult} Supertrend polarity shift${trendEma > 0 ? ` above/below EMA ${trendEma}` : ''}${useDelta ? ' with positive delta' : ''}.`,
        code: buildSupertrendCode({
          period,
          mult,
          trendEma,
          deltaFilter: useDelta,
          slPct: risk.sl,
          tpPct: risk.tp,
          trailingPct: trail,
          direction: dir,
        }),
      });
    }
  }

  // 3. Donchian Breakout (9 variants)
  if (include('donchian_breakout')) {
    const donGrid: Array<[number, number, boolean, number, number, number | null]> = [
      [20, 10, false, 1.8, 4.2, null],
      [14, 7, false, 1.6, 3.6, null],
      [41, 20, false, 2.4, 5.6, 2.0],
      [20, 10, true, 1.8, 4.0, 1.6],
      [30, 15, false, 2.2, 5.0, null],
      [10, 5, true, 1.4, 3.0, null],
      [25, 12, false, 2.0, 4.6, 1.8],
      [18, 9, false, 1.7, 3.8, null],
      [35, 14, true, 2.1, 4.8, null],
    ];
    for (let idx = 0; idx < donGrid.length; idx += 1) {
      const [entryLen, exitLen, dFlag, slM, tpM, trM] = donGrid[idx];
      const risk = scaleRiskToVolatility(avgAtr, slM, tpM);
      const trail = trM || goal.preferTrailingStop ? roundNum(clamp(avgAtr * (trM || 1.6), 0.25, 10), 2) : null;
      const useDelta = dFlag || goal.preferDeltaFilter;
      list.push({
        id: `don_${entryLen}_${exitLen}_${idx}_${useDelta ? 'd' : 'n'}`,
        name: `Breakout · Donchian(${entryLen}/${exitLen})`,
        family: 'donchian_breakout',
        source: 'quant_sweep',
        paramsSummary: `SL ${risk.sl}% · TP ${risk.tp}%${trail ? ` · Trail ${trail}%` : ''}${useDelta ? ' · Delta' : ''}`,
        plainEnglishSummary: `Enters on a close beyond the ${entryLen}-bar Donchian channel and exits on a ${exitLen}-bar counter-break${useDelta ? ' with delta impulse' : ''}.`,
        code: buildDonchianBreakoutCode({
          entryLen,
          exitLen,
          deltaFilter: useDelta,
          slPct: risk.sl,
          tpPct: risk.tp,
          trailingPct: trail,
          direction: dir,
        }),
      });
    }
  }

  // 4. Volatility Squeeze Breakout (8 variants — iconic Quant 2.0 style!)
  if (include('volatility_squeeze')) {
    const sqGrid: Array<[number, number, boolean, number, number, number | null]> = [
      [30, 8, false, 1.6, 3.8, null],
      [50, 8, false, 1.8, 4.4, 1.6],
      [40, 10, true, 1.8, 4.2, null],
      [25, 6, false, 1.5, 3.2, null],
      [60, 12, false, 2.0, 4.8, 1.8],
      [35, 8, true, 1.6, 3.6, null],
      [20, 5, false, 1.4, 3.0, null],
      [45, 10, false, 1.9, 4.5, null],
    ];
    for (const [squeezeLen, breakLen, dFlag, slM, tpM, trM] of sqGrid) {
      const risk = scaleRiskToVolatility(avgAtr, slM, tpM);
      const trail = trM || goal.preferTrailingStop ? roundNum(clamp(avgAtr * (trM || 1.5), 0.25, 10), 2) : null;
      const useDelta = dFlag || goal.preferDeltaFilter;
      list.push({
        id: `sq_${squeezeLen}_${breakLen}_${useDelta ? 'd' : 'n'}`,
        name: `Volatility squeeze · ${squeezeLen}b/${breakLen}b`,
        family: 'volatility_squeeze',
        source: 'quant_sweep',
        paramsSummary: `SL ${risk.sl}% · TP ${risk.tp}%${trail ? ` · Trail ${trail}%` : ''}${useDelta ? ' · Delta' : ''}`,
        plainEnglishSummary: `Waits for a ${squeezeLen}-bar Bollinger bandwidth compression, then follows the first ${breakLen}-bar breakout${useDelta ? ' confirmed by delta' : ''}.`,
        code: buildVolatilitySqueezeCode({
          squeezeLen,
          breakLen,
          deltaFilter: useDelta,
          slPct: risk.sl,
          tpPct: risk.tp,
          trailingPct: trail,
          direction: dir,
        }),
      });
    }
  }

  // 5. RSI Pullback (8 variants)
  if (include('rsi_pullback')) {
    const rsiGrid: Array<[number, number, number, number, boolean, number, number]> = [
      [14, 30, 70, 0, false, 1.5, 3.0],
      [14, 35, 65, 50, false, 1.6, 3.2],
      [14, 35, 65, 100, true, 1.6, 3.4],
      [9, 28, 72, 50, false, 1.4, 2.8],
      [7, 25, 75, 100, false, 1.4, 3.0],
      [14, 40, 60, 200, true, 1.8, 3.8],
      [11, 32, 68, 0, true, 1.5, 3.2],
      [14, 38, 62, 50, false, 1.7, 3.6],
    ];
    for (const [rsiPeriod, os, ob, trendEma, dFlag, slM, tpM] of rsiGrid) {
      const risk = scaleRiskToVolatility(avgAtr, slM, tpM);
      const useDelta = dFlag || goal.preferDeltaFilter;
      list.push({
        id: `rsi_${rsiPeriod}_${os}_${ob}_${trendEma}`,
        name: `RSI(${rsiPeriod}) Pullback ${os}/${ob}${trendEma > 0 ? ` + EMA${trendEma}` : ''}`,
        family: 'rsi_pullback',
        source: 'quant_sweep',
        paramsSummary: `SL ${risk.sl}% · TP ${risk.tp}%${useDelta ? ' · Delta' : ''}`,
        plainEnglishSummary: `Enters when RSI(${rsiPeriod}) recovers from ${os}/${ob} extremes${trendEma > 0 ? ` in the direction of EMA ${trendEma}` : ''}.`,
        code: buildRsiPullbackCode({
          rsiPeriod,
          oversold: os,
          overbought: ob,
          trendEma,
          deltaFilter: useDelta,
          slPct: risk.sl,
          tpPct: risk.tp,
          direction: dir,
        }),
      });
    }
  }

  // 6. Bollinger Bands (8 variants)
  if (include('bollinger_breakout')) {
    const bbGrid: Array<[number, number, 'breakout' | 'reversion', boolean, number, number]> = [
      [20, 2.0, 'breakout', false, 1.6, 3.6],
      [20, 2.0, 'reversion', false, 1.5, 2.8],
      [20, 1.8, 'breakout', true, 1.5, 3.4],
      [14, 2.0, 'reversion', true, 1.4, 2.6],
      [20, 2.2, 'reversion', false, 1.6, 3.2],
      [25, 2.0, 'breakout', false, 1.8, 4.0],
      [18, 1.9, 'breakout', false, 1.7, 3.7],
      [24, 2.1, 'reversion', false, 1.6, 3.4],
    ];
    for (const [period, mult, mode, dFlag, slM, tpM] of bbGrid) {
      const risk = scaleRiskToVolatility(avgAtr, slM, tpM);
      const useDelta = dFlag || goal.preferDeltaFilter;
      list.push({
        id: `bb_${mode}_${period}_${mult}_${useDelta ? 'd' : 'n'}`,
        name: `Bollinger ${mode === 'breakout' ? 'Breakout' : 'Reversion'}(${period},${mult})`,
        family: 'bollinger_breakout',
        source: 'quant_sweep',
        paramsSummary: `SL ${risk.sl}% · TP ${risk.tp}%${useDelta ? ' · Delta' : ''}`,
        plainEnglishSummary:
          mode === 'breakout'
            ? `Captures momentum expansion closing outside the ${period}-bar (${mult}σ) Bollinger envelope.`
            : `Fades stretched moves returning inside the ${period}-bar (${mult}σ) Bollinger bands toward the basis.`,
        code: buildBollingerCode({
          period,
          mult,
          mode,
          deltaFilter: useDelta,
          slPct: risk.sl,
          tpPct: risk.tp,
          direction: dir,
        }),
      });
    }
  }

  // 7. VWAP Reversion / Trend (6 variants)
  if (include('vwap_reversion')) {
    const vwapGrid: Array<[number, number, boolean, number, number]> = [
      [5, 65, false, 1.4, 2.8],
      [9, 68, false, 1.5, 3.2],
      [9, 65, true, 1.4, 3.0],
      [13, 70, false, 1.6, 3.4],
      [5, 62, true, 1.3, 2.6],
      [15, 72, false, 1.8, 3.8],
    ];
    for (const [emaFast, rsiMaxLong, dFlag, slM, tpM] of vwapGrid) {
      const risk = scaleRiskToVolatility(avgAtr, slM, tpM);
      const useDelta = dFlag || goal.preferDeltaFilter;
      list.push({
        id: `vwap_${emaFast}_${rsiMaxLong}_${useDelta ? 'd' : 'n'}`,
        name: `VWAP Flow · EMA(${emaFast})`,
        family: 'vwap_reversion',
        source: 'quant_sweep',
        paramsSummary: `SL ${risk.sl}% · TP ${risk.tp}%${useDelta ? ' · Delta' : ''}`,
        plainEnglishSummary: `Tracks institutional session VWAP reclaims by EMA(${emaFast}) with RSI non-exhaustion filter.`,
        code: buildVwapCode({
          emaFast,
          rsiMaxLong,
          deltaFilter: useDelta,
          slPct: risk.sl,
          tpPct: risk.tp,
          direction: dir,
        }),
      });
    }
  }

  // 8. MACD Momentum (6 variants)
  if (include('macd_momentum')) {
    const macdGrid: Array<[number, number, number, number, number, number]> = [
      [12, 26, 9, 0, 1.6, 3.4],
      [12, 26, 9, 50, 1.7, 3.6],
      [12, 26, 9, 100, 1.8, 4.0],
      [8, 21, 5, 50, 1.5, 3.2],
      [6, 13, 5, 100, 1.4, 3.0],
      [10, 22, 7, 50, 1.6, 3.5],
    ];
    for (const [fast, slow, signal, trendEma, slM, tpM] of macdGrid) {
      const risk = scaleRiskToVolatility(avgAtr, slM, tpM);
      list.push({
        id: `macd_${fast}_${slow}_${signal}_${trendEma}`,
        name: `MACD(${fast},${slow},${signal})${trendEma > 0 ? ` + EMA${trendEma}` : ''}`,
        family: 'macd_momentum',
        source: 'quant_sweep',
        paramsSummary: `SL ${risk.sl}% · TP ${risk.tp}%`,
        plainEnglishSummary: `Enters on MACD(${fast},${slow},${signal}) signal line crossovers${trendEma > 0 ? ` aligned with EMA ${trendEma}` : ''}.`,
        code: buildMacdCode({
          fast,
          slow,
          signal,
          trendEma,
          slPct: risk.sl,
          tpPct: risk.tp,
          direction: dir,
        }),
      });
    }
  }

  // 9. Orderflow Delta Impulse (8 variants — Insiderview exclusive!)
  if (include('delta_orderflow')) {
    const deltaGrid: Array<[number, number, number, number, number]> = [
      [21, 8, 1.1, 1.5, 3.2],
      [13, 5, 1.2, 1.4, 3.0],
      [34, 10, 1.15, 1.8, 3.8],
      [50, 12, 1.0, 2.0, 4.4],
      [21, 6, 1.35, 1.6, 3.4],
      [9, 4, 1.05, 1.3, 2.8],
      [28, 9, 1.25, 1.7, 3.6],
      [16, 7, 0.95, 1.5, 3.2],
    ];
    for (const [emaLen, deltaMaLen, volMult, slM, tpM] of deltaGrid) {
      const risk = scaleRiskToVolatility(avgAtr, slM, tpM);
      list.push({
        id: `delta_${emaLen}_${deltaMaLen}_${volMult}`,
        name: `Orderflow Delta · EMA(${emaLen})`,
        family: 'delta_orderflow',
        source: 'quant_sweep',
        paramsSummary: `Vol ${volMult}x · SL ${risk.sl}% · TP ${risk.tp}%`,
        plainEnglishSummary: `Follows aggressive orderflow delta surging above its ${deltaMaLen}-bar average on ${volMult}x volume expansion with EMA(${emaLen}) trend.`,
        code: buildDeltaOrderflowCode({
          emaLen,
          deltaMaLen,
          volMult,
          slPct: risk.sl,
          tpPct: risk.tp,
          direction: dir,
        }),
      });
    }
  }

  // Round-robin interleave across families so every depth explores all families evenly
  if (goal.family === 'auto_discover') {
    const byFamily = new Map<string, CandidateBlueprint[]>();
    for (const item of list) {
      const bucket = byFamily.get(item.family) || [];
      bucket.push(item);
      byFamily.set(item.family, bucket);
    }
    const interleaved: CandidateBlueprint[] = [];
    let added = true;
    while (added && interleaved.length < targetCount) {
      added = false;
      for (const bucket of byFamily.values()) {
        const next = bucket.shift();
        if (next) {
          interleaved.push(next);
          added = true;
          if (interleaved.length >= targetCount) break;
        }
      }
    }
    return interleaved;
  }

  return list.slice(0, targetCount);
}

function computeExtraRiskMetrics(runResult: PythonScriptRunResponse): {
  sortinoRatio: number;
  recoveryFactor: number;
} {
  const bt = runResult.backtest;
  if (!bt) return { sortinoRatio: 0, recoveryFactor: 0 };

  let sortinoRatio = 0;
  if (typeof bt.metrics.sortinoRatio === 'number' && Number.isFinite(bt.metrics.sortinoRatio)) {
    sortinoRatio = roundNum(clamp(bt.metrics.sortinoRatio, -5, 10), 2);
  } else {
    const trades = bt.trades;
    const avgRet =
      trades.length > 0 ? trades.reduce((acc, t) => acc + t.pnlPct, 0) / trades.length : 0;
    // Standard Sortino downside deviation uses FULL trade count N as denominator (target return = 0)
    const downSqSum = trades.reduce((acc, t) => (t.pnlPct < 0 ? acc + t.pnlPct * t.pnlPct : acc), 0);
    if (trades.length > 0 && downSqSum > 0) {
      const downDev = Math.sqrt(downSqSum / trades.length);
      if (downDev > 1e-6) {
        sortinoRatio = roundNum(clamp((avgRet / downDev) * Math.sqrt(Math.min(trades.length, 50)), -5, 10), 2);
      }
    } else if (avgRet > 0) {
      sortinoRatio = 4.0;
    }
  }

  const recoveryFactor =
    bt.metrics.maxDrawdownPct > 0.05
      ? roundNum(clamp(bt.metrics.netProfitPct / bt.metrics.maxDrawdownPct, -10, 20), 2)
      : bt.metrics.netProfitPct > 0
        ? 5.0
        : 0;

  return { sortinoRatio, recoveryFactor };
}

/**
 * Computes exact IS / OOS metrics from a subset of already-warmed full-sample trades.
 * Eliminates cold-slice indicator starvation (EMA 100/200, Donchian 41, Squeeze 60) AND
 * speeds up the Quant Backtest Loop by ~3x (1 engine pass instead of 3 per blueprint).
 */
export function computeMetricsFromTradeSubset(
  trades: readonly PythonBacktestTrade[],
  initialCapital: number,
): PythonBacktestMetrics {
  const totalTrades = trades.length;
  if (totalTrades === 0) {
    return {
      initialCapital,
      finalEquity: initialCapital,
      netProfit: 0,
      netProfitPct: 0,
      totalTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      winRatePct: 0,
      profitFactor: 0,
      expectancy: 0,
      grossProfit: 0,
      grossLoss: 0,
      maxDrawdown: 0,
      maxDrawdownPct: 0,
      sharpeRatio: 0,
      avgWin: 0,
      avgLoss: 0,
      avgHoldBars: 0,
    };
  }

  let equity = initialCapital;
  let peak = initialCapital;
  let maxDd = 0;
  let maxDdPct = 0;
  let winningTrades = 0;
  let losingTrades = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let maxConsecW = 0;
  let maxConsecL = 0;
  let curW = 0;
  let curL = 0;

  for (const t of trades) {
    const pnl = Number.isFinite(t.pnl) ? t.pnl : 0;
    equity += pnl;
    if (equity > peak) peak = equity;
    const dd = Math.max(0, peak - equity);
    const ddPct = peak > 0 ? (dd / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
    if (ddPct > maxDdPct) maxDdPct = ddPct;

    if (pnl > 0) {
      winningTrades += 1;
      grossProfit += pnl;
      curW += 1;
      curL = 0;
      if (curW > maxConsecW) maxConsecW = curW;
    } else if (pnl < 0) {
      losingTrades += 1;
      grossLoss += Math.abs(pnl);
      curL += 1;
      curW = 0;
      if (curL > maxConsecL) maxConsecL = curL;
    }
  }

  const netProfit = equity - initialCapital;
  const netProfitPct = initialCapital > 0 ? (netProfit / initialCapital) * 100 : 0;
  const winRatePct = (winningTrades / totalTrades) * 100;
  const profitFactor = grossLoss > 1e-6 ? grossProfit / grossLoss : grossProfit > 0 ? 4.0 : 0;
  const expectancy = netProfit / totalTrades;
  const avgWin = winningTrades > 0 ? grossProfit / winningTrades : 0;
  const avgLoss = losingTrades > 0 ? grossLoss / losingTrades : 0;

  const meanPct = trades.reduce((acc, t) => acc + (Number.isFinite(t.pnlPct) ? t.pnlPct : 0), 0) / totalTrades;
  const variance =
    totalTrades > 1
      ? trades.reduce((acc, t) => {
          const r = Number.isFinite(t.pnlPct) ? t.pnlPct : 0;
          return acc + (r - meanPct) * (r - meanPct);
        }, 0) /
        (totalTrades - 1)
      : 0;
  const stdPct = Math.sqrt(Math.max(0, variance));

  // Time-span-aware Sharpe annualization: compute annualized trade cadence from actual
  // backtest timestamps (bounded to [12, 252] periods/year) rather than a flat sqrt(min(n, 50)).
  let firstSec = Infinity;
  let lastSec = -Infinity;
  for (const t of trades) {
    if (Number.isFinite(t.entryTimeSec) && t.entryTimeSec > 0 && t.entryTimeSec < firstSec) {
      firstSec = t.entryTimeSec;
    }
    const endTs = Number.isFinite(t.exitTimeSec) && t.exitTimeSec > 0 ? t.exitTimeSec : t.entryTimeSec;
    if (Number.isFinite(endTs) && endTs > lastSec) {
      lastSec = endTs;
    }
  }
  const spanDays =
    Number.isFinite(firstSec) && Number.isFinite(lastSec) && lastSec > firstSec
      ? (lastSec - firstSec) / 86_400
      : 0;
  const annualizationPeriods =
    spanDays >= 1
      ? clamp((totalTrades / spanDays) * 252, 12, 252)
      : Math.min(totalTrades, 252);
  const sharpeRatio =
    totalTrades >= 2 && stdPct > 1e-6
      ? clamp((meanPct / stdPct) * Math.sqrt(annualizationPeriods), -5, 8)
      : 0;

  const avgHoldBars =
    trades.reduce((acc, t) => acc + (Number.isFinite(t.barsHeld) ? t.barsHeld : 1), 0) / totalTrades;

  return {
    initialCapital,
    finalEquity: roundNum(equity, 2),
    netProfit: roundNum(netProfit, 2),
    netProfitPct: roundNum(netProfitPct, 2),
    totalTrades,
    winningTrades,
    losingTrades,
    winRatePct: roundNum(winRatePct, 2),
    profitFactor: roundNum(clamp(profitFactor, 0, 20), 2),
    expectancy: roundNum(expectancy, 2),
    grossProfit: roundNum(grossProfit, 2),
    grossLoss: roundNum(grossLoss, 2),
    maxDrawdown: roundNum(maxDd, 2),
    maxDrawdownPct: roundNum(maxDdPct, 2),
    sharpeRatio: roundNum(sharpeRatio, 2),
    maxConsecutiveWins: maxConsecW,
    maxConsecutiveLosses: maxConsecL,
    avgWin: roundNum(avgWin, 2),
    avgLoss: roundNum(avgLoss, 2),
    avgHoldBars: roundNum(avgHoldBars, 1),
  };
}

function evaluateCriterionGate(
  gate: QuantCriterionGate,
  metrics: PythonBacktestMetrics,
  recoveryFactor: number,
): { passed: boolean; actualLabel: string } {
  let actual = 0;
  let actualLabel = '';
  switch (gate.metric) {
    case 'profit_factor':
      actual = metrics.profitFactor;
      actualLabel = `PF ${actual.toFixed(2)}`;
      break;
    case 'max_drawdown_pct':
      actual = metrics.maxDrawdownPct;
      actualLabel = `DD ${actual.toFixed(1)}%`;
      break;
    case 'win_rate_pct':
      actual = metrics.winRatePct;
      actualLabel = `Win ${actual.toFixed(1)}%`;
      break;
    case 'sharpe_ratio':
      actual = metrics.sharpeRatio;
      actualLabel = `Sharpe ${actual.toFixed(2)}`;
      break;
    case 'net_profit_pct':
      actual = metrics.netProfitPct;
      actualLabel = `Ret ${actual.toFixed(1)}%`;
      break;
    case 'min_trades':
      actual = metrics.totalTrades;
      actualLabel = `${actual} trades`;
      break;
    case 'recovery_factor':
      actual = recoveryFactor;
      actualLabel = `Rec ${actual.toFixed(2)}`;
      break;
  }
  const passed = gate.operator === '>=' ? actual >= gate.threshold : actual <= gate.threshold;
  return { passed, actualLabel };
}

function buildNormalizedEquityPath(
  runResult: PythonScriptRunResponse,
  initialCapital: number,
  sampleCount = 26,
): number[] {
  const curve = runResult.backtest?.equityCurve || [];
  if (curve.length < 2) {
    return Array.from({ length: sampleCount }, () => 0.5);
  }
  const vals: number[] = [];
  const step = (curve.length - 1) / (sampleCount - 1);
  for (let i = 0; i < sampleCount; i += 1) {
    const idx = Math.min(curve.length - 1, Math.round(i * step));
    vals.push(curve[idx].equity);
  }
  const base = Math.max(1, initialCapital);
  // Map relative return (-25% .. +35%) cleanly into 0.08..0.92 vertical band so trajectories look realistic!
  return vals.map((eq) => {
    const pct = ((eq - base) / base) * 100;
    return roundNum(clamp(0.5 + pct / 45, 0.06, 0.94), 3);
  });
}

/**
 * Institutional Multi-Factor Strategy Scorer with 4-Pillar Pass-Gate Evaluation & 0-100 Score Ring.
 */
export function scoreQuantCandidate(
  fullMetrics: PythonBacktestMetrics,
  split: QuantSplitEvaluation,
  goal: QuantParsedGoal,
  gates: [QuantCriterionGate, QuantCriterionGate],
  recoveryFactor = 0,
): {
  score: number;
  score0to100: number;
  grade: QuantRobustnessGrade;
  passedGates: number;
  failedAtGate: 1 | 2 | 3 | 4 | null;
  failTag: string | null;
  passedAllGates: boolean;
  heldUpOutOfSample: boolean;
  meetsTargets: boolean;
  targetNotes: string[];
} {
  const trades = fullMetrics.totalTrades;
  if (trades <= 0) {
    return {
      score: -100,
      score0to100: 0,
      grade: 'C',
      passedGates: 0,
      failedAtGate: 1,
      failTag: 'No trades',
      passedAllGates: false,
      heldUpOutOfSample: false,
      meetsTargets: false,
      targetNotes: ['No trades triggered on current history'],
    };
  }

  // Evaluate 4-Pillar Gauntlet sequentially without IS/OOS data leakage:
  // Gate 1: Runs & minimum statistical activity (>= 3 trades)
  // Gate 2 & 3: Evaluated strictly on In-Sample (`evalMetrics`) when Unseen holdout is active
  // Gate 4: Never Seen Out-of-Sample verification (including ANY max_drawdown_pct gate!)
  const evalMetrics = split.enabled && split.inSampleMetrics && split.inSampleMetrics.totalTrades >= 2
    ? split.inSampleMetrics
    : fullMetrics;
  const evalRecoveryFactor =
    evalMetrics === fullMetrics
      ? recoveryFactor
      : evalMetrics.maxDrawdownPct > 0.05
        ? roundNum(clamp(evalMetrics.netProfitPct / evalMetrics.maxDrawdownPct, -10, 20), 2)
        : evalMetrics.netProfitPct > 0
          ? 5.0
          : 0;

  const g2 = evaluateCriterionGate(gates[0], evalMetrics, evalRecoveryFactor);
  const g3 = evaluateCriterionGate(gates[1], evalMetrics, evalRecoveryFactor);
  const ddGate = gates.find((g) => g.metric === 'max_drawdown_pct');

  const oos = split.outOfSampleMetrics;
  let heldUpOutOfSample = false;
  let gate4Pass = true;
  let gate4FailTag: string | null = null;

  if (split.enabled && split.unseenPct > 0) {
    if (!oos || oos.totalTrades === 0) {
      gate4Pass = false;
      gate4FailTag = 'Unseen 0 trades';
    } else if (oos.profitFactor < 1.0 || oos.netProfitPct <= 0) {
      gate4Pass = false;
      gate4FailTag = `Unseen PF ${oos.profitFactor.toFixed(2)}`;
    } else if (ddGate && oos.maxDrawdownPct > ddGate.threshold) {
      gate4Pass = false;
      gate4FailTag = `Unseen DD ${oos.maxDrawdownPct.toFixed(1)}%`;
    } else {
      gate4Pass = true;
      heldUpOutOfSample = true;
    }
  } else {
    heldUpOutOfSample = fullMetrics.profitFactor >= 1.2 && fullMetrics.netProfitPct > 0;
  }

  let passedGates = 1;
  let failedAtGate: 1 | 2 | 3 | 4 | null = null;
  let failTag: string | null = null;

  if (trades < 3) {
    passedGates = 0;
    failedAtGate = 1;
    failTag = `Only ${trades} trades`;
  } else if (!g2.passed) {
    passedGates = 1;
    failedAtGate = 2;
    failTag = g2.actualLabel;
  } else if (!g3.passed) {
    passedGates = 2;
    failedAtGate = 3;
    failTag = g3.actualLabel;
  } else if (!gate4Pass) {
    passedGates = 3;
    failedAtGate = 4;
    failTag = gate4FailTag || 'Unseen failed';
  } else {
    passedGates = 4;
    failedAtGate = null;
    failTag = null;
  }

  const passedAllGates = passedGates === 4;

  const cappedPf = clamp(fullMetrics.profitFactor, 0, 4.0);
  const cappedSharpe = clamp(fullMetrics.sharpeRatio, -3, 4.5);
  const netRet = clamp(fullMetrics.netProfitPct, -60, 120);
  const ddPenalty = fullMetrics.maxDrawdownPct * 1.45;

  let score =
    (cappedPf - 1.0) * 32 +
    cappedSharpe * 10 +
    netRet * 0.45 +
    (fullMetrics.winRatePct - 45) * 0.35 -
    ddPenalty;

  if (passedAllGates) score += 26;
  else score -= (4 - passedGates) * 9;

  if (trades < 4) score -= 24;
  else if (trades < 8) score -= 10;
  else if (trades >= 15) score += 6;

  if (split.enabled && oos && oos.totalTrades >= 2) {
    const oosPf = clamp(oos.profitFactor, 0, 3.8);
    score += (oosPf - 1.0) * 26;
    score += clamp(oos.netProfitPct, -40, 60) * 0.35;
    score -= oos.maxDrawdownPct * 0.7;
    if (evalMetrics.profitFactor >= 1.4 && oos.profitFactor < 0.85) {
      score -= 22;
    }
  }

  const targetNotes: string[] = [
    `${formatGateHeadline(gates[0])} (${g2.actualLabel})`,
    `${formatGateHeadline(gates[1])} (${g3.actualLabel})`,
  ];
  if (split.enabled && split.unseenPct > 0 && oos) {
    targetNotes.push(
      heldUpOutOfSample
        ? `Unseen ${split.unseenPct}% held up (PF ${oos.profitFactor.toFixed(2)})`
        : `Unseen ${split.unseenPct}% weak (${gate4FailTag || `PF ${oos.profitFactor.toFixed(2)}`})`,
    );
  }

  let meetsTargets = passedAllGates;
  if (goal.targetWinRatePct !== null && fullMetrics.winRatePct < goal.targetWinRatePct) {
    meetsTargets = false;
    targetNotes.push(`Win ${fullMetrics.winRatePct.toFixed(1)}% < ${goal.targetWinRatePct}%`);
  }

  // Calibrated 0..100 score ring (passing all 4 gates scores 78..100!)
  const rawRing = passedAllGates
    ? 76 + clamp((cappedPf - 1.1) * 14 + (heldUpOutOfSample ? 8 : 0) - fullMetrics.maxDrawdownPct * 0.35, 0, 24)
    : clamp(passedGates * 18 + clamp(cappedPf * 10, 0, 20) - fullMetrics.maxDrawdownPct * 0.5, 4, 74);
  const score0to100 = Math.round(clamp(rawRing, 0, 100));

  let grade: QuantRobustnessGrade = 'C';
  if (passedAllGates && heldUpOutOfSample && score0to100 >= 88) {
    grade = 'A+';
  } else if (passedAllGates || (fullMetrics.profitFactor >= 1.25 && fullMetrics.netProfitPct > 0 && trades >= 5)) {
    grade = 'A';
  } else if (fullMetrics.profitFactor >= 1.0 && trades >= 4) {
    grade = 'B';
  }

  return {
    score: roundNum(score, 2),
    score0to100,
    grade,
    passedGates,
    failedAtGate,
    failTag,
    passedAllGates,
    heldUpOutOfSample,
    meetsTargets,
    targetNotes,
  };
}

function yieldToUiFrame(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export async function runQuantAgentSession(
  options: QuantAgentRunOptions,
): Promise<QuantAgentRunReport> {
  const startedAtMs = Date.now();
  const reportId = `quant_${startedAtMs}_${Math.random().toString(36).slice(2, 6)}`;
  const initialCapital = Math.max(100, options.initialCapital ?? 100_000);
  const feeBps = Math.max(0, options.feeBps ?? 4);
  const slippageBps = Math.max(0, options.slippageBps ?? 2);
  const depth: QuantSearchDepth = options.depth || 'standard';
  const unseenPct = Math.round(clamp(options.unseenPct ?? 30, 0, 50));

  const candles = options.candles.filter(
    (c) =>
      c &&
      Number.isFinite(c.openTimeMs) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.close > 0,
  );

  const goal = parseQuantGoal(options.prompt, options.familyOverride, options.directionOverride);
  const gates: [QuantCriterionGate, QuantCriterionGate] =
    options.criteriaGates ?? getDefaultCriteriaGates(goal);
  const regime = analyzeMarketRegime(candles, options.symbol, options.timeframe);
  const steps: QuantProgressStep[] = [];
  const allAttempts: QuantGauntletAttempt[] = [];
  let passedCount = 0;
  let failedCount = 0;

  const emitProgress = (
    phase: QuantProgressSnapshot['phase'],
    testedCount: number,
    totalPlanned: number,
    best: QuantCandidateResult | null,
    latestAttempt: QuantGauntletAttempt | null = null,
  ) => {
    options.onProgress?.({
      phase,
      elapsedMs: Date.now() - startedAtMs,
      testedCount,
      totalPlanned,
      passedCount,
      failedCount,
      unseenPct,
      gates,
      recentAttempts: allAttempts.slice(-22),
      latestAttempt,
      bestSoFar: best,
      steps: steps.map((s) => ({ ...s })),
    });
  };

  const pushStep = (step: QuantProgressStep) => {
    const idx = steps.findIndex((s) => s.id === step.id);
    if (idx >= 0) steps[idx] = step;
    else steps.push(step);
  };

  if (candles.length < 30) {
    pushStep({
      id: 'regime',
      status: 'error',
      label: 'Insufficient chart history',
      detail: `Only ${candles.length} bars loaded for ${options.symbol} (${options.timeframe}). Need at least 30 bars.`,
    });
    emitProgress('completed', 0, 0, null);
    return {
      id: reportId,
      startedAtMs,
      completedAtMs: Date.now(),
      elapsedMs: Date.now() - startedAtMs,
      aborted: false,
      symbol: options.symbol,
      timeframe: options.timeframe,
      goal,
      regime,
      unseenPct,
      gates,
      totalTested: 0,
      passedCount: 0,
      failedCount: 0,
      validCandidatesCount: 0,
      winner: null,
      passingStrategies: [],
      leaderboard: [],
      allAttempts: [],
      steps,
      historyWarning: `Only ${candles.length} candles available. Load more chart history or switch timeframe.`,
      summaryText: `Need at least 30 candles to run Quant optimization on ${options.symbol}.`,
    };
  }

  pushStep({
    id: 'regime',
    status: 'done',
    label: `Analyzed ${options.symbol} (${options.timeframe})`,
    detail: `${candles.length} bars · ${regime.trendBias} (${regime.netChangePct >= 0 ? '+' : ''}${regime.netChangePct}%) · Avg ATR ${regime.avgAtrPct}%`,
  });
  emitProgress('analyzing', 0, 1, null);

  const blueprints: CandidateBlueprint[] = [];

  if (options.customCode && options.customCode.trim().length > 0) {
    blueprints.push({
      id: 'custom_seed',
      name: 'Custom Seed Strategy',
      family: 'custom_script',
      source: 'custom_seed',
      paramsSummary: 'Original / Auto-Repaired Logic',
      plainEnglishSummary: 'Custom user strategy validated and self-healed through the 4-gate gauntlet.',
      code: options.customCode.trim(),
    });
  }

  const promptSecurityBlocked = checkClientSecurityGuardrail(goal.rawPrompt).blocked;
  if (options.useAiSeed && options.callLlm && !promptSecurityBlocked && !options.signal?.aborted) {
    pushStep({
      id: 'ai_seed',
      status: 'running',
      label: 'Generating Gemini AI strategy seed...',
    });
    emitProgress('seeding', 0, 1, null);
    try {
      const safeGoalPrompt = sanitizeForQuantLlm(goal.rawPrompt, 1000);
      const seedPrompt =
        `Design a high-probability Insiderview Python-DSL backtest strategy for ${options.symbol} (${options.timeframe}).\n` +
        `Market Regime: ${regime.trendBias}, Net Change ${regime.netChangePct}%, Avg Bar ATR ${regime.avgAtrPct}%, Bars: ${candles.length}.\n` +
        `Trader Goal: ${safeGoalPrompt}\n` +
        `Direction: ${goal.direction}.\n` +
        `Pass Criteria: ${formatGateHeadline(gates[0])}, ${formatGateHeadline(gates[1])}, plus Unseen ${unseenPct}% holdout.\n` +
        `${QUANT_DSL_SYSTEM_GUIDE}\n` +
        `Return ONLY the strategy inside a \`\`\`python block.`;
      const seedResp = await options.callLlm(seedPrompt);
      if (!options.signal?.aborted) {
        const seedCode = seedResp.suggestedCode || extractPythonCodeBlock(seedResp.reply);
        if (seedCode) {
          blueprints.push({
            id: 'ai_seed',
            name: 'Gemini AI Seed Strategy',
            family: goal.family === 'auto_discover' ? 'custom_script' : goal.family,
            source: 'ai_seed',
            paramsSummary: 'AI-Architected + Self-Healed',
            plainEnglishSummary: 'Custom AI-designed strategy generated specifically for your prompt and market regime.',
            code: seedCode,
          });
          pushStep({
            id: 'ai_seed',
            status: 'done',
            label: 'Gemini AI strategy seed synthesized',
            detail: 'Queued for self-healing validation & risk optimization',
          });
        } else {
          pushStep({
            id: 'ai_seed',
            status: 'warn',
            label: 'Gemini seed skipped (no code block)',
            detail: 'Continuing with full Quant Backtest Loop',
          });
        }
      }
    } catch (err) {
      pushStep({
        id: 'ai_seed',
        status: 'warn',
        label: 'Gemini AI seed unavailable',
        detail: `${err instanceof Error ? err.message : 'Network error'} — continuing locally`,
      });
    }
  }

  if (goal.family !== 'custom_script') {
    const sweep = buildSweepBlueprints(goal, regime, depth);
    blueprints.push(...sweep);
  } else if (blueprints.length === 0) {
    pushStep({
      id: 'empty_custom_code',
      status: 'warn',
      label: 'No custom strategy code provided',
      detail: 'Paste Python-DSL strategy code in "Fix Custom Code" or switch Strategy Family to Auto-Discover.',
    });
  }

  const enableSplit = unseenPct > 0 && candles.length >= 90;
  const trainFrac = enableSplit ? clamp((100 - unseenPct) / 100, 0.5, 0.95) : 1;
  const splitIndex = enableSplit ? Math.floor(candles.length * trainFrac) : candles.length;
  const splitTimeMs =
    candles[Math.min(candles.length - 1, Math.max(0, splitIndex))]?.openTimeMs ?? regime.endTimeMs;
  const splitTimeSec = Math.floor(splitTimeMs / 1000);
  const inSampleBarsCount = enableSplit ? splitIndex : candles.length;
  const outOfSampleBarsCount = enableSplit ? Math.max(0, candles.length - splitIndex) : 0;

  pushStep({
    id: 'sweep',
    status: 'running',
    label: `Backtest Loop: ${blueprints.length} attempts queued`,
    detail: enableSplit
      ? `${100 - unseenPct}% Backtested (${inSampleBarsCount} bars) · ${unseenPct}% Never seen (${outOfSampleBarsCount} bars)`
      : `Full-sample evaluation (${candles.length} bars)`,
  });

  const evaluated: QuantCandidateResult[] = [];
  let bestSoFar: QuantCandidateResult | null = null;
  let testedCount = 0;
  let aborted = false;

  for (let i = 0; i < blueprints.length; i += 1) {
    if (options.signal?.aborted) {
      aborted = true;
      break;
    }

    const bp = blueprints[i];
    const attemptNumber = testedCount + 1;
    let finalCode = bp.code;
    let runResult: PythonScriptRunResponse;
    let repairLog: QuantRepairAttempt[] = [];

    if (bp.source === 'ai_seed' || bp.source === 'custom_seed') {
      pushStep({
        id: `repair_${bp.id}`,
        status: 'running',
        label: `Validating & self-healing ${bp.name}...`,
      });
      emitProgress('repairing', testedCount, blueprints.length, bestSoFar);

      const healed = await executeWithAutoRepair({
        code: bp.code,
        candles,
        symbol: options.symbol,
        timeframe: options.timeframe,
        initialCapital,
        feeBps,
        slippageBps,
        callLlm: options.useAiSeed ? options.callLlm : undefined,
        maxRepairRounds: 3,
        signal: options.signal,
      });
      if (options.signal?.aborted) {
        aborted = true;
        break;
      }
      finalCode = healed.code;
      runResult = healed.runResult;
      repairLog = healed.repairLog;

      pushStep({
        id: `repair_${bp.id}`,
        status: runResult.ok ? 'done' : 'warn',
        label:
          repairLog.length > 0
            ? runResult.ok
              ? `Self-healed ${bp.name} (${repairLog.length} fix${repairLog.length > 1 ? 'es' : ''})`
              : `Repair incomplete for ${bp.name}`
            : `Validated ${bp.name}`,
        detail:
          repairLog[repairLog.length - 1]?.fixSummary ||
          (runResult.ok ? `${runResult.backtest?.metrics.totalTrades ?? 0} trades executed` : runResult.error),
      });

      if (runResult.ok && runResult.backtest) {
        const riskVariants = buildCustomRiskVariants(finalCode, regime.avgAtrPct, 6, bp.id);
        if (riskVariants.length > 0) {
          blueprints.splice(i + 1, 0, ...riskVariants);
        }
      }
    } else {
      runResult = runLocalPythonStrategy({
        code: bp.code,
        candles,
        symbol: options.symbol,
        timeframe: options.timeframe,
        mode: 'backtest',
        initialCapital,
        feeBps,
        slippageBps,
      });
    }

    testedCount += 1;
    let latestAttempt: QuantGauntletAttempt;

    if (runResult.ok && runResult.backtest) {
      const fullMetrics = runResult.backtest.metrics;
      const { sortinoRatio, recoveryFactor } = computeExtraRiskMetrics(runResult);
      let split: QuantSplitEvaluation = {
        enabled: false,
        unseenPct,
        splitIndex,
        splitTimeMs,
        inSampleBars: candles.length,
        outOfSampleBars: 0,
        inSampleMetrics: null,
        outOfSampleMetrics: null,
      };

      if (enableSplit && fullMetrics.totalTrades >= 2) {
        const allTrades = runResult.backtest.trades;
        const isTrades = allTrades.filter((t) => (t.entryTimeSec || t.exitTimeSec) < splitTimeSec);
        const oosTrades = allTrades.filter((t) => (t.entryTimeSec || t.exitTimeSec) >= splitTimeSec);
        split = {
          enabled: true,
          unseenPct,
          splitIndex,
          splitTimeMs,
          inSampleBars: inSampleBarsCount,
          outOfSampleBars: outOfSampleBarsCount,
          inSampleMetrics: computeMetricsFromTradeSubset(isTrades, initialCapital),
          outOfSampleMetrics: computeMetricsFromTradeSubset(oosTrades, initialCapital),
        };
      }

      const scored = scoreQuantCandidate(fullMetrics, split, goal, gates, recoveryFactor);
      if (scored.passedAllGates) passedCount += 1;
      else failedCount += 1;

      latestAttempt = {
        attemptNumber,
        id: bp.id,
        name: bp.name,
        family: bp.family,
        passedGates: scored.passedGates,
        failedAtGate: scored.failedAtGate,
        failTag: scored.failTag,
        passedAll: scored.passedAllGates,
        score0to100: scored.score0to100,
        normalizedPath: buildNormalizedEquityPath(runResult, initialCapital, 26),
      };
      allAttempts.push(latestAttempt);

      const candidate: QuantCandidateResult = {
        id: bp.id,
        attemptNumber,
        rank: 0,
        name: bp.name,
        family: bp.family,
        source: bp.source,
        paramsSummary: bp.paramsSummary,
        plainEnglishSummary: bp.plainEnglishSummary,
        code: finalCode,
        score: scored.score,
        score0to100: scored.score0to100,
        grade: scored.grade,
        passedAllGates: scored.passedAllGates,
        heldUpOutOfSample: scored.heldUpOutOfSample,
        failedAtGate: scored.failedAtGate,
        failTag: scored.failTag,
        meetsTargets: scored.meetsTargets,
        targetNotes: scored.targetNotes,
        sortinoRatio,
        recoveryFactor,
        runResult,
        metrics: fullMetrics,
        split,
        repairLog,
      };
      evaluated.push(candidate);
      if (
        !bestSoFar ||
        (candidate.passedAllGates && !bestSoFar.passedAllGates) ||
        (candidate.passedAllGates === bestSoFar.passedAllGates && candidate.score > bestSoFar.score)
      ) {
        bestSoFar = candidate;
      }
    } else {
      failedCount += 1;
      latestAttempt = {
        attemptNumber,
        id: bp.id,
        name: bp.name,
        family: bp.family,
        passedGates: 0,
        failedAtGate: 1,
        failTag: 'Crashed',
        passedAll: false,
        score0to100: 0,
        normalizedPath: [0.5, 0.48, 0.42, 0.35],
      };
      allAttempts.push(latestAttempt);
    }

    // Yield every 2 iterations so the live 4-pillar Gauntlet animates smoothly!
    if (testedCount % 2 === 0 || testedCount === blueprints.length) {
      pushStep({
        id: 'sweep',
        status: 'running',
        label: `Attempt #${testedCount} / ${blueprints.length} · ${passedCount} passed · ${failedCount} failed`,
        detail: bestSoFar
          ? `Best so far: ${bestSoFar.name} (Score ${bestSoFar.score0to100}) · PF ${bestSoFar.metrics.profitFactor.toFixed(2)} · DD ${bestSoFar.metrics.maxDrawdownPct.toFixed(1)}%`
          : 'Scanning strategies through 4 criteria gates...',
      });
      emitProgress('optimizing', testedCount, blueprints.length, bestSoFar, latestAttempt);
      await yieldToUiFrame();
    }
  }

  evaluated.sort((a, b) => {
    if (a.passedAllGates !== b.passedAllGates) return a.passedAllGates ? -1 : 1;
    const aHasTrades = a.metrics.totalTrades > 0 ? 1 : 0;
    const bHasTrades = b.metrics.totalTrades > 0 ? 1 : 0;
    if (aHasTrades !== bHasTrades) return bHasTrades - aHasTrades;
    return b.score - a.score;
  });

  const ranked = evaluated.map((c, idx) => ({ ...c, rank: idx + 1 }));
  const validCandidates = ranked.filter((c) => c.metrics.totalTrades > 0);
  const strictPassers = validCandidates.filter((c) => c.passedAllGates);
  const leaderboard = (validCandidates.length > 0 ? validCandidates : ranked).slice(0, 6);
  const passingStrategies = (strictPassers.length > 0 ? strictPassers : leaderboard).slice(0, 5);
  const winner = passingStrategies[0] ?? leaderboard[0] ?? null;

  pushStep({
    id: 'sweep',
    status: aborted ? 'warn' : 'done',
    label: aborted
      ? `Stopped early after ${testedCount} attempts`
      : `Loop complete: ${testedCount} attempts · ${passedCount} passed · ${failedCount} failed`,
    detail: `${validCandidates.length} strategies executed active trades`,
  });

  if (winner) {
    pushStep({
      id: 'winner',
      status: winner.passedAllGates ? 'done' : 'warn',
      label: winner.passedAllGates
        ? `Passed all 4 gates [${winner.score0to100}/100]: ${winner.name}`
        : `Best candidate [${winner.score0to100}/100]: ${winner.name}`,
      detail: `PF ${winner.metrics.profitFactor.toFixed(2)} · Net ${winner.metrics.netProfitPct >= 0 ? '+' : ''}${winner.metrics.netProfitPct.toFixed(2)}% · Win ${winner.metrics.winRatePct.toFixed(1)}% · Max DD ${winner.metrics.maxDrawdownPct.toFixed(1)}%`,
    });
  }

  const completedAtMs = Date.now();
  const elapsedMs = completedAtMs - startedAtMs;
  const historyWarning =
    candles.length < 180
      ? `Tested on ${candles.length} bars. Click "Deeper Bars" for stronger Unseen Out-of-Sample proof (300+ bars recommended).`
      : null;

  const summaryText = winner
    ? `Quant 2.0 tested ${testedCount} attempts (${passedCount} passed all 4 gates) on ${options.symbol} (${options.timeframe}) in ${(elapsedMs / 1000).toFixed(2)}s. Winner: ${winner.name} (${winner.score0to100}/100).`
    : `Quant 2.0 tested ${testedCount} attempts on ${options.symbol} (${options.timeframe}) with no qualifying trades.`;

  emitProgress(aborted ? 'aborted' : 'completed', testedCount, blueprints.length, winner);

  return {
    id: reportId,
    startedAtMs,
    completedAtMs,
    elapsedMs,
    aborted,
    symbol: options.symbol,
    timeframe: options.timeframe,
    goal,
    regime,
    unseenPct,
    gates,
    totalTested: testedCount,
    passedCount,
    failedCount,
    validCandidatesCount: validCandidates.length,
    winner,
    passingStrategies,
    leaderboard,
    allAttempts,
    steps,
    historyWarning,
    summaryText,
  };
}
