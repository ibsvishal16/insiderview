import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PythonStudioModal } from '../components/scripts/PythonStudioModal';
import { IndicatorsModal } from '../components/chart/IndicatorsModal';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';

describe('PythonStudioModal — Custom Python Indicator & Strategy Backtester', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      isPythonStudioOpen: false,
      isIndicatorsModalOpen: false,
      customScripts: [],
      activePythonOverlays: [],
      activePythonMarkers: [],
      selectedSymbol: 'SOLUSDT',
      activeTimeframe: '1h',
      candles: [
        {
          symbol: 'SOLUSDT',
          timeframe: '1h',
          openTimeMs: 1700000000000,
          open: 100,
          high: 103,
          low: 99,
          close: 102,
          volume: 1000,
          isComplete: true,
          source: 'rest',
          ingestedAt: new Date().toISOString(),
        },
      ],
    });
  });

  it('opens Custom Script right-side split editor from IndicatorsModal button with zero templates sidebar', () => {
    useAppStore.getState().setIndicatorsModalOpen(true);
    render(
      <>
        <IndicatorsModal />
        <PythonStudioModal dockSide="right" />
      </>,
    );

    expect(screen.getByTestId('open-python-studio-btn')).toHaveTextContent('Custom Script');
    expect(screen.getByTestId('indicators-pill-my_indicators')).toHaveTextContent('My Indicator');
    expect(screen.getByTestId('indicators-pill-my_strategies')).toHaveTextContent('My Strategy');

    fireEvent.click(screen.getByTestId('open-python-studio-btn'));
    expect(useAppStore.getState().isIndicatorsModalOpen).toBe(false);
    const panel = screen.getByTestId('python-studio-modal');
    expect(panel).toBeInTheDocument();
    expect(panel.getAttribute('data-dock-side')).toBe('right');
    expect(screen.getByTestId('custom-script-resizer')).toBeInTheDocument();
    expect(panel.textContent).not.toContain('STARTER TEMPLATES');
  });

  it('compiles Indicator & Strategy scripts and automatically adds them into My Indicator and My Strategy sections inside IndicatorsModal', async () => {
    vi.spyOn(backendClient, 'fetchPythonScripts').mockResolvedValue({ templates: [], scripts: [] });
    vi.spyOn(backendClient, 'runPythonScript').mockResolvedValue({
      ok: true,
      symbol: 'SOLUSDT',
      timeframe: '1h',
      candleCount: 1,
      elapsedMs: 1.5,
      plots: [
        {
          key: 'plot_1',
          name: 'My Line',
          color: '#2962FF',
          lineWidth: 2,
          dashed: false,
          overlay: true,
          data: [{ time: 1700000000, value: 102 }],
        },
      ],
      markers: [],
      logs: ['OK'],
      backtest: null,
    });

    useAppStore.getState().setPythonStudioOpen(true, 'indicator');
    render(
      <>
        <PythonStudioModal dockSide="right" />
        <IndicatorsModal />
      </>,
    );

    // 1. Compile custom Indicator -> auto-added to "My Indicator"
    fireEvent.change(screen.getByTestId('py-script-name-input'), { target: { value: 'VWAP Scalp Alpha' } });
    fireEvent.click(screen.getByTestId('py-run-script-btn'));
    await waitFor(() => {
      expect(
        useAppStore.getState().customScripts.some(
          (s) => s.name === 'VWAP Scalp Alpha' && s.mode === 'indicator',
        ),
      ).toBe(true);
    });

    // 2. Switch to Strategy mode & compile -> auto-added to "My Strategy"
    fireEvent.click(screen.getByTestId('py-mode-backtest'));
    fireEvent.change(screen.getByTestId('py-script-name-input'), { target: { value: 'EMA Breakout Strat' } });
    fireEvent.click(screen.getByTestId('py-run-script-btn'));
    await waitFor(() => {
      expect(
        useAppStore.getState().customScripts.some(
          (s) => s.name === 'EMA Breakout Strat' && s.mode === 'backtest',
        ),
      ).toBe(true);
    });

    // 3. Open IndicatorsModal and verify both sections show their respective compiled scripts
    useAppStore.getState().setIndicatorsModalOpen(true);
    fireEvent.click(await screen.findByTestId('indicators-pill-my_indicators'));
    expect(screen.getByTestId('indicators-modal-list')).toHaveTextContent('VWAP Scalp Alpha');
    expect(screen.getByTestId('indicators-modal-list')).not.toHaveTextContent('EMA Breakout Strat');

    fireEvent.click(screen.getByTestId('indicators-pill-my_strategies'));
    expect(screen.getByTestId('indicators-modal-list')).toHaveTextContent('EMA Breakout Strat');
    expect(screen.getByTestId('indicators-modal-list')).not.toHaveTextContent('VWAP Scalp Alpha');
  });

  it('runs Python script backtest, plots overlays & markers, and saves script', async () => {
    vi.spyOn(backendClient, 'fetchPythonScripts').mockResolvedValue({
      templates: [
        {
          id: 'tpl_ema_cross_strategy',
          name: 'EMA 9 / 21 Crossover Strategy',
          mode: 'backtest',
          overlay: true,
          builtin: true,
          code: 'plot(ta.ema(close, 9), name="EMA 9")',
        },
      ],
      scripts: [],
    });
    vi.spyOn(backendClient, 'runPythonScript').mockResolvedValue({
      ok: true,
      symbol: 'SOLUSDT',
      timeframe: '1h',
      candleCount: 1,
      elapsedMs: 2.1,
      plots: [
        {
          key: 'plot_1',
          name: 'EMA 9',
          color: '#22D3EE',
          lineWidth: 2,
          dashed: false,
          overlay: true,
          data: [{ time: 1700000000, value: 102 }],
        },
      ],
      markers: [{ timeSec: 1700000000, side: 'BUY', price: 102, label: 'Long' }],
      logs: ['Done'],
      backtest: {
        metrics: {
          initialCapital: 100000,
          finalEquity: 104500,
          netProfit: 4500,
          netProfitPct: 4.5,
          totalTrades: 3,
          winningTrades: 2,
          losingTrades: 1,
          winRatePct: 66.67,
          profitFactor: 2.4,
          expectancy: 1500,
          grossProfit: 6000,
          grossLoss: 1500,
          maxDrawdown: 900,
          maxDrawdownPct: 0.9,
          sharpeRatio: 1.85,
          avgWin: 3000,
          avgLoss: -1500,
          avgHoldBars: 6,
        },
        trades: [
          {
            id: 1,
            side: 'LONG',
            entryTimeSec: 1700000000,
            exitTimeSec: 1700018000,
            entryPrice: 100,
            exitPrice: 104.5,
            qty: 1000,
            pnl: 4500,
            pnlPct: 4.5,
            exitReason: 'TP',
            barsHeld: 5,
          },
        ],
        equityCurve: [
          { timeSec: 1700000000, equity: 100000, drawdownPct: 0 },
          { timeSec: 1700018000, equity: 104500, drawdownPct: 0 },
        ],
        markers: [{ timeSec: 1700000000, side: 'BUY', price: 102, label: 'Long' }],
      },
    });
    vi.spyOn(backendClient, 'savePythonScript').mockResolvedValue({
      ok: true,
      script: {
        id: 'py_custom1',
        name: 'EMA 9 / 21 Crossover Strategy',
        mode: 'backtest',
        overlay: true,
        code: 'plot(ta.ema(close, 9), name="EMA 9")',
      },
      scripts: [
        {
          id: 'py_custom1',
          name: 'EMA 9 / 21 Crossover Strategy',
          mode: 'backtest',
          overlay: true,
          code: 'plot(ta.ema(close, 9), name="EMA 9")',
        },
      ],
    });

    useAppStore.getState().setPythonStudioOpen(true, 'backtest');
    render(<PythonStudioModal />);

    fireEvent.click(screen.getByTestId('py-run-script-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('py-backtest-summary')).toHaveTextContent('+$4,500');
    });

    expect(useAppStore.getState().activePythonOverlays).toHaveLength(1);
    expect(useAppStore.getState().activePythonMarkers).toHaveLength(1);

    fireEvent.click(screen.getByTestId('py-result-tab-trades'));
    expect(screen.getByTestId('python-studio-modal')).toHaveTextContent('TP');

    fireEvent.click(screen.getByTestId('py-save-script-btn'));
    await waitFor(() => {
      expect(
        useAppStore.getState().customScripts.some((s) => s.id === 'py_custom1'),
      ).toBe(true);
    });
  });

  it('passes lookbackDays when selecting 1 Year or Custom Days/Months/Years backtest range', async () => {
    vi.spyOn(backendClient, 'fetchPythonScripts').mockResolvedValue({ templates: [], scripts: [] });
    const runSpy = vi.spyOn(backendClient, 'runPythonScript').mockResolvedValue({
      ok: true,
      symbol: 'SOLUSDT',
      timeframe: '1h',
      candleCount: 8760,
      startTimeSec: 1700000000,
      endTimeSec: 1731536000,
      elapsedMs: 12.4,
      plots: [],
      markers: [],
      logs: [],
      backtest: null,
    });

    useAppStore.getState().setPythonStudioOpen(true, 'backtest');
    render(<PythonStudioModal />);

    fireEvent.change(screen.getByTestId('py-range-select'), { target: { value: '1y' } });
    fireEvent.click(screen.getByTestId('py-run-script-btn'));

    await waitFor(() => {
      expect(runSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          lookbackDays: 365,
          candles: [],
        }),
      );
    });

    fireEvent.change(screen.getByTestId('py-range-select'), { target: { value: 'custom_len' } });
    fireEvent.change(screen.getByTestId('py-custom-len-input'), { target: { value: '6' } });
    fireEvent.change(screen.getByTestId('py-custom-unit-select'), { target: { value: 'months' } });
    fireEvent.click(screen.getByTestId('py-run-script-btn'));

    await waitFor(() => {
      expect(runSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          lookbackDays: 180,
          candles: [],
        }),
      );
    });

    // Clear button clears the code editor
    expect((screen.getByTestId('py-code-editor') as HTMLTextAreaElement).value.length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('py-clear-code-btn'));
    expect((screen.getByTestId('py-code-editor') as HTMLTextAreaElement).value).toBe('');
  });
});
