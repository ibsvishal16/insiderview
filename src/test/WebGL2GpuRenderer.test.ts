import { describe, expect, it, vi } from 'vitest';
import {
  WebGL2RectBatchRenderer,
  getGpuRendererTelemetry,
  parseCssColorToRgba01,
} from '../tv-engine/webgl2-rect-renderer';

function createMockWebGL2Context() {
  const drawCalls: Array<{ mode: number; first: number; count: number; instanceCount: number }> = [];
  const scissorCalls: Array<[number, number, number, number]> = [];
  const uploadedBytes: number[] = [];

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    STREAM_DRAW: 0x88e0,
    FLOAT: 0x1406,
    COLOR_BUFFER_BIT: 0x4000,
    BLEND: 0x0be2,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    SCISSOR_TEST: 0x0c11,
    TRIANGLE_STRIP: 0x0005,
    RENDERER: 0x1f01,

    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({})),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    deleteProgram: vi.fn(),
    createVertexArray: vi.fn(() => ({})),
    deleteVertexArray: vi.fn(),
    bindVertexArray: vi.fn(),
    createBuffer: vi.fn(() => ({})),
    deleteBuffer: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    bufferSubData: vi.fn((_target: number, _offset: number, data: ArrayBufferView) => {
      uploadedBytes.push(data.byteLength);
    }),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    vertexAttribDivisor: vi.fn(),
    getUniformLocation: vi.fn(() => ({})),
    uniform2f: vi.fn(),
    viewport: vi.fn(),
    clearColor: vi.fn(),
    clear: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    blendFunc: vi.fn(),
    useProgram: vi.fn(),
    scissor: vi.fn((x: number, y: number, w: number, h: number) => {
      scissorCalls.push([x, y, w, h]);
    }),
    drawArraysInstanced: vi.fn((mode: number, first: number, count: number, instanceCount: number) => {
      drawCalls.push({ mode, first, count, instanceCount });
    }),
    getParameter: vi.fn(() => 'ANGLE (NVIDIA GeForce RTX, Direct3D11 vs_5_0)'),
    getExtension: vi.fn((name: string) => {
      if (name === 'WEBGL_debug_renderer_info') {
        return { UNMASKED_RENDERER_WEBGL: 0x9246 };
      }
      if (name === 'WEBGL_lose_context') {
        return { loseContext: vi.fn() };
      }
      return null;
    }),
  };

  return { gl, drawCalls, scissorCalls, uploadedBytes };
}

describe('WebGL2 Instanced GPU Rect Batch Renderer', () => {
  it('parses hex, short-hex, 8-digit hex, rgb(), and rgba() CSS colors accurately', () => {
    expect(parseCssColorToRgba01('#089981')).toEqual([8 / 255, 153 / 255, 129 / 255, 1]);
    expect(parseCssColorToRgba01('#fff')).toEqual([1, 1, 1, 1]);
    expect(parseCssColorToRgba01('#ff000080')).toEqual([1, 0, 0, 128 / 255]);
    expect(parseCssColorToRgba01('rgba(8, 153, 129, 0.38)')).toEqual([8 / 255, 153 / 255, 129 / 255, 0.38]);
    expect(parseCssColorToRgba01('transparent')).toEqual([0, 0, 0, 0]);
    expect(parseCssColorToRgba01('linear-gradient(#000, #fff)')).toBeNull();
  });

  it('batches 12,000+ candle/footprint rects into a SINGLE instanced GPU draw call, supports scissor clipping, and recovers from context loss', () => {
    const canvas = document.createElement('canvas');
    const mock = createMockWebGL2Context();
    vi.spyOn(canvas, 'getContext').mockImplementation((kind: string) => {
      return kind === 'webgl2' ? (mock.gl as unknown as WebGL2RenderingContext) : null;
    });

    const gpu = new WebGL2RectBatchRenderer(canvas);
    expect(gpu.isAvailable()).toBe(true);
    expect(getGpuRendererTelemetry().backend).toBe('WEBGL2');
    expect(getGpuRendererTelemetry().rendererName).toContain('Direct3D11');

    // Render 12,000 rects (exceeds initial 8,192 capacity -> dynamically grows Float32Array with zero loss)
    expect(gpu.beginFrame(1920, 1080)).toBe(true);
    gpu.setScissor(0, 0, 1800, 960);
    for (let i = 0; i < 12_000; i += 1) {
      gpu.pushRectCss(i * 0.1, 100, 4, 24, i % 2 === 0 ? '#089981' : '#F23645');
    }
    const total = gpu.endFrame();
    expect(total).toBe(12_000);
    expect(mock.drawCalls).toHaveLength(1);
    expect(mock.drawCalls[0].instanceCount).toBe(12_000);
    expect(mock.uploadedBytes[0]).toBe(12_000 * 8 * 4);
    expect(mock.scissorCalls[0]).toEqual([0, 120, 1800, 960]);
    expect(getGpuRendererTelemetry().lastFrameRects).toBe(12_000);

    // Simulate GPU driver reset (webglcontextlost -> Canvas2D fallback -> webglcontextrestored -> WebGL2 resumes)
    canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(gpu.isAvailable()).toBe(false);
    expect(gpu.beginFrame(1920, 1080)).toBe(false);

    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(gpu.isAvailable()).toBe(true);
    expect(gpu.beginFrame(1920, 1080)).toBe(true);
    gpu.pushRectCss(10, 20, 50, 30, '#22C55E');
    expect(gpu.endFrame()).toBe(1);

    gpu.dispose();
    expect(gpu.isAvailable()).toBe(false);
  });

  it('falls back cleanly to unavailable (Canvas2D path) when WebGL2 is not supported', () => {
    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockReturnValue(null);
    const gpu = new WebGL2RectBatchRenderer(canvas);
    expect(gpu.isAvailable()).toBe(false);
    expect(gpu.beginFrame(800, 600)).toBe(false);
    gpu.dispose();
  });
});
