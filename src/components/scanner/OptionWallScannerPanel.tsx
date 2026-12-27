import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, RefreshCw, Shield, Target } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import { openNseSpotChart } from './nse-chart-helper';
import type {
  OptionWallScanItem,
  OptionWallScanResponse,
  OptionWallType,
} from '../../types/market';
import type { StrikePickerBias } from './smart-strike-engine';

export interface OptionWallScannerPanelProps {
  onPickStrikesForScript?: (
    market: 'NSE' | 'CRYPTO',
    symbol: string,
    bias: StrikePickerBias,
  ) => void;
}

type WallFilterMode = 'ALL' | OptionWallType;
type MarketScope = 'ALL' | 'NSE' | 'CRYPTO';

const WALL_FILTER_TABS: readonly { id: WallFilterMode; label: string; color: string }[] = [
  { id: 'ALL', label: 'All Walls', color: '#2962FF' },
  { id: 'OI_SUPPORT', label: 'OI Support', color: '#089981' },
  { id: 'OI_RESISTANCE', label: 'OI Resistance', color: '#F23645' },
  { id: 'GEX_PUT_WALL', label: 'GEX Put Wall', color: '#10B981' },
  { id: 'GEX_CALL_WALL', label: 'GEX Call Wall', color: '#F59E0B' },
];

const TOLERANCE_OPTIONS: readonly { val: number; label: string }[] = [
  { val: 0.5, label: '±0.5%' },
  { val: 1.0, label: '±1.0%' },
  { val: 2.0, label: '±2.0%' },
  { val: 5.0, label: '±5.0%' },
];

