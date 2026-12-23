import React, { useMemo, useState } from 'react';
import {
  Bookmark,
  CalendarClock,
  CandlestickChart,
  Check,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Cloud,
  Columns3,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Star,
  Trash2,
} from 'lucide-react';
import {
  HTF_CANDLE_TIMEFRAMES,
  formatHtfTimeframeLabel,
  parseCustomHtfTimeframes,
  type HtfCandleTimeframe,
} from '../../chart-engine';
import { resolveEffectiveBubbleMode } from '../../chart-engine/institutional-volume-bubbles';
import {
  DEFAULT_VOLUME_BUBBLE_SETTINGS,
  VOLUME_BUBBLE_MODE_PRESETS,
  type ChartSettings,
  type IndicatorTemplate,
  type InstitutionalVolumeBubbleSettings,
  type Timeframe,
  type VolumeBubbleMode,
} from '../../types/market';
import type { MobileSymbolEntry } from '../mobileMarketFeed';
import type { MobileAppViewContext } from './mobileAppViewTypes';

export interface MobileOverlaysPanelProps {
  chartSettings: ChartSettings;
  onUpdateChartSettings: (partial: Partial<ChartSettings>) => void;
  volumeBubbleSettings?: InstitutionalVolumeBubbleSettings;
  onUpdateVolumeBubbleSettings?: (partial: Partial<InstitutionalVolumeBubbleSettings>) => void;
  onResetVolumeBubbleSettings?: () => void;
  activeTimeframe?: Timeframe;
  activeSymbol?: MobileSymbolEntry;
  P: MobileAppViewContext['P'];
  isLight: boolean;
}

