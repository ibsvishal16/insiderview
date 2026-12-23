import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { PriceAxisQuickActionOverlay } from '../components/chart/PriceAxisQuickActionOverlay';
import { ReplayControlBar } from '../components/chart/ReplayControlBar';
import {
  buildSubBarReplayTicks,
  resolveSubBarTimeframe,
  sliceSubBarsForParent,
} from '../utils/tickReplayEngine';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';

function makeCandle(
  openTimeMs: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  timeframe: CanonicalCandle['timeframe'] = '15m',
  symbol = 'EURUSD',
): CanonicalCandle {
  return {
    symbol,
    timeframe,
    openTimeMs,
    open,
    high,
    low,
    close,
    volume,
    isComplete: true,
    source: 'rest',
    ingestedAt: new Date(openTimeMs).toISOString(),
  };
}

describe('TradingView Polish: Price-Axis + Quick Action Button & Multi-Timeframe Sub-Bar Smooth Replay', () => {
  beforeEach(() => {
    useAppStore.setState({
      selectedSymbol: 'EURUSD',
      selectedInstrumentId: 'SWISSQUOTE:FOREX:EURUSD',
      activeTimeframe: '15m',
      connectedTradingAccount: 'PAPER',
      paperDefaultQty: 1,
      paperOrders: [],
      paperPositions: [],
      isCreateAlertModalOpen: false,
      createAlertTarget: null,
      isReplayActive: false,
      isReplaySelecting: false,
      isReplayPlaying: false,
      replayCutIndex: 0,
      replayGranularity: 'bar',
      replayTicksPerBar: 12,
      replayTickIndex: 0,
      replayCurrentTicks: [],
      replaySubBarTimeframe: null,
      replaySubBarCandles: [],
      replaySubBarLoading: false,
      replaySubBarSource: null,
      replayFullCandles: [],
      candles: [makeCandle(Date.UTC(2026, 11, 23, 8, 0, 0), 1.0675, 1.0685, 1.0672, 1.068, 500)],
      latestLiveCandle: makeCandle(Date.UTC(2026, 11, 23, 8, 0, 0), 1.0675, 1.0685, 1.0672, 1.068, 500),
      tickerSnapshots: {},
    });
  });

  describe('1. Price-Axis + Quick Alert / Limit / Stop / H-Line Overlay', () => {
    function mountPriceAxisOverlay(options?: {
      priceFromY?: (chartY: number) => number;
      isDisabled?: boolean;
      onAddHorizontalLine?: (price: number) => void;
    }) {
      const priceFromY = options?.priceFromY ?? ((y: number) => 1.072 - (y / 500) * 0.008);
      const mockController = {
        getIsDisposed: () => false,
        getPlotAreaBounds: () => ({ left: 0, top: 0, width: 900, height: 500 }),
        coordinateToPrice: (chartY: number) => priceFromY(chartY),
      } as unknown as CandlestickChartController;
      const controllerRef = { current: mockController };
      const wrapperRef: React.MutableRefObject<HTMLDivElement | null> = { current: null };
      const onAddHorizontalLine = options?.onAddHorizontalLine ?? vi.fn();

      const Wrapper: React.FC = () => {
        const [mounted, setMounted] = React.useState(false);
        return (
          <div
            ref={(el) => {
              wrapperRef.current = el;
              if (el && !mounted) setMounted(true);
            }}
            data-testid="mock-chart-wrapper"
            style={{ position: 'relative', width: 970, height: 500 }}
          >
            {mounted && (
              <PriceAxisQuickActionOverlay
                controllerRef={controllerRef}
                wrapperRef={wrapperRef}
                plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
                appTheme="dark"
                priceScalePosition="right"
                pricePrecision={5}
                selectedSymbol="EURUSD"
                effectiveInstrumentId="SWISSQUOTE:FOREX:EURUSD"
                activeInstrument={undefined}
                isReplayActive={false}
                isDisabled={Boolean(options?.isDisabled)}
                onAddHorizontalLine={onAddHorizontalLine}
              />
            )}
          </div>
        );
      };

      const utils = render(<Wrapper />);
      const wrapperEl = screen.getByTestId('mock-chart-wrapper');
      vi.spyOn(wrapperEl, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 970,
        bottom: 500,
        width: 970,
        height: 500,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      return { ...utils, wrapperEl, onAddHorizontalLine };
    }

    it('shows + pill on hover, offers Sell Limit / Buy Stop above market, opens pre-filled Alert, places orders, and draws horizontal line', () => {
      const onAddHLine = vi.fn();
      const { wrapperEl } = mountPriceAxisOverlay({ onAddHorizontalLine: onAddHLine });

      // Hover at y = 125 -> price = 1.07000 (ABOVE current market price 1.06800)
      fireEvent.mouseMove(wrapperEl, { clientX: 600, clientY: 125, buttons: 0 });
      const plusBtn = screen.getByTestId('price-axis-quick-plus-btn');
      expect(plusBtn).toBeInTheDocument();

      // Open TradingView quick action menu
      fireEvent.click(plusBtn);
      const menu = screen.getByTestId('price-axis-quick-menu');
      expect(menu).toBeInTheDocument();
      expect(screen.getByTestId('price-axis-quick-add-alert')).toHaveTextContent('1.07000');
      expect(screen.getByTestId('price-axis-quick-order-primary')).toHaveTextContent(/Sell.*1\.07000.*Limit/i);
      expect(screen.getByTestId('price-axis-quick-order-secondary')).toHaveTextContent(/Buy.*1\.07000.*Stop/i);

      // 1. Click Add Alert -> opens Create Alert modal pre-filled at 1.07000
      fireEvent.click(screen.getByTestId('price-axis-quick-add-alert'));
      expect(useAppStore.getState().isCreateAlertModalOpen).toBe(true);
      expect(useAppStore.getState().createAlertTarget?.price).toBeCloseTo(1.07, 5);
      expect(useAppStore.getState().createAlertTarget?.symbol).toBe('EURUSD');
      expect(screen.queryByTestId('price-axis-quick-menu')).not.toBeInTheDocument();

      // 2. Re-open at y = 375 -> price = 1.06600 (BELOW current market price 1.06800) -> Buy Limit & Sell Stop
      fireEvent.mouseMove(wrapperEl, { clientX: 650, clientY: 375, buttons: 0 });
      fireEvent.click(screen.getByTestId('price-axis-quick-plus-btn'));
      expect(screen.getByTestId('price-axis-quick-order-primary')).toHaveTextContent(/Buy.*1\.06600.*Limit/i);
      expect(screen.getByTestId('price-axis-quick-order-secondary')).toHaveTextContent(/Sell.*1\.06600.*Stop/i);

      // Place Buy Limit order through routed order engine
      const placeOrderSpy = vi.spyOn(useAppStore.getState(), 'placeChartRoutedOrder').mockReturnValue({
        ok: true,
        routedTo: 'PAPER',
      });
      fireEvent.click(screen.getByTestId('price-axis-quick-order-primary'));
      expect(placeOrderSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          side: 'BUY',
          type: 'LIMIT',
          price: 1.066,
          symbol: 'EURUSD',
        }),
      );
      expect(screen.getByTestId('price-axis-quick-feedback')).toHaveTextContent(/Buy 1 EURUSD Limit @ 1\.06600/i);
      placeOrderSpy.mockRestore();

      // 3. Draw Horizontal Line at hovered price
      fireEvent.mouseMove(wrapperEl, { clientX: 650, clientY: 375, buttons: 0 });
      fireEvent.click(screen.getByTestId('price-axis-quick-plus-btn'));
      fireEvent.click(screen.getByTestId('price-axis-quick-draw-hline'));
      expect(onAddHLine).toHaveBeenCalledWith(1.066);

      // 4. Escape dismisses open menu cleanly
      fireEvent.mouseMove(wrapperEl, { clientX: 650, clientY: 250, buttons: 0 });
      fireEvent.click(screen.getByTestId('price-axis-quick-plus-btn'));
      expect(screen.getByTestId('price-axis-quick-menu')).toBeInTheDocument();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByTestId('price-axis-quick-menu')).not.toBeInTheDocument();
    });

    it('hides cleanly while dragging (buttons !== 0) or when disabled in drawing/replay-cut mode', () => {
      const { wrapperEl, rerender } = mountPriceAxisOverlay({ isDisabled: false });
      fireEvent.mouseMove(wrapperEl, { clientX: 500, clientY: 200, buttons: 0 });
      expect(screen.getByTestId('price-axis-quick-plus-btn')).toBeInTheDocument();

      // Active chart drag hides pill immediately
      fireEvent.mouseMove(wrapperEl, { clientX: 510, clientY: 200, buttons: 1 });
      expect(screen.queryByTestId('price-axis-quick-plus-btn')).not.toBeInTheDocument();

      // Disabled mode never mounts overlay
      rerender(
        <PriceAxisQuickActionOverlay
          controllerRef={{ current: null }}
          wrapperRef={{ current: wrapperEl as HTMLDivElement }}
          plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
          appTheme="dark"
          priceScalePosition="right"
          pricePrecision={5}
          selectedSymbol="EURUSD"
          effectiveInstrumentId="SWISSQUOTE:FOREX:EURUSD"
          activeInstrument={undefined}
          isReplayActive={false}
          isDisabled={true}
          onAddHorizontalLine={vi.fn()}
        />,
      );
      expect(screen.queryByTestId('price-axis-quick-plus-btn')).not.toBeInTheDocument();
    });
  });

  describe('2. Multi-Timeframe Sub-Bar Smooth Bar Replay Engine', () => {
    it('maps parent timeframes to optimal TradingView lower-timeframe sub-bar intervals', () => {
      expect(resolveSubBarTimeframe('1w')).toBe('4h');
      expect(resolveSubBarTimeframe('1d')).toBe('1h');
      expect(resolveSubBarTimeframe('4h')).toBe('15m');
      expect(resolveSubBarTimeframe('1h')).toBe('5m');
      expect(resolveSubBarTimeframe('30m')).toBe('1m');
      expect(resolveSubBarTimeframe('15m')).toBe('1m');
      expect(resolveSubBarTimeframe('5m')).toBe('1m');
      expect(resolveSubBarTimeframe('1m')).toBeNull();
    });

    it('reconstructs real chronological intra-bar price action from real 1m sub-candles with exact parent OHLCV closure', () => {
      const t0 = Date.UTC(2026, 11, 23, 10, 0, 0);
      // Parent 15m bullish candle: open 1.0700, high 1.0730, low 1.0680, close 1.0720, vol 1500
      // Real 1m path: FIRST rallies UP to 1.0728 (min 0), THEN dumps DOWN to 1.0682 (min 5), THEN closes UP 1.0720 (min 14)
      // (Opposite of naive bullish open->low->high->close synthetic path!)
      const parentBar = makeCandle(t0, 1.07, 1.073, 1.068, 1.072, 1500, '15m');
      const subBars1m: CanonicalCandle[] = [
        makeCandle(t0 - 60_000, 1.0695, 1.0701, 1.0694, 1.07, 80, '1m'), // outside (before)
        makeCandle(t0 + 0 * 60_000, 1.07, 1.0728, 1.0699, 1.0725, 300, '1m'), // min 0: UP spike first!
        makeCandle(t0 + 5 * 60_000, 1.0725, 1.0725, 1.0682, 1.0688, 500, '1m'), // min 5: deep drop
        makeCandle(t0 + 14 * 60_000, 1.0688, 1.0729, 1.0687, 1.072, 400, '1m'), // min 14: strong rally close
        makeCandle(t0 + 15 * 60_000, 1.072, 1.0724, 1.0715, 1.0722, 120, '1m'), // outside (next bar)
      ];

      const sliced = sliceSubBarsForParent(t0, t0 + 900_000, subBars1m);
      expect(sliced).toHaveLength(3);

      const { ticks, source } = buildSubBarReplayTicks(parentBar, subBars1m, 900_000, 12);
      expect(source).toBe('real');
      expect(ticks.length).toBe(9); // 3 sub-bars <= 6 -> 3 smooth sub-steps each

      // Early step (sub-bar 0) MUST reflect the real upward rally BEFORE minute 5's low exists!
      const afterMin0 = ticks[2].formingCandle;
      expect(afterMin0.high).toBeCloseTo(1.0728, 5);
      expect(afterMin0.low).toBeGreaterThan(1.0695); // Has NOT dropped to 1.0680 yet!
      expect(afterMin0.isComplete).toBe(false);

      // Mid step (sub-bar 1 = minute 5) introduces the real dump to 1.0682
      const afterMin5 = ticks[5].formingCandle;
      expect(afterMin5.low).toBeCloseTo(1.0682, 5);
      expect(afterMin5.isComplete).toBe(false);

      // Final step reconciles EXACT parent OHLCV invariants (zero drift vs closed 15m bar!)
      const finalTick = ticks[ticks.length - 1];
      expect(finalTick.formingCandle.open).toBe(1.07);
      expect(finalTick.formingCandle.high).toBe(1.073);
      expect(finalTick.formingCandle.low).toBe(1.068);
      expect(finalTick.formingCandle.close).toBe(1.072);
      expect(finalTick.formingCandle.volume).toBeCloseTo(1500, 5);
      expect(finalTick.formingCandle.isComplete).toBe(true);

      // Graceful synthetic fallback when no real sub-bars exist
      const fallback = buildSubBarReplayTicks(parentBar, [], 900_000, 10);
      expect(fallback.source).toBe('synthetic');
      expect(fallback.ticks.length).toBe(10);
      expect(fallback.ticks[fallback.ticks.length - 1].formingCandle.close).toBe(1.072);
    });

    it('wires SUB button in ReplayControlBar to step smoothly forward/backward through real LTF sub-bars and cleans up on exit', () => {
      const t0 = Date.UTC(2026, 11, 23, 10, 0, 0);
      const full15m = [
        makeCandle(t0, 1.068, 1.069, 1.0675, 1.0685, 400, '15m'),
        makeCandle(t0 + 900_000, 1.0685, 1.0715, 1.068, 1.071, 800, '15m'),
      ];
      const realSub1m = [
        makeCandle(t0 + 900_000, 1.0685, 1.0692, 1.0683, 1.0691, 200, '1m'),
        makeCandle(t0 + 900_000 + 300_000, 1.0691, 1.0704, 1.0681, 1.0702, 300, '1m'),
        makeCandle(t0 + 900_000 + 600_000, 1.0702, 1.0715, 1.07, 1.071, 300, '1m'),
      ];

      useAppStore.setState({ candles: full15m, activeTimeframe: '15m' });
      useAppStore.getState().setReplayCutIndex(0);
      useAppStore.getState().setReplaySubBarData({
        timeframe: '1m',
        candles: realSub1m,
        loading: false,
      });

      render(<ReplayControlBar />);
      const subBtn = screen.getByTestId('replay-subbar-toggle');
      expect(subBtn).toHaveTextContent('SUB 1m');

      fireEvent.click(subBtn);
      expect(useAppStore.getState().replayGranularity).toBe('subbar');

      // Step forward enters bar 1 at real sub-bar step 0 (forming)
      act(() => {
        useAppStore.getState().stepReplayForward();
      });
      let st = useAppStore.getState();
      expect(st.replayCutIndex).toBe(1);
      expect(st.replayTickIndex).toBe(0);
      expect(st.replaySubBarSource).toBe('real');
      expect(st.candles).toHaveLength(2);
      expect(st.candles[1].isComplete).toBe(false);

      // Step forward 2 sub-steps, then back 1 sub-step -> stays smoothly on bar 1 at step 1
      act(() => {
        useAppStore.getState().stepReplayForward();
        useAppStore.getState().stepReplayForward();
        useAppStore.getState().stepReplayBackward();
      });
      st = useAppStore.getState();
      expect(st.replayCutIndex).toBe(1);
      expect(st.replayTickIndex).toBe(1);

      // Exit replay clears sub-bar cache cleanly and restores full parent series
      act(() => {
        useAppStore.getState().exitReplay();
      });
      st = useAppStore.getState();
      expect(st.isReplayActive).toBe(false);
      expect(st.replaySubBarCandles).toHaveLength(0);
      expect(st.replaySubBarTimeframe).toBeNull();
      expect(st.candles).toHaveLength(2);
      expect(st.candles[1].isComplete).toBe(true);
    });
  });
});
