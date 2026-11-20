import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  captureCompositeChartCanvas,
  downloadChartScreenshot,
  copyChartScreenshotToClipboard,
} from '../utils/chart-screenshot';

describe('Option 3: Chart Screenshot & Image Export Engine', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    HTMLCanvasElement.prototype.toBlob = vi.fn((callback: (b: Blob | null) => void) => {
      callback(new Blob(['dummy-image-bytes'], { type: 'image/png' }));
    });
  });

  it('captures composite canvas using controller takeScreenshotCanvas when available', async () => {
    const mockChartCanvas = document.createElement('canvas');
    mockChartCanvas.width = 1000;
    mockChartCanvas.height = 600;

    const mockController = {
      takeScreenshotCanvas: vi.fn(() => mockChartCanvas),
    } as any;

    const canvas = await captureCompositeChartCanvas({
      controller: mockController,
      symbol: 'BTCUSDT',
      timeframe: '1h',
      provider: 'BINANCE',
      includeWatermark: true,
    });

    expect(mockController.takeScreenshotCanvas).toHaveBeenCalled();
    expect(canvas).not.toBeNull();
    expect(canvas?.width).toBe(1000);
    expect(canvas?.height).toBe(600);
  });

  it('falls back safely to container canvas or offscreen canvas if controller is not present', async () => {
    const container = document.createElement('div');
    const innerCanvas = document.createElement('canvas');
    innerCanvas.width = 800;
    innerCanvas.height = 500;
    container.appendChild(innerCanvas);

    const canvas = await captureCompositeChartCanvas({
      containerEl: container,
      symbol: 'ETHUSDT',
      timeframe: '15m',
    });

    expect(canvas).not.toBeNull();
    expect(canvas?.width).toBe(800);
    expect(canvas?.height).toBe(500);
  });

  it('downloads screenshot with formatted filename', async () => {
    const mockChartCanvas = document.createElement('canvas');
    mockChartCanvas.width = 800;
    mockChartCanvas.height = 500;

    // Mock toBlob
    mockChartCanvas.toBlob = vi.fn((callback: (b: Blob | null) => void) => {
      callback(new Blob(['dummy-image-bytes'], { type: 'image/png' }));
    });

    const mockController = {
      takeScreenshotCanvas: vi.fn(() => mockChartCanvas),
    } as any;

    const clickSpy = vi.fn();
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = originalCreateElement(tagName as keyof HTMLElementTagNameMap);
      if (tagName.toLowerCase() === 'a') {
        el.click = clickSpy;
      }
      return el;
    }) as any);

    const success = await downloadChartScreenshot({
      controller: mockController,
      symbol: 'CADCHF',
      timeframe: '30m',
      provider: 'EXNESS',
    });

    expect(success).toBe(true);
    expect(clickSpy).toHaveBeenCalled();
  });

  it('copies screenshot image blob to system clipboard when ClipboardItem is supported', async () => {
    const mockChartCanvas = document.createElement('canvas');
    mockChartCanvas.width = 800;
    mockChartCanvas.height = 500;

    mockChartCanvas.toBlob = vi.fn((callback: (b: Blob | null) => void) => {
      callback(new Blob(['fake-png-data'], { type: 'image/png' }));
    });

    const mockController = {
      takeScreenshotCanvas: vi.fn(() => mockChartCanvas),
    } as any;

    const writeSpy = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        write: writeSpy,
      },
    });

    // Mock ClipboardItem globally if not present in jsdom
    if (typeof (global as any).ClipboardItem === 'undefined') {
      (global as any).ClipboardItem = class ClipboardItem {
        constructor(public items: Record<string, Blob>) {}
      };
    }

    const success = await copyChartScreenshotToClipboard({
      controller: mockController,
      symbol: 'BTCUSDT',
      timeframe: '5m',
    });

    expect(success).toBe(true);
    expect(writeSpy).toHaveBeenCalled();
  });
});
