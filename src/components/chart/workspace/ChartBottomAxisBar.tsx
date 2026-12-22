import React from 'react';
import { CandlestickChartController } from '../../../chart-engine';
import type { DateRangePresetId } from '../../../chart-engine/date-range-presets';
import { ChartDateRangeBar } from '../ChartDateRangeBar';
import type { AppThemeId, ChartSettings } from '../../../types/market';
import type { AppState } from '../../../store/types';

export interface ChartBottomAxisBarProps {
  chartSettings: ChartSettings;
  appTheme: AppThemeId;
  activeDateRangePreset: DateRangePresetId | null;
  dateRangeAnchorMs: number;
  isReplayActive: boolean;
  isApplyingDateRange: boolean;
  isAutoScaleActive: boolean;
  controllerRef: React.MutableRefObject<CandlestickChartController | null>;
  onSelectDateRangePreset: (preset: DateRangePresetId) => void;
  onGoToDate: (timestampMs: number) => void;
  setIsAutoScaleActive: React.Dispatch<React.SetStateAction<boolean>>;
  updateChartSettings: AppState['updateChartSettings'];
}

export const ChartBottomAxisBar: React.FC<ChartBottomAxisBarProps> = ({
  chartSettings,
  appTheme,
  activeDateRangePreset,
  dateRangeAnchorMs,
  isReplayActive,
  isApplyingDateRange,
  isAutoScaleActive,
  controllerRef,
  onSelectDateRangePreset: handleSelectDateRangePreset,
  onGoToDate: handleGoToDate,
  setIsAutoScaleActive,
  updateChartSettings,
}) => (
  <>
      {(() => {
        const effectiveScaleMode = chartSettings.logScale
          ? 'logarithmic'
          : chartSettings.priceScaleMode;
        const isPercent = effectiveScaleMode === 'percentage';
        const isLog = effectiveScaleMode === 'logarithmic';
        const isDarkTheme = appTheme !== 'light';
        const barBg = isDarkTheme ? 'var(--bg-canvas)' : '#FFFFFF';
        const barBorder = isDarkTheme ? 'var(--border-subtle)' : '#EBEBEB';
        const inactiveColor = isDarkTheme ? 'var(--text-primary)' : '#0F0F0F';
        const activeBg = isDarkTheme ? 'rgba(41, 98, 255, 0.22)' : '#E3EFFD';
        const activeColor = isDarkTheme ? '#5B9CF6' : '#2962FF';
        const btnStyle = (active: boolean): React.CSSProperties => ({
          background: active ? activeBg : 'transparent',
          color: active ? activeColor : inactiveColor,
          border: 'none',
          borderRadius: 4,
          padding: '1px 7px',
          height: 22,
          minWidth: 22,
          fontSize: 13,
          fontWeight: active ? 700 : 500,
          lineHeight: '20px',
          cursor: 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          letterSpacing: '0',
          transition: 'background 120ms ease, color 120ms ease',
        });

        return (
          <div
            className="chart-bottom-axis-bar"
            data-testid="chart-bottom-axis-bar"
            style={{
              flexShrink: 0,
              height: 30,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0 8px',
              backgroundColor: barBg,
              borderTop: `1px solid ${barBorder}`,
              zIndex: 24,
              position: 'relative',
              userSelect: 'none',
            }}
          >
            <ChartDateRangeBar
              activePreset={activeDateRangePreset}
              anchorMs={dateRangeAnchorMs}
              isDarkTheme={isDarkTheme}
              isReplayActive={isReplayActive}
              isLoadingRange={isApplyingDateRange}
              onSelectPreset={handleSelectDateRangePreset}
              onGoToDate={handleGoToDate}
            />

            <div
              className="chart-price-scale-footer"
              data-testid="chart-price-scale-footer"
              data-interactive-overlay="true"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                pointerEvents: 'auto',
                userSelect: 'none',
              }}
            >
              <button
                type="button"
                data-testid="price-scale-percent-btn"
                aria-label="Toggle Percentage Price Scale"
                aria-pressed={isPercent}
                title="Percentage Scale (%)"
                style={btnStyle(isPercent)}
                onClick={() => {
                  const next = isPercent ? 'regular' : 'percentage';
                  updateChartSettings({ priceScaleMode: next, logScale: false });
                }}
              >
                %
              </button>
              <button
                type="button"
                data-testid="price-scale-log-btn"
                aria-label="Toggle Logarithmic Price Scale"
                aria-pressed={isLog}
                title="Logarithmic Scale (Log)"
                style={btnStyle(isLog)}
                onClick={() => {
                  const next = isLog ? 'regular' : 'logarithmic';
                  updateChartSettings({
                    priceScaleMode: next,
                    logScale: next === 'logarithmic',
                  });
                }}
              >
                log
              </button>
              <button
                type="button"
                data-testid="price-scale-auto-btn"
                aria-label="Toggle Auto Price Scale"
                aria-pressed={isAutoScaleActive}
                title="Auto Scale (Fits Data to Screen)"
                style={btnStyle(isAutoScaleActive)}
                onClick={() => {
                  const next = !isAutoScaleActive;
                  controllerRef.current?.setAutoScale(next);
                  setIsAutoScaleActive(next);
                  updateChartSettings({ autoScale: next });
                }}
              >
                A
              </button>
            </div>
          </div>
        );
      })()}
  </>
);
