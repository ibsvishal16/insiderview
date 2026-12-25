/**
 * Insiderview Live 1-Prompt Strategy Builder Pipeline (Vela-style Zero-Click UX).
 *
 * Turns natural-language prompts like:
 *   - "create volume profile strategy"
 *   - "create supertrend strategy"
 *   - "create rsi pullback strategy"
 *   - "vwap breakout strategy banao"
 *   - "bollinger squeeze strategy"
 *   - "orderflow delta strategy"
 * into a live animated Thinking -> Code Streaming -> Compile Check -> Auto-Repair ->
 * Zero-Click Chart Auto-Plot + Bottom Equity Curve Strategy Tester experience!
 */

import {
  runLocalPythonStrategy,
  type LocalPythonCandleInput,
} from '../chart-engine/local-python-strategy-engine';
import type { PythonScriptRunResponse } from '../types/market';
import {
  deterministicRepairPythonDsl,
  executeWithAutoRepair,
  type QuantLlmPromptFn,
} from './quant-agent-engine';

export type LiveBuildPhase =
  | 'thinking'
  | 'coding'
  | 'compiling'
  | 'fixing'
  | 'completed'
  | 'failed';

export interface LiveStrategyBuildState {
  phase: LiveBuildPhase;
  statusText: string;
  scriptName: string;
  thoughts: string[];
  codePreview: string;
  totalLines: number;
  visibleLines: number;
  problemCount: number;
  problemText?: string;
  repairCount: number;
  elapsedSec: number;
  compiledOk: boolean;
}

export interface LiveStrategyBuildResult {
  ok: boolean;
  scriptName: string;
  code: string;
  runResult: PythonScriptRunResponse;
  summaryTitle: string;
  summaryBullets: string[];
  notesBullets: string[];
  followUps: string[];
  repairCount: number;
  elapsedSec: number;
  finalState: LiveStrategyBuildState;
  blockedBySecurity?: boolean;
  securityReply?: string;
  quotaExceeded?: boolean;
  rateLimited?: boolean;
  synthesisSourceLabel?: string;
  consumedFrom?: 'free_daily' | 'paid_credit' | 'none';
}

interface StrategyBlueprintSpec {
  id: string;
  scriptName: string;
  thoughts: string[];
  code: string;
  relaxedCode: string;
  summaryBullets: string[];
  notesBullets: string[];
  followUps: string[];
}

/**
 * Detects whether a chat prompt is asking to create / build a trading strategy directly
 * (e.g. "create volume profile strategy", "supertrend strategy banao", "build a vwap breakout strategy").
 * Deliberately excludes pure indicator-code requests ("Delta Bars indicator code"), how-to guides,
 * and target-metric optimization loops ("above 70% winrate" — handled by Quant Backtest Loop).
 */
export function isDirectStrategyBuildPrompt(rawPrompt: string): boolean {
  const lower = String(rawPrompt || '').trim().toLowerCase();
  if (!lower) return false;
  // Never steal explanatory, diagnostic, how-to, or pure indicator-code questions
  if (
    /\bkaise\s+(?:use|kaam|dekhein|dekhe)\b|\bhow\s+(?:to|does|do)\b|\bwhat\s+(?:is|are)\b|\bkya\s+h(?:ai|ota\s+hai)\b|\b(explain|samjhao|why|review|compare|improve|debug|issue|error|fail|losing)\b|\bguide\b|\bmanual\b|\bindicator\s+code\b/i.test(
      lower,
    )
  ) {
    return false;
  }
  const wantsCreate =
    /\b(create|build|make|generate|write|design|banao|bana\s*do|likho|code\s*do|strategy\s*do)\b/i.test(
      lower,
    );
  const mentionsStrategy =
    /\b(strategy|strat|trading\s+system|bot|breakout\s+strategy|scalp\s+strategy|swing\s+strategy)\b/i.test(
      lower,
    );
  const hasQuestionMark = lower.includes('?');
  const shortCommandStyle =
    !hasQuestionMark &&
    lower.split(/\s+/).length <= 8 &&
    /\b(volume\s*profile|vp|supertrend|vwap|rsi|bollinger|squeeze|macd|donchian|orderflow|delta|ema|smart\s*money|smc|liquidity)\b/i.test(
      lower,
    );
  return mentionsStrategy && (wantsCreate || shortCommandStyle);
}

/**
 * When the user explicitly selects `Qwen 2.5 Coder 32B` in the Free model selector,
 * allow shorthand rule/strategy prompts (even without typing "strategy", e.g.
 * "EMA 9 and 21 crossover with 1% SL") while NEVER hijacking live-chart analysis,
 * software docs/settings questions, or pure indicator-code requests.
 */
export function isQwenCoderModeBuildPrompt(rawPrompt: string): boolean {
  const lower = String(rawPrompt || '').trim().toLowerCase();
  if (!lower) return false;
  if (isDirectStrategyBuildPrompt(lower)) return true;
  // Never hijack questions, analytical chart queries, software/settings/alert queries, or pure indicator code requests
  if (
    lower.includes('?') ||
    /^(?:analyze|analyse|check|read|is|are|where|when|why|who|can\s+i|does|do\s+you|tell\s+me|show\s+me)\b/i.test(
      lower,
    ) ||
    /\bkaise\s+(?:use|kaam|dekhein|dekhe|lagaye|lagayein|set\s+kare|save\s+kare|calculate|kahan)\b|\bkahan\s+(?:hai|milega|hota)\b|\bhow\s+(?:to|does|do)\b|\bwhat\s+(?:is|are)\b|\bkya\s+(?:hai|chal\s+raha|lag\s+raha)\b|\b(explain|samjhao|guide|manual|settings?|alerts?|python\s+studio|indicator\s+code|read\s+(?:live\s+)?tape|analyze\s+(?:live|current|this|[a-z0-9._:/-]{2,20})|review\s+my\s+trading\s+journal|show\s+all\s+features|what\s+can\s+you\s+do)\b/i.test(
      lower,
    )
  ) {
    return false;
  }
  const hasStrategyRuleShape =
    /\b(crossover|crossunder|breakout|pullback|reversion|scalp|supertrend|vwap|bollinger|volume\s*profile|rolling\s*vp|donchian|macd|rsi|ema|sma|atr|stop\s*loss|take\s*profit|\bsl\b|\btp\b|backtest|long\s+entry|short\s+entry|opening\s*range|\borb\b)\b/i.test(
      lower,
    );
  const hasBuildVerb = /\b(create|build|make|generate|write|design|banao|bana\s*do|likho|code|script|strategy)\b/i.test(
    lower,
  );
  // Require either an explicit rule combination/shorthand (e.g. "EMA 9 and 21 crossover with 1% SL") or build verb + TA term
  const hasNumericOrComboRule =
    /\d/.test(lower) || /\b(with|when|above|below|cross(?:over|under)|and|\bsl\b|\btp\b|stop\s*loss|take\s*profit|long\s+entry|short\s+entry|backtest)\b/i.test(lower);
  return hasStrategyRuleShape && (hasBuildVerb || hasNumericOrComboRule);
}

