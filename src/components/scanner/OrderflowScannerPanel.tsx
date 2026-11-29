import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Zap } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type {
  OrderflowScannerItem,
  OrderflowScannerResponse,
  ScannerOrderflowPrefs,
} from '../../types/market';

interface OrderflowScannerPanelProps {
  onOpenSymbolChart?: (symbol: string, instrumentId?: string, market?: 'CRYPTO' | 'NSE') => void;
}

const SIGNAL_FILTERS: ReadonlyArray<{
  id: ScannerOrderflowPrefs['signalFilter'];
  label: string;
}> = [
  { id: 'ALL', label: 'All Signals' },
  { id: 'STACKED', label: 'Stacked Imbalance' },
  { id: 'ABSORPTION', label: 'Absorption' },
  { id: 'CVD', label: 'CVD Divergence' },
  { id: 'LIQUIDITY_WALL', label: 'L2 Wall' },
  { id: 'PACE_BURST', label: 'Pace Burst' },
];

export const OrderflowScannerPanel: React.FC<OrderflowScannerPanelProps> = ({
  onOpenSymbolChart,
}) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const { market, signalFilter } = useAppStore((s) => s.scannerPreferences.orderflow);
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [data, setData] = useState<OrderflowScannerResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const colors = {
    bg: isDark ? '#0F131D' : '#FFFFFF',
    cardBg: isDark ? '#151A28' : '#F8FAFC',
    headerBg: isDark ? 'rgba(0,0,0,0.18)' : '#F1F5F9',
    border: isDark ? 'rgba(255,255,255,0.09)' : '#E2E8F0',
    text: isDark ? '#E1E3E6' : '#0F172A',
    subText: isDark ? '#848E9C' : '#64748B',
    inputBg: isDark ? '#0B0E14' : '#FFFFFF',
  };

  const loadScanner = useCallback(
    async (refresh = false) => {
      setIsLoading(true);
      try {
        const res = await backendClient.fetchOrderflowScanner({
          market,
          signalFilter,
          refresh,
        });
        setData(res);
      } finally {
        setIsLoading(false);
      }
    },
    [market, signalFilter],
  );

  useEffect(() => {
    void loadScanner(false);
  }, [loadScanner]);

  const items: OrderflowScannerItem[] = data?.items ?? [];
  const summary = data?.summary;

  return (
    <div
      data-testid="orderflow-scanner-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        background: colors.bg,
        color: colors.text,
      }}
    >
      {/* Controls Header */}
      <div
        style={{
          padding: '11px 14px',
          borderBottom: `1px solid ${colors.border}`,
          background: colors.headerBg,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700 }}>
              <Zap size={15} color="#FACC15" />
              <span>Live Orderflow Signal Screener</span>
            </div>
            <div style={{ display: 'inline-flex', borderRadius: 6, overflow: 'hidden', border: `1px solid ${colors.border}` }}>
              {(['CRYPTO', 'NSE'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  data-testid={`of-scan-market-${m}`}
                  onClick={() => updateScannerPreferences({ orderflow: { market: m } })}
                  style={{
                    padding: '4px 10px',
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: 11,
                    fontWeight: 700,
                    background: market === m ? '#2962FF' : colors.inputBg,
                    color: market === m ? '#FFFFFF' : colors.subText,
                  }}
                >
                  {m === 'CRYPTO' ? 'Crypto (Binance)' : 'NSE F&O'}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            data-testid="of-scan-refresh-btn"
            onClick={() => void loadScanner(true)}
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
            }}
          >
            <RefreshCw size={12} />
            <span>{isLoading ? 'Scanning...' : 'Scan Live'}</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {SIGNAL_FILTERS.map((f) => {
            const active = signalFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                data-testid={`of-scan-filter-${f.id}`}
                onClick={() => updateScannerPreferences({ orderflow: { signalFilter: f.id } })}
                style={{
                  padding: '3px 9px',
                  borderRadius: 5,
                  border: `1px solid ${active ? '#2962FF' : colors.border}`,
                  background: active ? '#2962FF' : colors.inputBg,
                  color: active ? '#FFFFFF' : colors.text,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Body (block scroll container prevents flexbox vertical clipping) */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 14px 24px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* KPI Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(140px, 1fr))', gap: 10 }}>
            <div style={{ padding: '10px 12px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.cardBg }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>SCANNED / SIGNALS</div>
              <div style={{ fontSize: 16, fontWeight: 700 }}>
                {summary?.scannedCount ?? 0} / <span style={{ color: '#FACC15' }}>{summary?.signalsCount ?? 0}</span>
              </div>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.cardBg }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>BULLISH vs BEARISH FLOW</div>
              <div style={{ fontSize: 16, fontWeight: 700 }}>
                <span style={{ color: '#089981' }}>{summary?.bullishCount ?? 0}</span>
                {' / '}
                <span style={{ color: '#F23645' }}>{summary?.bearishCount ?? 0}</span>
              </div>
            </div>
            <div data-testid="of-scan-nse-recorder-card" style={{ padding: '10px 12px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.cardBg }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>NSE SESSION RECORDER</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: (summary?.nseRecordedCandles ?? 0) > 0 ? '#089981' : colors.text }}>
                {summary?.nseRecordedCandles ?? 0} FP Bars
              </div>
              <div style={{ fontSize: 10, color: colors.subText }}>
                {summary?.nseRecordedSymbols ?? 0} symbols (1m/3m/5m/15m SQLite)
              </div>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.cardBg }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: colors.subText }}>DETECTORS ACTIVE</div>
              <div style={{ fontSize: 11.5, fontWeight: 600, marginTop: 3 }}>
                Stacked · Absorption · CVD Div · Walls · Pace
              </div>
            </div>
          </div>

          {/* Signals Table */}
          <section style={{ borderRadius: 10, border: `1px solid ${colors.border}`, background: colors.cardBg, overflow: 'hidden' }}>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ textAlign: 'left', borderBottom: `1px solid ${colors.border}`, background: colors.headerBg, color: colors.subText, fontSize: 10.5 }}>
                    <th style={{ padding: '8px 10px' }}>Symbol</th>
                    <th style={{ padding: '8px 8px' }}>LTP</th>
                    <th style={{ padding: '8px 8px' }}>Bar Delta / %</th>
                    <th style={{ padding: '8px 8px' }}>Buy %</th>
                    <th style={{ padding: '8px 8px' }}>Pace</th>
                    <th style={{ padding: '8px 8px' }}>L2 Wall</th>
                    <th style={{ padding: '8px 8px' }}>Orderflow Signals</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {items.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ padding: 18, textAlign: 'center', color: colors.subText }}>
                        {isLoading
                          ? 'Scanning live orderflow streams...'
                          : market === 'NSE'
                            ? 'Open an NSE F&O / Equity symbol with Fyers live feed connected to record & scan real tick orderflow.'
                            : 'No matching orderflow signals for current filter.'}
                      </td>
                    </tr>
                  ) : (
                    items.map((row) => (
                      <tr
                        key={row.instrumentId}
                        data-testid={`of-scan-row-${row.symbol}`}
                        style={{ borderBottom: `1px solid ${colors.border}` }}
                      >
                        <td style={{ padding: '8px 10px', fontWeight: 700 }}>
                          <div>{row.symbol}</div>
                          <div style={{ fontSize: 9.5, color: colors.subText, fontWeight: 500 }}>
                            {row.provenance}
                          </div>
                        </td>
                        <td style={{ padding: '8px 8px', fontVariantNumeric: 'tabular-nums' }}>
                          <div>{row.lastPrice.toLocaleString('en-US', { maximumFractionDigits: 4 })}</div>
                          <div style={{ fontSize: 10, color: row.changePct >= 0 ? '#089981' : '#F23645' }}>
                            {row.changePct >= 0 ? '+' : ''}
                            {row.changePct.toFixed(2)}%
                          </div>
                        </td>
                        <td style={{ padding: '8px 8px', fontWeight: 700, color: row.barDelta >= 0 ? '#089981' : '#F23645', fontVariantNumeric: 'tabular-nums' }}>
                          {row.barDelta >= 0 ? '+' : ''}
                          {row.barDelta.toLocaleString('en-US', { maximumFractionDigits: 1 })}{' '}
                          <span style={{ fontSize: 10, opacity: 0.85 }}>({row.deltaPct.toFixed(1)}%)</span>
                        </td>
                        <td style={{ padding: '8px 8px' }}>
                          <span style={{ color: row.buyPct >= 52 ? '#089981' : row.buyPct <= 48 ? '#F23645' : colors.text, fontWeight: 600 }}>
                            {row.buyPct.toFixed(1)}%
                          </span>
                        </td>
                        <td style={{ padding: '8px 8px', fontWeight: 700, color: row.paceRatio >= 2 ? '#FACC15' : colors.text }}>
                          {row.paceRatio.toFixed(1)}x
                        </td>
                        <td style={{ padding: '8px 8px', fontSize: 11, color: row.wallSide === 'BID' ? '#089981' : row.wallSide === 'ASK' ? '#F23645' : colors.subText }}>
                          {row.wallSide ? `${row.wallSide} @ ${row.wallPrice}` : '--'}
                        </td>
                        <td style={{ padding: '8px 8px' }}>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            {row.signals.length === 0 ? (
                              <span style={{ fontSize: 10.5, color: colors.subText }}>Balanced Flow</span>
                            ) : (
                              row.signals.map((sig, sIdx) => (
                                <span
                                  key={`${sig.code}-${sIdx}`}
                                  style={{
                                    fontSize: 10,
                                    fontWeight: 700,
                                    padding: '2px 6px',
                                    borderRadius: 4,
                                    background: sig.side === 'BULLISH' ? 'rgba(8,153,129,0.18)' : 'rgba(242,54,69,0.18)',
                                    color: sig.side === 'BULLISH' ? '#089981' : '#F23645',
                                  }}
                                >
                                  {sig.label}
                                </span>
                              ))
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '8px 10px', textAlign: 'right' }}>
                          <button
                            type="button"
                            data-testid={`of-scan-open-${row.symbol}`}
                            onClick={() => onOpenSymbolChart?.(row.symbol, row.instrumentId, row.market)}
                            style={{
                              padding: '4px 9px',
                              borderRadius: 5,
                              border: `1px solid ${colors.border}`,
                              background: colors.inputBg,
                              color: '#38BDF8',
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            Footprint Chart
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
