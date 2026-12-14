/**
 * ATAS-grade Smart DOM ATM (Auto-Trade Management) & Prop-Firm Risk Manager Engine.
 * Pure, deterministic TypeScript helpers shared across Smart DOM, Paper Trading, and Live Desk.
 */

export type AtmPresetId = 'SCALP' | 'RUNNER' | 'CUSTOM';

export interface AtmStrategyConfig {
  enabled: boolean;
  preset: AtmPresetId;
  slTicks: number;
  tpTicks: number;
  breakevenEnabled: boolean;
  breakevenTriggerTicks: number;
  breakevenOffsetTicks: number;
  trailingEnabled: boolean;
  trailingStopTicks: number;
  trailingStepTicks: number;
  partialTpEnabled: boolean;
  partialTpTicks: number;
  partialTpPct: number;
}

export interface AtmPositionRuntime {
  breakevenTriggered: boolean;
  partialTpTaken: boolean;
  peakFavorablePrice: number;
}

export interface AtmEvaluationResult {
  nextStopLoss: number | null;
  slChanged: boolean;
  movedToBreakeven: boolean;
  trailedStop: boolean;
  partialCloseQty: number;
  nextRuntime: AtmPositionRuntime;
}

export type RiskBreachCode =
  | 'DAILY_MAX_LOSS'
  | 'MAX_DAILY_TRADES'
  | 'MAX_CONSECUTIVE_LOSSES';

export interface RiskManagerConfig {
  enabled: boolean;
  maxDailyLoss: number;
  maxDailyTrades: number;
  maxConsecutiveLosses: number;
  autoFlattenOnBreach: boolean;
}

export interface RiskManagerState {
  locked: boolean;
  manualUnlockOverride?: boolean;
  breachCode: RiskBreachCode | null;
  reason: string | null;
  lockedAtMs: number | null;
  tradingDayUtc: string;
  dailyRealizedPnl: number;
  dailyTradeCount: number;
  consecutiveLosses: number;
}

export const ATM_PRESETS: Record<Exclude<AtmPresetId, 'CUSTOM'>, Omit<AtmStrategyConfig, 'enabled'>> = {
  SCALP: {
    preset: 'SCALP',
    slTicks: 8,
    tpTicks: 16,
    breakevenEnabled: true,
    breakevenTriggerTicks: 6,
    breakevenOffsetTicks: 1,
    trailingEnabled: false,
    trailingStopTicks: 8,
    trailingStepTicks: 2,
    partialTpEnabled: false,
    partialTpTicks: 10,
    partialTpPct: 50,
  },
  RUNNER: {
    preset: 'RUNNER',
    slTicks: 12,
    tpTicks: 36,
    breakevenEnabled: true,
    breakevenTriggerTicks: 10,
    breakevenOffsetTicks: 1,
    trailingEnabled: true,
    trailingStopTicks: 10,
    trailingStepTicks: 2,
    partialTpEnabled: true,
    partialTpTicks: 15,
    partialTpPct: 50,
  },
};

export const DEFAULT_ATM_CONFIG: AtmStrategyConfig = {
  enabled: false,
  ...ATM_PRESETS.SCALP,
};

export const DEFAULT_RISK_MANAGER_CONFIG: RiskManagerConfig = {
  enabled: false,
  maxDailyLoss: 500,
  maxDailyTrades: 20,
  maxConsecutiveLosses: 4,
  autoFlattenOnBreach: true,
};

export function getUtcTradingDayKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function createInitialRiskManagerState(nowMs = Date.now()): RiskManagerState {
  return {
    locked: false,
    manualUnlockOverride: false,
    breachCode: null,
    reason: null,
    lockedAtMs: null,
    tradingDayUtc: getUtcTradingDayKey(nowMs),
    dailyRealizedPnl: 0,
    dailyTradeCount: 0,
    consecutiveLosses: 0,
  };
}

