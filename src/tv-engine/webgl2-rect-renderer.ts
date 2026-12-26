/**
 * Institutional WebGL2 Instanced GPU Rectangle Batch Renderer (`WebGL2RectBatchRenderer`).
 *
 * Renders thousands of axis-aligned chart primitives (Candlestick bodies, hairline wicks,
 * hollow borders, OHLC bars, Volume Histograms, Footprint heat cells & imbalance edge bars)
 * in a SINGLE hardware-instanced GPU draw call (`drawArraysInstanced`) per clip region.
 *
 * Key properties:
 * - Zero per-frame JS garbage collection (reusable growable Float32Array staging buffer)
 * - Premultiplied-alpha Porter-Duff `source-over` blending for pixel-identical Canvas2D compositing
 * - Hardware `gl.scissor` multi-pane clipping
 * - Automatic `webglcontextlost` / `webglcontextrestored` handling with seamless Canvas2D fallback
 * - Global lightweight GPU telemetry registry for StatusBar diagnostics
 */

const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_rect;   // x, y, w, h in device pixels (top-left origin)
layout(location = 2) in vec4 a_color;  // r, g, b, a in [0..1]

uniform vec2 u_resolution;

out vec4 v_color;

void main() {
  vec2 px = a_rect.xy + a_corner * a_rect.zw;
  vec2 zeroToOne = px / u_resolution;
  vec2 clip = zeroToOne * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_color = a_color;
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision mediump float;

in vec4 v_color;
out vec4 outColor;

void main() {
  // Output premultiplied RGBA so Canvas2D drawImage compositing matches source-over identically
  outColor = vec4(v_color.rgb * v_color.a, v_color.a);
}
`;

const FLOATS_PER_RECT = 8; // x, y, w, h, r, g, b, a
const INITIAL_CAPACITY = 8_192;
const MAX_CAPACITY = 131_072;

export interface GpuRendererTelemetry {
  available: boolean;
  backend: 'WEBGL2' | 'CANVAS2D_FALLBACK';
  rendererName: string;
  activeContexts: number;
  framesRendered: number;
  lastFrameRects: number;
  lastFrameDrawCalls: number;
  lastFrameMs: number;
  contextLossCount: number;
}

const telemetryState: GpuRendererTelemetry = {
  available: false,
  backend: 'CANVAS2D_FALLBACK',
  rendererName: 'Canvas2D',
  activeContexts: 0,
  framesRendered: 0,
  lastFrameRects: 0,
  lastFrameDrawCalls: 0,
  lastFrameMs: 0,
  contextLossCount: 0,
};

export function getGpuRendererTelemetry(): GpuRendererTelemetry {
  return { ...telemetryState };
}

type RgbaTuple = readonly [number, number, number, number];
const colorCache = new Map<string, RgbaTuple>();

/**
 * Fast cached CSS color parser supporting `#RGB`, `#RRGGBB`, `#RRGGBBAA`, `rgb(...)`, `rgba(...)`.
 * Returns normalized `[r, g, b, a]` in `[0..1]`, or `null` for unsupported CSS formats (e.g. gradients).
 */
export function parseCssColorToRgba01(color: string): RgbaTuple | null {
  const cached = colorCache.get(color);
  if (cached) return cached;

  const clean = color.trim();
  if (!clean || clean === 'transparent') {
    const zero: RgbaTuple = [0, 0, 0, 0];
    if (colorCache.size < 512) colorCache.set(color, zero);
    return zero;
  }

  let result: RgbaTuple | null = null;
  if (clean[0] === '#') {
    const hex = clean.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        result = [r / 255, g / 255, b / 255, 1];
      }
    } else if (hex.length === 6) {
      const num = parseInt(hex, 16);
      if (!Number.isNaN(num)) {
        result = [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255, 1];
      }
    } else if (hex.length === 8) {
      const num = parseInt(hex, 16);
      if (!Number.isNaN(num)) {
        result = [
          ((num >>> 24) & 255) / 255,
          ((num >>> 16) & 255) / 255,
          ((num >>> 8) & 255) / 255,
          (num & 255) / 255,
        ];
      }
    }
  } else if (clean.startsWith('rgb')) {
    const m = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(clean);
    if (m) {
      const r = Math.max(0, Math.min(255, Number(m[1]))) / 255;
      const g = Math.max(0, Math.min(255, Number(m[2]))) / 255;
      const b = Math.max(0, Math.min(255, Number(m[3]))) / 255;
      const a = m[4] !== undefined ? Math.max(0, Math.min(1, Number(m[4]))) : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        result = [r, g, b, a];
      }
    }
  }

  if (result && colorCache.size < 512) {
    colorCache.set(color, result);
  }
  return result;
}

