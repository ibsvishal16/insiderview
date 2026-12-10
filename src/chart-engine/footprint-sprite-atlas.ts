/**
 * High-DPI Footprint Label Sprite Atlas & Zero-Alloc Color Cache.
 *
 * Canvas2D `ctx.fillText()` is the #1 CPU bottleneck when rendering dense Footprint charts
 * (1,000+ numeric cells × 60fps pan/zoom = 60,000+ glyph rasterizations/sec).
 *
 * `FootprintLabelSpriteAtlas` rasterizes unique `(dpr, font, color, text)` labels once onto
 * tiny offscreen canvases and blits them via GPU-accelerated `ctx.drawImage()` on every frame,
 * bounded by an LRU cache (`maxEntries = 2048`).
 *
 * Transparently falls back to `ctx.fillText()` when running in headless/JSDOM test mocks
 * where `drawImage` or offscreen canvas rasterization is unavailable.
 */

interface SpriteEntry {
  source: CanvasImageSource;
  logicalWidth: number;
  logicalHeight: number;
  pixelWidth: number;
  pixelHeight: number;
}

const RGB_PARSE_CACHE = new Map<string, readonly [number, number, number]>();
const MAX_RGB_CACHE_ENTRIES = 256;

function parseHexToRgbTuple(hex: string): readonly [number, number, number] {
  const cached = RGB_PARSE_CACHE.get(hex);
  if (cached) return cached;

  const clean = hex.trim().replace(/^#/, '');
  let r = 148;
  let g = 163;
  let b = 184;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else if (clean.length >= 6) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  }
  const tuple: readonly [number, number, number] = [
    Number.isFinite(r) ? r : 148,
    Number.isFinite(g) ? g : 163,
    Number.isFinite(b) ? b : 184,
  ];
  if (RGB_PARSE_CACHE.size >= MAX_RGB_CACHE_ENTRIES) {
    const oldest = RGB_PARSE_CACHE.keys().next().value;
    if (oldest !== undefined) RGB_PARSE_CACHE.delete(oldest);
  }
  RGB_PARSE_CACHE.set(hex, tuple);
  return tuple;
}

/**
 * Memoized hex -> `rgba(r, g, b, a)` converter for Footprint inner loops.
 * Avoids regex/substring/parseInt allocations per price level on every pan/zoom frame.
 */
export function hexToRgbaCached(hex: string, alpha: number): string {
  const [r, g, b] = parseHexToRgbTuple(hex);
  const clamped = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
  // Quantize to 3 decimal places to keep strings concise and GC-friendly
  const a = Math.round(clamped * 1000) / 1000;
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function createOffscreenCanvas(
  pixelW: number,
  pixelH: number,
): { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D } | null {
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      const oc = new OffscreenCanvas(pixelW, pixelH);
      const ctx = oc.getContext('2d');
      if (ctx) return { canvas: oc, ctx };
    }
  } catch {
    // Fall through to HTMLCanvasElement
  }
  try {
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const c = document.createElement('canvas');
      c.width = pixelW;
      c.height = pixelH;
      const ctx = c.getContext('2d');
      if (ctx) return { canvas: c, ctx };
    }
  } catch {
    // Headless environment without canvas rasterizer
  }
  return null;
}

export class FootprintLabelSpriteAtlas {
  private readonly cache = new Map<string, SpriteEntry>();
  private readonly maxEntries: number;
  private hits = 0;
  private misses = 0;
  private fallbacks = 0;
  private canRasterize: boolean | null = null;
  private measureCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;

  constructor(maxEntries = 2048) {
    this.maxEntries = Math.max(128, Math.floor(maxEntries));
  }

  public getStats(): { size: number; maxEntries: number; hits: number; misses: number; fallbacks: number } {
    return {
      size: this.cache.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      fallbacks: this.fallbacks,
    };
  }

  private releaseSprite(entry: SpriteEntry): void {
    try {
      const src = entry.source as { width?: number; height?: number };
      if (src && typeof src.width === 'number') src.width = 0;
      if (src && typeof src.height === 'number') src.height = 0;
    } catch {
      // Ignore immutable canvas sources
    }
  }

  public clear(): void {
    for (const entry of this.cache.values()) {
      this.releaseSprite(entry);
    }
    this.cache.clear();
    this.hits = 0;
    this.misses = 0;
    this.fallbacks = 0;
  }

