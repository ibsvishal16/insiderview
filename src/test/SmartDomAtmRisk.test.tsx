import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act } from '@testing-library/react';
import {
  ATM_PRESETS,
  DEFAULT_ATM_CONFIG,
  DEFAULT_RISK_MANAGER_CONFIG,
  computeEstimatedQueueAhead,
  createInitialRiskManagerState,
  evaluateAtmPositionUpdate,
  evaluateRiskManager,
} from '../utils/smartDomAtm';
import { useAppStore } from '../store/useAppStore';

describe('ATM Strategy Engine & Prop Risk Manager', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    act(() => {
      useAppStore.getState().resetPaperAccount(100_000);
      useAppStore.getState().resetDailyRiskStats();
      useAppStore.getState().setRiskManagerConfig({ ...DEFAULT_RISK_MANAGER_CONFIG, enabled: false });
      useAppStore.getState().setSmartDomAtmConfig({ ...DEFAULT_ATM_CONFIG, enabled: true });
      useAppStore.setState({
        connectedTradingAccount: 'PAPER',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        isReplayActive: false,
        candles: [
          {
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            timeframe: '1m',
            openTimeMs: Date.now() - 60_000,
            open: 50_000.5,
            high: 50_000.5,
            low: 50_000.5,
            close: 50_000.5,
            volume: 10,
            isComplete: false,
            source: 'TEST',
            ingestedAt: '',
          },
        ],
      });
    });
  });

  it('evaluates Auto-Breakeven, Trailing Stop (monotonic), and single-shot Partial Take-Profit accurately', () => {
    const cfg = {
      enabled: true,
      ...ATM_PRESETS.RUNNER,
      breakevenTriggerTicks: 10,
      breakevenOffsetTicks: 2,
      trailingStopTicks: 10,
      trailingStepTicks: 2,
      partialTpTicks: 15,
      partialTpPct: 50,
    };
    const pip = 1;
    const pos = { side: 'BUY' as const, entryPrice: 100, qty: 2.0, stopLoss: 88 };

    // 1. Price rises +10 ticks -> Auto-BE shifts SL to 102
    const r1 = evaluateAtmPositionUpdate(pos, 110, pip, cfg, null);
    expect(r1.movedToBreakeven).toBe(true);
    expect(r1.nextStopLoss).toBe(102);
    expect(r1.partialCloseQty).toBe(0);

    // 2. Price rises +16 ticks -> Partial TP closes 50% (1.0 qty) AND Trailing Stop shifts SL to 106
    const r2 = evaluateAtmPositionUpdate({ ...pos, stopLoss: r1.nextStopLoss }, 116, pip, cfg, r1.nextRuntime);
    expect(r2.partialCloseQty).toBeCloseTo(1.0, 6);
    expect(r2.trailedStop).toBe(true);
    expect(r2.nextStopLoss).toBe(106);

    // 3. Price pulls back to 114 -> Trailing SL must NEVER widen/move down, Partial TP must NOT fire twice
    const r3 = evaluateAtmPositionUpdate(
      { ...pos, qty: 1.0, stopLoss: r2.nextStopLoss },
      114,
      pip,
      cfg,
      r2.nextRuntime,
    );
    expect(r3.slChanged).toBe(false);
    expect(r3.nextStopLoss).toBe(106);
    expect(r3.partialCloseQty).toBe(0);
  });

  it('executes ATM Auto-BE + Partial TP live in useAppStore and enforces Prop-Firm Daily Loss Auto-Flatten Lock', () => {
    act(() => {
      useAppStore.getState().setSmartDomAtmConfig({
        enabled: true,
        breakevenEnabled: true,
        breakevenTriggerTicks: 10,
        breakevenOffsetTicks: 1,
        trailingEnabled: true,
        trailingStopTicks: 12,
        trailingStepTicks: 2,
        partialTpEnabled: true,
        partialTpTicks: 20,
        partialTpPct: 50,
      });
      useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'MARKET',
        qty: 2,
        price: 50_000,
        stopLoss: 49_950,
        takeProfit: 50_200,
        symbol: 'BTCUSDT',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
      });
    });

    // Price moves +25 ticks (pipSize = 0.5 -> +$12.5 => 50,012.5) -> BE + Partial TP trigger!
    act(() => {
      useAppStore.getState().evaluatePaperOrdersAndPositions(50_015, Date.now(), 'BINANCE:SPOT:BTCUSDT');
    });

    const st1 = useAppStore.getState();
    expect(st1.paperPositions).toHaveLength(1);
    expect(st1.paperPositions[0].qty).toBeCloseTo(1, 5); // 50% closed at T1!
    expect(st1.paperPositions[0].stopLoss).toBeGreaterThan(50_000); // Moved above entry!
    expect(st1.paperTradeHistory.length).toBeGreaterThanOrEqual(1);

    // Now enable Risk Manager with $100 max daily loss + Auto-Flatten -> huge drawdown triggers lock & flatten
    act(() => {
      useAppStore.getState().setRiskManagerConfig({
        enabled: true,
        maxDailyLoss: 100,
        maxDailyTrades: 20,
        maxConsecutiveLosses: 5,
        autoFlattenOnBreach: true,
      });
      // Remove SL so price drop hits unrealized drawdown directly
      useAppStore.getState().updatePaperPositionSlTp(st1.paperPositions[0].id, null, null);
      useAppStore.getState().evaluatePaperOrdersAndPositions(49_500, Date.now(), 'BINANCE:SPOT:BTCUSDT');
    });

    const st2 = useAppStore.getState();
    expect(st2.riskManagerState.locked).toBe(true);
    expect(st2.riskManagerState.breachCode).toBe('DAILY_MAX_LOSS');
    expect(st2.paperPositions).toHaveLength(0); // Auto-flattened!
    // Auto-flattened PnL MUST be recorded in dailyRealizedPnl (not zeroed out before addition!)
    expect(st2.riskManagerState.dailyRealizedPnl).toBeLessThan(-100);
    // Partial TP must NOT double-count dailyTradeCount (only 1 full close from auto-flatten)
    expect(st2.riskManagerState.dailyTradeCount).toBe(1);

    // New orders are strictly blocked while Risk Lock is active
    const blocked = useAppStore.getState().placeChartRoutedOrder({
      side: 'BUY',
      type: 'MARKET',
      qty: 0.1,
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      entryReferencePrice: 49_500,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.routedTo).toBe('BLOCKED');

    // Manual unlock overrides lock WITHOUT needing resetDailyRiskStats and must NOT re-lock on next order/tick
    act(() => {
      useAppStore.getState().unlockRiskManager();
    });
    const allowed = useAppStore.getState().placeChartRoutedOrder({
      side: 'BUY',
      type: 'MARKET',
      qty: 0.1,
      symbol: 'BTCUSDT',
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      entryReferencePrice: 49_500,
    });
    expect(allowed.ok).toBe(true);
    expect(useAppStore.getState().riskManagerState.locked).toBe(false);
  });

  it('computes queue-ahead estimate and evaluates risk manager trade-count & streak limits', () => {
    const q = computeEstimatedQueueAhead(
      100,
      'BUY',
      [{ price: 100, quantity: 14.5 }],
      [{ price: 101, quantity: 8 }],
      2.0,
    );
    expect(q).toBeCloseTo(12.5, 4);

    const streakBreach = evaluateRiskManager(
      { ...DEFAULT_RISK_MANAGER_CONFIG, enabled: true, maxConsecutiveLosses: 3 },
      { ...createInitialRiskManagerState(), consecutiveLosses: 3 },
      0,
    );
    expect(streakBreach.breached).toBe(true);
    expect(streakBreach.code).toBe('MAX_CONSECUTIVE_LOSSES');
  });
});