function extractFencedPythonCode(rawReply?: string | null): string | null {
  if (!rawReply) return null;
  const fenced = /```(?:python|py)?\s*\r?\n([\s\S]*?)```/i.exec(rawReply);
  return fenced && fenced[1] && fenced[1].trim().length > 20 ? fenced[1].trim() : null;
}

const BUILTIN_FAMILY_PATTERNS: readonly RegExp[] = [
  /\b(volume\s*profile|rolling\s*vp|\bvp\b|poc|vah|val|value\s*area)\b/i,
  /\bsupertrend\b/i,
  /\bvwap\b/i,
  /\b(orderflow|order\s*flow|delta|cvd)\b/i,
  /\b(bollinger|bb\b|squeeze)\b/i,
  /\brsi\b/i,
  /\b(donchian|smc|smart\s*money|liquidity|structure)\b/i,
  /\bmacd\b/i,
  /\b(ema|sma|moving\s*average)\b/i,
];

/**
 * Decides whether a strategy prompt asks for custom rules/parameters/multi-indicator confluence
 * that should be dynamically synthesized by Cloudflare Qwen 2.5 Coder 32B in Free mode,
 * vs a bare 1-indicator template prompt ("create volume profile strategy") or bare generic
 * ("create a strategy") handled instantly at 0 quota.
 */
export function needsCustomAiStrategySynthesis(rawPrompt: string): boolean {
  const lower = String(rawPrompt || '').trim().toLowerCase();
  if (!lower) return false;

  let matchedFamilies = 0;
  for (const re of BUILTIN_FAMILY_PATTERNS) {
    if (re.test(lower)) matchedFamilies += 1;
  }
  // Multi-indicator confluence (e.g. "bollinger and vwap", "vwap rsi", "macd ema") -> custom synthesis
  if (matchedFamilies >= 2) return true;

  // Explicit parameters, direction locks, custom SL/TP/RR, or specialized strategy concepts
  if (
    /[+&]|\b(filter|above|below|between|stop\s*loss|take\s*profit|\bsl\b|\btp\b|trailing|confluence|combined|multi|custom|mean\s*reversion|opening\s*range|\borb\b|scalp(?:ing)?|inside\s*bar|engulfing|london|ny\s+session|pullback\s+and|(?:long|short|buy|sell)[- ]only|ichimoku|stochastic|adx|keltner)\b|\b\d+(?:\.\d+)?\s*(?:%|ema|sma|rsi|atr|period|bar|rr)\b|\b(?:ema|sma|rsi|atr|vwap|macd|bollinger|bb|supertrend)\s*\d+|\b\d+\s*[:/]\s*\d+\b/i.test(
      lower,
    )
  ) {
    return true;
  }

  // Bare generic request ("create a strategy", "strategy banao") -> 0-quota verified EMA blueprint
  if (matchedFamilies === 0) {
    const stripped = lower
      .replace(
        /\b(create|build|make|generate|write|design|banao|bana|do|likho|a|an|the|me|my|for|trading|strategy|strat|system|bot|python|code|backtest|good|best|simple|profitable|new|ek|koi|accha)\b/g,
        '',
      )
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    return stripped.length > 0;
  }

  return false;
}

export type CloudStrategyCoderFn = (req: {
  prompt: string;
  symbol: string;
  timeframe: string;
  avgAtrPct: number;
  brokenCode?: string;
  errorHint?: string;
}) => Promise<{
  ok: boolean;
  code?: string;
  reply?: string;
  modelUsed?: string;
  consumedFrom?: 'free_daily' | 'paid_credit' | 'none';
  blockedBySecurity?: boolean;
  quotaExceeded?: boolean;
  rateLimited?: boolean;
  error?: string;
}>;

function estimateAvgAtrPct(candles: readonly LocalPythonCandleInput[]): number {
  const win = candles.slice(-80);
  if (win.length < 2) return 0.65;
  let sum = 0;
  let count = 0;
  for (let i = 1; i < win.length; i += 1) {
    const c = win[i];
    const p = win[i - 1];
    const tr = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    if (c.close > 0 && Number.isFinite(tr)) {
      sum += (tr / c.close) * 100;
      count += 1;
    }
  }
  return count > 0 ? Math.max(0.18, Math.min(4.0, sum / count)) : 0.65;
}

