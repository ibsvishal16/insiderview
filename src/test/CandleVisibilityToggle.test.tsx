import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { OhlcHeader } from '../components/chart/OhlcHeader';
import { useAppStore } from '../store/useAppStore';

describe('Candle Visibility Toggle in Top Symbol Ticker', () => {
  beforeEach(() => {
    act(() => {
      useAppStore.setState({
        isCandleVisible: true,
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '1h',
        activeChartType: 'candlestick',
      });
    });
  });

  it('renders candle visibility toggle button in symbol ticker with initial visible state', () => {
    render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin / Tether US"
        provider="BINANCE · SPOT"
        timeframe="1h"
        chartType="candlestick"
        pricePrecision={2}
      />,
    );

    const toggleBtn = screen.getByTestId('candle-visibility-toggle-btn');
    expect(toggleBtn).toBeInTheDocument();
    expect(toggleBtn).toHaveAttribute('title', 'Hide candles');
    expect(toggleBtn).not.toHaveClass('active-hidden');
  });

  it('toggles candle visibility from visible to hidden and back on click', () => {
    render(
      <OhlcHeader
        symbol="BTCUSDT"
        displayName="Bitcoin / Tether US"
        provider="BINANCE · SPOT"
        timeframe="1h"
        chartType="candlestick"
        pricePrecision={2}
      />,
    );

    const toggleBtn = screen.getByTestId('candle-visibility-toggle-btn');

    // 1. Click to hide candles
    fireEvent.click(toggleBtn);
    expect(useAppStore.getState().isCandleVisible).toBe(false);
    expect(toggleBtn).toHaveAttribute('title', 'Show candles');
    expect(toggleBtn).toHaveClass('active-hidden');

    // 2. Click to restore / show candles
    fireEvent.click(toggleBtn);
    expect(useAppStore.getState().isCandleVisible).toBe(true);
    expect(toggleBtn).toHaveAttribute('title', 'Hide candles');
    expect(toggleBtn).not.toHaveClass('active-hidden');
  });

  it('honors explicitly passed isCandleVisible and onToggleCandleVisibility props', () => {
    const onToggleMock = vi.fn();

    const { rerender } = render(
      <OhlcHeader
        symbol="ETHUSDT"
        displayName="Ethereum / Tether US"
        provider="BINANCE · SPOT"
        timeframe="15m"
        chartType="candlestick"
        pricePrecision={2}
        isCandleVisible={false}
        onToggleCandleVisibility={onToggleMock}
      />,
    );

    const toggleBtn = screen.getByTestId('candle-visibility-toggle-btn');
    expect(toggleBtn).toHaveAttribute('title', 'Show candles');
    expect(toggleBtn).toHaveClass('active-hidden');

    fireEvent.click(toggleBtn);
    expect(onToggleMock).toHaveBeenCalledTimes(1);

    // Rerender with visible=true
    rerender(
      <OhlcHeader
        symbol="ETHUSDT"
        displayName="Ethereum / Tether US"
        provider="BINANCE · SPOT"
        timeframe="15m"
        chartType="candlestick"
        pricePrecision={2}
        isCandleVisible={true}
        onToggleCandleVisibility={onToggleMock}
      />,
    );

    expect(toggleBtn).toHaveAttribute('title', 'Hide candles');
    expect(toggleBtn).not.toHaveClass('active-hidden');
  });
});
