import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalErrorBoundary } from '../App';
import { OhlcHeader } from '../components/chart/OhlcHeader';
import { VolumeBubblesOverlay } from '../components/chart/VolumeBubblesOverlay';
import { TimeSalesPanel } from '../components/layout/TimeSalesPanel';
import { SmartStrikePicker } from '../components/scanner/SmartStrikePicker';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, FootprintCandle, Instrument } from '../types/market';

const BTC_SPOT: Instrument = {
  id: 'BINANCE:SPOT:BTCUSDT',
  symbol: 'BTCUSDT',
  displayName: 'Bitcoin / Tether',
  baseCurrency: 'BTC',
  quoteCurrency: 'USDT',
  assetCategory: 'CRYPTO',
  productType: 'SPOT',
  dataProvider: 'BINANCE',
  pricePrecision: 2,
  quantityPrecision: 4,
  pipSize: 0.01,
  isActive: true,
  feedStatus: 'LIVE',
};

describe('Undefined.toFixed() Crash Hardening Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      instruments: [BTC_SPOT],
      selectedInstrumentId: BTC_SPOT.id,
      isTimeSalesEnabled: true,
      isReplayActive: false,
      candles: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('TimeSalesPanel normalizes storage ticks with qty/side and ignores undefined price/quantity without crashing', async () => {
    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: BTC_SPOT.id,
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 3,
      trades: [
        // Raw storage tick format (`qty` instead of `quantity`, `side` instead of `aggressorSide`)
        {
          tradeId: 'raw-1',
          instrumentId: BTC_SPOT.id,
          symbol: 'BTCUSDT',
          provider: 'BINANCE',
          price: 68250.5,
          qty: 2.25,
          side: 'BUY',
          timestampMs: Date.now() - 500,
        } as unknown as any,
        // Corrupted tick with undefined price & quantity
        {
          tradeId: 'bad-2',
          instrumentId: BTC_SPOT.id,
          symbol: 'BTCUSDT',
          price: undefined,
          quantity: undefined,
          aggressorSide: 'SELL',
          timestampMs: Date.now() - 400,
        } as unknown as any,
      ],
    });

    render(<TimeSalesPanel />);

    await waitFor(() => {
      expect(screen.getByTestId('timesales-row-0')).toBeInTheDocument();
    });

    expect(screen.getByTestId('timesales-row-0').textContent).toContain('68250.50');
    expect(screen.getByTestId('timesales-row-0').textContent).toContain('2.2500');
    expect(screen.queryByTestId('timesales-row-1')).toBeNull();
  });

  it('VolumeBubblesOverlay survives footprint levels with undefined totalVolume and malformed trades without crashing', () => {
    const nowMs = Date.now();
    const candles: CanonicalCandle[] = Array.from({ length: 30 }, (_, idx) => ({
      instrumentId: BTC_SPOT.id,
      symbol: 'BTCUSDT',
      timeframe: '1h',
      openTimeMs: nowMs - (30 - idx) * 3_600_000,
      open: 68000,
      high: 68500,
      low: 67800,
      close: 68200,
      volume: idx === 15 ? 5000 : 100,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(nowMs).toISOString(),
    }));

    const fpMap = new Map<number, FootprintCandle>();
    fpMap.set(candles[10].openTimeMs, {
      candleOpenMs: candles[10].openTimeMs,
      levels: [
        {
          priceLevel: 68100,
          bidVolume: 0,
          askVolume: 0,
          unclassifiedVolume: 0,
          delta: 0,
          totalVolume: undefined as unknown as number,
          tradeCount: 1,
        },
      ],
    } as unknown as FootprintCandle);

    vi.spyOn(backendClient, 'fetchTimeSales').mockResolvedValue({
      instrumentId: BTC_SPOT.id,
      symbol: 'BTCUSDT',
      provider: 'BINANCE',
      productType: 'SPOT',
      available: true,
      reason: null,
      count: 1,
      trades: [
        {
          tradeId: 'bad-trade',
          instrumentId: BTC_SPOT.id,
          symbol: 'BTCUSDT',
          price: undefined,
          quantity: undefined,
          timestampMs: nowMs,
          aggressorSide: 'BUY',
        } as unknown as any,
      ],
    });
    vi.spyOn(backendClient, 'fetchLargeOrders').mockResolvedValue({
      count: 0,
      events: [],
    });

    useAppStore.setState({
      chartSettings: {
        ...useAppStore.getState().chartSettings,
        showLargeOrderBubbles: true,
      },
    });

    const controllerRef = {
      current: {
        timeToCoordinate: (sec: number) => ((sec % 1000) / 1000) * 600 + 50,
        priceToCoordinate: (p: number) => 200 - (p - 68000) * 0.1,
      } as any,
    };

    const { container } = render(
      <VolumeBubblesOverlay
        controllerRef={controllerRef}
        plotBounds={{ left: 0, top: 0, width: 800, height: 400 }}
        candles={candles}
        footprintCandlesMapRef={{ current: fpMap }}
        instrument={BTC_SPOT}
        selectedSymbol="BTCUSDT"
        timeframe="1h"
        svgTick={1}
      />,
    );

    expect(container.querySelector('[data-testid="volume-bubbles-overlay"]')).toBeInTheDocument();
  });

  it('OhlcHeader gracefully renders fallback dashes when crosshairData has undefined numeric fields', () => {
    render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin / Tether"
        provider="BINANCE"
        timeframe="1h"
        chartType="candlestick"
        pricePrecision={2}
        crosshairData={
          {
            timeMs: Date.now(),
            open: undefined,
            high: undefined,
            low: undefined,
            close: undefined,
            change: undefined,
            changePercent: undefined,
            volume: undefined,
          } as unknown as any
        }
      />,
    );

    expect(screen.getByTestId('ohlc-open').textContent).toBe('--');
    expect(screen.getByTestId('ohlc-close').textContent).toBe('--');
    expect(screen.getByTestId('ohlc-change').textContent).toContain('0.00%');
  });

  it('GlobalErrorBoundary captures and displays component trace diagnostics on render crash', () => {
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const BrokenWidget: React.FC = () => {
      throw new TypeError("Cannot read properties of undefined (reading 'toFixed')");
    };

    render(
      <GlobalErrorBoundary>
        <BrokenWidget />
      </GlobalErrorBoundary>,
    );

    expect(screen.getByTestId('interface-recovery-screen')).toBeInTheDocument();
    expect(screen.getByText(/Cannot read properties of undefined \(reading 'toFixed'\)/i)).toBeInTheDocument();
    expect(screen.getByTestId('recovery-component-trace').textContent).toContain('BrokenWidget');
    consoleErr.mockRestore();
  });

  it('SmartStrikePicker renders cleanly when option chain returns minimal stub with undefined pcrRatio/spotPrice', async () => {
    vi.spyOn(backendClient, 'fetchOptionChain').mockResolvedValue({
      underlying: 'NIFTY',
      provider: 'NSE',
      expiries: [],
      contracts: [],
      strikes: [],
    } as unknown as any);

    render(<SmartStrikePicker />);

    await waitFor(() => {
      expect(screen.getByTestId('ssp-active-underlying-badge')).toBeInTheDocument();
    });

    expect(screen.getByTestId('ssp-empty-state')).toBeInTheDocument();
  });
});
