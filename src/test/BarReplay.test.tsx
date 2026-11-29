import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
import { TopToolbar } from '../components/layout/TopToolbar';
import { ReplayControlBar } from '../components/chart/ReplayControlBar';
import { findNearestCandleIndex } from '../components/chart/CandlestickChartWorkspace';
import type { CanonicalCandle, Instrument } from '../types/market';

const mockInstrument: Instrument = {
  id: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / US Dollar',
  assetCategory: 'CRYPTO',
  baseCurrency: 'BTC',
  quoteCurrency: 'USDT',
  dataProvider: 'BINANCE',
  productType: 'SPOT',
  pricePrecision: 2,
  pipSize: 0.01,
  isActive: true,
  feedStatus: 'ACTIVE',
};

function generateMockCandles(count: number, startMs = 1700000000000, stepMs = 60000): CanonicalCandle[] {
  const list: CanonicalCandle[] = [];
  let price = 50000;
  for (let i = 0; i < count; i++) {
    const openTimeMs = startMs + i * stepMs;
    const open = price;
    const high = open + 100;
    const low = open - 100;
    const close = open + 50;
    const volume = 10 + i;
    price = close;
    list.push({
      instrumentId: mockInstrument.id,
      symbol: mockInstrument.symbol,
      timeframe: '1m',
      openTimeMs,
      open,
      high,
      low,
      close,
      volume,
      isComplete: true,
      source: 'LIVE_STREAM',
      ingestedAt: new Date().toISOString(),
    });
  }
  return list;
}

