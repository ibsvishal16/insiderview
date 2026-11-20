import React from 'react';
import { useAppStore } from '../../store/useAppStore';

export const ChartWorkspacePlaceholder: React.FC = () => {
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const activeChartType = useAppStore((s) => s.activeChartType);
  const instruments = useAppStore((s) => s.instruments);

  const activeInstrument = instruments.find((i) => i.symbol === selectedSymbol);

  return (
    <main className="chart-workspace" data-testid="chart-workspace">
      <div className="chart-header-overlay">
        <div className="chart-symbol-meta">
          <span className="chart-symbol-title">{selectedSymbol}</span>
          <span className="chart-symbol-subtitle">
            {activeInstrument ? activeInstrument.displayName : 'Instrument Selected'} ·{' '}
            {activeTimeframe} · {activeChartType.toUpperCase()}
          </span>
        </div>

        <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
          FEED: OFFLINE CATALOG (NO EXCHANGE CONNECTED IN PHASE 1)
        </div>
      </div>

      <div className="chart-canvas-placeholder">
        <div className="placeholder-card">
          <div className="placeholder-title">Chart Engine Workspace Slot (Phase 2)</div>
          <p className="placeholder-desc">
            TradingView Lightweight Charts canvas, Candlestick / Line / Heikin Ashi / Renko
            calculators, and Order Flow overlay primitives will mount inside this viewport in Phase
            2. Zero synthetic or fabricated candles are generated.
          </p>

          <div className="placeholder-specs">
            <div className="spec-box">
              <span className="spec-label">ACTIVE SYMBOL</span>
              <span className="spec-value">{selectedSymbol}</span>
            </div>
            <div className="spec-box">
              <span className="spec-label">CATEGORY / PROVIDER</span>
              <span className="spec-value">
                {activeInstrument
                  ? `${activeInstrument.assetCategory} (${activeInstrument.dataProvider})`
                  : 'N/A'}
              </span>
            </div>
            <div className="spec-box">
              <span className="spec-label">TIMEFRAME / BAR TYPE</span>
              <span className="spec-value">
                {activeTimeframe} · {activeChartType}
              </span>
            </div>
            <div className="spec-box">
              <span className="spec-label">PIP SIZE / PRECISION</span>
              <span className="spec-value">
                {activeInstrument
                  ? `${activeInstrument.pipSize} (${activeInstrument.pricePrecision} dec)`
                  : 'N/A'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
};
