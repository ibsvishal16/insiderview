import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  calculateAnchoredVwapSeries,
  calculateVwapSeries,
  computeCVD,
  getSessionDayKey,
} from '../chart-engine';
import { computeReplayCutoffTimestampMs } from '../utils/timeframe';
import { getDefaultDrawingStyleForTool } from '../chart-engine/drawing-tools';
import { OrderBookPanel } from '../components/layout/OrderBookPanel';
import { TimeSalesPanel } from '../components/layout/TimeSalesPanel';
import { IndicatorSettingsModal } from '../components/chart/IndicatorSettingsModal';
import { DrawingQuickToolbar } from '../components/chart/DrawingQuickToolbar';
import { backendClient } from '../services/backend-client';
import { DEFAULT_INDICATORS, useAppStore } from '../store/useAppStore';
import type { CanonicalCandle } from '../types/market';

function makeBar(isoUtc: string, close: number, volume = 100, open?: number): CanonicalCandle {
  const openTimeMs = Date.parse(isoUtc);
  return {
    instrumentId: 'FYERS:NSE:NIFTY50-INDEX',
    symbol: 'NIFTY50',
    productType: 'SPOT',
    timeframe: '15m',
    openTimeMs,
    open: open ?? close - 5,
    high: close + 5,
    low: (open ?? close - 5) - 5,
    close,
    volume,
    isComplete: true,
    source: 'FYERS',
    ingestedAt: isoUtc,
  };
}

