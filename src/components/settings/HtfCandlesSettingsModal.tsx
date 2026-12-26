import React from 'react';
import { X, RotateCcw, CandlestickChart } from 'lucide-react';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import {
  HTF_CANDLE_TIMEFRAMES,
  formatHtfTimeframeLabel,
  parseCustomHtfTimeframes,
  resolveEffectiveHtfTimeframes,
  serializeCustomHtfTimeframes,
  type HtfCandleTimeframe,
} from '../../chart-engine';
import { useAppStore } from '../../store/useAppStore';
import { backendClient } from '../../services/backend-client';

interface HtfCandlesSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const HtfCandlesSettingsModal: React.FC<HtfCandlesSettingsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const activeTimeframe = useAppStore((s) => s.activeTimeframe);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(isOpen);

  if (!isOpen) return null;

  const mode = chartSettings.htfCandlesMode || 'single';
  const customTfs = parseCustomHtfTimeframes(chartSettings.htfCandlesCustomTimeframes);
  const effectiveTfs = resolveEffectiveHtfTimeframes(
    activeTimeframe,
    mode,
    chartSettings.htfCandlesCustomTimeframes,
  );
  const count = chartSettings.htfCandlesCount ?? 2;
  const showTimer = chartSettings.htfCandlesShowTimer ?? true;
  const showLevelsOnHover = chartSettings.htfCandlesShowLevelsOnHover ?? true;
  const showOpenLine = chartSettings.htfCandlesShowOpenLine ?? false;
  const opacityPct = Math.round((chartSettings.htfCandlesOpacity ?? 0.9) * 100);
  const rightOffset = chartSettings.htfCandlesRightOffset ?? 18;

  const updateAndSave = (partial: Parameters<typeof updateChartSettings>[0]) => {
    updateChartSettings(partial);
    void backendClient.saveChartSettings();
  };

  const handleTimeframeClick = (tf: HtfCandleTimeframe) => {
    if (mode === 'custom') {
      const exists = customTfs.includes(tf);
      let next: HtfCandleTimeframe[];
      if (exists) {
        if (customTfs.length <= 1) return; // Keep at least 1 timeframe selected
        next = customTfs.filter((item) => item !== tf);
      } else {
        next = customTfs.length >= 3 ? [...customTfs.slice(1), tf] : [...customTfs, tf];
      }
      updateAndSave({
        showHtfCandles: true,
        htfCandlesHidden: false,
        htfCandlesMode: 'custom',
        htfCandlesCustomTimeframes: serializeCustomHtfTimeframes(next),
      });
      return;
    }

    // In Single (or clicking a pill while in Auto): immediately show that exact chosen timeframe
    updateAndSave({
      showHtfCandles: true,
      htfCandlesHidden: false,
      htfCandlesMode: 'single',
      htfCandlesCustomTimeframes: tf,
    });
  };

  const handleReset = () => {
    updateAndSave({
      htfCandlesHidden: false,
      htfCandlesMode: 'single',
      htfCandlesCustomTimeframes: '4h',
      htfCandlesCount: 2,
      htfCandlesShowTimer: true,
      htfCandlesShowLevelsOnHover: true,
      htfCandlesShowOpenLine: false,
      htfCandlesOpacity: 0.9,
      htfCandlesRightOffset: 18,
    });
  };

  const surfaceBg = isDark ? '#181C27' : '#FFFFFF';
  const subtleBg = isDark ? '#111520' : '#F8FAFC';
  const borderCol = isDark ? '#2A2E39' : '#D1D4DC';
  const textPrimary = isDark ? '#E0E3EB' : '#131722';
  const textMuted = isDark ? '#868993' : '#64748B';

  return (
    <div
      data-testid="htf-candles-settings-modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.55)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        ref={cardRef}
        data-testid="htf-candles-settings-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '430px',
          maxWidth: '94vw',
          backgroundColor: surfaceBg,
          border: `1px solid ${borderCol}`,
          borderRadius: '10px',
          boxShadow: isDark
            ? '0 18px 46px rgba(0, 0, 0, 0.55)'
            : '0 16px 40px rgba(15, 23, 42, 0.16)',
          color: textPrimary,
          overflow: 'hidden',
          fontSize: '12px',
          fontFamily: 'var(--font-ui)',
          ...dragStyle,
        }}
      >
        {/* Header (Movable) */}
        <div
          data-testid="htf-candles-settings-header"
          onMouseDown={headerDragProps.onMouseDown}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: `1px solid ${borderCol}`,
            ...headerDragProps.style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600, fontSize: '13px' }}>
            <CandlestickChart size={15} color="#2962FF" />
            <span>HTF Candles Overlay Settings</span>
          </div>
          <button
            type="button"
            aria-label="Close HTF Candles Settings"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: textMuted,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Direct Timeframe Selection (Always Visible) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontWeight: 600, color: textPrimary }}>Overlay Candle Timeframe</span>
              <span
                data-testid="htf-active-summary"
                style={{ fontSize: '11px', color: '#2962FF', fontWeight: 600 }}
              >
                {effectiveTfs.length > 0
                  ? `Showing: ${effectiveTfs.map(formatHtfTimeframeLabel).join(' · ')}`
                  : `No TF > ${activeTimeframe}`}
              </span>
            </div>

            {/* Mode Switcher */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr 1fr',
                gap: '4px',
                padding: '3px',
                borderRadius: '7px',
                backgroundColor: subtleBg,
                border: `1px solid ${borderCol}`,
              }}
            >
              {([
                { id: 'single', label: 'Single TF' },
                { id: 'custom', label: 'Multi (1–3)' },
                { id: 'auto', label: 'Auto' },
              ] as const).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`htf-mode-${item.id}`}
                  onClick={() => updateAndSave({ htfCandlesMode: item.id })}
                  style={{
                    height: '26px',
                    borderRadius: '5px',
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    backgroundColor: mode === item.id ? '#2962FF' : 'transparent',
                    color: mode === item.id ? '#FFFFFF' : textMuted,
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Always-visible Timeframe Buttons */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '6px' }}>
              {HTF_CANDLE_TIMEFRAMES.map((tf) => {
                const selected =
                  mode === 'auto'
                    ? effectiveTfs.includes(tf)
                    : mode === 'single'
                      ? effectiveTfs[0] === tf
                      : customTfs.includes(tf);
                return (
                  <button
                    key={tf}
                    type="button"
                    data-testid={`htf-tf-pill-${tf}`}
                    onClick={() => handleTimeframeClick(tf)}
                    title={
                      mode === 'custom'
                        ? `Toggle ${formatHtfTimeframeLabel(tf)} in overlay`
                        : `Show ${formatHtfTimeframeLabel(tf)} candle on overlay`
                    }
                    style={{
                      height: '28px',
                      borderRadius: '6px',
                      border: `1px solid ${selected ? '#2962FF' : borderCol}`,
                      backgroundColor: selected
                        ? mode === 'auto'
                          ? 'rgba(41, 98, 255, 0.14)'
                          : '#2962FF'
                        : subtleBg,
                      color: selected
                        ? mode === 'auto'
                          ? '#2962FF'
                          : '#FFFFFF'
                        : textPrimary,
                      fontWeight: 600,
                      fontSize: '11.5px',
                      cursor: 'pointer',
                    }}
                  >
                    {formatHtfTimeframeLabel(tf)}
                  </button>
                );
              })}
            </div>
            <div style={{ fontSize: '10.5px', color: textMuted }}>
              {mode === 'single'
                ? 'Click any timeframe to show only that timeframe’s candle on the chart overlay.'
                : mode === 'custom'
                  ? 'Select up to 3 timeframes to compare side-by-side on the overlay.'
                  : `Auto-picks higher timeframes above your active ${activeTimeframe} chart (click any TF to lock it).`}
            </div>
          </div>

          {/* Candles per Timeframe */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <div>
              <div style={{ fontWeight: 600 }}>Candles per Timeframe</div>
              <div style={{ fontSize: '11px', color: textMuted }}>
                Show live forming candle + prior candles for engulfing / sweep context
              </div>
            </div>
            <div
              style={{
                display: 'inline-flex',
                gap: '3px',
                padding: '3px',
                borderRadius: '6px',
                backgroundColor: subtleBg,
                border: `1px solid ${borderCol}`,
                flexShrink: 0,
              }}
            >
              {[1, 2, 3].map((n) => (
                <button
                  key={n}
                  type="button"
                  data-testid={`htf-count-${n}`}
                  onClick={() => updateAndSave({ htfCandlesCount: n })}
                  style={{
                    minWidth: '30px',
                    height: '24px',
                    borderRadius: '4px',
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: '11px',
                    fontWeight: 600,
                    backgroundColor: count === n ? '#2962FF' : 'transparent',
                    color: count === n ? '#FFFFFF' : textMuted,
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          {/* Toggles */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              padding: '10px 12px',
              borderRadius: '8px',
              backgroundColor: subtleBg,
              border: `1px solid ${borderCol}`,
            }}
          >
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
              }}
            >
              <span>Show HTF Close Countdown Timer</span>
              <input
                type="checkbox"
                data-testid="htf-toggle-timer"
                checked={showTimer}
                onChange={(e) => updateAndSave({ htfCandlesShowTimer: e.target.checked })}
              />
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
              }}
            >
              <span>Project High / Open / Low Lines on Hover</span>
              <input
                type="checkbox"
                data-testid="htf-toggle-hover-levels"
                checked={showLevelsOnHover}
                onChange={(e) => updateAndSave({ htfCandlesShowLevelsOnHover: e.target.checked })}
              />
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
              }}
            >
              <span>Show Faint Live HTF Open Marker</span>
              <input
                type="checkbox"
                data-testid="htf-toggle-open-line"
                checked={showOpenLine}
                onChange={(e) => updateAndSave({ htfCandlesShowOpenLine: e.target.checked })}
              />
            </label>
          </div>

          {/* Opacity & Right Margin Offset */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
              <span style={{ color: textMuted, fontWeight: 500 }}>Opacity ({opacityPct}%)</span>
              <input
                type="range"
                min={30}
                max={100}
                step={5}
                data-testid="htf-opacity-slider"
                value={opacityPct}
                onChange={(e) => updateAndSave({ htfCandlesOpacity: Number(e.target.value) / 100 })}
                style={{ width: '190px', accentColor: '#2962FF', cursor: 'pointer' }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
              <span style={{ color: textMuted, fontWeight: 500 }}>Right Offset ({rightOffset}px)</span>
              <input
                type="range"
                min={8}
                max={120}
                step={2}
                data-testid="htf-offset-slider"
                value={rightOffset}
                onChange={(e) => updateAndSave({ htfCandlesRightOffset: Number(e.target.value) })}
                style={{ width: '190px', accentColor: '#2962FF', cursor: 'pointer' }}
              />
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 16px',
            borderTop: `1px solid ${borderCol}`,
            backgroundColor: subtleBg,
          }}
        >
          <button
            type="button"
            data-testid="htf-reset-btn"
            onClick={handleReset}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              background: 'transparent',
              border: `1px solid ${borderCol}`,
              borderRadius: '6px',
              padding: '5px 10px',
              color: textMuted,
              cursor: 'pointer',
              fontSize: '11.5px',
              fontWeight: 500,
            }}
          >
            <RotateCcw size={12} />
            <span>Reset</span>
          </button>

          <button
            type="button"
            data-testid="htf-done-btn"
            onClick={onClose}
            style={{
              backgroundColor: '#2962FF',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '6px',
              padding: '6px 16px',
              cursor: 'pointer',
              fontSize: '12px',
              fontWeight: 600,
            }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
