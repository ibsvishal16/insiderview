/**
 * Insiderview Native TradingView-Style Chart Engine (`createChart`).
 *
 * Dual-Layer High-DPI Canvas2D + Float64Array columnar engine:
 * - Main Layer: candles, bars, lines, areas, baselines, histograms, price lines, markers, grid, axes, multi-pane separators, ATAS hooks
 * - Top Layer: 120 FPS crosshair + axis labels without repainting candles
 * - Synchronous coordinate/auto-scale updates + RAF-coalesced painting + `__ivAfterPaint` lock-step hook
 */

import { ChartPane } from './pane';
import type { PriceScaleModel } from './price-scale';
import { renderMainLayer, renderTopLayer, type CrosshairRenderState } from './renderers';
import { SeriesModel } from './series';
import { TimeScaleModel } from './time-scale';
import { WebGL2RectBatchRenderer } from './webgl2-rect-renderer';
import {
  ColorType,
  CrosshairMode,
  type ChartOptions,
  type ChartRenderHook,
  type ChartRenderStats,
  type IChartApi,
  type IPaneApi,
  type IPriceScaleApi,
  type ISeriesApi,
  type ITimeScaleApi,
  type MouseEventParams,
  type SeriesDefinition,
  type SeriesOptionsCommon,
  type SeriesType,
  type Time,
} from './types';

function deepMergeChartOptions(base: ChartOptions, next: Partial<ChartOptions>): ChartOptions {
  return {
    ...base,
    ...next,
    layout: next.layout
      ? {
          ...(base.layout ?? {}),
          ...next.layout,
          background: next.layout.background ?? base.layout?.background,
          panes: next.layout.panes
            ? { ...(base.layout?.panes ?? {}), ...next.layout.panes }
            : base.layout?.panes,
        }
      : base.layout,
    localization: next.localization
      ? { ...(base.localization ?? {}), ...next.localization }
      : base.localization,
    grid: next.grid
      ? {
          vertLines: next.grid.vertLines
            ? { ...(base.grid?.vertLines ?? {}), ...next.grid.vertLines }
            : base.grid?.vertLines,
          horzLines: next.grid.horzLines
            ? { ...(base.grid?.horzLines ?? {}), ...next.grid.horzLines }
            : base.grid?.horzLines,
        }
      : base.grid,
    crosshair: next.crosshair
      ? {
          ...(base.crosshair ?? {}),
          ...next.crosshair,
          vertLine: next.crosshair.vertLine
            ? { ...(base.crosshair?.vertLine ?? {}), ...next.crosshair.vertLine }
            : base.crosshair?.vertLine,
          horzLine: next.crosshair.horzLine
            ? { ...(base.crosshair?.horzLine ?? {}), ...next.crosshair.horzLine }
            : base.crosshair?.horzLine,
        }
      : base.crosshair,
    leftPriceScale: next.leftPriceScale
      ? { ...(base.leftPriceScale ?? {}), ...next.leftPriceScale }
      : base.leftPriceScale,
    rightPriceScale: next.rightPriceScale
      ? { ...(base.rightPriceScale ?? {}), ...next.rightPriceScale }
      : base.rightPriceScale,
    timeScale: next.timeScale
      ? { ...(base.timeScale ?? {}), ...next.timeScale }
      : base.timeScale,
    handleScroll: next.handleScroll !== undefined ? next.handleScroll : base.handleScroll,
    handleScale: next.handleScale !== undefined ? next.handleScale : base.handleScale,
  };
}

export class InsiderviewChart implements IChartApi {
  private readonly container: HTMLElement;
  private readonly rootEl: HTMLDivElement;
  private readonly baseCanvas: HTMLCanvasElement;
  private readonly mainCanvas: HTMLCanvasElement;
  private readonly topCanvas: HTMLCanvasElement;
  private baseCtx: CanvasRenderingContext2D | null = null;
  private mainCtx: CanvasRenderingContext2D | null = null;
  private topCtx: CanvasRenderingContext2D | null = null;
  private gpuRenderer: WebGL2RectBatchRenderer | null = null;

  private opts: ChartOptions;
  private totalWidth: number;
  private totalHeight: number;
  private dpr = 1;

  private readonly timeScaleModel: TimeScaleModel;
  private panesList: ChartPane[] = [];
  private readonly allSeries: SeriesModel<SeriesType>[] = [];
  private readonly renderHooks: ChartRenderHook[] = [];

  private readonly crosshairListeners = new Set<(param: MouseEventParams<Time>) => void>();
  private readonly clickListeners = new Set<(param: MouseEventParams<Time>) => void>();
  private crosshairState: CrosshairRenderState = {
    visible: false,
    x: 0,
    y: 0,
    paneIndex: 0,
    timeSec: null,
    price: null,
  };

  private baseDirty = true;
  private mainDirty = true;
  private topDirty = true;
  private hasFullMainFrame = false;
  private lastDynamicDirtyRects: Array<{ x: number; y: number; w: number; h: number }> | null = null;
  private rafId: number | null = null;
  private isRemoved = false;
  private exactDeviceWidth: number | null = null;
  private exactDeviceHeight: number | null = null;
  private devicePixelObserver: ResizeObserver | null = null;
  private dprMediaQuery: MediaQueryList | null = null;
  private boundDprChange: (() => void) | null = null;
  private renderStats: ChartRenderStats = {
    baseRedrawCount: 0,
    mainRedrawCount: 0,
    topRedrawCount: 0,
    lastFrameMs: 0,
    lastLodColumns: 0,
    dirtyRectBlitCount: 0,
    lastDirtyAreaRatio: 1,
  };

  // Interactive gesture & kinetic pan inertia state
  private dragMode: 'none' | 'pan' | 'timeScale' | 'priceScale' | 'paneResize' = 'none';
  private dragStartX = 0;
  private dragStartY = 0;
  private dragLastX = 0;
  private dragLastY = 0;
  private dragMoved = false;
  private dragPaneIdx = 0;
  private dragScaleId: 'left' | 'right' = 'right';
  private dragInitialHeight = 0;
  private dragInitialRange: { from: number; to: number } | null = null;
  private activePinchDist = 0;
  private panSamples: Array<{ dx: number; tMs: number }> = [];
  private inertiaRafId: number | null = null;
  private inertiaVelocityPxPerMs = 0;
  private inertiaLastFrameMs = 0;
  private inertiaStartMs = 0;

  private readonly boundMouseDown: (e: MouseEvent) => void;
  private readonly boundMouseMove: (e: MouseEvent) => void;
  private readonly boundWindowMouseMove: (e: MouseEvent) => void;
  private readonly boundWindowMouseUp: (e: MouseEvent) => void;
  private readonly boundMouseLeave: () => void;
  private readonly boundDblClick: (e: MouseEvent) => void;
  private readonly boundWheel: (e: WheelEvent) => void;
  private readonly boundTouchStart: (e: TouchEvent) => void;
  private readonly boundTouchMove: (e: TouchEvent) => void;
  private readonly boundTouchEnd: () => void;

