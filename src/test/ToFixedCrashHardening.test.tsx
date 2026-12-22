import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalErrorBoundary } from '../App';
import { OhlcHeader } from '../components/chart/OhlcHeader';
import { SmartStrikePicker } from '../components/scanner/SmartStrikePicker';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';
import type { Instrument } from '../types/market';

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
      isReplayActive: false,
      candles: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
