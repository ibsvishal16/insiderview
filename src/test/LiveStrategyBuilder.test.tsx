import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AiAssistantModal, resetAiChatSessionCache } from '../components/ai/AiAssistantModal';
import { BottomTradingPanel } from '../components/layout/BottomTradingPanel';
import { runLocalPythonStrategy } from '../chart-engine/local-python-strategy-engine';
import {
  isDirectStrategyBuildPrompt,
  isQwenCoderModeBuildPrompt,
  needsCustomAiStrategySynthesis,
  runLiveStrategyBuilderPipeline,
} from '../services/ai-strategy-builder';
import { deterministicRepairPythonDsl } from '../services/quant-agent-engine';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

function makeTrendingSwingCandles(count = 160): CanonicalCandle[] {
  const startMs = 1_735_689_600_000; // Jan 1, 2025
  const out: CanonicalCandle[] = [];
  let price = 48_000;
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i / 9) * 650 + Math.cos(i / 21) * 420;
    const drift = i * 12;
    const close = Math.max(20_000, 48_000 + wave + drift);
    const open = i === 0 ? price : out[i - 1].close;
    const high = Math.max(open, close) + 180 + (i % 5) * 35;
    const low = Math.min(open, close) - 180 - (i % 4) * 30;
    const volume = 40 + (i % 13) * 18;
    out.push({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: startMs + i * 3_600_000,
      open,
      high,
      low,
      close,
      volume,
      isComplete: true,
      source: 'rest',
      ingestedAt: new Date(startMs + i * 3_600_000).toISOString(),
    });
    price = close;
  }
  return out;
}

