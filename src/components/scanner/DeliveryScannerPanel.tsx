import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Crosshair, PackageCheck, RefreshCw, Search } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  DeliveryScanItem,
  DeliveryScanResponse,
  DeliverySignalFilter,
  DeliverySignalType,
  DeliveryUniverse,
} from '../../types/market';
import type { StrikePickerBias } from './smart-strike-engine';
import { openNseSpotChart } from './nse-chart-helper';

export interface DeliveryScannerPanelProps {
  onPickStrikesForSymbol?: (symbol: string, bias: StrikePickerBias) => void;
}

const UNIVERSE_OPTIONS: ReadonlyArray<{ id: DeliveryUniverse; label: string }> = [
  { id: 'FO', label: 'F&O Stocks' },
  { id: 'ALL', label: 'All NSE EQ (₹5Cr+)' },
];

const DELIV_THRESHOLD_OPTIONS: readonly number[] = [45, 50, 55, 65, 75];
const VOL_RATIO_OPTIONS: ReadonlyArray<{ val: number; label: string }> = [
  { val: 0.5, label: 'Any Vol' },
  { val: 1.0, label: '1.0x+' },
  { val: 1.2, label: '1.2x+' },
  { val: 1.5, label: '1.5x+' },
  { val: 2.0, label: '2.0x+' },
];

const SIGNAL_FILTER_OPTIONS: ReadonlyArray<{ id: DeliverySignalFilter; label: string }> = [
  { id: 'ALL', label: 'All Matched' },
  { id: 'STRONG_ACCUMULATION', label: 'Strong Accumulation' },
  { id: 'HIGH_DELIVERY', label: 'High Delivery' },
  { id: 'DISTRIBUTION', label: 'Distribution' },
];

function getSignalMeta(sig: DeliverySignalType): { label: string; color: string } {
  switch (sig) {
    case 'STRONG_ACCUMULATION':
      return { label: 'Strong Accumulation', color: '#089981' };
    case 'HIGH_DELIVERY':
      return { label: 'High Delivery', color: '#2962FF' };
    case 'DISTRIBUTION':
      return { label: 'Distribution / Exit', color: '#F23645' };
    default:
      return { label: 'Normal', color: '#848E9C' };
  }
}

