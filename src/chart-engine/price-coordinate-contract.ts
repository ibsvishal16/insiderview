import type { PriceScaleModeId } from '../types/market';

export const SUPPORTED_PRICE_SCALE_MODES: ReadonlySet<PriceScaleModeId> = new Set([
  'regular',
  'percentage',
  'logarithmic',
  'indexed100',
]);

/**
 * Immutable snapshot describing the active chart's price-scale coordinate frame.
 * Shared across the main chart, Footprint overlay, Order Book, and future HTML5 Canvas heatmap.
 */
export interface PriceCoordinateSnapshot {
  instrumentId: string;
  /** Monotonically incremented when transform parameters or viewport origin change. */
  revision: number;
  /** Viewport Y CSS px (`getBoundingClientRect().top`) of chart-content Y = 0. */
  contentTopViewportPx: number;
  /** Height of the aligned chart-content plot pane in CSS px. */
  contentHeightPx: number;
  /** Window device pixel ratio for crisp Canvas / HiDPI consumers (Heatmap, Footprint). */
  devicePixelRatio: number;
  /** Active Lightweight Charts scale mode. */
  scaleMode: PriceScaleModeId;
  /** Raw market minimum & maximum prices spanning `[0 .. contentHeightPx]`. */
  minPrice: number;
  maxPrice: number;
  /** True when Lightweight Charts Y axis is inverted (low prices at top, high at bottom). */
  inverted: boolean;
  /** True when chart vertical autoScale is active. */
  autoScale: boolean;
  /** True when coordinate conversion is backed cleanly without unsupported distortion. */
  supported: boolean;
  /** Non-null explanation if a chart scale mode cannot be mapped accurately. */
  unsupportedReason: string | null;
}

/** Live coordinate transform delegate provided by `CandlestickChartController`. */
export interface PriceCoordinateTransformSource {
  getSnapshot: (contentTopViewportPx?: number) => PriceCoordinateSnapshot | null;
  priceToCoordinate: (price: number) => number | null;
  coordinateToPrice: (chartY: number) => number | null;
}

/**
 * Unified runtime contract mapping raw market price <-> chart-content Y / viewport Y / target container Y.
 * Always delegates to the chart engine's native `priceToCoordinate` / `coordinateToPrice` when mounted
 * so Regular, Logarithmic, Percentage, IndexedTo100, Inverted, zoom/stretch, and drag stay 1:1 aligned.
 */
export interface SharedPriceCoordinateMapper {
  readonly snapshot: PriceCoordinateSnapshot;
  /** Market price P -> chart-content local Y CSS px (`0` at plot top, `contentHeightPx` at bottom). */
  priceToChartY: (price: number) => number | null;
  /** Chart-content local Y CSS px -> raw market price P. */
  chartYToPrice: (chartY: number) => number | null;
  /** Market price P -> browser/Electron viewport CSS Y (`clientY`). */
  priceToViewportY: (price: number) => number | null;
  /** Browser/Electron viewport CSS Y (`clientY`) -> raw market price P. */
  viewportYToPrice: (viewportY: number) => number | null;
  /** Market price P -> local Y inside any vertically offset DOM/Canvas container (`target.getBoundingClientRect().top`). */
  priceToContainerY: (price: number, targetTopViewportPx: number) => number | null;
  /** Local Y inside a target container -> raw market price P. */
  containerYToPrice: (containerY: number, targetTopViewportPx: number) => number | null;
  /**
   * Computes exact `{ top, bottom, height }` in target container coordinates for a `[lowPrice, highPrice]` band.
   * Shared contract entry point for Footprint cells and the future Order Book Heatmap renderer.
   */
  priceBandToContainerRect: (
    lowPrice: number,
    highPrice: number,
    targetTopViewportPx: number,
  ) => { top: number; bottom: number; height: number } | null;
}

const sourceRegistry = new Map<string, PriceCoordinateTransformSource>();