export const MobileOverlaysPanel: React.FC<MobileOverlaysPanelProps> = ({
  chartSettings,
  onUpdateChartSettings,
  volumeBubbleSettings = DEFAULT_VOLUME_BUBBLE_SETTINGS,
  onUpdateVolumeBubbleSettings,
  onResetVolumeBubbleSettings,
  activeTimeframe = '15m',
  activeSymbol,
  P,
  isLight,
}) => {
  const [vbSettingsExpanded, setVbSettingsExpanded] = useState(false);
  const htfMode = chartSettings.htfCandlesMode || 'single';
  const selectedHtfList = useMemo(
    () => parseCustomHtfTimeframes(chartSettings.htfCandlesCustomTimeframes || '4h'),
    [chartSettings.htfCandlesCustomTimeframes],
  );
  const selectedHtfSet = useMemo(() => new Set<HtfCandleTimeframe>(selectedHtfList), [selectedHtfList]);

  const handleToggleHtfTf = (tf: HtfCandleTimeframe) => {
    if (htfMode === 'single') {
      onUpdateChartSettings({
        showHtfCandles: true,
        htfCandlesHidden: false,
        htfCandlesMode: 'single',
        htfCandlesCustomTimeframes: tf,
      });
      return;
    }
    if (htfMode === 'auto') {
      onUpdateChartSettings({
        showHtfCandles: true,
        htfCandlesHidden: false,
        htfCandlesMode: 'single',
        htfCandlesCustomTimeframes: tf,
      });
      return;
    }
    const next = new Set<HtfCandleTimeframe>(selectedHtfList);
    if (next.has(tf)) {
      if (next.size > 1) next.delete(tf);
    } else {
      if (next.size >= 3) {
        const first = Array.from(next)[0];
        if (first) next.delete(first);
      }
      next.add(tf);
    }
    const ordered = HTF_CANDLE_TIMEFRAMES.filter((item) => next.has(item));
    onUpdateChartSettings({
      showHtfCandles: true,
      htfCandlesHidden: false,
      htfCandlesMode: 'custom',
      htfCandlesCustomTimeframes: ordered.join(','),
    });
  };

  const sepActive = Boolean(
    chartSettings.showPeriodSeparators ||
      chartSettings.periodSeparatorAutoMode ||
      chartSettings.showDayBreak ||
      chartSettings.showWeekBreak ||
      chartSettings.showMonthBreak ||
      chartSettings.showYearBreak,
  );
  const htfActive = Boolean(chartSettings.showHtfCandles && !chartSettings.htfCandlesHidden);
  const newsActive = Boolean(chartSettings.eventsShowEconomic && !chartSettings.economicNewsHidden);
  const vbActive = Boolean(volumeBubbleSettings.enabled && !volumeBubbleSettings.hidden);
  const vbResolvedMode = resolveEffectiveBubbleMode(volumeBubbleSettings.mode, activeTimeframe);
  const vbIsForex =
    activeSymbol?.provider === 'EXNESS_API' ||
    activeSymbol?.category === 'FOREX' ||
    activeSymbol?.category === 'METALS';

  const handleSelectBubbleMode = (mode: VolumeBubbleMode) => {
    if (!onUpdateVolumeBubbleSettings) return;
    if (mode === 'auto') {
      const autoResolved = resolveEffectiveBubbleMode('auto', activeTimeframe);
      onUpdateVolumeBubbleSettings({
        enabled: true,
        hidden: false,
        mode: 'auto',
        ...VOLUME_BUBBLE_MODE_PRESETS[autoResolved],
      });
      return;
    }
    onUpdateVolumeBubbleSettings({
      enabled: true,
      hidden: false,
      mode,
      ...VOLUME_BUBBLE_MODE_PRESETS[mode],
    });
  };

  const pillBtnStyle = (active: boolean): React.CSSProperties => ({
    padding: '4px 8px',
    borderRadius: 7,
    border: `1px solid ${active ? P.accent : P.borderStrong}`,
    backgroundColor: active ? P.accentSoft : P.surfaceAlt,
    color: active ? P.accentText : P.text,
    fontSize: 10.5,
    fontWeight: 700,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  });

  const sectionCardStyle: React.CSSProperties = {
    padding: 10,
    borderRadius: 10,
    backgroundColor: P.inputBg,
    border: `1px solid ${P.border}`,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  };

  return (
    <div data-testid="mobile-overlays-panel" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
      {/* 0. Big Trade Bubbles (Institutional Volume Bubbles) */}
      <div style={sectionCardStyle} data-testid="mobile-volume-bubbles-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <CircleDot size={14} color="#089981" style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                  Big Trade Bubbles
                </span>
                {vbActive && (
                  <span
                    style={{
                      fontSize: 9,
                      fontWeight: 700,
                      padding: '1px 5px',
                      borderRadius: 4,
                      backgroundColor: P.accentSoft,
                      color: P.accentText,
                      textTransform: 'uppercase',
                    }}
                  >
                    {vbResolvedMode}
                  </span>
                )}
              </div>
              <div style={{ fontSize: 10, color: P.muted }}>
                {vbIsForex
                  ? 'OHLC Effort Climax · Tap bubble to inspect'
                  : 'Real Orderflow Delta · Tap bubble for Buyer/Seller %'}
              </div>
            </div>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
            <button
              type="button"
              data-testid="mobile-vb-settings-toggle"
              aria-label="Big Trade Bubbles Settings"
              onClick={() => setVbSettingsExpanded((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '3px 7px',
                borderRadius: 7,
                border: `1px solid ${vbSettingsExpanded ? P.accent : P.borderStrong}`,
                backgroundColor: vbSettingsExpanded ? P.accentSoft : P.surfaceAlt,
                color: vbSettingsExpanded ? P.accentText : P.muted,
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <SlidersHorizontal size={11} />
              {vbSettingsExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
            </button>
            <button
              type="button"
              data-testid="mobile-toggle-volume-bubbles"
              onClick={() =>
                onUpdateVolumeBubbleSettings?.({
                  enabled: !vbActive,
                  hidden: false,
                })
              }
              style={{
                padding: '3px 9px',
                borderRadius: 999,
                border: `1px solid ${vbActive ? P.accent : P.borderStrong}`,
                backgroundColor: vbActive ? 'rgba(16,185,129,0.2)' : P.surfaceAlt,
                color: vbActive ? P.green : P.muted,
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {vbActive ? 'ON ✓' : 'OFF'}
            </button>
          </div>
        </div>

        {/* Mode Selector (Auto / Scalp / Day / Swing) */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
          {(
            [
              { id: 'auto', label: 'Auto' },
              { id: 'scalp', label: 'Scalp' },
              { id: 'day', label: 'Day' },
              { id: 'swing', label: 'Swing' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              data-testid={`mobile-vb-mode-${m.id}`}
              onClick={() => handleSelectBubbleMode(m.id)}
              style={pillBtnStyle(vbActive && volumeBubbleSettings.mode === m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* Expandable Settings Drawer */}
        {vbSettingsExpanded && (
          <div
            data-testid="mobile-vb-settings-drawer"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              paddingTop: 6,
              borderTop: `1px solid ${P.border}`,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: P.muted, minWidth: 82 }}>
                Percentile P{volumeBubbleSettings.percentileCutoff}
              </span>
              <input
                type="range"
                data-testid="mobile-vb-percentile-slider"
                aria-label="Bubble Percentile Cutoff"
                min={85}
                max={99.5}
                step={0.5}
                value={volumeBubbleSettings.percentileCutoff}
                onChange={(e) =>
                  onUpdateVolumeBubbleSettings?.({ percentileCutoff: Number(e.target.value) })
                }
                style={{ flex: 1 }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: P.muted, minWidth: 82 }}>
                RelVol {volumeBubbleSettings.minRelativeVolume.toFixed(1)}×
              </span>
              <input
                type="range"
                data-testid="mobile-vb-rvol-slider"
                aria-label="Bubble Minimum Relative Volume"
                min={1.0}
                max={4.5}
                step={0.1}
                value={volumeBubbleSettings.minRelativeVolume}
                onChange={(e) =>
                  onUpdateVolumeBubbleSettings?.({ minRelativeVolume: Number(e.target.value) })
                }
                style={{ flex: 1 }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: P.muted, minWidth: 82 }}>
                Max {volumeBubbleSettings.maxVisibleBubbles} · Op {Math.round(volumeBubbleSettings.opacity * 100)}%
              </span>
              <input
                type="range"
                data-testid="mobile-vb-max-slider"
                aria-label="Max Visible Bubbles"
                min={8}
                max={60}
                step={2}
                value={volumeBubbleSettings.maxVisibleBubbles}
                onChange={(e) =>
                  onUpdateVolumeBubbleSettings?.({ maxVisibleBubbles: Number(e.target.value) })
                }
                style={{ flex: 1 }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: P.muted, minWidth: 82 }}>
                Opacity {Math.round(volumeBubbleSettings.opacity * 100)}%
              </span>
              <input
                type="range"
                aria-label="Bubble Opacity"
                min={25}
                max={100}
                step={5}
                value={Math.round(volumeBubbleSettings.opacity * 100)}
                onChange={(e) =>
                  onUpdateVolumeBubbleSettings?.({ opacity: Number(e.target.value) / 100 })
                }
                style={{ flex: 1 }}
              />
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {(
                [
                  { key: 'showDeltaSplit', label: 'Delta Pie' },
                  { key: 'showTrappedRing', label: 'Trapped Ring' },
                  { key: 'showInstitutionalRays', label: 'Inst Rays' },
                  { key: 'contextKeyLevelDimming', label: 'Key-Level Dim' },
                  { key: 'showVolumeText', label: 'Vol Text' },
                  { key: 'useNotionalUsd', label: 'USD $' },
                  { key: 'useTimeOfDayNorm', label: 'ToD Norm' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  data-testid={`mobile-vb-opt-${opt.key}`}
                  onClick={() =>
                    onUpdateVolumeBubbleSettings?.({
                      [opt.key]: !volumeBubbleSettings[opt.key],
                    })
                  }
                  style={pillBtnStyle(Boolean(volumeBubbleSettings[opt.key]))}
                >
                  {opt.label}
                </button>
              ))}
              {onResetVolumeBubbleSettings && (
                <button
                  type="button"
                  data-testid="mobile-vb-reset-btn"
                  onClick={onResetVolumeBubbleSettings}
                  style={{
                    ...pillBtnStyle(false),
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <RotateCcw size={10} />
                  Reset
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 1. All-in-One Period Separators & Key Levels Matrix */}
      <div style={sectionCardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Columns3 size={14} color={P.accentText} />
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                Period Separators &amp; Key Levels
              </div>
              <div style={{ fontSize: 10, color: P.muted }}>DO/WO/MO/YO · PDH/PDL · History Breaks</div>
            </div>
          </div>
          <button
            type="button"
            data-testid="mobile-toggle-period-separators"
            onClick={() =>
              onUpdateChartSettings(
                sepActive
                  ? {
                      showPeriodSeparators: false,
                      periodSeparatorAutoMode: false,
                      showDayBreak: false,
                      showWeekBreak: false,
                      showMonthBreak: false,
                      showYearBreak: false,
                    }
                  : {
                      showPeriodSeparators: true,
                      periodSeparatorAutoMode: true,
                    },
              )
            }
            style={{
              padding: '3px 9px',
              borderRadius: 999,
              border: `1px solid ${sepActive ? P.accent : P.borderStrong}`,
              backgroundColor: sepActive ? 'rgba(16,185,129,0.2)' : P.surfaceAlt,
              color: sepActive ? P.green : P.muted,
              fontSize: 10.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {sepActive ? 'ON ✓' : 'OFF'}
          </button>
        </div>

        {/* Presets */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
          <button
            type="button"
            data-testid="mobile-sep-preset-auto"
            onClick={() =>
              onUpdateChartSettings({
                showPeriodSeparators: true,
                periodSeparatorAutoMode: true,
                showDayBreak: false,
                showWeekBreak: false,
                showMonthBreak: false,
                showYearBreak: false,
                showDayVertical: false,
                showWeekVertical: false,
                showMonthVertical: false,
                showYearVertical: false,
                showDayHorizontal: true,
                showWeekHorizontal: true,
                showMonthHorizontal: false,
                showYearHorizontal: false,
                showPrevDayHighLow: false,
                showPrevWeekHighLow: false,
                showPrevMonthHighLow: false,
                showPrevYearHighLow: false,
              })
            }
            style={pillBtnStyle(Boolean(chartSettings.periodSeparatorAutoMode && chartSettings.showPeriodSeparators))}
          >
            Auto (TV)
          </button>
          <button
            type="button"
            data-testid="mobile-sep-preset-intraday"
            onClick={() =>
              onUpdateChartSettings({
                showPeriodSeparators: true,
                periodSeparatorAutoMode: false,
                showDayBreak: true,
                showWeekBreak: false,
                showMonthBreak: false,
                showYearBreak: false,
                showDayVertical: true,
                showDayHorizontal: true,
                showWeekVertical: false,
                showWeekHorizontal: true,
                showMonthVertical: false,
                showMonthHorizontal: false,
                showYearVertical: false,
                showYearHorizontal: false,
                showPrevDayHighLow: true,
                showPrevWeekHighLow: false,
                showPrevMonthHighLow: false,
                showPrevYearHighLow: false,
              })
            }
            style={pillBtnStyle(Boolean(chartSettings.showPeriodSeparators && chartSettings.showPrevDayHighLow && chartSettings.showDayBreak))}
          >
            Intraday
          </button>
          <button
            type="button"
            data-testid="mobile-sep-preset-swing"
            onClick={() =>
              onUpdateChartSettings({
                showPeriodSeparators: true,
                periodSeparatorAutoMode: false,
                showDayBreak: false,
                showWeekBreak: true,
                showMonthBreak: true,
                showYearBreak: false,
                showDayVertical: false,
                showDayHorizontal: false,
                showWeekVertical: true,
                showWeekHorizontal: true,
                showMonthVertical: true,
                showMonthHorizontal: true,
                showYearVertical: false,
                showYearHorizontal: false,
                showPrevDayHighLow: false,
                showPrevWeekHighLow: true,
                showPrevMonthHighLow: true,
                showPrevYearHighLow: false,
              })
            }
            style={pillBtnStyle(Boolean(chartSettings.showPeriodSeparators && chartSettings.showPrevWeekHighLow && chartSettings.showPrevMonthHighLow))}
          >
            Swing
          </button>
          <button
            type="button"
            onClick={() =>
              onUpdateChartSettings({
                showPeriodSeparators: false,
                periodSeparatorAutoMode: false,
                showDayBreak: false,
                showWeekBreak: false,
                showMonthBreak: false,
                showYearBreak: false,
              })
            }
            style={pillBtnStyle(!sepActive)}
          >
            Off
          </button>
        </div>

        {/* Compact MO / WO / DO / YO Matrix */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {(
            [
              {
                code: 'DO',
                label: 'Day',
                vKey: 'showDayVertical',
                hKey: 'showDayHorizontal',
                hlKey: 'showPrevDayHighLow',
                bKey: 'showDayBreak',
              },
              {
                code: 'WO',
                label: 'Week',
                vKey: 'showWeekVertical',
                hKey: 'showWeekHorizontal',
                hlKey: 'showPrevWeekHighLow',
                bKey: 'showWeekBreak',
              },
              {
                code: 'MO',
                label: 'Month',
                vKey: 'showMonthVertical',
                hKey: 'showMonthHorizontal',
                hlKey: 'showPrevMonthHighLow',
                bKey: 'showMonthBreak',
              },
              {
                code: 'YO',
                label: 'Year',
                vKey: 'showYearVertical',
                hKey: 'showYearHorizontal',
                hlKey: 'showPrevYearHighLow',
                bKey: 'showYearBreak',
              },
            ] as const
          ).map((row) => (
            <div
              key={row.code}
              style={{
                display: 'grid',
                gridTemplateColumns: '48px repeat(4, 1fr)',
                gap: 4,
                alignItems: 'center',
              }}
            >
              <span style={{ fontSize: 10.5, fontWeight: 700, color: P.text }}>{row.label}</span>
              <button
                type="button"
                onClick={() =>
                  onUpdateChartSettings({
                    showPeriodSeparators: true,
                    [row.vKey]: !chartSettings[row.vKey],
                  })
                }
                style={pillBtnStyle(Boolean(chartSettings.showPeriodSeparators && chartSettings[row.vKey]))}
              >
                V
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateChartSettings({
                    showPeriodSeparators: true,
                    [row.hKey]: !chartSettings[row.hKey],
                  })
                }
                style={pillBtnStyle(Boolean(chartSettings.showPeriodSeparators && chartSettings[row.hKey]))}
              >
                {row.code}
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateChartSettings({
                    showPeriodSeparators: true,
                    [row.hlKey]: !chartSettings[row.hlKey],
                  })
                }
                style={pillBtnStyle(Boolean(chartSettings.showPeriodSeparators && chartSettings[row.hlKey]))}
              >
                P-H/L
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateChartSettings({
                    periodSeparatorAutoMode: false,
                    [row.bKey]: !chartSettings[row.bKey],
                  })
                }
                style={pillBtnStyle(Boolean(chartSettings[row.bKey]))}
              >
                Brk
              </button>
            </div>
          ))}
        </div>

        {/* Rollover Alignment + Opacity */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ fontSize: 10.5, color: P.muted }}>Rollover</span>
          <div style={{ display: 'flex', gap: 4 }}>
            {(
              [
                { id: 'auto', label: 'Auto' },
                { id: 'utc', label: 'UTC' },
                { id: 'ny', label: 'NY 17' },
                { id: 'ist', label: 'IST' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onUpdateChartSettings({ periodSeparatorAlignment: m.id })}
                style={pillBtnStyle((chartSettings.periodSeparatorAlignment || 'auto') === m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 10.5, color: P.muted, minWidth: 46 }}>
            Opacity {Math.round((chartSettings.periodSeparatorOpacity ?? 0.85) * 100)}%
          </span>
          <input
            type="range"
            aria-label="Period Separators Opacity"
            min={20}
            max={100}
            step={5}
            value={Math.round((chartSettings.periodSeparatorOpacity ?? 0.85) * 100)}
            onChange={(e) => onUpdateChartSettings({ periodSeparatorOpacity: Number(e.target.value) / 100 })}
            style={{ flex: 1 }}
          />
        </div>
      </div>

      {/* 2. HTF Candles Overlay */}
      <div style={sectionCardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <CandlestickChart size={14} color="#10B981" />
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>HTF Candles Overlay</div>
              <div style={{ fontSize: 10, color: P.muted }}>Live right-margin higher-timeframe candles</div>
            </div>
          </div>
          <button
            type="button"
            data-testid="mobile-toggle-htf-candles"
            onClick={() =>
              onUpdateChartSettings({
                showHtfCandles: !htfActive,
                htfCandlesHidden: false,
              })
            }
            style={{
              padding: '3px 9px',
              borderRadius: 999,
              border: `1px solid ${htfActive ? P.accent : P.borderStrong}`,
              backgroundColor: htfActive ? 'rgba(16,185,129,0.2)' : P.surfaceAlt,
              color: htfActive ? P.green : P.muted,
              fontSize: 10.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {htfActive ? 'ON ✓' : 'OFF'}
          </button>
        </div>

        {/* Mode selector */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 5 }}>
          {(
            [
              { id: 'single', label: 'Single TF' },
              { id: 'custom', label: 'Multi (1–3)' },
              { id: 'auto', label: 'Auto' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              data-testid={`mobile-htf-mode-${m.id}`}
              onClick={() =>
                onUpdateChartSettings({
                  showHtfCandles: true,
                  htfCandlesHidden: false,
                  htfCandlesMode: m.id,
                  ...(m.id === 'single' && selectedHtfList.length > 0
                    ? { htfCandlesCustomTimeframes: selectedHtfList[0] }
                    : {}),
                })
              }
              style={pillBtnStyle(htfMode === m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* All 9 Timeframe Pills */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 4 }}>
          {HTF_CANDLE_TIMEFRAMES.map((tf) => {
            const active =
              htfMode === 'single'
                ? selectedHtfList[0] === tf
                : htfMode === 'custom'
                  ? selectedHtfSet.has(tf)
                  : false;
            return (
              <button
                key={tf}
                type="button"
                data-testid={`mobile-htf-tf-${tf}`}
                onClick={() => handleToggleHtfTf(tf)}
                style={pillBtnStyle(active)}
              >
                {formatHtfTimeframeLabel(tf)}
              </button>
            );
          })}
        </div>

        {/* Count + Timer + Open Line */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 10.5, color: P.muted }}>Bars:</span>
            {([1, 2, 3] as const).map((cnt) => (
              <button
                key={cnt}
                type="button"
                onClick={() => onUpdateChartSettings({ htfCandlesCount: cnt })}
                style={pillBtnStyle((chartSettings.htfCandlesCount ?? 2) === cnt)}
              >
                {cnt}
              </button>
            ))}
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <button
              type="button"
              onClick={() => onUpdateChartSettings({ htfCandlesShowTimer: !(chartSettings.htfCandlesShowTimer ?? true) })}
              style={pillBtnStyle(chartSettings.htfCandlesShowTimer ?? true)}
            >
              Timer
            </button>
            <button
              type="button"
              onClick={() => onUpdateChartSettings({ htfCandlesShowOpenLine: !chartSettings.htfCandlesShowOpenLine })}
              style={pillBtnStyle(Boolean(chartSettings.htfCandlesShowOpenLine))}
            >
              Open Line
            </button>
          </div>
        </div>
      </div>

      {/* 3. High-Impact Economic News Markers */}
      <div style={sectionCardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <CalendarClock size={14} color={isLight ? '#DC2626' : '#F87171'} />
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: P.textStrong }}>
                Economic News Markers
              </div>
              <div style={{ fontSize: 10, color: P.muted }}>CPI · NFP · FOMC · RBI · ECB · BOE</div>
            </div>
          </div>
          <button
            type="button"
            data-testid="mobile-toggle-economic-news"
            onClick={() =>
              onUpdateChartSettings({
                eventsShowEconomic: !newsActive,
                economicNewsHidden: false,
                ...(!newsActive ? { eventsMarkersVisible: true } : {}),
              })
            }
            style={{
              padding: '3px 9px',
              borderRadius: 999,
              border: `1px solid ${newsActive ? P.accent : P.borderStrong}`,
              backgroundColor: newsActive ? 'rgba(16,185,129,0.2)' : P.surfaceAlt,
              color: newsActive ? P.green : P.muted,
              fontSize: 10.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {newsActive ? 'ON ✓' : 'OFF'}
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          <button
            type="button"
            data-testid="mobile-news-impact-high"
            onClick={() =>
              onUpdateChartSettings({
                eventsShowEconomic: true,
                economicNewsHidden: false,
                economicNewsImpactFilter: 'high',
              })
            }
            style={pillBtnStyle((chartSettings.economicNewsImpactFilter || 'high') === 'high')}
          >
            High Only
          </button>
          <button
            type="button"
            data-testid="mobile-news-impact-all"
            onClick={() =>
              onUpdateChartSettings({
                eventsShowEconomic: true,
                economicNewsHidden: false,
                eventsMarkersVisible: true,
                economicNewsImpactFilter: 'high_medium',
              })
            }
            style={pillBtnStyle(chartSettings.economicNewsImpactFilter === 'high_medium')}
          >
            High + Med
          </button>
          <button
            type="button"
            data-testid="mobile-news-impact-all-tiers"
            onClick={() =>
              onUpdateChartSettings({
                eventsShowEconomic: true,
                economicNewsHidden: false,
                eventsMarkersVisible: true,
                economicNewsImpactFilter: 'all',
              })
            }
            style={pillBtnStyle(chartSettings.economicNewsImpactFilter === 'all')}
          >
            H + M + L
          </button>
          <button
            type="button"
            onClick={() =>
              onUpdateChartSettings({
                economicNewsCurrencyScope:
                  (chartSettings.economicNewsCurrencyScope || 'auto') === 'auto' ? 'all_major' : 'auto',
              })
            }
            style={pillBtnStyle((chartSettings.economicNewsCurrencyScope || 'auto') === 'auto')}
          >
            {(chartSettings.economicNewsCurrencyScope || 'auto') === 'auto' ? 'Auto Symbol' : 'All Major'}
          </button>
          <button
            type="button"
            onClick={() =>
              onUpdateChartSettings({
                economicNewsShowVerticalLines: !Boolean(chartSettings.economicNewsShowVerticalLines),
              })
            }
            style={pillBtnStyle(Boolean(chartSettings.economicNewsShowVerticalLines))}
          >
            V-Lines
          </button>
          <button
            type="button"
            onClick={() =>
              onUpdateChartSettings({
                economicNewsShowCountdown: !(chartSettings.economicNewsShowCountdown ?? true),
              })
            }
            style={pillBtnStyle(chartSettings.economicNewsShowCountdown ?? true)}
          >
            Countdown
          </button>
        </div>
      </div>
    </div>
  );
};

export interface MobileTemplatesPanelProps {
  templates: readonly IndicatorTemplate[];
  activeTemplateId: string | null;
  cloudSynced: boolean;
  onSaveTemplate: (name: string) => void;
  onApplyTemplate: (templateId: string) => void;
  onToggleFavorite: (templateId: string) => void;
  onDeleteTemplate: (templateId: string) => void;
  P: MobileAppViewContext['P'];
  isLight: boolean;
}

function summarizeTemplate(tpl: IndicatorTemplate): string {
  const parts: string[] = [];
  const enabledInds = tpl.indicators.filter((i) => i.enabled !== false).length;
  if (enabledInds > 0) parts.push(`${enabledInds} ind`);
  const ov = tpl.overlays;
  if (ov.volumeProfileEnabled) parts.push('VRVP');
  if (ov.svpEnabled) parts.push('SVP');
  if (ov.pvpEnabled) parts.push('PVP');
  if (ov.vdpEnabled) parts.push('VDP');
  if (ov.marketProfileEnabled) parts.push('TPO');
  if (ov.volumeBubblesEnabled) parts.push('Bubbles');
  if (ov.htfCandlesEnabled) {
    parts.push(`HTF ${ov.htfCandlesCustomTimeframes || '4H'}`);
  }
  if (ov.periodSeparatorsEnabled) parts.push('Sep');
  if (ov.economicNewsEnabled) parts.push('News');
  return parts.length > 0 ? parts.join(' · ') : 'Clean chart';
}

export const MobileTemplatesPanel: React.FC<MobileTemplatesPanelProps> = ({
  templates,
  activeTemplateId,
  cloudSynced,
  onSaveTemplate,
  onApplyTemplate,
  onToggleFavorite,
  onDeleteTemplate,
  P,
  isLight,
}) => {
  const [nameInput, setNameInput] = useState('');

  const sortedTemplates = useMemo(() => {
    return [...templates].sort((a, b) => {
      const favDiff = Number(Boolean(b.favorite)) - Number(Boolean(a.favorite));
      if (favDiff !== 0) return favDiff;
      return (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0);
    });
  }, [templates]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = nameInput.trim();
    if (!clean) return;
    onSaveTemplate(clean);
    setNameInput('');
  };

  return (
    <div data-testid="mobile-templates-panel" style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
      {/* Save Current Setup Form */}
      <form
        onSubmit={handleSave}
        style={{
          padding: 10,
          borderRadius: 10,
          backgroundColor: P.inputBg,
          border: `1px solid ${P.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: P.textStrong }}>
            <Bookmark size={13} color={P.accentText} />
            Save Indicator Template
          </span>
          {cloudSynced && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 10,
                fontWeight: 700,
                color: isLight ? '#0369A1' : '#38BDF8',
              }}
            >
              <Cloud size={11} />
              Cloud Synced
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            data-testid="mobile-template-name-input"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            maxLength={48}
            placeholder="Template name (e.g. Swing Setup)..."
            style={{
              flex: 1,
              backgroundColor: P.surface,
              border: `1px solid ${P.borderStrong}`,
              borderRadius: 8,
              padding: '7px 9px',
              color: P.textStrong,
              fontSize: 12,
              outline: 'none',
            }}
          />
          <button
            type="submit"
            data-testid="mobile-template-save-btn"
            disabled={!nameInput.trim()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '7px 12px',
              borderRadius: 8,
              border: 'none',
              backgroundColor: nameInput.trim() ? P.accent : P.surfaceAlt,
              color: nameInput.trim() ? '#FFFFFF' : P.muted,
              fontSize: 12,
              fontWeight: 700,
              cursor: nameInput.trim() ? 'pointer' : 'not-allowed',
              whiteSpace: 'nowrap',
            }}
          >
            <Plus size={13} />
            Save
          </button>
        </div>
      </form>

      {/* Saved Cloud-Synced Templates List (Zero Quick Presets) */}
      {sortedTemplates.length === 0 ? (
        <div
          data-testid="mobile-templates-empty"
          style={{
            padding: '18px 12px',
            borderRadius: 10,
            backgroundColor: P.inputBg,
            border: `1px dashed ${P.borderStrong}`,
            textAlign: 'center',
            color: P.muted,
            fontSize: 11.5,
            lineHeight: 1.5,
          }}
        >
          No saved templates yet. Save your active indicators &amp; overlays above — templates automatically sync with Insiderview Desktop.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {sortedTemplates.map((tpl) => {
            const isActive = activeTemplateId === tpl.id;
            return (
              <div
                key={tpl.id}
                data-testid={`mobile-template-row-${tpl.id}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 9,
                  backgroundColor: isActive ? P.accentSoft : P.inputBg,
                  border: `1px solid ${isActive ? P.accent : P.border}`,
                }}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onApplyTemplate(tpl.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onApplyTemplate(tpl.id);
                    }
                  }}
                  style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: P.textStrong,
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {tpl.name}
                    </span>
                    {isActive && <Check size={12} color={P.green} style={{ flexShrink: 0 }} />}
                  </div>
                  <div
                    style={{
                      fontSize: 10,
                      color: P.muted,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      marginTop: 1,
                    }}
                  >
                    {summarizeTemplate(tpl)}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  <button
                    type="button"
                    data-testid={`mobile-template-apply-${tpl.id}`}
                    onClick={() => onApplyTemplate(tpl.id)}
                    style={{
                      padding: '4px 8px',
                      borderRadius: 7,
                      border: `1px solid ${P.accent}`,
                      backgroundColor: P.accentSoft,
                      color: P.accentText,
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    data-testid={`mobile-template-fav-${tpl.id}`}
                    aria-label={tpl.favorite ? 'Remove favorite' : 'Favorite template'}
                    onClick={() => onToggleFavorite(tpl.id)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 4,
                      color: tpl.favorite ? '#F59E0B' : P.muted,
                      cursor: 'pointer',
                    }}
                  >
                    <Star size={14} fill={tpl.favorite ? '#F59E0B' : 'none'} />
                  </button>
                  <button
                    type="button"
                    data-testid={`mobile-template-del-${tpl.id}`}
                    aria-label="Delete template"
                    onClick={() => onDeleteTemplate(tpl.id)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 4,
                      color: isLight ? '#DC2626' : '#F87171',
                      cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
