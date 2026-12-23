import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { CandlestickChartController } from '../chart-engine/CandlestickChartController';
import { InstitutionalVolumeBubbleOverlay } from '../components/chart/InstitutionalVolumeBubbleOverlay';
import { fetchCloudFootprintArchive } from '../services/cloudTickArchiveClient';
import type {
  AppThemeId,
  AssetCategory,
  CanonicalCandle,
  FootprintCandle,
  InstitutionalVolumeBubbleSettings,
  Instrument,
  Timeframe,
} from '../types/market';
import { isForexInstrument } from '../utils/orderflowTarget';
import type { MobileSymbolEntry } from './mobileMarketFeed';

export interface MobileVolumeBubbleOverlayProps {
  controller: CandlestickChartController | null;
  candles: CanonicalCandle[];
  activeSymbol: MobileSymbolEntry;
  timeframe: Timeframe;
  settings: InstitutionalVolumeBubbleSettings;
  appTheme: AppThemeId;
  /** Optional preloaded cloud footprint bars (for tests / SSR) */
  initialCloudFootprint?: readonly FootprintCandle[];
}

function mapMobileSymbolToInstrument(entry: MobileSymbolEntry): Instrument {
  const assetCategory: AssetCategory =
    entry.productType === 'OPTIONS'
      ? 'OPTIONS'
      : entry.productType === 'INDEX'
        ? 'INDEX'
        : entry.category === 'FOREX' || entry.category === 'METALS' || entry.provider === 'EXNESS_API'
          ? 'FOREX'
          : entry.category === 'INDIAN' || entry.provider === 'FYERS' || entry.provider === 'NSE'
            ? 'STOCK'
            : 'CRYPTO';

  const dataProvider =
    entry.provider === 'NSE'
      ? 'FYERS'
      : entry.provider === 'DERIBIT'
        ? 'BINANCE_FUTURES'
        : entry.provider;

  const quoteCurrency =
    assetCategory === 'STOCK' || entry.provider === 'FYERS' || entry.provider === 'NSE'
      ? 'INR'
      : entry.symbol.endsWith('USDT')
        ? 'USDT'
        : 'USD';

  return {
    id: entry.id,
    symbol: entry.symbol,
    displayName: entry.displayName,
    assetCategory,
    baseCurrency: entry.symbol,
    quoteCurrency,
    dataProvider,
    productType: entry.productType,
    pricePrecision: entry.pricePrecision,
    pipSize: entry.pipSize,
    isActive: true,
    feedStatus: 'LIVE',
  };
}