function normalizeKey(instrumentId: string): string {
  return instrumentId.trim().toUpperCase();
}

/** Registers the active chart's live price-coordinate transform source for shared consumers. */
export function registerSharedPriceCoordinateSource(
  instrumentId: string,
  source: PriceCoordinateTransformSource,
): () => void {
  const key = normalizeKey(instrumentId);
  if (!key) return () => {};
  sourceRegistry.set(key, source);
  return () => {
    if (sourceRegistry.get(key) === source) {
      sourceRegistry.delete(key);
    }
  };
}

/** Returns the live registered coordinate source for an instrument if mounted. */
export function getSharedPriceCoordinateSource(
  instrumentId: string | null | undefined,
): PriceCoordinateTransformSource | null {
  if (!instrumentId) return null;
  return sourceRegistry.get(normalizeKey(instrumentId)) ?? null;
}

/**
 * Fallback mathematical price<->Y conversion used ONLY when no live DOM `CandlestickChartController`
 * source is mounted (e.g., isolated store unit tests). Supports `regular` and `logarithmic`.
 */
function fallbackPriceToChartY(snapshot: PriceCoordinateSnapshot, price: number): number | null {
  if (!Number.isFinite(price) || !(snapshot.contentHeightPx > 0)) return null;
  const { minPrice, maxPrice, contentHeightPx, inverted, scaleMode } = snapshot;
  if (!(maxPrice > minPrice)) return null;

  let normFromBottom: number;
  if (scaleMode === 'logarithmic') {
    if (price <= 0 || minPrice <= 0 || maxPrice <= 0) return null;
    const logMin = Math.log(minPrice);
    const logMax = Math.log(maxPrice);
    if (!(logMax > logMin)) return null;
    normFromBottom = (Math.log(price) - logMin) / (logMax - logMin);
  } else if (scaleMode === 'regular') {
    normFromBottom = (price - minPrice) / (maxPrice - minPrice);
  } else {
    return null;
  }

  const fromTop = inverted ? normFromBottom : 1 - normFromBottom;
  const y = fromTop * contentHeightPx;
  return Number.isFinite(y) ? y : null;
}

function fallbackChartYToPrice(snapshot: PriceCoordinateSnapshot, chartY: number): number | null {
  if (!Number.isFinite(chartY) || !(snapshot.contentHeightPx > 0)) return null;
  const { minPrice, maxPrice, contentHeightPx, inverted, scaleMode } = snapshot;
  if (!(maxPrice > minPrice)) return null;

  const fromTop = chartY / contentHeightPx;
  const normFromBottom = inverted ? fromTop : 1 - fromTop;
  if (scaleMode === 'logarithmic') {
    if (minPrice <= 0 || maxPrice <= 0) return null;
    const logMin = Math.log(minPrice);
    const logMax = Math.log(maxPrice);
    const price = Math.exp(logMin + normFromBottom * (logMax - logMin));
    return Number.isFinite(price) ? price : null;
  }
  if (scaleMode === 'regular') {
    const price = minPrice + normFromBottom * (maxPrice - minPrice);
    return Number.isFinite(price) ? price : null;
  }
  return null;
}