export function sanitizeAtmConfig(raw?: Partial<AtmStrategyConfig> | null): AtmStrategyConfig {
  const src = raw ?? {};
  const preset: AtmPresetId =
    src.preset === 'SCALP' || src.preset === 'RUNNER' || src.preset === 'CUSTOM'
      ? src.preset
      : DEFAULT_ATM_CONFIG.preset;
  const clampInt = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_ATM_CONFIG.enabled,
    preset,
    slTicks: clampInt(src.slTicks, DEFAULT_ATM_CONFIG.slTicks, 0, 10_000),
    tpTicks: clampInt(src.tpTicks, DEFAULT_ATM_CONFIG.tpTicks, 0, 50_000),
    breakevenEnabled:
      typeof src.breakevenEnabled === 'boolean'
        ? src.breakevenEnabled
        : DEFAULT_ATM_CONFIG.breakevenEnabled,
    breakevenTriggerTicks: clampInt(
      src.breakevenTriggerTicks,
      DEFAULT_ATM_CONFIG.breakevenTriggerTicks,
      1,
      10_000,
    ),
    breakevenOffsetTicks: clampInt(
      src.breakevenOffsetTicks,
      DEFAULT_ATM_CONFIG.breakevenOffsetTicks,
      0,
      1_000,
    ),
    trailingEnabled:
      typeof src.trailingEnabled === 'boolean'
        ? src.trailingEnabled
        : DEFAULT_ATM_CONFIG.trailingEnabled,
    trailingStopTicks: clampInt(
      src.trailingStopTicks,
      DEFAULT_ATM_CONFIG.trailingStopTicks,
      1,
      10_000,
    ),
    trailingStepTicks: clampInt(
      src.trailingStepTicks,
      DEFAULT_ATM_CONFIG.trailingStepTicks,
      1,
      1_000,
    ),
    partialTpEnabled:
      typeof src.partialTpEnabled === 'boolean'
        ? src.partialTpEnabled
        : DEFAULT_ATM_CONFIG.partialTpEnabled,
    partialTpTicks: clampInt(src.partialTpTicks, DEFAULT_ATM_CONFIG.partialTpTicks, 1, 50_000),
    partialTpPct: clampInt(src.partialTpPct, DEFAULT_ATM_CONFIG.partialTpPct, 10, 90),
  };
}

export function sanitizeRiskManagerConfig(raw?: Partial<RiskManagerConfig> | null): RiskManagerConfig {
  const src = raw ?? {};
  const clampNum = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_RISK_MANAGER_CONFIG.enabled,
    maxDailyLoss: Math.round(clampNum(src.maxDailyLoss, DEFAULT_RISK_MANAGER_CONFIG.maxDailyLoss, 0, 100_000_000)),
    maxDailyTrades: Math.round(clampNum(src.maxDailyTrades, DEFAULT_RISK_MANAGER_CONFIG.maxDailyTrades, 0, 10_000)),
    maxConsecutiveLosses: Math.round(
      clampNum(src.maxConsecutiveLosses, DEFAULT_RISK_MANAGER_CONFIG.maxConsecutiveLosses, 0, 100),
    ),
    autoFlattenOnBreach:
      typeof src.autoFlattenOnBreach === 'boolean'
        ? src.autoFlattenOnBreach
        : DEFAULT_RISK_MANAGER_CONFIG.autoFlattenOnBreach,
  };
}

function roundToTickPrecision(price: number, pipSize: number): number {
  if (!Number.isFinite(price) || !Number.isFinite(pipSize) || pipSize <= 0) return price;
  const decimals = Math.min(8, Math.max(0, Math.ceil(-Math.log10(pipSize))));
  const factor = 10 ** decimals;
  return Math.round(price * factor) / factor;
}

/**
 * Evaluate ATM rules (Auto-Breakeven, Trailing Stop, Partial Take-Profit) for one open position.
 */