  constructor(container: HTMLElement, options: Partial<ChartOptions> = {}) {
    this.container = container;
    this.opts = deepMergeChartOptions(
      {
        width: container.clientWidth || 800,
        height: container.clientHeight || 500,
        layout: {
          background: { type: ColorType.Solid, color: '#11151E' },
          textColor: '#8F96A6',
          fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, Ubuntu, sans-serif",
          fontSize: 12,
          panes: {
            enableResize: true,
            separatorColor: '#2B2B43',
            separatorHoverColor: 'rgba(178, 181, 189, 0.4)',
          },
        },
        grid: {
          vertLines: { color: 'rgba(26, 32, 44, 0.45)', visible: true },
          horzLines: { color: 'rgba(26, 32, 44, 0.45)', visible: true },
        },
        crosshair: {
          mode: CrosshairMode.Normal,
          vertLine: { visible: true, labelVisible: true },
          horzLine: { visible: true, labelVisible: true },
        },
        leftPriceScale: { visible: false },
        rightPriceScale: { visible: true },
        timeScale: { visible: true, rightOffset: 12, barSpacing: 5.5, minBarSpacing: 0.05 },
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
        handleScale: {
          axisPressedMouseMove: { time: true, price: true },
          axisDoubleClickReset: { time: true, price: true },
          mouseWheel: true,
          pinch: true,
        },
        kineticScroll: {
          mouse: false,
          touch: false,
        },
      },
      options,
    );

    this.totalWidth = Math.max(1, Math.round(this.opts.width ?? container.clientWidth ?? 800));
    this.totalHeight = Math.max(1, Math.round(this.opts.height ?? container.clientHeight ?? 500));
    this.dpr = this.resolveEffectiveDpr();

    // Build root element & dual stacked canvases
    this.rootEl = document.createElement('div');
    this.rootEl.className = 'iv-tv-chart-root';
    this.rootEl.style.position = 'relative';
    this.rootEl.style.width = `${this.totalWidth}px`;
    this.rootEl.style.height = `${this.totalHeight}px`;
    this.rootEl.style.overflow = 'hidden';
    this.rootEl.style.userSelect = 'none';
    this.rootEl.style.touchAction = 'none';

    this.baseCanvas = document.createElement('canvas');

    this.mainCanvas = document.createElement('canvas');
    this.mainCanvas.style.position = 'absolute';
    this.mainCanvas.style.left = '0';
    this.mainCanvas.style.top = '0';
    this.mainCanvas.style.display = 'block';
    this.mainCanvas.style.pointerEvents = 'none';

    this.topCanvas = document.createElement('canvas');
    this.topCanvas.style.position = 'absolute';
    this.topCanvas.style.left = '0';
    this.topCanvas.style.top = '0';
    this.topCanvas.style.display = 'block';
    this.topCanvas.style.pointerEvents = 'none';

    this.rootEl.appendChild(this.mainCanvas);
    this.rootEl.appendChild(this.topCanvas);
    this.container.appendChild(this.rootEl);

    try {
      this.baseCtx = this.baseCanvas.getContext('2d');
      this.mainCtx = this.mainCanvas.getContext('2d');
      this.topCtx = this.topCanvas.getContext('2d');
      const gpu = new WebGL2RectBatchRenderer(undefined, () => {
        this.requestPaint(true, true, true);
      });
      this.gpuRenderer = gpu.isAvailable() ? gpu : null;
      if (!this.gpuRenderer) {
        gpu.dispose();
      }
    } catch {
      this.baseCtx = null;
      this.mainCtx = null;
      this.topCtx = null;
      this.gpuRenderer = null;
    }

    this.timeScaleModel = new TimeScaleModel(this.opts.timeScale ?? {}, () => {
      this.recomputeAutoScales();
      this.requestPaint(true, true, true);
    });

    // Ensure Pane 0 always exists
    this.ensurePane(0);
    this.applyCanvasDimensions();
    this.setupHiDpiPixelObservers();
    this.hasFullMainFrame = false;
    this.lastDynamicDirtyRects = null;
    this.recomputeLayout();

    // Bind interactive pointer & touch handlers
    this.boundMouseDown = (e) => this.handleMouseDown(e);
    this.boundMouseMove = (e) => this.handleMouseMove(e);
    this.boundWindowMouseMove = (e) => this.handleWindowMouseMove(e);
    this.boundWindowMouseUp = (e) => this.handleWindowMouseUp(e);
    this.boundMouseLeave = () => this.handleMouseLeave();
    this.boundDblClick = (e) => this.handleDoubleClick(e);
    this.boundWheel = (e) => this.handleWheel(e);
    this.boundTouchStart = (e) => this.handleTouchStart(e);
    this.boundTouchMove = (e) => this.handleTouchMove(e);
    this.boundTouchEnd = () => {
      const wasPanTouch = this.dragMode === 'pan' && this.dragMoved;
      this.activePinchDist = 0;
      this.dragMode = 'none';
      this.activeTouchId = null;
      if (wasPanTouch && this.opts.kineticScroll?.touch === true) {
        this.maybeStartKineticPanFromSamples();
      } else {
        this.panSamples.length = 0;
      }
    };

    this.rootEl.addEventListener('mousedown', this.boundMouseDown);
    this.rootEl.addEventListener('mousemove', this.boundMouseMove);
    this.rootEl.addEventListener('mouseleave', this.boundMouseLeave);
    this.rootEl.addEventListener('dblclick', this.boundDblClick);
    this.rootEl.addEventListener('wheel', this.boundWheel, { passive: false });
    this.rootEl.addEventListener('touchstart', this.boundTouchStart, { passive: false });
    this.rootEl.addEventListener('touchmove', this.boundTouchMove, { passive: false });
    this.rootEl.addEventListener('touchend', this.boundTouchEnd);
    this.rootEl.addEventListener('touchcancel', this.boundTouchEnd);
    if (typeof window !== 'undefined') {
      window.addEventListener('mousemove', this.boundWindowMouseMove);
      window.addEventListener('mouseup', this.boundWindowMouseUp);
    }

    this.requestPaint(true, true);
  }

  private ensurePane(paneIndex: number): ChartPane {
    const safeIdx = Math.max(0, Math.floor(paneIndex));
    while (this.panesList.length <= safeIdx) {
      const idx = this.panesList.length;
      const pane = new ChartPane(
        idx,
        this.opts.rightPriceScale ?? {},
        this.opts.leftPriceScale ?? {},
        () => {
          this.recomputeLayout();
          this.recomputeAutoScales();
          this.requestPaint(true, true, true);
        },
      );
      this.panesList.push(pane);
    }
    return this.panesList[safeIdx];
  }

  private getAxisMetrics(): {
    leftW: number;
    rightW: number;
    plotLeft: number;
    plotWidth: number;
    timeAxisH: number;
  } {
    let leftW = 0;
    let rightW = 0;
    for (const p of this.panesList) {
      const lw = p.getOrCreatePriceScale('left').width();
      const rw = p.getOrCreatePriceScale('right').width();
      if (lw > leftW) leftW = lw;
      if (rw > rightW) rightW = rw;
    }
    const plotLeft = leftW;
    const plotWidth = Math.max(20, this.totalWidth - leftW - rightW);
    const timeAxisH = this.timeScaleModel.height();
    return { leftW, rightW, plotLeft, plotWidth, timeAxisH };
  }

  /**
   * Exact native 1:1 physical devicePixelRatio matching TradingView's canvas pipeline.
   * Rendering at true display DPR eliminates Chromium bilinear downscaling blur on 100%/125%
   * desktop monitors so every candlestick body and 1px hairline wick lands on exact hardware pixels.
   */
  private resolveEffectiveDpr(): number {
    const rawDpr =
      typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1;
    // On mobile screens, cap at 2x to keep GPU fill-rate fast; on desktop cap at 3x
    if (this.totalWidth > 0 && this.totalWidth <= 960) {
      return Math.max(1, Math.min(2, rawDpr));
    }
    return Math.max(1, Math.min(3, rawDpr));
  }

  /**
   * Observe Chromium/Electron's exact physical `device-pixel-content-box` dimensions
   * (TradingView `fancy-canvas` standard) and live DPR/zoom changes so the canvas backing
   * store ALWAYS matches physical display pixels 1.0000:1.0000 with zero bilinear blur.
   */
  private setupHiDpiPixelObservers(): void {
    if (typeof ResizeObserver !== 'undefined') {
      try {
        const ro = new ResizeObserver((entries) => {
          if (this.isRemoved) return;
          const entry = entries[entries.length - 1] as ResizeObserverEntry & {
            devicePixelContentBoxSize?: ReadonlyArray<{ inlineSize: number; blockSize: number }>;
          };
          const dp = entry?.devicePixelContentBoxSize?.[0];
          if (!dp || !Number.isFinite(dp.inlineSize) || !Number.isFinite(dp.blockSize)) return;
          const nextW = Math.max(1, Math.round(dp.inlineSize));
          const nextH = Math.max(1, Math.round(dp.blockSize));
          if (nextW !== this.exactDeviceWidth || nextH !== this.exactDeviceHeight) {
            this.exactDeviceWidth = nextW;
            this.exactDeviceHeight = nextH;
            this.applyCanvasDimensions();
            this.hasFullMainFrame = false;
            this.lastDynamicDirtyRects = null;
            this.requestPaint(true, true, true);
          }
        });
        ro.observe(this.rootEl, { box: 'device-pixel-content-box' as ResizeObserverBoxOptions });
        this.devicePixelObserver = ro;
      } catch {
        this.devicePixelObserver = null;
      }
    }
    this.attachDprMediaWatcher();
  }