describe('Vela-Style 1-Prompt Live Strategy Builder + Zero-Click Auto-Plot + Bottom Equity Curve Tester', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetAiChatSessionCache();
    const candles = makeTrendingSwingCandles(160);
    useAppStore.setState({
      isAiAssistantOpen: true,
      isPythonStudioOpen: false,
      isPaperBottomPanelOpen: false,
      bottomTradingMode: 'paper',
      activeStrategyTester: null,
      strategyTesterSubTab: 'overview',
      activePythonOverlays: [],
      activePythonMarkers: [],
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      activeTimeframe: '1h',
      activeChartType: 'candlestick',
      candles,
    });
  });

  it('computes real zero-lookahead Rolling Volume Profile (POC, VAH, VAL) in local Python-DSL engine', () => {
    const candles = makeTrendingSwingCandles(120);
    const res = runLocalPythonStrategy({
      candles,
      symbol: 'BTCUSDT',
      timeframe: '1h',
      mode: 'backtest',
      code: [
        'poc, vah, val = ta.rolling_vp(high, low, close, volume, 24, 20, 0.70)',
        'long_entry = ta.crossover(close, vah)',
        'short_entry = ta.crossunder(close, val)',
        'plot("VAH", vah, color="#38BDF8")',
        'plot("POC", poc, color="#F59E0B")',
        'plot("VAL", val, color="#A855F7")',
        'backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=1.2, take_profit_pct=2.4)',
      ].join('\n'),
    });

    expect(res.ok).toBe(true);
    expect(res.plots).toHaveLength(3);
    expect(res.plots.map((p) => p.name)).toEqual(['VAH', 'POC', 'VAL']);
    expect(res.backtest).not.toBeNull();
    expect(res.backtest!.metrics.totalTrades).toBeGreaterThan(0);

    // Verify VAH >= POC >= VAL on warmed bars
    const vahPts = res.plots[0].data;
    const pocPts = res.plots[1].data;
    const valPts = res.plots[2].data;
    expect(vahPts.length).toBeGreaterThan(50);
    const lastIdx = vahPts.length - 1;
    expect(vahPts[lastIdx].value).toBeGreaterThanOrEqual(pocPts[lastIdx].value - 1e-6);
    expect(pocPts[lastIdx].value).toBeGreaterThanOrEqual(valPts[lastIdx].value - 1e-6);
  });

  it('routes direct strategy prompts cleanly without stealing indicator code, explanations, or how-to guides', () => {
    expect(isDirectStrategyBuildPrompt('create volume profile strategy')).toBe(true);
    expect(isDirectStrategyBuildPrompt('supertrend strategy banao')).toBe(true);
    expect(isDirectStrategyBuildPrompt('EMA crossover strategy python code do')).toBe(true);
    expect(isDirectStrategyBuildPrompt('Delta Bars indicator code')).toBe(false);
    expect(isDirectStrategyBuildPrompt('Big Trade Bubbles kaise use karein?')).toBe(false);
    expect(isDirectStrategyBuildPrompt('Explain the volume profile strategy')).toBe(false);
    expect(isDirectStrategyBuildPrompt('Supertrend strategy samjhao')).toBe(false);
    expect(isDirectStrategyBuildPrompt('Why did my RSI strategy lose?')).toBe(false);
  });

  it('guards ta.rolling_vp against zero-volume fractional crypto hijack, handles va_pct=70, keeps right AI dock open when switching bottom panel, and clears Strategy Tester on external overlay removal', () => {
    // 1. Fractional crypto volume (0.02 BTC) with one 0-volume spike bar at extreme price must NOT hijack POC
    const fracCandles = makeTrendingSwingCandles(60).map((c, i) => ({
      ...c,
      open: i === 20 ? 10_000 : 50_000,
      high: i === 20 ? 10_100 : 50_200,
      low: i === 20 ? 9_900 : 49_800,
      close: i === 20 ? 10_000 : 50_050,
      volume: i === 20 ? 0 : 0.02,
    }));
    const vpRes = runLocalPythonStrategy({
      candles: fracCandles,
      symbol: 'BTCUSDT',
      timeframe: '1m',
      mode: 'indicator',
      code: [
        'poc, vah, val = ta.rolling_vp(high, low, close, volume, 25, 20, 70)',
        'plot("POC", poc, color="#F59E0B")',
        'plot("VAH", vah, color="#38BDF8")',
        'plot("VAL", val, color="#A855F7")',
      ].join('\n'),
    });
    expect(vpRes.ok).toBe(true);
    const pocAt30 = vpRes.plots[0].data.find((_, idx) => idx === 5)?.value ?? 0;
    expect(pocAt30).toBeGreaterThan(45_000);

    // 2. Switching bottom trading mode must NOT forcibly close right-side AI Assistant panel
    useAppStore.setState({ isAiAssistantOpen: true, bottomTradingMode: 'strategy_tester', isPaperBottomPanelOpen: true });
    useAppStore.getState().setBottomTradingMode('paper');
    expect(useAppStore.getState().isAiAssistantOpen).toBe(true);
    useAppStore.getState().toggleTradingPanelFromDock();
    expect(useAppStore.getState().isAiAssistantOpen).toBe(true);

    // 3. Removing overlay externally via legend/object-tree cleanly clears activeStrategyTester
    useAppStore.getState().openStrategyTesterWithResult({
      scriptId: 'strat_ext_1',
      scriptName: 'External Remove Test',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      code: 'plot("C", close)',
      runResult: { ok: true, symbol: 'BTCUSDT', timeframe: '1h', candleCount: 60, plots: [], markers: [], backtest: null, logs: [] },
      updatedAtMs: Date.now(),
    });
    expect(useAppStore.getState().activeStrategyTester?.scriptId).toBe('strat_ext_1');
    useAppStore.getState().removeActivePythonOverlay('strat_ext_1');
    expect(useAppStore.getState().activeStrategyTester).toBeNull();
    expect(useAppStore.getState().bottomTradingMode).toBe('paper');
    expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(false);
  });

  it('Level 1 Upgrade: routes custom multi-indicator strategy prompts to Cloudflare Qwen 2.5 Coder 32B in Free mode while keeping bare templates & generic prompts 0-quota instant, repairs Qwen DSL quirks, and surfaces security/quota blocks cleanly', async () => {
    // 0-quota instant templates & bare generic prompts
    expect(needsCustomAiStrategySynthesis('create volume profile strategy')).toBe(false);
    expect(needsCustomAiStrategySynthesis('supertrend strategy banao')).toBe(false);
    expect(needsCustomAiStrategySynthesis('create a strategy with vwap')).toBe(false);
    expect(needsCustomAiStrategySynthesis('create a strategy')).toBe(false);
    expect(needsCustomAiStrategySynthesis('strategy banao')).toBe(false);

    // Custom multi-indicator, parameterized, direction-locked, or novel prompts -> Qwen 2.5 Coder 32B
    expect(needsCustomAiStrategySynthesis('create a VWAP + RSI 55 filter strategy with 1.5% SL')).toBe(true);
    expect(needsCustomAiStrategySynthesis('create bollinger and vwap strategy')).toBe(true);
    expect(needsCustomAiStrategySynthesis('vwap rsi strategy banao')).toBe(true);
    expect(needsCustomAiStrategySynthesis('create a 200 ema strategy')).toBe(true);
    expect(needsCustomAiStrategySynthesis('long only vwap strategy')).toBe(true);
    expect(needsCustomAiStrategySynthesis('supertrend 1:3 rr strategy')).toBe(true);
    expect(needsCustomAiStrategySynthesis('create an opening range breakout strategy')).toBe(true);

    // Zero-quota deterministic repairs for common Qwen/LLM Python quirks
    const repaired = deterministicRepairPythonDsl(
      'v = ta.vwap(close, volume)\na = ta.atr(14)\nprev = close.shift(1)\nplot("V", v)\nbacktest(long_entry=close > prev)',
    );
    expect(repaired.code).toContain('ta.vwap(high, low, close, volume)');
    expect(repaired.code).toContain('ta.atr(high, low, close, 14)');
    expect(repaired.code).toContain('ta.shift(close, 1)');

    const coderSpy = vi.fn().mockResolvedValue({
      ok: true,
      modelUsed: '@cf/qwen/qwen2.5-coder-32b-instruct',
      consumedFrom: 'free_daily',
      code: [
        '# Custom Qwen VWAP + EMA + RSI Strategy',
        'vwap_l = ta.vwap(high, low, close, volume)',
        'ema_fast = ta.ema(close, 9)',
        'rsi = ta.rsi(close, 14)',
        'long_entry = ta.crossover(ema_fast, vwap_l) & (rsi > 45)',
        'short_entry = ta.crossunder(ema_fast, vwap_l) & (rsi < 55)',
        'plot("VWAP", vwap_l, color="#38BDF8")',
        'plot("EMA 9", ema_fast, color="#F59E0B")',
        'backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=1.5, take_profit_pct=3.0)',
      ].join('\n'),
    });

    const candles = makeTrendingSwingCandles(160);
    const res = await runLiveStrategyBuilderPipeline({
      prompt: 'create a VWAP + EMA 9 + RSI filter strategy with 1.5% SL',
      candles,
      symbol: 'BTCUSDT',
      timeframe: '1h',
      callCloudStrategyCoder: coderSpy,
      stepDelayMs: 0,
      onState: () => undefined,
    });

    expect(coderSpy).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    expect(res.code).toContain('ta.vwap');
    expect(res.runResult.backtest?.metrics.totalTrades).toBeGreaterThan(0);
    expect(res.notesBullets.join(' ')).toContain('Qwen 2.5 Coder 32B');
    expect(res.consumedFrom).toBe('free_daily');

    // Security block from cloud coder MUST NOT silently plot a fallback strategy
    const secBlocked = await runLiveStrategyBuilderPipeline({
      prompt: 'create a custom strategy with rsi 55',
      candles,
      symbol: 'BTCUSDT',
      timeframe: '1h',
      callCloudStrategyCoder: vi.fn().mockResolvedValue({
        ok: true,
        blockedBySecurity: true,
        reply: '### Security Policy Notice',
      }),
      stepDelayMs: 0,
      onState: () => undefined,
    });
    expect(secBlocked.ok).toBe(false);
    expect(secBlocked.blockedBySecurity).toBe(true);
    expect(secBlocked.code).toBe('');

    // Quota exhaustion surfaces clear notice in notesBullets while plotting verified local blueprint
    const quotaFallback = await runLiveStrategyBuilderPipeline({
      prompt: 'create bollinger and vwap strategy',
      candles,
      symbol: 'BTCUSDT',
      timeframe: '1h',
      callCloudStrategyCoder: vi.fn().mockResolvedValue({
        ok: false,
        quotaExceeded: true,
      }),
      stepDelayMs: 0,
      onState: () => undefined,
    });
    expect(quotaFallback.ok).toBe(true);
    expect(quotaFallback.quotaExceeded).toBe(true);
    expect(quotaFallback.notesBullets.join(' ')).toContain('Daily Free AI quota reached');

    // Explicit Qwen 2.5 Coder 32B dropdown selection routes shorthand prompts & forces 32B cloud coder
    expect(isQwenCoderModeBuildPrompt('EMA 9 and 21 crossover with 1% SL')).toBe(true);
    expect(isQwenCoderModeBuildPrompt('Read live tape')).toBe(false);
    const forcedCoderSpy = vi.fn().mockResolvedValue({
      ok: true,
      modelUsed: '@cf/qwen/qwen2.5-coder-32b-instruct',
      consumedFrom: 'free_daily',
      code: [
        'poc, vah, val = ta.rolling_vp(high, low, close, volume, 24, 20, 0.70)',
        'long_entry = ta.crossover(close, vah)',
        'short_entry = ta.crossunder(close, val)',
        'plot("VAH", vah, color="#38BDF8")',
        'plot("POC", poc, color="#F59E0B")',
        'plot("VAL", val, color="#A855F7")',
        'backtest(long_entry=long_entry, long_exit=short_entry, short_entry=short_entry, short_exit=long_entry, stop_loss_pct=1.2, take_profit_pct=2.4)',
      ].join('\n'),
    });
    const forcedRes = await runLiveStrategyBuilderPipeline({
      prompt: 'create volume profile strategy',
      candles,
      symbol: 'BTCUSDT',
      timeframe: '1h',
      callCloudStrategyCoder: forcedCoderSpy,
      forceCloudCoder: true,
      stepDelayMs: 0,
      onState: () => undefined,
    });
    expect(forcedCoderSpy).toHaveBeenCalledTimes(1);
    expect(forcedRes.ok).toBe(true);
    expect(forcedRes.notesBullets.join(' ')).toContain('Qwen 2.5 Coder 32B');
  });

  it('runs end-to-end: "create volume profile strategy" -> compiles Live Script Card -> zero-click plots POC/VAH/VAL & arrows -> auto-opens Bottom Equity Curve Tester -> switches to Trades -> removes cleanly', async () => {
    vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
      hasApiKey: false,
      maskedKey: '',
      model: 'gemini-2.5-flash',
      defaultMode: 'normal',
    });

    render(
      <>
        <AiAssistantModal dockSide="right" />
        <BottomTradingPanel />
      </>,
    );

    // Type exact 4-word prompt from user's Vela video!
    fireEvent.change(screen.getByTestId('ai-chat-input'), {
      target: { value: 'create volume profile strategy' },
    });
    fireEvent.click(screen.getByTestId('ai-send-btn'));

    // 1. Live Strategy Card appears and compiles with 0 problems
    const card = await screen.findByTestId('ai-live-strategy-card');
    await waitFor(() => {
      expect(card).toHaveAttribute('data-phase', 'completed');
    });
    expect(card).toHaveTextContent('Rolling Volume Profile Breakout');
    expect(card).toHaveTextContent('The script compiles');

    // 2. Zero-click auto-plotted POC, VAH, VAL overlays + entry/exit markers onto chart!
    const overlays = useAppStore.getState().activePythonOverlays;
    expect(overlays.length).toBe(1);
    expect(overlays[0].plots.map((p) => p.name)).toEqual(['VAH', 'POC', 'VAL']);
    expect(useAppStore.getState().activePythonMarkers.length).toBeGreaterThan(0);

    // 3. Zero-click auto-opened Bottom Strategy Tester with 5 KPI strip + Equity Curve SVG!
    expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(true);
    expect(useAppStore.getState().bottomTradingMode).toBe('strategy_tester');
    expect(await screen.findByTestId('bottom-strategy-tester-panel')).toBeInTheDocument();
    expect(screen.getByTestId('strategy-tester-title')).toHaveTextContent('Rolling Volume Profile Breakout');
    expect(screen.getByTestId('strategy-tester-kpi-strip')).toHaveTextContent('NET PROFIT');
    expect(screen.getByTestId('strategy-tester-kpi-strip')).toHaveTextContent('PROFIT FACTOR');
    expect(screen.getByTestId('strategy-tester-equity-svg')).toBeInTheDocument();

    // 4. Clicking "Review the trade history" follow-up switches Strategy Tester to Trades table
    fireEvent.click(screen.getByText('Review the trade history'));
    expect(await screen.findByTestId('strategy-tester-trades-table')).toBeInTheDocument();

    // 5. Clicking Remove cleans up chart overlay and closes Strategy Tester
    fireEvent.click(screen.getByTestId('strategy-tester-remove-btn'));
    expect(useAppStore.getState().activePythonOverlays).toHaveLength(0);
    expect(useAppStore.getState().activeStrategyTester).toBeNull();
  });
});