export const DeliveryScannerPanel: React.FC<DeliveryScannerPanelProps> = React.memo(({
  onPickStrikesForSymbol,
}) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const { universe, minDelivPct, minVolRatio, signalFilter } = useAppStore(
    (s) => s.scannerPreferences.delivery,
  );
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [data, setData] = useState<DeliveryScanResponse | null>(null);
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

  const loadDelivery = useCallback(
    async (
      univ: DeliveryUniverse,
      minPct: number,
      minVol: number,
      sig: DeliverySignalFilter,
      forceRefresh = false,
    ) => {
      const reqId = ++reqIdRef.current;
      setIsLoading(true);
      setFetchError(null);
      try {
        const res = await backendClient.fetchDeliveryScan({
          universe: univ,
          minDelivPct: minPct,
          minVolRatio: minVol,
          signalFilter: sig,
          refresh: forceRefresh,
        });
        if (!isMountedRef.current || reqId !== reqIdRef.current) return;
        setData(res);
      } catch (err) {
        if (!isMountedRef.current || reqId !== reqIdRef.current) return;
        setFetchError(err instanceof Error ? err.message : 'Unable to load NSE Delivery scan.');
      } finally {
        if (isMountedRef.current && reqId === reqIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadDelivery(universe, minDelivPct, minVolRatio, signalFilter, false);
  }, [universe, minDelivPct, minVolRatio, signalFilter, loadDelivery]);

  const filteredItems = useMemo(() => {
    const items = data?.items ?? [];
    const q = searchQuery.trim().toUpperCase();
    if (!q) return items;
    return items.filter((it) => (it.symbol || '').toUpperCase().includes(q));
  }, [data?.items, searchQuery]);

  const openStockChart = useCallback((item: DeliveryScanItem) => {
    openNseSpotChart(item.symbol, { timeframe: '1D' });
  }, []);

  const summary = data?.summary;

  return (
    <div
      data-testid="delivery-scanner-panel"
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
            <PackageCheck size={16} color="#089981" />
            <span style={{ fontSize: 13.5, fontWeight: 700, color: colors.text }}>
              High Delivery % &amp; Volume Accumulation Scanner
            </span>
            {data?.tradeDate && (
              <span style={{ fontSize: 11, color: colors.subText }}>
                {data.tradeDate} (vs {data.baselineDays}D Avg)
              </span>
            )}
          </div>

          <button
            type="button"
            data-testid="dl-refresh-btn"
            onClick={() =>
              void loadDelivery(universe, minDelivPct, minVolRatio, signalFilter, true)
            }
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

        {/* Filters Row */}
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          {/* Universe */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {UNIVERSE_OPTIONS.map((opt) => {
              const active = universe === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`dl-universe-${opt.id}`}
                  onClick={() => updateScannerPreferences({ delivery: { universe: opt.id } })}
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

          {/* Min Delivery % */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 11, color: colors.subText, fontWeight: 600 }}>Deliv:</span>
            {DELIV_THRESHOLD_OPTIONS.map((pct) => {
              const active = minDelivPct === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  data-testid={`dl-min-deliv-${pct}`}
                  onClick={() => updateScannerPreferences({ delivery: { minDelivPct: pct } })}
                  style={{
                    padding: '4px 8px',
                    borderRadius: 5,
                    border: `1px solid ${active ? '#089981' : colors.border}`,
                    background: active ? '#089981' : colors.inputBg,
                    color: active ? '#FFFFFF' : colors.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  ≥{pct}%
                </button>
              );
            })}
          </div>

          {/* Min Volume Spike */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 11, color: colors.subText, fontWeight: 600 }}>Vol:</span>
            {VOL_RATIO_OPTIONS.map((v) => {
              const active = Math.abs(minVolRatio - v.val) < 0.05;
              return (
                <button
                  key={v.val}
                  type="button"
                  data-testid={`dl-min-vol-${v.val}`}
                  onClick={() => updateScannerPreferences({ delivery: { minVolRatio: v.val } })}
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
                  {v.label}
                </button>
              );
            })}
          </div>

          {/* Signal Preset */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {SIGNAL_FILTER_OPTIONS.map((sf) => {
              const active = signalFilter === sf.id;
              return (
                <button
                  key={sf.id}
                  type="button"
                  data-testid={`dl-signal-${sf.id}`}
                  onClick={() =>
                    updateScannerPreferences({ delivery: { signalFilter: sf.id } })
                  }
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
                  {sf.label}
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
              data-testid="dl-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter stock..."
              style={{
                width: 115,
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

        {/* KPI Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
            gap: 10,
          }}
        >
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
            }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>
              MATCHED / SCANNED
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>
              {summary?.matchedCount ?? 0}{' '}
              <span style={{ fontSize: 12, color: colors.subText }}>/ {summary?.scannedCount ?? 0}</span>
            </div>
          </div>
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
            }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 700, color: '#089981' }}>
              STRONG ACCUMULATION
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, color: '#089981' }}>
              {summary?.strongAccumulationCount ?? 0}
            </div>
          </div>
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
            }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 700, color: '#2962FF' }}>
              HIGH DELIVERY (60%+)
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, color: '#2962FF' }}>
              {summary?.highDeliveryCount ?? 0}
            </div>
          </div>
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.cardBg,
            }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>
              MATCHED AVG DELIVERY
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>
              {summary && (summary.matchedCount ?? 0) > 0 && Number.isFinite(summary.avgDelivPct)
                ? `${summary.avgDelivPct.toFixed(1)}%`
                : '--'}
            </div>
          </div>
        </div>

        {/* Table */}
        <section
          data-testid="delivery-scanner-table"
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
                  <th style={{ padding: '8px 8px' }}>Close</th>
                  <th style={{ padding: '8px 8px' }}>1D Chg %</th>
                  <th style={{ padding: '8px 8px' }}>Delivery %</th>
                  <th style={{ padding: '8px 8px' }}>vs 5D Avg</th>
                  <th style={{ padding: '8px 8px' }}>Vol Spike</th>
                  <th style={{ padding: '8px 8px' }}>Deliv Value</th>
                  <th style={{ padding: '8px 8px', textAlign: 'left' }}>Signal</th>
                  <th style={{ padding: '8px 12px', textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ padding: 18, textAlign: 'center', color: colors.subText }}>
                      {isLoading
                        ? 'Scanning NSE Deliverable Quantity CSV...'
                        : 'No stocks match your delivery/volume threshold.'}
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((row) => {
                    const sigMeta = getSignalMeta(row.signal);
                    const closeVal = Number.isFinite(row.closePrice) ? row.closePrice : null;
                    const pChg = Number.isFinite(row.priceChgPct) ? row.priceChgPct : null;
                    const delivPct = Number.isFinite(row.delivPct) ? row.delivPct : null;
                    const delivDelta = Number.isFinite(row.delivDeltaPct) ? row.delivDeltaPct : null;
                    const volRatio = Number.isFinite(row.volRatio) ? row.volRatio : null;
                    const delivVal = Number.isFinite(row.delivValueCr) ? row.delivValueCr : null;
                    return (
                      <tr
                        key={row.symbol}
                        data-testid={`dl-row-${row.symbol}`}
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
                          {row.symbol}
                          {row.isFo && (
                            <span
                              style={{
                                marginLeft: 6,
                                fontSize: 9.5,
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: 'rgba(8, 153, 129, 0.16)',
                                color: '#089981',
                              }}
                            >
                              F&amp;O
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '8px 8px', color: colors.text }}>
                          {closeVal !== null ? `₹${closeVal.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '--'}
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
                        <td
                          style={{
                            padding: '8px 8px',
                            fontWeight: 700,
                            color: row.signal === 'DISTRIBUTION' ? '#F23645' : '#089981',
                          }}
                        >
                          {delivPct !== null ? `${delivPct.toFixed(1)}%` : '--'}
                        </td>
                        <td
                          style={{
                            padding: '8px 8px',
                            color: (delivDelta ?? 0) >= 0 ? '#089981' : '#F23645',
                          }}
                        >
                          {delivDelta !== null ? `${delivDelta > 0 ? '+' : ''}${delivDelta.toFixed(1)}%` : '--'}
                        </td>
                        <td
                          style={{
                            padding: '8px 8px',
                            fontWeight: 700,
                            color: (volRatio ?? 0) >= 1.5 ? '#2962FF' : colors.text,
                          }}
                        >
                          {volRatio !== null ? `${volRatio.toFixed(2)}x` : '--'}
                        </td>
                        <td style={{ padding: '8px 8px', color: colors.subText }}>
                          {delivVal !== null ? `₹${delivVal.toLocaleString('en-IN', { maximumFractionDigits: 1 })}Cr` : '--'}
                        </td>
                        <td style={{ padding: '8px 8px', textAlign: 'left' }}>
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: '2px 7px',
                              borderRadius: 5,
                              background: `${sigMeta.color}20`,
                              color: sigMeta.color,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {sigMeta.label}
                          </span>
                        </td>
                        <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <button
                              type="button"
                              data-testid={`dl-chart-${row.symbol}`}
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
                            {row.isFo && onPickStrikesForSymbol && (
                              <button
                                type="button"
                                data-testid={`dl-strikes-${row.symbol}`}
                                onClick={() =>
                                  onPickStrikesForSymbol(
                                    row.symbol,
                                    row.signal === 'DISTRIBUTION' ? 'BEARISH_BUY' : 'BULLISH_BUY',
                                  )
                                }
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  padding: '3px 7px',
                                  borderRadius: 5,
                                  border: 'none',
                                  background:
                                    row.signal === 'DISTRIBUTION'
                                      ? 'rgba(242, 54, 69, 0.16)'
                                      : 'rgba(8, 153, 129, 0.16)',
                                  color: row.signal === 'DISTRIBUTION' ? '#F23645' : '#089981',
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
