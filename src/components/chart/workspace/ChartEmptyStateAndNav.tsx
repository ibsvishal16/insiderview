import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CandlestickChartController } from '../../../chart-engine';
import type {
  Timeframe,
  ChartSettings,
  Instrument,
  ChartType,
} from '../../../types/market';
import { isSecondsTimeframe } from '../../../utils/timeframe';

export interface ChartEmptyStateAndNavProps {
  validCandleCount: number;
  isLoadingCandles: boolean;
  selectedSymbol: string;
  activeTimeframe: Timeframe;
  activeChartType: ChartType;
  candleLoadError: string | null;
  activeInstrument: Instrument | undefined;
  isOptionSymbol: boolean;
  effectivePrecision: number;
  pipSize: number;
  chartSettings: ChartSettings;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  handleResetChartView: (anchor: { timeSec: number; x: number } | null, source: string) => Promise<void>;
}

export const ChartEmptyStateAndNav: React.FC<ChartEmptyStateAndNavProps> = ({
  validCandleCount,
  isLoadingCandles,
  selectedSymbol,
  activeTimeframe,
  activeChartType,
  candleLoadError,
  activeInstrument,
  isOptionSymbol,
  effectivePrecision,
  pipSize,
  chartSettings,
  controllerRef,
  handleResetChartView,
}) => (
  <>
        {validCandleCount === 0 && !isLoadingCandles && (
          <div
            data-testid="chart-empty-state"
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 10,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
              padding: 24,
            }}
          >
            <div className="placeholder-card">
              <div className="placeholder-title" data-testid="empty-state-title">
                {isLoadingCandles
                  ? `Loading ${selectedSymbol} (${activeTimeframe})…`
                  : isSecondsTimeframe(activeTimeframe)
                    ? `Waiting for Live ${activeTimeframe} Trades`
                    : candleLoadError && /rate-limit cooldown|cooling down|429/i.test(candleLoadError)
                      ? `Syncing ${selectedSymbol} History…`
                      : `Waiting for ${selectedSymbol} Market History`}
              </div>
              <p className="placeholder-desc" data-testid="empty-state-description">
                {isLoadingCandles
                  ? `Hydrating local DuckDB & Parquet storage for ${selectedSymbol} (${activeTimeframe})…`
                  : isSecondsTimeframe(activeTimeframe)
                    ? `Connected live WebSocket trades for ${selectedSymbol} build ${activeTimeframe} candles in real time as market trades execute.`
                    : `No cached OHLCV candles yet for ${selectedSymbol} (${activeTimeframe}) in local DuckDB storage. Real exchange candles will load automatically — zero synthetic bars are ever fabricated.`}
              </p>

              <div className="placeholder-specs">
                <div className="spec-box">
                  <span className="spec-label">ACTIVE SYMBOL</span>
                  <span className="spec-value" data-testid="empty-state-symbol">
                    {selectedSymbol}
                  </span>
                </div>
                <div className="spec-box">
                  <span className="spec-label">CATEGORY / PROVIDER</span>
                  <span className="spec-value">
                    {activeInstrument
                      ? `${activeInstrument.assetCategory} (${activeInstrument.dataProvider})`
                      : isOptionSymbol
                        ? 'OPTIONS (DERIVATIVE)'
                        : 'OFFLINE_CATALOG'}
                  </span>
                </div>
                <div className="spec-box">
                  <span className="spec-label">SELECTED TIMEFRAME</span>
                  <span className="spec-value" data-testid="empty-state-timeframe">
                    {activeTimeframe} · {activeChartType}
                  </span>
                </div>
                <div className="spec-box">
                  <span className="spec-label">STORED BARS / PRECISION</span>
                  <span className="spec-value">
                    0 bars ({effectivePrecision} dec · pip {pipSize})
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {chartSettings.navButtonsVisibility !== 'hidden' && (
          <div
            className={`chart-nav-buttons ${
              chartSettings.navButtonsVisibility === 'hover' ? 'chart-nav-buttons--hover' : 'chart-nav-buttons--always'
            }`}
            data-testid="chart-nav-buttons"
          >
            <button
              type="button"
              title="Zoom Out"
              aria-label="Zoom Out"
              data-testid="chart-nav-zoom-out"
              onClick={() => controllerRef.current?.zoomOut()}
            >
              <ZoomOut size={14} />
            </button>
            <button
              type="button"
              title="Zoom In"
              aria-label="Zoom In"
              data-testid="chart-nav-zoom-in"
              onClick={() => controllerRef.current?.zoomIn()}
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              title="Scroll Left"
              aria-label="Scroll Left"
              data-testid="chart-nav-pan-left"
              onClick={() => controllerRef.current?.panByPixels(-120)}
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              title="Scroll Right"
              aria-label="Scroll Right"
              data-testid="chart-nav-pan-right"
              onClick={() => controllerRef.current?.panByPixels(120)}
            >
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              title="Reset Chart View"
              aria-label="Reset Chart View"
              data-testid="chart-nav-reset"
              onClick={() => void handleResetChartView(null, 'navButtons.reset')}
            >
              <RotateCcw size={13} />
            </button>
          </div>
        )}
  </>
);
