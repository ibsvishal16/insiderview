import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AiAssistantModal, resetAiChatSessionCache } from '../components/ai/AiAssistantModal';
import {
  deterministicRepairPythonDsl,
  executeWithAutoRepair,
  parseQuantGoal,
  runQuantAgentSession,
} from '../services/quant-agent-engine';
import {
  PROP_FIRM_CHALLENGES,
  evaluatePropFirmChallenges,
  runMonteCarloStressTest,
} from '../services/quant-prop-montecarlo';
import { backendClient } from '../services/backend-client';
import { historicalDataManager } from '../services/historical-data-manager';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

function buildSyntheticCandles(count = 240, basePrice = 2400): CanonicalCandle[] {
  const out: CanonicalCandle[] = [];
  const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  let price = basePrice;
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i / 9) * 14 + Math.cos(i / 23) * 10;
    const drift = i * 0.34;
    const nextClose = Math.max(50, basePrice + drift + wave);
    const open = i === 0 ? basePrice : price;
    const high = Math.max(open, nextClose) + 4.5 + (i % 4) * 0.8;
    const low = Math.min(open, nextClose) - 4.5 - ((i + 1) % 4) * 0.8;
    const volume = 800 + (i % 15) * 120 + (Math.abs(nextClose - open) > 3 ? 600 : 0);
    const bullFrac = nextClose >= open ? 0.64 : 0.36;
    out.push({
      symbol: 'XAUUSD',
      instrumentId: 'EXNESS:XAUUSD',
      timeframe: '15m',
      openTimeMs: startMs + i * 900_000,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(nextClose.toFixed(2)),
      volume,
      buyVolume: Math.round(volume * bullFrac),
      sellVolume: Math.round(volume * (1 - bullFrac)),
      isComplete: true,
      source: 'rest',
      ingestedAt: new Date(startMs + i * 900_000).toISOString(),
    });
    price = nextClose;
  }
  return out;
}

