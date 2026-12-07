import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { OhlcHeader, formatMarketClosedTimestamp } from '../components/chart/OhlcHeader';
import { useAppStore, DEFAULT_CHART_SETTINGS } from '../store/useAppStore';
import type { CanonicalCandle, Instrument } from '../types/market';

const SAMPLE_INSTRUMENTS: Instrument[] = [
  {
    id: 'BINANCE:SPOT:BTCUSDT',
    symbol: 'BTCUSDT',
    displayName: 'Bitcoin / Tether US',
    assetCategory: 'CRYPTO',
    baseCurrency: 'BTC',
    quoteCurrency: 'USDT',
    dataProvider: 'BINANCE',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'ONLINE_ACTIVE',
  },
  {
    id: 'NSE:NIFTY50',
    symbol: 'NIFTY',
    displayName: 'Nifty 50 Index',
    assetCategory: 'INDEX',
    baseCurrency: 'INR',
    quoteCurrency: 'INR',
    dataProvider: 'NSE',
    pipSize: 0.05,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'ONLINE_ACTIVE',
  },
  {
    id: 'EXNESS:USOIL',
    symbol: 'USOIL',
    displayName: 'Crude Oil (WTI)',
    assetCategory: 'FOREX',
    baseCurrency: 'USD',
    quoteCurrency: 'USD',
    dataProvider: 'EXNESS_API',
    pipSize: 0.01,
    pricePrecision: 2,
    isActive: true,
    feedStatus: 'ONLINE_ACTIVE',
  },
];

const SAMPLE_CANDLE: CanonicalCandle = {
  symbol: 'NIFTY',
  timeframe: '1D',
  openTimeMs: 1763114040000,
  open: 25209.85,
  high: 25246.35,
  low: 25054.40,
  close: 25144.30,
  volume: 239570000,
  isComplete: true,
  source: 'TEST',
  ingestedAt: '2026-11-13T10:00:00.000Z',
};

