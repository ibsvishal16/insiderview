import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useAppStore } from '../store/useAppStore';
import { ObjectTreePanel } from '../components/layout/ObjectTreePanel';
import { getExchangeSpecification, INDIAN_INDEX_LOT_SIZES } from '../services/trading/ExchangeSpecEngine';
import { NSE_OPTION_LOT_SIZES } from '../services/trading/DualPaperAccounts';
import { runLocalPythonStrategy, type LocalPythonCandleInput } from '../chart-engine/local-python-strategy-engine';
import { BacktestClient, BacktestClientError } from '../v2/backtest/BacktestClient';
import { analyzeStrategyPayoff, type StrategyLeg } from '../components/scanner/payoff-engine';
import { getVisibleMultiChartTabs } from '../utils/multiChartSyncBus';
import { rendererFrameCapController } from '../utils/frameRateLimiter';
import type { CanonicalCandle, Instrument } from '../types/market';

function makeInstrument(overrides: Partial<Instrument> = {}): Instrument {
  return {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether',
    assetCategory: 'CRYPTO',
    productType: 'SPOT',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    pipSize: 0.01,
    pricePrecision: 2,
    feedStatus: 'LIVE',
    dataProvider: 'BINANCE',
    isActive: true,
    ...overrides,
  };
}

function makeCandles(
  count: number,
  stepSec = 3600,
  priceFn: (i: number) => { o: number; h: number; l: number; c: number } = (i) => {
    const base = 100 + i;
    return { o: base, h: base + 2, l: base - 2, c: base + 1 };
  },
): CanonicalCandle[] {
  const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const out: CanonicalCandle[] = [];
  for (let i = 0; i < count; i += 1) {
    const p = priceFn(i);
    const openTimeMs = startMs + i * stepSec * 1000;
    out.push({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: stepSec === 86400 ? '1d' : '1h',
      openTimeMs,
      open: p.o,
      high: p.h,
      low: p.l,
      close: p.c,
      volume: 100,
      isComplete: true,
      source: 'BINANCE',
      ingestedAt: new Date(openTimeMs).toISOString(),
    });
  }
  return out;
}

