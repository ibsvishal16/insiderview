import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { buildChartSeriesForType } from '../chart-engine/chart-type-switcher';
import type { CanonicalCandle, ChartType } from '../types/market';

function createMockCandles(count = 20): CanonicalCandle[] {
  const candles: CanonicalCandle[] = [];
  const start = Date.UTC(2026, 0, 1);
  for (let i = 0; i < count; i++) {
    const t = start + i * 60000;
    const open = 100 + i;
    const close = 102 + i;
    candles.push({
      symbol: 'NSE:INFY',
      timeframe: '1m',
      openTimeMs: t,
      open,
      high: close + 2,
      low: open - 2,
      close,
      volume: 1500,
      isComplete: true,
      source: 'test',
      ingestedAt: new Date(t).toISOString(),
    });
  }
  return candles;
}

describe('Chart Types Expansion Engine', () => {
  const candles = createMockCandles(30);

  it('builds valid candlestick data for hollow-candles with transparent bodies for up bars', () => {
    const output = buildChartSeriesForType({
      candles,
      chartType: 'hollow-candles',
    });
    expect(output.candleData.length).toBe(candles.length);
    // Since close > open for our mock candles (up bars), color must be transparent
    expect(output.candleData[0].color).toBe('rgba(0, 0, 0, 0)');
    expect(output.candleData[0].borderColor).toBeDefined();
    expect(output.candleData[0].wickColor).toBeDefined();
  });

  it('builds valid bar series data for bar chart type', () => {
    const output = buildChartSeriesForType({
      candles,
      chartType: 'bar',
    });
    expect(output.candleData.length).toBe(candles.length);
    expect(output.candleData[0].color).toBeDefined();
  });

  it('builds valid line/point data for area and baseline chart types', () => {
    const areaOutput = buildChartSeriesForType({
      candles,
      chartType: 'area',
    });
    expect(areaOutput.lineData.length).toBe(candles.length);
    expect(areaOutput.candleData.length).toBe(0);

    const baselineOutput = buildChartSeriesForType({
      candles,
      chartType: 'baseline',
    });
    expect(baselineOutput.lineData.length).toBe(candles.length);
    expect(baselineOutput.candleData.length).toBe(0);
  });

  describe('CandlestickChartController lifecycle with expanded chart types', () => {
    let container: HTMLDivElement;
    let controller: CandlestickChartController;

    beforeEach(() => {
      container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', { value: 800 });
      Object.defineProperty(container, 'clientHeight', { value: 600 });
      document.body.appendChild(container);

      controller = new CandlestickChartController({
        container,
        chartType: 'candlestick',
      });
    });

    afterEach(() => {
      controller.dispose();
      container.remove();
    });

    const expandedTypes: ChartType[] = [
      'candlestick',
      'hollow-candles',
      'bar',
      'line',
      'area',
      'baseline',
      'volume-candles',
      'heikin-ashi',
    ];

    expandedTypes.forEach((type) => {
      it(`seamlessly switches to '${type}' and renders candles without error`, () => {
        controller.setChartType(type);
        expect(controller.getChartType()).toBe(type);

        const res = controller.setCandles(candles, { chartType: type });
        expect(res.renderedCount).toBe(candles.length);
        expect(res.rejectedCount).toBe(0);

        const primarySeries = controller.getActivePrimarySeries();
        expect(primarySeries).not.toBeNull();
      });
    });
  });
});