/** Builds a `SharedPriceCoordinateMapper` backed by Lightweight Charts (`source`) or snapshot fallback. */
export function createSharedPriceCoordinateMapper(
  snapshot: PriceCoordinateSnapshot,
  liveSource?: PriceCoordinateTransformSource | null,
): SharedPriceCoordinateMapper {
  const source = liveSource ?? getSharedPriceCoordinateSource(snapshot.instrumentId);

  const priceToChartY = (price: number): number | null => {
    if (!snapshot.supported || !Number.isFinite(price)) return null;
    if (snapshot.scaleMode === 'logarithmic' && price <= 0) return null;
    if (source) {
      const y = source.priceToCoordinate(price);
      if (y !== null && Number.isFinite(y)) {
        return y;
      }
      if (snapshot.scaleMode === 'percentage' || snapshot.scaleMode === 'indexed100') {
        return null;
      }
    }
    return fallbackPriceToChartY(snapshot, price);
  };

  const chartYToPrice = (chartY: number): number | null => {
    if (!snapshot.supported || !Number.isFinite(chartY)) return null;
    if (source) {
      const price = source.coordinateToPrice(chartY);
      if (price !== null && Number.isFinite(price)) {
        return price;
      }
      if (snapshot.scaleMode === 'percentage' || snapshot.scaleMode === 'indexed100') {
        return null;
      }
    }
    return fallbackChartYToPrice(snapshot, chartY);
  };

  const priceToViewportY = (price: number): number | null => {
    const chartY = priceToChartY(price);
    return chartY !== null ? snapshot.contentTopViewportPx + chartY : null;
  };

  const viewportYToPrice = (viewportY: number): number | null => {
    if (!Number.isFinite(viewportY)) return null;
    return chartYToPrice(viewportY - snapshot.contentTopViewportPx);
  };

  const priceToContainerY = (price: number, targetTopViewportPx: number): number | null => {
    const viewportY = priceToViewportY(price);
    return viewportY !== null && Number.isFinite(targetTopViewportPx)
      ? viewportY - targetTopViewportPx
      : null;
  };

  const containerYToPrice = (containerY: number, targetTopViewportPx: number): number | null => {
    if (!Number.isFinite(containerY) || !Number.isFinite(targetTopViewportPx)) return null;
    return viewportYToPrice(targetTopViewportPx + containerY);
  };

  const priceBandToContainerRect = (
    lowPrice: number,
    highPrice: number,
    targetTopViewportPx: number,
  ): { top: number; bottom: number; height: number } | null => {
    const yA = priceToContainerY(lowPrice, targetTopViewportPx);
    const yB = priceToContainerY(highPrice, targetTopViewportPx);
    if (yA === null || yB === null) return null;
    const top = Math.min(yA, yB);
    const bottom = Math.max(yA, yB);
    return { top, bottom, height: bottom - top };
  };

  return {
    snapshot,
    priceToChartY,
    chartYToPrice,
    priceToViewportY,
    viewportYToPrice,
    priceToContainerY,
    containerYToPrice,
    priceBandToContainerRect,
  };
}

/** Returns true if two `PriceCoordinateSnapshot` objects represent essentially the same geometry. */
export function snapshotsNearlyEqual(
  a: PriceCoordinateSnapshot | null,
  b: PriceCoordinateSnapshot | null,
): boolean {
  if (!a || !b) return a === b;
  const priceSpan = Math.max(1e-9, Math.abs(b.maxPrice - b.minPrice));
  const priceEps = priceSpan * 1e-6;
  return (
    a.instrumentId === b.instrumentId &&
    a.scaleMode === b.scaleMode &&
    a.inverted === b.inverted &&
    a.autoScale === b.autoScale &&
    a.supported === b.supported &&
    a.unsupportedReason === b.unsupportedReason &&
    Math.abs(a.contentTopViewportPx - b.contentTopViewportPx) <= 0.25 &&
    Math.abs(a.contentHeightPx - b.contentHeightPx) <= 0.25 &&
    Math.abs(a.devicePixelRatio - b.devicePixelRatio) <= 0.01 &&
    Math.abs(a.minPrice - b.minPrice) <= priceEps &&
    Math.abs(a.maxPrice - b.maxPrice) <= priceEps
  );
}

export interface AlignedPriceRow<T extends { price: number }> {
  level: T;
  chartY: number;
  viewportY: number;
  localY: number;
}