export class WebGL2RectBatchRenderer {
  public readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private quadVbo: WebGLBuffer | null = null;
  private instanceVbo: WebGLBuffer | null = null;
  private resolutionUniform: WebGLUniformLocation | null = null;

  private instanceData: Float32Array;
  private capacityRects: number;
  private rectCount = 0;
  private vboCapacityBytes = 0;
  private frameRectsTotal = 0;
  private frameDrawCalls = 0;
  private frameStartMs = 0;
  private contextLost = false;
  private disposed = false;
  private countedActive = false;

  private readonly onContextLost: (e: Event) => void;
  private readonly onContextRestored: () => void;
  private readonly onRestoredCallback: (() => void) | null;

  constructor(canvas?: HTMLCanvasElement, onRestored?: () => void) {
    this.canvas = canvas ?? document.createElement('canvas');
    this.onRestoredCallback = onRestored ?? null;
    this.capacityRects = INITIAL_CAPACITY;
    this.instanceData = new Float32Array(this.capacityRects * FLOATS_PER_RECT);

    this.onContextLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      telemetryState.contextLossCount += 1;
      if (telemetryState.activeContexts <= 1) {
        telemetryState.backend = 'CANVAS2D_FALLBACK';
      }
    };
    this.onContextRestored = () => {
      if (this.disposed) return;
      this.contextLost = false;
      this.rectCount = 0;
      if (this.initPipeline()) {
        try {
          this.onRestoredCallback?.();
        } catch {
          // Non-fatal repaint hook error
        }
      }
    };

