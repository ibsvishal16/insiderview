import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computePulseStats,
  formatPulseNotional,
  insiderPulseEngine,
  resolveCryptoWhaleThresholdUsd,
} from '../services/insiderPulseEngine';
import { InsiderPulsePanel } from '../components/pulse/InsiderPulsePanel';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { ScannerWorkspace } from '../components/scanner/ScannerWorkspace';
import { useAppStore } from '../store/useAppStore';

describe('Insider Pulse — Real-Time Institutional Orderflow Engine & UI', () => {
  beforeEach(() => {
    try {
      window.localStorage.removeItem('insiderview_right_rail_collapsed_v1');
    } catch {
      // ignore
    }
    insiderPulseEngine.setPaused(false);
    insiderPulseEngine.clearEvents();
    act(() => {
      useAppStore.setState({
        activeWorkspace: 'chart',
        rightDockTab: 'watchlist',
        workspaceLayout: {
          ...useAppStore.getState().workspaceLayout,
          watchlistCollapsed: false,
        },
      });
    });
  });

  afterEach(() => {
    insiderPulseEngine.stop();
    insiderPulseEngine.clearEvents();
  });

  it('detects Crypto Whale prints, multi-level Sweeps, passive Iceberg Absorption, and Forced Liquidations', () => {
    const t0 = 1_750_000_000_000;
    expect(resolveCryptoWhaleThresholdUsd('BTCUSDT')).toBe(150_000);
    expect(resolveCryptoWhaleThresholdUsd('SOLUSDT')).toBe(50_000);

    // 1. Small retail trade is ignored
    const small = insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'BTCUSDT',
      price: 90_000,
      quantity: 0.1, // $9,000
      timestampMs: t0,
      isBuyerMaker: false,
    });
    expect(small).toBeNull();

    // 2. Whale Buy print ($270K)
    const whale = insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'BTCUSDT',
      price: 90_000,
      quantity: 3.0, // $270,000
      timestampMs: t0 + 500,
      isBuyerMaker: false,
    });
    expect(whale).not.toBeNull();
    expect(whale?.kind).toBe('WHALE');
    expect(whale?.side).toBe('BUY');
    expect(whale?.notionalUsd).toBe(270_000);

    // 3. Aggressive upside Sweep on SOLUSDT (>= 3 distinct ticks + >= 0.05% move + >= $57.5K buy flow)
    const sweepStart = t0 + 10_000;
    insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'SOLUSDT',
      price: 200.0,
      quantity: 120,
      timestampMs: sweepStart,
      isBuyerMaker: false,
    });
    insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'SOLUSDT',
      price: 200.1,
      quantity: 120,
      timestampMs: sweepStart + 300,
      isBuyerMaker: false,
    });
    const sweep = insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'SOLUSDT',
      price: 200.25,
      quantity: 120, // total ~$72K over 3 distinct prices, +0.125% move
      timestampMs: sweepStart + 600,
      isBuyerMaker: false,
    });
    expect(sweep?.kind).toBe('SWEEP');
    expect(sweep?.side).toBe('BUY');
    expect(sweep?.burstCount).toBeGreaterThanOrEqual(3);

    // 4. Institutional Absorption on ETHUSDT (heavy aggressive sells stalled within <= 0.025% move -> Bid wall!)
    const absStart = t0 + 20_000;
    insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'ETHUSDT',
      price: 3_000.0,
      quantity: 30, // $90K sell
      timestampMs: absStart,
      isBuyerMaker: true,
    });
    const absorb = insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'ETHUSDT',
      price: 2_999.8, // only -0.0067% move despite $180K+ aggressive sells!
      quantity: 30,
      timestampMs: absStart + 1_500,
      isBuyerMaker: true,
    });
    expect(absorb?.kind).toBe('ABSORPTION');
    expect(absorb?.side).toBe('BUY'); // Passive bid wall absorbing aggressive sells!

    // 5. Real Binance Forced Liquidations (SELL order = Long Liquidated, BUY order = Short Liquidated)
    const longLiq = insiderPulseEngine.ingestCryptoLiquidation({
      symbol: 'BTCUSDT',
      orderSide: 'SELL',
      price: 89_500,
      quantity: 2.0, // $179K Long Liq
      timestampMs: t0 + 25_000,
    });
    expect(longLiq?.kind).toBe('LIQUIDATION');
    expect(longLiq?.summary).toContain('Long Liquidated');

    const shortLiq = insiderPulseEngine.ingestCryptoLiquidation({
      symbol: 'ETHUSDT',
      orderSide: 'BUY',
      price: 3_050,
      quantity: 30, // $91.5K Short Liq
      timestampMs: t0 + 26_000,
    });
    expect(shortLiq?.kind).toBe('LIQUIDATION');
    expect(shortLiq?.summary).toContain('Short Liquidated');

    const stats = computePulseStats(insiderPulseEngine.getSnapshot().events);
    expect(stats.whaleCount).toBe(1);
    expect(stats.sweepCount).toBe(1);
    expect(stats.absorptionCount).toBe(1);
    expect(stats.liquidationCount).toBe(2);
    expect(stats.longLiqUsd).toBe(179_000);
    expect(stats.shortLiqUsd).toBe(91_500);
    expect(stats.hotSymbols.length).toBeGreaterThanOrEqual(3);
    expect(formatPulseNotional(1_250_000)).toBe('$1.25M');
  });

  it('detects honest Forex live quote-velocity bursts and honors pause/clear controls', () => {
    const t0 = 1_750_100_000_000;
    const first = insiderPulseEngine.ingestQuoteSnapshot({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      lastPrice: 2650.0,
      changeAbs: 0,
      changePercent: 0,
      volume: 100,
      isPartial: false,
      updatedAtMs: t0,
    });
    expect(first).toBeNull();

    // Sharp +0.15% upward velocity spike on Gold within 4 seconds
    const burst = insiderPulseEngine.ingestQuoteSnapshot({
      instrumentId: 'EXNESS:FOREX:XAUUSD',
      lastPrice: 2654.0,
      changeAbs: 4,
      changePercent: 0.15,
      volume: 145,
      isPartial: false,
      updatedAtMs: t0 + 4_000,
    });
    expect(burst?.kind).toBe('TICK_FLOW');
    expect(burst?.market).toBe('FOREX');
    expect(burst?.side).toBe('BUY');
    expect(burst?.dataSource).toBe('FOREX_TICK_FLOW');

    // Pausing stops new ingestion cleanly
    insiderPulseEngine.setPaused(true);
    const blocked = insiderPulseEngine.ingestCryptoLiquidation({
      symbol: 'BTCUSDT',
      orderSide: 'SELL',
      price: 90_000,
      quantity: 5,
      timestampMs: t0 + 5_000,
    });
    expect(blocked).toBeNull();

    insiderPulseEngine.clearEvents();
    expect(insiderPulseEngine.getSnapshot().events).toHaveLength(0);
  });

  it('renders Insider Pulse inside RightMarketDock & ScannerWorkspace, supports filters, and opens charts on 1-click', () => {
    const t0 = 1_750_200_000_000;
    const ev1 = insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'BTCUSDT',
      price: 92_000,
      quantity: 4.0, // $368K Whale Buy
      timestampMs: t0,
      isBuyerMaker: false,
    });
    const ev2 = insiderPulseEngine.ingestCryptoLiquidation({
      symbol: 'SOLUSDT',
      orderSide: 'SELL',
      price: 210,
      quantity: 200, // $42K Long Liq
      timestampMs: t0 + 500,
    });
    expect(ev1).not.toBeNull();
    expect(ev2).not.toBeNull();

    // 1. Open Pulse drawer from RightMarketDock rail
    const { unmount: unmountDock } = render(<RightMarketDock />);
    fireEvent.click(screen.getByTestId('right-dock-tab-pulse'));
    expect(screen.getByTestId('insider-pulse-dock-panel')).toBeInTheDocument();
    expect(screen.getByTestId(`insider-pulse-row-${ev1!.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`insider-pulse-row-${ev2!.id}`)).toBeInTheDocument();

    // Filter to Liquidations only -> hides Whale print, keeps SOLUSDT Liq
    fireEvent.click(screen.getByTestId('insider-pulse-filter-liquidation'));
    expect(screen.queryByTestId(`insider-pulse-row-${ev1!.id}`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`insider-pulse-row-${ev2!.id}`)).toBeInTheDocument();

    // Expand to full Scanner command view
    fireEvent.click(screen.getByTestId('insider-pulse-expand-full-btn'));
    expect(useAppStore.getState().activeWorkspace).toBe('scanner');
    expect(useAppStore.getState().scannerPreferences.activeTool).toBe('insider-pulse');
    unmountDock();

    // 2. Render full Insider Pulse inside ScannerWorkspace & click row to open chart
    const { unmount: unmountScanner } = render(<ScannerWorkspace />);
    expect(screen.getByTestId('scanner-title-item-insider-pulse')).toBeInTheDocument();
    expect(screen.getByTestId('insider-pulse-full-panel')).toBeInTheDocument();
    expect(screen.getByTestId('insider-pulse-kpi-grid')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId(`insider-pulse-open-chart-SOLUSDT`));
    expect(useAppStore.getState().activeWorkspace).toBe('chart');
    expect(useAppStore.getState().selectedSymbol).toBe('SOLUSDT');
    unmountScanner();

    // 3. Pause & Clear buttons inside InsiderPulsePanel
    render(<InsiderPulsePanel variant="dock" />);
    fireEvent.click(screen.getByTestId('insider-pulse-pause-btn'));
    expect(insiderPulseEngine.getSnapshot().paused).toBe(true);
    fireEvent.click(screen.getByTestId('insider-pulse-clear-btn'));
    expect(screen.getByTestId('insider-pulse-empty-state')).toBeInTheDocument();
  });

  it('deep audit regressions: prevents Whale+Sweep double-counting, rejects whip-saws from Absorption, coalesces Liquidation cascades, and keeps Forex notionalUsd at 0', () => {
    const t0 = 1_750_300_000_000;

    // 1. Whale ($160K) + 2 follow-through ticks ($20K each) on BTCUSDT -> emits WHALE ($160K) + SWEEP ($200K)
    //    Total buyFlowUsd MUST equal $200,000 (NOT $360,000 double-counted!)
    insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'BTCUSDT',
      price: 80_000,
      quantity: 2.0, // $160K Whale Buy
      timestampMs: t0,
      isBuyerMaker: false,
    });
    insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'BTCUSDT',
      price: 80_040,
      quantity: 0.25, // $20,010
      timestampMs: t0 + 200,
      isBuyerMaker: false,
    });
    const sweepEv = insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'BTCUSDT',
      price: 80_080, // +0.10% across 3 distinct ticks -> triggers SWEEP
      quantity: 0.25, // $20,020
      timestampMs: t0 + 400,
      isBuyerMaker: false,
    });
    expect(sweepEv?.kind).toBe('SWEEP');
    const flowStats = computePulseStats(insiderPulseEngine.getSnapshot().events);
    expect(flowStats.buyFlowUsd).toBeCloseTo(200_030, 0);

    // 2. Whip-saw (+0.40% up then back to start price) MUST NOT trigger Absorption
    insiderPulseEngine.clearEvents();
    const whipStart = t0 + 10_000;
    insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'ETHUSDT',
      price: 3_000,
      quantity: 30, // $90K sell
      timestampMs: whipStart,
      isBuyerMaker: true,
    });
    insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'ETHUSDT',
      price: 3_012, // +0.40% spike (wide high-low range!)
      quantity: 1,
      timestampMs: whipStart + 500,
      isBuyerMaker: false,
    });
    const notAbsorb = insiderPulseEngine.ingestCryptoAggTrade({
      symbol: 'ETHUSDT',
      price: 3_000, // back to start price, but rangePct = 0.40% >> 0.04%
      quantity: 30,
      timestampMs: whipStart + 1_600,
      isBuyerMaker: true,
    });
    expect(notAbsorb?.kind).not.toBe('ABSORPTION');

    // 3. Rapid Liquidation cascade coalescing (3 fills within 900ms -> 1 clean cascade row)
    insiderPulseEngine.clearEvents();
    insiderPulseEngine.ingestCryptoLiquidation({
      symbol: 'BTCUSDT',
      orderSide: 'SELL',
      price: 80_000,
      quantity: 1.0, // $80K
      timestampMs: t0 + 20_000,
    });
    insiderPulseEngine.ingestCryptoLiquidation({
      symbol: 'BTCUSDT',
      orderSide: 'SELL',
      price: 79_950,
      quantity: 1.0, // $79.95K
      timestampMs: t0 + 20_400,
    });
    const cascade = insiderPulseEngine.ingestCryptoLiquidation({
      symbol: 'BTCUSDT',
      orderSide: 'SELL',
      price: 79_900,
      quantity: 1.0, // $79.9K
      timestampMs: t0 + 20_800,
    });
    expect(insiderPulseEngine.getSnapshot().events).toHaveLength(1);
    expect(cascade?.burstCount).toBe(3);
    expect(cascade?.notionalUsd).toBeCloseTo(239_850, 0);
    expect(cascade?.summary).toContain('×3 cascade');

    // 4. Forex TICK_FLOW keeps honest notionalUsd = 0 and never inflates USD flow metrics
    insiderPulseEngine.clearEvents();
    insiderPulseEngine.ingestQuoteSnapshot({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      lastPrice: 1.0800,
      changePercent: 0,
      volume: 10,
      isPartial: false,
      updatedAtMs: t0 + 30_000,
    });
    const fxBurst = insiderPulseEngine.ingestQuoteSnapshot({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      lastPrice: 1.0810, // +0.092% burst
      changePercent: 0.09,
      volume: 25,
      isPartial: false,
      updatedAtMs: t0 + 33_000,
    });
    expect(fxBurst?.kind).toBe('TICK_FLOW');
    expect(fxBurst?.notionalUsd).toBe(0);
    const fxStats = computePulseStats(insiderPulseEngine.getSnapshot().events);
    expect(fxStats.buyFlowUsd).toBe(0);
    expect(fxStats.sellFlowUsd).toBe(0);
    expect(fxStats.tickFlowCount).toBe(1);
  });
});
