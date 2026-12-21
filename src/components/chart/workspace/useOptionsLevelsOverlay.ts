import React, { useEffect, useRef, useState } from 'react';
import { CandlestickChartController } from '../../../chart-engine';
import { backendClient } from '../../../services/backend-client';
import {
  isIndianOptionUnderlying,
  isOptionSymbolLike,
  normalizeOptionUnderlyingKey,
} from '../../../services/trading/OptionPricingEngine';
import type { CanonicalCandle, ChartSettings, Instrument } from '../../../types/market';
import type {
  PlotBounds,
  OptionsLevelsData,
  RenderedOiLevels,
  RenderedGexLevels,
} from './drawingRenderTypes';

export interface UseOptionsLevelsOverlayParams {
  effectiveCandlesRef: React.MutableRefObject<CanonicalCandle[]>;
  chartSettings: ChartSettings;
  selectedSymbol: string;
  effectiveInstrumentId: string | undefined;
  activeInstrument: Instrument | undefined;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  plotBounds: PlotBounds;
}

export function useOptionsLevelsOverlay(params: UseOptionsLevelsOverlayParams): {
  optionsLevelsData: OptionsLevelsData | null;
  computeRenderedOiLevels: () => RenderedOiLevels | null;
  computeRenderedGexLevels: () => RenderedGexLevels | null;
} {
  const {
    effectiveCandlesRef,
    chartSettings,
    selectedSymbol,
    effectiveInstrumentId,
    activeInstrument,
    controllerRef,
    plotBounds,
  } = params;

  const optionsRequestIdRef = useRef<number>(0);
  const prevOptionsSymbolRef = useRef<string | null>(null);
  const prevOptionsProviderRef = useRef<string | null>(null);

  const [optionsLevelsData, setOptionsLevelsData] = useState<{
    status: 'LIVE' | 'DELAYED' | 'STALE' | 'UNKNOWN_FRESHNESS' | 'PARTIAL' | 'UNAVAILABLE' | 'INVALID' | 'MODELLED';
    statusReason: string | null;
    isStale: boolean;
    provider: string;
    oiStatus?: string;
    oiDelayHours?: number | null;
    gexStatus?: string;
    callWallStrike: number | null;
    callWallOi: number;
    putWallStrike: number | null;
    putWallOi: number;
    maxPainStrike: number | null;
    gammaFlipStrike: number | null;
    callGammaWallStrike: number | null;
    putGammaWallStrike: number | null;
    netGexUsd: number;
    underlying: string;
    updatedAt: number;
  } | null>(null);

  useEffect(() => {
    if (
      (!chartSettings.showOiLevels && !chartSettings.showGexLevels) ||
      isOptionSymbolLike(selectedSymbol, effectiveInstrumentId)
    ) {
      setOptionsLevelsData(null);
      return;
    }

    let isMounted = true;
    const cleanUnd = normalizeOptionUnderlyingKey(selectedSymbol || 'BTC') || 'BTC';
    const provider = activeInstrument?.dataProvider || 'BINANCE';
    const currentSymbol = selectedSymbol;

    // DEF-OI-01: Immediately reset previous symbol's OI state and levels when symbol or provider changes
    const symbolOrProviderChanged =
      prevOptionsSymbolRef.current !== cleanUnd || prevOptionsProviderRef.current !== provider;
    if (symbolOrProviderChanged) {
      setOptionsLevelsData(null);
      prevOptionsSymbolRef.current = cleanUnd;
      prevOptionsProviderRef.current = provider;
    }

    // Track in-flight poll + per-call request ID so slow older polls can never overwrite newer ones
    let pollInFlight = false;
    ++optionsRequestIdRef.current;

    const fetchOptionsData = async () => {
      if (pollInFlight) return;
      pollInFlight = true;
      const currentReqId = ++optionsRequestIdRef.current;
      try {
        const candles = effectiveCandlesRef.current;
        const spot = candles && candles.length > 0 ? candles[candles.length - 1].close : undefined;
        // Chart OI & GEX levels use NSE for Indian symbols/brokers and CoinDCX for crypto venues
        const provUpper = provider.toUpperCase();
        const isIndianChart =
          isIndianOptionUnderlying(cleanUnd) ||
          provUpper === 'FYERS' ||
          provUpper === 'NSE' ||
          activeInstrument?.assetCategory === 'INDEX';
        const targetOptionsProvider = isIndianChart ? 'NSE' : 'COINDCX';
        const res = await backendClient.fetchOptionChain({
          underlying: cleanUnd,
          provider: targetOptionsProvider,
          spotPrice: spot,
        });

        // DEF-OI-03 & Race Guard: Discard if component unmounted, superseded by newer request, or symbol changed
        if (!isMounted || currentReqId !== optionsRequestIdRef.current || currentSymbol !== selectedSymbol || !res) {
          return;
        }

        // DEF-OI-02: Defensive Identity Assertions (Underlying and Provider)
        const resUnd = normalizeOptionUnderlyingKey(res.underlying || '');
        if (res.status !== 'UNAVAILABLE' && resUnd && resUnd !== cleanUnd) {
          console.warn(
            `[DEF-OI-02] Options chain underlying mismatch rejected: requested=${cleanUnd}, received=${res.underlying}`
          );
          setOptionsLevelsData({
            status: 'INVALID',
            statusReason: `Options chain underlying mismatch: received ${res.underlying} for chart ${cleanUnd}`,
            isStale: false,
            provider: res.provider || provider,
            oiStatus: 'INVALID',
            gexStatus: 'INVALID',
            callWallStrike: null,
            callWallOi: 0,
            putWallStrike: null,
            putWallOi: 0,
            maxPainStrike: null,
            gammaFlipStrike: null,
            callGammaWallStrike: null,
            putGammaWallStrike: null,
            netGexUsd: 0,
            underlying: res.underlying || cleanUnd,
            updatedAt: Date.now(),
          });
          return;
        }

        const provUpperNorm = provider.toUpperCase();
        const isCryptoVenue =
          provUpperNorm.startsWith('BINANCE') ||
          provUpperNorm.startsWith('COINDCX');
        const isExnessVenue = provUpperNorm === 'EXNESS' || provUpperNorm === 'EXNESS_API';
        const isIndianVenue = provUpperNorm === 'FYERS' || provUpperNorm === 'NSE';
        const allowed = isIndianVenue
          ? ['FYERS', 'NSE']
          : isCryptoVenue
            ? ['BINANCE', 'BINANCE_SPOT', 'BINANCE_FUTURES', 'COINDCX', 'COINDCX_SPOT', 'COINDCX_FUTURES']
            : isExnessVenue
              ? ['EXNESS', 'EXNESS_API', 'COINDCX', 'UNSUPPORTED']
              : [provUpperNorm, 'COINDCX', 'UNSUPPORTED', 'NONE'];
        const resProv = (res.provider || '').toUpperCase();
        if (!allowed.includes(resProv) && res.status !== 'UNAVAILABLE') {
          console.warn(
            `[DEF-OI-02] Options chain provider mismatch rejected: requested=${provider}, received=${res.provider}`
          );
          setOptionsLevelsData({
            status: 'INVALID',
            statusReason: `Options chain provider mismatch: received ${res.provider} for configured ${provider}`,
            isStale: false,
            provider: res.provider || provider,
            oiStatus: 'INVALID',
            gexStatus: 'INVALID',
            callWallStrike: null,
            callWallOi: 0,
            putWallStrike: null,
            putWallOi: 0,
            maxPainStrike: null,
            gammaFlipStrike: null,
            callGammaWallStrike: null,
            putGammaWallStrike: null,
            netGexUsd: 0,
            underlying: res.underlying || cleanUnd,
            updatedAt: Date.now(),
          });
          return;
        }

        if (res.status === 'UNAVAILABLE' || !res.strikes || res.strikes.length === 0) {
          setOptionsLevelsData({
            status: 'UNAVAILABLE',
            statusReason: res.statusReason || 'Options chain unavailable for this underlying from the configured provider.',
            isStale: false,
            provider: res.provider || provider,
            oiStatus: 'UNAVAILABLE',
            gexStatus: 'UNAVAILABLE',
            callWallStrike: null,
            callWallOi: 0,
            putWallStrike: null,
            putWallOi: 0,
            maxPainStrike: null,
            gammaFlipStrike: null,
            callGammaWallStrike: null,
            putGammaWallStrike: null,
            netGexUsd: 0,
            underlying: res.underlying || cleanUnd,
            updatedAt: Date.now(),
          });
          return;
        }

        const isNseClosingSnapshot =
          res.dataProvenance === 'EXCHANGE_REAL' &&
          String(res.statusReason || '').toLowerCase().includes('closing/off-hours');
        if ((res.status === 'STALE' || res.isStale) && !isNseClosingSnapshot) {
          setOptionsLevelsData({
            status: 'STALE',
            statusReason: 'Options chain is stale. Levels are hidden.',
            isStale: true,
            provider: res.provider || provider,
            oiStatus: 'STALE',
            gexStatus: 'STALE',
            callWallStrike: null,
            callWallOi: 0,
            putWallStrike: null,
            putWallOi: 0,
            maxPainStrike: null,
            gammaFlipStrike: null,
            callGammaWallStrike: null,
            putGammaWallStrike: null,
            netGexUsd: res.netGexUsd ?? 0,
            underlying: res.underlying || cleanUnd,
            updatedAt: Date.now(),
          });
          return;
        }

        const effectiveSpot = res.spotPrice || spot || (res.strikes[0]?.strike ?? 0);
        // Resistance: overhead strike with highest Call OI
        const overheadStrikes = res.strikes.filter((s) => s.strike >= effectiveSpot);
        const resPool = overheadStrikes.length > 0 ? overheadStrikes : res.strikes;
        const bestCall = resPool.reduce((max, curr) => (curr.call.oi > max.call.oi ? curr : max), resPool[0]);

        // Support: floor strike with highest Put OI
        const floorStrikes = res.strikes.filter((s) => s.strike <= effectiveSpot);
        const supPool = floorStrikes.length > 0 ? floorStrikes : res.strikes;
        const bestPut = supPool.reduce((max, curr) => (curr.put.oi > max.put.oi ? curr : max), supPool[0]);

        // Strictly respect mathematical engine zero-crossing and walls - NEVER arbitrary fallbacks!
        const gammaFlip = res.gammaFlipStrike ?? res.estimatedGammaFlipStrike ?? null;
        const callGammaWall = res.callGammaWallStrike ?? res.callGexWallStrike ?? null;
        const putGammaWall = res.putGammaWallStrike ?? res.putGexWallStrike ?? null;

        setOptionsLevelsData({
          status: res.status || 'DELAYED',
          statusReason: res.statusReason || null,
          isStale: false,
          provider: res.provider || provider,
          oiStatus: res.oiStatus || res.status || 'DELAYED',
          oiDelayHours: res.oiDelayHours,
          gexStatus: res.gexStatus || 'MODELLED',
          callWallStrike: bestCall && bestCall.call.oi > 0 ? bestCall.strike : null,
          callWallOi: bestCall ? bestCall.call.oi : 0,
          putWallStrike: bestPut && bestPut.put.oi > 0 ? bestPut.strike : null,
          putWallOi: bestPut ? bestPut.put.oi : 0,
          maxPainStrike: res.maxPainStrike ?? null,
          gammaFlipStrike: gammaFlip,
          callGammaWallStrike: callGammaWall,
          putGammaWallStrike: putGammaWall,
          netGexUsd: res.netGexUsd ?? 0,
          underlying: res.underlying || cleanUnd,
          updatedAt: Date.now(),
        });
      } catch (err) {
        if (!isMounted || currentReqId !== optionsRequestIdRef.current || currentSymbol !== selectedSymbol) {
          return;
        }
        console.warn('Failed to load options levels for chart:', err);
        setOptionsLevelsData({
          status: 'UNAVAILABLE',
          statusReason: 'Failed to load options levels for chart.',
          isStale: false,
          provider,
          oiStatus: 'UNAVAILABLE',
          gexStatus: 'UNAVAILABLE',
          callWallStrike: null,
          callWallOi: 0,
          putWallStrike: null,
          putWallOi: 0,
          maxPainStrike: null,
          gammaFlipStrike: null,
          callGammaWallStrike: null,
          putGammaWallStrike: null,
          netGexUsd: 0,
          underlying: cleanUnd,
          updatedAt: Date.now(),
        });
      } finally {
        pollInFlight = false;
      }
    };

    void fetchOptionsData();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchOptionsData();
    }, 15_000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [
    chartSettings.showOiLevels,
    chartSettings.showGexLevels,
    selectedSymbol,
    effectiveInstrumentId,
    activeInstrument?.dataProvider,
    activeInstrument?.assetCategory,
  ]);

  // Synchronize native chart price lines with Open Interest levels (BUG-CHART-OI-001 / Option A)
  useEffect(() => {
    controllerRef.current?.setOiLevels(optionsLevelsData, chartSettings.showOiLevels);
  }, [optionsLevelsData, chartSettings.showOiLevels]);

  const computeRenderedOiLevels = () => {
    if (!chartSettings.showOiLevels || !optionsLevelsData) {
      return null;
    }
    const cleanUnd = normalizeOptionUnderlyingKey(selectedSymbol || 'BTC') || 'BTC';
    const levelUnd = normalizeOptionUnderlyingKey(optionsLevelsData.underlying || '');
    if (optionsLevelsData.status !== 'INVALID' && levelUnd && levelUnd !== cleanUnd) {
      return null;
    }
    if (
      optionsLevelsData.status === 'UNAVAILABLE' ||
      optionsLevelsData.status === 'STALE' ||
      optionsLevelsData.status === 'INVALID'
    ) {
      return {
        status: optionsLevelsData.status,
        statusReason: optionsLevelsData.statusReason,
        callWall: { visible: false, y: null, strike: 0, oi: 0 },
        putWall: { visible: false, y: null, strike: 0, oi: 0 },
        maxPain: { visible: false, y: null, strike: 0 },
        underlying: optionsLevelsData.underlying,
      };
    }

    const ctrl = controllerRef.current;
    const resY = (ctrl && optionsLevelsData.callWallStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.callWallStrike) : null;
    const supY = (ctrl && optionsLevelsData.putWallStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.putWallStrike) : null;
    const maxPainY = (ctrl && optionsLevelsData.maxPainStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.maxPainStrike) : null;

    const height = plotBounds && plotBounds.height > 0 ? plotBounds.height : 600;
    const isResValid = resY !== null && Number.isFinite(resY) && resY >= 0 && resY <= height;
    const isSupValid = supY !== null && Number.isFinite(supY) && supY >= 0 && supY <= height;
    const isMaxPainValid = maxPainY !== null && Number.isFinite(maxPainY) && maxPainY >= 0 && maxPainY <= height;

    return {
      status: optionsLevelsData.status,
      statusReason: optionsLevelsData.statusReason,
      callWall: {
        strike: optionsLevelsData.callWallStrike || 0,
        oi: optionsLevelsData.callWallOi,
        y: isResValid ? resY : null,
        visible: isResValid && optionsLevelsData.callWallStrike !== null,
      },
      putWall: {
        strike: optionsLevelsData.putWallStrike || 0,
        oi: optionsLevelsData.putWallOi,
        y: isSupValid ? supY : null,
        visible: isSupValid && optionsLevelsData.putWallStrike !== null,
      },
      maxPain: {
        strike: optionsLevelsData.maxPainStrike || 0,
        y: isMaxPainValid ? maxPainY : null,
        visible: isMaxPainValid && optionsLevelsData.maxPainStrike !== null,
      },
      underlying: optionsLevelsData.underlying,
    };
  };

  const computeRenderedGexLevels = () => {
    if (!chartSettings.showGexLevels || !optionsLevelsData) {
      return null;
    }
    const cleanUnd = normalizeOptionUnderlyingKey(selectedSymbol || 'BTC') || 'BTC';
    const levelUnd = normalizeOptionUnderlyingKey(optionsLevelsData.underlying || '');
    if (optionsLevelsData.status !== 'INVALID' && levelUnd && levelUnd !== cleanUnd) {
      return null;
    }
    if (
      optionsLevelsData.status === 'UNAVAILABLE' ||
      optionsLevelsData.status === 'STALE' ||
      optionsLevelsData.status === 'INVALID'
    ) {
      return {
        status: optionsLevelsData.status,
        statusReason: optionsLevelsData.statusReason,
        gammaFlip: { visible: false, y: null, strike: 0 },
        callGammaWall: { visible: false, y: null, strike: 0 },
        putGammaWall: { visible: false, y: null, strike: 0 },
        netGexUsd: optionsLevelsData.netGexUsd,
        underlying: optionsLevelsData.underlying,
      };
    }

    const ctrl = controllerRef.current;
    const flipY = (ctrl && optionsLevelsData.gammaFlipStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.gammaFlipStrike) : null;
    const callWallY = (ctrl && optionsLevelsData.callGammaWallStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.callGammaWallStrike) : null;
    const putWallY = (ctrl && optionsLevelsData.putGammaWallStrike !== null) ? ctrl.priceToCoordinate(optionsLevelsData.putGammaWallStrike) : null;

    const height = plotBounds && plotBounds.height > 0 ? plotBounds.height : 600;
    const isFlipValid = flipY !== null && Number.isFinite(flipY) && flipY >= 0 && flipY <= height;
    const isCallWallValid = callWallY !== null && Number.isFinite(callWallY) && callWallY >= 0 && callWallY <= height;
    const isPutWallValid = putWallY !== null && Number.isFinite(putWallY) && putWallY >= 0 && putWallY <= height;

    return {
      status: optionsLevelsData.status,
      statusReason: optionsLevelsData.statusReason,
      gammaFlip: {
        strike: optionsLevelsData.gammaFlipStrike || 0,
        y: isFlipValid ? flipY : null,
        visible: isFlipValid && optionsLevelsData.gammaFlipStrike !== null,
      },
      callGammaWall: {
        strike: optionsLevelsData.callGammaWallStrike || 0,
        y: isCallWallValid ? callWallY : null,
        visible: isCallWallValid && optionsLevelsData.callGammaWallStrike !== null,
      },
      putGammaWall: {
        strike: optionsLevelsData.putGammaWallStrike || 0,
        y: isPutWallValid ? putWallY : null,
        visible: isPutWallValid && optionsLevelsData.putGammaWallStrike !== null,
      },
      netGexUsd: optionsLevelsData.netGexUsd,
      underlying: optionsLevelsData.underlying,
    };
  };


  return {
    optionsLevelsData,
    computeRenderedOiLevels,
    computeRenderedGexLevels,
  };
}