    this.canvas.addEventListener('webglcontextlost', this.onContextLost, false);
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored, false);

    this.initContext();
  }

  private initContext(): void {
    try {
      const gl = this.canvas.getContext('webgl2', {
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      });
      if (!gl || typeof gl.drawArraysInstanced !== 'function') {
        this.gl = null;
        return;
      }
      this.gl = gl;
      if (!this.initPipeline()) {
        this.gl = null;
        return;
      }
      this.countedActive = true;
      telemetryState.available = true;
      telemetryState.backend = 'WEBGL2';
      telemetryState.activeContexts += 1;
      try {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
          const raw = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '').trim();
          if (raw) {
            telemetryState.rendererName = raw.length > 56 ? `${raw.slice(0, 56)}…` : raw;
          }
        } else {
          const raw = String(gl.getParameter(gl.RENDERER) ?? '').trim();
          if (raw) telemetryState.rendererName = raw;
        }
      } catch {
        telemetryState.rendererName = 'WebGL2 GPU';
      }
    } catch {
      this.gl = null;
    }
  }

  private compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private initPipeline(): boolean {
    const gl = this.gl;
    if (!gl) return false;

    const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return false;
    }

    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return false;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return false;
    }

    const vao = gl.createVertexArray();
    const quadVbo = gl.createBuffer();
    const instanceVbo = gl.createBuffer();
    if (!vao || !quadVbo || !instanceVbo) {
      if (vao) gl.deleteVertexArray(vao);
      if (quadVbo) gl.deleteBuffer(quadVbo);
      if (instanceVbo) gl.deleteBuffer(instanceVbo);
      gl.deleteProgram(prog);
      return false;
    }

    gl.bindVertexArray(vao);

    // Static unit quad triangle strip: (0,0), (1,0), (0,1), (1,1)
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);

    // Dynamic per-instance buffer: [x, y, w, h, r, g, b, a] (32 bytes stride)
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceVbo);
    this.vboCapacityBytes = this.instanceData.byteLength;
    gl.bufferData(gl.ARRAY_BUFFER, this.vboCapacityBytes, gl.STREAM_DRAW);

    const stride = FLOATS_PER_RECT * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(2, 1);

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    this.program = prog;
    this.vao = vao;
    this.quadVbo = quadVbo;
    this.instanceVbo = instanceVbo;
    this.resolutionUniform = gl.getUniformLocation(prog, 'u_resolution');
    telemetryState.backend = 'WEBGL2';
    return true;
  }

  public isAvailable(): boolean {
    if (this.disposed || this.contextLost || !this.gl || !this.program || !this.vao) {
      return false;
    }
    try {
      if (typeof this.gl.isContextLost === 'function' && this.gl.isContextLost()) {
        return false;
      }
    } catch {
      return false;
    }
    return true;
  }

  public resize(devWidth: number, devHeight: number): void {
    const w = Math.max(1, Math.round(devWidth));
    const h = Math.max(1, Math.round(devHeight));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  public beginFrame(devWidth: number, devHeight: number): boolean {
    if (!this.isAvailable() || !this.gl) return false;
    this.resize(devWidth, devHeight);
    const gl = this.gl;
    this.frameStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.rectCount = 0;
    this.frameRectsTotal = 0;
    this.frameDrawCalls = 0;

    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    if (this.resolutionUniform) {
      gl.uniform2f(this.resolutionUniform, this.canvas.width, this.canvas.height);
    }
    return true;
  }

  /** Set hardware scissor clip in top-left device pixel coordinates. */
  public setScissor(x: number, y: number, w: number, h: number): void {
    if (!this.gl) return;
    if (this.rectCount > 0) {
      this.flushBatch();
    }
    const sx = Math.max(0, Math.min(this.canvas.width, Math.floor(x)));
    const syTop = Math.max(0, Math.min(this.canvas.height, Math.floor(y)));
    const sw = Math.max(0, Math.min(this.canvas.width - sx, Math.ceil(w)));
    const sh = Math.max(0, Math.min(this.canvas.height - syTop, Math.ceil(h)));
    // WebGL scissor origin is bottom-left
    const syBottom = Math.max(0, this.canvas.height - (syTop + sh));
    this.gl.enable(this.gl.SCISSOR_TEST);
    this.gl.scissor(sx, syBottom, sw, sh);
  }

  public clearScissor(): void {
    if (!this.gl) return;
    if (this.rectCount > 0) {
      this.flushBatch();
    }
    this.gl.disable(this.gl.SCISSOR_TEST);
  }

  public pushRectRgba(x: number, y: number, w: number, h: number, r: number, g: number, b: number, a: number): void {
    if (w <= 0 || h <= 0 || a <= 0) return;
    if (this.rectCount >= this.capacityRects) {
      if (this.capacityRects < MAX_CAPACITY) {
        const nextCap = Math.min(MAX_CAPACITY, this.capacityRects * 2);
        const grown = new Float32Array(nextCap * FLOATS_PER_RECT);
        grown.set(this.instanceData);
        this.instanceData = grown;
        this.capacityRects = nextCap;
      } else {
        this.flushBatch();
      }
    }
    const base = this.rectCount * FLOATS_PER_RECT;
    this.instanceData[base] = x;
    this.instanceData[base + 1] = y;
    this.instanceData[base + 2] = w;
    this.instanceData[base + 3] = h;
    this.instanceData[base + 4] = r;
    this.instanceData[base + 5] = g;
    this.instanceData[base + 6] = b;
    this.instanceData[base + 7] = a;
    this.rectCount += 1;
  }

  public pushRectCss(x: number, y: number, w: number, h: number, cssColor: string): boolean {
    const rgba = parseCssColorToRgba01(cssColor);
    if (!rgba) return false;
    this.pushRectRgba(x, y, w, h, rgba[0], rgba[1], rgba[2], rgba[3]);
    return true;
  }

  public flushBatch(): void {
    const gl = this.gl;
    if (!gl || this.rectCount === 0 || !this.instanceVbo) return;

    const count = this.rectCount;
    const floatCount = count * FLOATS_PER_RECT;
    const byteLength = floatCount * 4;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceVbo);
    if (byteLength > this.vboCapacityBytes) {
      this.vboCapacityBytes = this.instanceData.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, this.vboCapacityBytes, gl.STREAM_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.instanceData.subarray(0, floatCount));
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);

    this.frameRectsTotal += count;
    this.frameDrawCalls += 1;
    this.rectCount = 0;
  }

  public endFrame(): number {
    if (!this.gl) return 0;
    this.flushBatch();
    this.gl.disable(this.gl.SCISSOR_TEST);
    this.gl.bindVertexArray(null);
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, null);

    if (this.frameRectsTotal > 0) {
      const elapsed =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - this.frameStartMs;
      telemetryState.framesRendered += 1;
      telemetryState.lastFrameRects = this.frameRectsTotal;
      telemetryState.lastFrameDrawCalls = this.frameDrawCalls;
      telemetryState.lastFrameMs = Number(elapsed.toFixed(2));
    }
    return this.frameRectsTotal;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);

    const gl = this.gl;
    this.gl = null;
    if (gl) {
      try {
        if (this.quadVbo) gl.deleteBuffer(this.quadVbo);
        if (this.instanceVbo) gl.deleteBuffer(this.instanceVbo);
        if (this.vao) gl.deleteVertexArray(this.vao);
        if (this.program) gl.deleteProgram(this.program);
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {
        // Ignore teardown errors
      }
    }
    this.quadVbo = null;
    this.instanceVbo = null;
    this.vao = null;
    this.program = null;

    if (this.countedActive) {
      this.countedActive = false;
      telemetryState.activeContexts = Math.max(0, telemetryState.activeContexts - 1);
    }
  }
}
