import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { TopToolbar } from '../components/layout/TopToolbar';
import { OptionChainModal } from '../components/options/OptionChainModal';
import { CandlestickChartWorkspace } from '../components/chart/CandlestickChartWorkspace';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, OptionChainSnapshot } from '../types/market';

describe('REACT-001 — Maximum Update Depth Runtime Defect Diagnosis & Remediation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    act(() => {
      useAppStore.setState({
        activeChartType: 'candlestick',
        activeTimeframe: '1m',
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedExchange: 'BINANCE',
        categoryFilter: 'ALL',
        isOptionChainOpen: false,
        optionChainUnderlying: 'BTC',
        optionChainExpiry: undefined,
        optionChainProvider: 'BINANCE',
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          showOiLevels: true,
          showGexLevels: false,
        },
      });
    });
  });

  it('Scenario 1: Live candle rapid streaming into CandlestickChartWorkspace does not trigger update depth errors or options churn', async () => {
    vi.spyOn(CandlestickChartController.prototype, 'priceToCoordinate').mockReturnValue(200);

    const mockChain: OptionChainSnapshot = {
      underlying: 'BTC',
      provider: 'BINANCE',
      spotPrice: 95000,
      spotChange24hPct: 1.5,
      status: 'LIVE',
      selectedExpiry: '261127',
      availableExpiries: ['261127'],
      dte: 7,
      updatedAtMs: Date.now(),
      source: 'BINANCE_API',
      dataProvenance: 'EXCHANGE_REAL',
      strikes: [
        {
          strike: 95000,
          isAtm: true,
          distanceFromSpotPct: 0,
          call: { symbol: 'BTC-261127-95000-C', strike: 95000, side: 'CALL', ltp: 2100, oi: 500, volume: 50, iv: 50 } as any,
          put: { symbol: 'BTC-261127-95000-P', strike: 95000, side: 'PUT', ltp: 1900, oi: 450, volume: 40, iv: 52 } as any,
        },
      ],
      totalCallOi: 500,
      totalPutOi: 450,
      pcrRatio: 0.9,
    };

    const fetchSpy = vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockChain);
    const consoleErrorSpy = vi.spyOn(console, 'error');

    render(<CandlestickChartWorkspace />);

    // Initial fetch should occur
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalled();
    });

    const callsAfterMount = fetchSpy.mock.calls.length;

    // Simulate 60 rapid WebSocket ticks (which previously would restart the effect and clear optionsLevelsData 60 times)
    act(() => {
      for (let i = 0; i < 60; i++) {
        const liveCandle: CanonicalCandle = {
          symbol: 'BTCUSDT',
          timeframe: '1m',
          openTimeMs: 1700000000000,
          open: 95000 + i,
          high: 95010 + i,
          low: 94990 + i,
          close: 95005 + i,
          volume: 10 + i,
          isComplete: false,
          source: 'LIVE',
          ingestedAt: new Date().toISOString(),
        };
        useAppStore.setState({ latestLiveCandle: liveCandle });
      }
    });

    // Verify no "Maximum update depth exceeded" error was logged
    const updateDepthErrors = consoleErrorSpy.mock.calls.filter((call) =>
      call.some((arg) => typeof arg === 'string' && arg.includes('Maximum update depth exceeded'))
    );
    expect(updateDepthErrors.length).toBe(0);

    // Options polling effect should NOT have re-fetched 60 times due to candle reference updates
    expect(fetchSpy.mock.calls.length).toBeLessThanOrEqual(callsAfterMount + 2);
  });

  it('Scenario 2: Rapid Exchange and Category switching in TopToolbar avoids ping-pong loops', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error');
    render(<TopToolbar />);

    const exchanges = ['BINANCE', 'FYERS', 'EXNESS_API', 'ALL'] as const;

    act(() => {
      for (let i = 0; i < 20; i++) {
        const ex = exchanges[i % exchanges.length];
        useAppStore.setState({ selectedExchange: ex });
      }
    });

    // Check invalid category normalization
    act(() => {
      useAppStore.setState({ selectedExchange: 'FYERS', categoryFilter: 'FOREX' as any });
    });

    // TopToolbar effect should normalize to 'ALL' safely
    expect(useAppStore.getState().categoryFilter).toBe('ALL');

    // Confirm zero "Maximum update depth" errors
    const errors = consoleErrorSpy.mock.calls.filter((call) =>
      call.some((arg) => typeof arg === 'string' && arg.includes('Maximum update depth exceeded'))
    );
    expect(errors.length).toBe(0);
  });

  it('Scenario 3: OptionChainModal initial open with empty expiry fetches once and does not double-fetch on response-driven expiry update', async () => {
    const mockBtcChain: OptionChainSnapshot = {
      underlying: 'BTC',
      provider: 'BINANCE',
      spotPrice: 95000,
      spotChange24hPct: 1.5,
      status: 'LIVE',
      selectedExpiry: '261127',
      availableExpiries: ['261127', '261204'],
      dte: 7,
      updatedAtMs: Date.now(),
      source: 'BINANCE_API',
      dataProvenance: 'EXCHANGE_REAL',
      strikes: [
        {
          strike: 95000,
          isAtm: true,
          distanceFromSpotPct: 0,
          call: { symbol: 'BTC-261127-95000-C', strike: 95000, side: 'CALL', ltp: 2100, oi: 500, volume: 50, iv: 50 } as any,
          put: { symbol: 'BTC-261127-95000-P', strike: 95000, side: 'PUT', ltp: 1900, oi: 450, volume: 40, iv: 52 } as any,
        },
      ],
      totalCallOi: 500,
      totalPutOi: 450,
      pcrRatio: 0.9,
    };

    const fetchSpy = vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue(mockBtcChain);
    const consoleErrorSpy = vi.spyOn(console, 'error');

    act(() => {
      useAppStore.setState({
        isOptionChainOpen: true,
        optionChainUnderlying: 'BTC',
        optionChainExpiry: undefined,
        optionChainProvider: 'BINANCE',
      });
    });

    render(<OptionChainModal />);

    await waitFor(() => {
      expect(screen.getByText('$95,000.00')).toBeDefined();
    });

    // Store expiry should be set to response's selectedExpiry ('261127')
    expect(useAppStore.getState().optionChainExpiry).toBe('261127');

    // Crucial check: Fetch should have occurred exactly ONCE for initial mount, not twice in a loop
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Confirm no Maximum update depth error
    const errors = consoleErrorSpy.mock.calls.filter((call) =>
      call.some((arg) => typeof arg === 'string' && arg.includes('Maximum update depth exceeded'))
    );
    expect(errors.length).toBe(0);
  });

  it('Scenario 4: Renko ATR with zero lattice anchor (initial open < boxSize) does not trigger Maximum update depth exceeded', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error');
    const now = 1_700_000_000_000;
    const weeklyCandles: CanonicalCandle[] = Array.from({ length: 20 }, (_, i) => {
      const open = i === 0 ? 3229.22 : 15000 + i * 2500;
      const close = open + (i % 2 === 0 ? 1800 : -900);
      return {
        symbol: 'BTCUSD',
        instrumentId: 'BINANCE:SPOT:BTCUSD',
        timeframe: '1W',
        openTimeMs: now + i * 7 * 86_400_000,
        open,
        high: Math.max(open, close) + 1200,
        low: Math.max(100, Math.min(open, close) - 700),
        close,
        volume: 1000 + i * 50,
        isComplete: true,
        source: 'TEST_FIXTURE',
        ingestedAt: new Date(now + i * 7 * 86_400_000).toISOString(),
      };
    });

    act(() => {
      useAppStore.setState({
        activeChartType: 'renko',
        activeTimeframe: '1W',
        selectedSymbol: 'BTCUSD',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSD',
        selectedExchange: 'BINANCE',
        candles: weeklyCandles,
        chartSettings: {
          ...useAppStore.getState().chartSettings,
          renkoMethod: 'ATR',
          renkoSource: 'CLOSE',
          renkoAtrPeriod: 14,
          renkoAtrMultiplier: 1,
          renkoLockedAtrBoxes: { 'BINANCE:SPOT:BTCUSD|1W|14|1': 7020.95 },
          renkoLockedAnchors: {},
        },
      });
    });

    render(<CandlestickChartWorkspace />);

    await waitFor(() => {
      const anchor = useAppStore.getState().chartSettings.renkoLockedAnchors?.['BINANCE:SPOT:BTCUSD|1W|14|1'];
      expect(anchor).toBeDefined();
      expect(anchor?.anchorPrice).toBeCloseTo(5029.22, 2);
    });

    const updateDepthErrors = consoleErrorSpy.mock.calls.filter((call) =>
      call.some((arg) => typeof arg === 'string' && (arg.includes('Maximum update depth exceeded') || arg.includes('error #185')))
    );
    expect(updateDepthErrors.length).toBe(0);
  });
});
