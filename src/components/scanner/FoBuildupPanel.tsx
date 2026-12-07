import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Crosshair,
  Layers,
  RefreshCw,
  Search,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  FoBuildupBucket,
  FoBuildupBucketFilter,
  FoBuildupHorizon,
  FoBuildupScanItem,
  FoBuildupScanResponse,
  FoBuildupScope,
} from '../../types/market';
import type { StrikePickerBias } from './smart-strike-engine';
import { openNseSpotChart } from './nse-chart-helper';

export interface FoBuildupPanelProps {
  onPickStrikesForSymbol?: (symbol: string, bias: StrikePickerBias) => void;
}

const BUCKET_META: Record<
  FoBuildupBucket,
  { label: string; shortTag: string; color: string; hint: string; bias: StrikePickerBias }
> = {
  LONG_BUILDUP: {
    label: 'Long Buildup',
    shortTag: 'Price ↑ + OI ↑',
    color: '#089981',
    hint: 'Fresh positional buyers entering',
    bias: 'BULLISH_BUY',
  },
  SHORT_COVERING: {
    label: 'Short Covering',
    shortTag: 'Price ↑ + OI ↓',
    color: '#2962FF',
    hint: 'Shorts unwinding / squeezing higher',
    bias: 'BULLISH_BUY',
  },
  SHORT_BUILDUP: {
    label: 'Short Buildup',
    shortTag: 'Price ↓ + OI ↑',
    color: '#F23645',
    hint: 'Aggressive short positions added',
    bias: 'BEARISH_BUY',
  },
  LONG_UNWINDING: {
    label: 'Long Unwinding',
    shortTag: 'Price ↓ + OI ↓',
    color: '#F59E0B',
    hint: 'Profit booking / long exit',
    bias: 'BEARISH_BUY',
  },
};

const HORIZON_OPTIONS: readonly FoBuildupHorizon[] = ['1D', '5D'];
const SCOPE_OPTIONS: ReadonlyArray<{ id: FoBuildupScope; label: string }> = [
  { id: 'ALL', label: 'All F&O' },
  { id: 'STOCKS', label: 'Stocks' },
  { id: 'INDICES', label: 'Indices' },
];
const BUCKET_FILTERS: ReadonlyArray<{ id: FoBuildupBucketFilter; label: string }> = [
  { id: 'ALL', label: 'All Signals' },
  { id: 'LONG_BUILDUP', label: 'Long Buildup' },
  { id: 'SHORT_COVERING', label: 'Short Covering' },
  { id: 'SHORT_BUILDUP', label: 'Short Buildup' },
  { id: 'LONG_UNWINDING', label: 'Long Unwinding' },
];

