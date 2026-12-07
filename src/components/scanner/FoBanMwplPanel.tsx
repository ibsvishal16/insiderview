import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Ban,
  Crosshair,
  RefreshCw,
  Search,
} from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  FoBanMwplItem,
  FoBanMwplResponse,
  FoBanSortBy,
  FoBanStatusTag,
  FoBanViewFilter,
} from '../../types/market';
import type { StrikePickerBias } from './smart-strike-engine';
import { openNseSpotChart } from './nse-chart-helper';

export interface FoBanMwplPanelProps {
  onPickStrikesForSymbol?: (symbol: string, bias: StrikePickerBias) => void;
}

const VIEW_FILTERS: ReadonlyArray<{ id: FoBanViewFilter; label: string }> = [
  { id: 'ALL_WATCHLIST', label: 'Watchlist (Ban + ≥65% + Spurts)' },
  { id: 'BANNED', label: 'In F&O Ban' },
  { id: 'POSSIBLE_ENTRANT', label: '80%+ Alert / Near Exit' },
  { id: 'OI_SPURTS', label: 'Live OI Spurts' },
  { id: 'ALL_STOCKS', label: 'All F&O' },
];

const SORT_OPTIONS: ReadonlyArray<{ id: FoBanSortBy; label: string }> = [
  { id: 'MWPL_PCT', label: 'Sort: MWPL %' },
  { id: 'OI_SPURT', label: 'Sort: Live OI Spurt' },
];

function getStatusBadgeMeta(item: FoBanMwplItem): { label: string; color: string } {
  if (item.isBanned && item.nearBanExit) {
    return { label: 'BANNED · NEAR EXIT (≤85%)', color: '#F59E0B' };
  }
  switch (item.banStatus as FoBanStatusTag) {
    case 'BANNED':
      return { label: 'F&O BANNED (No Fresh)', color: '#F23645' };
    case 'BAN_WATCH':
      return { label: 'BAN WATCH (80%–95%)', color: '#F97316' };
    case 'HIGH_MWPL':
      return { label: 'HIGH MWPL (65%+)', color: '#EAB308' };
    default:
      return { label: 'SAFE (<65%)', color: '#089981' };
  }
}