describe('Bar Replay (Historical Simulation Engine & UI)', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        instruments: [mockInstrument],
        selectedInstrumentId: mockInstrument.id,
        selectedSymbol: mockInstrument.symbol,
        activeTimeframe: '1m',
        candles: generateMockCandles(10),
        isReplayActive: false,
        isReplaySelecting: false,
        replayCutIndex: 0,
        replaySpeedMs: 1000,
        isReplayPlaying: false,
        replayFullCandles: [],
      });
    });
  });

  afterEach(() => {
    vi.clearAllTimers();
  });

  describe('findNearestCandleIndex helper', () => {
    it('returns -1 for empty candles list', () => {
      expect(findNearestCandleIndex([], 1700000000)).toBe(-1);
    });

    it('finds exact matching candle index', () => {
      const candles = generateMockCandles(5, 1700000000000, 60000);
      const targetSec = Math.floor(candles[2].openTimeMs / 1000);
      expect(findNearestCandleIndex(candles, targetSec)).toBe(2);
    });

    it('snaps to nearest candle when time is between bars', () => {
      const candles = generateMockCandles(5, 1700000000000, 60000);
      const sec0 = Math.floor(candles[1].openTimeMs / 1000);
      // 10 seconds after candle 1 open (closer to candle 1 than candle 2 which is 60s later)
      expect(findNearestCandleIndex(candles, sec0 + 10)).toBe(1);
      // 50 seconds after candle 1 open (closer to candle 2)
      expect(findNearestCandleIndex(candles, sec0 + 50)).toBe(2);
    });

    it('clamps to first or last candle when click time is outside range', () => {
      const candles = generateMockCandles(5, 1700000000000, 60000);
      expect(findNearestCandleIndex(candles, 1000)).toBe(0);
      expect(findNearestCandleIndex(candles, 2000000000)).toBe(4);
    });
  });

  describe('Store Actions for Bar Replay', () => {
    it('startReplaySelect initializes replay mode and preserves full candles pool', () => {
      const originalCandles = generateMockCandles(10);
      act(() => {
        useAppStore.setState({ candles: originalCandles });
        useAppStore.getState().startReplaySelect();
      });

      const state = useAppStore.getState();
      expect(state.isReplayActive).toBe(true);
      expect(state.isReplaySelecting).toBe(true);
      expect(state.isReplayPlaying).toBe(false);
      expect(state.replayFullCandles.length).toBe(10);
      expect(state.replayCutIndex).toBe(9);
    });

    it('cancelReplaySelect exits selecting mode without ending replay', () => {
      act(() => {
        useAppStore.getState().startReplaySelect();
        useAppStore.getState().cancelReplaySelect();
      });

      const state = useAppStore.getState();
      expect(state.isReplayActive).toBe(true);
      expect(state.isReplaySelecting).toBe(false);
    });

    it('setReplayCutIndex truncates visible candles and clamps indices safely', () => {
      const originalCandles = generateMockCandles(10);
      act(() => {
        useAppStore.setState({ candles: originalCandles });
        useAppStore.getState().startReplaySelect();
        useAppStore.getState().setReplayCutIndex(4);
      });

      let state = useAppStore.getState();
      expect(state.replayCutIndex).toBe(4);
      expect(state.candles.length).toBe(5); // indices 0..4 = 5 candles
      expect(state.candles[state.candles.length - 1].openTimeMs).toBe(originalCandles[4].openTimeMs);
      expect(state.replayFullCandles.length).toBe(10);
      expect(state.isReplaySelecting).toBe(false);

      // Clamps beyond length
      act(() => {
        useAppStore.getState().setReplayCutIndex(999);
      });
      state = useAppStore.getState();
      expect(state.replayCutIndex).toBe(9);
      expect(state.candles.length).toBe(10);

      // Clamps negative
      act(() => {
        useAppStore.getState().setReplayCutIndex(-5);
      });
      state = useAppStore.getState();
      expect(state.replayCutIndex).toBe(0);
      expect(state.candles.length).toBe(1);
    });

    it('stepReplayForward advances 1 bar and pauses at the end', () => {
      const originalCandles = generateMockCandles(5);
      act(() => {
        useAppStore.setState({ candles: originalCandles });
        useAppStore.getState().startReplaySelect();
        useAppStore.getState().setReplayCutIndex(2);
      });

      expect(useAppStore.getState().candles.length).toBe(3);

      act(() => {
        useAppStore.getState().stepReplayForward();
      });
      expect(useAppStore.getState().replayCutIndex).toBe(3);
      expect(useAppStore.getState().candles.length).toBe(4);

      act(() => {
        useAppStore.getState().stepReplayForward();
      });
      expect(useAppStore.getState().replayCutIndex).toBe(4);
      expect(useAppStore.getState().candles.length).toBe(5);
      expect(useAppStore.getState().isReplayPlaying).toBe(false);

      // At end, does not exceed
      act(() => {
        useAppStore.getState().stepReplayForward();
      });
      expect(useAppStore.getState().replayCutIndex).toBe(4);
      expect(useAppStore.getState().candles.length).toBe(5);
    });

    it('stepReplayBackward rewinds 1 bar', () => {
      const originalCandles = generateMockCandles(5);
      act(() => {
        useAppStore.setState({ candles: originalCandles });
        useAppStore.getState().startReplaySelect();
        useAppStore.getState().setReplayCutIndex(3);
      });

      expect(useAppStore.getState().candles.length).toBe(4);

      act(() => {
        useAppStore.getState().stepReplayBackward();
      });
      expect(useAppStore.getState().replayCutIndex).toBe(2);
      expect(useAppStore.getState().candles.length).toBe(3);

      act(() => {
        useAppStore.getState().stepReplayBackward();
        useAppStore.getState().stepReplayBackward();
      });
      expect(useAppStore.getState().replayCutIndex).toBe(0);
      expect(useAppStore.getState().candles.length).toBe(1);

      // At 0, does not go negative
      act(() => {
        useAppStore.getState().stepReplayBackward();
      });
      expect(useAppStore.getState().replayCutIndex).toBe(0);
      expect(useAppStore.getState().candles.length).toBe(1);
    });

    it('toggleReplayPlay starts and pauses auto playback', () => {
      const originalCandles = generateMockCandles(5);
      act(() => {
        useAppStore.setState({ candles: originalCandles });
        useAppStore.getState().startReplaySelect();
        useAppStore.getState().setReplayCutIndex(2);
      });

      act(() => {
        useAppStore.getState().toggleReplayPlay();
      });
      expect(useAppStore.getState().isReplayPlaying).toBe(true);

      act(() => {
        useAppStore.getState().toggleReplayPlay();
      });
      expect(useAppStore.getState().isReplayPlaying).toBe(false);
    });

    it('setReplaySpeed clamps interval ms between 50ms and 10000ms', () => {
      act(() => {
        useAppStore.getState().setReplaySpeed(500);
      });
      expect(useAppStore.getState().replaySpeedMs).toBe(500);

      act(() => {
        useAppStore.getState().setReplaySpeed(10);
      });
      expect(useAppStore.getState().replaySpeedMs).toBe(50);

      act(() => {
        useAppStore.getState().setReplaySpeed(20000);
      });
      expect(useAppStore.getState().replaySpeedMs).toBe(10000);
    });

    it('exitReplay restores full candles pool and cleans up state', () => {
      const originalCandles = generateMockCandles(8);
      act(() => {
        useAppStore.setState({ candles: originalCandles });
        useAppStore.getState().startReplaySelect();
        useAppStore.getState().setReplayCutIndex(2);
      });

      expect(useAppStore.getState().candles.length).toBe(3);

      act(() => {
        useAppStore.getState().exitReplay();
      });

      const state = useAppStore.getState();
      expect(state.isReplayActive).toBe(false);
      expect(state.isReplaySelecting).toBe(false);
      expect(state.isReplayPlaying).toBe(false);
      expect(state.replayCutIndex).toBe(0);
      expect(state.replayFullCandles.length).toBe(0);
      expect(state.candles.length).toBe(8);
    });

    it('switching instrument or timeframe resets replay mode cleanly', () => {
      act(() => {
        useAppStore.getState().startReplaySelect();
        useAppStore.getState().setReplayCutIndex(2);
      });
      expect(useAppStore.getState().isReplayActive).toBe(true);

      act(() => {
        useAppStore.getState().setActiveTimeframe('5m');
      });
      expect(useAppStore.getState().isReplayActive).toBe(false);
    });
  });

  describe('TopToolbar Bar Replay Button', () => {
    it('renders toolbar replay button and toggles replay mode', () => {
      render(<TopToolbar />);
      const replayBtn = screen.getByTestId('toolbar-replay-button');
      expect(replayBtn).toBeInTheDocument();
      expect(replayBtn).toHaveTextContent('Replay');

      // Click to activate
      act(() => {
        fireEvent.click(replayBtn);
      });
      expect(useAppStore.getState().isReplayActive).toBe(true);
      expect(useAppStore.getState().isReplaySelecting).toBe(true);

      // Click again to exit
      act(() => {
        fireEvent.click(replayBtn);
      });
      expect(useAppStore.getState().isReplayActive).toBe(false);
    });
  });

  describe('ReplayControlBar Component', () => {
    beforeEach(() => {
      const mockCandles = generateMockCandles(6);
      act(() => {
        useAppStore.setState({
          candles: mockCandles.slice(0, 3),
          replayFullCandles: mockCandles,
          replayCutIndex: 2,
          isReplayActive: true,
          isReplaySelecting: false,
          isReplayPlaying: false,
          replaySpeedMs: 1000,
        });
      });
    });

    it('renders floating player bar with all required controls', () => {
      render(<ReplayControlBar />);
      expect(screen.getByTestId('replay-control-bar')).toBeInTheDocument();
      expect(screen.getByTestId('replay-jump-button')).toBeInTheDocument();
      expect(screen.getByTestId('replay-step-backward-button')).toBeInTheDocument();
      expect(screen.getByTestId('replay-play-pause-button')).toBeInTheDocument();
      expect(screen.getByTestId('replay-step-forward-button')).toBeInTheDocument();
      expect(screen.getByTestId('replay-speed-button')).toBeInTheDocument();
      expect(screen.getByTestId('replay-status-bar')).toBeInTheDocument();
      expect(screen.getByTestId('replay-exit-button')).toBeInTheDocument();

      // Displays bar counter
      expect(screen.getByTestId('replay-status-bar')).toHaveTextContent('Bar 3 / 6');
    });

    it('steps forward on step forward click and updates bar counter', () => {
      render(<ReplayControlBar />);
      const stepFwdBtn = screen.getByTestId('replay-step-forward-button');

      act(() => {
        fireEvent.click(stepFwdBtn);
      });

      expect(useAppStore.getState().replayCutIndex).toBe(3);
      expect(screen.getByTestId('replay-status-bar')).toHaveTextContent('Bar 4 / 6');
    });

    it('steps backward on step backward click', () => {
      render(<ReplayControlBar />);
      const stepBackBtn = screen.getByTestId('replay-step-backward-button');

      act(() => {
        fireEvent.click(stepBackBtn);
      });

      expect(useAppStore.getState().replayCutIndex).toBe(1);
      expect(screen.getByTestId('replay-status-bar')).toHaveTextContent('Bar 2 / 6');
    });

    it('toggles play/pause state when play button is clicked', () => {
      render(<ReplayControlBar />);
      const playBtn = screen.getByTestId('replay-play-pause-button');

      act(() => {
        fireEvent.click(playBtn);
      });
      expect(useAppStore.getState().isReplayPlaying).toBe(true);

      act(() => {
        fireEvent.click(playBtn);
      });
      expect(useAppStore.getState().isReplayPlaying).toBe(false);
    });

    it('opens speed selector and changes playback speed', () => {
      render(<ReplayControlBar />);
      const speedBtn = screen.getByTestId('replay-speed-button');

      act(() => {
        fireEvent.click(speedBtn);
      });
      expect(screen.getByTestId('replay-speed-popover')).toBeInTheDocument();

      const speed500 = screen.getByTestId('replay-speed-option-500');
      act(() => {
        fireEvent.click(speed500);
      });

      expect(useAppStore.getState().replaySpeedMs).toBe(500);
      expect(screen.queryByTestId('replay-speed-popover')).not.toBeInTheDocument();
    });

    it('exits replay mode when exit button is clicked', () => {
      render(<ReplayControlBar />);
      const exitBtn = screen.getByTestId('replay-exit-button');

      act(() => {
        fireEvent.click(exitBtn);
      });

      expect(useAppStore.getState().isReplayActive).toBe(false);
    });
  });

  describe('Replay Mode Paper Trading (Backtesting Simulator)', () => {
    beforeEach(() => {
      const candles = generateMockCandles(10);
      act(() => {
        useAppStore.setState({
          selectedSymbol: mockInstrument.symbol,
          selectedInstrumentId: mockInstrument.id,
          instruments: [mockInstrument],
          candles: candles.slice(0, 5),
          replayFullCandles: candles,
          isReplayActive: true,
          isReplaySelecting: false,
          isReplayPlaying: false,
          replayCutIndex: 4,
          tickerSnapshots: {
            [mockInstrument.id]: {
              instrumentId: mockInstrument.id,
              lastPrice: 99999,
              changePercent: 2.5,
              volume: 500,
              isPartial: false,
              updatedAtMs: Date.now(),
            },
          },
          paperPositions: [],
          paperOrders: [],
          paperTradeHistory: [],
          paperAccount: {
            initialBalance: 100000,
            balance: 100000,
            equity: 100000,
            currency: 'USD',
          },
        });
      });
    });

    it('executes paper trades at historical replay candle price, not live ticker', () => {
      const state = useAppStore.getState();
      const currentReplayCandle = state.candles[4];

      act(() => {
        state.placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 1,
        });
      });

      const updated = useAppStore.getState();
      expect(updated.paperPositions.length).toBe(1);
      const pos = updated.paperPositions[0];
      // Must equal historical replay candle close, NOT live ticker 99999
      expect(pos.entryPrice).toBe(currentReplayCandle.close);
      expect(pos.entryPrice).not.toBe(99999);
      expect(pos.isReplay).toBe(true);
    });

    it('evaluates open positions and triggers Take Profit as replay steps forward', async () => {
      vi.useFakeTimers();
      const state = useAppStore.getState();

      // Buy with Take Profit set 3 bars ahead so +$200 gross move exceeds Binance 0.20% round-trip Spot fees
      const targetCandle = state.replayFullCandles[7];
      act(() => {
        state.placePaperOrder({
          side: 'BUY',
          type: 'MARKET',
          qty: 1,
          takeProfit: targetCandle.high,
        });
      });

      expect(useAppStore.getState().paperPositions.length).toBe(1);

      // Step replay forward through bars 5, 6, 7
      for (let step = 0; step < 3; step++) {
        act(() => {
          useAppStore.getState().stepReplayForward();
        });
        act(() => {
          vi.runAllTimers();
        });
      }

      const afterStep = useAppStore.getState();
      // Position should have closed due to Take Profit hit with positive net P&L after fees
      expect(afterStep.paperPositions.length).toBe(0);
      expect(afterStep.paperTradeHistory.length).toBe(1);
      expect(afterStep.paperTradeHistory[0].reason).toBe('TAKE_PROFIT');
      expect(afterStep.paperTradeHistory[0].isReplay).toBe(true);
      expect(afterStep.paperTradeHistory[0].realizedPnl).toBeGreaterThan(0);
      vi.useRealTimers();
    });

    it('renders Trade button and live P&L badge on ReplayControlBar when replay position is active', () => {
      // Setup active replay position
      act(() => {
        useAppStore.setState({
          paperPositions: [
            {
              id: 'pos-replay-1',
              instrumentId: mockInstrument.id,
              symbol: mockInstrument.symbol,
              side: 'BUY',
              qty: 1,
              entryPrice: 50000,
              entryTimeMs: 1700000000000,
              currentPrice: 50500,
              unrealizedPnl: 500,
              unrealizedPnlPercent: 1.0,
              isReplay: true,
            },
          ],
        });
      });

      render(<ReplayControlBar />);
      expect(screen.getByTestId('replay-trade-toggle-button')).toBeInTheDocument();
      const pnlBadge = screen.getByTestId('replay-pnl-indicator');
      expect(pnlBadge).toBeInTheDocument();
      expect(pnlBadge.textContent).toContain('+$500.00');

      // Clicking trade button toggles paper bottom panel
      const tradeBtn = screen.getByTestId('replay-trade-toggle-button');
      act(() => {
        fireEvent.click(tradeBtn);
      });
      expect(useAppStore.getState().isPaperBottomPanelOpen).toBe(true);
    });
  });
});
