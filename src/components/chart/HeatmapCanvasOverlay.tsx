import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { Settings, X, RotateCcw } from 'lucide-react';
import type { CandlestickChartController } from '../../chart-engine/CandlestickChartController';
import { backendClient } from '../../services/backend-client';
import type {
  AppThemeId,
  HeatmapDisplaySettings,
  HeatmapViewResponse,
  Instrument,
} from '../../types/market';

export interface HeatmapCanvasHandle {
  setSnapshots: (response: HeatmapViewResponse) => void;
  requestDraw: () => void;
  openControls: () => void;
  clear: () => void;
}

interface HeatmapCanvasOverlayProps {
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: { left: number; top: number; width: number; height: number };
  active: boolean;
  instrument: Instrument | null;
  selectedSymbol: string;
  settings: HeatmapDisplaySettings;
  appTheme: AppThemeId;
  onUpdateSettings: (partial: Partial<HeatmapDisplaySettings>) => void;
  onResetSettings: () => void;
  onToggleOff: () => void;
  isReplayActive?: boolean;
  replayMaxTimestampMs?: number | null;
  svgTick?: number;
  showHudPill?: boolean;
}

/** Theme-aware high-contrast color palette interpolator for L2 liquidity intensity */
function getHeatmapRgb(
  ratio: number,
  scheme: HeatmapDisplaySettings['colorScheme'],
  isLightTheme = false,
  side: 'bid' | 'ask' = 'bid',
): [number, number, number] {
  const t = Math.max(0, Math.min(1, ratio));
  if (scheme === 'bid-ask') {
    if (side === 'bid') {
      // Support (Buyers): Teal/Cyan -> Emerald -> Vivid Green
      if (isLightTheme) {
        if (t < 0.65) {
          const k = t / 0.65;
          return [Math.round(14 - 8 * k), Math.round(165 - 15 * k), Math.round(210 - 105 * k)];
        }
        const k = (t - 0.65) / 0.35;
        return [Math.round(6 - 2 * k), Math.round(150 - 30 * k), Math.round(105 - 18 * k)];
      }
      if (t < 0.65) {
        const k = t / 0.65;
        return [Math.round(14 + 2 * k), Math.round(165 + 20 * k), Math.round(233 - 104 * k)];
      }
      const k = (t - 0.65) / 0.35;
      return [Math.round(16 + 36 * k), Math.round(185 + 35 * k), Math.round(129 + 24 * k)];
    }
    // Resistance (Sellers): Warm Amber/Orange -> Vivid Crimson Red
    if (isLightTheme) {
      if (t < 0.65) {
        const k = t / 0.65;
        return [Math.round(245 - 6 * k), Math.round(158 - 90 * k), Math.round(11 + 57 * k)];
      }
      const k = (t - 0.65) / 0.35;
      return [Math.round(239 - 19 * k), Math.round(68 - 30 * k), Math.round(68 - 30 * k)];
    }
    if (t < 0.65) {
      const k = t / 0.65;
      return [Math.round(245 + 5 * k), Math.round(158 - 78 * k), Math.round(11 + 60 * k)];
    }
    const k = (t - 0.65) / 0.35;
    return [255, Math.round(80 - 25 * k), Math.round(71 + 20 * k)];
  }
  if (scheme === 'viridis') {
    const r = Math.round(255 * (0.26 + 0.74 * t * t));
    const g = Math.round(255 * (0.04 + 0.90 * t));
    const b = Math.round(255 * (0.35 + 0.60 * (1 - t)));
    return [r, g, b];
  }
  if (scheme === 'inferno') {
    const r = Math.round(255 * Math.min(1, 0.15 + t * 1.35));
    const g = Math.round(255 * Math.max(0, t * 1.15 - 0.18));
    const b = Math.round(255 * (t < 0.45 ? 0.25 + t * 0.9 : 0.45 * (1 - t)));
    return [r, g, b];
  }
  if (scheme === 'classic') {
    if (t < 0.3) {
      const k = t / 0.3;
      return [0, Math.round(110 + 120 * k), Math.round(215 - 35 * k)];
    }
    if (t < 0.65) {
      const k = (t - 0.3) / 0.35;
      return [Math.round(240 * k), Math.round(230 - 30 * k), Math.round(180 * (1 - k))];
    }
    const k = (t - 0.65) / 0.35;
    return [Math.round(240 - 20 * k), Math.round(200 - 165 * k), Math.round(25 * k)];
  }
  if (isLightTheme) {
    // High-contrast light-canvas palette: ocean blue -> teal -> amber -> vivid crimson
    if (t < 0.3) {
      const k = t / 0.3;
      return [Math.round(14 + 2 * k), Math.round(125 + 60 * k), Math.round(215 - 35 * k)];
    }
    if (t < 0.6) {
      const k = (t - 0.3) / 0.3;
      return [Math.round(16 + 225 * k), Math.round(185 - 20 * k), Math.round(180 - 155 * k)];
    }
    const k = (t - 0.6) / 0.4;
    return [Math.round(241 - 21 * k), Math.round(165 - 127 * k), Math.round(25 + 15 * k)];
  }
  // Dark-canvas Bookmap Turbo: deep cyan -> bright gold -> fiery orange -> hot crimson-white
  if (t < 0.28) {
    const k = t / 0.28;
    return [Math.round(14 + 20 * k), Math.round(90 + 125 * k), Math.round(220 + 25 * k)];
  }
  if (t < 0.58) {
    const k = (t - 0.28) / 0.3;
    return [Math.round(34 + 216 * k), Math.round(215 - 15 * k), Math.round(245 - 210 * k)];
  }
  if (t < 0.85) {
    const k = (t - 0.58) / 0.27;
    return [Math.round(250 - 6 * k), Math.round(200 - 135 * k), Math.round(35 + 15 * k)];
  }
  const k = (t - 0.85) / 0.15;
  return [255, Math.round(65 + 175 * k), Math.round(50 + 175 * k)];
}

function formatCompactDepthQty(qty: number): string {
  if (!Number.isFinite(qty) || qty <= 0) return '0';
  if (qty >= 1_000_000) return `${(qty / 1_000_000).toFixed(1)}M`;
  if (qty >= 1_000) return `${(qty / 1_000).toFixed(1)}K`;
  if (qty >= 100) return Math.round(qty).toString();
  if (qty >= 10) return qty.toFixed(1);
  return qty.toFixed(2);
}

function formatWallPrice(price: number, decimals: number): string {
  if (!Number.isFinite(price) || price <= 0) return '0';
  const clampedDec = Math.max(0, Math.min(6, decimals));
  if (Math.abs(price) >= 1000) {
    return price.toLocaleString('en-US', {
      minimumFractionDigits: Math.min(2, clampedDec),
      maximumFractionDigits: Math.min(2, clampedDec),
    });
  }
  return price.toFixed(clampedDec);
}

function formatCompactNotional(notional: number, currencyPrefix: string): string {
  if (!Number.isFinite(notional) || notional <= 0) return '';
  if (notional >= 1_000_000_000) return `${currencyPrefix}${(notional / 1_000_000_000).toFixed(2)}B`;
  if (notional >= 1_000_000) return `${currencyPrefix}${(notional / 1_000_000).toFixed(2)}M`;
  if (notional >= 1_000) return `${currencyPrefix}${(notional / 1_000).toFixed(0)}K`;
  return `${currencyPrefix}${Math.round(notional)}`;
}

