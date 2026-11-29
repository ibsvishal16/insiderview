import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { OhlcHeader } from '../components/chart/OhlcHeader';
import { useAppStore } from '../store/useAppStore';
import type { CanonicalCandle, FootprintCandle } from '../types/market';
import { computeCandleOrderFlowMetrics } from '../chart-engine/footprint';

describe('ISTS-2.3.3A — Data Quality UI Verification', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        selectedSymbol: 'BTCUSDT',
        selectedInstrumentId: 'COINDCX:SPOT:BTCUSDT',
        activeTimeframe: '1m',
        activeChartType: 'candlestick',
        candles: [],
        latestLiveCandle: null,
        crosshairData: null,
      });
    });
  });

  it('OhlcHeader renders normal candle volume without degraded warning', () => {
    const normalCandle: CanonicalCandle = {
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: 1700000000000,
      open: 50000,
      high: 50100,
      low: 49900,
      close: 50050,
      volume: 12.5,
      isComplete: true,
      source: 'COINDCX_SPOT_LIVE_WS',
      ingestedAt: new Date().toISOString(),
      hasIncompleteVolume: false,
      dataQuality: 'OK',
      integrityStatus: 'NO_KNOWN_LOCAL_LOSS',
    };

    render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin / Tether US"
        provider="COINDCX"
        timeframe="1m"
        chartType="candlestick"
        pricePrecision={2}
        volumeUnit="BTC"
        candles={[normalCandle]}
        latestLiveCandle={normalCandle}
      />,
    );

    const volumeChip = screen.getByTestId('chart-volume-chip');
    expect(volumeChip).toBeInTheDocument();
    expect(volumeChip).not.toHaveAttribute('data-degraded');
    expect(screen.queryByTestId('volume-degraded-badge')).not.toBeInTheDocument();
    expect(screen.getByTestId('ohlc-volume')).toHaveTextContent('12.50 BTC');
  });

  it('OhlcHeader omits DEGRADED badge while retaining tooltip for DEGRADED_LOCAL_OVERFLOW', () => {
    const degradedCandle: CanonicalCandle = {
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: 1700000000000,
      open: 50000,
      high: 50100,
      low: 49900,
      close: 50050,
      volume: 8.2,
      isComplete: true, // Closed candle retains temporal finality
      source: 'COINDCX_SPOT_LIVE_WS_DEGRADED_LOCAL_OVERFLOW',
      ingestedAt: new Date().toISOString(),
      hasIncompleteVolume: true,
      dataQuality: 'DEGRADED_LOCAL_OVERFLOW',
      integrityStatus: 'DEGRADED_LOCAL_OVERFLOW',
    };

    render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin / Tether US"
        provider="COINDCX"
        timeframe="1m"
        chartType="candlestick"
        pricePrecision={2}
        volumeUnit="BTC"
        candles={[degradedCandle]}
        latestLiveCandle={degradedCandle}
      />,
    );

    const volumeChip = screen.getByTestId('chart-volume-chip');
    expect(volumeChip).toHaveAttribute('data-degraded', 'true');
    expect(screen.queryByTestId('volume-degraded-badge')).not.toBeInTheDocument();
    expect(volumeChip).toHaveAttribute(
      'title',
      expect.stringContaining('Volume Degraded (Local Queue Overflow)'),
    );
  });

  it('OhlcHeader omits DEGRADED badge while retaining tooltip for DEGRADED_UNKNOWN_ATTRIBUTION', () => {
    const unattributedCandle: CanonicalCandle = {
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1m',
      openTimeMs: 1700000000000,
      open: 50000,
      high: 50100,
      low: 49900,
      close: 50050,
      volume: 4.1,
      isComplete: false,
      source: 'COINDCX_SPOT_LIVE_WS_DEGRADED_LOCAL_OVERFLOW',
      ingestedAt: new Date().toISOString(),
      hasIncompleteVolume: true,
      dataQuality: 'DEGRADED_UNKNOWN_ATTRIBUTION',
      integrityStatus: 'DEGRADED_UNKNOWN_ATTRIBUTION',
    };

    render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin / Tether US"
        provider="COINDCX"
        timeframe="1m"
        chartType="candlestick"
        pricePrecision={2}
        volumeUnit="BTC"
        candles={[unattributedCandle]}
        latestLiveCandle={unattributedCandle}
      />,
    );

    const volumeChip = screen.getByTestId('chart-volume-chip');
    expect(volumeChip).toHaveAttribute('data-degraded', 'true');
    expect(screen.queryByTestId('volume-degraded-badge')).not.toBeInTheDocument();
    expect(volumeChip).toHaveAttribute(
      'title',
      expect.stringContaining('Volume Degraded (Unknown Attribution Drop)'),
    );
  });

  it('computeCandleOrderFlowMetrics marks hasGapOrIncomplete for canonical degraded statuses', () => {
    const overflowFpCandle: FootprintCandle = {
      instrumentId: 'COINDCX:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      provider: 'COINDCX',
      productType: 'SPOT',
      timeframe: '1m',
      candleOpenMs: 1700000000000,
      tickSize: 1.0,
      captureStartMs: 1700000000000,
      lastTradeMs: 1700000010000,
      totalBidVolume: 5.0,
      totalAskVolume: 5.0,
      totalUnclassifiedVolume: 0.0,
      candleDelta: 0.0,
      totalVolume: 10.0,
      tradeCount: 10,
      unclassifiedTradeCount: 0,
      provenance: 'COINDCX_SPOT_LIVE_WS',
      aggressorClassification: 'EXCHANGE_MAKER_FLAG',
      completenessStatus: 'DEGRADED_LOCAL_OVERFLOW',
      isComplete: true,
      hasMissingData: true,
      updatedAtMs: 1700000010000,
      levels: [
        {
          priceLevel: 50000,
          bidVolume: 5.0,
          askVolume: 5.0,
          unclassifiedVolume: 0,
          delta: 0,
          totalVolume: 10.0,
          tradeCount: 10,
          unclassifiedTradeCount: 0,
        },
      ],
    };

    const metrics = computeCandleOrderFlowMetrics(overflowFpCandle);
    expect(metrics.hasGapOrIncomplete).toBe(true);

    // Test safe handling of unknown or unrecognized status values
    const unknownStatusCandle: FootprintCandle = {
      ...overflowFpCandle,
      completenessStatus: 'SOME_FUTURE_UNKNOWN_STATUS',
      hasMissingData: false,
      isComplete: true,
    };
    const unknownMetrics = computeCandleOrderFlowMetrics(unknownStatusCandle);
    // Handles safely without error
    expect(typeof unknownMetrics.hasGapOrIncomplete).toBe('boolean');
  });
});