describe('MarketStatusPill & OhlcHeader', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        instruments: SAMPLE_INSTRUMENTS,
        selectedInstrumentId: 'NSE:NIFTY50',
        chartSettings: {
          ...DEFAULT_CHART_SETTINGS,
          statusShowSymbol: true,
          statusShowDescription: true,
          statusShowExchange: true,
          statusShowOhlc: true,
          statusShowPriceChange: true,
          statusShowPercentChange: true,
          statusShowVolume: true,
        },
        candles: [SAMPLE_CANDLE],
        latestLiveCandle: SAMPLE_CANDLE,
        crosshairData: null,
      });
    });
  });

  it('formats closed timestamp with GMT offset correctly', () => {
    const formatted = formatMarketClosedTimestamp(1763114040000);
    expect(formatted).toMatch(/^[A-Z][a-z]{2}\s[A-Z][a-z]{2}\s\d{1,2},\s\d{2}:\d{2}\sGMT[+-]\d+(:\d{2})?$/);
  });

  it('renders symbol, description, timeframe, broker, OHLC, and market-status-pill', () => {
    render(
      <OhlcHeader
        symbol="NIFTY"
        displayName="Nifty 50 Index"
        provider="NSE"
        timeframe="1D"
        chartType="candlestick"
        pricePrecision={2}
      />
    );

    // Symbol & subtitle
    expect(screen.getByTestId('chart-header-symbol')).toHaveTextContent('NIFTY');
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent(/Nifty 50 Index/);
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent(/1D/);
    expect(screen.getByTestId('chart-header-subtitle')).toHaveTextContent(/NSE/);

    // Market status pill (no text R or D)
    const statusPill = screen.getByTestId('market-status-pill');
    expect(statusPill).toBeInTheDocument();
    expect(statusPill.querySelector('.market-status-code')).toBeNull();
    expect(statusPill.getAttribute('title')).toBeDefined();

    // OHLC values
    expect(screen.getByTestId('ohlc-open')).toBeInTheDocument();
    expect(screen.getByTestId('ohlc-high')).toBeInTheDocument();
    expect(screen.getByTestId('ohlc-low')).toBeInTheDocument();
    expect(screen.getByTestId('ohlc-close')).toBeInTheDocument();
  });

  it('displays green status and "Market is open" for 24/7 crypto without R text', () => {
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      });
    });

    render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin / Tether US"
        provider="BINANCE"
        timeframe="1h"
        chartType="candlestick"
        pricePrecision={2}
      />
    );

    const statusPill = screen.getByTestId('market-status-pill');
    expect(statusPill).toHaveClass('open');
    expect(statusPill.getAttribute('title')).toBe('Market is open');
    expect(statusPill.querySelector('.market-status-code')).toBeNull();
  });

  it('has click disabled so clicking does not toggle status', () => {
    act(() => {
      useAppStore.setState({
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      });
    });

    render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin / Tether US"
        provider="BINANCE"
        timeframe="1h"
        chartType="candlestick"
        pricePrecision={2}
      />
    );

    const statusPill = screen.getByTestId('market-status-pill');
    expect(statusPill).toHaveClass('open');

    // Click should NOT change the status
    fireEvent.click(statusPill);
    expect(statusPill).toHaveClass('open');
    expect(statusPill.getAttribute('title')).toBe('Market is open');
  });

  it('removes the volume chip when volume is unavailable (Forex OTC)', () => {
    render(
      <OhlcHeader
        symbol="USOIL"
        displayName="Crude Oil (WTI)"
        provider="EXNESS_API"
        timeframe="1s"
        chartType="candlestick"
        pricePrecision={2}
        volumeUnit="Unavailable (Forex OTC Quotes)"
      />
    );

    expect(screen.queryByTestId('chart-volume-chip')).toBeNull();
    expect(screen.queryByText(/Unavailable \(Forex OTC Quotes\)/i)).toBeNull();
  });

  it('marks FYERS NSE options & stocks closed outside 09:15-15:30 IST and Forex closed on weekends', async () => {
    const { isMarketSessionOpen } = await import('../utils/marketHours');

    // Friday 2026-11-27 18:54 IST (= 13:24 UTC) -> NSE closed, Forex open, Crypto open
    const afterNseCloseMs = Date.UTC(2026, 10, 27, 13, 24, 0);
    expect(
      isMarketSessionOpen({
        symbol: 'OPTSTKRELIANCE29-12-2026CE1350.00',
        provider: 'FYERS',
        instrumentId: 'OPTION:OPTSTKRELIANCE29-12-2026CE1350.00',
        nowMs: afterNseCloseMs,
      }),
    ).toBe(false);
    expect(
      isMarketSessionOpen({
        symbol: 'EURUSD',
        provider: 'EXNESS_API',
        instrumentId: 'EXNESS_API:FOREX:EURUSD',
        assetCategory: 'FOREX',
        nowMs: afterNseCloseMs,
      }),
    ).toBe(true);
    expect(
      isMarketSessionOpen({
        symbol: 'BTCUSDT',
        provider: 'BINANCE',
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        assetCategory: 'CRYPTO',
        nowMs: afterNseCloseMs,
      }),
    ).toBe(true);

    // Friday 2026-11-27 11:00 IST (= 05:30 UTC) -> NSE open
    const duringNseMs = Date.UTC(2026, 10, 27, 5, 30, 0);
    expect(
      isMarketSessionOpen({
        symbol: 'OPTSTKRELIANCE29-12-2026CE1350.00',
        provider: 'FYERS',
        nowMs: duringNseMs,
      }),
    ).toBe(true);

    // Saturday 2026-11-28 12:00 UTC -> Forex closed, NSE closed, Crypto open
    const saturdayMs = Date.UTC(2026, 10, 28, 12, 0, 0);
    expect(
      isMarketSessionOpen({
        symbol: 'EURUSD',
        provider: 'EXNESS_API',
        assetCategory: 'FOREX',
        nowMs: saturdayMs,
      }),
    ).toBe(false);

    vi.useFakeTimers();
    try {
      vi.setSystemTime(afterNseCloseMs);
      act(() => {
        useAppStore.setState({ selectedInstrumentId: 'OPTION:OPTSTKRELIANCE29-12-2026CE1350.00' });
      });
      render(
        <OhlcHeader
          symbol="OPTSTKRELIANCE29-12-2026CE1350.00"
          displayName="OPTSTKRELIANCE29-12-2026CE1350.00"
          provider="FYERS"
          timeframe="1m"
          chartType="candlestick"
          pricePrecision={2}
        />,
      );
      const pill = screen.getByTestId('market-status-pill');
      expect(pill).toHaveClass('closed');
      expect(pill.getAttribute('title')).toMatch(/^Market is closed as on/);
    } finally {
      vi.useRealTimers();
    }
  });
});