export interface CoordinateAlignedLadderPlan<T extends { price: number }> {
  placedAsks: AlignedPriceRow<T>[];
  placedBids: AlignedPriceRow<T>[];
  allAsksInWindow: AlignedPriceRow<T>[];
  allBidsInWindow: AlignedPriceRow<T>[];
  inWindowAskCount: number;
  inWindowBidCount: number;
  midLineLocalY: number | null;
  midLineViewportY: number | null;
  minVisiblePrice: number | null;
  maxVisiblePrice: number | null;
  /** True outer screen bounds (`[minLocalY, maxLocalY]`) actually covered by genuine exchange levels. */
  availableSpanLocalY: { topY: number; bottomY: number } | null;
}

/**
 * Maps real Bid & Ask levels into exact container Y coordinates derived from the chart's price scale.
 * Never shifts a row off its true `localY(P)` and prunes overlapping compressed levels cleanly
 * prioritizing levels closest to the spread (`asks[0], bids[0], asks[1], bids[1], ...`).
 */
export function planCoordinateAlignedLevels<T extends { price: number }>(params: {
  asksAscending: readonly T[];
  bidsDescending: readonly T[];
  midpoint: number | null;
  mapper: SharedPriceCoordinateMapper;
  containerTopViewportPx: number;
  containerHeightPx: number;
  rowHeightPx?: number;
}): CoordinateAlignedLadderPlan<T> {
  const {
    asksAscending,
    bidsDescending,
    midpoint,
    mapper,
    containerTopViewportPx,
    containerHeightPx,
    rowHeightPx = 16,
  } = params;

  const pTop = mapper.containerYToPrice(0, containerTopViewportPx);
  const pBot = mapper.containerYToPrice(containerHeightPx, containerTopViewportPx);
  const minVisiblePrice =
    pTop !== null && pBot !== null ? Math.min(pTop, pBot) : mapper.snapshot.minPrice;
  const maxVisiblePrice =
    pTop !== null && pBot !== null ? Math.max(pTop, pBot) : mapper.snapshot.maxPrice;

  const halfRow = rowHeightPx * 0.5;
  const minVisibleLocalY = halfRow;
  const maxVisibleLocalY = Math.max(halfRow, containerHeightPx - halfRow);

  type Tagged = AlignedPriceRow<T> & { side: 'ask' | 'bid' };

  const collectSide = (levels: readonly T[], side: 'ask' | 'bid'): {
    placeable: Tagged[];
    allVisible: AlignedPriceRow<T>[];
  } => {
    const placeable: Tagged[] = [];
    const allVisible: AlignedPriceRow<T>[] = [];
    for (const lv of levels) {
      const chartY = mapper.priceToChartY(lv.price);
      const viewportY = mapper.priceToViewportY(lv.price);
      const localY = mapper.priceToContainerY(lv.price, containerTopViewportPx);
      if (chartY === null || viewportY === null || localY === null) continue;
      if (localY >= 0 && localY <= containerHeightPx) {
        allVisible.push({ level: lv, chartY, viewportY, localY });
      }
      if (localY >= minVisibleLocalY && localY <= maxVisibleLocalY) {
        placeable.push({ side, level: lv, chartY, viewportY, localY });
      }
    }
    return { placeable, allVisible };
  };

  const askCollected = collectSide(asksAscending, 'ask');
  const bidCollected = collectSide(bidsDescending, 'bid');

  // Interleave best-to-outer so bestAsk & bestBid and levels closest to spread get non-overlapping priority
  const interleaved: Tagged[] = [];
  const maxLen = Math.max(askCollected.placeable.length, bidCollected.placeable.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i < askCollected.placeable.length) interleaved.push(askCollected.placeable[i]);
    if (i < bidCollected.placeable.length) interleaved.push(bidCollected.placeable[i]);
  }

  const placedCenters: number[] = [];
  const placedAsks: AlignedPriceRow<T>[] = [];
  const placedBids: AlignedPriceRow<T>[] = [];

  for (const candidate of interleaved) {
    const collides = placedCenters.some(
      (existingY) => Math.abs(existingY - candidate.localY) < rowHeightPx,
    );
    if (collides) continue;
    placedCenters.push(candidate.localY);
    const entry: AlignedPriceRow<T> = {
      level: candidate.level,
      chartY: candidate.chartY,
      viewportY: candidate.viewportY,
      localY: candidate.localY,
    };
    if (candidate.side === 'ask') {
      placedAsks.push(entry);
    } else {
      placedBids.push(entry);
    }
  }

  placedAsks.sort((a, b) => a.localY - b.localY);
  placedBids.sort((a, b) => a.localY - b.localY);

  const allLocalYs = [
    ...askCollected.allVisible.map((r) => r.localY),
    ...bidCollected.allVisible.map((r) => r.localY),
  ];
  const availableSpanLocalY =
    allLocalYs.length > 0
      ? { topY: Math.min(...allLocalYs), bottomY: Math.max(...allLocalYs) }
      : null;

  let midLineLocalY: number | null = null;
  let midLineViewportY: number | null = null;
  if (midpoint !== null && Number.isFinite(midpoint)) {
    const rawMidLocal = mapper.priceToContainerY(midpoint, containerTopViewportPx);
    const rawMidViewport = mapper.priceToViewportY(midpoint);
    if (
      rawMidLocal !== null &&
      rawMidViewport !== null &&
      rawMidLocal >= 0 &&
      rawMidLocal <= containerHeightPx
    ) {
      midLineLocalY = rawMidLocal;
      midLineViewportY = rawMidViewport;
    }
  }

  return {
    placedAsks,
    placedBids,
    allAsksInWindow: askCollected.allVisible,
    allBidsInWindow: bidCollected.allVisible,
    inWindowAskCount: askCollected.allVisible.length,
    inWindowBidCount: bidCollected.allVisible.length,
    midLineLocalY,
    midLineViewportY,
    minVisiblePrice,
    maxVisiblePrice,
    availableSpanLocalY,
  };
}

