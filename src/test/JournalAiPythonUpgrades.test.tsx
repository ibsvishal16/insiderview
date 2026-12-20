import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { runLocalPythonStrategy } from '../chart-engine';
import { TradingJournalPanel } from '../components/journal/TradingJournalPanel';
import { AiAssistantModal, resetAiChatSessionCache } from '../components/ai/AiAssistantModal';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import { buildAiLiveContext } from '../utils/aiLiveContext';
import * as chartScreenshot from '../utils/chart-screenshot';
import type { CanonicalCandle } from '../types/market';

const BASE_MS = Date.UTC(2026, 11, 1, 9, 15, 0);

function makeWaveCandles(count: number, startPrice = 50_000): CanonicalCandle[] {
  return Array.from({ length: count }, (_, i) => {
    // Oscillating trend waves so EMA 9/21 crosses multiple times cleanly
    const wave = Math.sin(i * 0.22) * 1_600 + i * 25;
    const open = startPrice + wave;
    const close = open + Math.cos(i * 0.22) * 320;
    const high = Math.max(open, close) + 180;
    const low = Math.min(open, close) - 180;
    return {
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: BASE_MS + i * 3_600_000,
      open,
      high,
      low,
      close,
      volume: 120 + (i % 7) * 30,
      buyVolume: close >= open ? 95 : 35,
      sellVolume: close >= open ? 35 : 95,
      isComplete: true,
      source: 'TEST',
      ingestedAt: new Date(BASE_MS + i * 3_600_000).toISOString(),
    };
  });
}