export const MobileVolumeBubbleOverlay: React.FC<MobileVolumeBubbleOverlayProps> = memo(
  function MobileVolumeBubbleOverlay({
    controller,
    candles,
    activeSymbol,
    timeframe,
    settings,
    appTheme,
    initialCloudFootprint,
  }) {
    const controllerRef = useRef<CandlestickChartController | null>(controller);
    controllerRef.current = controller;

    const footprintCandlesMapRef = useRef<Map<number, FootprintCandle>>(new Map());
    const [footprintVersion, setFootprintVersion] = useState(0);
    const [plotBounds, setPlotBounds] = useState<{ left: number; top: number; width: number; height: number }>(() => {
      if (!controller) return { left: 0, top: 0, width: 0, height: 0 };
      const b = controller.getPlotAreaBounds();
      return {
        left: Math.round(b.left),
        top: Math.round(b.top),
        width: Math.round(b.width),
        height: Math.round(b.height),
      };
    });

    const isEnabled = Boolean(settings.enabled && !settings.hidden);

    const instrument = useMemo(() => mapMobileSymbolToInstrument(activeSymbol), [activeSymbol]);

    const isForex = useMemo(() => {
      if (isForexInstrument(instrument, activeSymbol.id)) return true;
      const prov = String(activeSymbol.provider || '').toUpperCase();
      return prov === 'EXNESS_API';
    }, [instrument, activeSymbol.id, activeSymbol.provider]);

    // Guard against one-frame symbol/candle mismatch right after symbol or timeframe switch
    const seriesCandles = useMemo(() => {
      if (candles.length === 0) return candles;
      const sample = candles[candles.length - 1];
      const matchesSymbol =
        !sample.instrumentId ||
        sample.instrumentId.toUpperCase() === activeSymbol.id.toUpperCase() ||
        sample.symbol.toUpperCase() === activeSymbol.symbol.toUpperCase();
      const matchesTf = !sample.timeframe || sample.timeframe === timeframe;
      return matchesSymbol && matchesTf ? candles : [];
    }, [candles, activeSymbol.id, activeSymbol.symbol, timeframe]);

    // Sync plotBounds via ResizeObserver + window resize (avoids running setPlotBounds on every 60Hz paint/range frame)
    useEffect(() => {
      if (!controller || !isEnabled) return;
      const syncBounds = () => {
        const b = controller.getPlotAreaBounds();
        const nextL = Math.round(b.left);
        const nextT = Math.round(b.top);
        const nextW = Math.round(b.width);
        const nextH = Math.round(b.height);
        setPlotBounds((prev) =>
          prev.left === nextL && prev.top === nextT && prev.width === nextW && prev.height === nextH
            ? prev
            : { left: nextL, top: nextT, width: nextW, height: nextH },
        );
      };

      syncBounds();
      let ro: ResizeObserver | null = null;
      const hostEl = controller.getChartContainerElement?.();
      if (typeof ResizeObserver !== 'undefined' && hostEl) {
        ro = new ResizeObserver(syncBounds);
        ro.observe(hostEl);
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', syncBounds, { passive: true });
      }
      return () => {
        ro?.disconnect();
        if (typeof window !== 'undefined') {
          window.removeEventListener('resize', syncBounds);
        }
      };
    }, [controller, isEnabled]);

    // Hydrate optional 30-day Cloud Footprint Archive for Tier 1 Crypto symbols (exact price-level anchors)
    const fpOwnerKey = `${activeSymbol.id}::${timeframe}`;
    const hasSeriesCandles = seriesCandles.length > 0;
    useEffect(() => {
      footprintCandlesMapRef.current = new Map();
      if (initialCloudFootprint && initialCloudFootprint.length > 0) {
        const map = new Map<number, FootprintCandle>();
        for (const bar of initialCloudFootprint) {
          map.set(bar.candleOpenMs, bar);
        }
        footprintCandlesMapRef.current = map;
        setFootprintVersion((v) => v + 1);
        return;
      }
      setFootprintVersion((v) => v + 1);
      if (!isEnabled || isForex || !activeSymbol.id || !hasSeriesCandles) return;

      const ac = new AbortController();
      const latestMs = seriesCandles[seriesCandles.length - 1]?.openTimeMs ?? Date.now();
      const earliestMs = seriesCandles[0]?.openTimeMs ?? latestMs - 7 * 86_400_000;
      void fetchCloudFootprintArchive({
        instrumentId: activeSymbol.id,
        timeframe,
        startTimeMs: earliestMs,
        endTimeMs: latestMs + 60_000,
        limit: 200,
        signal: ac.signal,
      })
        .then((res) => {
          if (ac.signal.aborted || !res?.candles?.length) return;
          const map = new Map<number, FootprintCandle>();
          for (const bar of res.candles) {
            map.set(bar.candleOpenMs, bar);
          }
          footprintCandlesMapRef.current = map;
          setFootprintVersion((v) => v + 1);
        })
        .catch(() => {
          // Safe fallback: engine automatically uses real Binance buyVolume/sellVolume or OHLC Effort
        });
      return () => ac.abort();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
      isEnabled,
      isForex,
      fpOwnerKey,
      hasSeriesCandles,
      initialCloudFootprint,
    ]);

    if (!isEnabled || !controller || plotBounds.width <= 10 || plotBounds.height <= 10) {
      return null;
    }

    return (
      <InstitutionalVolumeBubbleOverlay
        controllerRef={controllerRef}
        plotBounds={plotBounds}
        candles={seriesCandles}
        footprintCandlesMapRef={footprintCandlesMapRef}
        footprintVersion={footprintVersion}
        instrument={instrument}
        settings={settings}
        appTheme={appTheme}
        timeframe={timeframe}
      />
    );
  },
);