/** Shared canvas level bar input usable by both OrderBookPanel depth profile and future Heatmap renderer. */
export interface CanvasDepthBarInput {
  localY: number;
  quantity: number;
  side: 'ask' | 'bid';
}

/**
 * Draws genuine exchange quantity bars at exact chart-mapped `localY` coordinates on an HTML5 `<canvas>`,
 * scaled cleanly by `devicePixelRatio` with zero fabricated stretching.
 */
export function drawAlignedDepthBarsToCanvas(params: {
  canvas: HTMLCanvasElement;
  widthCssPx: number;
  heightCssPx: number;
  devicePixelRatio: number;
  bars: readonly CanvasDepthBarInput[];
  maxQuantity: number;
  maxBarWidthRatio?: number;
}): void {
  const {
    canvas,
    widthCssPx,
    heightCssPx,
    devicePixelRatio,
    bars,
    maxQuantity,
    maxBarWidthRatio = 0.72,
  } = params;
  if (widthCssPx <= 0 || heightCssPx <= 0) return;

  const dpr = Math.max(1, Number.isFinite(devicePixelRatio) ? devicePixelRatio : 1);
  const pixelW = Math.max(1, Math.round(widthCssPx * dpr));
  const pixelH = Math.max(1, Math.round(heightCssPx * dpr));
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, widthCssPx, heightCssPx);

  if (!bars.length || !(maxQuantity > 0)) return;
  const maxBarW = widthCssPx * maxBarWidthRatio;

  for (const bar of bars) {
    if (!(bar.quantity > 0) || !Number.isFinite(bar.localY)) continue;
    const ratio = Math.max(0.02, Math.min(1, bar.quantity / maxQuantity));
    const w = ratio * maxBarW;
    const y = Math.max(0, Math.min(heightCssPx - 1.5, bar.localY - 0.75));
    ctx.fillStyle =
      bar.side === 'ask' ? 'rgba(242, 54, 69, 0.36)' : 'rgba(8, 153, 129, 0.36)';
    ctx.fillRect(widthCssPx - w, y, w, 1.5);
  }
}