  private attachDprMediaWatcher(): void {
    if (this.isRemoved || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    this.detachDprMediaWatcher();
    const curDpr =
      Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1;
    try {
      const mql = window.matchMedia(`(resolution: ${curDpr}dppx)`);
      const onChange = () => {
        if (this.isRemoved) return;
        this.exactDeviceWidth = null;
        this.exactDeviceHeight = null;
        this.applyCanvasDimensions();
        this.hasFullMainFrame = false;
        this.lastDynamicDirtyRects = null;
        this.requestPaint(true, true, true);
        this.attachDprMediaWatcher();
      };
      this.dprMediaQuery = mql;
      this.boundDprChange = onChange;
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onChange);
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(onChange);
      }
    } catch {
      this.dprMediaQuery = null;
      this.boundDprChange = null;
    }
  }

  private detachDprMediaWatcher(): void {
    if (!this.dprMediaQuery || !this.boundDprChange) return;
    try {
      if (typeof this.dprMediaQuery.removeEventListener === 'function') {
        this.dprMediaQuery.removeEventListener('change', this.boundDprChange);
      } else if (typeof this.dprMediaQuery.removeListener === 'function') {
        this.dprMediaQuery.removeListener(this.boundDprChange);
      }
    } catch {
      // ignore
    }
    this.dprMediaQuery = null;
    this.boundDprChange = null;
  }

  private applyCanvasDimensions(): void {
    this.dpr = this.resolveEffectiveDpr();
    const fallbackDevW = Math.max(1, Math.round(this.totalWidth * this.dpr));
    const fallbackDevH = Math.max(1, Math.round(this.totalHeight * this.dpr));
    const useExactBox =
      this.exactDeviceWidth !== null &&
      this.exactDeviceHeight !== null &&
      Math.abs(this.exactDeviceWidth - fallbackDevW) <= 4 &&
      Math.abs(this.exactDeviceHeight - fallbackDevH) <= 4;
    const devW = useExactBox ? this.exactDeviceWidth! : fallbackDevW;
    const devH = useExactBox ? this.exactDeviceHeight! : fallbackDevH;

    this.rootEl.style.width = `${this.totalWidth}px`;
    this.rootEl.style.height = `${this.totalHeight}px`;

    if (this.baseCanvas.width !== devW) this.baseCanvas.width = devW;
    if (this.baseCanvas.height !== devH) this.baseCanvas.height = devH;

    // Lock displayed canvas CSS box 1:1 to exact physical backing pixels:
    // - With exact `devicePixelContentBoxSize`, `100%` maps 1.0000:1.0000 onto hardware pixels.
    // - Otherwise `devW / dpr` CSS px guarantees `(cssWidth * dpr) === canvas.width` (zero bilinear stretch
    //   on 125% / 150% Windows DPI or browser zoom).
    const cssW = useExactBox ? '100%' : `${devW / this.dpr}px`;
    const cssH = useExactBox ? '100%' : `${devH / this.dpr}px`;
    for (const canvas of [this.mainCanvas, this.topCanvas]) {
      if (canvas.width !== devW) canvas.width = devW;
      if (canvas.height !== devH) canvas.height = devH;
      canvas.style.width = cssW;
      canvas.style.height = cssH;
    }
    this.baseDirty = true;
  }

  private recomputeLayout(): void {
    const { plotWidth, timeAxisH } = this.getAxisMetrics();
    this.timeScaleModel.setPlotWidth(plotWidth);

    const availH = Math.max(60, this.totalHeight - timeAxisH);
    const paneCount = this.panesList.length;
    if (paneCount === 1) {
      this.panesList[0].setLayoutBounds(0, availH);
      return;
    }

    // Reserve heights for oscillator panes (1..N-1) and give remainder to main Pane 0
    let subTotal = 0;
    const subHeights: number[] = [];
    const defaultSubH = Math.max(90, Math.min(200, Math.round(availH * 0.22)));
    for (let i = 1; i < paneCount; i += 1) {
      const h = this.panesList[i].getExplicitHeight() ?? defaultSubH;
      subHeights.push(h);
      subTotal += h;
    }
    const maxSubBudget = Math.max(60, Math.round(availH * 0.65));
    const scaleFactor = subTotal > maxSubBudget ? maxSubBudget / subTotal : 1;

    let usedSub = 0;
    const finalSubHeights = subHeights.map((h) => {
      const scaled = Math.max(60, Math.round(h * scaleFactor));
      usedSub += scaled;
      return scaled;
    });

    const mainH = Math.max(80, availH - usedSub);
    this.panesList[0].setLayoutBounds(0, mainH);
    let cursorTop = mainH;
    for (let i = 1; i < paneCount; i += 1) {
      const h = finalSubHeights[i - 1];
      this.panesList[i].setLayoutBounds(cursorTop, h);
      cursorTop += h;
    }
  }

  private rebuildMasterTimeAxis(wasLiveAppend: boolean): void {
    // Fast path: find the largest primary series; if all other non-empty series timestamps
    // are subsets of it (99% of charts), reuse its subarray directly without allocating a Set!
    let primary: SeriesModel<SeriesType> | null = null;
    let nonEmptyCount = 0;
    for (const s of this.allSeries) {
      if (s.store.length === 0 || s.options().excludeFromTimeScale === true) continue;
      nonEmptyCount += 1;
      if (!primary || s.store.length > primary.store.length) {
        primary = s;
      }
    }
    if (!primary) {
      this.timeScaleModel.setMasterTimes(new Float64Array(0), false);
      return;
    }

    if (nonEmptyCount === 1) {
      this.timeScaleModel.setMasterTimes(primary.store.times.subarray(0, primary.store.length), wasLiveAppend);
      return;
    }

    // Check if every other series' min/max & length match or live inside primary
    let allCovered = true;
    const pTimes = primary.store.times;
    const pLen = primary.store.length;
    const pMin = pTimes[0];
    const pMax = pTimes[pLen - 1];
    for (const s of this.allSeries) {
      if (s === primary || s.store.length === 0 || s.options().excludeFromTimeScale === true) continue;
      const st = s.store.times;
      const sl = s.store.length;
      if (st[0] < pMin || st[sl - 1] > pMax) {
        allCovered = false;
        break;
      }
      // Verify endpoints exist in primary
      if (primary.store.indexOfTime(st[0]) < 0 || primary.store.indexOfTime(st[sl - 1]) < 0) {
        allCovered = false;
        break;
      }
    }

    if (allCovered) {
      this.timeScaleModel.setMasterTimes(pTimes.subarray(0, pLen), wasLiveAppend);
      return;
    }

    // General multi-series timestamp union
    const unique = new Set<number>();
    for (const s of this.allSeries) {
      if (s.options().excludeFromTimeScale === true) continue;
      const st = s.store.times;
      for (let i = 0; i < s.store.length; i += 1) {
        unique.add(st[i]);
      }
    }
    const merged = Float64Array.from(unique);
    merged.sort();
    this.timeScaleModel.setMasterTimes(merged, wasLiveAppend);
  }

  private recomputeAutoScales(): void {
    const lr = this.timeScaleModel.getVisibleLogicalRange();
    const totalBars = this.timeScaleModel.barCount();
    if (!lr || totalBars === 0) return;

    const loLogical = Math.max(0, Math.min(totalBars - 1, Math.floor(lr.from)));
    const hiLogical = Math.max(0, Math.min(totalBars - 1, Math.ceil(lr.to)));
    const fromTimeSec = this.timeScaleModel.getTimeAt(loLogical);
    const toTimeSec = this.timeScaleModel.getTimeAt(hiLogical);
    if (fromTimeSec === null || toTimeSec === null) return;

    for (const pane of this.panesList) {
      const boundsByScale = new Map<PriceScaleModel, { min: number; max: number; baseVal: number | null; autoScale: boolean }>();

      for (const s of pane.getSeriesModels()) {
        if (s.options().visible === false || s.store.length === 0) continue;
        // Skip internal hidden anchor series
        if (s.getPriceScaleId() === '__lwc_anchor__') continue;

        const scale = s.getPriceScaleModel();
        const isAuto = scale.isAutoScale();

        const sLo = s.store.lowerBound(fromTimeSec);
        const sHi = s.store.upperBoundInclusive(toTimeSec);
        const firstValIdx = Math.min(s.store.length - 1, Math.max(0, sLo));
        let baseVal: number | null = s.store.closes[firstValIdx];
        if (!Number.isFinite(baseVal) || Math.abs(baseVal) <= 1e-12) {
          baseVal = null;
          const scanEnd = Math.min(s.store.length - 1, Math.max(firstValIdx, sHi));
          for (let idx = firstValIdx; idx <= scanEnd; idx += 1) {
            const c = s.store.closes[idx];
            if (Number.isFinite(c) && Math.abs(c) > 1e-12) {
              baseVal = c;
              break;
            }
          }
        }

        if (!isAuto) {
          // Even when manual vertical range is locked, keep Percentage / IndexedTo100 anchored to first visible bar
          if (baseVal !== null && !boundsByScale.has(scale)) {
            boundsByScale.set(scale, { min: 0, max: 0, baseVal, autoScale: false });
          }
          continue;
        }

        const mm =
          sLo <= sHi
            ? s.store.getMinMaxInIndexRange(sLo, sHi)
            : s.store.getMinMaxInIndexRange(Math.max(0, s.store.length - 1), s.store.length - 1);
        if (!mm) continue;

        let min = mm.min;
        let max = mm.max;
        if (s.kind === 'Histogram') {
          const base = typeof s.options().base === 'number' ? s.options().base! : 0;
          if (base < min) min = base;
          if (base > max) max = base;
        }

        const cur = boundsByScale.get(scale);
        if (!cur || !cur.autoScale) {
          boundsByScale.set(scale, { min, max, baseVal: baseVal ?? cur?.baseVal ?? null, autoScale: true });
        } else {
          if (min < cur.min) cur.min = min;
          if (max > cur.max) cur.max = max;
        }
      }

      for (const [scale, b] of boundsByScale.entries()) {
        if (b.baseVal !== null && Number.isFinite(b.baseVal)) {
          scale.setBaseValue(b.baseVal);
        }
        if (b.autoScale) {
          scale.updateAutoRange(b.min, b.max);
        }
      }

      // Mirror primary right scale onto left scale when left price axis is visible without its own dedicated series
      const leftScale = pane.getOrCreatePriceScale('left');
      const rightScale = pane.getOrCreatePriceScale('right');
      if (leftScale.options().visible && !boundsByScale.has(leftScale)) {
        leftScale.setPriceFormat(rightScale.getPriceFormat());
        const rb = boundsByScale.get(rightScale);
        if (rb && rb.baseVal !== null && Number.isFinite(rb.baseVal)) {
          leftScale.setBaseValue(rb.baseVal);
        } else {
          leftScale.setBaseValue(rightScale.getBaseValue());
        }
        if (leftScale.isAutoScale() && rb && rb.autoScale) {
          leftScale.updateAutoRange(rb.min, rb.max);
        } else {
          const rr = rightScale.getVisibleRange();
          if (rr && rr.to > rr.from) {
            leftScale.setVisibleRange(rr);
          }
        }
      }

      // Measure dynamic axis width so comma-formatted large prices (e.g. BTC 98,500.00) never clip
      const fontSize = this.opts.layout?.fontSize ?? 11;
      const fontFamily =
        this.opts.layout?.fontFamily ??
        "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, Ubuntu, sans-serif";
      for (const side of ['right', 'left'] as const) {
        const sc = pane.getOrCreatePriceScale(side);
        if (!sc.options().visible) continue;
        const vr = sc.getVisibleRange();
        if (vr) {
          const sample = sc.formatPrice(vr.to);
          const sampleFrom = sc.formatPrice(vr.from);
          let widest = sample.length >= sampleFrom.length ? sample : sampleFrom;
          for (const s of pane.getSeriesModels()) {
            const sub = s.options().lastValueSubText;
            if (typeof sub === 'string' && sub.trim().length > widest.length) {
              widest = sub.trim();
            }
          }
          const scOpts = sc.options();
          let textW = widest.length * (fontSize * (scOpts.compactPadding ? 0.58 : 0.62));
          if (this.mainCtx && typeof this.mainCtx.measureText === 'function') {
            this.mainCtx.save();
            this.mainCtx.font = `600 ${fontSize}px ${fontFamily}`;
            const measured = this.mainCtx.measureText(widest).width;
            this.mainCtx.restore();
            if (Number.isFinite(measured) && measured > 0) {
              textW = measured;
            }
          }
          if (scOpts.compactPadding) {
            const estW = Math.ceil(textW + 8);
            sc.setMeasuredWidth(Math.max(scOpts.minimumWidth ?? 52, estW));
          } else {
            const estW = Math.ceil(textW + 22);
            sc.setMeasuredWidth(Math.max(scOpts.minimumWidth ?? 72, estW));
          }
        }
      }
    }

    // Keep TimeScale plotWidth in exact lockstep whenever dynamic price-axis label width
    // grows or shrinks (e.g. switching BTCUSDT 98500.00 <-> USOIL 84.50 or crossing 99.99 -> 100.00).
    const { plotWidth } = this.getAxisMetrics();
    this.timeScaleModel.setPlotWidth(plotWidth);
  }

  private captureScaleStateSignature(): string {
    let sig = '';
    for (let i = 0; i < this.panesList.length; i += 1) {
      const p = this.panesList[i];
      const r = p.getOrCreatePriceScale('right');
      const l = p.getOrCreatePriceScale('left');
      const rv = r.getVisibleRange();
      const lv = l.getVisibleRange();
      sig += `${i}:${rv ? `${rv.from},${rv.to}` : 'n'}:${r.width()}:${lv ? `${lv.from},${lv.to}` : 'n'}:${l.width()};`;
    }
    return sig;
  }

  private requestPaint(main: boolean, top: boolean, base = false): void {
    if (this.isRemoved) return;
    if (base) this.baseDirty = true;
    if (main) this.mainDirty = true;
    if (top) this.topDirty = true;
    if (this.rafId !== null) return;

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      let executedSynchronously = false;
      const id = window.requestAnimationFrame(() => {
        executedSynchronously = true;
        this.rafId = null;
        this.flushPaint();
      });
      if (!executedSynchronously) {
        this.rafId = id;
      }
    } else {
      this.flushPaint();
    }
  }

  /**
   * Computes minimal clamped device-pixel dirty rectangles covering ONLY dynamic tail updates:
   * - Each pane's live tail bar column(s)
   * - Each pane's live horizontal price line strip (when visible)
   * - Active right/left price axis columns (live price pill + native countdown)
   */
  private computeDynamicDirtyRects(
    devW: number,
    devH: number,
    metrics: { leftW: number; rightW: number; plotLeft: number; plotWidth: number; timeAxisH: number },
  ): Array<{ x: number; y: number; w: number; h: number }> {
    const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
    const dpr = this.dpr;
    const barSpacing = this.timeScaleModel.options().barSpacing ?? 6;
    const padPx = Math.ceil(Math.max(barSpacing * 2, 16) * dpr);
    const pushClamped = (x: number, y: number, w: number, h: number) => {
      const x0 = Math.max(0, Math.min(devW, Math.floor(x)));
      const y0 = Math.max(0, Math.min(devH, Math.floor(y)));
      const x1 = Math.max(x0, Math.min(devW, Math.ceil(x + w)));
      const y1 = Math.max(y0, Math.min(devH, Math.ceil(y + h)));
      if (x1 > x0 && y1 > y0) {
        rects.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      }
    };

    const plotLeftPx = metrics.plotLeft * dpr;
    const plotWidthPx = metrics.plotWidth * dpr;

    for (let pIdx = 0; pIdx < this.panesList.length; pIdx += 1) {
      const pane = this.panesList[pIdx];
      const paneTopPx = pane.getTop() * dpr;
      const paneHPx = pane.getHeight() * dpr;
      let anyRightPill = false;
      let anyLeftPill = false;
      const rightVisible = pane.getOrCreatePriceScale('right').options().visible !== false;
      const leftVisible = pane.getOrCreatePriceScale('left').options().visible === true;

      for (const s of pane.getSeriesModels()) {
        const sOpts = s.options();
        if (sOpts.visible === false || s.store.length === 0) continue;
        const n = s.store.length;
        const lastIdx = n - 1;
        const isLineFamily = s.kind === 'Line' || s.kind === 'Area' || s.kind === 'Baseline';
        const firstTailIdx = isLineFamily && n >= 2 ? n - 2 : lastIdx;

        const tFirst = s.store.times[firstTailIdx];
        const tLast = s.store.times[lastIdx];
        const lFirst = this.timeScaleModel.indexOfTime(tFirst);
        const lLast = this.timeScaleModel.indexOfTime(tLast);
        const xFirst = lFirst >= 0 ? this.timeScaleModel.logicalToCoordinate(lFirst) : null;
        const xLast = lLast >= 0 ? this.timeScaleModel.logicalToCoordinate(lLast) : null;
        const extraMarkerPad = s.getInternalMarkers().length > 0 ? Math.ceil(48 * dpr) : 0;

        if (xFirst !== null || xLast !== null) {
          const minXCss = Math.min(xFirst ?? xLast!, xLast ?? xFirst!);
          const maxXCss = Math.max(xFirst ?? xLast!, xLast ?? xFirst!);
          const leftBound = Math.max(plotLeftPx, (metrics.plotLeft + minXCss) * dpr - padPx - extraMarkerPad);
          const rightBound = Math.min(
            plotLeftPx + plotWidthPx,
            (metrics.plotLeft + maxXCss) * dpr + padPx + extraMarkerPad,
          );
          if (rightBound > leftBound) {
            pushClamped(leftBound, paneTopPx, rightBound - leftBound, paneHPx);
          }
        }

        const scale = s.getPriceScaleModel();
        if (sOpts.priceLineVisible) {
          const yRel = scale.priceToCoordinate(s.store.closes[lastIdx]);
          if (yRel !== null && yRel >= -4 && yRel <= pane.getHeight() + 4) {
            const linePad = Math.ceil(Math.max(3, (sOpts.priceLineWidth ?? 1) + 2) * dpr);
            pushClamped(
              plotLeftPx,
              (pane.getTop() + yRel) * dpr - linePad,
              plotWidthPx,
              linePad * 2,
            );
          }
        }

        if (sOpts.lastValueVisible) {
          if (rightVisible && scale.id === 'right') anyRightPill = true;
          if (leftVisible && (scale.id === 'left' || (scale.id === 'right' && !rightVisible))) anyLeftPill = true;
        }
      }

      if (anyRightPill && metrics.rightW > 0) {
        pushClamped((metrics.plotLeft + metrics.plotWidth) * dpr, paneTopPx, metrics.rightW * dpr, paneHPx);
      }
      if (anyLeftPill && metrics.leftW > 0) {
        pushClamped(0, paneTopPx, metrics.leftW * dpr, paneHPx);
      }
    }

    return rects;
  }

  private flushPaint(): void {
    if (this.isRemoved) return;
    const frameStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const metrics = this.getAxisMetrics();
    const { leftW, rightW, plotLeft, plotWidth, timeAxisH } = metrics;
    const paintedMain = this.mainDirty;

    if (this.mainDirty) {
      this.mainDirty = false;
      const devW = this.mainCanvas.width || Math.max(1, Math.round(this.totalWidth * this.dpr));
      const devH = this.mainCanvas.height || Math.max(1, Math.round(this.totalHeight * this.dpr));
      if (this.mainCtx && this.baseCtx) {
        const needBaseRedraw =
          this.baseDirty ||
          this.renderStats.baseRedrawCount === 0 ||
          !this.hasFullMainFrame ||
          !this.lastDynamicDirtyRects;

        if (needBaseRedraw) {
          this.baseDirty = false;
          const baseRes = renderMainLayer({
            ctx: this.baseCtx,
            totalWidth: this.totalWidth,
            totalHeight: this.totalHeight,
            dpr: this.dpr,
            plotLeft,
            plotWidth,
            rightAxisWidth: rightW,
            leftAxisWidth: leftW,
            timeAxisHeight: timeAxisH,
            panes: this.panesList,
            timeScale: this.timeScaleModel,
            chartOptions: this.opts,
            renderHooks: this.renderHooks,
            gpuRenderer: this.gpuRenderer,
            layerMode: 'base',
          });
          this.renderStats.baseRedrawCount += 1;
          this.renderStats.lastLodColumns = baseRes.lodColumnsRendered;

          this.mainCtx.clearRect(0, 0, devW, devH);
          this.mainCtx.imageSmoothingEnabled = false;
          this.mainCtx.drawImage(this.baseCanvas, 0, 0);
          renderMainLayer({
            ctx: this.mainCtx,
            totalWidth: this.totalWidth,
            totalHeight: this.totalHeight,
            dpr: this.dpr,
            plotLeft,
            plotWidth,
            rightAxisWidth: rightW,
            leftAxisWidth: leftW,
            timeAxisHeight: timeAxisH,
            panes: this.panesList,
            timeScale: this.timeScaleModel,
            chartOptions: this.opts,
            renderHooks: this.renderHooks,
            gpuRenderer: null,
            layerMode: 'dynamic',
          });
          this.hasFullMainFrame = true;
          this.lastDynamicDirtyRects = this.computeDynamicDirtyRects(devW, devH, metrics);
          this.renderStats.lastDirtyAreaRatio = 1;
          this.renderStats.mainRedrawCount += 1;
        } else {
          // Dirty-rect partial live tick blit: deduplicate identical/contained rects and repaint ONLY changed regions!
          const nextRects = this.computeDynamicDirtyRects(devW, devH, metrics);
          const rawCombined = [...(this.lastDynamicDirtyRects ?? []), ...nextRects];
          const combinedRects: Array<{ x: number; y: number; w: number; h: number }> = [];
          for (let i = 0; i < rawCombined.length; i += 1) {
            const cand = rawCombined[i];
            let covered = false;
            for (let j = 0; j < combinedRects.length; j += 1) {
              const ex = combinedRects[j];
              if (
                cand.x >= ex.x &&
                cand.y >= ex.y &&
                cand.x + cand.w <= ex.x + ex.w &&
                cand.y + cand.h <= ex.y + ex.h
              ) {
                covered = true;
                break;
              }
            }
            if (!covered) combinedRects.push(cand);
          }
          const totalPx = Math.max(1, devW * devH);
          let dirtyPx = 0;
          for (let i = 0; i < combinedRects.length; i += 1) {
            dirtyPx += combinedRects[i].w * combinedRects[i].h;
          }
          const dirtyRatio = Math.min(1, dirtyPx / totalPx);
          const canUseDirtyRects =
            combinedRects.length > 0 &&
            dirtyRatio < 0.65 &&
            typeof this.mainCtx.rect === 'function' &&
            typeof this.mainCtx.clip === 'function';

          if (canUseDirtyRects) {
            this.mainCtx.save();
            this.mainCtx.imageSmoothingEnabled = false;
            this.mainCtx.beginPath();
            for (let i = 0; i < combinedRects.length; i += 1) {
              const r = combinedRects[i];
              this.mainCtx.clearRect(r.x, r.y, r.w, r.h);
              this.mainCtx.drawImage(this.baseCanvas, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
              this.mainCtx.rect(r.x, r.y, r.w, r.h);
            }
            this.mainCtx.clip();
            renderMainLayer({
              ctx: this.mainCtx,
              totalWidth: this.totalWidth,
              totalHeight: this.totalHeight,
              dpr: this.dpr,
              plotLeft,
              plotWidth,
              rightAxisWidth: rightW,
              leftAxisWidth: leftW,
              timeAxisHeight: timeAxisH,
              panes: this.panesList,
              timeScale: this.timeScaleModel,
              chartOptions: this.opts,
              renderHooks: this.renderHooks,
              gpuRenderer: null,
              layerMode: 'dynamic',
            });
            this.mainCtx.restore();
            this.lastDynamicDirtyRects = nextRects;
            this.renderStats.dirtyRectBlitCount = (this.renderStats.dirtyRectBlitCount ?? 0) + 1;
            this.renderStats.lastDirtyAreaRatio = Number(dirtyRatio.toFixed(4));
          } else {
            this.mainCtx.clearRect(0, 0, devW, devH);
            this.mainCtx.imageSmoothingEnabled = false;
            this.mainCtx.drawImage(this.baseCanvas, 0, 0);
            renderMainLayer({
              ctx: this.mainCtx,
              totalWidth: this.totalWidth,
              totalHeight: this.totalHeight,
              dpr: this.dpr,
              plotLeft,
              plotWidth,
              rightAxisWidth: rightW,
              leftAxisWidth: leftW,
              timeAxisHeight: timeAxisH,
              panes: this.panesList,
              timeScale: this.timeScaleModel,
              chartOptions: this.opts,
              renderHooks: this.renderHooks,
              gpuRenderer: null,
              layerMode: 'dynamic',
            });
            this.lastDynamicDirtyRects = nextRects;
            this.renderStats.lastDirtyAreaRatio = 1;
          }
          this.renderStats.mainRedrawCount += 1;
        }
      } else if (this.mainCtx) {
        this.baseDirty = false;
        const fullRes = renderMainLayer({
          ctx: this.mainCtx,
          totalWidth: this.totalWidth,
          totalHeight: this.totalHeight,
          dpr: this.dpr,
          plotLeft,
          plotWidth,
          rightAxisWidth: rightW,
          leftAxisWidth: leftW,
          timeAxisHeight: timeAxisH,
          panes: this.panesList,
          timeScale: this.timeScaleModel,
          chartOptions: this.opts,
          renderHooks: this.renderHooks,
          gpuRenderer: this.gpuRenderer,
          layerMode: 'full',
        });
        this.renderStats.baseRedrawCount += 1;
        this.renderStats.mainRedrawCount += 1;
        this.renderStats.lastLodColumns = fullRes.lodColumnsRendered;
      }
    }

    if (this.topDirty) {
      this.topDirty = false;
      if (this.topCtx) {
        renderTopLayer({
          ctx: this.topCtx,
          totalWidth: this.totalWidth,
          totalHeight: this.totalHeight,
          dpr: this.dpr,
          plotLeft,
          plotWidth,
          rightAxisWidth: rightW,
          leftAxisWidth: leftW,
          timeAxisHeight: timeAxisH,
          panes: this.panesList,
          timeScale: this.timeScaleModel,
          chartOptions: this.opts,
          crosshair: this.crosshairState,
          renderHooks: this.renderHooks,
        });
        this.renderStats.topRedrawCount += 1;
      }
    }

    const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - frameStartMs;
    this.renderStats.lastFrameMs = Number(elapsedMs.toFixed(3));

    if (paintedMain) {
      this.timeScaleModel.flushRangeNotifications();
      const hook = (this.rootEl as HTMLElement & { __ivAfterPaint?: () => void }).__ivAfterPaint;
      if (typeof hook === 'function') {
        try {
          hook();
        } catch {
          // Isolate external overlay sync errors
        }
      }
    } else {
      this.timeScaleModel.flushRangeNotifications();
    }
  }

  public getRenderStats(): ChartRenderStats {
    return { ...this.renderStats };
  }

  public cancelKineticPan(): void {
    if (
      this.inertiaRafId !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelAnimationFrame === 'function'
    ) {
      window.cancelAnimationFrame(this.inertiaRafId);
    }
    this.inertiaRafId = null;
    this.inertiaVelocityPxPerMs = 0;
    this.panSamples.length = 0;
  }

  private recordPanVelocitySample(dx: number): void {
    if (!Number.isFinite(dx) || dx === 0) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.panSamples.push({ dx, tMs: now });
    while (this.panSamples.length > 8) {
      this.panSamples.shift();
    }
  }

  private maybeStartKineticPanFromSamples(): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const recent = this.panSamples.filter((s) => now - s.tMs <= 95);
    this.panSamples.length = 0;
    if (recent.length < 2) return;
    const lastSample = recent[recent.length - 1];
    if (now - lastSample.tMs > 55) return;

    let sumDx = 0;
    for (let i = 0; i < recent.length; i += 1) {
      sumDx += recent[i].dx;
    }
    const spanMs = Math.max(12, lastSample.tMs - recent[0].tMs);
    const rawVelocity = sumDx / spanMs;
    const clampedVel = Math.max(-4.5, Math.min(4.5, rawVelocity));
    if (Math.abs(clampedVel) < 0.08) return;

    this.cancelKineticPan();
    this.inertiaVelocityPxPerMs = clampedVel;
    this.inertiaStartMs = now;
    this.inertiaLastFrameMs = now;

    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }

    const stepInertia = () => {
      this.inertiaRafId = null;
      if (this.isRemoved) return;
      const frameNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const dt = Math.max(1, Math.min(48, frameNow - this.inertiaLastFrameMs));
      this.inertiaLastFrameMs = frameNow;
      const elapsed = frameNow - this.inertiaStartMs;

      const stepDx = this.inertiaVelocityPxPerMs * dt;
      const appliedDx = this.timeScaleModel.panByPixels(stepDx);
      this.inertiaVelocityPxPerMs *= Math.exp(-dt / 95);

      if (
        Math.abs(appliedDx) < 0.05 ||
        Math.abs(this.inertiaVelocityPxPerMs) < 0.02 ||
        elapsed >= 280
      ) {
        this.inertiaVelocityPxPerMs = 0;
        return;
      }

      this.inertiaRafId = window.requestAnimationFrame(stepInertia);
    };

    this.inertiaRafId = window.requestAnimationFrame(stepInertia);
  }

  // ---------------------------------------------------------------------------
  // Public IChartApi Implementation
  // ---------------------------------------------------------------------------

  public addSeries<T extends SeriesType>(
    definition: SeriesDefinition<T>,
    options: Partial<SeriesOptionsCommon> = {},
    paneIndex = 0,
  ): ISeriesApi<T, Time> {
    const pane = this.ensurePane(paneIndex);
    const series = new SeriesModel<T>(
      definition.type,
      options,
      pane.paneIndex(),
      (scaleId, pIdx) => this.ensurePane(pIdx).getOrCreatePriceScale(scaleId),
      (_mutatedSeries, wasLiveAppend, wasTailOnlyUpdate) => {
        if (!wasLiveAppend && !wasTailOnlyUpdate) {
          this.cancelKineticPan();
        }
        const prevSig = this.captureScaleStateSignature();
        this.rebuildMasterTimeAxis(wasLiveAppend);
        this.recomputeLayout();
        this.recomputeAutoScales();
        const nextSig = this.captureScaleStateSignature();
        const canSkipBase = Boolean(wasTailOnlyUpdate && !wasLiveAppend && prevSig === nextSig);
        this.requestPaint(true, !canSkipBase, !canSkipBase);
      },
      (tailOnly = false) => {
        if (tailOnly) {
          this.requestPaint(true, false, false);
          return;
        }
        this.recomputeAutoScales();
        this.requestPaint(true, true, true);
      },
    );
    pane.addSeries(series as SeriesModel<SeriesType>);
    this.allSeries.push(series as SeriesModel<SeriesType>);
    this.recomputeLayout();
    this.requestPaint(true, true, true);
    return series;
  }

  public removeSeries(series: ISeriesApi<SeriesType, Time>): void {
    const model = series as SeriesModel<SeriesType>;
    const idx = this.allSeries.indexOf(model);
    if (idx >= 0) {
      this.allSeries.splice(idx, 1);
    }
    for (const p of this.panesList) {
      p.removeSeries(model);
    }
    // Prune empty trailing oscillator panes (> 0)
    while (this.panesList.length > 1 && this.panesList[this.panesList.length - 1].getSeriesModels().length === 0) {
      this.panesList.pop();
    }
    this.panesList.forEach((p, i) => p.setIndex(i));
    this.rebuildMasterTimeAxis(false);
    this.recomputeLayout();
    this.recomputeAutoScales();
    this.requestPaint(true, true, true);
  }

  public applyOptions(options: Partial<ChartOptions>): void {
    if (!options) return;
    this.opts = deepMergeChartOptions(this.opts, options);
    if (options.timeScale) {
      this.timeScaleModel.applyOptions(options.timeScale);
    }
    if (options.rightPriceScale) {
      this.panesList[0]?.getOrCreatePriceScale('right').applyOptions(options.rightPriceScale);
    }
    if (options.leftPriceScale) {
      this.panesList[0]?.getOrCreatePriceScale('left').applyOptions(options.leftPriceScale);
    }
    if (typeof options.width === 'number' || typeof options.height === 'number') {
      this.resize(options.width ?? this.totalWidth, options.height ?? this.totalHeight);
      return;
    }
    this.recomputeLayout();
    this.recomputeAutoScales();
    this.requestPaint(true, true, true);
  }

  public options(): Readonly<ChartOptions> {
    return this.opts;
  }

  public resize(width: number, height: number, forceRepaint = false): void {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const prevDpr = this.dpr;
    const sizeUnchanged = w === this.totalWidth && h === this.totalHeight;
    this.totalWidth = w;
    this.totalHeight = h;
    const nextDpr = this.resolveEffectiveDpr();
    if (sizeUnchanged && nextDpr === prevDpr && !forceRepaint) {
      return;
    }
    this.applyCanvasDimensions();
    this.hasFullMainFrame = false;
    this.lastDynamicDirtyRects = null;
    this.recomputeLayout();
    this.recomputeAutoScales();
    if (forceRepaint) {
      this.baseDirty = true;
      this.mainDirty = true;
      this.topDirty = true;
      this.flushPaint();
    } else {
      this.requestPaint(true, true, true);
    }
  }

  public timeScale(): ITimeScaleApi<Time> {
    return this.timeScaleModel;
  }

  public priceScale(priceScaleId: string, paneIndex = 0): IPriceScaleApi {
    return this.ensurePane(paneIndex).getOrCreatePriceScale(priceScaleId);
  }

  public panes(): IPaneApi[] {
    return [...this.panesList];
  }

  public paneSize(paneIndex = 0): { width: number; height: number } {
    const pane = this.panesList[paneIndex];
    const { plotWidth } = this.getAxisMetrics();
    return {
      width: plotWidth,
      height: pane ? pane.getHeight() : 0,
    };
  }

  public chartElement(): HTMLElement {
    return this.rootEl;
  }

  public subscribeCrosshairMove(handler: (param: MouseEventParams<Time>) => void): void {
    this.crosshairListeners.add(handler);
  }

  public unsubscribeCrosshairMove(handler: (param: MouseEventParams<Time>) => void): void {
    this.crosshairListeners.delete(handler);
  }

  public subscribeClick(handler: (param: MouseEventParams<Time>) => void): void {
    this.clickListeners.add(handler);
  }

  public unsubscribeClick(handler: (param: MouseEventParams<Time>) => void): void {
    this.clickListeners.delete(handler);
  }

  public clearCrosshairPosition(): void {
    if (!this.crosshairState.visible) return;
    this.crosshairState = {
      visible: false,
      x: 0,
      y: 0,
      paneIndex: 0,
      timeSec: null,
      price: null,
    };
    this.requestPaint(false, true);
    this.emitMouseEvent(this.crosshairListeners, { seriesData: new Map() });
  }

  public setCrosshairPosition(
    price: number,
    horizontalPosition: Time,
    seriesApi: ISeriesApi<SeriesType, Time>,
  ): void {
    const x = this.timeScaleModel.timeToCoordinate(horizontalPosition);
    const y = seriesApi.priceToCoordinate(price);
    if (x === null || y === null) return;
    const pIdx = seriesApi.paneIndex();
    const logical = this.timeScaleModel.coordinateToLogical(x) ?? undefined;
    const tSec = typeof horizontalPosition === 'number' ? horizontalPosition : null;
    this.crosshairState = {
      visible: true,
      x,
      y,
      paneIndex: pIdx,
      timeSec: tSec,
      price,
    };
    this.requestPaint(false, true);
    this.emitMouseEvent(this.crosshairListeners, this.buildMouseEventParams(x, y, pIdx, logical));
  }

  public registerRenderHook(hook: ChartRenderHook): () => void {
    this.renderHooks.push(hook);
    this.requestPaint(true, true, true);
    return () => {
      const idx = this.renderHooks.indexOf(hook);
      if (idx >= 0) {
        this.renderHooks.splice(idx, 1);
        this.requestPaint(true, true, true);
      }
    };
  }

  public requestRepaint(main = true, top = false, base = main): void {
    this.requestPaint(main, top, base);
  }

  public takeScreenshot(addTopLayer = true, includeCrosshair = false): HTMLCanvasElement {
    // Ensure main layer is up to date synchronously before compositing
    const prevVisible = this.crosshairState.visible;
    if (!includeCrosshair) {
      this.crosshairState.visible = false;
    }
    this.baseDirty = true;
    this.mainDirty = true;
    this.topDirty = true;
    this.flushPaint();

    const out = document.createElement('canvas');
    out.width = this.mainCanvas.width;
    out.height = this.mainCanvas.height;
    const ctx = out.getContext('2d');
    if (ctx) {
      ctx.drawImage(this.mainCanvas, 0, 0);
      if (addTopLayer) {
        ctx.drawImage(this.topCanvas, 0, 0);
      }
    }

    if (!includeCrosshair && prevVisible) {
      this.crosshairState.visible = true;
      this.requestPaint(false, true);
    }
    return out;
  }

  public remove(): void {
    this.isRemoved = true;
    this.cancelKineticPan();
    if (this.devicePixelObserver) {
      try {
        this.devicePixelObserver.disconnect();
      } catch {
        // ignore
      }
      this.devicePixelObserver = null;
    }
    this.detachDprMediaWatcher();
    if (this.rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.rootEl.removeEventListener('mousedown', this.boundMouseDown);
    this.rootEl.removeEventListener('mousemove', this.boundMouseMove);
    this.rootEl.removeEventListener('mouseleave', this.boundMouseLeave);
    this.rootEl.removeEventListener('dblclick', this.boundDblClick);
    this.rootEl.removeEventListener('wheel', this.boundWheel);
    this.rootEl.removeEventListener('touchstart', this.boundTouchStart);
    this.rootEl.removeEventListener('touchmove', this.boundTouchMove);
    this.rootEl.removeEventListener('touchend', this.boundTouchEnd);
    this.rootEl.removeEventListener('touchcancel', this.boundTouchEnd);
    if (typeof window !== 'undefined') {
      window.removeEventListener('mousemove', this.boundWindowMouseMove);
      window.removeEventListener('mouseup', this.boundWindowMouseUp);
    }
    this.crosshairListeners.clear();
    this.clickListeners.clear();
    this.renderHooks.length = 0;
    if (this.gpuRenderer) {
      this.gpuRenderer.dispose();
      this.gpuRenderer = null;
    }
    this.allSeries.length = 0;
    if (this.rootEl.parentNode === this.container) {
      this.container.removeChild(this.rootEl);
    }
  }

  // ---------------------------------------------------------------------------
  // Pointer, Drag, Zoom, Pane Resize & Crosshair Interaction
  // ---------------------------------------------------------------------------

  private getLocalPoint(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const rect = this.rootEl.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  private findPaneAtY(y: number): { paneIndex: number; localY: number; onSeparatorOfPane: number | null } {
    for (let i = 1; i < this.panesList.length; i += 1) {
      const top = this.panesList[i].getTop();
      if (Math.abs(y - top) <= 5 && this.opts.layout?.panes?.enableResize !== false) {
        return { paneIndex: i, localY: y - top, onSeparatorOfPane: i };
      }
    }
    for (let i = 0; i < this.panesList.length; i += 1) {
      const p = this.panesList[i];
      if (y >= p.getTop() && y <= p.getTop() + p.getHeight()) {
        return { paneIndex: i, localY: y - p.getTop(), onSeparatorOfPane: null };
      }
    }
    return { paneIndex: 0, localY: y, onSeparatorOfPane: null };
  }

  private buildMouseEventParams(
    plotX: number,
    localY: number,
    paneIndex: number,
    logicalOpt?: number,
    sourceEvent?: MouseEvent,
  ): MouseEventParams<Time> {
    const logical = logicalOpt ?? this.timeScaleModel.coordinateToLogical(plotX) ?? undefined;
    const roundedIdx = logical !== undefined ? Math.round(logical) : -1;
    const timeSec =
      roundedIdx >= 0 && roundedIdx < this.timeScaleModel.barCount()
        ? this.timeScaleModel.getTimeAt(roundedIdx) ?? undefined
        : undefined;

    const seriesData = new Map<ISeriesApi<SeriesType, Time>, unknown>();
    if (timeSec !== undefined) {
      for (const s of this.allSeries) {
        if (s.options().visible === false || s.store.length === 0) continue;
        const idx = s.store.indexOfTime(timeSec);
        if (idx >= 0) {
          const item = s.store.getItemAt(idx);
          if (item) {
            seriesData.set(s, item);
          }
        }
      }
    }

    return {
      time: timeSec,
      logical,
      point: { x: plotX, y: localY },
      paneIndex,
      seriesData,
      sourceEvent,
    };
  }

  private emitMouseEvent(
    listeners: Set<(param: MouseEventParams<Time>) => void>,
    param: MouseEventParams<Time>,
  ): void {
    for (const fn of listeners) {
      try {
        fn(param);
      } catch {
        // Isolate listener errors
      }
    }
  }

  private isPressedMouseMoveEnabled(): boolean {
    if (typeof this.opts.handleScroll === 'boolean') return this.opts.handleScroll;
    return this.opts.handleScroll?.pressedMouseMove !== false;
  }

  private isMouseWheelScrollEnabled(): boolean {
    if (typeof this.opts.handleScroll === 'boolean') return this.opts.handleScroll;
    return this.opts.handleScroll?.mouseWheel !== false;
  }

  private isMouseWheelScaleEnabled(): boolean {
    if (typeof this.opts.handleScale === 'boolean') return this.opts.handleScale;
    return this.opts.handleScale?.mouseWheel !== false;
  }

  private isAxisDragEnabled(axis: 'time' | 'price'): boolean {
    if (typeof this.opts.handleScale === 'boolean') return this.opts.handleScale;
    const apm = this.opts.handleScale?.axisPressedMouseMove;
    if (typeof apm === 'boolean') return apm;
    return apm?.[axis] !== false;
  }

  private isAxisDblClickResetEnabled(axis: 'time' | 'price'): boolean {
    if (typeof this.opts.handleScale === 'boolean') return this.opts.handleScale;
    const dbl = this.opts.handleScale?.axisDoubleClickReset;
    if (typeof dbl === 'boolean') return dbl;
    return dbl?.[axis] !== false;
  }

  private handleMouseDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    this.cancelKineticPan();
    const pt = this.getLocalPoint(e);
    const { leftW, rightW, plotLeft, plotWidth, timeAxisH } = this.getAxisMetrics();
    const hit = this.findPaneAtY(pt.y);

    this.dragStartX = e.clientX;
    this.dragStartY = e.clientY;
    this.dragLastX = e.clientX;
    this.dragLastY = e.clientY;
    this.dragMoved = false;

    if (hit.onSeparatorOfPane !== null) {
      this.dragMode = 'paneResize';
      this.dragPaneIdx = hit.onSeparatorOfPane;
      this.dragInitialHeight = this.panesList[hit.onSeparatorOfPane].getHeight();
      return;
    }

    if (timeAxisH > 0 && pt.y >= this.totalHeight - timeAxisH) {
      if (this.isAxisDragEnabled('time')) {
        this.dragMode = 'timeScale';
      }
      return;
    }

    if ((rightW > 0 && pt.x >= plotLeft + plotWidth) || (leftW > 0 && pt.x < plotLeft)) {
      if (this.isAxisDragEnabled('price')) {
        this.dragMode = 'priceScale';
        this.dragPaneIdx = hit.paneIndex;
        this.dragScaleId = pt.x < plotLeft ? 'left' : 'right';
        const sc = this.panesList[hit.paneIndex]?.getOrCreatePriceScale(this.dragScaleId);
        this.dragInitialRange = sc?.getVisibleRange() ?? null;
      }
      return;
    }

    if (this.isPressedMouseMoveEnabled()) {
      this.dragMode = 'pan';
      this.dragPaneIdx = hit.paneIndex;
    }
  }

  private handleMouseMove(e: MouseEvent): void {
    const pt = this.getLocalPoint(e);
    const { plotLeft, plotWidth, timeAxisH } = this.getAxisMetrics();
    const hit = this.findPaneAtY(pt.y);

    if (this.dragMode === 'none') {
      if (hit.onSeparatorOfPane !== null) {
        this.rootEl.style.cursor = 'row-resize';
      } else if (timeAxisH > 0 && pt.y >= this.totalHeight - timeAxisH) {
        this.rootEl.style.cursor = 'ew-resize';
      } else if (pt.x < plotLeft || pt.x > plotLeft + plotWidth) {
        this.rootEl.style.cursor = 'ns-resize';
      } else {
        this.rootEl.style.cursor = 'crosshair';
      }
    }

    const plotX = pt.x - plotLeft;
    if (plotX < 0 || plotX > plotWidth || pt.y < 0 || pt.y >= this.totalHeight - timeAxisH) {
      this.clearCrosshairPosition();
      return;
    }

    const pane = this.panesList[hit.paneIndex];
    const primaryScale =
      pane?.getOrCreatePriceScale('right').options().visible
        ? pane.getOrCreatePriceScale('right')
        : pane?.getOrCreatePriceScale('left');
    const logical = this.timeScaleModel.coordinateToLogical(plotX);
    const snappedIdx = logical !== null ? Math.round(logical) : -1;
    const snappedX =
      snappedIdx >= 0 && snappedIdx < this.timeScaleModel.barCount()
        ? this.timeScaleModel.logicalToCoordinate(snappedIdx) ?? plotX
        : plotX;
    const timeSec =
      snappedIdx >= 0 && snappedIdx < this.timeScaleModel.barCount()
        ? this.timeScaleModel.getTimeAt(snappedIdx)
        : null;
    let effectiveY = hit.localY;
    let price = primaryScale ? primaryScale.coordinateToPrice(hit.localY) : null;

    // Native TradingView Crosshair Magnet (`Magnet` snaps to close, `MagnetOHLC` snaps to nearest O/H/L/C vertex)
    const chMode = this.opts.crosshair?.mode ?? CrosshairMode.Normal;
    if (
      pane &&
      primaryScale &&
      timeSec !== null &&
      (chMode === CrosshairMode.Magnet || chMode === CrosshairMode.MagnetOHLC)
    ) {
      const seriesList = pane.getSeriesModels();
      const targetSeries =
        seriesList.find((s) => s.options().visible !== false && s.store.isOhlc() && s.store.length > 0) ??
        seriesList.find((s) => s.options().visible !== false && s.kind !== 'Histogram' && s.store.length > 0);
      if (targetSeries) {
        const sIdx = targetSeries.store.indexOfTime(timeSec);
        if (sIdx >= 0) {
          const sScale = targetSeries.getPriceScaleModel();
          let snapPrice: number | null = null;
          let snapY: number | null = null;
          if (chMode === CrosshairMode.MagnetOHLC && targetSeries.store.isOhlc()) {
            const candidates = [
              targetSeries.store.opens[sIdx],
              targetSeries.store.highs[sIdx],
              targetSeries.store.lows[sIdx],
              targetSeries.store.closes[sIdx],
            ];
            let bestDist = Infinity;
            for (let ci = 0; ci < candidates.length; ci += 1) {
              const candVal = candidates[ci];
              if (!Number.isFinite(candVal)) continue;
              const cy = sScale.priceToCoordinate(candVal);
              if (cy === null) continue;
              const dist = Math.abs(cy - hit.localY);
              if (dist < bestDist) {
                bestDist = dist;
                snapPrice = candVal;
                snapY = cy;
              }
            }
          } else {
            const closeVal = targetSeries.store.closes[sIdx];
            if (Number.isFinite(closeVal)) {
              const cy = sScale.priceToCoordinate(closeVal);
              if (cy !== null) {
                snapPrice = closeVal;
                snapY = cy;
              }
            }
          }
          if (snapPrice !== null && snapY !== null) {
            price = snapPrice;
            effectiveY = snapY;
          }
        }
      }
    }

    this.crosshairState = {
      visible: true,
      x: snappedX,
      y: effectiveY,
      paneIndex: hit.paneIndex,
      timeSec,
      price,
    };
    this.requestPaint(false, true);
    this.emitMouseEvent(
      this.crosshairListeners,
      this.buildMouseEventParams(plotX, effectiveY, hit.paneIndex, logical ?? undefined, e),
    );
  }

  private handleWindowMouseMove(e: MouseEvent): void {
    if (this.dragMode === 'none') return;
    const dx = e.clientX - this.dragLastX;
    const dy = e.clientY - this.dragLastY;
    if (Math.abs(e.clientX - this.dragStartX) > 3 || Math.abs(e.clientY - this.dragStartY) > 3) {
      this.dragMoved = true;
    }
    this.dragLastX = e.clientX;
    this.dragLastY = e.clientY;

    if (this.dragMode === 'pan') {
      if (dx !== 0) {
        this.recordPanVelocitySample(dx);
        this.timeScaleModel.panByPixels(dx);
      }
      // Native 2D free vertical pan when Auto Scale is disabled and native price-axis dragging is enabled
      if (dy !== 0 && this.isAxisDragEnabled('price')) {
        const pane = this.panesList[this.dragPaneIdx];
        if (pane) {
          const rightSc = pane.getOrCreatePriceScale('right');
          const leftSc = pane.getOrCreatePriceScale('left');
          if (rightSc.options().visible && !rightSc.isAutoScale()) {
            rightSc.panByPixels(dy);
          }
          if (leftSc.options().visible && !leftSc.isAutoScale()) {
            leftSc.panByPixels(dy);
          }
        }
      }
    } else if (this.dragMode === 'timeScale') {
      if (dx !== 0) {
        const factor = Math.exp(dx * 0.006);
        this.timeScaleModel.zoomAroundCoordinate(
          factor,
          this.resolveZoomAnchorX(this.timeScaleModel.width()),
        );
      }
    } else if (this.dragMode === 'priceScale' && this.dragInitialRange) {
      const totalDy = e.clientY - this.dragStartY;
      const factor = Math.exp(totalDy * 0.005);
      const sc = this.panesList[this.dragPaneIdx]?.getOrCreatePriceScale(this.dragScaleId);
      if (sc) {
        sc.applyOptions({ autoScale: false });
        sc.scaleAroundRange(this.dragInitialRange, factor);
      }
    } else if (this.dragMode === 'paneResize') {
      const totalDy = e.clientY - this.dragStartY;
      const pane = this.panesList[this.dragPaneIdx];
      if (pane) {
        const maxH = Math.max(100, Math.round(this.totalHeight * 0.65));
        pane.setHeight(Math.max(60, Math.min(maxH, this.dragInitialHeight - totalDy)));
      }
    }
  }

  private handleWindowMouseUp(e: MouseEvent): void {
    const wasMode = this.dragMode;
    const wasMoved = this.dragMoved;
    this.dragMode = 'none';
    this.dragInitialRange = null;

    if (wasMode === 'pan' && wasMoved && this.opts.kineticScroll?.mouse === true) {
      this.maybeStartKineticPanFromSamples();
    } else {
      this.panSamples.length = 0;
    }

    if (wasMode === 'pan' && !wasMoved && this.clickListeners.size > 0) {
      const pt = this.getLocalPoint(e);
      const { plotLeft, plotWidth, timeAxisH } = this.getAxisMetrics();
      const plotX = pt.x - plotLeft;
      if (plotX >= 0 && plotX <= plotWidth && pt.y >= 0 && pt.y < this.totalHeight - timeAxisH) {
        const hit = this.findPaneAtY(pt.y);
        this.emitMouseEvent(
          this.clickListeners,
          this.buildMouseEventParams(plotX, hit.localY, hit.paneIndex, undefined, e),
        );
      }
    }
  }

  private handleMouseLeave(): void {
    this.clearCrosshairPosition();
  }

  private handleDoubleClick(e: MouseEvent): void {
    this.cancelKineticPan();
    const pt = this.getLocalPoint(e);
    const { leftW, rightW, plotLeft, plotWidth, timeAxisH } = this.getAxisMetrics();

    if (timeAxisH > 0 && pt.y >= this.totalHeight - timeAxisH) {
      if (this.isAxisDblClickResetEnabled('time')) {
        this.timeScaleModel.resetDefaultRightEdge();
        for (const p of this.panesList) {
          p.getOrCreatePriceScale('right').setAutoScale(true);
          p.getOrCreatePriceScale('left').setAutoScale(true);
        }
        this.recomputeAutoScales();
        this.requestPaint(true, true, true);
      }
      return;
    }

    if ((rightW > 0 && pt.x >= plotLeft + plotWidth) || (leftW > 0 && pt.x < plotLeft)) {
      if (this.isAxisDblClickResetEnabled('price')) {
        const hit = this.findPaneAtY(pt.y);
        const targetPane = this.panesList[hit.paneIndex];
        targetPane?.getOrCreatePriceScale('right').setAutoScale(true);
        targetPane?.getOrCreatePriceScale('left').setAutoScale(true);
        this.recomputeAutoScales();
        this.requestPaint(true, true, true);
      }
    }
  }

  private resolveZoomAnchorX(cursorPlotX: number): number {
    const plotWidth = this.timeScaleModel.width();
    const barCount = this.timeScaleModel.barCount();
    if (plotWidth <= 0 || barCount <= 0) {
      return Math.max(0, Math.min(plotWidth, cursorPlotX));
    }
    const lastCoord = this.timeScaleModel.logicalToCoordinate(barCount - 1);
    const firstCoord = this.timeScaleModel.logicalToCoordinate(0);
    const edgeGracePx = Math.max(this.timeScaleModel.options().barSpacing * 2, 18);
    if (lastCoord !== null && lastCoord >= -edgeGracePx && lastCoord <= plotWidth + edgeGracePx) {
      return Math.max(0, Math.min(plotWidth, lastCoord));
    }
    if (lastCoord !== null && lastCoord < -edgeGracePx) {
      return 0;
    }
    const minDataX = firstCoord !== null ? Math.max(0, Math.min(plotWidth, firstCoord)) : 0;
    return Math.max(minDataX, Math.min(plotWidth, cursorPlotX));
  }

  private handleWheel(e: WheelEvent): void {
    const allowScale = this.isMouseWheelScaleEnabled();
    const allowScroll = this.isMouseWheelScrollEnabled();
    if (!allowScale && !allowScroll) return;

    e.preventDefault();
    this.cancelKineticPan();
    const pt = this.getLocalPoint(e);
    const { plotLeft } = this.getAxisMetrics();
    const plotX = pt.x - plotLeft;

    if (allowScale && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      const modeScale = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 120 : 1;
      const dy = e.deltaY * modeScale;
      const factor =
        e.deltaMode === 0 && Math.abs(dy) < 60
          ? Math.exp(-dy * 0.0022)
          : dy < 0
            ? Math.pow(1.12, Math.min(2.5, Math.abs(dy) / 100))
            : 1 / Math.pow(1.12, Math.min(2.5, Math.abs(dy) / 100));
      this.timeScaleModel.zoomAroundCoordinate(factor, this.resolveZoomAnchorX(plotX));
    } else if (allowScroll && e.deltaX !== 0) {
      this.timeScaleModel.panByPixels(-e.deltaX);
    }
  }

  private activeTouchId: number | null = null;

  private isHorzTouchDragEnabled(): boolean {
    if (typeof this.opts.handleScroll === 'boolean') {
      return this.opts.handleScroll;
    }
    if (this.opts.handleScroll && typeof this.opts.handleScroll === 'object') {
      if (this.opts.handleScroll.horzTouchDrag === false) return false;
      if (this.opts.handleScroll.pressedMouseMove === false && this.opts.handleScroll.horzTouchDrag === undefined) {
        return false;
      }
    }
    return true;
  }

  private handleTouchStart(e: TouchEvent): void {
    if (e.defaultPrevented) {
      return;
    }
    this.cancelKineticPan();
    if (e.touches.length >= 2) {
      this.dragMode = 'none';
      this.activeTouchId = null;
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        this.activePinchDist = Math.hypot(dx, dy);
      }
    } else if (e.touches.length === 1) {
      if (!this.isHorzTouchDragEnabled()) {
        this.dragMode = 'none';
        this.activeTouchId = null;
        return;
      }
      this.dragMode = 'pan';
      this.dragMoved = false;
      this.activeTouchId = e.touches[0].identifier;
      this.dragLastX = e.touches[0].clientX;
      this.dragLastY = e.touches[0].clientY;
      const rect = this.rootEl.getBoundingClientRect();
      this.dragPaneIdx = this.findPaneAtY(e.touches[0].clientY - rect.top).paneIndex;
    }
  }

  private handleTouchMove(e: TouchEvent): void {
    if (e.defaultPrevented) {
      return;
    }
    const allowPinch =
      typeof this.opts.handleScale === 'boolean'
        ? this.opts.handleScale
        : this.opts.handleScale?.pinch !== false;
    if (e.touches.length === 2 && allowPinch && this.activePinchDist > 0) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const nextDist = Math.hypot(dx, dy);
      if (nextDist > 5) {
        const factor = nextDist / this.activePinchDist;
        this.activePinchDist = nextDist;
        const midX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
        const rect = this.rootEl.getBoundingClientRect();
        const { plotLeft } = this.getAxisMetrics();
        this.timeScaleModel.zoomAroundCoordinate(
          factor,
          this.resolveZoomAnchorX(midX - rect.left - plotLeft),
        );
      }
    } else if (e.touches.length === 1 && this.dragMode === 'pan' && this.isHorzTouchDragEnabled()) {
      let touch = e.touches[0];
      if (this.activeTouchId !== null) {
        for (let i = 0; i < e.touches.length; i += 1) {
          if (e.touches[i].identifier === this.activeTouchId) {
            touch = e.touches[i];
            break;
          }
        }
        if (touch.identifier !== this.activeTouchId) return;
      }
      const dx = touch.clientX - this.dragLastX;
      const dy = touch.clientY - this.dragLastY;
      this.dragLastX = touch.clientX;
      this.dragLastY = touch.clientY;
      if (dx !== 0) {
        this.dragMoved = true;
        this.recordPanVelocitySample(dx);
        this.timeScaleModel.panByPixels(dx);
      }
      const allowVertTouch =
        typeof this.opts.handleScroll === 'boolean'
          ? this.opts.handleScroll
          : this.opts.handleScroll?.vertTouchDrag !== false;
      if (dy !== 0 && allowVertTouch && this.isAxisDragEnabled('price')) {
        const pane = this.panesList[this.dragPaneIdx];
        if (pane) {
          const rightSc = pane.getOrCreatePriceScale('right');
          const leftSc = pane.getOrCreatePriceScale('left');
          if (rightSc.options().visible && !rightSc.isAutoScale()) {
            this.dragMoved = true;
            rightSc.panByPixels(dy);
          }
          if (leftSc.options().visible && !leftSc.isAutoScale()) {
            this.dragMoved = true;
            leftSc.panByPixels(dy);
          }
        }
      }
    }
  }
}

export function createChart(container: HTMLElement, options?: Partial<ChartOptions>): IChartApi {
  return new InsiderviewChart(container, options);
}