function formatWallDistancePct(wallPrice: number, refPrice: number | null): string {
  if (!refPrice || !Number.isFinite(refPrice) || refPrice <= 0 || !Number.isFinite(wallPrice)) return '';
  const pct = ((wallPrice - refPrice) / refPrice) * 100;
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

function resolveEffectivePriceStep(configuredStep: number | undefined, refPrice: number | null, tickSize: number): number {
  const safeTick = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
  if (typeof configuredStep === 'number' && Number.isFinite(configuredStep)) {
    if (configuredStep < 0) return safeTick; // Native raw tick mode
    if (configuredStep > 0) return configuredStep;
  }
  // Auto zoom-invariant bucket step based strictly on instrument price scale (never viewport pixel height!)
  const p = refPrice && Number.isFinite(refPrice) && refPrice > 0 ? refPrice : 0;
  if (p >= 10_000) return Math.max(safeTick, 1);
  if (p >= 1_000) return Math.max(safeTick, 0.5);
  if (p >= 100) return Math.max(safeTick, 0.1);
  return safeTick;
}

function snapPriceToBucket(price: number, step: number, side: 'bid' | 'ask'): number {
  if (!Number.isFinite(step) || step <= 0) return price;
  const ratio = price / step;
  const idx = side === 'bid' ? Math.floor(ratio + 1e-9) : Math.ceil(ratio - 1e-9);
  const snapped = idx * step;
  const positive = snapped > 0 ? snapped : step;
  return Math.round(positive * 1e8) / 1e8;
}

function formatWallAgeShort(ageSec: number): string {
  if (ageSec >= 3600) return `${Math.floor(ageSec / 3600)}h`;
  if (ageSec >= 60) return `${Math.floor(ageSec / 60)}m`;
  return `${Math.max(0, Math.round(ageSec))}s`;
}

function computePercentileScale(values: number[], quantile = 0.95): number {
  if (values.length === 0) return 1.0;
  const sorted = [...values].sort((a, b) => a - b);
  const maxVal = sorted[sorted.length - 1];
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * quantile)));
  const pVal = sorted[idx];
  return Math.max(pVal * 1.15, maxVal * 0.55, 1e-8);
}