function formatPrice(val: number | null | undefined, market: 'NSE' | 'CRYPTO'): string {
  if (val === undefined || val === null || !Number.isFinite(val) || val <= 0) return '--';
  const cur = market === 'NSE' ? '₹' : '$';
  const digits = val >= 1000 ? 0 : val >= 100 ? 2 : 2;
  return `${cur}${val.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function wallColor(type: OptionWallType | null | undefined): string {
  switch (type) {
    case 'OI_SUPPORT':
      return '#089981';
    case 'OI_RESISTANCE':
      return '#F23645';
    case 'GEX_PUT_WALL':
      return '#10B981';
    case 'GEX_CALL_WALL':
      return '#F59E0B';
    default:
      return '#848E9C';
  }
}

export const OptionWallScannerPanel: React.FC<OptionWallScannerPanelProps> = React.memo(({
  onPickStrikesForScript,
}) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const addChartTab = useAppStore((s) => s.addChartTab);
  const setActiveWorkspace = useAppStore((s) => s.setActiveWorkspace);
  const setOptionChainUnderlying = useAppStore((s) => s.setOptionChainUnderlying);
  const setOptionChainProvider = useAppStore((s) => s.setOptionChainProvider);
  const setOptionChainExpiry = useAppStore((s) => s.setOptionChainExpiry);
  const { market, wallFilter, thresholdPct, onlyMatched } = useAppStore(
    (s) => s.scannerPreferences.optionWalls,
  );
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [scanData, setScanData] = useState<OptionWallScanResponse | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const scanReqIdRef = useRef(0);
  const isMountedRef = useRef(true);
  const thresholdPctRef = useRef(thresholdPct);
  thresholdPctRef.current = thresholdPct;
  const wallFilterRef = useRef(wallFilter);
  wallFilterRef.current = wallFilter;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const colors = useMemo(
    () => ({
      bg: isDark ? '#0F131D' : '#FFFFFF',
      cardBg: isDark ? '#151A28' : '#F8FAFC',
      headerBg: isDark ? 'rgba(0, 0, 0, 0.18)' : '#F1F5F9',
      border: isDark ? 'rgba(255, 255, 255, 0.09)' : '#E2E8F0',
      text: isDark ? '#E1E3E6' : '#0F172A',
      subText: isDark ? '#848E9C' : '#64748B',
      inputBg: isDark ? '#0B0E14' : '#FFFFFF',
    }),
    [isDark],
  );

  const runWallScan = useCallback(
    async (
      tgtMarket: MarketScope,
      tgtThreshold: number,
      tgtFilter: WallFilterMode,
      forceRefresh = false,
    ) => {
      const reqId = ++scanReqIdRef.current;
      setIsScanning(true);
      setScanError(null);
      try {
        const res = await backendClient.fetchOptionWallScan({
          market: tgtMarket,
          thresholdPct: tgtThreshold,
          wallFilter: tgtFilter,
          ...(forceRefresh ? { forceRefresh: true } : {}),
        });
        if (!isMountedRef.current || reqId !== scanReqIdRef.current) return;
        setScanData(res);
      } catch (err) {
        if (!isMountedRef.current || reqId !== scanReqIdRef.current) return;
        setScanError(err instanceof Error ? err.message : 'Unable to scan option walls.');
      } finally {
        if (isMountedRef.current && reqId === scanReqIdRef.current) {
          setIsScanning(false);
        }
      }
    },
    [],
  );

  // Only re-fetch across network when market scope changes (filter & threshold re-score client-side in O(N))
  useEffect(() => {
    void runWallScan(market, thresholdPctRef.current, wallFilterRef.current);
  }, [market, runWallScan]);

  const { visibleRows, displaySummary } = useMemo(() => {
    const raw = scanData?.results ?? [];
    if (raw.length === 0) {
      return { visibleRows: [], displaySummary: scanData?.summary ?? null };
    }

    const atLimit = Math.min(0.35, thresholdPct * 0.4);
    const rescored: OptionWallScanItem[] = raw.map((item) => {
      const sourceWalls =
        Array.isArray(item.allWalls) && item.allWalls.length > 0
          ? item.allWalls
          : item.matchedWalls ?? [];
      if (sourceWalls.length === 0) return item;

      const typedWalls =
        wallFilter === 'ALL'
          ? sourceWalls
          : sourceWalls.filter((w) => w.type === wallFilter);
      const sortedWalls = [...typedWalls].sort(
        (a, b) =>
          (Number.isFinite(a.distancePct) ? a.distancePct : 999) -
          (Number.isFinite(b.distancePct) ? b.distancePct : 999),
      );
      const matchedWalls = sortedWalls.filter(
        (w) => Number.isFinite(w.distancePct) && w.distancePct <= thresholdPct,
      );
      const nearest = sortedWalls[0] ?? null;

      let proximityStatus: OptionWallScanItem['proximityStatus'] = 'WATCH';
      if (nearest && Number.isFinite(nearest.distancePct) && nearest.distancePct <= atLimit) {
        proximityStatus = 'AT_WALL';
      } else if (matchedWalls.length > 0) {
        proximityStatus = 'NEAR_WALL';
      }

      return {
        ...item,
        nearestWallType: nearest?.type ?? null,
        nearestWallLabel: nearest?.label ?? null,
        nearestWallStrike: nearest?.strike ?? null,
        nearestDistancePct:
          nearest && Number.isFinite(nearest.distancePct) ? nearest.distancePct : null,
        proximityStatus,
        matchedWalls,
      };
    });

    rescored.sort((a, b) => {
      const rank = (s: OptionWallScanItem['proximityStatus']) =>
        s === 'AT_WALL' ? 0 : s === 'NEAR_WALL' ? 1 : 2;
      const rDiff = rank(a.proximityStatus) - rank(b.proximityStatus);
      if (rDiff !== 0) return rDiff;
      const da = Number.isFinite(a.nearestDistancePct) ? (a.nearestDistancePct as number) : 999;
      const db = Number.isFinite(b.nearestDistancePct) ? (b.nearestDistancePct as number) : 999;
      return da - db;
    });

    const summary = {
      scannedCount: scanData?.summary?.scannedCount ?? rescored.length,
      matchedCount: rescored.filter((r) => r.proximityStatus !== 'WATCH').length,
      atOiSupport: rescored.filter((r) => r.matchedWalls.some((w) => w.type === 'OI_SUPPORT')).length,
      atOiResistance: rescored.filter((r) => r.matchedWalls.some((w) => w.type === 'OI_RESISTANCE')).length,
      atGexPutWall: rescored.filter((r) => r.matchedWalls.some((w) => w.type === 'GEX_PUT_WALL')).length,
      atGexCallWall: rescored.filter((r) => r.matchedWalls.some((w) => w.type === 'GEX_CALL_WALL')).length,
    };

    const filtered = onlyMatched
      ? rescored.filter((r) => r.proximityStatus !== 'WATCH')
      : rescored;

    return { visibleRows: filtered, displaySummary: summary };
  }, [scanData, wallFilter, thresholdPct, onlyMatched]);

  const handleOpenChart = (item: OptionWallScanItem) => {
    const clean = item.underlying.toUpperCase();
    if (item.market === 'NSE') {
      openNseSpotChart(clean, { timeframe: '5m' });
      return;
    }
    const allInstruments = useAppStore.getState().instruments;
    const spotCandidates = allInstruments.filter((i) => {
      const prod = (i.productType || '').toUpperCase();
      const cat = (i.assetCategory || '').toUpperCase();
      if (prod === 'OPTIONS' || prod === 'FUTURES' || cat === 'OPTIONS') return false;
      const prov = (i.dataProvider || '').toUpperCase();
      return prov === 'BINANCE' || prov === 'BINANCE_SPOT' || prov === 'COINDCX' || prov === 'COINDCX_SPOT';
    });
    const matched =
      spotCandidates.find((i) => i.symbol.toUpperCase() === `${clean}USDT`) ??
      spotCandidates.find(
        (i) =>
          (i.baseCurrency || '').toUpperCase() === clean &&
          (i.quoteCurrency || '').toUpperCase() === 'USDT',
      ) ??
      spotCandidates.find((i) => i.symbol.toUpperCase() === `${clean}USD`);
    const instId = matched?.id || `BINANCE_SPOT:${clean}USDT`;
    const matchedProv = (matched?.dataProvider || '').toUpperCase();
    const resolvedExchange: 'FYERS' | 'BINANCE' | 'COINDCX' =
      matchedProv.startsWith('COINDCX')
        ? 'COINDCX'
        : 'BINANCE';
    addChartTab({
      symbol: matched?.symbol || `${clean}USDT`,
      instrumentId: instId,
      title: `${clean} · 5m`,
      timeframe: '5m',
      chartType: 'candlestick',
      exchange: resolvedExchange,
    });
    setActiveWorkspace('chart');
  };

  const handleOpenChain = (item: OptionWallScanItem) => {
    const provUpper = (item.provider || '').toUpperCase();
    const resolvedProvider: 'NSE' | 'FYERS' | 'COINDCX' =
      item.market === 'NSE'
        ? provUpper === 'FYERS'
          ? 'FYERS'
          : 'NSE'
        : 'COINDCX';
    // Bypass setActiveWorkspace('options') chart-NSE auto-inference by opening/focusing an explicit option-chain tab!
    setOptionChainProvider(resolvedProvider);
    setOptionChainUnderlying(item.underlying);
    setOptionChainExpiry(item.selectedExpiry || '');
    const store = useAppStore.getState();
    const existingOptTab = store.chartTabs.find(
      (t) =>
        t.tabType === 'option-chain' &&
        (t.optionChainUnderlying || '').toUpperCase() === item.underlying.toUpperCase() &&
        (t.optionChainProvider || '') === resolvedProvider,
    );
    if (existingOptTab) {
      store.setActiveChartTab(existingOptTab.id);
      if (item.selectedExpiry) {
        setOptionChainExpiry(item.selectedExpiry);
      }
    } else {
      addChartTab({
        tabType: 'option-chain',
        symbol: item.underlying,
        instrumentId: `OPTION:${item.underlying}`,
        title: `Option Chain · ${item.underlying}`,
        timeframe: '1m',
        chartType: 'candlestick',
        optionChainUnderlying: item.underlying,
        optionChainProvider: resolvedProvider,
      });
      if (item.selectedExpiry) {
        setOptionChainExpiry(item.selectedExpiry);
      }
    }
  };

  return (
    <div
      data-testid="option-wall-scanner-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        background: colors.bg,
        overflow: 'hidden',
      }}
    >
      {/* Header & Controls */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: '12px 16px',
          borderBottom: `1px solid ${colors.border}`,
          background: colors.headerBg,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Shield size={16} color="#2962FF" />
            <span style={{ fontSize: 13.5, fontWeight: 700, color: colors.text }}>
              Option Chain OI & GEX Wall Scanner
            </span>
            <span style={{ fontSize: 11, color: colors.subText }}>
              Finds NSE & Crypto scripts near OI Support/Resistance & GEX Call/Put Walls
            </span>
          </div>

          <button
            type="button"
            data-testid="ows-scan-btn"
            onClick={() => void runWallScan(market, thresholdPct, wallFilter, true)}
            disabled={isScanning}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 11px',
              borderRadius: 6,
              border: 'none',
              background: '#2962FF',
              color: '#FFFFFF',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: isScanning ? 'wait' : 'pointer',
              opacity: isScanning ? 0.7 : 1,
            }}
          >
            <RefreshCw size={12} />
            <span>{isScanning ? 'Scanning Chains...' : 'Scan Chains'}</span>
          </button>
        </div>

        {/* Filters Row */}
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          {/* Market Scope */}
          <div
            style={{
              display: 'inline-flex',
              padding: 2,
              borderRadius: 7,
              border: `1px solid ${colors.border}`,
              background: colors.inputBg,
              gap: 2,
            }}
          >
            {(
              [
                { id: 'ALL', label: 'NSE + BTC' },
                { id: 'NSE', label: 'NSE Only' },
                { id: 'CRYPTO', label: 'Crypto' },
              ] as const
            ).map((m) => {
              const active = market === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`ows-market-${m.id}`}
                  onClick={() => updateScannerPreferences({ optionWalls: { market: m.id } })}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 5,
                    border: 'none',
                    background: active ? '#2962FF' : 'transparent',
                    color: active ? '#FFFFFF' : colors.subText,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          {/* Wall Filter Pills */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {WALL_FILTER_TABS.map((wf) => {
              const active = wallFilter === wf.id;
              return (
                <button
                  key={wf.id}
                  type="button"
                  data-testid={`ows-filter-${wf.id}`}
                  onClick={() => updateScannerPreferences({ optionWalls: { wallFilter: wf.id } })}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 6,
                    border: `1px solid ${active ? wf.color : colors.border}`,
                    background: active ? `${wf.color}22` : colors.inputBg,
                    color: active ? wf.color : colors.text,
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {wf.label}
                </button>
              );
            })}
          </div>

          {/* Proximity Tolerance */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 11, color: colors.subText, fontWeight: 600 }}>Zone:</span>
            {TOLERANCE_OPTIONS.map((t) => {
              const active = thresholdPct === t.val;
              return (
                <button
                  key={t.val}
                  type="button"
                  data-testid={`ows-tolerance-${t.val}`}
                  onClick={() => updateScannerPreferences({ optionWalls: { thresholdPct: t.val } })}
                  style={{
                    padding: '4px 8px',
                    borderRadius: 5,
                    border: `1px solid ${active ? '#2962FF' : colors.border}`,
                    background: active ? '#2962FF' : colors.inputBg,
                    color: active ? '#FFFFFF' : colors.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            data-testid="ows-only-matched-toggle"
            onClick={() => updateScannerPreferences({ optionWalls: { onlyMatched: !onlyMatched } })}
            style={{
              padding: '4px 9px',
              borderRadius: 6,
              border: `1px solid ${onlyMatched ? '#089981' : colors.border}`,
              background: onlyMatched ? 'rgba(8, 153, 129, 0.16)' : colors.inputBg,
              color: onlyMatched ? '#089981' : colors.text,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {onlyMatched ? 'Near Wall Only ✓' : 'Show All Scanned'}
          </button>
        </div>

        {/* Summary KPI Strip */}
        {displaySummary && (
          <div
            data-testid="ows-summary-strip"
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 14,
              fontSize: 11.5,
              color: colors.subText,
            }}
          >
            <span>
              Scanned: <strong style={{ color: colors.text }}>{displaySummary.scannedCount}</strong>
            </span>
            <span>
              Near Wall (±{thresholdPct}%):{' '}
              <strong style={{ color: '#2962FF' }}>{displaySummary.matchedCount}</strong>
            </span>
            <span>
              OI Support:{' '}
              <strong style={{ color: '#089981' }}>{displaySummary.atOiSupport}</strong>
            </span>
            <span>
              OI Resistance:{' '}
              <strong style={{ color: '#F23645' }}>{displaySummary.atOiResistance}</strong>
            </span>
            <span>
              GEX Put Wall:{' '}
              <strong style={{ color: '#10B981' }}>{displaySummary.atGexPutWall}</strong>
            </span>
            <span>
              GEX Call Wall:{' '}
              <strong style={{ color: '#F59E0B' }}>{displaySummary.atGexCallWall}</strong>
            </span>
          </div>
        )}
      </div>

      {/* Results Table */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '16px 16px 22px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
        {(scanError || scanData?.error) && (
          <div
            data-testid="ows-error"
            style={{
              padding: '9px 14px',
              borderRadius: 8,
              border: '1px solid #F23645',
              background: 'rgba(242, 54, 69, 0.12)',
              color: isDark ? '#FF8A80' : '#B91C1C',
              fontSize: 12,
            }}
          >
            {scanError || scanData?.error}
          </div>
        )}

        {visibleRows.length === 0 ? (
          <div
            data-testid="ows-empty-state"
            style={{
              padding: '36px 20px',
              textAlign: 'center',
              borderRadius: 10,
              border: `1px dashed ${colors.border}`,
              color: colors.subText,
              fontSize: 12.5,
            }}
          >
            {isScanning
              ? 'Scanning NSE & Crypto option chains for OI Support/Resistance & GEX Walls...'
              : 'No scripts currently match this proximity threshold. Try expanding Zone tolerance (±2% / ±5%) or turning off "Near Wall Only".'}
          </div>
        ) : (
          <div
            data-testid="ows-results-table"
            style={{
              borderRadius: 10,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1.1fr 95px 1.35fr 105px 105px 105px 105px 168px',
                gap: 8,
                padding: '9px 14px',
                fontSize: 10.5,
                fontWeight: 700,
                color: colors.subText,
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
                borderBottom: `1px solid ${colors.border}`,
                background: colors.headerBg,
              }}
            >
              <span>Script</span>
              <span>Spot</span>
              <span>Nearest / Matched Wall</span>
              <span>OI Support</span>
              <span>OI Resist</span>
              <span>GEX Put</span>
              <span>GEX Call</span>
              <span style={{ textAlign: 'right' }}>Actions</span>
            </div>

            {visibleRows.map((item) => {
              const badgeColor = wallColor(item.nearestWallType);
              const isNear = item.proximityStatus !== 'WATCH';
              const isBullWall =
                item.nearestWallType === 'OI_SUPPORT' || item.nearestWallType === 'GEX_PUT_WALL';

              return (
                <div
                  key={`${item.market}-${item.underlying}`}
                  data-testid={`ows-row-${item.underlying}`}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1.1fr 95px 1.35fr 105px 105px 105px 105px 168px',
                    gap: 8,
                    alignItems: 'center',
                    padding: '10px 14px',
                    fontSize: 12,
                    borderBottom: `1px solid ${colors.border}`,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <strong style={{ color: colors.text }}>{item.underlying}</strong>
                      <span
                        style={{
                          fontSize: 9.5,
                          fontWeight: 700,
                          padding: '1px 5px',
                          borderRadius: 3,
                          background: colors.headerBg,
                          color: colors.subText,
                        }}
                      >
                        {item.market}
                      </span>
                    </div>
                    <span style={{ fontSize: 10, color: colors.subText }}>
                      PCR {Number.isFinite(item.pcrRatio) ? item.pcrRatio.toFixed(2) : '--'}
                      {item.selectedExpiry ? ` · ${item.selectedExpiry}` : ''}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    <strong style={{ color: colors.text }}>
                      {formatPrice(item.spotPrice, item.market)}
                    </strong>
                    <span
                      style={{
                        fontSize: 10,
                        color: item.spotChange24hPct >= 0 ? '#089981' : '#F23645',
                        fontWeight: 600,
                      }}
                    >
                      {Number.isFinite(item.spotChange24hPct)
                        ? `${item.spotChange24hPct >= 0 ? '+' : ''}${item.spotChange24hPct.toFixed(2)}%`
                        : '--'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span
                        data-testid={`ows-wall-badge-${item.underlying}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 7px',
                          borderRadius: 4,
                          fontSize: 10.5,
                          fontWeight: 700,
                          background: isNear ? `${badgeColor}22` : colors.headerBg,
                          color: isNear ? badgeColor : colors.subText,
                          border: `1px solid ${isNear ? `${badgeColor}55` : colors.border}`,
                        }}
                      >
                        <Target size={11} />
                        {item.nearestWallType && item.nearestWallLabel
                          ? `${item.nearestWallLabel} (${item.nearestWallStrike ?? '--'})`
                          : 'No matching wall'}
                      </span>
                    </div>
                    <span style={{ fontSize: 10.5, color: isNear ? badgeColor : colors.subText, fontWeight: 600 }}>
                      {(() => {
                        const dStr =
                          item.nearestDistancePct !== null && Number.isFinite(item.nearestDistancePct)
                            ? item.nearestDistancePct.toFixed(2)
                            : '--';
                        return item.proximityStatus === 'AT_WALL'
                          ? `AT WALL (${dStr}%)`
                          : item.proximityStatus === 'NEAR_WALL'
                            ? `NEAR WALL (${dStr}%)`
                            : `${dStr}% away`;
                      })()}
                    </span>
                  </div>

                  <span style={{ fontWeight: 600, color: '#089981' }}>
                    {formatPrice(item.oiSupportStrike, item.market)}
                  </span>
                  <span style={{ fontWeight: 600, color: '#F23645' }}>
                    {formatPrice(item.oiResistanceStrike, item.market)}
                  </span>
                  <span style={{ fontWeight: 600, color: '#10B981' }}>
                    {formatPrice(item.gexPutWallStrike, item.market)}
                  </span>
                  <span style={{ fontWeight: 600, color: '#F59E0B' }}>
                    {formatPrice(item.gexCallWallStrike, item.market)}
                  </span>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4 }}>
                    {onPickStrikesForScript && (
                      <button
                        type="button"
                        data-testid={`ows-strikes-${item.underlying}`}
                        title={`Pick ${isBullWall ? 'Bullish CE' : 'Bearish PE'} strike for ${item.underlying}`}
                        onClick={() =>
                          onPickStrikesForScript(
                            item.market,
                            item.underlying,
                            isBullWall ? 'BULLISH_BUY' : 'BEARISH_BUY',
                          )
                        }
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          padding: '4px 6px',
                          borderRadius: 5,
                          border: `1px solid ${colors.border}`,
                          background: colors.inputBg,
                          color: '#2962FF',
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        <Crosshair size={11} />
                        <span>Strikes</span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid={`ows-chart-${item.underlying}`}
                      onClick={() => handleOpenChart(item)}
                      style={{
                        padding: '4px 6px',
                        borderRadius: 5,
                        border: `1px solid ${colors.border}`,
                        background: colors.inputBg,
                        color: colors.text,
                        fontSize: 10.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Chart
                    </button>
                    <button
                      type="button"
                      data-testid={`ows-chain-${item.underlying}`}
                      onClick={() => handleOpenChain(item)}
                      style={{
                        padding: '4px 6px',
                        borderRadius: 5,
                        border: `1px solid ${colors.border}`,
                        background: colors.inputBg,
                        color: colors.text,
                        fontSize: 10.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Chain
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        </div>
      </div>
    </div>
  );
});
