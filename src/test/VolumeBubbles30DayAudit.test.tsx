import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { VolumeBubblesOverlay } from '../components/chart/VolumeBubblesOverlay';
import { getCanvasRenderedBubbles } from '../components/chart/bubble-layout';
import { RightMarketDock } from '../components/layout/RightMarketDock';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import type { CanonicalCandle } from '../types/market';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

describe('Volume Bubbles 30-Day Large-Trade-Only Audit Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    delete (window as any).insiderview;
    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE_FUTURES:BTCUSDT',
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 0,
        bigTradesMinNotional: 0,
        bigTradesLookbackDays: 30,
        bigTradesAggregationMs: 0,
      },
    });
  });

  it('covers the FULL last 30 days (720 hourly bars + persisted DuckDB whales) without 8-hour base1m or 400-bar truncation', async () => {
    const startMs = 1_760_000_000_000;
    const candles30d: CanonicalCandle[] = Array.from({ length: 720 }, (_, i) => {
      // Place 3 extreme institutional spikes across Day 1 (idx 10), Day 15 (idx 360), and Day 30 (idx 710)
      const isWhaleBar = i === 10 || i === 360 || i === 710;
      return {
        instrumentId: 'BINANCE_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        openTimeMs: startMs + i * HOUR_MS,
        open: 60000,
        high: 60200,
        low: 59800,
        // Make Day 15 candle RED (close < open) yet dominated by aggressive BUY volume (absorption) to verify true taker side!
        close: i === 360 ? 59900 : 60120,
        volume: isWhaleBar ? 1800 : 120,
        buyVolume: isWhaleBar ? 1400 : 60,
        sellVolume: isWhaleBar ? 400 : 60,
        isComplete: true,
        source: 'binance_rest',
        ingestedAt: new Date(startMs + i * HOUR_MS).toISOString(),
      };
    });

    // Simulate recent 8h of 1m base candles (would previously have wiped out Days 1..29!)
    const recent1mStart = startMs + 712 * HOUR_MS;
    const recent1m: CanonicalCandle[] = Array.from({ length: 40 }, (_, i) => ({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: recent1mStart + i * 60_000,
      open: 60050,
      high: 60100,
      low: 60020,
      close: 60080,
      volume: 10,
      isComplete: true,
      source: 'binance_rest',
      ingestedAt: new Date(recent1mStart + i * 60_000).toISOString(),
    }));

    vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => {
      if (params.timeframe === '1m') {
        return {
          instrumentId: 'BINANCE_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          timeframe: '1m',
          count: recent1m.length,
          candles: recent1m,
          gaps: [],
        };
      }
      return {
        instrumentId: 'BINANCE_FUTURES:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '1h',
        count: candles30d.length,
        candles: candles30d,
        gaps: [],
      };
    });

    // Persisted Day-5 Whale Trade from DuckDB/Parquet
    const day5Ms = startMs + 5 * DAY_MS;
    vi.spyOn(backendClient, 'fetchLargeOrders').mockResolvedValue({
      count: 1,
      source: 'duckdb',
      events: [
        {
          eventId: 'whale-day5',
          instrumentId: 'BINANCE_FUTURES:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_FUTURES',
          timestampMs: day5Ms,
          price: 60050,
          qty: 12.5,
          notionalValue: 750_625,
          side: 'SELL',
          eventType: 'WHALE_TRADE',
          thresholdUsed: 50_000,
        },
      ],
    });

    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_FUTURES',
      productType: 'FUTURES',
      available: true,
      reason: null,
      count: 0,
      trades: [],
    });

    const controllerRef = {
      current: {
        timeToCoordinate: (sec: number) => 20 + ((sec - startMs / 1000) / (30 * 86400)) * 900,
        priceToCoordinate: (p: number) => 400 - (p - 59800) * 0.5,
      } as any,
    };

    render(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 1000, height: 500 }}
        candles={candles30d}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        selectedSymbol="BTCUSDT"
        timeframe="1h"
        svgTick={1}
      />,
    );

    const overlayCanvas = screen.getByTestId('volume-bubbles-overlay');
    await waitFor(() => {
      const rendered = getCanvasRenderedBubbles(overlayCanvas);
      // Persisted Day-5 DuckDB Whale SELL bubble rendered
      const whaleSell = rendered.find((b) => b.isLivePrint && b.side === 'SELL');
      expect(whaleSell).toBeDefined();
      expect(whaleSell!.label).toBe('13'); // 12.5 rounds to 13 in compact format (>=10)
      expect(whaleSell!.tooltip).toContain('$750.6K');

      // Day 1 (idx 10) AND Day 15 (idx 360 — red bar with dominant buyVolume!) MUST BOTH be rendered as BUY!
      const histBuys = rendered.filter((b) => !b.isLivePrint && b.side === 'BUY');
      expect(histBuys.length).toBeGreaterThanOrEqual(2);
      // Confirm Day 1 (x near 32) and Day 15 (x near 470) are BOTH present across the 30-day axis!
      const xs = histBuys.map((b) => b.x);
      expect(xs.some((x) => x < 100)).toBe(true); // Day 1 whale bubble!
      expect(xs.some((x) => x > 400 && x < 550)).toBe(true); // Day 15 whale bubble!
    });
  });

  it('strictly filters out small/retail live trades ($15, $250, $1,200) and shows ONLY genuine large whale trades', async () => {
    const t0 = 1_760_000_000_000;
    const candles: CanonicalCandle[] = Array.from({ length: 10 }, (_, i) => ({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: t0 + i * 60_000,
      open: 60000,
      high: 60100,
      low: 59900,
      close: 60020,
      volume: 10,
      isComplete: true,
      source: 'binance_rest',
      ingestedAt: new Date(t0 + i * 60_000).toISOString(),
    }));

    vi.spyOn(backendClient, 'fetchLargeOrders').mockResolvedValue({ count: 0, events: [] });
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE_SPOT:BTCUSDT', // Canonical normalized ID matching legacy BINANCE:SPOT:BTCUSDT!
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 4,
      trades: [
        {
          tradeId: 'retail-1',
          hasExplicitTradeId: true,
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timestampMs: t0 + 9 * 60_000,
          receiveTimestampMs: t0 + 9 * 60_000,
          price: 60000,
          quantity: 0.00025, // $15 retail dust
          aggressorSide: 'BUY',
          isOutOfOrder: false,
          isDelayed: false,
          source: 'binance_rest',
        },
        {
          tradeId: 'retail-2',
          hasExplicitTradeId: true,
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timestampMs: t0 + 9 * 60_000 + 2000,
          receiveTimestampMs: t0 + 9 * 60_000 + 2000,
          price: 60010,
          quantity: 0.02, // $1,200 small retail trade (< $5,000 floor)
          aggressorSide: 'SELL',
          isOutOfOrder: false,
          isDelayed: false,
          source: 'binance_rest',
        },
        {
          tradeId: 'whale-real',
          hasExplicitTradeId: true,
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          productType: 'SPOT',
          timestampMs: t0 + 9 * 60_000 + 4000,
          receiveTimestampMs: t0 + 9 * 60_000 + 4000,
          price: 60020,
          quantity: 2.5, // $150,050 genuine institutional whale!
          aggressorSide: 'BUY',
          isOutOfOrder: false,
          isDelayed: false,
          source: 'binance_rest',
        },
      ],
    });

    useAppStore.setState({
      selectedSymbol: 'BTCUSDT',
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT', // Legacy 3-segment ID must match canonical BINANCE_SPOT:BTCUSDT!
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
        bigTradesMinQty: 0,
        bigTradesMinNotional: 0,
        bigTradesAggregationMs: 0,
      },
    });

    const controllerRef = {
      current: {
        timeToCoordinate: (sec: number) => 100 + ((sec - t0 / 1000) / 60) * 50,
        priceToCoordinate: (p: number) => 300 - (p - 59900),
      } as any,
    };

    render(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        candles={candles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        selectedSymbol="BTCUSDT"
        timeframe="1m"
        svgTick={1}
      />,
    );

    const overlayCanvas = screen.getByTestId('volume-bubbles-overlay');
    await waitFor(() => {
      const rendered = getCanvasRenderedBubbles(overlayCanvas);
      const buys = rendered.filter((b) => b.isLivePrint && b.side === 'BUY');
      expect(buys).toHaveLength(1);
      expect(buys[0].label).toBe('2.5');
      expect(buys[0].tooltip).toContain('$150.1K');
      // Small retail SELL ($1,200) must NOT render!
      expect(rendered.some((b) => b.isLivePrint && b.side === 'SELL')).toBe(false);
    });
  });

  it('never teleports unmappable off-screen historical bubbles to x = width * 0.65', async () => {
    const t0 = 1_760_000_000_000;
    const candles: CanonicalCandle[] = Array.from({ length: 5 }, (_, i) => ({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: t0 + i * HOUR_MS,
      open: 60000,
      high: 60100,
      low: 59900,
      close: 60050,
      volume: 100,
      isComplete: true,
      source: 'binance_rest',
      ingestedAt: new Date(t0 + i * HOUR_MS).toISOString(),
    }));

    vi.spyOn(backendClient, 'fetchLargeOrders').mockResolvedValue({
      count: 1,
      events: [
        {
          eventId: 'offscreen-whale',
          instrumentId: 'BINANCE_SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE_SPOT',
          timestampMs: t0,
          price: 60020,
          qty: 5,
          notionalValue: 300_100,
          side: 'BUY',
        },
      ],
    });
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE_SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE_SPOT',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 0,
      trades: [],
    });

    const controllerRef = {
      current: {
        // Return null (off-screen / unmappable) for t0!
        timeToCoordinate: () => null,
        priceToCoordinate: () => 250,
      } as any,
    };

    const { container } = render(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 900, height: 500 }}
        candles={candles}
        footprintCandlesMapRef={{ current: new Map() }}
        instrument={null}
        selectedSymbol="BTCUSDT"
        timeframe="1h"
        svgTick={1}
      />,
    );

    await new Promise((r) => setTimeout(r, 40));
    expect(getCanvasRenderedBubbles(container.querySelector('canvas'))).toHaveLength(0);
  });

  it('exposes 30-day lookback and Min Large Trade ($) controls in Layers Volume Bubbles settings', () => {
    vi.spyOn(backendClient, 'saveChartSettings').mockResolvedValue({} as any);
    render(<RightMarketDock />);

    fireEvent.click(screen.getByTestId('chart-layers-dropdown-btn'));
    fireEvent.click(screen.getByTestId('layers-section-orderflow'));
    fireEvent.click(screen.getByTestId('layer-btn-bubble-settings'));

    const lookbackSelect = screen.getByTestId('layer-bubbles-select-lookback') as HTMLSelectElement;
    const notionalSelect = screen.getByTestId('layer-bubbles-select-min-notional') as HTMLSelectElement;
    expect(lookbackSelect.value).toBe('30');
    expect(notionalSelect.value).toBe('0');

    act(() => {
      fireEvent.change(lookbackSelect, { target: { value: '60' } });
      fireEvent.change(notionalSelect, { target: { value: '100000' } });
    });

    expect(useAppStore.getState().chartSettings.bigTradesLookbackDays).toBe(60);
    expect(useAppStore.getState().chartSettings.bigTradesMinNotional).toBe(100000);
  });
});
