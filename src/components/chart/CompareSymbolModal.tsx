import React, { useMemo, useState } from 'react';
import { GitCompareArrows, Search, TrendingUp, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';

const QUICK_BENCHMARKS = [
  { symbol: 'BTCUSDT', label: 'BTC/USDT (Crypto)' },
  { symbol: 'ETHUSDT', label: 'ETH/USDT (Crypto)' },
  { symbol: 'NIFTY', label: 'NIFTY 50 (NSE)' },
  { symbol: 'BANKNIFTY', label: 'BANKNIFTY (NSE)' },
  { symbol: 'EURUSD', label: 'EUR/USD (Forex)' },
  { symbol: 'XAUUSD', label: 'XAU/USD (Gold)' },
] as const;

const COMPARE_COLORS = ['#F59E0B', '#22D3EE', '#A855F7', '#EC4899', '#10B981', '#38BDF8'] as const;

export const CompareSymbolModal: React.FC = () => {
  const isOpen = useAppStore((s) => s.isCompareModalOpen);
  const setOpen = useAppStore((s) => s.setCompareModalOpen);
  const instruments = useAppStore((s) => s.instruments);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const compareOverlayConfig = useAppStore((s) => s.compareOverlayConfig);
  const mansfieldRsConfig = useAppStore((s) => s.mansfieldRsConfig);
  const updateCompareOverlayConfig = useAppStore((s) => s.updateCompareOverlayConfig);
  const updateMansfieldRsConfig = useAppStore((s) => s.updateMansfieldRsConfig);
  const appTheme = useAppStore((s) => s.appTheme);
  const isLight = appTheme === 'light';

  const [query, setQuery] = useState('');

  const activeProvider = useMemo(() => {
    const active = instruments.find(
      (inst) => inst.id === selectedInstrumentId || inst.symbol.toUpperCase() === selectedSymbol.toUpperCase(),
    );
    return active?.dataProvider?.toUpperCase() ?? '';
  }, [instruments, selectedInstrumentId, selectedSymbol]);

  const activeBenchmarkSymbol =
    compareOverlayConfig.benchmarkSymbol || mansfieldRsConfig.benchmarkSymbol || 'BTCUSDT';

  const matchingInstruments = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = instruments.filter((inst) => inst.symbol.toUpperCase() !== selectedSymbol.toUpperCase());
    if (!q) return list.slice(0, 12);
    return list
      .filter(
        (inst) =>
          inst.symbol.toLowerCase().includes(q) ||
          (inst.displayName && inst.displayName.toLowerCase().includes(q)) ||
          (inst.dataProvider && inst.dataProvider.toLowerCase().includes(q)),
      )
      .slice(0, 18);
  }, [instruments, query, selectedSymbol]);

  if (!isOpen) return null;

  const selectBenchmark = (symbol: string, instrumentId?: string) => {
    const sym = symbol.trim().toUpperCase();
    const candidates = instruments.filter((inst) => inst.symbol.toUpperCase() === sym);
    const sameProviderMatch = activeProvider
      ? candidates.find((inst) => inst.dataProvider?.toUpperCase() === activeProvider)
      : undefined;
    const spotMatch = candidates.find((inst) => inst.productType === 'SPOT');
    const matched = instrumentId || sameProviderMatch?.id || spotMatch?.id || candidates[0]?.id;
    updateCompareOverlayConfig({
      benchmarkSymbol: sym,
      benchmarkInstrumentId: matched,
    });
    updateMansfieldRsConfig({
      benchmarkSymbol: sym,
      benchmarkInstrumentId: matched,
    });
  };

  const modalBg = isLight ? '#FFFFFF' : '#131722';
  const cardBg = isLight ? '#F8FAFC' : '#1B202C';
  const inputBg = isLight ? '#FFFFFF' : '#1E222D';
  const inputBgInner = isLight ? '#FFFFFF' : '#131722';
  const borderCol = isLight ? '#CBD5E1' : '#2A2E39';
  const primaryText = isLight ? '#0F172A' : '#E0E3EB';
  const secondaryText = isLight ? '#475569' : '#CBD5E1';
  const mutedText = isLight ? '#64748B' : '#848E9C';
  const accentCyan = isLight ? '#0284C7' : '#22D3EE';

  return (
    <div
      data-testid="compare-symbol-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: isLight ? 'rgba(15, 23, 42, 0.42)' : 'rgba(2, 6, 23, 0.65)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        data-testid="compare-symbol-modal"
        style={{
          width: 480,
          maxWidth: '94vw',
          maxHeight: '86vh',
          background: modalBg,
          border: `1px solid ${borderCol}`,
          borderRadius: 10,
          boxShadow: isLight
            ? '0 20px 50px rgba(15, 23, 42, 0.18)'
            : '0 20px 50px rgba(0, 0, 0, 0.65)',
          color: primaryText,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
            borderBottom: `1px solid ${borderCol}`,
            background: isLight ? '#F8FAFC' : undefined,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <GitCompareArrows size={16} color={accentCyan} />
            <span style={{ fontSize: 15, fontWeight: 700 }}>
              Compare Symbol &amp; Mansfield RS Line
            </span>
          </div>
          <button
            type="button"
            data-testid="compare-modal-close"
            onClick={() => setOpen(false)}
            style={{
              background: 'none',
              border: 'none',
              color: mutedText,
              cursor: 'pointer',
              padding: 4,
              display: 'inline-flex',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: 18, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Benchmark Search */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ fontSize: 11.5, fontWeight: 600, color: mutedText, textTransform: 'uppercase' }}>
              Benchmark Symbol (Currently: {activeBenchmarkSymbol})
            </label>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <Search size={14} style={{ position: 'absolute', left: 10, color: '#64748B' }} />
              <input
                type="text"
                data-testid="compare-symbol-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search benchmark (e.g. BTCUSDT, NIFTY, ETHUSDT, EURUSD)..."
                style={{
                  width: '100%',
                  padding: '8px 12px 8px 32px',
                  borderRadius: 6,
                  background: inputBg,
                  border: `1px solid ${borderCol}`,
                  color: primaryText,
                  fontSize: 12.5,
                  outline: 'none',
                }}
              />
            </div>

            {/* Quick Presets */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {QUICK_BENCHMARKS.map((item) => {
                const isActive = activeBenchmarkSymbol.toUpperCase() === item.symbol;
                return (
                  <button
                    key={item.symbol}
                    type="button"
                    data-testid={`compare-quick-${item.symbol}`}
                    onClick={() => selectBenchmark(item.symbol)}
                    style={{
                      padding: '4px 9px',
                      borderRadius: 5,
                      border: isActive ? `1px solid ${accentCyan}` : `1px solid ${borderCol}`,
                      background: isActive
                        ? isLight
                          ? '#E0F2FE'
                          : 'rgba(34, 211, 238, 0.14)'
                        : cardBg,
                      color: isActive ? accentCyan : secondaryText,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {item.symbol}
                  </button>
                );
              })}
            </div>

            {/* Filtered Instrument Suggestions */}
            {query.trim().length > 0 && matchingInstruments.length > 0 && (
              <div
                style={{
                  maxHeight: 130,
                  overflowY: 'auto',
                  border: `1px solid ${borderCol}`,
                  borderRadius: 6,
                  background: isLight ? '#FFFFFF' : '#0F131C',
                }}
              >
                {matchingInstruments.map((inst) => (
                  <button
                    key={inst.id}
                    type="button"
                    onClick={() => {
                      selectBenchmark(inst.symbol, inst.id);
                      setQuery('');
                    }}
                    style={{
                      width: '100%',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '6px 10px',
                      background: 'transparent',
                      border: 'none',
                      borderBottom: `1px solid ${isLight ? '#E2E8F0' : 'rgba(42,46,57,0.45)'}`,
                      color: primaryText,
                      fontSize: 12,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>{inst.symbol}</span>
                    <span style={{ fontSize: 11, color: mutedText }}>
                      {inst.dataProvider} · {inst.assetCategory}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 1. Compare Symbol Overlay Card */}
          <div
            style={{
              padding: 12,
              borderRadius: 8,
              background: cardBg,
              border: `1px solid ${borderCol}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>Compare Symbol Overlay</div>
                <div style={{ fontSize: 11, color: mutedText }}>
                  Plots {activeBenchmarkSymbol} curve directly on {selectedSymbol} chart
                </div>
              </div>
              <input
                type="checkbox"
                data-testid="compare-overlay-toggle"
                checked={compareOverlayConfig.enabled}
                onChange={(e) =>
                  updateCompareOverlayConfig({
                    enabled: e.target.checked,
                    hidden: false,
                    benchmarkSymbol: activeBenchmarkSymbol,
                  })
                }
                style={{ width: 16, height: 16, cursor: 'pointer' }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 12, color: secondaryText }}>Scale Mode</span>
              <select
                data-testid="compare-mode-select"
                value={compareOverlayConfig.mode}
                onChange={(e) =>
                  updateCompareOverlayConfig({
                    mode: e.target.value === 'percent' ? 'percent' : 'rebased',
                  })
                }
                style={{
                  padding: '5px 8px',
                  borderRadius: 5,
                  background: inputBgInner,
                  border: `1px solid ${borderCol}`,
                  color: primaryText,
                  fontSize: 12,
                }}
              >
                <option value="rebased">Rebased to Primary Price (Same Scale)</option>
                <option value="percent">Percentage % Change (Separate Axis)</option>
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, color: secondaryText }}>Line Color</span>
              <div style={{ display: 'flex', gap: 6 }}>
                {COMPARE_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => updateCompareOverlayConfig({ color: hex })}
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: '50%',
                      background: hex,
                      border:
                        compareOverlayConfig.color === hex
                          ? `2px solid ${isLight ? '#0F172A' : '#FFFFFF'}`
                          : `1px solid ${borderCol}`,
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* 2. Mansfield Relative Strength Card */}
          <div
            style={{
              padding: 12,
              borderRadius: 8,
              background: cardBg,
              border: `1px solid ${borderCol}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <TrendingUp size={15} color={accentCyan} />
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>
                    Mansfield Relative Strength (RS Line)
                  </div>
                  <div style={{ fontSize: 11, color: mutedText }}>
                    Above 0 = Outperforming {activeBenchmarkSymbol} (Leader) · Below 0 = Laggard
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                data-testid="mansfield-rs-toggle"
                checked={mansfieldRsConfig.enabled}
                onChange={(e) =>
                  updateMansfieldRsConfig({
                    enabled: e.target.checked,
                    hidden: false,
                    benchmarkSymbol: activeBenchmarkSymbol,
                  })
                }
                style={{ width: 16, height: 16, cursor: 'pointer' }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: secondaryText }}>
                <span>RS Baseline MA Period</span>
                <input
                  type="number"
                  data-testid="mansfield-rs-ma-period"
                  min={5}
                  max={250}
                  value={mansfieldRsConfig.maPeriod}
                  onChange={(e) => updateMansfieldRsConfig({ maPeriod: Number(e.target.value) || 52 })}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 5,
                    background: inputBgInner,
                    border: `1px solid ${borderCol}`,
                    color: primaryText,
                    fontSize: 12,
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: secondaryText }}>
                <span>Signal Smoothing MA</span>
                <input
                  type="number"
                  data-testid="mansfield-rs-signal-period"
                  min={2}
                  max={50}
                  value={mansfieldRsConfig.signalPeriod}
                  onChange={(e) => updateMansfieldRsConfig({ signalPeriod: Number(e.target.value) || 10 })}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 5,
                    background: inputBgInner,
                    border: `1px solid ${borderCol}`,
                    color: primaryText,
                    fontSize: 12,
                  }}
                />
              </label>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            padding: '12px 18px',
            borderTop: `1px solid ${borderCol}`,
            background: isLight ? '#F8FAFC' : undefined,
          }}
        >
          <button
            type="button"
            data-testid="compare-modal-done"
            onClick={() => setOpen(false)}
            style={{
              padding: '6px 16px',
              borderRadius: 5,
              border: 'none',
              background: '#2563EB',
              color: '#FFFFFF',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