export function evaluateAtmPositionUpdate(
  position: {
    side: 'BUY' | 'SELL';
    entryPrice: number;
    qty: number;
    stopLoss?: number | null;
  },
  currentPrice: number,
  pipSize: number,
  config: AtmStrategyConfig,
  prevRuntime?: AtmPositionRuntime | null,
): AtmEvaluationResult {
  const safePip = Number.isFinite(pipSize) && pipSize > 0 ? pipSize : 0.01;
  const initRuntime: AtmPositionRuntime = prevRuntime
    ? { ...prevRuntime }
    : {
        breakevenTriggered: false,
        partialTpTaken: false,
        peakFavorablePrice: position.entryPrice,
      };

  const currentSl =
    typeof position.stopLoss === 'number' && Number.isFinite(position.stopLoss)
      ? position.stopLoss
      : null;

  if (!config.enabled || !Number.isFinite(currentPrice) || currentPrice <= 0) {
    return {
      nextStopLoss: currentSl,
      slChanged: false,
      movedToBreakeven: false,
      trailedStop: false,
      partialCloseQty: 0,
      nextRuntime: initRuntime,
    };
  }

  const isBuy = position.side === 'BUY';
  if (isBuy && currentPrice > initRuntime.peakFavorablePrice) {
    initRuntime.peakFavorablePrice = currentPrice;
  } else if (!isBuy && currentPrice < initRuntime.peakFavorablePrice) {
    initRuntime.peakFavorablePrice = currentPrice;
  }

  const profitTicks = isBuy
    ? (currentPrice - position.entryPrice) / safePip
    : (position.entryPrice - currentPrice) / safePip;

  let nextStopLoss = currentSl;
  let movedToBreakeven = false;
  let trailedStop = false;
  let partialCloseQty = 0;

  // 1. Auto-Breakeven
  if (
    config.breakevenEnabled &&
    !initRuntime.breakevenTriggered &&
    config.breakevenTriggerTicks > 0 &&
    profitTicks >= config.breakevenTriggerTicks
  ) {
    const beCandidate = roundToTickPrecision(
      isBuy
        ? position.entryPrice + config.breakevenOffsetTicks * safePip
        : position.entryPrice - config.breakevenOffsetTicks * safePip,
      safePip,
    );
    const improves =
      nextStopLoss === null || (isBuy ? beCandidate > nextStopLoss : beCandidate < nextStopLoss);
    if (improves) {
      nextStopLoss = beCandidate;
      movedToBreakeven = true;
    }
    initRuntime.breakevenTriggered = true;
  }

  // 2. Trailing Stop (trails peak favorable price by trailingStopTicks in trailingStepTicks increments)
  if (config.trailingEnabled && config.trailingStopTicks > 0 && profitTicks > 0) {
    const trailCandidate = roundToTickPrecision(
      isBuy
        ? initRuntime.peakFavorablePrice - config.trailingStopTicks * safePip
        : initRuntime.peakFavorablePrice + config.trailingStopTicks * safePip,
      safePip,
    );
    const minStep = Math.max(1, config.trailingStepTicks) * safePip - safePip * 1e-6;
    if (nextStopLoss === null) {
      if (profitTicks >= config.trailingStopTicks) {
        nextStopLoss = trailCandidate;
        trailedStop = true;
      }
    } else if (isBuy && trailCandidate - nextStopLoss >= minStep) {
      nextStopLoss = trailCandidate;
      trailedStop = true;
    } else if (!isBuy && nextStopLoss - trailCandidate >= minStep) {
      nextStopLoss = trailCandidate;
      trailedStop = true;
    }
  }

  // 3. Partial Take-Profit (T1)
  if (
    config.partialTpEnabled &&
    !initRuntime.partialTpTaken &&
    config.partialTpTicks > 0 &&
    config.partialTpPct > 0 &&
    config.partialTpPct < 100 &&
    profitTicks >= config.partialTpTicks &&
    position.qty > 0
  ) {
    const rawClose = position.qty * (config.partialTpPct / 100);
    const roundedClose = Math.round(rawClose * 1_000_000) / 1_000_000;
    if (roundedClose > 0 && position.qty - roundedClose > 1e-8) {
      partialCloseQty = roundedClose;
      initRuntime.partialTpTaken = true;
    }
  }

  return {
    nextStopLoss,
    slChanged: nextStopLoss !== currentSl,
    movedToBreakeven,
    trailedStop,
    partialCloseQty,
    nextRuntime: initRuntime,
  };
}

/**
 * Evaluate Prop-Firm Daily Risk Manager limits against realized + open unrealized PnL.
 */
