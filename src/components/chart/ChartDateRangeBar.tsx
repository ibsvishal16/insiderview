import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar } from 'lucide-react';
import {
  DATE_RANGE_PRESETS,
  getGoToDateInputBounds,
  type DateRangePresetId,
} from '../../chart-engine/date-range-presets';

export interface ChartDateRangeBarProps {
  activePreset: DateRangePresetId | null;
  anchorMs: number;
  isDarkTheme: boolean;
  isReplayActive: boolean;
  isLoadingRange?: boolean;
  onSelectPreset: (preset: DateRangePresetId) => void;
  onGoToDate: (targetTimestampMs: number) => void;
}

export const ChartDateRangeBar: React.FC<ChartDateRangeBarProps> = React.memo(
  function ChartDateRangeBar({
    activePreset,
    anchorMs,
    isDarkTheme,
    isReplayActive,
    isLoadingRange = false,
    onSelectPreset,
    onGoToDate,
  }) {
    const [popoverOpen, setPopoverOpen] = useState(false);
    const bounds = useMemo(() => getGoToDateInputBounds(anchorMs), [anchorMs]);
    const [dateVal, setDateVal] = useState<string>(bounds.defaultIsoDate);
    const [timeVal, setTimeVal] = useState<string>('09:15');
    const containerRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      if (popoverOpen) {
        setDateVal((prev) => {
          if (!prev || prev < bounds.minIsoDate || prev > bounds.maxIsoDate) {
            return bounds.defaultIsoDate;
          }
          return prev;
        });
      }
    }, [popoverOpen, bounds.minIsoDate, bounds.maxIsoDate, bounds.defaultIsoDate]);

    useEffect(() => {
      if (!popoverOpen) return;
      const onMouseDown = (e: MouseEvent) => {
        if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
          setPopoverOpen(false);
        }
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          setPopoverOpen(false);
        }
      };
      window.addEventListener('mousedown', onMouseDown);
      window.addEventListener('keydown', onKeyDown);
      return () => {
        window.removeEventListener('mousedown', onMouseDown);
        window.removeEventListener('keydown', onKeyDown);
      };
    }, [popoverOpen]);

    const baseBorder = isDarkTheme ? 'var(--border-subtle)' : '#EBEBEB';
    const inactiveColor = isDarkTheme ? 'var(--text-primary)' : '#0F0F0F';
    const activeBg = isDarkTheme ? 'rgba(41, 98, 255, 0.22)' : '#E3EFFD';
    const activeColor = isDarkTheme ? '#5B9CF6' : '#2962FF';
    const textPrimary = isDarkTheme ? 'var(--text-bright)' : '#0F0F0F';
    const inputBg = isDarkTheme ? 'var(--bg-panel-elevated)' : '#F8F9FD';

    const btnStyle = (active: boolean): React.CSSProperties => ({
      background: active ? activeBg : 'transparent',
      color: active ? activeColor : inactiveColor,
      border: 'none',
      borderRadius: 4,
      padding: '1px 7px',
      height: 22,
      minWidth: 26,
      fontSize: 13,
      fontWeight: active ? 700 : 500,
      lineHeight: '20px',
      cursor: 'pointer',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      letterSpacing: '0.01em',
      transition: 'background 120ms ease, color 120ms ease',
    });

    const handleSubmitGoTo = (e: React.FormEvent) => {
      e.preventDefault();
      if (!dateVal) return;
      const [hh, mm] = (timeVal || '00:00').split(':').map((n) => Number(n));
      const safeH = Number.isFinite(hh) && hh >= 0 && hh <= 23 ? hh : 0;
      const safeM = Number.isFinite(mm) && mm >= 0 && mm <= 59 ? mm : 0;
      const iso = `${dateVal}T${String(safeH).padStart(2, '0')}:${String(safeM).padStart(2, '0')}:00Z`;
      const parsedMs = Date.parse(iso);
      if (Number.isFinite(parsedMs)) {
        onGoToDate(parsedMs);
        setPopoverOpen(false);
      }
    };

    return (
      <div
        ref={containerRef}
        className="chart-date-range-footer"
        data-testid="chart-date-range-footer"
        data-interactive-overlay="true"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'relative',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 2,
          padding: '1px 2px',
          pointerEvents: 'auto',
          userSelect: 'none',
        }}
      >
        {DATE_RANGE_PRESETS.map((preset) => {
          const isActive = activePreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              data-testid={`date-range-btn-${preset.id}`}
              aria-label={`Jump chart range to ${preset.label}`}
              aria-pressed={isActive}
              title={preset.tooltip}
              style={btnStyle(isActive)}
              onClick={() => {
                setPopoverOpen(false);
                onSelectPreset(preset.id);
              }}
            >
              {preset.label}
            </button>
          );
        })}

        <div
          style={{
            width: 1,
            height: 12,
            backgroundColor: baseBorder,
            margin: '0 2px',
          }}
        />

        <button
          type="button"
          data-testid="go-to-date-btn"
          aria-label="Go to specific date"
          aria-expanded={popoverOpen}
          title="Go to Date (up to 2Y)"
          style={{
            ...btnStyle(popoverOpen),
            minWidth: 20,
            padding: '1px 4px',
          }}
          onClick={() => setPopoverOpen((v) => !v)}
        >
          <Calendar size={11} strokeWidth={2.2} />
        </button>

        {isLoadingRange && (
          <span
            data-testid="date-range-loading-dot"
            style={{
              fontSize: 9,
              color: activeColor,
              fontWeight: 700,
              padding: '0 3px',
            }}
          >
            …
          </span>
        )}

        {popoverOpen && (
          <form
            data-testid="go-to-date-popover"
            onSubmit={handleSubmitGoTo}
            style={{
              position: 'absolute',
              left: 0,
              bottom: 26,
              width: 224,
              padding: 10,
              borderRadius: 8,
              backgroundColor: isDarkTheme ? '#131722' : '#FFFFFF',
              border: `1px solid ${baseBorder}`,
              boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              zIndex: 40,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: textPrimary }}>
                Go to Date
              </span>
              <span style={{ fontSize: 9.5, color: inactiveColor }}>
                {isReplayActive ? 'Replay cap' : 'Max 2Y'}
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 0.85fr', gap: 6 }}>
              <input
                type="date"
                data-testid="go-to-date-input"
                aria-label="Target date"
                min={bounds.minIsoDate}
                max={bounds.maxIsoDate}
                value={dateVal}
                onChange={(e) => setDateVal(e.target.value)}
                style={{
                  backgroundColor: inputBg,
                  color: textPrimary,
                  border: `1px solid ${baseBorder}`,
                  borderRadius: 5,
                  padding: '4px 6px',
                  fontSize: 11,
                  fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                }}
              />
              <input
                type="time"
                data-testid="go-to-time-input"
                aria-label="Target time (UTC)"
                value={timeVal}
                onChange={(e) => setTimeVal(e.target.value)}
                style={{
                  backgroundColor: inputBg,
                  color: textPrimary,
                  border: `1px solid ${baseBorder}`,
                  borderRadius: 5,
                  padding: '4px 6px',
                  fontSize: 11,
                  fontFamily: 'var(--font-ui)', fontVariantNumeric: 'tabular-nums',
                }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ fontSize: 9.5, color: inactiveColor }}>
                {bounds.minIsoDate} → {bounds.maxIsoDate}
              </span>
              <button
                type="submit"
                data-testid="go-to-date-submit"
                style={{
                  padding: '4px 10px',
                  borderRadius: 5,
                  border: 'none',
                  backgroundColor: '#2962FF',
                  color: '#FFFFFF',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Go
              </button>
            </div>
          </form>
        )}
      </div>
    );
  },
);