describe('Layers, Object Tree, Multi-Chart & Backtest Deep Audit Regressions', () => {
  beforeEach(() => {
    const storeMap = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (storeMap.has(k) ? storeMap.get(k)! : null),
        setItem: (k: string, v: string) => {
          storeMap.set(k, String(v));
        },
        removeItem: (k: string) => {
          storeMap.delete(k);
        },
        clear: () => {
          storeMap.clear();
        },
      },
    });
    useAppStore.getState().exitReplay();
    useAppStore.getState().resetPaperAccount(100_000, 'binance_usd');
    useAppStore.getState().resetPaperAccount(500_000, 'nse_inr');
    useAppStore.getState().resetPaperAccount(100_000, 'exness_usd');
    useAppStore.getState().switchPaperAccount('binance_usd');
  });

  describe('1. Multi-Chart Layout, Object Tree & Layer Sync', () => {
    it('syncs visible 3l/3c/4x slots cleanly even when special tabs (COT/Calendar) precede regular tabs, and auto-downgrades layout on tab close', () => {
      const btcInst = makeInstrument();
      const ethInst = makeInstrument({
        id: 'BINANCE:SPOT:ETHUSDT',
        symbol: 'ETHUSDT',
        displayName: 'Ethereum / Tether',
        baseCurrency: 'ETH',
      });

      useAppStore.setState({
        instruments: [btcInst, ethInst],
        chartTabs: [
          { id: 'tab-cot', title: 'COT Report', instrumentId: 'COT:REPORT', symbol: 'COT', timeframe: '1w', chartType: 'candlestick', tabType: 'cot' },
          { id: 'tab-cal', title: 'Calendar', instrumentId: 'CALENDAR:EVENTS', symbol: 'CALENDAR', timeframe: '1d', chartType: 'candlestick', tabType: 'calendar' },
          { id: 'tab-1', title: 'BTCUSDT · 1h', instrumentId: btcInst.id, symbol: 'BTCUSDT', timeframe: '1h', chartType: 'candlestick' },
          { id: 'tab-2', title: 'BTCUSDT · 15m', instrumentId: btcInst.id, symbol: 'BTCUSDT', timeframe: '15m', chartType: 'candlestick' },
          { id: 'tab-3', title: 'BTCUSDT · 5m', instrumentId: btcInst.id, symbol: 'BTCUSDT', timeframe: '5m', chartType: 'candlestick' },
        ],
        activeTabId: 'tab-1',
        multiChartLayout: '3l',
        multiChartSync: { crosshair: true, symbol: true, timeframe: true },
        selectedInstrumentId: btcInst.id,
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '1h',
      });

      const visible = getVisibleMultiChartTabs(useAppStore.getState().chartTabs, 'tab-1', '3l');
      expect(visible.map((t) => t.id)).toEqual(['tab-1', 'tab-2', 'tab-3']);

      // Symbol sync updates all 3 regular slots and leaves COT/Calendar special tabs untouched
      useAppStore.getState().setSelectedInstrument(ethInst);
      const afterSym = useAppStore.getState().chartTabs;
      expect(afterSym.find((t) => t.id === 'tab-cot')?.symbol).toBe('COT');
      expect(afterSym.find((t) => t.id === 'tab-cal')?.symbol).toBe('CALENDAR');
      expect(afterSym.find((t) => t.id === 'tab-1')?.symbol).toBe('ETHUSDT');
      expect(afterSym.find((t) => t.id === 'tab-2')?.symbol).toBe('ETHUSDT');
      expect(afterSym.find((t) => t.id === 'tab-3')?.symbol).toBe('ETHUSDT');

      // Closing one regular tab drops regular count from 3 -> 2 and auto-downgrades 3l -> 2h
      useAppStore.getState().closeChartTab('tab-3');
      expect(useAppStore.getState().multiChartLayout).toBe('2h');
    });

    it('ObjectTreePanel shows Chart Layers, selects Futures without switching to Spot, and routes FRVP/FRDP settings modals', () => {
      const spotBtc = makeInstrument({ displayName: 'BTC Spot' });
      const futBtc = makeInstrument({
        id: 'BINANCE_FUTURES:BTCUSDT',
        displayName: 'BTC Perp',
        productType: 'FUTURES',
        dataProvider: 'BINANCE_FUTURES',
      });

      useAppStore.setState({
        instruments: [spotBtc, futBtc],
        selectedInstrumentId: spotBtc.id,
        selectedSymbol: 'BTCUSDT',
        volumeBubbleSettings: { ...useAppStore.getState().volumeBubbleSettings, enabled: true },
        chartSettings: { ...useAppStore.getState().chartSettings, showHtfCandles: true, showTradingSessions: true },
        drawings: [
          {
            id: 'drw-fut-1',
            instrumentId: futBtc.id,
            tool: 'trendline',
            points: [{ timeSec: 1700000000, price: 60000 }, { timeSec: 1700003600, price: 61000 }],
            color: '#2962FF',
            lineWidth: 2,
            createdAtMs: Date.now(),
          },
          {
            id: 'drw-frvp-1',
            instrumentId: spotBtc.id,
            tool: 'frvp',
            points: [{ timeSec: 1700000000, price: 60000 }, { timeSec: 1700003600, price: 61000 }],
            color: '#2962FF',
            lineWidth: 1,
            createdAtMs: Date.now(),
          },
        ],
        isFRVPSettingsModalOpen: false,
      });

      render(<ObjectTreePanel />);
      // Chart Layers section renders active overlays
      expect(screen.getByText(/Big Trade Bubbles/i)).toBeInTheDocument();
      expect(screen.getByText(/Trading Sessions/i)).toBeInTheDocument();

      // Switch to All Charts scope to see the Futures drawing and click it -> must select Futures, NOT Spot!
      fireEvent.click(screen.getByTestId('object-tree-scope-all'));
      fireEvent.click(screen.getByTestId('desktop-object-tree-drawing-drw-fut-1'));
      expect(useAppStore.getState().selectedInstrumentId).toBe(futBtc.id);

      // Clicking Settings on FRVP drawing opens FRVP modal rather than basic editingDrawingId
      fireEvent.click(screen.getByTestId('desktop-object-tree-settings-drw-frvp-1'));
      expect(useAppStore.getState().isFRVPSettingsModalOpen).toBe(true);
      expect(useAppStore.getState().frvpSettingsModalTarget).toBe('frvp');
    });

    it('rendererFrameCapController.unregisterChartPanel cancels pending chart-* named channel callbacks', () => {
      const spy = vi.fn();
      rendererFrameCapController.registerChartPanel('slot-test-1', true);
      rendererFrameCapController.scheduleChartOverlay('slot-test-1', 'tick', spy);
      rendererFrameCapController.unregisterChartPanel('slot-test-1');
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('2. Bar Replay & Paper Trading Isolation, Multi-Account & Fill Realism', () => {
    it('blocks live tickerSnapshots during Replay, rejects NaN qty, isolates liveOrders, and preserves all 4 wallets on cancel/fill', () => {
      const btcInst = makeInstrument();
      const candles = makeCandles(20, 3600, (i) => ({
        o: 100 + i,
        h: 103 + i,
        l: 99 + i,
        c: 101 + i,
      }));

      useAppStore.setState({
        instruments: [btcInst],
        selectedInstrumentId: btcInst.id,
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '1h',
        candles,
        tickerSnapshots: {
          [btcInst.id]: {
            instrumentId: btcInst.id,
            lastPrice: 99_999,
            bidPrice: 99_990,
            askPrice: 100_010,
            changeAbs: 0,
            changePercent: 0,
            volume: 10,
            isPartial: false,
            updatedAtMs: Date.now(),
          },
        },
        liveOrders: [
          {
            id: 'live-1',
            broker: 'FYERS',
            instrumentId: btcInst.id,
            symbol: 'BTCUSDT',
            side: 'BUY',
            orderType: 'LIMIT',
            price: 100,
            qty: 1,
            stopLoss: null,
            takeProfit: null,
            currency: 'USD',
            status: 'OPEN',
            createdAtMs: Date.now(),
          },
        ],
      });

      // Set distinct NSE balance to verify multi-account persistence
      useAppStore.getState().setPaperAccountBalance(750_000, 'nse_inr');

      // Enter Replay at bar 5 (close = 106)
      useAppStore.getState().startReplaySelect();
      useAppStore.getState().setReplayCutIndex(5);

      // Invalid NaN qty must be rejected cleanly without poisoning balance/equity
      const badRes = useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'MARKET',
        qty: Number.NaN,
      });
      expect(badRes.ok).toBe(false);
      expect(Number.isFinite(useAppStore.getState().paperAccount.balance)).toBe(true);

      // Valid market buy in Replay must fill at replay candle close (~106), NEVER live ask (100,010)!
      const buyRes = useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'MARKET',
        qty: 1,
        stopLoss: 90,
        takeProfit: 130,
      });
      expect(buyRes.ok).toBe(true);
      const pos = useAppStore.getState().paperPositions[0];
      expect(pos.isReplay).toBe(true);
      expect(pos.entryPrice).toBe(106);

      // Replay evaluation must NOT touch liveOrders
      useAppStore.getState().evaluatePaperOrdersAndPositions(
        { open: 105, high: 112, low: 98, close: 110 },
        candles[6].openTimeMs,
        btcInst.id,
      );
      expect(useAppStore.getState().liveOrders[0].status).toBe('OPEN');

      // Place & cancel a resting order -> persisted localStorage must STILL contain nse_inr = 750,000
      const lim = useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'LIMIT',
        price: 95,
        qty: 1,
      });
      expect(lim.ok).toBe(true);
      useAppStore.getState().cancelPaperOrder(lim.orderId!);
      const stored = JSON.parse(window.localStorage.getItem('insiderview_paper_trading') || '{}');
      expect(stored.accountsById?.nse_inr?.balance).toBe(750_000);

      // Close position in Replay must use replay close (not live bid 99,990) and NOT write live riskManagerState
      const riskBefore = window.localStorage.getItem('insiderview_risk_mgr_state_v1');
      const closeRes = useAppStore.getState().closePaperPosition(pos.id);
      expect(closeRes.ok).toBe(true);
      expect(useAppStore.getState().paperTradeHistory[0].exitPrice).toBe(106);
      expect(window.localStorage.getItem('insiderview_risk_mgr_state_v1')).toBe(riskBefore);
    });

    it('executes open-gap SL/STOP/LIMIT fills realistically and prevents STOP_LIMIT pre-breakout false fills', () => {
      const btcInst = makeInstrument();
      useAppStore.setState({
        instruments: [btcInst],
        selectedInstrumentId: btcInst.id,
        selectedSymbol: 'BTCUSDT',
        candles: makeCandles(5, 3600, () => ({ o: 100, h: 102, l: 98, c: 100 })),
      });

      // 1. Open BUY @ 100 with SL = 95, then gap down open = 88 -> must exit at open (88), not 95!
      useAppStore.getState().placePaperOrder({ side: 'BUY', type: 'MARKET', qty: 1, stopLoss: 95 });
      useAppStore.getState().evaluatePaperOrdersAndPositions(
        { open: 88, high: 91, low: 85, close: 90 },
        Date.now(),
        btcInst.id,
      );
      expect(useAppStore.getState().paperPositions).toHaveLength(0);
      expect(useAppStore.getState().paperTradeHistory[0].exitPrice).toBe(88);

      // 2. BUY STOP @ 105 with gap-up open = 112 -> fills at open (112)
      useAppStore.getState().placePaperOrder({ side: 'BUY', type: 'STOP', price: 105, qty: 1 });
      useAppStore.getState().evaluatePaperOrdersAndPositions(
        { open: 112, high: 115, low: 110, close: 114 },
        Date.now(),
        btcInst.id,
      );
      expect(useAppStore.getState().paperPositions[0].entryPrice).toBe(112);

      // 3. BUY STOP_LIMIT (stop=120, limit=118) on bullish breakout bar (o=114, l=113, h=122, c=121):
      // low=113 happened BEFORE breakout above 120, close=121 > 118 -> must ARM (stopTriggered=true) but NOT fill yet!
      const slOrder = useAppStore.getState().placePaperOrder({
        side: 'BUY',
        type: 'STOP_LIMIT',
        stopPrice: 120,
        price: 118,
        qty: 1,
      });
      useAppStore.getState().evaluatePaperOrdersAndPositions(
        { open: 114, high: 122, low: 113, close: 121 },
        Date.now(),
        btcInst.id,
      );
      const armed = useAppStore.getState().paperOrders.find((o) => o.id === slOrder.orderId);
      expect(armed?.status).toBe('OPEN');
      expect(armed?.stopTriggered).toBe(true);
    });

    it('unifies SENSEX/BANKEX lot sizes and matches MCX mini/micro & Gold ETFs accurately', () => {
      expect(INDIAN_INDEX_LOT_SIZES.SENSEX).toBe(NSE_OPTION_LOT_SIZES.SENSEX);
      expect(INDIAN_INDEX_LOT_SIZES.BANKEX).toBe(NSE_OPTION_LOT_SIZES.BANKEX);
      expect(getExchangeSpecification({ dataProvider: 'FYERS' }, 'MCX:SILVERMIC26DECFUT').contractMultiplier).toBe(1);
      expect(getExchangeSpecification({ dataProvider: 'FYERS' }, 'MCX:CRUDEOILM26DECFUT').contractMultiplier).toBe(10);
      expect(getExchangeSpecification({ dataProvider: 'FYERS', productType: 'STOCK' }, 'NSE:GOLDBEES-EQ').contractMultiplier).toBe(1);
    });
  });

  describe('3. Python Strategy Backtest, V2 BacktestClient & Option Payoff Engine', () => {
    it('eliminates trailing-stop lookahead, clamps gap-through SL to open, and blocks same-bar re-entry & final-bar phantom trades', () => {
      const bars: LocalPythonCandleInput[] = [
        { openTimeMs: 1_700_000_000_000, open: 98, high: 120, low: 97, close: 100, volume: 100 },
        { openTimeMs: 1_700_003_600_000, open: 100, high: 101, low: 98, close: 100, volume: 100 },
        { openTimeMs: 1_700_007_200_000, open: 80, high: 85, low: 78, close: 82, volume: 100 },
        { openTimeMs: 1_700_010_800_000, open: 82, high: 86, low: 81, close: 84, volume: 100 },
      ];
      const res = runLocalPythonStrategy({
        code: `backtest(long_entry=close > 0, trailing_stop_pct=5)`,
        candles: bars,
        timeframe: '1h',
        initialCapital: 10_000,
        feeBps: 0,
        slippageBps: 0,
      });
      expect(res.ok).toBe(true);
      expect(res.backtest?.trades).toHaveLength(1);
      const t = res.backtest!.trades[0];
      expect(t.exitReason).toBe('TRAIL_SL');
      expect(t.exitPrice).toBe(80);
      expect(t.barsHeld).toBe(2);
    });

    it('fixes Python DSL vector ternary, chained comparisons, right-associative ** precedence, Supertrend NaN warmup, and flat RSI=50', () => {
      const flatBars = makeCandles(30, 3600, () => ({ o: 100, h: 100, l: 100, c: 100 }));
      const res = runLocalPythonStrategy({
        code: [
          'a = 2 ** 3 ** 2',
          'b = -2 ** 2',
          'c = 2 * 3 ** 2',
          'r = ta.rsi(close, 14)',
          'in_band = 40 < r < 60',
          'v_tern = 10 if in_band else -10',
          'st_line, st_dir = ta.supertrend(high, low, close, 10, 3)',
          'big_sd = ta.stdev(close, 50)',
          'big_hi = ta.highest(high, 50)',
          'print(a, b, c)',
          'plot(v_tern, name="Tern")',
          'plot(st_dir, name="STDir")',
          'plot(big_sd, name="BigSD")',
          'plot(big_hi, name="BigHi")',
        ].join('\n'),
        candles: flatBars,
        timeframe: '1h',
      });
      expect(res.ok).toBe(true);
      expect(res.logs[0]).toBe('512 -4 18');
      const ternVals = res.plots[0].data.map((d) => d.value);
      expect(ternVals[0]).toBe(-10);
      expect(ternVals[ternVals.length - 1]).toBe(10);
      expect(res.plots[1].data.length).toBeLessThan(30);
      expect(res.plots[2].data).toHaveLength(0);
      expect(res.plots[3].data).toHaveLength(0);
    });

    it('BacktestClient throws INVALID_RESPONSE on HTTP 200 non-JSON or malformed payload', async () => {
      const htmlClient = new BacktestClient({
        baseUrl: 'https://example.test',
        fetchFn: async () => new Response('<html>502 Bad Gateway</html>', { status: 200 }),
      });
      await expect(
        htmlClient.runBacktest({ instrument_id: 'BTC', timeframe: '1h', code: 'x=1' }),
      ).rejects.toMatchObject({ name: 'BacktestClientError', code: 'INVALID_RESPONSE' });

      const emptyObjClient = new BacktestClient({
        baseUrl: 'https://example.test',
        fetchFn: async () => new Response('{}', { status: 200 }),
      });
      await expect(
        emptyObjClient.runBacktest({ instrument_id: 'BTC', timeframe: '1h', code: 'x=1' }),
      ).rejects.toBeInstanceOf(BacktestClientError);
    });

    it('analyzeStrategyPayoff uses consistent 0DTE time-to-expiry across T+0 MTM, Greeks, and POP', () => {
      const leg: StrategyLeg[] = [
        { id: 'c1', action: 'BUY', side: 'CALL', strike: 25000, lots: 1, premium: 100, iv: 18, enabled: true },
      ];
      const res = analyzeStrategyPayoff(leg, 25000, 75, 0, 0, 18, 0.065);
      const atmPt = res.points.reduce((best, p) =>
        Math.abs(p.spot - 25000) < Math.abs(best.spot - 25000) ? p : best,
      );
      expect(atmPt.targetPnl).toBeGreaterThan(atmPt.expiryPnl);
      expect(Number.isFinite(res.popPct)).toBe(true);
      expect(Number.isFinite(res.netDelta)).toBe(true);
    });
  });
});