  private ensureCanRasterize(): boolean {
    if (this.canRasterize !== null) return this.canRasterize;
    // Detect JSDOM / Happy-DOM / mocked canvases where offscreen canvas cannot actually rasterize glyphs
    if (typeof navigator !== 'undefined' && /jsdom|happy-dom/i.test(navigator.userAgent ?? '')) {
      this.canRasterize = false;
      return false;
    }
    const probe = createOffscreenCanvas(4, 4);
    if (!probe || typeof probe.ctx.measureText !== 'function' || typeof probe.ctx.fillText !== 'function') {
      this.canRasterize = false;
      return false;
    }
    this.measureCtx = probe.ctx;
    this.canRasterize = true;
    return true;
  }

  private getOrCreateSprite(
    text: string,
    font: string,
    color: string,
    dpr: number,
  ): SpriteEntry | null {
    // Sanitize NaN/<=0 DPR and preserve exact 0.25x steps (Windows 125% = 1.25, 175% = 1.75) for crisp glyphs
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const quantizedDpr = Math.max(1, Math.min(3, Math.round(safeDpr * 4) / 4));
    const key = `${quantizedDpr}|${font}|${color}|${text}`;
    const existing = this.cache.get(key);
    if (existing) {
      this.hits += 1;
      if (this.cache.size >= this.maxEntries) {
        this.cache.delete(key);
        this.cache.set(key, existing);
      }
      return existing;
    }

    if (!this.ensureCanRasterize() || !this.measureCtx) {
      return null;
    }

    this.misses += 1;
    const mCtx = this.measureCtx;
    mCtx.font = font;
    const metrics = mCtx.measureText(text);
    const fontSizeMatch = /(\d+(?:\.\d+)?)px/.exec(font);
    const fontPx = fontSizeMatch ? Number(fontSizeMatch[1]) : 11;

    const measuredInkW =
      typeof metrics.actualBoundingBoxLeft === 'number' &&
      typeof metrics.actualBoundingBoxRight === 'number'
        ? metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight
        : 0;
    const rawLogicalWidth = Math.max(4, Math.ceil(Math.max(metrics.width || text.length * fontPx * 0.6, measuredInkW) + 2));
    const rawLogicalHeight = Math.max(8, Math.ceil(fontPx * 1.4));
    const pixelWidth = Math.max(4, Math.ceil(rawLogicalWidth * quantizedDpr));
    const pixelHeight = Math.max(8, Math.ceil(rawLogicalHeight * quantizedDpr));
    // Exact 1:1 physical-pixel ratio prevents fractional DPR aspect squashing
    const logicalWidth = pixelWidth / quantizedDpr;
    const logicalHeight = pixelHeight / quantizedDpr;

    const offscreen = createOffscreenCanvas(pixelWidth, pixelHeight);
    if (!offscreen) return null;

    const { canvas, ctx } = offscreen;
    ctx.setTransform(quantizedDpr, 0, 0, quantizedDpr, 0, 0);
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, logicalWidth * 0.5, logicalHeight * 0.5);

    const entry: SpriteEntry = {
      source: canvas,
      logicalWidth,
      logicalHeight,
      pixelWidth,
      pixelHeight,
    };

    if (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.cache.get(oldestKey);
        if (evicted) this.releaseSprite(evicted);
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, entry);
    return entry;
  }

  /**
   * Draw a centered label onto `ctx` using a cached High-DPI sprite when supported,
   * automatically falling back to `ctx.fillText()` when `drawImage` or offscreen canvases
   * are unavailable (e.g. JSDOM canvas mocks in tests).
   */
  public drawCenteredLabel(
    ctx: CanvasRenderingContext2D,
    text: string,
    centerX: number,
    centerY: number,
    maxWidth: number,
    font: string,
    color: string,
    dpr: number,
  ): void {
    if (maxWidth <= 2 || !text) return;

    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    if (typeof ctx.drawImage === 'function') {
      const sprite = this.getOrCreateSprite(text, font, color, safeDpr);
      if (sprite) {
        const drawW = sprite.logicalWidth > maxWidth ? maxWidth : sprite.logicalWidth;
        const drawH = sprite.logicalHeight;
        const drawX = Math.round((centerX - drawW * 0.5) * safeDpr) / safeDpr;
        const drawY = Math.round((centerY - drawH * 0.5) * safeDpr) / safeDpr;
        try {
          ctx.drawImage(
            sprite.source,
            0,
            0,
            sprite.pixelWidth,
            sprite.pixelHeight,
            drawX,
            drawY,
            drawW,
            drawH,
          );
          return;
        } catch {
          // Mock or cross-context canvas rejected drawImage -> disable sprite path and fall back cleanly
          this.canRasterize = false;
        }
      }
    }

    this.fallbacks += 1;
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, Math.round(centerX), centerY, maxWidth);
  }
}