describe('Companion Tools Pro Upgrades — Journal, Gemini AI & Zero-Server Python Engine', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetAiChatSessionCache();
    try {
      window.localStorage?.clear?.();
    } catch {
      // Ignore unavailable storage
    }
    delete (window as unknown as { insiderview?: unknown }).insiderview;
    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      activeTimeframe: '1h',
      isReplayActive: true, // Bypass market-hours restriction for deterministic paper close test
      journalEntries: [],
      journalAutoLog: true,
      paperPositions: [],
      paperOrders: [],
      paperTradeHistory: [],
      liveOrders: [],
      isAiAssistantOpen: false,
      candles: makeWaveCandles(80),
    });
  });

  describe('1. Trading Journal Pro — INR/USD Currency, Auto-Log, R-Multiple & Chart Snapshots', () => {
    it('auto-logs closed paper trades with exact Planned Risk & R-Multiple, supports INR formatting, and attaches chart snapshots', async () => {
      vi.spyOn(chartScreenshot, 'captureActiveChartDataUrl').mockResolvedValue({
        dataUrl: 'data:image/jpeg;base64,FAKE_SNAP_DATA',
        base64: 'FAKE_SNAP_DATA',
        mimeType: 'image/jpeg',
        width: 960,
        height: 540,
      });

      // Open & close an INR NSE paper position with Stop Loss = 980, Entry = 1000, Exit = 1050, Qty = 10
      // Planned Risk = (1000 - 980) * 10 = ₹200; Gross Profit = ₹500 -> ~+2.5R!
      act(() => {
        const res = useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          price: 1000,
          qty: 10,
          stopLoss: 980,
          takeProfit: 1060,
          symbol: 'RELIANCE',
          instrumentId: 'FYERS:STOCK:RELIANCE',
          currency: 'INR',
          exchange: 'NSE',
        });
        expect(res.ok).toBe(true);
      });

      const openPos = useAppStore.getState().paperPositions[0];
      expect(openPos).toBeDefined();

      act(() => {
        useAppStore.getState().closePaperPosition(openPos.id, 1050, 'TAKE_PROFIT');
      });

      // Verify Auto-Log populated Trading Journal automatically with INR currency & exact R-Multiple!
      const entries = useAppStore.getState().journalEntries;
      expect(entries).toHaveLength(1);
      expect(entries[0].symbol).toBe('RELIANCE');
      expect(entries[0].currency).toBe('INR');
      expect(entries[0].plannedRisk).toBeCloseTo(200, 1);
      expect(entries[0].rMultiple).not.toBeNull();
      expect(entries[0].rMultiple!).toBeGreaterThan(2.0);

      // Render TradingJournalPanel -> shows ₹ INR (NOT $!) and Avg R KPI
      render(<TradingJournalPanel />);
      expect(screen.getByTestId('journal-kpi-net-pnl').textContent).toContain('₹');
      expect(screen.getByTestId('journal-kpi-net-pnl').textContent).not.toContain('$');
      expect(screen.getByTestId('journal-kpi-avg-r').textContent).toContain('Avg R:');
      expect(screen.getByTestId('journal-autolog-toggle-btn')).toHaveTextContent('Auto-Log: ON');

      // Switch to Trade Log & attach 1-click Chart Snapshot -> opens Lightbox preview
      fireEvent.click(screen.getByTestId('journal-tab-trades'));
      fireEvent.click(screen.getByTestId('journal-capture-snapshot-btn'));
      const thumb = await screen.findByTestId('journal-snapshot-thumb');
      expect(thumb).toHaveAttribute('src', 'data:image/jpeg;base64,FAKE_SNAP_DATA');
      fireEvent.click(thumb);
      expect(screen.getByTestId('journal-snapshot-lightbox')).toBeInTheDocument();

      // Pausing Auto-Log prevents automatic insertion on subsequent closes
      fireEvent.click(screen.getByTestId('journal-autolog-toggle-btn'));
      expect(useAppStore.getState().journalAutoLog).toBe(false);
      act(() => {
        useAppStore.getState().placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          price: 1000,
          qty: 5,
          symbol: 'RELIANCE',
          instrumentId: 'FYERS:STOCK:RELIANCE',
          currency: 'INR',
          exchange: 'NSE',
        });
      });
      const pos2 = useAppStore.getState().paperPositions[0];
      act(() => {
        useAppStore.getState().closePaperPosition(pos2.id, 1020, 'MANUAL');
      });
      expect(useAppStore.getState().journalEntries).toHaveLength(1);
    });
  });

  describe('2. Gemini AI Pro — Live Chart Context, Multimodal Vision & Persisted History', () => {
    it('builds live market + journal telemetry, triggers 1-click Chart Vision analysis, and persists chat across remounts', async () => {
      const candles = makeWaveCandles(60);
      useAppStore.setState({
        candles,
        isAiAssistantOpen: true,
        journalEntries: [
          {
            id: 'j-1',
            source: 'paper',
            symbol: 'BTCUSDT',
            side: 'LONG',
            qty: 1,
            entryPrice: 50_000,
            exitPrice: 51_500,
            entryTime: 1700000000,
            exitTime: 1700003600,
            fees: 10,
            netPnl: 1490,
            pnlPct: 2.98,
            currency: 'USD',
            plannedRisk: 500,
            rMultiple: 2.98,
            setup: 'Breakout',
            emotion: 'Calm',
            rating: 5,
            notes: 'Clean VWAP breakout',
            createdAt: 1700003600,
          },
          {
            id: 'j-2',
            source: 'paper',
            symbol: 'BTCUSDT',
            side: 'SHORT',
            qty: 1,
            entryPrice: 51_000,
            exitPrice: 51_600,
            entryTime: 1700007200,
            exitTime: 1700010800,
            fees: 10,
            netPnl: -610,
            pnlPct: -1.2,
            currency: 'USD',
            plannedRisk: 600,
            rMultiple: -1.02,
            setup: 'Reversal',
            emotion: 'FOMO',
            rating: 2,
            notes: 'Chased counter-trend',
            createdAt: 1700010800,
          },
        ],
      });

      const ctx = buildAiLiveContext({
        symbol: 'BTCUSDT',
        timeframe: '1h',
        candles,
        journalEntries: useAppStore.getState().journalEntries,
      });
      expect(ctx.liveSnapshotText).toContain('Symbol: BTCUSDT (1h)');
      expect(ctx.liveSnapshotText).toContain('RSI(14)=');
      expect(ctx.liveSnapshotText).toContain('VWAP=');
      expect(ctx.journalSummary).toContain('Win Rate: 50.0%');
      expect(ctx.journalSummary).toContain('Best Setup: Breakout');
      expect(ctx.journalSummary).toContain('Costliest Emotion: FOMO');

      vi.spyOn(backendClient, 'fetchAiConfig').mockResolvedValue({
        hasApiKey: false,
        maskedKey: '',
        model: 'gemini-2.5-flash',
        defaultMode: 'normal',
      });
      vi.spyOn(chartScreenshot, 'captureActiveChartDataUrl').mockResolvedValue({
        dataUrl: 'data:image/jpeg;base64,VISION_CHART_BYTES',
        base64: 'VISION_CHART_BYTES',
        mimeType: 'image/jpeg',
        width: 1024,
        height: 576,
      });
      const sendSpy = vi.spyOn(backendClient, 'sendAiChat');

      const { unmount } = render(<AiAssistantModal />);

      // 1-click Analyze Chart Vision in Free Mode -> attaches thumbnail + returns real live structure telemetry!
      fireEvent.click(screen.getByTestId('ai-analyze-chart-btn'));

      await waitFor(() => {
        expect(sendSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            imageBase64: 'VISION_CHART_BYTES',
            imageMimeType: 'image/jpeg',
            chartContext: expect.objectContaining({
              symbol: 'BTCUSDT',
              liveSnapshotText: expect.stringContaining('VWAP='),
              journalSummary: expect.stringContaining('Best Setup: Breakout'),
            }),
          }),
        );
      });

      expect(await screen.findByTestId('ai-vision-thumb')).toHaveAttribute(
        'src',
        'data:image/jpeg;base64,VISION_CHART_BYTES',
      );
      expect(await screen.findByText(/Live Chart Structure Analysis/)).toBeInTheDocument();

      // Remount verifies persisted chat history survives panel close / restart
      unmount();
      render(<AiAssistantModal />);
      expect(screen.getByText(/Live Chart Structure Analysis/)).toBeInTheDocument();

      // Clear History resets cleanly
      fireEvent.click(screen.getByTestId('ai-clear-history-btn'));
      expect(screen.queryByText(/Live Chart Structure Analysis/)).toBeNull();
    });
  });

  describe('3. Zero-Server Local Python Strategy & Indicator Engine', () => {
    it('executes EMA 9/21 Crossover backtest, Supertrend+VWAP tuple unpacking, and Delta Bars histogram locally', () => {
      const candles = makeWaveCandles(120);

      // A. EMA 9/21 Crossover Backtest with Fees & Slippage
      const emaCode = `
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
plot(fast, name="EMA 9", color="#22D3EE", width=2, overlay=True)
plot(slow, name="EMA 21", color="#F59E0B", width=2, overlay=True)
long_entry = ta.crossover(fast, slow)
long_exit = ta.crossunder(fast, slow)
short_entry = ta.crossunder(fast, slow)
short_exit = ta.crossover(fast, slow)
backtest(
    long_entry=long_entry,
    long_exit=long_exit,
    short_entry=short_entry,
    short_exit=short_exit,
    stop_loss_pct=2.0,
    take_profit_pct=4.5,
)
print("EMA Crossover bars evaluated:", len(close))
`;
      const emaRes = runLocalPythonStrategy({
        code: emaCode,
        candles,
        symbol: 'BTCUSDT',
        timeframe: '1h',
        mode: 'backtest',
        initialCapital: 100_000,
        feeBps: 4,
        slippageBps: 2,
      });
      expect(emaRes.ok).toBe(true);
      expect(emaRes.plots).toHaveLength(2);
      expect(emaRes.plots[0].name).toBe('EMA 9');
      expect(emaRes.plots[0].data.length).toBeGreaterThan(100);
      expect(emaRes.backtest).not.toBeNull();
      expect(emaRes.backtest!.metrics.totalTrades).toBeGreaterThanOrEqual(2);
      expect(emaRes.backtest!.equityCurve).toHaveLength(candles.length);
      expect(emaRes.markers.length).toBeGreaterThanOrEqual(4);
      expect(emaRes.logs[0]).toContain('EMA Crossover bars evaluated: 120');

      // B. Supertrend + VWAP tuple unpacking + signal() markers
      const stCode = `
st_line, st_dir = ta.supertrend(high, low, close, period=10, multiplier=3.0)
vwap_line = ta.vwap(high, low, close, volume)
plot(st_line, name="Supertrend (10,3)", color="#089981", width=2, overlay=True)
plot(vwap_line, name="VWAP", color="#38BDF8", width=2, style="dashed", overlay=True)
bull_flip = ta.crossover(close, st_line)
signal(bull_flip, label="ST Buy", side="BUY", color="#089981")
`;
      const stRes = runLocalPythonStrategy({ code: stCode, candles, symbol: 'BTCUSDT', timeframe: '1h' });
      expect(stRes.ok).toBe(true);
      expect(stRes.plots).toHaveLength(2);
      expect(stRes.plots[1].dashed).toBe(true);

      // C. Delta Bars Histogram + ternary expression
      const deltaCode = `
bar_delta = delta
delta_ema = ta.ema(bar_delta, 14)
plot(bar_delta, name="Delta Bars", plot_type="bar", up_color="#089981", down_color="#F23645", overlay=False)
plot(delta_ema, name="Delta EMA 14", color="#FACC15", width=2, overlay=False)
print("Latest Bar Delta:", round(float(bar_delta[-1]), 2) if len(bar_delta) else 0.0)
`;
      const deltaRes = runLocalPythonStrategy({ code: deltaCode, candles, symbol: 'BTCUSDT', timeframe: '1h' });
      expect(deltaRes.ok).toBe(true);
      expect(deltaRes.plots[0].plotType).toBe('bar');
      expect(deltaRes.plots[0].overlay).toBe(false);
      expect(deltaRes.logs[0]).toMatch(/Latest Bar Delta: -?\d+/);
    });

    it('transparently falls back to the local strategy engine when Electron IPC reports zero-server sidecar disabled', async () => {
      (window as unknown as { insiderview: unknown }).insiderview = {
        scripts: {
          run: vi.fn().mockResolvedValue({
            ok: false,
            status: 'UNAVAILABLE',
            error: 'Python runtime sidecar is disabled in zero-server local mode.',
          }),
        },
      };

      const candles = makeWaveCandles(60);
      const res = await backendClient.runPythonScript({
        code: 'fast = ta.ema(close, 9)\nplot(fast, name="EMA 9", color="#22D3EE")\nbacktest(long_entry=ta.crossover(close, fast), long_exit=ta.crossunder(close, fast), stop_loss_pct=1.5, take_profit_pct=3.0)',
        candles: candles.map((c) => ({
          openTimeMs: c.openTimeMs,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        })),
        symbol: 'BTCUSDT',
        timeframe: '1h',
        mode: 'backtest',
        initialCapital: 50_000,
      });

      expect(res.ok).toBe(true);
      expect(res.plots).toHaveLength(1);
      expect(res.backtest).not.toBeNull();
      expect(res.backtest!.metrics.initialCapital).toBe(50_000);
    });
  });
});
