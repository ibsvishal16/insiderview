import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/dom';
import { vi } from 'vitest';

configure({ asyncUtilTimeout: 4000 });

// Provide matchMedia for Lightweight Charts / fancy-canvas in jsdom
if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

// Intercept requestAnimationFrame in jsdom to safely ignore discarded canvas RAFs
if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
  const originalRAF = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    return originalRAF((time: number) => {
      try {
        callback(time);
      } catch (err: unknown) {
        if (err instanceof Error && err.message === 'Object is disposed') {
          return;
        }
        throw err;
      }
    });
  };
}

// Provide ResizeObserver polyfill in jsdom
if (typeof window !== 'undefined' && typeof window.ResizeObserver === 'undefined') {
  class MockResizeObserver {
    private callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element) {
      this.callback(
        [
          {
            target,
            contentRect: {
              width: 960,
              height: 600,
              top: 0,
              left: 0,
              bottom: 600,
              right: 960,
              x: 0,
              y: 0,
              toJSON: () => ({}),
            },
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          },
        ],
        this,
      );
    }
    unobserve() {}
    disconnect() {}
  }
  window.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
}

// Provide HTMLCanvasElement.prototype.getContext stub for Lightweight Charts in jsdom
if (typeof HTMLCanvasElement !== 'undefined') {
  const getContextImpl = () => ({
    fillRect: () => {},
    strokeRect: () => {},
    clearRect: () => {},
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    putImageData: () => {},
    createImageData: () => [],
    setTransform: () => {},
    drawImage: () => {},
    save: () => {},
    fillText: () => {},
    restore: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    stroke: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    arc: () => {},
    arcTo: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    fill: () => {},
    measureText: () => ({ width: 42 }),
    transform: () => {},
    rect: () => {},
    clip: () => {},
    setLineDash: () => {},
    getLineDash: () => [],
    strokeText: () => {},
    roundRect: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    canvas: { width: 960, height: 600 },
  });

  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    value: function () {
      return getContextImpl();
    },
    writable: true,
    configurable: true,
  });
}