export const HeatmapCanvasOverlay = forwardRef<HeatmapCanvasHandle, HeatmapCanvasOverlayProps>(
  function HeatmapCanvasOverlay(
    {
      controllerRef,
      plotBounds,
      active,
      instrument,
      selectedSymbol,
      settings,
      appTheme,
      onUpdateSettings,
      onResetSettings,
      onToggleOff,
      isReplayActive,
      replayMaxTimestampMs,
      svgTick,
      showHudPill = true,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [heatmapData, setHeatmapData] = useState<HeatmapViewResponse | null>(null);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [showHud, setShowHud] = useState<boolean>(false);
    const [activeDepthStats, setActiveDepthStats] = useState<{ bids: number; asks: number; timestampMs: number } | null>(null);
    const isFetchingRef = useRef<boolean>(false);
    const hasInitialDataRef = useRef<boolean>(false);
    const lastWsUpdateMsRef = useRef<number>(0);
    const pendingWsColRef = useRef<any>(null);
    const wsFlushTimerRef = useRef<number | null>(null);
    const histBucketWeakCacheRef = useRef<
      WeakMap<
        object,
        {
          step: number;
          minQty: number;
          bid?: Map<number, number>;
          ask?: Map<number, number>;
        }
      >
    >(new WeakMap());

    const isFyersIndex =
      instrument?.dataProvider === 'FYERS' &&
      (instrument?.productType === 'INDEX' || selectedSymbol.endsWith('-INDEX'));
    const isSupported =
      !isFyersIndex &&
      (instrument?.dataProvider === 'COINDCX' ||
        instrument?.dataProvider === 'BINANCE' ||
        instrument?.dataProvider === 'FYERS' ||
        (!instrument && (selectedSymbol.includes('BTC') || selectedSymbol.includes('ETH'))));

    // 1. Fetch heatmap history from backend
    const loadHeatmapHistory = useCallback(async () => {
      if (!active) return;
      if (!isSupported) {
        setHeatmapData({
          instrumentId: instrument?.id || selectedSymbol,
          symbol: selectedSymbol,
          provider: instrument?.dataProvider || 'UNKNOWN',
          productType: instrument?.productType || 'SPOT',
          available: false,
          reason: `${instrument?.dataProvider || 'Current provider'} is a quote-only feed without L2 order book depth.`,
          priceStep: 0,
          maxObservedQty: 0,
          captureRange: { earliestMs: null, latestMs: null, snapshotCount: 0 },
          gaps: [],
          columns: [],
          methodologyNote: 'Heatmap unavailable for quote-only feeds.',
        });
        return;
      }

      if (isFetchingRef.current) return;
      isFetchingRef.current = true;
      if (!hasInitialDataRef.current) {
        setIsLoading(true);
      }

      try {
        const res = await backendClient.fetchHeatmapSnapshots({
          instrumentId: instrument?.id,
          symbol: selectedSymbol,
          limit: 600,
        });

        const ctrl = controllerRef.current;
        const validCandles = ctrl?.getValidCandles?.() || [];

        // Check if returned snapshots overlap the chart's actual candles
        let hasUsableColumns = false;
        let latestResValidTs = 0;
        if (res && res.columns && res.columns.length > 0) {
          for (let k = res.columns.length - 1; k >= 0; k--) {
            if (!res.columns[k].hasMissingData) {
              latestResValidTs = res.columns[k].timestampMs;
              break;
            }
          }
          if (validCandles.length > 0) {
            const firstCandleMs = validCandles[0].openTimeMs;
            const lastCandleMs = validCandles[validCandles.length - 1].openTimeMs;
            hasUsableColumns = res.columns.some(
              (c) => c.timestampMs >= firstCandleMs - 7200000 && c.timestampMs <= lastCandleMs + 7200000,
            );
          } else {
            hasUsableColumns = true;
          }
        }

        // If latest valid heatmap snapshot lags >10s behind live clock on a live chart, fetch fresh L2 orderbook directly
        const latestCandleOpenMs = validCandles.length > 0 ? validCandles[validCandles.length - 1].openTimeMs : 0;
        const nowMs = Date.now();
        const isResStaleVsLive =
          !isReplayActive &&
          hasUsableColumns &&
          latestCandleOpenMs > 0 &&
          latestResValidTs > 0 &&
          Math.abs(nowMs - latestCandleOpenMs) < 86_400_000 &&
          nowMs - latestResValidTs > 10_000;

        if (hasUsableColumns && res && !isResStaleVsLive) {
          hasInitialDataRef.current = true;
          setHeatmapData((prev) => {
            if (!prev || !prev.available || !prev.columns.length) return res;
            const prevLatestTs = prev.columns[prev.columns.length - 1]?.timestampMs ?? 0;
            // Never overwrite a newer live WS column with a lagging REST response
            if (prevLatestTs > latestResValidTs && !isReplayActive) {
              return prev;
            }
            return res;
          });
        } else {
          // If historical database has no snapshots yet or snapshots are stale/outside the active chart timeframe,
          // seed/refresh immediately from live orderbook depth anchored directly to the chart's actual candles!
          const ob = await backendClient.fetchOrderBook({
            instrumentId: instrument?.id,
            symbol: selectedSymbol,
            depth: 500,
          });
          if (ob && ob.status !== 'UNAVAILABLE' && (ob.bids.length > 0 || ob.asks.length > 0)) {
            let maxObserved = 0;
            const bids: [number, number][] = ob.bids.map((b) => {
              if (b.quantity > maxObserved) maxObserved = b.quantity;
              return [b.price, b.quantity];
            });
            const asks: [number, number][] = ob.asks.map((a) => {
              if (a.quantity > maxObserved) maxObserved = a.quantity;
              return [a.price, a.quantity];
            });

            // Seed ONLY the active live bar column (never stamping fake historical columns backwards)
            const liveTs =
              validCandles.length > 0
                ? validCandles[validCandles.length - 1].openTimeMs
                : Date.now();
            const liveCol = {
              instrumentId: instrument?.id || selectedSymbol,
              symbol: selectedSymbol,
              provider: instrument?.dataProvider || 'BINANCE',
              productType: instrument?.productType || 'SPOT',
              timestampMs: liveTs,
              tickSize: instrument?.pipSize || 0.01,
              bestBid: bids[0]?.[0] ?? null,
              bestAsk: asks[0]?.[0] ?? null,
              midpoint: bids[0] && asks[0] ? (bids[0][0] + asks[0][0]) / 2 : null,
              bids,
              asks,
            };
            const mergedColumns =
              hasUsableColumns && res?.columns?.length
                ? [...res.columns.filter((c) => c.timestampMs < liveTs), liveCol].slice(-600)
                : [liveCol];

            hasInitialDataRef.current = true;
            setHeatmapData({
              instrumentId: instrument?.id || selectedSymbol,
              symbol: selectedSymbol,
              provider: instrument?.dataProvider || 'BINANCE',
              productType: instrument?.productType || 'SPOT',
              available: true,
              priceStep: 0,
              maxObservedQty: Math.max(res?.maxObservedQty ?? 0, maxObserved),
              captureRange: {
                earliestMs: mergedColumns[0]?.timestampMs ?? null,
                latestMs: mergedColumns[mergedColumns.length - 1]?.timestampMs ?? null,
                snapshotCount: mergedColumns.length,
              },
              gaps: res?.gaps ?? [],
              columns: mergedColumns,
            });
          } else if (hasUsableColumns && res) {
            hasInitialDataRef.current = true;
            setHeatmapData(res);
          } else {
            setHeatmapData(res);
          }
        }
      } catch (err) {
        console.warn('[HeatmapCanvasOverlay] Failed to load heatmap:', err);
      } finally {
        setIsLoading(false);
        isFetchingRef.current = false;
      }
    }, [active, controllerRef, instrument?.dataProvider, instrument?.id, instrument?.pipSize, instrument?.productType, isReplayActive, isSupported, selectedSymbol]);

    useEffect(() => {
      if (!active) return;
      void loadHeatmapHistory();

      // Refresh live orderbook depth periodically only when WS stream is idle/stale
      const timer = window.setInterval(() => {
        if (!isReplayActive && lastWsUpdateMsRef.current > 0 && Date.now() - lastWsUpdateMsRef.current < 12_000) {
          return;
        }
        void loadHeatmapHistory();
      }, 12_000);

      const flushPendingWsCol = () => {
        wsFlushTimerRef.current = null;
        const col = pendingWsColRef.current;
        if (!col) return;
        pendingWsColRef.current = null;

        const targetInst = (instrument?.id || '').toUpperCase();
        const evInst = String(col.instrumentId || '').toUpperCase();
        const evSym = String(col.symbol || '').toUpperCase();
        const targetSym = selectedSymbol.toUpperCase();
        const bids: [number, number][] = Array.isArray(col.bids) ? col.bids : [];
        const asks: [number, number][] = Array.isArray(col.asks) ? col.asks : [];
        let colMax = 0;
        for (let i = 0; i < bids.length; i++) {
          const q = Number(bids[i][1]);
          if (q > colMax) colMax = q;
        }
        for (let i = 0; i < asks.length; i++) {
          const q = Number(asks[i][1]);
          if (q > colMax) colMax = q;
        }
        const nextCol = {
          instrumentId: evInst || targetInst || targetSym,
          symbol: evSym || targetSym,
          provider: String(col.provider || instrument?.dataProvider || 'BINANCE'),
          productType: String(col.productType || instrument?.productType || 'SPOT'),
          timestampMs: Number(col.timestampMs || Date.now()),
          tickSize: Number(col.tickSize || instrument?.pipSize || 0.01),
          bestBid: col.bestBid ?? null,
          bestAsk: col.bestAsk ?? null,
          midpoint: col.midpoint ?? null,
          bids,
          asks,
          hasMissingData: Boolean(col.hasMissingData),
        };

        setHeatmapData((prev) => {
          if (!prev || !prev.available) {
            return {
              instrumentId: nextCol.instrumentId,
              symbol: nextCol.symbol,
              provider: nextCol.provider,
              productType: nextCol.productType,
              available: true,
              priceStep: 0,
              maxObservedQty: colMax,
              captureRange: {
                earliestMs: nextCol.timestampMs,
                latestMs: nextCol.timestampMs,
                snapshotCount: 1,
              },
              gaps: [],
              columns: [nextCol],
            };
          }
          const cols = prev.columns;
          const existingIdx =
            cols.length > 0 && cols[cols.length - 1].timestampMs === nextCol.timestampMs
              ? cols.length - 1
              : cols.findIndex((c) => c.timestampMs === nextCol.timestampMs);
          let nextCols: typeof cols;
          if (existingIdx >= 0) {
            nextCols = cols.slice();
            nextCols[existingIdx] = nextCol;
          } else {
            nextCols = cols.length >= 600 ? [...cols.slice(cols.length - 599), nextCol] : [...cols, nextCol];
          }
          return {
            ...prev,
            available: true,
            maxObservedQty: Math.max(prev.maxObservedQty || 0, colMax),
            captureRange: {
              ...prev.captureRange,
              earliestMs: prev.captureRange?.earliestMs ?? nextCol.timestampMs,
              latestMs: nextCol.timestampMs,
              snapshotCount: nextCols.length,
            },
            columns: nextCols,
          };
        });
      };

      // Subscribe to real-time L2 heatmap snapshots (`live_heatmap_update`) for CoinDCX & Binance Spot/Futures
      const unsubscribe =
        isSupported && typeof window !== 'undefined' && window.insiderview?.stream?.onEvent
          ? window.insiderview.stream.onEvent((event) => {
              if (event.type !== 'live_heatmap_update' || !event.payload) return;
              const col = event.payload as any;
              const targetInst = (instrument?.id || '').toUpperCase();
              const evInst = String(col.instrumentId || '').toUpperCase();
              const evSym = String(col.symbol || '').toUpperCase();
              const targetSym = selectedSymbol.toUpperCase();
              if (targetInst ? evInst !== targetInst : evSym !== targetSym) {
                return;
              }
              lastWsUpdateMsRef.current = Date.now();
              pendingWsColRef.current = col;
              if (wsFlushTimerRef.current === null) {
                wsFlushTimerRef.current = window.setTimeout(flushPendingWsCol, 200);
              }
            })
          : null;

      return () => {
        window.clearInterval(timer);
        if (wsFlushTimerRef.current !== null) {
          window.clearTimeout(wsFlushTimerRef.current);
          wsFlushTimerRef.current = null;
        }
        pendingWsColRef.current = null;
        if (unsubscribe) unsubscribe();
      };
    }, [active, isReplayActive, isSupported, instrument?.id, instrument?.dataProvider, instrument?.productType, instrument?.pipSize, selectedSymbol, loadHeatmapHistory]);

    // 2. Draw canvas
    const drawCanvas = useCallback(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const w = Math.max(0, Math.floor(plotBounds.width));
      const h = Math.max(0, Math.floor(plotBounds.height));

      if (!active || w <= 0 || h <= 0) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }

      const dpr = Math.min(2, Math.max(1, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1));
      const pixelW = Math.max(1, Math.round(w * dpr));
      const pixelH = Math.max(1, Math.round(h * dpr));

      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW;
        canvas.height = pixelH;
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (!heatmapData || !heatmapData.available || !heatmapData.columns.length) {
        return;
      }

      const ctrl = controllerRef.current;
      if (!ctrl || ctrl.getIsDisposed()) return;

      const rawMaxQty = heatmapData.maxObservedQty > 0 ? heatmapData.maxObservedQty : 1.0;
      let fullColumns = heatmapData.columns;

      // Historical L2 Replay: filter columns up to the active replay cut timestamp
      if (isReplayActive && typeof replayMaxTimestampMs === 'number' && Number.isFinite(replayMaxTimestampMs)) {
        fullColumns = fullColumns.filter((col) => col.timestampMs <= replayMaxTimestampMs);
      }
      let columns = fullColumns;

      const opacity = Math.max(0.05, Math.min(1.0, settings.opacity ?? 0.6));
      const minQty = Math.max(0, settings.minQuantityThreshold ?? 0);
      const minWallAgeSec = Math.max(0, Number(settings.minWallAgeSec ?? 0));
      const barSpacing = ctrl.getBarSpacing?.() ?? 12;
      const highlightWalls = settings.highlightLiquidityWalls ?? true;
      const heavyWallsOnly = settings.heavyWallsOnly !== false;
      const unfilledOnly = settings.unfilledOnly !== false;
      const currentCandleOnly = settings.currentCandleOnly !== false;
      const rightAnchored = settings.rightAnchored !== false;
      const isLight = appTheme === 'light';

      const sharedMapper = ctrl.getPriceCoordinateMapper?.(
        instrument?.id || selectedSymbol,
        0,
      );
      const mapPriceToY = sharedMapper
        ? sharedMapper.priceToChartY
        : (p: number) => ctrl.priceToCoordinate(p);

      // Compute exact candle bar interval + time-interpolated X coordinates (zero panning drift!)
      const validCandles = ctrl.getValidCandles?.() ?? [];
      let activeCandle = validCandles.length > 0 ? validCandles[validCandles.length - 1] : null;
      if (
        validCandles.length > 0 &&
        isReplayActive &&
        typeof replayMaxTimestampMs === 'number' &&
        Number.isFinite(replayMaxTimestampMs)
      ) {
        for (let i = validCandles.length - 1; i >= 0; i--) {
          if (validCandles[i].openTimeMs <= replayMaxTimestampMs) {
            activeCandle = validCandles[i];
            break;
          }
        }
      }

      if (currentCandleOnly && activeCandle && columns.length > 0) {
        if (rightAnchored) {
          // Single clean live depth slab starting right of the active candle (skipping trailing gap markers)
          let latestValid = columns[columns.length - 1];
          for (let i = columns.length - 1; i >= 0; i--) {
            if (!columns[i].hasMissingData) {
              latestValid = columns[i];
              break;
            }
          }
          columns = [latestValid];
        } else {
          const currentCols = columns.filter((col) => col.timestampMs >= activeCandle.openTimeMs);
          columns = currentCols.length > 0 ? currentCols : [columns[columns.length - 1]];
        }
      }

      const rawActiveX = activeCandle ? ctrl.timeToCoordinate(Math.floor(activeCandle.openTimeMs / 1000)) : null;
      const activeCandleX = rawActiveX !== null && Number.isFinite(rawActiveX) ? rawActiveX : null;
      const rightEdgeOriginX =
        activeCandleX !== null
          ? activeCandleX + Math.max(2, Math.min(barSpacing * 0.45, 18))
          : null;

      let barIntervalMs = 60_000;
      if (validCandles.length >= 2) {
        const diffs: number[] = [];
        const startIdx = Math.max(1, validCandles.length - 30);
        for (let k = startIdx; k < validCandles.length; k++) {
          const d = validCandles[k].openTimeMs - validCandles[k - 1].openTimeMs;
          if (d > 0) diffs.push(d);
        }
        if (diffs.length > 0) {
          diffs.sort((a, b) => a - b);
          barIntervalMs = Math.max(1000, diffs[Math.floor(diffs.length / 2)]);
        }
      }

      const mapTimestampToX = (tsMs: number): number | null => {
        if (validCandles.length > 0) {
          // Binary search latest candle open <= tsMs
          let lo = 0;
          let hi = validCandles.length - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (validCandles[mid].openTimeMs <= tsMs) lo = mid;
            else hi = mid - 1;
          }
          const anchorBar = validCandles[lo];
          const anchorX = ctrl.timeToCoordinate(Math.floor(anchorBar.openTimeMs / 1000));
          if (anchorX !== null && Number.isFinite(anchorX)) {
            const barOffset = (tsMs - anchorBar.openTimeMs) / barIntervalMs;
            return anchorX + (barOffset - 0.5) * barSpacing;
          }
        }
        const directX = ctrl.timeToCoordinate(Math.floor(tsMs / 1000));
        return directX !== null && Number.isFinite(directX) ? directX : null;
      };

      interface ColumnGeometry {
        col: (typeof columns)[number];
        colIdx: number;
        colLeft: number;
        colW: number;
        isRightmostLive: boolean;
      }
      const columnGeometries: ColumnGeometry[] = [];
      const mappedXs = columns.map((c) => mapTimestampToX(c.timestampMs));
      const defaultColW = Math.max(2, Math.min(barSpacing, (2000 / barIntervalMs) * barSpacing));
      const clampStartX =
        currentCandleOnly && rightEdgeOriginX !== null ? rightEdgeOriginX : -Infinity;

      for (let i = 0; i < columns.length; i++) {
        const col = columns[i];
        const x = mappedXs[i];
        const isLast = i === columns.length - 1;

        if (x === null) {
          if (isLast && rightAnchored && !(currentCandleOnly && activeCandle)) {
            const left = Math.max(0, w - Math.max(48, barSpacing * 2));
            columnGeometries.push({ col, colIdx: i, colLeft: left, colW: w - left, isRightmostLive: true });
          }
          continue;
        }

        let colLeft = Math.max(clampStartX, x);
        let colW: number;
        if (isLast) {
          if (rightAnchored) {
            // In currentCandleOnly mode, start cleanly at the right edge of the active candle through the right price axis
            const anchorOrigin =
              currentCandleOnly && rightEdgeOriginX !== null ? rightEdgeOriginX : Math.max(clampStartX, x);
            if (anchorOrigin > w + 4) continue;
            colLeft = Math.max(0, Math.min(anchorOrigin, w - 16));
            colW = Math.max(16, w - colLeft);
          } else {
            colW = Math.max(4, Math.min(barSpacing, defaultColW));
          }
        } else {
          const nextX = mappedXs[i + 1];
          const nextSpan = nextX !== null && nextX > x ? nextX - x : defaultColW;
          const rawW = Math.max(2, Math.min(Math.max(barSpacing * 1.5, defaultColW * 2.5), Math.ceil(nextSpan) + 0.5));
          colW = x + rawW - colLeft;
        }

        if (colW > 0 && colLeft + colW >= -4 && colLeft <= w + 4) {
          columnGeometries.push({ col, colIdx: i, colLeft, colW, isRightmostLive: isLast });
        }
      }

      // Compute suffix price-sweep envelopes so filled or broken liquidity is pruned cleanly when unfilledOnly=true
      const l2SweepLowAfter = new Array<number | null>(columns.length).fill(null);
      const l2SweepHighAfter = new Array<number | null>(columns.length).fill(null);
      const candleSweepLowAfter = new Array<number | null>(columns.length).fill(null);
      const candleSweepHighAfter = new Array<number | null>(columns.length).fill(null);

      const latestCol = columns[columns.length - 1];
      const liveMarketPrice =
        !isReplayActive && activeCandle && Number.isFinite(activeCandle.close) && activeCandle.close > 0
          ? activeCandle.close
          : null;
      const snapshotBestBid =
        latestCol?.bestBid ?? (latestCol?.bids && latestCol.bids.length > 0 ? latestCol.bids[0][0] : null);
      const snapshotBestAsk =
        latestCol?.bestAsk ?? (latestCol?.asks && latestCol.asks.length > 0 ? latestCol.asks[0][0] : null);
      const latestBestBid =
        liveMarketPrice !== null
          ? snapshotBestBid !== null
            ? Math.min(snapshotBestBid, liveMarketPrice)
            : liveMarketPrice
          : snapshotBestBid;
      const latestBestAsk =
        liveMarketPrice !== null
          ? snapshotBestAsk !== null
            ? Math.max(snapshotBestAsk, liveMarketPrice)
            : liveMarketPrice
          : snapshotBestAsk;

      if (unfilledOnly && columns.length > 0) {
        let runL2Low = Infinity;
        let runL2High = -Infinity;
        for (let i = columns.length - 1; i >= 0; i--) {
          l2SweepLowAfter[i] = Number.isFinite(runL2Low) ? runL2Low : null;
          l2SweepHighAfter[i] = Number.isFinite(runL2High) ? runL2High : null;
          const col = columns[i];
          if (!col.hasMissingData) {
            const bidRef = col.bestBid ?? col.midpoint;
            const askRef = col.bestAsk ?? col.midpoint;
            if (typeof bidRef === 'number' && Number.isFinite(bidRef) && bidRef > 0) {
              runL2Low = Math.min(runL2Low, bidRef);
            }
            if (typeof askRef === 'number' && Number.isFinite(askRef) && askRef > 0) {
              runL2High = Math.max(runL2High, askRef);
            }
          }
        }

        if (validCandles.length > 0) {
          const cCount = validCandles.length;
          const cSuffixLow = new Array<number>(cCount);
          const cSuffixHigh = new Array<number>(cCount);
          let cLow = Infinity;
          let cHigh = -Infinity;
          for (let k = cCount - 1; k >= 0; k--) {
            cLow = Math.min(cLow, validCandles[k].low);
            cHigh = Math.max(cHigh, validCandles[k].high);
            cSuffixLow[k] = cLow;
            cSuffixHigh[k] = cHigh;
          }
          const latestCandleOpenMs = validCandles[cCount - 1].openTimeMs;

          for (let i = 0; i < columns.length - 1; i++) {
            const tsMs = columns[i].timestampMs;
            // Find containing candle (largest openTimeMs <= tsMs)
            let lo = 0;
            let hi = cCount - 1;
            while (lo < hi) {
              const mid = (lo + hi + 1) >> 1;
              if (validCandles[mid].openTimeMs <= tsMs) lo = mid;
              else hi = mid - 1;
            }
            const containing = validCandles[lo];
            // Closed historical bars include their own high/low sweep; active bar relies on future bars / L2 ticks
            let firstSweptIdx = -1;
            if (containing.openTimeMs > tsMs) {
              firstSweptIdx = lo;
            } else if (containing.openTimeMs < latestCandleOpenMs) {
              firstSweptIdx = lo;
            } else if (lo + 1 < cCount) {
              firstSweptIdx = lo + 1;
            }
            if (firstSweptIdx >= 0 && firstSweptIdx < cCount) {
              candleSweepLowAfter[i] = cSuffixLow[firstSweptIdx];
              candleSweepHighAfter[i] = cSuffixHigh[firstSweptIdx];
            }
          }
        }
      }

      const isLevelUnfilled = (price: number, side: 'bid' | 'ask', colIdx: number, isRightmostLive: boolean): boolean => {
        if (!unfilledOnly) return true;
        if (side === 'bid') {
          if (liveMarketPrice !== null && price >= liveMarketPrice - 1e-9) return false;
          if (latestBestBid !== null && price > latestBestBid + 1e-9) return false;
          if (!isRightmostLive) {
            const cLow = candleSweepLowAfter[colIdx];
            const lLow = l2SweepLowAfter[colIdx];
            if (cLow !== null && price >= cLow - 1e-9) return false;
            if (lLow !== null && price >= lLow - 1e-9) return false;
          }
          return true;
        }
        if (liveMarketPrice !== null && price <= liveMarketPrice + 1e-9) return false;
        if (latestBestAsk !== null && price < latestBestAsk - 1e-9) return false;
        if (!isRightmostLive) {
          const cHigh = candleSweepHighAfter[colIdx];
          const lHigh = l2SweepHighAfter[colIdx];
          if (cHigh !== null && price <= cHigh + 1e-9) return false;
          if (lHigh !== null && price <= lHigh + 1e-9) return false;
        }
        return true;
      };

      const bandH = Math.max(5, Math.min(8, Math.round(h / 80)));
      const noiseFloor = unfilledOnly ? 0.02 : 0.015;
      const stepRefPrice =
        liveMarketPrice ??
        latestCol?.midpoint ??
        (latestBestBid !== null && latestBestAsk !== null ? (latestBestBid + latestBestAsk) / 2 : null);
      const effectivePriceStep = resolveEffectivePriceStep(
        settings.priceStep,
        stepRefPrice,
        latestCol?.tickSize || instrument?.pipSize || 0.01,
      );

      // Build zoom-invariant price-bucketed map for any column (never depends on viewport pixel height)
      const aggregateColumnBuckets = (
        levels: Array<[number, number]>,
        side: 'bid' | 'ask',
        colIdx: number,
        isRightmostLive: boolean,
        applyUnfilledCheck: boolean,
      ): Map<number, number> => {
        const map = new Map<number, number>();
        for (const [price, qty] of levels) {
          if (qty < minQty) continue;
          if (applyUnfilledCheck && !isLevelUnfilled(price, side, colIdx, isRightmostLive)) continue;
          const bp = snapPriceToBucket(price, effectivePriceStep, side);
          map.set(bp, (map.get(bp) ?? 0) + qty);
        }
        return map;
      };

      // Precompute persistence Age (ms) & live Delta vs previous valid snapshot for anti-spoof and absorption detection
      const validHistoryCols = fullColumns.filter((c) => !c.hasMissingData);
      const historyIdxOfLatest =
        latestCol && !latestCol.hasMissingData
          ? validHistoryCols.findIndex((c) => c.timestampMs === latestCol.timestampMs)
          : -1;
      const hasMultiSnapshotHistory = historyIdxOfLatest >= 1;
      const prevValidCol = hasMultiSnapshotHistory ? validHistoryCols[historyIdxOfLatest - 1] : null;
      const prevBidMap =
        prevValidCol && settings.showBids !== false && prevValidCol.bids
          ? aggregateColumnBuckets(prevValidCol.bids, 'bid', 0, true, false)
          : null;
      const prevAskMap =
        prevValidCol && settings.showAsks !== false && prevValidCol.asks
          ? aggregateColumnBuckets(prevValidCol.asks, 'ask', 0, true, false)
          : null;

      // Persistent WeakMap cache of bucketed maps keyed by snapshot object identity + (effectivePriceStep, minQty)
      const histCache = histBucketWeakCacheRef.current;
      const getHistBucketMap = (histIdx: number, side: 'bid' | 'ask'): Map<number, number> => {
        const hCol = validHistoryCols[histIdx];
        if (!hCol) return new Map<number, number>();
        let entry = histCache.get(hCol);
        if (!entry || entry.step !== effectivePriceStep || entry.minQty !== minQty) {
          entry = { step: effectivePriceStep, minQty };
          histCache.set(hCol, entry);
        }
        const existing = side === 'bid' ? entry.bid : entry.ask;
        if (existing) return existing;
        const rawLevels = side === 'bid' ? hCol.bids : hCol.asks;
        const built = rawLevels
          ? aggregateColumnBuckets(rawLevels, side, 0, true, false)
          : new Map<number, number>();
        if (side === 'bid') entry.bid = built;
        else entry.ask = built;
        return built;
      };

      const computeWallAgeAndDelta = (
        bucketPrice: number,
        currQty: number,
        side: 'bid' | 'ask',
      ): { ageSec: number | null; deltaTag: string | null } => {
        if (!hasMultiSnapshotHistory || !latestCol) {
          return { ageSec: null, deltaTag: null };
        }
        // 1. Persistence Age: walk backwards across contiguous snapshots retaining >= 35% of current wall qty
        let earliestTs = latestCol.timestampMs;
        let lastTs = latestCol.timestampMs;
        const minPersistQty = Math.max(minQty, currQty * 0.35);
        for (let idx = historyIdxOfLatest - 1; idx >= 0; idx--) {
          const snapTs = validHistoryCols[idx].timestampMs;
          if (lastTs - snapTs > 35_000) break; // Discontinuity gap ends persistence streak
          const hMap = getHistBucketMap(idx, side);
          const matchedQty =
            (hMap.get(bucketPrice) ?? 0) +
            (hMap.get(snapPriceToBucket(bucketPrice - effectivePriceStep, effectivePriceStep, side)) ?? 0) * 0.5 +
            (hMap.get(snapPriceToBucket(bucketPrice + effectivePriceStep, effectivePriceStep, side)) ?? 0) * 0.5;
          if (matchedQty < minPersistQty) break;
          earliestTs = snapTs;
          lastTs = snapTs;
        }
        const ageSec = Math.max(0, Math.round((latestCol.timestampMs - earliestTs) / 1000));

        // 2. Live Delta (+Added / ABSORB / PULLED) vs previous valid snapshot
        let deltaTag: string | null = null;
        const prevMap = side === 'bid' ? prevBidMap : prevAskMap;
        if (prevMap) {
          const prevQty = prevMap.get(bucketPrice) ?? 0;
          const deltaQty = currQty - prevQty;
          const sigThreshold = Math.max(0.25, currQty * 0.08);
          if (deltaQty >= sigThreshold) {
            deltaTag = `+${formatCompactDepthQty(deltaQty)}`;
          } else if (deltaQty <= -sigThreshold) {
            const priceTouchedWall =
              (activeCandle &&
                activeCandle.low - effectivePriceStep * 1.5 <= bucketPrice &&
                activeCandle.high + effectivePriceStep * 1.5 >= bucketPrice) ||
              (liveMarketPrice !== null && Math.abs(liveMarketPrice - bucketPrice) <= effectivePriceStep * 2);
            deltaTag = priceTouchedWall ? 'ABSORB' : 'PULLED';
          }
        }
        return { ageSec, deltaTag };
      };

      type BinnedWallRow = {
        bucketPrice: number;
        bandY: number;
        qty: number;
        peakPrice: number;
        ageSec: number | null;
        deltaTag: string | null;
      };

      // Helper to bin unfilled levels into zoom-invariant canonical price buckets
      const binSideLevels = (
        levels: Array<[number, number]>,
        side: 'bid' | 'ask',
        colIdx: number,
        isRightmostLive: boolean,
      ): { allQtys: number[]; visibleBins: BinnedWallRow[] } => {
        const bucketMap = aggregateColumnBuckets(levels, side, colIdx, isRightmostLive, true);
        const allQtys: number[] = [];
        const visibleBins: BinnedWallRow[] = [];
        for (const [bucketPrice, qty] of bucketMap.entries()) {
          allQtys.push(qty);
          const y = mapPriceToY(bucketPrice);
          if (y === null || !Number.isFinite(y) || y < -bandH || y > h + bandH) continue;
          visibleBins.push({
            bucketPrice,
            bandY: y,
            qty,
            peakPrice: bucketPrice,
            ageSec: null,
            deltaTag: null,
          });
        }
        return { allQtys, visibleBins };
      };

      const preBinnedColumns = columnGeometries.map((geom) => {
        if (geom.col.hasMissingData) {
          return { ...geom, bidBins: [] as BinnedWallRow[], askBins: [] as BinnedWallRow[], allBidQtys: [] as number[], allAskQtys: [] as number[] };
        }
        const bidRes =
          settings.showBids !== false && geom.col.bids
            ? binSideLevels(geom.col.bids, 'bid', geom.colIdx, geom.isRightmostLive)
            : { allQtys: [], visibleBins: [] as BinnedWallRow[] };
        const askRes =
          settings.showAsks !== false && geom.col.asks
            ? binSideLevels(geom.col.asks, 'ask', geom.colIdx, geom.isRightmostLive)
            : { allQtys: [], visibleBins: [] as BinnedWallRow[] };
        return {
          ...geom,
          bidBins: bidRes.visibleBins,
          askBins: askRes.visibleBins,
          allBidQtys: bidRes.allQtys,
          allAskQtys: askRes.allQtys,
        };
      });

      const allBidQtys: number[] = [];
      const allAskQtys: number[] = [];
      for (const item of preBinnedColumns) {
        allBidQtys.push(...item.allBidQtys);
        allAskQtys.push(...item.allAskQtys);
      }
      // Normalize Bid and Ask sides independently so an outsized wall on one side never hides walls on the opposite side
      const bidScaleCap = allBidQtys.length > 0 ? computePercentileScale(allBidQtys, 0.95) : rawMaxQty;
      const askScaleCap = allAskQtys.length > 0 ? computePercentileScale(allAskQtys, 0.95) : rawMaxQty;

      const latestMarginWalls: Array<{
        y: number;
        qty: number;
        peakPrice: number;
        side: 'bid' | 'ask';
        ageSec: number | null;
        deltaTag: string | null;
      }> = [];

      for (const { col, colLeft, colW, isRightmostLive, bidBins, askBins } of preBinnedColumns) {
        // Render sequence/reconnect gaps visibly without interpolation
        if (col.hasMissingData) {
          ctx.fillStyle = isLight ? 'rgba(239, 68, 68, 0.10)' : 'rgba(239, 68, 68, 0.16)';
          ctx.fillRect(colLeft, 0, colW, h);
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.40)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(colLeft, 0);
          ctx.lineTo(colLeft, h);
          ctx.stroke();
          continue;
        }

        const drawBins = (
          bins: BinnedWallRow[],
          side: 'bid' | 'ask',
          sideScaleCap: number,
        ) => {
          for (const bin of bins) {
            const rawRatio = Math.min(1.0, bin.qty / sideScaleCap);
            if (rawRatio < noiseFloor) continue; // Eliminate zero-level background wash

            const norm = Math.pow((rawRatio - noiseFloor) / (1 - noiseFloor), 0.88);
            if (heavyWallsOnly && norm < 0.58) continue;
            if (isRightmostLive) {
              const meta = computeWallAgeAndDelta(bin.bucketPrice, bin.qty, side);
              bin.ageSec = meta.ageSec;
              bin.deltaTag = meta.deltaTag;
            }
            if (minWallAgeSec > 0 && isRightmostLive && (bin.ageSec === null || bin.ageSec < minWallAgeSec)) {
              continue;
            }
            const [r, g, b] = getHeatmapRgb(norm, settings.colorScheme ?? 'bid-ask', isLight, side);
            const isFreshSpoof = bin.ageSec !== null && bin.ageSec < 30;
            const isPersistentWall = bin.ageSec !== null && bin.ageSec >= 120;
            const ageAlphaFactor = isFreshSpoof ? 0.68 : 1.0;
            const alpha = Math.min(0.86, (0.20 + 0.62 * norm) * opacity * ageAlphaFactor);
            const yTop = Math.floor(bin.bandY - bandH * 0.5) + 0.5;
            const rectH = Math.max(2, bandH - 1);

            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
            ctx.fillRect(colLeft, yTop, colW, rectH);

            const isWall = highlightWalls && norm >= 0.65;
            if (isFreshSpoof && typeof ctx.strokeRect === 'function') {
              // Fresh (<30s) wall renders with dashed perimeter as an immediate spoof cue
              if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 3]);
              ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.8, alpha + 0.2)})`;
              ctx.lineWidth = 1;
              ctx.strokeRect(colLeft + 0.5, yTop, Math.max(2, colW - 1), rectH);
              if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
            } else if (isWall || isPersistentWall) {
              ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.95, alpha + (isPersistentWall ? 0.28 : 0.22))})`;
              ctx.fillRect(colLeft, yTop, colW, 1);
              ctx.fillRect(colLeft, yTop + rectH - 1, colW, 1);
            }
            if (isRightmostLive && norm >= 0.58) {
              latestMarginWalls.push({
                y: bin.bandY,
                qty: bin.qty,
                peakPrice: bin.peakPrice,
                side,
                ageSec: bin.ageSec,
                deltaTag: bin.deltaTag,
              });
            }
          }
        };

        if (bidBins.length > 0) drawBins(bidBins, 'bid', bidScaleCap);
        if (askBins.length > 0) drawBins(askBins, 'ask', askScaleCap);

        // In the live rightmost resting margin (where no candles sit), draw clean Bookmap resting depth ladder + size tags
        if (isRightmostLive && rightAnchored && colW >= 32) {
          const histW = Math.min(72, Math.max(28, colW * 0.45));
          const drawDepthLadder = (
            bins: BinnedWallRow[],
            colorRgb: string,
            sideScaleCap: number,
          ) => {
            for (const bin of bins) {
              const rawRatio = Math.min(1.0, bin.qty / sideScaleCap);
              if (rawRatio < noiseFloor) continue;
              const binNorm = Math.pow((rawRatio - noiseFloor) / (1 - noiseFloor), 0.88);
              if (heavyWallsOnly ? binNorm < 0.58 : rawRatio < 0.08) continue;
              if (minWallAgeSec > 0 && (bin.ageSec === null || bin.ageSec < minWallAgeSec)) continue;
              const barLen = Math.max(4, rawRatio * histW);
              ctx.fillStyle = `rgba(${colorRgb}, ${Math.min(0.55, 0.16 + 0.4 * rawRatio)})`;
              ctx.fillRect(w - barLen, Math.floor(bin.bandY - bandH * 0.5) + 0.5, barLen, Math.max(2, bandH - 1));
            }
          };
          if (bidBins.length > 0) drawDepthLadder(bidBins, '16, 185, 129', bidScaleCap);
          if (askBins.length > 0) drawDepthLadder(askBins, '244, 63, 94', askScaleCap);

          // Label top 3 Bid Support & top 3 Ask Resistance heavy walls with Price · Qty · Notional · Distance · Age · Delta
          if (latestMarginWalls.length > 0 && typeof ctx.fillText === 'function') {
            const bidCands = latestMarginWalls.filter((wItem) => wItem.side === 'bid').sort((a, b) => b.qty - a.qty);
            const askCands = latestMarginWalls.filter((wItem) => wItem.side === 'ask').sort((a, b) => b.qty - a.qty);
            const picked: typeof latestMarginWalls = [];
            const tryPickFromSide = (cands: typeof latestMarginWalls, sideMax: number) => {
              let count = 0;
              for (const cand of cands) {
                if (picked.every((p) => Math.abs(p.y - cand.y) >= 18)) {
                  picked.push(cand);
                  count++;
                }
                if (count >= sideMax || picked.length >= 6) break;
              }
            };
            tryPickFromSide(bidCands, 3);
            tryPickFromSide(askCands, 3);

            const refPrice =
              liveMarketPrice ??
              (typeof col.midpoint === 'number' && Number.isFinite(col.midpoint) && col.midpoint > 0 ? col.midpoint : null) ??
              (latestBestBid !== null && latestBestAsk !== null ? (latestBestBid + latestBestAsk) / 2 : null);
            const priceDecimals =
              typeof instrument?.pricePrecision === 'number'
                ? instrument.pricePrecision
                : col.tickSize && col.tickSize < 1
                  ? Math.min(6, Math.max(2, Math.round(-Math.log10(col.tickSize))))
                  : 2;
            const currencyPrefix =
              instrument?.dataProvider === 'FYERS' || col.provider === 'FYERS' ? '₹' : '$';

            ctx.font = '600 9.5px "Inter", "Segoe UI", sans-serif';
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            for (const wl of picked) {
              const priceStr = formatWallPrice(wl.peakPrice, priceDecimals);
              const qtyStr = formatCompactDepthQty(wl.qty);
              const notionalStr = formatCompactNotional(wl.qty * wl.peakPrice, currencyPrefix);
              const distStr = formatWallDistancePct(wl.peakPrice, refPrice);
              const parts = [`${priceStr}`, `${qtyStr}${notionalStr ? ` (${notionalStr})` : ''}`];
              if (distStr) parts.push(distStr);
              if (wl.ageSec !== null) parts.push(`⏱ ${formatWallAgeShort(wl.ageSec)}`);
              if (wl.deltaTag) parts.push(wl.deltaTag);
              const label = parts.join(' · ');

              const badgeColor = wl.side === 'bid' ? (isLight ? '#047857' : '#34D399') : (isLight ? '#DC2626' : '#FB7185');
              const borderColor =
                wl.deltaTag === 'ABSORB'
                  ? 'rgba(245, 158, 11, 0.85)'
                  : wl.side === 'bid'
                    ? 'rgba(16, 185, 129, 0.55)'
                    : 'rgba(244, 63, 94, 0.55)';
              const measuredW =
                typeof ctx.measureText === 'function' ? ctx.measureText(label).width : label.length * 5.6;
              const pillW = Math.ceil(measuredW + 14);
              const pillX = Math.max(colLeft + 4, w - pillW - 6);
              const pillY = wl.y - 7.5;

              ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(15, 23, 42, 0.92)';
              ctx.fillRect(pillX, pillY, pillW, 15);
              ctx.strokeStyle = borderColor;
              ctx.lineWidth = 1;
              if (typeof ctx.strokeRect === 'function') {
                if (wl.ageSec !== null && wl.ageSec < 30 && typeof ctx.setLineDash === 'function') {
                  ctx.setLineDash([3, 2]);
                }
                ctx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, 14);
                if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
              }
              // Left side color bar for instant Buy vs Sell wall identification
              ctx.fillStyle = wl.side === 'bid' ? '#10B981' : '#F43F5E';
              ctx.fillRect(pillX, pillY, 2.5, 15);

              ctx.fillStyle = badgeColor;
              ctx.fillText(label, pillX + pillW - 5, wl.y + 0.5);
            }
            ctx.textAlign = 'left';
          }
        }
      }
    }, [
      active,
      appTheme,
      controllerRef,
      heatmapData,
      instrument?.id,
      instrument?.pipSize,
      instrument?.pricePrecision,
      instrument?.dataProvider,
      isReplayActive,
      plotBounds.height,
      plotBounds.width,
      replayMaxTimestampMs,
      selectedSymbol,
      settings.colorScheme,
      settings.highlightLiquidityWalls,
      settings.heavyWallsOnly,
      settings.minQuantityThreshold,
      settings.minWallAgeSec,
      settings.opacity,
      settings.priceStep,
      settings.rightAnchored,
      settings.showAsks,
      settings.showBids,
      settings.unfilledOnly,
      settings.currentCandleOnly,
    ]);

    // 2b. Sync HUD depth stats strictly on data changes (never inside drawCanvas during pan/zoom)
    useEffect(() => {
      if (!active || !heatmapData || !heatmapData.available || !heatmapData.columns.length) {
        setActiveDepthStats((prev) => (prev === null ? prev : null));
        return;
      }
      let cols = heatmapData.columns;
      if (isReplayActive && typeof replayMaxTimestampMs === 'number' && Number.isFinite(replayMaxTimestampMs)) {
        cols = cols.filter((col) => col.timestampMs <= replayMaxTimestampMs);
      }
      if (cols.length === 0) {
        setActiveDepthStats((prev) => (prev === null ? prev : null));
        return;
      }
      let latest = cols[cols.length - 1];
      for (let i = cols.length - 1; i >= 0; i--) {
        if (!cols[i].hasMissingData) {
          latest = cols[i];
          break;
        }
      }
      let bSum = 0;
      if (latest.bids) {
        for (let i = 0; i < latest.bids.length; i++) bSum += latest.bids[i][1];
      }
      let aSum = 0;
      if (latest.asks) {
        for (let i = 0; i < latest.asks.length; i++) aSum += latest.asks[i][1];
      }
      const nextBids = Math.round(bSum * 100) / 100;
      const nextAsks = Math.round(aSum * 100) / 100;
      const nextTs = latest.timestampMs;
      setActiveDepthStats((prev) => {
        if (prev && prev.bids === nextBids && prev.asks === nextAsks && prev.timestampMs === nextTs) {
          return prev;
        }
        return { bids: nextBids, asks: nextAsks, timestampMs: nextTs };
      });
    }, [active, heatmapData, isReplayActive, replayMaxTimestampMs]);

    // 3. Direct draw on active state or svgTick (lockstep pan & drag sync)
    useEffect(() => {
      if (active) {
        drawCanvas();
      }
    }, [active, drawCanvas, svgTick]);

    useImperativeHandle(
      ref,
      () => ({
        setSnapshots: (res) => {
          setHeatmapData(res);
          drawCanvas();
        },
        requestDraw: () => {
          drawCanvas();
        },
        openControls: () => setShowHud(true),
        clear: () => {
          setHeatmapData(null);
          const canvas = canvasRef.current;
          if (canvas) {
            const ctx = canvas.getContext('2d');
            ctx?.clearRect(0, 0, canvas.width, canvas.height);
          }
        },
      }),
      [drawCanvas],
    );

    if (!active) return null;

    return (
      <>
        <canvas
          ref={canvasRef}
          data-testid="heatmap-canvas-overlay"
          style={{
            position: 'absolute',
            left: `${plotBounds.left}px`,
            top: `${plotBounds.top}px`,
            width: plotBounds.width > 0 ? `${plotBounds.width}px` : '100%',
            height: plotBounds.height > 0 ? `${plotBounds.height}px` : '100%',
            zIndex: 2,
            pointerEvents: 'none',
          }}
        />

        {/* Floating HUD Pill & Quick Toggle */}
        {showHudPill !== false && (
          <>
            <div
              data-testid="heatmap-hud-pill"
              style={{
                position: 'absolute',
                top: (plotBounds.top || 0) + 10,
                left: (plotBounds.left || 0) + 92,
                zIndex: 10,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 8px',
                borderRadius: 6,
                background: appTheme === 'light' ? 'rgba(255, 255, 255, 0.92)' : 'rgba(19, 23, 34, 0.92)',
                border: appTheme === 'light' ? '1px solid #E2E8F0' : '1px solid #2A2E39',
                boxShadow: '0 2px 6px rgba(0, 0, 0, 0.18)',
                fontSize: 11,
                color: appTheme === 'light' ? '#0F172A' : '#D1D4DC',
                userSelect: 'none',
              }}
            >
              <span style={{ fontWeight: 600, letterSpacing: '0.02em', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {isReplayActive && <span style={{ color: '#F59E0B', fontSize: 10 }}>▶ REPLAY</span>}
                Heatmap{isLoading ? ' (syncing...)' : ''}
              </span>
              {activeDepthStats && (
                <span style={{ fontSize: 10, color: appTheme === 'light' ? '#64748B' : '#94A3B8', fontFamily: 'var(--font-ui)' }}>
                  B: <strong style={{ color: '#10B981' }}>{activeDepthStats.bids}</strong> | A: <strong style={{ color: '#EF4444' }}>{activeDepthStats.asks}</strong>
                </span>
              )}
              <button
                type="button"
                data-testid="heatmap-hud-settings-btn"
                title="Heatmap Settings"
                onClick={() => setShowHud((v) => !v)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'inherit',
                  cursor: 'pointer',
                  padding: 2,
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <Settings size={13} />
              </button>
              <button
                type="button"
                data-testid="heatmap-hud-close-btn"
                title="Hide Heatmap Overlay"
                onClick={onToggleOff}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#EF4444',
                  cursor: 'pointer',
                  padding: 2,
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <X size={13} />
              </button>
            </div>

            {/* HUD Settings Popover */}
            {showHud && (
              <div
                data-testid="heatmap-hud-box"
                style={{
                  position: 'absolute',
                  top: (plotBounds.top || 0) + 42,
                  left: (plotBounds.left || 0) + 92,
                  zIndex: 11,
                  width: 260,
                  padding: '12px 14px',
                  borderRadius: 8,
                  background: appTheme === 'light' ? '#FFFFFF' : '#1E222D',
                  border: appTheme === 'light' ? '1px solid #CBD5E1' : '1px solid #363C4E',
                  boxShadow: '0 6px 16px rgba(0, 0, 0, 0.35)',
                  fontSize: 12,
                  color: appTheme === 'light' ? '#0F172A' : '#D1D4DC',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontWeight: 600, fontSize: 12.5 }}>Heatmap Controls</span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      data-testid="heatmap-hud-reset-btn"
                      title="Reset to default settings"
                      onClick={onResetSettings}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#94A3B8',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 3,
                        fontSize: 11,
                      }}
                    >
                      <RotateCcw size={11} />
                      <span>Reset</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowHud(false)}
                      style={{ background: 'transparent', border: 'none', color: '#94A3B8', cursor: 'pointer' }}
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>

                {/* Opacity Slider */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                    <span>Opacity</span>
                    <span style={{ fontFamily: 'var(--font-ui)' }}>{Math.round((settings.opacity ?? 0.6) * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    data-testid="heatmap-slider-opacity"
                    min={0.1}
                    max={1.0}
                    step={0.05}
                    value={settings.opacity ?? 0.6}
                    onChange={(e) => onUpdateSettings({ opacity: Number(e.target.value) })}
                  />
                </div>

                {/* Color Scheme */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 11 }}>Color Map</span>
                  <select
                    data-testid="heatmap-select-color-scheme"
                    value={settings.colorScheme ?? 'bid-ask'}
                    onChange={(e) =>
                      onUpdateSettings({ colorScheme: e.target.value as HeatmapDisplaySettings['colorScheme'] })
                    }
                    style={{
                      background: appTheme === 'light' ? '#F8FAFC' : '#131722',
                      color: 'inherit',
                      border: '1px solid #343C4E',
                      borderRadius: 4,
                      padding: '3px 6px',
                      fontSize: 11,
                    }}
                  >
                    <option value="bid-ask">Bid / Ask (Support / Resistance)</option>
                    <option value="turbo">Turbo (Full Spectrum)</option>
                    <option value="viridis">Viridis</option>
                    <option value="inferno">Inferno</option>
                    <option value="classic">Classic</option>
                  </select>
                </div>

                {/* Zoom-Invariant Price Step */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 11 }}>Price Step</span>
                  <select
                    data-testid="heatmap-select-price-step"
                    value={String(settings.priceStep ?? 0)}
                    onChange={(e) => onUpdateSettings({ priceStep: Number(e.target.value) })}
                    style={{
                      background: appTheme === 'light' ? '#F8FAFC' : '#131722',
                      color: 'inherit',
                      border: '1px solid #343C4E',
                      borderRadius: 4,
                      padding: '3px 6px',
                      fontSize: 11,
                    }}
                  >
                    <option value="0">Auto</option>
                    <option value="-1">Native (Tick)</option>
                    <option value="1">1</option>
                    <option value="5">5</option>
                    <option value="10">10</option>
                    <option value="25">25</option>
                    <option value="50">50</option>
                  </select>
                </div>

                {/* Anti-Spoof Wall Persistence Filter */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 11 }}>Anti-Spoof Filter</span>
                  <select
                    data-testid="heatmap-select-min-wall-age"
                    value={String(settings.minWallAgeSec ?? 0)}
                    onChange={(e) => onUpdateSettings({ minWallAgeSec: Number(e.target.value) })}
                    style={{
                      background: appTheme === 'light' ? '#F8FAFC' : '#131722',
                      color: 'inherit',
                      border: '1px solid #343C4E',
                      borderRadius: 4,
                      padding: '3px 6px',
                      fontSize: 11,
                    }}
                  >
                    <option value="0">All Walls (Mark &lt;30s)</option>
                    <option value="30">Hide &lt;30s Spoofs</option>
                    <option value="120">Persistent Only (2m+)</option>
                  </select>
                </div>

                {/* Min Quantity Threshold */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontSize: 11 }}>Min Size Threshold</span>
                  <input
                    type="number"
                    data-testid="heatmap-input-min-qty"
                    min={0}
                    step={0.1}
                    value={settings.minQuantityThreshold ?? 0}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v) && v >= 0) onUpdateSettings({ minQuantityThreshold: v });
                    }}
                    style={{
                      width: 70,
                      background: appTheme === 'light' ? '#F8FAFC' : '#131722',
                      color: 'inherit',
                      border: '1px solid #343C4E',
                      borderRadius: 4,
                      padding: '3px 6px',
                      fontSize: 11,
                      textAlign: 'right',
                    }}
                  />
                </div>

                {/* Side Toggles */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 4 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', fontSize: 11 }}>
                    <input
                      type="checkbox"
                      data-testid="heatmap-toggle-bids"
                      checked={settings.showBids !== false}
                      onChange={(e) => onUpdateSettings({ showBids: e.target.checked })}
                    />
                    <span>Bids (Buys)</span>
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', fontSize: 11 }}>
                    <input
                      type="checkbox"
                      data-testid="heatmap-toggle-asks"
                      checked={settings.showAsks !== false}
                      onChange={(e) => onUpdateSettings({ showAsks: e.target.checked })}
                    />
                    <span>Asks (Sells)</span>
                  </label>
                </div>

                {/* Liquidity Walls Glow Toggle */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 2 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 11 }}>
                    <input
                      type="checkbox"
                      data-testid="heatmap-toggle-walls"
                      checked={settings.highlightLiquidityWalls !== false}
                      onChange={(e) => onUpdateSettings({ highlightLiquidityWalls: e.target.checked })}
                    />
                    <span>Highlight Liquidity Walls (Glow)</span>
                  </label>
                </div>

                {/* Heavy & Extreme Walls Only Toggle */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 2 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 11 }}>
                    <input
                      type="checkbox"
                      data-testid="heatmap-toggle-heavy-walls-only"
                      checked={settings.heavyWallsOnly !== false}
                      onChange={(e) => onUpdateSettings({ heavyWallsOnly: e.target.checked })}
                    />
                    <span>Heavy &amp; Extreme Walls Only</span>
                  </label>
                </div>

                {/* Right-to-Left (Price Axis Anchor) Toggle */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 2 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 11 }}>
                    <input
                      type="checkbox"
                      data-testid="heatmap-toggle-right-anchored"
                      checked={settings.rightAnchored !== false}
                      onChange={(e) => onUpdateSettings({ rightAnchored: e.target.checked })}
                    />
                    <span>Anchor from Right Price (Right to Left)</span>
                  </label>
                </div>

                {/* Unfilled Liquidity Only Toggle */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 2 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 11 }}>
                    <input
                      type="checkbox"
                      data-testid="heatmap-toggle-unfilled-only"
                      checked={settings.unfilledOnly !== false}
                      onChange={(e) => onUpdateSettings({ unfilledOnly: e.target.checked })}
                    />
                    <span>Unfilled Liquidity Only (Hide Broken)</span>
                  </label>
                </div>

                {/* Current Candle Only Toggle */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 2 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 11 }}>
                    <input
                      type="checkbox"
                      data-testid="heatmap-toggle-current-candle-only"
                      checked={settings.currentCandleOnly !== false}
                      onChange={(e) => onUpdateSettings({ currentCandleOnly: e.target.checked })}
                    />
                    <span>Current Candle Only</span>
                  </label>
                </div>
              </div>
            )}
          </>
        )}

        {/* Honest Unsupported / Limitation Banner (Exness Forex, quote-only feeds) */}
        {(!isSupported || heatmapData?.available === false) && (
          <div
            data-testid="heatmap-unavailable-banner"
            style={{
              position: 'absolute',
              bottom: 100,
              left: (plotBounds.left || 0) + 12,
              zIndex: 9,
              maxWidth: 460,
              padding: '7px 10px',
              borderRadius: 6,
              background: appTheme === 'light' ? 'rgba(255, 251, 235, 0.95)' : 'rgba(30, 34, 45, 0.92)',
              border: '1px solid rgba(245, 158, 11, 0.55)',
              color: appTheme === 'light' ? '#92400E' : '#FCD34D',
              fontSize: 11,
              lineHeight: 1.4,
              pointerEvents: 'none',
            }}
          >
            <strong>{selectedSymbol} Heatmap:</strong>{' '}
            {heatmapData?.reason || 'Order book heatmap is unavailable for quote-only feeds.'}
          </div>
        )}
      </>
    );
  },
);