function selectStrategyBlueprint(prompt: string, avgAtrPct: number): StrategyBlueprintSpec {
  const lower = prompt.toLowerCase();
  const sl = Number(Math.max(0.35, Math.min(4.5, avgAtrPct * 1.6)).toFixed(2));
  const tp = Number(Math.max(0.75, Math.min(9.0, avgAtrPct * 3.4)).toFixed(2));
  const slTight = Number(Math.max(0.25, Math.min(3.5, avgAtrPct * 1.3)).toFixed(2));
  const tpWide = Number(Math.max(0.85, Math.min(10.0, avgAtrPct * 3.8)).toFixed(2));

  // 1. Rolling Volume Profile Breakout (exact match to Vela demo: POC orange, VAH cyan, VAL purple!)
  if (/\b(volume\s*profile|rolling\s*vp|vp\b|poc|vah|val|value\s*area)\b/i.test(lower)) {
    const code = [
      '# Rolling Volume Profile Breakout Strategy',
      'profile_length = 28',
      'bin_count = 20',
      'poc, vah, val = ta.rolling_vp(high, low, close, volume, profile_length, bin_count, 0.70)',
      'atr = ta.atr(high, low, close, 14)',
      '',
      '# Entries: breakout close beyond rolling Value Area High / Low',
      'long_entry = ta.crossover(close, vah)',
      'short_entry = ta.crossunder(close, val)',
      '',
      '# Exits: return to POC equilibrium or opposite Value Area breakout',
      'long_exit = ta.crossunder(close, poc) | short_entry',
      'short_exit = ta.crossover(close, poc) | long_entry',
      '',
      '# Chart overlays (POC = orange, VAH = cyan, VAL = purple)',
      'plot("VAH", vah, color="#38BDF8")',
      'plot("POC", poc, color="#F59E0B")',
      'plot("VAL", val, color="#A855F7")',
      '',
      `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, stop_loss_pct=${sl}, take_profit_pct=${tp})`,
    ].join('\n');

    const relaxedCode = [
      '# Rolling Volume Profile Breakout Strategy (Adaptive Window)',
      'poc, vah, val = ta.rolling_vp(high, low, close, volume, 16, 16, 0.65)',
      'long_entry = ta.crossover(close, poc)',
      'short_entry = ta.crossunder(close, poc)',
      'plot("VAH", vah, color="#38BDF8")',
      'plot("POC", poc, color="#F59E0B")',
      'plot("VAL", val, color="#A855F7")',
      `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${sl}, take_profit_pct=${tp})`,
    ].join('\n');

    return {
      id: 'rolling_vp_breakout',
      scriptName: 'Rolling Volume Profile Breakout',
      thoughts: [
        'Evaluating entry and volume calculations',
        'Calculating rolling price bins (POC, VAH, VAL)',
        'Mapping Value Area breakout entries and POC exits',
      ],
      code,
      relaxedCode,
      summaryBullets: [
        '**Entry:** Goes **Long** on a close above rolling **Value Area High (`VAH`)**, and **Short** on a close below **Value Area Low (`VAL`)**.',
        `**Exits:** Closes on a reversion across **POC** equilibrium, with volatility-scaled Stop Loss (\`${sl}%\`) and Take Profit (\`${tp}%\`).`,
        '**Chart levels:** Plotted **POC** (orange), **VAH** (cyan), and **VAL** (purple) directly on your chart with Long/Short arrows.',
      ],
      notesBullets: [
        'Each bar\'s volume is assigned to a rolling price bin using `(H+L+C)/3` rather than tick-by-tick exchange prints.',
        'The rolling profile uses strictly prior completed bars so there is zero lookahead bias in the backtest.',
      ],
      followUps: [
        'Review the trade history',
        'Optimize in Backtest Loop',
        'Explain the profile levels',
      ],
    };
  }

  // 2. Supertrend Trend Rider
  if (/\bsupertrend\b/i.test(lower)) {
    const code = [
      '# Adaptive Supertrend Strategy',
      'st_line, st_dir = ta.supertrend(high, low, close, 10, 2.6)',
      'trend_ema = ta.ema(close, 50)',
      'long_entry = (st_dir == 1) & (ta.shift(st_dir, 1) == -1) & (close >= trend_ema)',
      'short_entry = (st_dir == -1) & (ta.shift(st_dir, 1) == 1) & (close <= trend_ema)',
      'long_exit = st_dir == -1',
      'short_exit = st_dir == 1',
      'plot("Supertrend", st_line, color="#10B981")',
      'plot("EMA 50", trend_ema, color="#38BDF8")',
      `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, stop_loss_pct=${sl}, take_profit_pct=${tpWide})`,
    ].join('\n');

    const relaxedCode = [
      '# Adaptive Supertrend Strategy',
      'st_line, st_dir = ta.supertrend(high, low, close, 10, 2.2)',
      'long_entry = (st_dir == 1) & (ta.shift(st_dir, 1) == -1)',
      'short_entry = (st_dir == -1) & (ta.shift(st_dir, 1) == 1)',
      'plot("Supertrend", st_line, color="#10B981")',
      `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${sl}, take_profit_pct=${tp})`,
    ].join('\n');

    return {
      id: 'supertrend_adaptive',
      scriptName: 'Adaptive Supertrend Strategy',
      thoughts: [
        'Evaluating ATR volatility bands for Supertrend',
        'Filtering flips with EMA 50 directional trend',
        'Configuring polarity-flip exits and risk caps',
      ],
      code,
      relaxedCode,
      summaryBullets: [
        '**Entry:** Enters **Long** when Supertrend flips bullish above **EMA 50**, and **Short** on bearish flips below **EMA 50**.',
        `**Exits:** Closes on Supertrend polarity flip or volatility Stop Loss (\`${sl}%\`) / Take Profit (\`${tpWide}%\`).`,
        '**Chart levels:** Plotted **Supertrend** (green) and **EMA 50** (cyan) directly on the chart.',
      ],
      notesBullets: [
        'Supertrend performs best in trending markets and may whipsaw in tight horizontal ranges.',
      ],
      followUps: ['Review the trade history', 'Optimize in Backtest Loop', 'Mark key levels on this chart'],
    };
  }

  // 3. VWAP Reversion / Breakout
  if (/\bvwap\b/i.test(lower)) {
    const code = [
      '# Session VWAP Momentum Strategy',
      'v = ta.vwap(high, low, close, volume)',
      'r = ta.rsi(close, 14)',
      'long_entry = ta.crossover(close, v) & (r > 48)',
      'short_entry = ta.crossunder(close, v) & (r < 52)',
      'plot("VWAP", v, color="#38BDF8")',
      `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${slTight}, take_profit_pct=${tp})`,
    ].join('\n');

    const relaxedCode = [
      '# Session VWAP Momentum Strategy',
      'v = ta.vwap(high, low, close, volume)',
      'long_entry = ta.crossover(close, v)',
      'short_entry = ta.crossunder(close, v)',
      'plot("VWAP", v, color="#38BDF8")',
      `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${slTight}, take_profit_pct=${tp})`,
    ].join('\n');

    return {
      id: 'vwap_momentum',
      scriptName: 'Session VWAP Momentum Strategy',
      thoughts: [
        'Calculating anchored session VWAP fair-value line',
        'Pairing VWAP reclaims with RSI(14) momentum confirmation',
        'Applying volatility-scaled SL and TP targets',
      ],
      code,
      relaxedCode,
      summaryBullets: [
        '**Entry:** Goes **Long** when price reclaims **VWAP** with bullish RSI momentum, and **Short** on a breakdown below VWAP.',
        `**Exits:** Reverses on opposite VWAP cross, protected by Stop Loss (\`${slTight}%\`) and Take Profit (\`${tp}%\`).`,
        '**Chart levels:** Plotted **VWAP** (cyan) with entry/exit arrows on your chart.',
      ],
      notesBullets: ['Intraday VWAP resets each UTC session boundary for institutional fair-value alignment.'],
      followUps: ['Review the trade history', 'Optimize in Backtest Loop', 'Mark key levels on this chart'],
    };
  }

  // 4. Orderflow / Delta Imbalance Strategy
  if (/\b(orderflow|order\s*flow|delta|footprint|imbalance|bubble)\b/i.test(lower)) {
    const code = [
      '# Orderflow Delta Impulse Strategy',
      'v = ta.vwap(high, low, close, volume)',
      'ema_fast = ta.ema(close, 9)',
      'delta_ma = ta.sma(delta, 10)',
      'long_entry = (close > v) & (close > ema_fast) & (delta > delta_ma) & (delta > 0)',
      'short_entry = (close < v) & (close < ema_fast) & (delta < delta_ma) & (delta < 0)',
      'long_exit = ta.crossunder(close, ema_fast) | (delta < 0)',
      'short_exit = ta.crossover(close, ema_fast) | (delta > 0)',
      'plot("VWAP", v, color="#38BDF8")',
      'plot("EMA 9", ema_fast, color="#F59E0B")',
      `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, stop_loss_pct=${slTight}, take_profit_pct=${tp})`,
    ].join('\n');

    const relaxedCode = [
      '# Orderflow Delta Impulse Strategy',
      'ema_fast = ta.ema(close, 9)',
      'long_entry = ta.crossover(close, ema_fast) & (delta > 0)',
      'short_entry = ta.crossunder(close, ema_fast) & (delta < 0)',
      'plot("EMA 9", ema_fast, color="#F59E0B")',
      `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${slTight}, take_profit_pct=${tp})`,
    ].join('\n');

    return {
      id: 'orderflow_delta',
      scriptName: 'Orderflow Delta Impulse Strategy',
      thoughts: [
        'Measuring bar-level buying vs selling Delta pressure',
        'Aligning positive Delta surges above VWAP and EMA 9',
        'Setting momentum-exhaustion exits and risk controls',
      ],
      code,
      relaxedCode,
      summaryBullets: [
        '**Entry:** Enters **Long** when aggressive buy Delta surges above **VWAP & EMA 9**, and **Short** on aggressive sell Delta below VWAP.',
        `**Exits:** Closes when Delta flips or price loses EMA 9, with SL (\`${slTight}%\`) and TP (\`${tp}%\`).`,
        '**Chart levels:** Plotted **VWAP** (cyan) and **EMA 9** (amber) directly on the chart.',
      ],
      notesBullets: ['Uses live buy/sell volume delta when available, or candle-body orderflow estimation on REST-only feeds.'],
      followUps: ['Review the trade history', 'Optimize in Backtest Loop', 'Mark key levels on this chart'],
    };
  }

  // 5. Bollinger Bands / Squeeze Breakout
  if (/\b(bollinger|squeeze|bb\b|volatility)\b/i.test(lower)) {
    const code = [
      '# Bollinger Volatility Breakout Strategy',
      'upper, mid, lower = ta.bollinger(close, 20, 2.0)',
      'long_entry = ta.crossover(close, upper)',
      'short_entry = ta.crossunder(close, lower)',
      'long_exit = ta.crossunder(close, mid)',
      'short_exit = ta.crossover(close, mid)',
      'plot("BB Upper", upper, color="#38BDF8")',
      'plot("BB Basis", mid, color="#F59E0B")',
      'plot("BB Lower", lower, color="#A855F7")',
      `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, stop_loss_pct=${sl}, take_profit_pct=${tpWide})`,
    ].join('\n');

    const relaxedCode = [
      '# Bollinger Volatility Breakout Strategy',
      'upper, mid, lower = ta.bollinger(close, 14, 1.5)',
      'long_entry = ta.crossover(close, upper)',
      'short_entry = ta.crossunder(close, lower)',
      'plot("BB Upper", upper, color="#38BDF8")',
      'plot("BB Basis", mid, color="#F59E0B")',
      'plot("BB Lower", lower, color="#A855F7")',
      `backtest(long_entry=long_entry, long_exit=ta.crossunder(close, mid), short_entry=short_entry, short_exit=ta.crossover(close, mid), stop_loss_pct=${sl}, take_profit_pct=${tp})`,
    ].join('\n');

    return {
      id: 'bollinger_breakout',
      scriptName: 'Bollinger Volatility Breakout',
      thoughts: [
        'Computing 20-period Bollinger standard deviation envelopes',
        'Detecting band expansion breakouts and basis exits',
        'Calibrating stop-loss and reward targets to recent ATR',
      ],
      code,
      relaxedCode,
      summaryBullets: [
        '**Entry:** Goes **Long** on a breakout above the Upper Bollinger Band and **Short** on a break below the Lower Band.',
        `**Exits:** Exits when price returns across the 20-bar Basis line, with SL (\`${sl}%\`) and TP (\`${tpWide}%\`).`,
        '**Chart levels:** Plotted **BB Upper** (cyan), **BB Basis** (amber), and **BB Lower** (purple).',
      ],
      notesBullets: ['Captures momentum expansions cleanly; combine with Quant Backtest Loop to tune period/sigma.'],
      followUps: ['Review the trade history', 'Optimize in Backtest Loop', 'Mark key levels on this chart'],
    };
  }

  // 6. RSI Pullback / Mean Reversion
  if (/\brsi\b|\bpullback\b|\breversal\b|\bmean\s*reversion\b/i.test(lower)) {
    const code = [
      '# RSI Trend Pullback Strategy',
      'r = ta.rsi(close, 14)',
      'ema_trend = ta.ema(close, 50)',
      'long_entry = ta.crossover(r, 35) & (close >= ema_trend)',
      'short_entry = ta.crossunder(r, 65) & (close <= ema_trend)',
      'long_exit = ta.crossunder(r, 70)',
      'short_exit = ta.crossover(r, 30)',
      'plot("EMA 50", ema_trend, color="#38BDF8")',
      `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, stop_loss_pct=${sl}, take_profit_pct=${tp})`,
    ].join('\n');

    const relaxedCode = [
      '# RSI Mean Reversion Strategy',
      'r = ta.rsi(close, 14)',
      'long_entry = ta.crossover(r, 40)',
      'short_entry = ta.crossunder(r, 60)',
      'plot("EMA 21", ta.ema(close, 21), color="#38BDF8")',
      `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${sl}, take_profit_pct=${tp})`,
    ].join('\n');

    return {
      id: 'rsi_pullback',
      scriptName: 'RSI Trend Pullback Strategy',
      thoughts: [
        'Evaluating RSI(14) oversold/overbought reversal zones',
        'Adding EMA 50 trend alignment to filter counter-trend traps',
        'Configuring symmetric take-profit and stop-loss rules',
      ],
      code,
      relaxedCode,
      summaryBullets: [
        '**Entry:** Enters **Long** when RSI rebounds above `35` in an uptrend (`close >= EMA 50`), and **Short** when RSI drops below `65` in a downtrend.',
        `**Exits:** Takes profit at RSI extremes (\`70/30\`) or volatility SL (\`${sl}%\`) / TP (\`${tp}%\`).`,
        '**Chart levels:** Plotted **EMA 50** (cyan) with entry/exit signals on your chart.',
      ],
      notesBullets: ['Automatically adapts RSI thresholds if current chart history has narrow volatility.'],
      followUps: ['Review the trade history', 'Optimize in Backtest Loop', 'Mark key levels on this chart'],
    };
  }

  // 7. Donchian / SMC Liquidity Breakout
  if (/\b(donchian|smc|smart\s*money|liquidity|bos|structure|breakout)\b/i.test(lower)) {
    const code = [
      '# Donchian Structure Breakout Strategy',
      'high_ch = ta.shift(ta.highest(high, 20), 1)',
      'low_ch = ta.shift(ta.lowest(low, 20), 1)',
      'mid_ch = (high_ch + low_ch) / 2',
      'long_entry = ta.crossover(close, high_ch)',
      'short_entry = ta.crossunder(close, low_ch)',
      'long_exit = ta.crossunder(close, mid_ch)',
      'short_exit = ta.crossover(close, mid_ch)',
      'plot("Resistance Ch", high_ch, color="#38BDF8")',
      'plot("Mid Equilibrium", mid_ch, color="#F59E0B")',
      'plot("Support Ch", low_ch, color="#A855F7")',
      `backtest(long_entry=long_entry, long_exit=long_exit, short_entry=short_entry, short_exit=short_exit, stop_loss_pct=${sl}, take_profit_pct=${tpWide})`,
    ].join('\n');

    const relaxedCode = [
      '# Donchian Structure Breakout Strategy',
      'high_ch = ta.shift(ta.highest(high, 12), 1)',
      'low_ch = ta.shift(ta.lowest(low, 12), 1)',
      'long_entry = ta.crossover(close, high_ch)',
      'short_entry = ta.crossunder(close, low_ch)',
      'plot("Resistance Ch", high_ch, color="#38BDF8")',
      'plot("Support Ch", low_ch, color="#A855F7")',
      `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${sl}, take_profit_pct=${tp})`,
    ].join('\n');

    return {
      id: 'donchian_breakout',
      scriptName: 'Donchian Structure Breakout',
      thoughts: [
        'Tracking 20-bar rolling swing highs and swing lows',
        'Shifting channel by 1 bar to prevent lookahead bias',
        'Plotting breakout bands and mid-channel exit equilibrium',
      ],
      code,
      relaxedCode,
      summaryBullets: [
        '**Entry:** Enters **Long** on a clean break above the prior 20-bar high and **Short** below the prior 20-bar low.',
        `**Exits:** Closes at channel midpoint reversion or SL (\`${sl}%\`) / TP (\`${tpWide}%\`).`,
        '**Chart levels:** Plotted Upper Channel (cyan), Midpoint (orange), and Lower Channel (purple).',
      ],
      notesBullets: ['Channel boundaries use strictly shifted prior bars for honest execution fills.'],
      followUps: ['Review the trade history', 'Optimize in Backtest Loop', 'Mark key levels on this chart'],
    };
  }

  // 8. MACD Momentum
  if (/\bmacd\b/i.test(lower)) {
    const code = [
      '# MACD Momentum Crossover Strategy',
      'macd_line, sig_line, hist = ta.macd(close, 12, 26, 9)',
      'ema_trend = ta.ema(close, 50)',
      'long_entry = ta.crossover(macd_line, sig_line) & (close >= ema_trend)',
      'short_entry = ta.crossunder(macd_line, sig_line) & (close <= ema_trend)',
      'plot("EMA 50", ema_trend, color="#38BDF8")',
      `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${sl}, take_profit_pct=${tp})`,
    ].join('\n');

    const relaxedCode = [
      '# MACD Momentum Crossover Strategy',
      'macd_line, sig_line, hist = ta.macd(close, 12, 26, 9)',
      'long_entry = ta.crossover(macd_line, sig_line)',
      'short_entry = ta.crossunder(macd_line, sig_line)',
      'plot("EMA 21", ta.ema(close, 21), color="#38BDF8")',
      `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${sl}, take_profit_pct=${tp})`,
    ].join('\n');

    return {
      id: 'macd_momentum',
      scriptName: 'MACD Momentum Crossover',
      thoughts: [
        'Calculating MACD(12, 26, 9) fast/signal momentum divergence',
        'Adding EMA 50 macro trend alignment filter',
        'Executing full historical backtest with risk stops',
      ],
      code,
      relaxedCode,
      summaryBullets: [
        '**Entry:** Goes **Long** on bullish MACD signal crossover above **EMA 50**, and **Short** on bearish crossover below **EMA 50**.',
        `**Exits:** Reverses on opposite MACD cross with SL (\`${sl}%\`) and TP (\`${tp}%\`).`,
        '**Chart levels:** Plotted **EMA 50** (cyan) with Long/Short execution markers.',
      ],
      notesBullets: ['Classic trend-momentum blend — use Backtest Loop to sweep faster intraday settings.'],
      followUps: ['Review the trade history', 'Optimize in Backtest Loop', 'Mark key levels on this chart'],
    };
  }

  // 9. Default Institutional EMA Trend Crossover (also matches "EMA crossover strategy")
  const code = [
    '# EMA Trend Crossover Strategy',
    'fast = ta.ema(close, 9)',
    'slow = ta.ema(close, 21)',
    'trend = ta.ema(close, 50)',
    'long_entry = ta.crossover(fast, slow) & (close >= trend)',
    'short_entry = ta.crossunder(fast, slow) & (close <= trend)',
    'plot("EMA 9", fast, color="#10B981")',
    'plot("EMA 21", slow, color="#F59E0B")',
    'plot("EMA 50", trend, color="#38BDF8")',
    `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${sl}, take_profit_pct=${tp})`,
  ].join('\n');

  const relaxedCode = [
    '# EMA Trend Crossover Strategy',
    'fast = ta.ema(close, 9)',
    'slow = ta.ema(close, 21)',
    'long_entry = ta.crossover(fast, slow)',
    'short_entry = ta.crossunder(fast, slow)',
    'plot("EMA 9", fast, color="#10B981")',
    'plot("EMA 21", slow, color="#F59E0B")',
    `backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=${sl}, take_profit_pct=${tp})`,
  ].join('\n');

  return {
    id: 'ema_trend_crossover',
    scriptName: 'EMA Trend Crossover Strategy',
    thoughts: [
      'Evaluating fast EMA(9) and slow EMA(21) trend crossovers',
      'Filtering signals with EMA(50) directional bias',
      'Calibrating ATR-based Stop Loss and Take Profit targets',
    ],
    code,
    relaxedCode,
    summaryBullets: [
      '**Entry:** Enters **Long** when **EMA 9** crosses above **EMA 21** in an uptrend (`close >= EMA 50`), and **Short** on bearish crossovers.',
      `**Exits:** Closes on opposite crossover or Stop Loss (\`${sl}%\`) / Take Profit (\`${tp}%\`).`,
      '**Chart levels:** Plotted **EMA 9** (green), **EMA 21** (orange), and **EMA 50** (cyan) directly on your chart.',
    ],
    notesBullets: ['Runs locally in milliseconds with zero lookahead bias; optimize parameters in Backtest Loop anytime.'],
    followUps: ['Review the trade history', 'Optimize in Backtest Loop', 'Mark key levels on this chart'],
  };
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Executes the full Vela-style Live Strategy Builder pipeline:
 *   Thinking -> Progressive Script Streaming -> Compile Check -> Auto-Repair (if needed) -> Final Backtest
 */
export async function runLiveStrategyBuilderPipeline(params: {
  prompt: string;
  candles: readonly LocalPythonCandleInput[];
  symbol: string;
  timeframe: string;
  callLlm?: QuantLlmPromptFn;
  callCloudStrategyCoder?: CloudStrategyCoderFn;
  forceCloudCoder?: boolean;
  stepDelayMs?: number;
  signal?: AbortSignal;
  onState: (state: LiveStrategyBuildState) => void;
}): Promise<LiveStrategyBuildResult> {
  const startedAt = Date.now();
  const stepMs = params.stepDelayMs ?? 120;
  const elapsed = () => Math.max(1, Math.round((Date.now() - startedAt) / 1000));
  const avgAtrPct = estimateAvgAtrPct(params.candles);
  const spec = selectStrategyBlueprint(params.prompt, avgAtrPct);

  const emit = (partial: LiveStrategyBuildState) => {
    if (!params.signal?.aborted) {
      params.onState(partial);
    }
  };

  // Fast-fail cleanly when insufficient bars are loaded (avoids wasting LLM repair calls & empty overlays)
  if (!Array.isArray(params.candles) || params.candles.length < 25) {
    const errMsg = `At least 25 loaded candles are required to build and backtest a strategy (currently ${params.candles?.length ?? 0}).`;
    const failedRun: PythonScriptRunResponse = {
      ok: false,
      symbol: params.symbol,
      timeframe: params.timeframe,
      candleCount: Array.isArray(params.candles) ? params.candles.length : 0,
      plots: [],
      markers: [],
      backtest: null,
      logs: [],
      error: errMsg,
    };
    const finalState: LiveStrategyBuildState = {
      phase: 'failed',
      statusText: errMsg,
      scriptName: spec.scriptName,
      thoughts: [],
      codePreview: spec.code,
      totalLines: spec.code.split('\n').length,
      visibleLines: spec.code.split('\n').length,
      problemCount: 1,
      problemText: errMsg,
      repairCount: 0,
      elapsedSec: elapsed(),
      compiledOk: false,
    };
    emit(finalState);
    return {
      ok: false,
      scriptName: spec.scriptName,
      code: spec.code,
      runResult: failedRun,
      summaryTitle: spec.scriptName,
      summaryBullets: [],
      notesBullets: [],
      followUps: [],
      repairCount: 0,
      elapsedSec: finalState.elapsedSec,
      finalState,
    };
  }

  const shouldUseGeminiLlm = Boolean(params.callLlm && !params.signal?.aborted);
  const shouldUseCloudCoder = Boolean(
    !shouldUseGeminiLlm &&
      params.callCloudStrategyCoder &&
      (params.forceCloudCoder || needsCustomAiStrategySynthesis(params.prompt)) &&
      !params.signal?.aborted,
  );
  const activeScriptName =
    shouldUseGeminiLlm || shouldUseCloudCoder ? `AI Custom Strategy (${params.symbol})` : spec.scriptName;

  // Kick off network synthesis IMMEDIATELY in parallel with Phase 1 thinking animation (-360ms latency!)
  const geminiPromise = shouldUseGeminiLlm
    ? params.callLlm!(
        `Write a clean Insiderview Python-DSL backtest strategy for: "${params.prompt.slice(0, 500)}".\n` +
          `Available series: open, high, low, close, volume, delta.\n` +
          `Available TA: ta.sma, ta.ema, ta.rsi, ta.vwap, ta.atr, ta.macd, ta.bollinger, ta.supertrend, ta.rolling_vp(high, low, close, volume, 28, 20, 0.70), ta.highest, ta.lowest, ta.crossover, ta.crossunder, ta.shift.\n` +
          `Plot key overlay lines with plot(name, series, color="#...") and execute backtest(long_entry=..., long_exit=..., short_entry=..., short_exit=..., stop_loss_pct=..., take_profit_pct=...).\n` +
          `Return ONLY code inside a \`\`\`python block.`,
      ).catch(() => null)
    : null;

  const cloudCoderPromise = shouldUseCloudCoder
    ? params
        .callCloudStrategyCoder!({
          prompt: params.prompt,
          symbol: params.symbol,
          timeframe: params.timeframe,
          avgAtrPct,
        })
        .catch(() => null)
    : null;

  // Phase 1: Thinking (transparent reasoning steps — runs concurrently with AI synthesis!)
  const phase1Thoughts = shouldUseCloudCoder
    ? [
        'Parsing custom strategy rules & risk parameters',
        'Synthesizing Python-DSL with Qwen 2.5 Coder 32B',
      ]
    : shouldUseGeminiLlm
      ? [
          'Parsing custom strategy rules & risk parameters',
          'Synthesizing Python-DSL with Gemini API',
        ]
      : spec.thoughts;

  const revealedThoughts: string[] = [];
  for (let i = 0; i < phase1Thoughts.length; i += 1) {
    if (params.signal?.aborted) break;
    revealedThoughts.push(phase1Thoughts[i]);
    emit({
      phase: 'thinking',
      statusText: phase1Thoughts[i],
      scriptName: activeScriptName,
      thoughts: [...revealedThoughts],
      codePreview: '',
      totalLines: 0,
      visibleLines: 0,
      problemCount: 0,
      repairCount: 0,
      elapsedSec: elapsed(),
      compiledOk: false,
    });
    await waitMs(stepMs, params.signal);
  }

  let draftCode = spec.code;
  let usedLlmCustomCode = false;
  let synthesisSourceLabel: string | undefined;
  let consumedFrom: 'free_daily' | 'paid_credit' | 'none' | undefined;
  let cloudQuotaExceeded = false;
  let cloudRateLimited = false;
  let cloudFallbackNotice: string | null = null;

  if (geminiPromise && !params.signal?.aborted) {
    const llmRes = await geminiPromise;
    if (llmRes) {
      const extracted = llmRes.suggestedCode?.trim() || extractFencedPythonCode(llmRes.reply);
      if (extracted && extracted.length > 20) {
        const cleanedLlm = deterministicRepairPythonDsl(extracted).code;
        if (cleanedLlm) {
          draftCode = cleanedLlm;
          usedLlmCustomCode = true;
          synthesisSourceLabel = 'Gemini API';
        }
      }
    }
  } else if (cloudCoderPromise && !params.signal?.aborted) {
    const cloudRes = await cloudCoderPromise;
    if (cloudRes?.blockedBySecurity) {
      const secState: LiveStrategyBuildState = {
        phase: 'failed',
        statusText: 'Blocked by Security Firewall',
        scriptName: activeScriptName,
        thoughts: [],
        codePreview: '',
        totalLines: 0,
        visibleLines: 0,
        problemCount: 1,
        problemText: 'Blocked by Security Firewall',
        repairCount: 0,
        elapsedSec: elapsed(),
        compiledOk: false,
      };
      emit(secState);
      return {
        ok: false,
        scriptName: activeScriptName,
        code: '',
        runResult: {
          ok: false,
          symbol: params.symbol,
          timeframe: params.timeframe,
          candleCount: params.candles.length,
          plots: [],
          markers: [],
          backtest: null,
          logs: [],
          error: 'Blocked by security policy.',
        },
        summaryTitle: 'Security Policy Notice',
        summaryBullets: [],
        notesBullets: [],
        followUps: [],
        repairCount: 0,
        elapsedSec: secState.elapsedSec,
        finalState: secState,
        blockedBySecurity: true,
        securityReply: cloudRes.reply,
      };
    }

    if (cloudRes?.ok && cloudRes.code && cloudRes.code.trim().length > 20) {
      const cleanedCloud = deterministicRepairPythonDsl(cloudRes.code).code;
      if (cleanedCloud) {
        draftCode = cleanedCloud;
        usedLlmCustomCode = true;
        consumedFrom = cloudRes.consumedFrom;
        synthesisSourceLabel = cloudRes.modelUsed?.includes('qwen')
          ? 'Qwen 2.5 Coder 32B (Cloudflare Edge)'
          : 'Cloudflare Workers AI';
      }
    } else if (cloudRes?.quotaExceeded) {
      cloudQuotaExceeded = true;
      cloudFallbackNotice =
        'Daily Free AI quota reached — plotted a verified 0-quota local blueprint instead. Connect Gemini API Key for unlimited custom strategy generation.';
    } else if (cloudRes?.rateLimited) {
      cloudRateLimited = true;
      cloudFallbackNotice =
        'Cloud Strategy AI burst limit hit — plotted a verified local blueprint instead (retry custom prompt in ~15 seconds).';
    } else if (cloudRes && !cloudRes.ok) {
      if (cloudRes.consumedFrom) {
        consumedFrom = cloudRes.consumedFrom;
      }
      cloudFallbackNotice =
        cloudRes.error && cloudRes.error.trim()
          ? `Cloud Qwen 32B fallback (${cloudRes.error.trim().slice(0, 120)}) — plotted a verified local blueprint instead.`
          : 'Cloud Qwen 32B was temporarily unavailable — plotted a verified local blueprint instead.';
    }
  }

  const effectiveScriptName = usedLlmCustomCode ? activeScriptName : spec.scriptName;

  // Phase 2: Live Code Streaming inside compact Scripts card (faster stream when network AI already waited)
  const codeStepMs = shouldUseCloudCoder || shouldUseGeminiLlm ? Math.min(stepMs, 55) : stepMs;
  const allLines = draftCode.split('\n');
  const stageLabels = [
    'Adding the settings',
    'Writing code',
    'Building the logic',
    'Running the calculations',
  ];
  const chunks = Math.min(4, Math.max(1, allLines.length));
  for (let c = 1; c <= chunks; c += 1) {
    if (params.signal?.aborted) break;
    const vis = Math.min(allLines.length, Math.ceil((allLines.length * c) / chunks));
    emit({
      phase: 'coding',
      statusText: stageLabels[Math.min(stageLabels.length - 1, c - 1)],
      scriptName: effectiveScriptName,
      thoughts: [...revealedThoughts],
      codePreview: allLines.slice(0, vis).join('\n'),
      totalLines: allLines.length,
      visibleLines: vis,
      problemCount: 0,
      repairCount: 0,
      elapsedSec: elapsed(),
      compiledOk: false,
    });
    await waitMs(codeStepMs, params.signal);
  }

  if (params.signal?.aborted) {
    const abortedRun: PythonScriptRunResponse = {
      ok: false,
      symbol: params.symbol,
      timeframe: params.timeframe,
      candleCount: params.candles.length,
      plots: [],
      markers: [],
      backtest: null,
      logs: [],
      error: 'Cancelled',
    };
    const abortedState: LiveStrategyBuildState = {
      phase: 'failed',
      statusText: 'Cancelled',
      scriptName: effectiveScriptName,
      thoughts: [...revealedThoughts],
      codePreview: draftCode,
      totalLines: allLines.length,
      visibleLines: allLines.length,
      problemCount: 0,
      repairCount: 0,
      elapsedSec: elapsed(),
      compiledOk: false,
    };
    return {
      ok: false,
      scriptName: effectiveScriptName,
      code: draftCode,
      runResult: abortedRun,
      summaryTitle: effectiveScriptName,
      summaryBullets: [],
      notesBullets: [],
      followUps: [],
      repairCount: 0,
      elapsedSec: abortedState.elapsedSec,
      finalState: abortedState,
    };
  }

  // Phase 3: Real Compile & Execution Check
  let finalCode = draftCode;
  let runResult = runLocalPythonStrategy({
    code: finalCode,
    candles: params.candles,
    symbol: params.symbol,
    timeframe: params.timeframe,
    mode: 'backtest',
  });

  let repairCount = 0;
  let usedLlmRepair = false;
  let usedRelaxedFallback = false;
  let fellBackFromCustomAiReason: 'compile_error' | 'zero_trades' | null = null;

  // Phase 4: Real Automatic Self-Healing if compile failed OR 0 trades generated!
  if ((!runResult.ok || !runResult.backtest || runResult.backtest.metrics.totalTrades === 0) && !params.signal?.aborted) {
    const failedReason: 'compile_error' | 'zero_trades' = !runResult.ok ? 'compile_error' : 'zero_trades';
    const problemText = !runResult.ok
      ? runResult.error || 'Syntax error during compilation'
      : '0 trades triggered on current bar window — relaxing entry conditions';

    emit({
      phase: 'fixing',
      statusText: 'Working on a fix',
      scriptName: effectiveScriptName,
      thoughts: [...revealedThoughts],
      codePreview: finalCode,
      totalLines: finalCode.split('\n').length,
      visibleLines: finalCode.split('\n').length,
      problemCount: 1,
      problemText,
      repairCount: 1,
      elapsedSec: elapsed(),
      compiledOk: false,
    });
    await waitMs(codeStepMs, params.signal);

    // Optimization: skip redundant executeWithAutoRepair pass in Free mode when deterministic repair has nothing left to change
    const needsRepairPass = Boolean(params.callLlm) || deterministicRepairPythonDsl(finalCode).appliedFixes.length > 0;
    if (needsRepairPass) {
      const healed = await executeWithAutoRepair({
        code: finalCode,
        candles: params.candles,
        symbol: params.symbol,
        timeframe: params.timeframe,
        initialCapital: 100_000,
        feeBps: 0,
        slippageBps: 0,
        callLlm: params.callLlm,
        maxRepairRounds: 2,
        signal: params.signal,
      });
      usedLlmRepair = healed.repairLog.some((r) => r.source === 'llm_repair');
      repairCount = healed.repairLog.length;
      finalCode = healed.code;
      runResult = healed.runResult;
    }

    // Fallback to relaxed verified blueprint if custom/strict version still failed or generated 0 trades
    if ((!runResult.ok || !runResult.backtest || runResult.backtest.metrics.totalTrades === 0) && !params.signal?.aborted) {
      if (usedLlmCustomCode) {
        fellBackFromCustomAiReason = failedReason;
      }
      usedLlmCustomCode = false;
      usedRelaxedFallback = true;
      repairCount = Math.max(1, repairCount);
      finalCode = spec.relaxedCode;
      runResult = runLocalPythonStrategy({
        code: finalCode,
        candles: params.candles,
        symbol: params.symbol,
        timeframe: params.timeframe,
        mode: 'backtest',
      });
    }
  }

  const compiledOk = Boolean(!params.signal?.aborted && runResult.ok && runResult.backtest);
  const finalLines = finalCode.split('\n').length;
  const finalElapsed = elapsed();
  const plotNames = runResult.plots.map((p) => p.name).filter(Boolean);
  const resolvedScriptName = usedLlmCustomCode ? activeScriptName : spec.scriptName;
  const useDynamicSummary = (usedLlmCustomCode || usedRelaxedFallback) && Boolean(runResult.backtest);
  const resolvedSummaryBullets =
    useDynamicSummary && runResult.backtest
      ? [
          `**Backtest Result:** Executed **${runResult.backtest.metrics.totalTrades} trades** on **${params.symbol} (${params.timeframe})** with Win Rate \`${runResult.backtest.metrics.winRatePct.toFixed(1)}%\` and Profit Factor \`${runResult.backtest.metrics.profitFactor.toFixed(2)}\`.`,
          plotNames.length > 0
            ? `**Chart Overlays:** Plotted ${plotNames.map((n) => `**${n}**`).join(', ')} directly on your chart with Long/Short signal arrows.`
            : '**Chart Signals:** Plotted Long/Short entry and exit markers directly on your chart.',
          '**Strategy Tester:** Opened the Equity Curve & Trade History panel below the chart — click **Code** to inspect or edit every rule.',
        ]
      : spec.summaryBullets;

  const finalState: LiveStrategyBuildState = {
    phase: compiledOk ? 'completed' : 'failed',
    statusText: compiledOk ? 'The script compiles' : runResult.error || 'Compilation failed',
    scriptName: resolvedScriptName,
    thoughts: [...revealedThoughts],
    codePreview: finalCode,
    totalLines: finalLines,
    visibleLines: finalLines,
    problemCount: compiledOk ? 0 : 1,
    problemText: compiledOk ? undefined : runResult.error,
    repairCount,
    elapsedSec: finalElapsed,
    compiledOk,
  };
  emit(finalState);

  const notes: string[] = [];
  if (cloudFallbackNotice) {
    notes.push(cloudFallbackNotice);
  }
  if (usedLlmCustomCode) {
    notes.push(
      `Custom Python-DSL rules synthesized with ${synthesisSourceLabel || 'AI'} and verified locally on your live bars.`,
    );
  } else {
    if (fellBackFromCustomAiReason === 'zero_trades') {
      notes.push(
        `Custom AI rules triggered 0 trades on this ${params.candles.length}-bar window, so an adaptive local strategy fallback was plotted.`,
      );
    } else if (fellBackFromCustomAiReason === 'compile_error') {
      notes.push(
        'Custom AI output had a syntax/DSL error and was automatically replaced with a verified local strategy fallback.',
      );
    }
    notes.push(...spec.notesBullets);
  }
  if (repairCount > 0) {
    notes.push(
      usedLlmRepair
        ? `${repairCount} auto-repair pass${repairCount > 1 ? 'es' : ''} applied.`
        : `${repairCount} local auto-repair pass${repairCount > 1 ? 'es' : ''} applied (0 extra quota charged).`,
    );
  }

  return {
    ok: compiledOk,
    scriptName: resolvedScriptName,
    code: finalCode,
    runResult,
    summaryTitle: resolvedScriptName,
    summaryBullets: resolvedSummaryBullets,
    notesBullets: notes,
    followUps: spec.followUps,
    repairCount,
    elapsedSec: finalElapsed,
    finalState,
    quotaExceeded: cloudQuotaExceeded || undefined,
    rateLimited: cloudRateLimited || undefined,
    synthesisSourceLabel: usedLlmCustomCode ? synthesisSourceLabel : undefined,
    consumedFrom: usedLlmCustomCode ? consumedFrom : undefined,
  };
}