export const FoBuildupPanel: React.FC<FoBuildupPanelProps> = React.memo(({
  onPickStrikesForSymbol,
}) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const { horizon, bucketFilter, scope } = useAppStore(
    (s) => s.scannerPreferences.foBuildup,
  );
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [data, setData] = useState<FoBuildupScanResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const reqIdRef = useRef(0);
  const isMountedRef = useRef(true);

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

  const loadBuildup = useCallback(
    async (
      hz: FoBuildupHorizon,
      bf: FoBuildupBucketFilter,
      sc: FoBuildupScope,
      forceRefresh = false,
    ) => {
      const reqId = ++reqIdRef.current;
      setIsLoading(true);
      setFetchError(null);
      try {
        const res = await backendClient.fetchFoBuildupScan({
          horizon: hz,
          bucketFilter: bf,
          scope: sc,
          refresh: forceRefresh,
        });
        if (!isMountedRef.current || reqId !== reqIdRef.current) return;
        setData(res);
      } catch (err) {
        if (!isMountedRef.current || reqId !== reqIdRef.current) return;
        setFetchError(err instanceof Error ? err.message : 'Unable to load F&O Buildup scan.');
      } finally {
        if (isMountedRef.current && reqId === reqIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadBuildup(horizon, bucketFilter, scope, false);
  }, [horizon, bucketFilter, scope, loadBuildup]);

  const filteredItems = useMemo(() => {
    const items = data?.items ?? [];
    const q = searchQuery.trim().toUpperCase();
    if (!q) return items;
    return items.filter((it) => (it.symbol || '').toUpperCase().includes(q));
  }, [data?.items, searchQuery]);

  const openChart = useCallback((item: FoBuildupScanItem) => {
    openNseSpotChart(item.symbol, {
      isIndex: item.instrumentType === 'INDEX',
      timeframe: '1D',
    });
  }, []);

  const summary = data?.summary;

  return (
    <div
      data-testid="fo-buildup-panel"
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Layers size={16} color="#2962FF" />
            <span style={{ fontSize: 13.5, fontWeight: 700, color: colors.text }}>
              F&amp;O Long Buildup &amp; Short Covering Scanner
            </span>
            {data?.tradeDate && (
              <span style={{ fontSize: 11, color: colors.subText }}>
                {data.baseDate ? `${data.baseDate} → ${data.tradeDate}` : data.tradeDate}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              {HORIZON_OPTIONS.map((hz) => {
                const active = horizon === hz;
                return (
                  <button
                    key={hz}
                    type="button"
                    data-testid={`fb-horizon-${hz}`}
                    onClick={() => updateScannerPreferences({ foBuildup: { horizon: hz } })}
                    style={{
                      padding: '4px 9px',
                      borderRadius: 5,
                      border: `1px solid ${active ? '#2962FF' : colors.border}`,
                      background: active ? '#2962FF' : colors.inputBg,
                      color: active ? '#FFFFFF' : colors.text,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {hz}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              data-testid="fb-refresh-btn"
              onClick={() => void loadBuildup(horizon, bucketFilter, scope, true)}
              disabled={isLoading}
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
                cursor: isLoading ? 'wait' : 'pointer',
                opacity: isLoading ? 0.7 : 1,
              }}
            >
              <RefreshCw size={12} />
              <span>{isLoading ? 'Scanning...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Filter Row */}
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          {/* Scope Pills */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {SCOPE_OPTIONS.map((opt) => {
              const active = scope === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`fb-scope-${opt.id}`}
                  onClick={() => updateScannerPreferences({ foBuildup: { scope: opt.id } })}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 5,
                    border: `1px solid ${active ? '#2962FF' : colors.border}`,
                    background: active ? '#2962FF' : colors.inputBg,
                    color: active ? '#FFFFFF' : colors.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Bucket Pills */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {BUCKET_FILTERS.map((bf) => {
              const active = bucketFilter === bf.id;
              const col = bf.id === 'ALL' ? '#2962FF' : BUCKET_META[bf.id].color;
              return (
                <button
                  key={bf.id}
                  type="button"
                  data-testid={`fb-bucket-${bf.id}`}
                  onClick={() => updateScannerPreferences({ foBuildup: { bucketFilter: bf.id } })}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 5,
                    border: `1px solid ${active ? col : colors.border}`,
                    background: active ? `${col}22` : colors.inputBg,
                    color: active ? col : colors.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {bf.label}
                </button>
              );
            })}
          </div>

          {/* Search */}
          <div
            style={{
              marginLeft: 'auto',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 8px',
              borderRadius: 6,
              border: `1px solid ${colors.border}`,
              background: colors.inputBg,
            }}
          >
            <Search size={12} color={colors.subText} />
            <input
              type="text"
              data-testid="fb-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter script..."
              style={{
                width: 120,
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: colors.text,
                fontSize: 11.5,
              }}
            />
          </div>
        </div>
      </div>

      {/* Body */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '14px 14px 22px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
        {(fetchError || data?.statusReason) && (
          <div
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              border: `1px solid ${isDark ? 'rgba(245, 158, 11, 0.35)' : '#FCD34D'}`,
              background: isDark ? 'rgba(245, 158, 11, 0.08)' : '#FFFBEB',
              color: isDark ? '#FBBF24' : '#B45309',
              fontSize: 11.5,
            }}
          >
            {fetchError || data?.statusReason}
          </div>
        )}

        {/* 4 Summary Bucket Cards */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
            gap: 10,
          }}
        >
          {(
            [
              ['LONG_BUILDUP', summary?.longBuildupCount ?? 0],
              ['SHORT_COVERING', summary?.shortCoveringCount ?? 0],
              ['SHORT_BUILDUP', summary?.shortBuildupCount ?? 0],
              ['LONG_UNWINDING', summary?.longUnwindingCount ?? 0],
            ] as const
          ).map(([bucket, count]) => {
            const meta = BUCKET_META[bucket];
            const active = bucketFilter === bucket;
            return (
              <button
                key={bucket}
                type="button"
                data-testid={`fb-summary-${bucket}`}
                onClick={() =>
                  updateScannerPreferences({
                    foBuildup: { bucketFilter: active ? 'ALL' : bucket },
                  })
                }
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  border: `1px solid ${active ? meta.color : colors.border}`,
                  background: active ? `${meta.color}18` : colors.cardBg,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: meta.color }}>
                    {meta.label}
                  </span>
                  <span style={{ fontSize: 10, color: colors.subText }}>{meta.shortTag}</span>
                </div>
                <span style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>{count}</span>
                <span style={{ fontSize: 10, color: colors.subText }}>{meta.hint}</span>
              </button>
            );
          })}
        </div>

        {/* Scripts Table */}
        <section
          data-testid="fo-buildup-table"
          style={{
            borderRadius: 10,
            border: `1px solid ${colors.border}`,
            background: colors.cardBg,
            overflow: 'hidden',
          }}
        >
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr
                  style={{
                    color: colors.subText,
                    textAlign: 'right',
                    borderBottom: `1px solid ${colors.border}`,
                    background: colors.headerBg,
                    fontSize: 10.5,
                  }}
                >
                  <th style={{ padding: '8px 12px', textAlign: 'left' }}>Script</th>
                  <th style={{ padding: '8px 8px' }}>Spot</th>
                  <th style={{ padding: '8px 8px' }}>{horizon} Price %</th>
                  <th style={{ padding: '8px 8px' }}>Fut OI</th>
                  <th style={{ padding: '8px 8px' }}>{horizon} OI %</th>
                  <th style={{ padding: '8px 8px' }}>PCR</th>
                  <th style={{ padding: '8px 8px' }}>Turnover</th>
                  <th style={{ padding: '8px 8px', textAlign: 'left' }}>Buildup Signal</th>
                  <th style={{ padding: '8px 12px', textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ padding: 18, textAlign: 'center', color: colors.subText }}>
                      {isLoading ? 'Scanning NSE F&O Bhavcopy...' : 'No scripts match this filter.'}
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((row) => {
                    const meta = BUCKET_META[row.buildupType] ?? BUCKET_META.LONG_BUILDUP;
                    const spot = Number.isFinite(row.spotPrice) ? row.spotPrice : null;
                    const pChg = Number.isFinite(row.priceChgPct) ? row.priceChgPct : null;
                    const futOi = Number.isFinite(row.totalFutOi) ? row.totalFutOi : null;
                    const oiChg = Number.isFinite(row.oiChgPct) ? row.oiChgPct : null;
                    const pcrOi = Number.isFinite(row.pcrOi) && row.pcrOi > 0 ? row.pcrOi : null;
                    const turnoverCr = Number.isFinite(row.futTurnoverCr) ? row.futTurnoverCr : null;
                    return (
                      <tr
                        key={row.symbol}
                        data-testid={`fb-row-${row.symbol}`}
                        style={{
                          borderBottom: `1px solid ${colors.border}`,
                          textAlign: 'right',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <td style={{ padding: '8px 12px', textAlign: 'left', fontWeight: 700, color: colors.text }}>
                          {row.symbol}
                          {row.instrumentType === 'INDEX' && (
                            <span
                              style={{
                                marginLeft: 6,
                                fontSize: 9.5,
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: 'rgba(41, 98, 255, 0.16)',
                                color: '#2962FF',
                              }}
                            >
                              IDX
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '8px 8px', color: colors.text }}>
                          {spot !== null ? `₹${spot.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '--'}
                        </td>
                        <td
                          style={{
                            padding: '8px 8px',
                            fontWeight: 700,
                            color: (pChg ?? 0) >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {pChg !== null ? `${pChg > 0 ? '+' : ''}${pChg.toFixed(2)}%` : '--'}
                        </td>
                        <td style={{ padding: '8px 8px', color: colors.text }}>
                          {futOi !== null ? `${(futOi / 1e5).toFixed(2)}L` : '--'}
                        </td>
                        <td
                          style={{
                            padding: '8px 8px',
                            fontWeight: 700,
                            color: (oiChg ?? 0) >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {oiChg !== null ? `${oiChg > 0 ? '+' : ''}${oiChg.toFixed(2)}%` : '--'}
                        </td>
                        <td style={{ padding: '8px 8px', color: colors.subText }}>
                          {pcrOi !== null ? pcrOi.toFixed(2) : '--'}
                        </td>
                        <td style={{ padding: '8px 8px', color: colors.subText }}>
                          {turnoverCr !== null ? `₹${turnoverCr.toLocaleString('en-IN', { maximumFractionDigits: 0 })}Cr` : '--'}
                        </td>
                        <td style={{ padding: '8px 8px', textAlign: 'left' }}>
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: '2px 7px',
                              borderRadius: 5,
                              background: `${meta.color}20`,
                              color: meta.color,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {meta.label}
                          </span>
                        </td>
                        <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <button
                              type="button"
                              data-testid={`fb-chart-${row.symbol}`}
                              onClick={() => openChart(row)}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                padding: '3px 7px',
                                borderRadius: 5,
                                border: `1px solid ${colors.border}`,
                                background: colors.inputBg,
                                color: colors.text,
                                fontSize: 10.5,
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              <span>Chart</span>
                              <ArrowUpRight size={11} />
                            </button>
                            {onPickStrikesForSymbol && (
                              <button
                                type="button"
                                data-testid={`fb-strikes-${row.symbol}`}
                                onClick={() => onPickStrikesForSymbol(row.symbol, meta.bias)}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  padding: '3px 7px',
                                  borderRadius: 5,
                                  border: 'none',
                                  background: `${meta.color}22`,
                                  color: meta.color,
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                <Crosshair size={11} />
                                <span>Strikes</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
        </div>
      </div>
    </div>
  );
});
