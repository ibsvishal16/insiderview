import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHART_SETTINGS } from '../chart-engine/chart-settings';
import { buildChartSeriesForType } from '../chart-engine/chart-type-switcher';
import type { CanonicalCandle } from '../types/market';

const require = createRequire(import.meta.url);

function extractAdaptiveWickFn(source: string): (barWidth: number, dpr: number) => number {
  const marker = '/* iv-adaptive-wick-v3 */';
  const idx = source.indexOf(marker);
  expect(idx).toBeGreaterThan(-1);
  const exprStart = source.indexOf('((__ivBw,__ivDpr)=>', idx);
  expect(exprStart).toBeGreaterThan(-1);
  const exprEnd = source.indexOf(')(', exprStart);
  expect(exprEnd).toBeGreaterThan(exprStart);
  const fnCode = source.slice(exprStart, exprEnd + 1);
  return vm.runInNewContext(fnCode) as (barWidth: number, dpr: number) => number;
}

describe('Candle Wick Rendering & Adaptive Width Patch', () => {
  it('patches all lightweight-charts dist bundles with adaptive wick scaling and parity', () => {
    const distDir = path.resolve(process.cwd(), 'node_modules/lightweight-charts/dist');
    const bundles = [
      'lightweight-charts.development.mjs',
      'lightweight-charts.production.mjs',
      'lightweight-charts.standalone.development.js',
      'lightweight-charts.standalone.development.mjs',
      'lightweight-charts.standalone.production.js',
      'lightweight-charts.standalone.production.mjs',
    ];

    for (const file of bundles) {
      const content = fs.readFileSync(path.join(distDir, file), 'utf-8');
      const computeWick = extractAdaptiveWickFn(content);

      // 1x DPI: razor-sharp 1px hairline wicks at all zoom levels
      expect(computeWick(3, 1)).toBe(1);
      expect(computeWick(6, 1)).toBe(1);
      expect(computeWick(12, 1)).toBe(1);
      expect(computeWick(19, 1)).toBe(1);
      expect(computeWick(33, 1)).toBe(1);

      // Sub-1x browser zoom never collapses wick width to 0
      expect(computeWick(10, 0.8)).toBe(1);
      expect(computeWick(4, 0.8)).toBe(1);

      // 2x Retina DPI stays crisp 1 CSS pixel (2 device pixels)
      expect(computeWick(8, 2)).toBe(2);
      expect(computeWick(12, 2)).toBe(2);
      expect(computeWick(38, 2)).toBe(2);
    }
  });

  it('draws centered multi-pixel wicks via patched PaneRendererCandlesticks when zoomed in', () => {
    const devBundlePath = path.resolve(
      process.cwd(),
      'node_modules/lightweight-charts/dist/lightweight-charts.development.mjs',
    );
    const devSource = fs.readFileSync(devBundlePath, 'utf-8');

    // Verify drawWicks delegates to the adaptive helper and preserves parity adjustment
    const classStart = devSource.indexOf('class PaneRendererCandlesticks');
    expect(classStart).toBeGreaterThan(-1);
    const classEnd = devSource.indexOf('class SeriesCandlesticksPaneView', classStart);
    const rendererSnippet = devSource.slice(classStart, classEnd);

    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
    const ctx = {
      fillStyle: '',
      fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
        fillRectCalls.push({ x, y, w, h, fillStyle: ctx.fillStyle });
      }),
    };

    const harness = vm.runInNewContext(`
      class BitmapCoordinatesPaneRenderer {}
      function optimalCandlestickWidth(barSpacing, pixelRatio) {
        const barSpacingSpecialCaseFrom = 2.5;
        const barSpacingSpecialCaseTo = 4;
        const barSpacingSpecialCaseCoeff = 3;
        if (barSpacing >= barSpacingSpecialCaseFrom && barSpacing <= barSpacingSpecialCaseTo) {
          return Math.floor(barSpacingSpecialCaseCoeff * pixelRatio);
        }
        const coeff = 1 - 0.2 * Math.atan(Math.max(4, barSpacing) - 4) / (0.5 * Math.PI);
        const res = Math.floor(barSpacing * coeff * pixelRatio);
        const scaledBarSpacing = Math.floor(barSpacing * pixelRatio);
        const optimal = Math.min(res, scaledBarSpacing);
        return Math.max(Math.floor(pixelRatio), optimal);
      }
      function fillRectInnerBorder(ctx, x, y, w, h, bw) { ctx.fillRect(x, y, w, h); }
      ${rendererSnippet}
      PaneRendererCandlesticks;
    `) as new () => {
      _internal_setData: (d: unknown) => void;
      _internal__drawImpl: (scope: unknown) => void;
      _private__barWidth: number;
    };

    const barSample = {
      _internal_x: 595,
      _internal_openY: 250,
      _internal_closeY: 444,
      _internal_highY: 97,
      _internal_lowY: 454,
      _internal_barColor: '#F23645',
      _internal_barBorderColor: '#F23645',
      _internal_barWickColor: '#F23645',
    };

    // Wide 4h zoom (barSpacing=40) -> razor-sharp 1px wick centered in odd body
    const renderer = new harness();
    renderer._internal_setData({
      _internal_barSpacing: 40,
      _internal_wickVisible: true,
      _internal_borderVisible: false,
      _internal_visibleRange: { from: 0, to: 1 },
      _internal_bars: [barSample],
    });
    renderer._internal__drawImpl({
      context: ctx,
      horizontalPixelRatio: 1,
      verticalPixelRatio: 1,
    });

    expect(fillRectCalls.length).toBe(3);
    const [upperWick, lowerWick, bodyRect] = fillRectCalls;
    expect(upperWick.fillStyle).toBe('#F23645');
    expect(lowerWick.fillStyle).toBe('#F23645');
    expect(upperWick.w).toBe(1);
    expect(lowerWick.w).toBe(1);
    expect(bodyRect.w % 2).toBe(1);
    expect(upperWick.x - bodyRect.x).toBe(bodyRect.x + bodyRect.w - (upperWick.x + upperWick.w));

    // Medium zoom (barSpacing=10) -> razor-sharp 1px wick centered in odd body
    fillRectCalls.length = 0;
    renderer._internal_setData({
      _internal_barSpacing: 10,
      _internal_wickVisible: true,
      _internal_borderVisible: false,
      _internal_visibleRange: { from: 0, to: 1 },
      _internal_bars: [barSample],
    });
    renderer._internal__drawImpl({
      context: ctx,
      horizontalPixelRatio: 1,
      verticalPixelRatio: 1,
    });

    expect(fillRectCalls.length).toBe(3);
    expect(fillRectCalls[0].w).toBe(1);
    expect(fillRectCalls[1].w).toBe(1);
    expect(fillRectCalls[2].w % 2).toBe(1);
    expect(fillRectCalls[0].x - fillRectCalls[2].x).toBe(
      fillRectCalls[2].x + fillRectCalls[2].w - (fillRectCalls[0].x + fillRectCalls[0].w),
    );
  });

  it('keeps candlestick wicks vivid and footprint wicks transparent in series builder', () => {
    const candles: CanonicalCandle[] = [
      {
        symbol: 'BINANCE:BTCUSDT',
        timeframe: '4h',
        openTimeMs: 1700000000000,
        open: 59210,
        high: 59377,
        low: 58972.3,
        close: 59017,
        volume: 4293,
        isComplete: false,
        source: 'test',
        ingestedAt: new Date(1700000000000).toISOString(),
      },
    ];

    const candleSeries = buildChartSeriesForType({
      candles,
      chartType: 'candlestick',
      settings: { ...DEFAULT_CHART_SETTINGS, colorBarsBasedOnPreviousClose: true },
    });
    expect(candleSeries.candleData[0].wickColor).toBe('#F6465D');

    const fpSeries = buildChartSeriesForType({
      candles,
      chartType: 'footprint',
      settings: DEFAULT_CHART_SETTINGS,
    });
    expect(fpSeries.candleData[0].wickColor).toBe('rgba(0, 0, 0, 0)');
  });

  it('is idempotent when patchAdaptiveWicks runs repeatedly on already-patched bundles', () => {
    const { patchAdaptiveWicks, runPatchAll } = require('../../scripts/patch-lightweight-charts.cjs') as {
      patchAdaptiveWicks: (s: string) => { content: string; modified: boolean };
      runPatchAll: () => number;
    };
    const prodPath = path.resolve(
      process.cwd(),
      'node_modules/lightweight-charts/dist/lightweight-charts.production.mjs',
    );
    const prodContent = fs.readFileSync(prodPath, 'utf-8');
    expect(patchAdaptiveWicks(prodContent).modified).toBe(false);
    expect(runPatchAll()).toBe(0);
  });
});