describe('Insiderview Quant 2.0 (Backtest Loop, Gauntlet, Prop Firms, Monte Carlo & Auto-Alert)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetAiChatSessionCache();
    useAppStore.setState({
      isAiAssistantOpen: true,
      isPythonStudioOpen: false,
      pythonStudioDraft: null,
      activePythonOverlays: [],
      activePythonMarkers: [],
      customScripts: [],
      alerts: [],
      selectedSymbol: 'XAUUSD',
      selectedInstrumentId: 'EXNESS:XAUUSD',
      activeTimeframe: '15m',
      activeChartType: 'candlestick',
      candles: buildSyntheticCandles(240, 2400),
    });
  });

  it('parses English & Hinglish objectives including Volatility Squeeze, PF+, DD, direction, and filters', () => {
    const g1 = parseQuantGoal(
      'Build a Supertrend strategy with orderflow delta filter, trailing stop, sirf buy, PF 1.8+, Win Rate > 55%, DD < 8%',
    );
    expect(g1.family).toBe('supertrend');
    expect(g1.direction).toBe('long_only');
    expect(g1.targetProfitFactor).toBe(1.8);
    expect(g1.targetWinRatePct).toBe(55);
    expect(g1.targetMaxDrawdownPct).toBe(8);
    expect(g1.preferDeltaFilter).toBe(true);
    expect(g1.preferTrailingStop).toBe(true);

    const g2 = parseQuantGoal('Volatility squeeze breakout strategy, only short, drawdown under 15%');
    expect(g2.family).toBe('volatility_squeeze');
    expect(g2.direction).toBe('short_only');
    expect(g2.targetMaxDrawdownPct).toBe(15);
  });

  it('self-heals broken Python/Pine scripts locally and via LLM multi-round repair', async () => {
    const brokenCode = `
\`\`\`python
import pandas as pd
fast = ta.ema(close, 9);
slow = ta.ema(close, 21);
long_entry = ta.cross_over(fast, slow) && (delta > 0);
short_entry = ta.cross_under(fast, slow) && (delta < 0);
plot(fast, name="EMA 9", color="#22D3EE", overlay=true);
\`\`\`
`;
    const localFix = deterministicRepairPythonDsl(brokenCode);
    expect(localFix.appliedFixes.length).toBeGreaterThanOrEqual(4);
    expect(localFix.code).toContain('ta.crossover');
    expect(localFix.code).toContain('backtest(');

    const candles = buildSyntheticCandles(240, 2400);
    const healed = await executeWithAutoRepair({
      code: brokenCode,
      candles,
      symbol: 'XAUUSD',
      timeframe: '15m',
      initialCapital: 100_000,
      feeBps: 4,
      slippageBps: 2,
    });
    expect(healed.runResult.ok).toBe(true);
    expect(healed.runResult.backtest!.metrics.totalTrades).toBeGreaterThan(0);

    const llmCall = vi.fn().mockResolvedValue({
      reply: `\`\`\`python
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
plot(fast, name="EMA 9", color="#22D3EE", overlay=True)
backtest(long_entry=ta.crossover(fast, slow), long_exit=ta.crossunder(fast, slow), short_entry=ta.crossunder(fast, slow), short_exit=ta.crossover(fast, slow))
\`\`\``,
    });
    const llmHealed = await executeWithAutoRepair({
      code: 'x = ta.bad_fn(close, 5)\nbacktest(long_entry=x > 0, long_exit=x < 0)',
      candles,
      symbol: 'XAUUSD',
      timeframe: '15m',
      initialCapital: 100_000,
      feeBps: 4,
      slippageBps: 2,
      callLlm: llmCall,
      maxRepairRounds: 2,
    });
    expect(llmCall).toHaveBeenCalledTimes(1);
    expect(llmHealed.runResult.ok).toBe(true);
    expect(llmHealed.repairLog.some((r) => r.source === 'llm_repair' && r.succeeded)).toBe(true);
  });

  it('runs Quant 2.0 Backtest Loop with custom Unseen % split, 4-Pillar Gauntlet telemetry & 0-100 score ring', async () => {
    const candles = buildSyntheticCandles(240, 2400);
    const report = await runQuantAgentSession({
      prompt: 'Trend & breakout strategy, PF 1.2+, drawdown under 25%',
      candles,
      symbol: 'XAUUSD',
      timeframe: '15m',
      depth: 'fast',
      unseenPct: 25,
    });

    expect(report.aborted).toBe(false);
    expect(report.totalTested).toBe(24);
    expect(report.unseenPct).toBe(25);
    expect(report.passedCount + report.failedCount).toBe(report.totalTested);
    expect(report.allAttempts.length).toBe(report.totalTested);
    expect(report.winner).not.toBeNull();
    expect(report.winner!.split.enabled).toBe(true);
    expect(report.winner!.split.inSampleBars).toBe(180);
    expect(report.winner!.split.outOfSampleBars).toBe(60);
    expect(report.winner!.score0to100).toBeGreaterThanOrEqual(0);
    expect(report.winner!.score0to100).toBeLessThanOrEqual(100);
    expect(report.winner!.plainEnglishSummary.length).toBeGreaterThan(10);
  });

  it('evaluates Prop Firm challenges and runs 2,000-iteration Monte Carlo Stress-Test with 0.25x..2x position sweep', () => {
    const startSec = Math.floor(Date.UTC(2026, 0, 1) / 1000);
    const winningTrades = Array.from({ length: 40 }, (_, i) => {
      const isWin = i % 3 !== 0;
      const pnlPct = isWin ? 1.45 : -0.85;
      return {
        id: i + 1,
        side: (i % 2 === 0 ? 'LONG' : 'SHORT') as 'LONG' | 'SHORT',
        entryTimeSec: startSec + i * 86_400,
        exitTimeSec: startSec + i * 86_400 + 28_800,
        entryPrice: 2400,
        exitPrice: isWin ? 2434 : 2380,
        qty: 1,
        pnl: pnlPct * 1000,
        pnlPct,
        exitReason: isWin ? 'Take Profit' : 'Stop Loss',
        barsHeld: 8,
      };
    });

    const summary = evaluatePropFirmChallenges(winningTrades);
    expect(summary.totalChallenges).toBe(PROP_FIRM_CHALLENGES.length);
    expect(summary.passedCount).toBeGreaterThan(0);
    expect(summary.passedFirmsCount).toBeGreaterThan(0);

    const stress = runMonteCarloStressTest(winningTrades, PROP_FIRM_CHALLENGES[0], {
      iterations: 2000,
      seed: 42,
    });
    expect(stress.iterations).toBe(2000);
    expect(stress.passRatePct).toBeGreaterThan(50);
    expect(stress.samplePaths.length).toBe(40);
    expect(stress.medianPath.length).toBe(28);
    expect(stress.positionSizeSweep).toHaveLength(8);
    expect(stress.positionSizeSweep[0].label).toBe('0.25x');
    expect(stress.positionSizeSweep[7].label).toBe('2x');
  });

  it('runs complete Quant 2.0 UI flow: 3-Step Wizard -> 4-Pillar Gauntlet -> Report + Prop Firms + Stress-Test -> Auto-Alert -> Add to Chart', async () => {
    vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
      supportedModels: ['gemini-2.5-flash'],
    });
    vi.spyOn(backendClient, 'savePythonScript').mockResolvedValue({ ok: true } as any);
    vi.spyOn(historicalDataManager, 'loadOlderPage').mockResolvedValue(null as any);

    render(<AiAssistantModal dockSide="right" />);

    // Open unified Backtest Loop directly from the composer quick bar
    fireEvent.click(await screen.findByTestId('ai-footer-backtest-loop-btn'));
    expect(await screen.findByTestId('quant-agent-panel')).toBeInTheDocument();

    // Choose Fast depth so test completes quickly, then open 3-Step Wizard
    fireEvent.change(screen.getByTestId('quant-depth-select'), { target: { value: 'fast' } });
    fireEvent.click(screen.getByTestId('quant-open-wizard-btn'));

    // Wizard Step 1 of 3: Direction
    expect(screen.getByTestId('quant-wizard-step-1')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('quant-dir-opt-both'));
    fireEvent.click(screen.getByTestId('quant-wizard-next-btn'));

    // Wizard Step 2 of 3: Interactive Unseen Data Split Slider
    expect(screen.getByTestId('quant-wizard-step-2')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('quant-unseen-range-input'), { target: { value: '25' } });
    fireEvent.click(screen.getByTestId('quant-wizard-next-btn'));

    // Wizard Step 3 of 3: Criteria Gates + Execute
    expect(screen.getByTestId('quant-wizard-step-3')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('quant-wizard-execute-btn'));

    // Wait for 4-Pillar Gauntlet + Emerald Winner Card
    expect(await screen.findByTestId('quant-winner-card', {}, { timeout: 6000 })).toBeInTheDocument();
    expect(screen.getByTestId('quant-gauntlet-visualizer')).toBeInTheDocument();
    expect(screen.getByTestId('quant-hud-attempts')).toHaveTextContent('24');
    expect(screen.getByTestId('quant-score-ring')).toBeInTheDocument();
    expect(screen.getByTestId('quant-equity-sparkline')).toBeInTheDocument();

    // Toggle Score by attempt scatter view & switch back
    fireEvent.click(screen.getByTestId('quant-view-score-attempt-btn'));
    expect(screen.getByTestId('quant-score-by-attempt')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('quant-view-strategies-btn'));

    // Open Full 4-Tab Institutional Report -> Prop Firms -> 2,000-Run Monte Carlo Stress-Test
    fireEvent.click(screen.getByTestId('quant-open-report-btn'));
    expect(await screen.findByTestId('quant-report-modal')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('quant-report-tab-prop_firms'));
    expect(await screen.findByTestId('quant-prop-firms-view')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('quant-stress-test-btn-ftmo-100k-2step'));
    expect(await screen.findByTestId('quant-montecarlo-modal')).toBeInTheDocument();
    expect(screen.getByTestId('quant-mc-passrate')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('quant-montecarlo-close-btn'));
    fireEvent.click(screen.getByTestId('quant-report-close-btn'));

    // Auto-Create Alert with Quant -> adds live alert to store
    fireEvent.click(screen.getByTestId('quant-auto-alert-btn'));
    expect(await screen.findByTestId('quant-auto-alert-modal')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('quant-confirm-create-alert-btn'));
    expect(useAppStore.getState().alerts.length).toBe(1);
    expect(useAppStore.getState().alerts[0].sendTelegram).toBe(true);

    // 1-Click Add to chart -> populates activePythonOverlays + customScripts
    fireEvent.click(screen.getByTestId('quant-plot-chart-btn'));
    expect(useAppStore.getState().activePythonOverlays.length).toBe(1);
    expect(useAppStore.getState().activePythonMarkers.length).toBeGreaterThan(0);
    expect(useAppStore.getState().customScripts.length).toBe(1);

    // Remove cleanly
    fireEvent.click(await screen.findByTestId('quant-remove-chart-btn'));
    expect(useAppStore.getState().activePythonOverlays.length).toBe(0);
  });

  it('hands off a generated chat code block directly into Quant 2.0 via Optimize button', async () => {
    vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
      supportedModels: ['gemini-2.5-flash'],
    });
    vi.spyOn(historicalDataManager, 'loadOlderPage').mockResolvedValue(null as any);
    vi.spyOn(backendClient, 'sendAiChat').mockResolvedValue({
      ok: true,
      modeUsed: 'normal',
      reply: 'Here is an EMA crossover strategy.',
      suggestedMode: 'backtest',
      suggestedCode: `fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
plot(fast, name="EMA 9", color="#22D3EE", overlay=True)
backtest(long_entry=ta.crossover(fast, slow), long_exit=ta.crossunder(fast, slow), short_entry=ta.crossunder(fast, slow), short_exit=ta.crossover(fast, slow))`,
    });

    render(<AiAssistantModal dockSide="right" />);

    fireEvent.change(screen.getByTestId('ai-chat-input'), {
      target: { value: 'EMA crossover strategy code do' },
    });
    fireEvent.submit(screen.getByTestId('ai-chat-input').closest('form')!);

    fireEvent.click(await screen.findByTestId('ai-handoff-quant-btn'));
    expect(await screen.findByTestId('quant-agent-panel')).toBeInTheDocument();
    await waitFor(
      () => {
        expect(screen.getByTestId('quant-winner-card')).toBeInTheDocument();
      },
      { timeout: 6000 },
    );
  });

  it('intercepts "create a strategy above 70%winrate" in AI Chat, shows Backtest Loop card, switches to Wizard with Win >= 70% gate, and evaluates single chat strategies live', async () => {
    vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
      supportedModels: ['gemini-2.5-flash'],
    });
    vi.spyOn(historicalDataManager, 'loadOlderPage').mockResolvedValue(null as any);
    vi.spyOn(backendClient, 'sendAiChat').mockResolvedValue({
      ok: true,
      modeUsed: 'normal',
      reply: 'Here is an EMA crossover strategy.',
      suggestedMode: 'backtest',
      suggestedCode: `fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
plot(fast, name="EMA 9", color="#22D3EE", overlay=True)
backtest(long_entry=ta.crossover(fast, slow), long_exit=ta.crossunder(fast, slow), short_entry=ta.crossunder(fast, slow), short_exit=ta.crossover(fast, slow))`,
    });

    render(<AiAssistantModal dockSide="right" />);

    // 1. Single strategy code prompt -> auto-evaluates Live Backtest strip + 1-click Add to chart right in Chat!
    fireEvent.change(screen.getByTestId('ai-chat-input'), {
      target: { value: 'EMA crossover strategy python code do' },
    });
    fireEvent.submit(screen.getByTestId('ai-chat-input').closest('form')!);
    expect(await screen.findByTestId('ai-chat-live-backtest-strip')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ai-chat-plot-strategy-btn'));
    expect(useAppStore.getState().activePythonOverlays.length).toBe(1);

    // 2. Target-driven prompt (exact prompt from user's Vela video) -> shows inline Backtest Loop card!
    fireEvent.change(screen.getByTestId('ai-chat-input'), {
      target: { value: 'create a strategy above 70%winrate' },
    });
    fireEvent.submit(screen.getByTestId('ai-chat-input').closest('form')!);

    expect(await screen.findByTestId('ai-backtest-loop-cta-card')).toHaveTextContent(
      'This is a job for the backtest loop',
    );
    expect(screen.getByTestId('ai-backtest-loop-cta-card')).toHaveTextContent('70%+ win rate');

    // Click "Switch to backtest agent loop" -> opens 3-Step Wizard pre-configured with Win >= 70% gate!
    fireEvent.click(screen.getByTestId('ai-switch-backtest-loop-btn'));
    expect(await screen.findByTestId('quant-wizard-step-1')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('quant-wizard-next-btn'));
    expect(screen.getByTestId('quant-wizard-step-2')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('quant-wizard-next-btn'));
    expect(screen.getByTestId('quant-wizard-step-3')).toBeInTheDocument();
    expect((screen.getByTestId('quant-gate-metric-0') as HTMLSelectElement).value).toBe('win_rate_pct');
    expect((screen.getByTestId('quant-gate-threshold-0') as HTMLInputElement).value).toBe('70');
  });

  it('supports Antigravity-style New Chat, Previous Chat Search & Delete, Free software docs, and Connect Gemini API prompt for paid AI queries', async () => {
    vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
      supportedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    });

    render(<AiAssistantModal dockSide="right" />);

    // 1. Free Insiderview software question -> answers cleanly without asking for API key
    fireEvent.change(screen.getByTestId('ai-chat-input'), {
      target: { value: 'Quant Agent & Backtest Loop kaise use karein?' },
    });
    fireEvent.click(screen.getByTestId('ai-send-btn'));
    expect(await screen.findByText(/4-Pillar Gauntlet/)).toBeInTheDocument();
    expect(screen.queryByTestId('ai-connect-gemini-api-cta-btn')).not.toBeInTheDocument();

    // 2. Start a New Chat (+) -> previous conversation is archived into Previous Chats menu
    fireEvent.click(screen.getByTestId('ai-header-new-chat-btn'));
    expect(screen.getByTestId('ai-welcome-hero')).toBeInTheDocument();

    // Open Previous Chats menu -> verify archived chat appears, search works, and per-chat Delete removes it!
    fireEvent.click(screen.getByTestId('ai-new-chat-menu-btn'));
    const menu = await screen.findByTestId('ai-chat-sessions-menu');
    expect(menu).toHaveTextContent('Previous Chats (1)');
    expect(menu).toHaveTextContent('Quant Agent & Backtest Loop');

    const deleteBtns = menu.querySelectorAll('[data-testid^="ai-delete-session-btn-"]');
    expect(deleteBtns.length).toBe(1);
    fireEvent.click(deleteBtns[0]);
    expect(menu).toHaveTextContent('Previous Chats (0)');

    // 3. Paid / open-ended non-software AI query in Free mode -> asks user to connect Gemini API Key!
    fireEvent.change(screen.getByTestId('ai-chat-input'), {
      target: { value: 'Will gold rally after next FOMC speech?' },
    });
    fireEvent.click(screen.getByTestId('ai-send-btn'));

    const connectBtn = await screen.findByTestId('ai-connect-gemini-api-cta-btn');
    expect(connectBtn).toBeInTheDocument();

    // Clicking "Connect Gemini API Key" opens API Settings drawer cleanly
    fireEvent.click(connectBtn);
    expect(await screen.findByTestId('ai-settings-drawer')).toBeInTheDocument();
  });
});
