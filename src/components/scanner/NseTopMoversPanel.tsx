import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Crosshair, RefreshCw, TrendingDown, TrendingUp } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type { NseMoverRow, NseTopMoversResponse } from '../../types/market';
import type { StrikePickerBias } from './smart-strike-engine';
import { openNseSpotChart } from './nse-chart-helper';

type NseUniverseId = 'NIFTY' | 'FOSec' | 'BANKNIFTY' | 'NIFTYNEXT50';

const UNIVERSE_OPTIONS: readonly { id: NseUniverseId; label: string }[] = [
  { id: 'NIFTY', label: 'NIFTY 50' },
  { id: 'FOSec', label: 'F&O Stocks' },
  { id: 'BANKNIFTY', label: 'BANK NIFTY' },
  { id: 'NIFTYNEXT50', label: 'NIFTY NEXT 50' },
];

export interface NseTopMoversPanelProps {
  onPickStrikesForSymbol?: (symbol: string, bias: StrikePickerBias) => void;
}

function formatInr(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '--';
  return `₹${val.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export const NseTopMoversPanel: React.FC<NseTopMoversPanelProps> = React.memo(({ onPickStrikesForSymbol }) => {
  const appTheme = useAppStore((s) => s.appTheme);
  const universe = useAppStore((s) => s.scannerPreferences.nseMovers.universe);
  const updateScannerPreferences = useAppStore((s) => s.updateScannerPreferences);
  const isDark = appTheme !== 'light';

  const [data, setData] = useState<NseTopMoversResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const reqIdRef = useRef(0);
  const isMountedRef = useRef(true);
  const inFlightRef = useRef(false);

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

  const loadMovers = useCallback(async (targetUniverse: NseUniverseId, isBackground = false) => {
    if (isBackground && inFlightRef.current) return;
    const reqId = ++reqIdRef.current;
    inFlightRef.current = true;
    if (!isBackground) setIsLoading(true);
    setFetchError(null);
    try {
      const resp = await backendClient.fetchNseTopMovers({
        universe: targetUniverse,
        limit: 10,
      });
      if (!isMountedRef.current || reqId !== reqIdRef.current) return;
      setData(resp);
    } catch (err) {
      if (!isMountedRef.current || reqId !== reqIdRef.current) return;
      setFetchError(err instanceof Error ? err.message : 'Unable to load NSE movers.');
    } finally {
      if (reqId === reqIdRef.current) {
        inFlightRef.current = false;
        if (isMountedRef.current && !isBackground) {
          setIsLoading(false);
        }
      }
    }
  }, []);

  useEffect(() => {
    void loadMovers(universe, false);
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (useAppStore.getState().activeWorkspace !== 'scanner') return;
      void loadMovers(universe, true);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [universe, loadMovers]);

  const handleOpenStockChart = useCallback((row: NseMoverRow) => {
    openNseSpotChart(row.symbol, { timeframe: '5m' });
  }, []);

  const renderMoverTable = (
    title: string,
    rows: NseMoverRow[],
    kind: 'gainers' | 'losers',
  ) => {
    const isGain = kind === 'gainers';
    const accent = isGain ? '#089981' : '#F23645';
    const Icon = isGain ? TrendingUp : TrendingDown;

    return (
      <section
        data-testid={`nse-movers-${kind}-card`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 10,
          border: `1px solid ${colors.border}`,
          background: colors.cardBg,
          overflow: 'hidden',
          minWidth: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 14px',
            borderBottom: `1px solid ${colors.border}`,
            background: colors.headerBg,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Icon size={15} color={accent} />
            <span style={{ fontSize: 13, fontWeight: 700, color: colors.text }}>{title}</span>
          </div>
          <span style={{ fontSize: 11, fontWeight: 700, color: accent }}>
            Top {rows.length}
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '34px 1.15fr 88px 82px 92px 118px',
            gap: 6,
            padding: '7px 12px',
            fontSize: 10,
            fontWeight: 700,
            color: colors.subText,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span>#</span>
          <span>Stock / Vol</span>
          <span>LTP</span>
          <span>% Chg</span>
          <span>High / Low</span>
          <span style={{ textAlign: 'right' }}>Actions</span>
        </div>

        {rows.length === 0 ? (
          <div
            style={{
              padding: '28px 14px',
              textAlign: 'center',
              fontSize: 12,
              color: colors.subText,
            }}
          >
            {isLoading ? 'Loading NSE movers...' : 'No rows available right now.'}
          </div>
        ) : (
          rows.map((row, idx) => {
            const perChg = Number.isFinite(row.perChange) ? row.perChange : null;
            const chgAbs = Number.isFinite(row.changeAbs) ? row.changeAbs : null;
            const rowUp = (perChg ?? chgAbs ?? (isGain ? 1 : -1)) >= 0;
            const rowAccent = rowUp ? '#089981' : '#F23645';
            const highVal = Number.isFinite(row.highPrice) && row.highPrice > 0 ? row.highPrice.toFixed(1) : '--';
            const lowVal = Number.isFinite(row.lowPrice) && row.lowPrice > 0 ? row.lowPrice.toFixed(1) : '--';
            return (
            <div
              key={`${kind}-${row.symbol}`}
              data-testid={`nse-${kind}-row-${row.symbol}`}
              style={{
                display: 'grid',
                gridTemplateColumns: '34px 1.15fr 88px 82px 92px 118px',
                gap: 6,
                alignItems: 'center',
                padding: '8px 12px',
                fontSize: 11.5,
                borderBottom: `1px solid ${colors.border}`,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span style={{ fontWeight: 700, color: colors.subText }}>{idx + 1}</span>

              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <strong
                  style={{
                    color: colors.text,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {row.symbol}
                </strong>
                <span style={{ fontSize: 10, color: colors.subText }}>
                  Vol {row.tradeQuantity} · {row.turnover}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <strong style={{ color: colors.text }}>{formatInr(row.ltp)}</strong>
                <span style={{ fontSize: 10, color: rowAccent }}>
                  {chgAbs !== null ? `${chgAbs >= 0 ? '+' : ''}${chgAbs.toFixed(2)}` : '--'}
                </span>
              </div>

              <div>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 2,
                    padding: '2px 6px',
                    borderRadius: 4,
                    fontSize: 11,
                    fontWeight: 700,
                    background: rowUp ? 'rgba(8, 153, 129, 0.14)' : 'rgba(242, 54, 69, 0.14)',
                    color: rowAccent,
                  }}
                >
                  {rowUp ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
                  {perChg !== null ? `${perChg >= 0 ? '+' : ''}${perChg.toFixed(2)}%` : '--'}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', fontSize: 10.5, color: colors.subText }}>
                <span>H: {highVal}</span>
                <span>L: {lowVal}</span>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 5 }}>
                {onPickStrikesForSymbol && (
                  <button
                    type="button"
                    data-testid={`nse-${kind}-strikes-${row.symbol}`}
                    title={`Pick ${rowUp ? 'Bullish CE' : 'Bearish PE'} strikes for ${row.symbol}`}
                    onClick={() =>
                      onPickStrikesForSymbol(row.symbol, rowUp ? 'BULLISH_BUY' : 'BEARISH_BUY')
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
                  data-testid={`nse-${kind}-chart-${row.symbol}`}
                  onClick={() => handleOpenStockChart(row)}
                  style={{
                    padding: '4px 7px',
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
              </div>
            </div>
            );
          })
        )}
      </section>
    );
  };

  return (
    <div
      data-testid="nse-top-movers-panel"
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
      {/* Top Controls Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          padding: '12px 16px',
          borderBottom: `1px solid ${colors.border}`,
          background: colors.headerBg,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13.5, fontWeight: 700, color: colors.text }}>
            NSE Top 10 Gainers & Losers
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {UNIVERSE_OPTIONS.map((opt) => {
              const active = universe === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`nse-movers-universe-${opt.id}`}
                  onClick={() => updateScannerPreferences({ nseMovers: { universe: opt.id } })}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 6,
                    border: `1px solid ${active ? '#2962FF' : colors.border}`,
                    background: active ? '#2962FF' : colors.inputBg,
                    color: active ? '#FFFFFF' : colors.text,
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          data-testid="nse-movers-refresh-btn"
          onClick={() => void loadMovers(universe)}
          disabled={isLoading}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '5px 10px',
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
          <span>{isLoading ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      {/* Scrollable 2-Column Top 10 Gainers & Losers */}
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
        {(fetchError || data?.error) && (
          <div
            data-testid="nse-movers-error"
            style={{
              padding: '9px 14px',
              borderRadius: 8,
              border: '1px solid #F23645',
              background: 'rgba(242, 54, 69, 0.12)',
              color: isDark ? '#FF8A80' : '#B91C1C',
              fontSize: 12,
            }}
          >
            {fetchError || data?.error}
          </div>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(460px, 1fr))',
            gap: 14,
            alignItems: 'start',
          }}
        >
          {renderMoverTable('Top 10 Gainers', data?.gainers ?? [], 'gainers')}
          {renderMoverTable('Top 10 Losers', data?.losers ?? [], 'losers')}
        </div>
        </div>
      </div>
    </div>
  );
});