export const FoBanMwplPanel: React.FC<FoBanMwplPanelProps> = React.memo(({
  onPickStrikesForSymbol,
}) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const { viewFilter, sortBy } = useAppStore((s) => s.scannerPreferences.foBan);
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [data, setData] = useState<FoBanMwplResponse | null>(null);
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

  const loadData = useCallback(
    async (vf: FoBanViewFilter, sb: FoBanSortBy, forceRefresh = false) => {
      const reqId = ++reqIdRef.current;
      setIsLoading(true);
      setFetchError(null);
      try {
        const res = await backendClient.fetchFoBanMwpl({
          viewFilter: vf,
          sortBy: sb,
          refresh: forceRefresh,
        });
        if (!isMountedRef.current || reqId !== reqIdRef.current) return;
        setData(res);
      } catch (err) {
        if (!isMountedRef.current || reqId !== reqIdRef.current) return;
        setFetchError(err instanceof Error ? err.message : 'Unable to load F&O Ban & MWPL scan.');
      } finally {
        if (isMountedRef.current && reqId === reqIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadData(viewFilter, sortBy, false);
  }, [viewFilter, sortBy, loadData]);

  const filteredItems = useMemo(() => {
    const items = data?.items ?? [];
    const q = searchQuery.trim().toUpperCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        (it.symbol || '').toUpperCase().includes(q) ||
        (it.scripName || '').toUpperCase().includes(q),
    );
  }, [data?.items, searchQuery]);

  const openStockChart = useCallback((item: FoBanMwplItem) => {
    openNseSpotChart(item.symbol, { timeframe: '1D' });
  }, []);

  const summary = data?.summary;
  const bannedList = data?.bannedSymbols ?? [];

  return (
    <div
      data-testid="fo-ban-mwpl-panel"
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
            <Ban size={16} color="#F23645" />
            <span style={{ fontSize: 13.5, fontWeight: 700, color: colors.text }}>
              NSE F&amp;O Ban (MWPL %) &amp; Live OI Spurts
            </span>
            {(data?.banTradeDate || data?.mwplDate) && (
              <span style={{ fontSize: 11, color: colors.subText }}>
                {data.banTradeDate ? `Ban Date: ${data.banTradeDate}` : ''}
                {data.banTradeDate && data.mwplDate ? ' · ' : ''}
                {data.mwplDate ? `MWPL: ${data.mwplDate}` : ''}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {SORT_OPTIONS.map((opt) => {
              const active = sortBy === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`fban-sort-${opt.id}`}
                  onClick={() => updateScannerPreferences({ foBan: { sortBy: opt.id } })}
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

            <button
              type="button"
              data-testid="fban-refresh-btn"
              onClick={() => void loadData(viewFilter, sortBy, true)}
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
              <span>{isLoading ? 'Loading...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Filter Row */}
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          {VIEW_FILTERS.map((vf) => {
            const active = viewFilter === vf.id;
            return (
              <button
                key={vf.id}
                type="button"
                data-testid={`fban-filter-${vf.id}`}
                onClick={() => updateScannerPreferences({ foBan: { viewFilter: vf.id } })}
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
                {vf.label}
              </button>
            );
          })}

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
              data-testid="fban-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search F&O stock..."
              style={{
                width: 130,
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

        {/* Top 4 Summary Cards */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: 10,
          }}
        >
          <div
            data-testid="fban-card-banned"
            style={{
              padding: '10px 12px',
              borderRadius: 9,
              border: `1px solid ${isDark ? 'rgba(242, 54, 69, 0.35)' : '#FECACA'}`,
              background: isDark ? 'rgba(242, 54, 69, 0.08)' : '#FEF2F2',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 10.5, fontWeight: 700, color: '#F23645' }}>
                IN F&amp;O BAN (≥95% Rule)
              </span>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#F23645' }}>
                {summary?.bannedCount ?? 0}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {bannedList.length === 0 ? (
                <span style={{ fontSize: 11, color: colors.subText }}>None currently in ban</span>
              ) : (
                bannedList.map((sym) => (
                  <span
                    key={sym}
                    style={{
                      padding: '2px 6px',
                      borderRadius: 4,
                      background: '#F23645',
                      color: '#FFFFFF',
                      fontSize: 10.5,
                      fontWeight: 700,
                    }}
                  >
                    {sym}
                  </span>
                ))
              )}
            </div>
          </div>

          <div
            data-testid="fban-card-watch"
            style={{
              padding: '10px 12px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <span style={{ fontSize: 10.5, fontWeight: 700, color: '#F97316' }}>
              BAN WATCHLIST (80%–95%)
            </span>
            <span style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>
              {summary?.possibleEntrantCount ?? 0}
            </span>
            <span style={{ fontSize: 10, color: colors.subText }}>
              High risk of entering Ban next session
            </span>
          </div>

          <div
            data-testid="fban-card-exit"
            style={{
              padding: '10px 12px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <span style={{ fontSize: 10.5, fontWeight: 700, color: '#F59E0B' }}>
              NEAR BAN EXIT (≤85%)
            </span>
            <span style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>
              {summary?.nearBanExitCount ?? 0}
            </span>
            <span style={{ fontSize: 10, color: colors.subText }}>
              Banned stocks cooling toward ≤80% threshold
            </span>
          </div>

          <div
            data-testid="fban-card-spurt"
            style={{
              padding: '10px 12px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <span style={{ fontSize: 10.5, fontWeight: 700, color: '#2962FF' }}>
              TOP LIVE OI SPURT
            </span>
            <span style={{ fontSize: 16, fontWeight: 700, color: colors.text }}>
              {summary?.topSpurtSymbol
                ? `${summary.topSpurtSymbol} (${Number.isFinite(summary.topSpurtPct) ? `${summary.topSpurtPct > 0 ? '+' : ''}${summary.topSpurtPct.toFixed(1)}%` : '0.0%'})`
                : '--'}
            </span>
            <span style={{ fontSize: 10, color: colors.subText }}>
              {summary?.oiSpurtsCount ?? 0} active intraday spurts tracked
            </span>
          </div>
        </div>

        {/* MWPL & Ban Table */}
        <section
          data-testid="fo-ban-mwpl-table"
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
                  <th style={{ padding: '8px 12px', textAlign: 'left' }}>Symbol</th>
                  <th style={{ padding: '8px 8px' }}>MWPL Used %</th>
                  <th style={{ padding: '8px 8px' }}>Fut Eq OI / Limit</th>
                  <th style={{ padding: '8px 8px' }}>Live OI Spurt</th>
                  <th style={{ padding: '8px 8px', textAlign: 'left' }}>Next Day Limit</th>
                  <th style={{ padding: '8px 8px', textAlign: 'left' }}>Status</th>
                  <th style={{ padding: '8px 12px', textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ padding: 18, textAlign: 'center', color: colors.subText }}>
                      {isLoading
                        ? 'Fetching NSE F&O Ban List & CombineOI...'
                        : 'No scripts match this filter.'}
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((row) => {
                    const meta = getStatusBadgeMeta(row);
                    const safeMwplPct = Number.isFinite(row.mwplPct) ? row.mwplPct : 0;
                    const pctWidth = Math.min(100, Math.max(2, safeMwplPct));
                    const hasSpurt = typeof row.liveOiSpurtPct === 'number' && Number.isFinite(row.liveOiSpurtPct);
                    const spurtVal = hasSpurt ? (row.liveOiSpurtPct as number) : null;
                    const hasOiLimit = Number.isFinite(row.mwplLimit) && row.mwplLimit > 0 && Number.isFinite(row.futEqOi);
                    return (
                      <tr
                        key={row.symbol}
                        data-testid={`fban-row-${row.symbol}`}
                        style={{
                          borderBottom: `1px solid ${colors.border}`,
                          textAlign: 'right',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <td
                          style={{
                            padding: '8px 12px',
                            textAlign: 'left',
                            fontWeight: 700,
                            color: colors.text,
                          }}
                        >
                          <div>{row.symbol}</div>
                          <div style={{ fontSize: 10, fontWeight: 400, color: colors.subText }}>
                            {row.scripName}
                          </div>
                        </td>
                        <td style={{ padding: '8px 8px', minWidth: 115 }}>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'flex-end',
                              gap: 8,
                            }}
                          >
                            <div
                              style={{
                                width: 64,
                                height: 6,
                                borderRadius: 4,
                                background: colors.headerBg,
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  width: `${pctWidth}%`,
                                  height: '100%',
                                  background: meta.color,
                                }}
                              />
                            </div>
                            <span style={{ fontWeight: 700, color: meta.color }}>
                              {safeMwplPct > 0 ? `${safeMwplPct.toFixed(2)}%` : '--'}
                            </span>
                          </div>
                        </td>
                        <td style={{ padding: '8px 8px', color: colors.subText, fontSize: 11 }}>
                          {hasOiLimit
                            ? `${(row.futEqOi / 1e6).toFixed(2)}M / ${(row.mwplLimit / 1e6).toFixed(2)}M`
                            : '--'}
                        </td>
                        <td
                          style={{
                            padding: '8px 8px',
                            fontWeight: 700,
                            color:
                              spurtVal !== null
                                ? spurtVal >= 0
                                  ? '#2962FF'
                                  : '#F23645'
                                : colors.subText,
                          }}
                        >
                          {spurtVal !== null
                            ? `${spurtVal > 0 ? '+' : ''}${spurtVal.toFixed(2)}%`
                            : '--'}
                        </td>
                        <td
                          style={{
                            padding: '8px 8px',
                            textAlign: 'left',
                            fontSize: 11,
                            color: row.isBanned ? '#F23645' : colors.subText,
                            fontWeight: row.isBanned ? 700 : 400,
                          }}
                        >
                          {row.limitNextDay || '--'}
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
                              data-testid={`fban-chart-${row.symbol}`}
                              onClick={() => openStockChart(row)}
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
                            {row.isBanned ? (
                              <span
                                data-testid={`fban-locked-${row.symbol}`}
                                title="Stock in NSE F&O Ban — No fresh Futures/Options positions allowed"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  padding: '3px 7px',
                                  borderRadius: 5,
                                  background: 'rgba(242, 54, 69, 0.14)',
                                  color: '#F23645',
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                }}
                              >
                                <AlertTriangle size={10} />
                                <span>Blocked</span>
                              </span>
                            ) : (
                              onPickStrikesForSymbol && (
                                <button
                                  type="button"
                                  data-testid={`fban-strikes-${row.symbol}`}
                                  onClick={() =>
                                    onPickStrikesForSymbol(
                                      row.symbol,
                                      spurtVal !== null && spurtVal < 0 ? 'BEARISH_BUY' : 'BULLISH_BUY',
                                    )
                                  }
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 3,
                                    padding: '3px 7px',
                                    borderRadius: 5,
                                    border: 'none',
                                    background: 'rgba(41, 98, 255, 0.16)',
                                    color: '#2962FF',
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <Crosshair size={11} />
                                  <span>Strikes</span>
                                </button>
                              )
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
