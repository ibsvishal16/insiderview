import fs from 'node:fs';
import path from 'node:path';
import React, { useRef } from 'react';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  ChartViewportSvgHost,
  type ChartViewportSvgHostHandle,
} from '../components/chart/ChartViewportSvgHost';
import { CandlestickChartController } from '../chart-engine/CandlestickChartController';

describe('Drawing & Chart Same-Frame Viewport Sync', () => {
  it('patches all lightweight-charts dist bundles with the after-paint hook', () => {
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
      expect(content).toContain('/* iv-after-paint */');
      expect(content).toContain('__ivAfterPaint?.()');
    }
  });

  it('updates ChartViewportSvgHost synchronously via flushSync without re-rendering parent workspace', () => {
    let parentRenderCount = 0;
    let svgRenderCount = 0;
    let hostRefCapture: ChartViewportSvgHostHandle | null = null;
    let currentX = 100;

    const ParentHarness: React.FC = () => {
      parentRenderCount += 1;
      const hostRef = useRef<ChartViewportSvgHostHandle | null>(null);
      hostRefCapture = hostRef.current;

      return (
        <div data-testid="wrapper">
          <ChartViewportSvgHost
            ref={(inst) => {
              hostRef.current = inst;
              hostRefCapture = inst;
            }}
            render={(tick) => {
              svgRenderCount += 1;
              return (
                <svg data-testid="chart-drawings-svg" data-tick={tick}>
                  <line data-testid="synced-line" x1={currentX} y1={10} x2={currentX + 50} y2={50} />
                </svg>
              );
            }}
          />
        </div>
      );
    };

    render(<ParentHarness />);
    expect(parentRenderCount).toBe(1);
    expect(svgRenderCount).toBe(1);
    expect(screen.getByTestId('synced-line').getAttribute('x1')).toBe('100');
    expect(hostRefCapture).not.toBeNull();

    // Simulate chart pan frame updating coordinate synchronously inside LWC after-paint hook
    currentX = 245;
    act(() => {
      hostRefCapture!.syncNow(true);
    });

    // DOM updated immediately while parent workspace did NOT re-render
    expect(parentRenderCount).toBe(1);
    expect(svgRenderCount).toBe(2);
    expect(screen.getByTestId('synced-line').getAttribute('x1')).toBe('245');
  });

  it('wires subscribeAfterPaint on chartElement and cleans up cleanly on unsubscribe and destroy', () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 500, configurable: true });
    document.body.appendChild(container);

    const controller = new CandlestickChartController({ container });
    const chartEl = controller.getChartContainerElement() as
      | (HTMLElement & { __ivAfterPaint?: () => void })
      | null;

    expect(controller.hasAfterPaintSupport()).toBe(true);
    expect(chartEl).not.toBeNull();

    const listener = vi.fn();
    const invalidateSpy = vi.spyOn(controller, 'invalidateCoordinateCache');
    const unsub = controller.subscribeAfterPaint(listener);

    expect(typeof chartEl!.__ivAfterPaint).toBe('function');
    chartEl!.__ivAfterPaint!();

    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);

    unsub();
    expect(chartEl!.__ivAfterPaint).toBeUndefined();

    const listener2 = vi.fn();
    controller.subscribeAfterPaint(listener2);
    expect(typeof chartEl!.__ivAfterPaint).toBe('function');

    controller.destroy();
    expect(chartEl!.__ivAfterPaint).toBeUndefined();
    container.remove();
  });
});