export function evaluateRiskManager(
  config: RiskManagerConfig,
  state: RiskManagerState,
  openUnrealizedPnl: number,
  currencySymbol = '$',
): {
  breached: boolean;
  code: RiskBreachCode | null;
  reason: string | null;
  shouldAutoFlatten: boolean;
} {
  if (!config.enabled || state.manualUnlockOverride) {
    return { breached: false, code: null, reason: null, shouldAutoFlatten: false };
  }
  if (state.locked) {
    return {
      breached: true,
      code: state.breachCode,
      reason: state.reason || 'Risk Manager trading lock is active.',
      shouldAutoFlatten: false,
    };
  }

  const totalDailyPnl = state.dailyRealizedPnl + (Number.isFinite(openUnrealizedPnl) ? openUnrealizedPnl : 0);

  if (config.maxDailyLoss > 0 && totalDailyPnl <= -config.maxDailyLoss) {
    return {
      breached: true,
      code: 'DAILY_MAX_LOSS',
      reason: `Risk Lock: Daily loss (${currencySymbol}${Math.abs(totalDailyPnl).toFixed(2)}) hit max limit (${currencySymbol}${config.maxDailyLoss}).`,
      shouldAutoFlatten: config.autoFlattenOnBreach,
    };
  }

  if (config.maxDailyTrades > 0 && state.dailyTradeCount >= config.maxDailyTrades) {
    return {
      breached: true,
      code: 'MAX_DAILY_TRADES',
      reason: `Risk Lock: Daily trade cap (${state.dailyTradeCount}/${config.maxDailyTrades}) reached.`,
      shouldAutoFlatten: false,
    };
  }

  if (config.maxConsecutiveLosses > 0 && state.consecutiveLosses >= config.maxConsecutiveLosses) {
    return {
      breached: true,
      code: 'MAX_CONSECUTIVE_LOSSES',
      reason: `Risk Lock: ${state.consecutiveLosses} consecutive losses reached limit (${config.maxConsecutiveLosses}).`,
      shouldAutoFlatten: config.autoFlattenOnBreach,
    };
  }

  return { breached: false, code: null, reason: null, shouldAutoFlatten: false };
}

/**
 * Estimate resting order queue ahead of a passive working limit order at `orderPrice`.
 */
/**
 * Compute initial ATM bracket stop-loss & take-profit prices from entry reference price.
 * Respects `slTicks === 0` or `tpTicks === 0` to disable either leg independently.
 */
export function computeAtmBracketPrices(
  side: 'BUY' | 'SELL',
  entryPrice: number,
  pipSize: number,
  cfg: AtmStrategyConfig,
): { stopLoss: number | null; takeProfit: number | null } {
  if (!cfg.enabled || !Number.isFinite(entryPrice) || entryPrice <= 0) {
    return { stopLoss: null, takeProfit: null };
  }
  const tick = Number.isFinite(pipSize) && pipSize > 0 ? pipSize : 0.01;
  const slDist = cfg.slTicks > 0 ? cfg.slTicks * tick : 0;
  const tpDist = cfg.tpTicks > 0 ? cfg.tpTicks * tick : 0;
  if (side === 'BUY') {
    return {
      stopLoss: slDist > 0 ? Math.max(tick, entryPrice - slDist) : null,
      takeProfit: tpDist > 0 ? entryPrice + tpDist : null,
    };
  }
  return {
    stopLoss: slDist > 0 ? entryPrice + slDist : null,
    takeProfit: tpDist > 0 ? Math.max(tick, entryPrice - tpDist) : null,
  };
}

export function computeEstimatedQueueAhead(
  orderPrice: number,
  orderSide: 'BUY' | 'SELL',
  bids: ReadonlyArray<{ price: number; quantity: number }>,
  asks: ReadonlyArray<{ price: number; quantity: number }>,
  ownQty: number,
  tolerance = 1e-6,
): number | null {
  const levels = orderSide === 'BUY' ? bids : asks;
  for (let i = 0; i < levels.length; i += 1) {
    if (Math.abs(levels[i].price - orderPrice) <= tolerance) {
      return Math.max(0, levels[i].quantity - ownQty);
    }
  }
  return null;
}