describe('VWAP & Session/Replay Orderflow Tools', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
  });

  it('resets VWAP & CVD accurately at NSE 09:15 IST (03:45 UTC) while UTC resets at 00:00 UTC', () => {
    // 03:30 UTC = 09:00 IST (previous session), 03:45 UTC = 09:15 IST (new NSE session)
    expect(getSessionDayKey(Date.parse('2026-11-27T03:30:00Z'), 'Asia/Kolkata')).toBe('2026-11-26');
    expect(getSessionDayKey(Date.parse('2026-11-27T03:45:00Z'), 'Asia/Kolkata')).toBe('2026-11-27');
    expect(getSessionDayKey(Date.parse('2026-11-27T03:30:00Z'), 'Exchange', 'FYERS')).toBe('2026-11-26');
    expect(getSessionDayKey(Date.parse('2026-11-27T03:45:00Z'), 'Exchange', 'FYERS')).toBe('2026-11-27');

    const candles = [
      makeBar('2026-11-27T03:30:00Z', 24000, 1000, 23980), // 09:00 IST (prev day)
      makeBar('2026-11-27T03:45:00Z', 24100, 500, 24090),  // 09:15 IST (NSE session open!)
      makeBar('2026-11-27T04:00:00Z', 24200, 500, 24180),  // 09:30 IST
    ];

    const istVwap = calculateVwapSeries(candles, {
      source: 'close',
      period: 'Session',
      resetTimezone: 'Asia/Kolkata',
    });
    // At 09:15 IST reset, VWAP equals exact 09:15 close price (24100), ignoring 09:00 bar's 24000!
    expect(istVwap.vwap[1].value).toBeCloseTo(24100, 6);
    expect(istVwap.vwap[2].value).toBeCloseTo(24150, 6);

    // Same bars under UTC do NOT reset between 03:30 UTC and 03:45 UTC:
    const utcVwap = calculateVwapSeries(candles, {
      source: 'close',
      period: 'Session',
      resetTimezone: 'UTC',
    });
    expect(utcVwap.vwap[1].value).toBeCloseTo((24000 * 1000 + 24100 * 500) / 1500, 6);

    // CVD with Asia/Kolkata session reset resets running CVD cleanly at 09:15 IST
    const istCvd = computeCVD(candles, undefined, {
      resetOnSession: true,
      sessionTimezone: 'Asia/Kolkata',
    });
    expect(istCvd.cvdLine[0].value).toBeGreaterThan(0);
    // Bar 1 resets running CVD to 0 before adding Bar 1 delta, so value == Bar 1 delta only (< Bar 0 + Bar 1)!
    const singleBarCvd = computeCVD([candles[1]], undefined, { resetOnSession: true });
    expect(istCvd.cvdLine[1].value).toBe(singleBarCvd.cvdLine[0].value);
  });

  it('computes Anchored VWAP and ±1σ, ±2σ, ±3σ StdDev bands from any clicked anchor bar', () => {
    const candles = [
      makeBar('2026-11-27T01:00:00Z', 100, 100), // pre-anchor noise (ignored)
      makeBar('2026-11-27T02:00:00Z', 200, 100), // Anchor bar!
      makeBar('2026-11-27T03:00:00Z', 220, 100), // VWAP = 210, sd = 10
      makeBar('2026-11-27T04:00:00Z', 240, 100), // VWAP = 220, sd = sqrt(800/3)
    ];

    const anchorSec = Math.floor(candles[1].openTimeMs / 1000);
    const avwap = calculateAnchoredVwapSeries(candles, anchorSec, {
      source: 'close',
      bands: {
        band1Enabled: true,
        band1Mult: 1,
        band2Enabled: true,
        band2Mult: 2,
        band3Enabled: true,
        band3Mult: 3,
      },
    });

    expect(avwap.anchorCandleIndex).toBe(1);
    expect(avwap.vwap).toHaveLength(3);
    expect(avwap.vwap[0].value).toBeCloseTo(200, 6);
    expect(avwap.vwap[1].value).toBeCloseTo(210, 6);
    expect(avwap.upper1?.[1].value).toBeCloseTo(220, 6);
    expect(avwap.lower1?.[1].value).toBeCloseTo(200, 6);
    expect(avwap.upper2?.[1].value).toBeCloseTo(230, 6);
    expect(avwap.lower2?.[1].value).toBeCloseTo(190, 6);
    expect(avwap.upper3?.[1].value).toBeCloseTo(240, 6);
    expect(avwap.lower3?.[1].value).toBeCloseTo(180, 6);
  });

  it('supports avwap drawing defaults, quick toolbar StdDev toggles, and CVD session timezone settings UI', () => {
    const avwapDefaults = getDefaultDrawingStyleForTool('avwap');
    const avwapObj = {
      id: 'avwap-1',
      instrumentId: 'FYERS:NSE:NIFTY50-INDEX',
      tool: 'avwap' as const,
      points: [{ timeSec: 1700000000, price: 100 }],
      createdAtMs: 1700000000000,
      ...avwapDefaults,
    };
    expect(avwapObj.tool).toBe('avwap');
    expect(avwapObj.avwapBand1Enabled).toBe(true);
    expect(avwapObj.avwapBand2Enabled).toBe(true);
    expect(avwapObj.avwapBand3Enabled).toBe(false);

    const onUpdate = vi.fn();
    render(
      <DrawingQuickToolbar
        drawing={avwapObj}
        globalLocked={false}
        onUpdate={onUpdate}
        onOpenSettings={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('dqt-avwap-bands-group')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('dqt-avwapBand3Enabled'));
    expect(onUpdate).toHaveBeenCalledWith({ avwapBand3Enabled: true });

    // Verify CVD settings modal exposes NSE/IST Session Reset Timezone selector
    act(() => {
      useAppStore.setState({
        indicators: [
          ...DEFAULT_INDICATORS,
          {
            id: 'cvd-1',
            typeId: 'cvd',
            name: 'CVD',
            enabled: true,
            color: '#00BCD4',
            params: { resetSession: 1, detectDivergence: 0, detectHidden: 1, lookback: 5 },
          },
        ],
        isIndicatorSettingsModalOpen: true,
        editingIndicatorId: 'cvd-1',
      });
    });

    render(<IndicatorSettingsModal />);
    const tzSelect = screen.getByTestId('indicator-param-cvd-timezone') as HTMLSelectElement;
    expect(tzSelect).toBeInTheDocument();
    fireEvent.change(tzSelect, { target: { value: 'Asia/Kolkata' } });
    expect(tzSelect.value).toBe('Asia/Kolkata');
  });

  it('synchronizes OrderBook DOM & TimeSales Tape cleanly with active Replay timestamp', async () => {
    const t1 = Date.parse('2026-11-27T01:00:00Z');
    const t2 = Date.parse('2026-11-27T01:01:00Z');
    const c1 = makeBar('2026-11-27T01:00:00Z', 95000, 10);
    const c2 = makeBar('2026-11-27T01:01:00Z', 95100, 12);

    // Replay cutoff timestamp for [c1] is t1 + 60s - 1
    expect(computeReplayCutoffTimestampMs([c1], true)).toBe(t1 + 59_999);
    expect(computeReplayCutoffTimestampMs([c1, c2], false)).toBeNull();

    vi.spyOn(backendClient, 'fetchHeatmapSnapshots').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      priceStep: 0,
      maxObservedQty: 10,
      captureRange: { earliestMs: t1, latestMs: t2 + 30_000, snapshotCount: 2 },
      gaps: [],
      columns: [
        {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          timestampMs: t1 + 10_000, // inside c1 replay window
          tickSize: 1,
          bestBid: 94990,
          bestAsk: 95010,
          midpoint: 95000,
          bids: [[94990, 4.0]],
          asks: [[95010, 3.0]],
        },
        {
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          timestampMs: t2 + 10_000, // future bar c2 — must NOT show while replaying c1!
          tickSize: 1,
          bestBid: 95990,
          bestAsk: 96010,
          midpoint: 96000,
          bids: [[95990, 9.0]],
          asks: [[96010, 9.0]],
        },
      ],
    });

    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 2,
      trades: [
        {
          tradeId: 'old-1',
          hasExplicitTradeId: true,
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          price: 95000,
          quantity: 1.5,
          timestampMs: t1 + 15_000, // <= cutoff
          receiveTimestampMs: t1 + 15_000,
          aggressorSide: 'BUY',
          isOutOfOrder: false,
          isDelayed: false,
          source: 'LIVE_WS',
        },
        {
          tradeId: 'future-2',
          hasExplicitTradeId: true,
          instrumentId: 'BINANCE:SPOT:BTCUSDT',
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          productType: 'SPOT',
          price: 95999,
          quantity: 9.9,
          timestampMs: t2 + 25_000, // > cutoff — must be filtered during replay!
          receiveTimestampMs: t2 + 25_000,
          aggressorSide: 'SELL',
          isOutOfOrder: false,
          isDelayed: false,
          source: 'LIVE_WS',
        },
      ],
    });

    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        isOrderBookEnabled: true,
        isTimeSalesEnabled: true,
        isReplayActive: true,
        replayFullCandles: [c1, c2],
        replayCutIndex: 0,
        candles: [c1],
      });
    });

    render(<OrderBookPanel isCollapsed={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('orderbook-status-badge')).toHaveTextContent('REPLAY');
      expect(screen.getByTestId('orderbook-spread-bar')).toHaveTextContent('95000');
    });

    // Also exit replay briefly to fetch mock TimeSales then re-enter replay to verify TimeSales cutoff filtering
    act(() => {
      useAppStore.setState({ isReplayActive: false, candles: [c1, c2] });
    });
    render(<TimeSalesPanel isCollapsed={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('timesales-list')).toHaveTextContent('95999');
    });

    act(() => {
      useAppStore.setState({ isReplayActive: true, candles: [c1] });
    });
    await waitFor(() => {
      expect(screen.getByTestId('timesales-header')).toHaveTextContent('REPLAY');
      expect(screen.getByTestId('timesales-list')).toHaveTextContent('95000');
      expect(screen.getByTestId('timesales-list')).not.toHaveTextContent('95999');
    });
  });
});
