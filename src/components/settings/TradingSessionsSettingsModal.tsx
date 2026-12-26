import React from 'react';
import { X, Clock, RotateCcw } from 'lucide-react';
import { useDraggableModal } from '../../hooks/useDraggableModal';
import { useAppStore } from '../../store/useAppStore';
import { backendClient } from '../../services/backend-client';

interface TradingSessionsSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const TIMEZONE_OPTIONS = [
  { label: 'UTC-8 (PST / Los Angeles)', offset: -8 },
  { label: 'UTC-5 (EST / New York)', offset: -5 },
  { label: 'UTC-4 (EDT / New York DST)', offset: -4 },
  { label: 'UTC+0 (UTC / London GMT)', offset: 0 },
  { label: 'UTC+1 (CET / London BST)', offset: 1 },
  { label: 'UTC+4 (GST / Dubai)', offset: 4 },
  { label: 'UTC+5:30 (IST / India)', offset: 5.5 },
  { label: 'UTC+8 (SGT / Singapore)', offset: 8 },
  { label: 'UTC+9 (JST / Tokyo)', offset: 9 },
] as const;

function utcToLocalHour(utcHour: number, offsetHours: number): string {
  const totalMinutes = (((utcHour + offsetHours) * 60) % 1440 + 1440) % 1440;
  const hh = Math.floor(totalMinutes / 60);
  const mm = Math.round(totalMinutes % 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export const TradingSessionsSettingsModal: React.FC<TradingSessionsSettingsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const chartSettings = useAppStore((s) => s.chartSettings);
  const updateChartSettings = useAppStore((s) => s.updateChartSettings);
  const appTheme = useAppStore((s) => s.appTheme);
  const isDark = appTheme !== 'light';
  const { cardRef, dragStyle, headerDragProps } = useDraggableModal(isOpen);

  if (!isOpen) return null;

  const tzOffset = chartSettings.sessionTimezoneOffsetHours ?? 0;
  const showBorders = chartSettings.showSessionBorders ?? true;
  const showHighLow = chartSettings.showSessionHighLow ?? true;

  const updateAndSave = (partial: Parameters<typeof updateChartSettings>[0]) => {
    updateChartSettings(partial);
    void backendClient.saveChartSettings();
  };

  const handleReset = () => {
    updateAndSave({
      showTokyoSession: true,
      showLondonSession: true,
      showNewYorkSession: true,
      showSessionBorders: true,
      showSessionHighLow: true,
      tokyoSessionColor: '#00E5FF',
      londonSessionColor: '#2962FF',
      newYorkSessionColor: '#F59E0B',
      sessionTimezoneOffsetHours: 0,
      tokyoStartHourUtc: 0,
      tokyoEndHourUtc: 9,
      londonStartHourUtc: 7,
      londonEndHourUtc: 16,
      newYorkStartHourUtc: 12,
      newYorkEndHourUtc: 21,
    });
  };

  const sessionRows = [
    {
      id: 'TOKYO',
      name: 'Tokyo (Asia)',
      enabled: chartSettings.showTokyoSession ?? true,
      toggleKey: 'showTokyoSession' as const,
      color: chartSettings.tokyoSessionColor || '#00E5FF',
      colorKey: 'tokyoSessionColor' as const,
      startUtc: chartSettings.tokyoStartHourUtc ?? 0,
      startKey: 'tokyoStartHourUtc' as const,
      endUtc: chartSettings.tokyoEndHourUtc ?? 9,
      endKey: 'tokyoEndHourUtc' as const,
    },
    {
      id: 'LONDON',
      name: 'London',
      enabled: chartSettings.showLondonSession ?? true,
      toggleKey: 'showLondonSession' as const,
      color: chartSettings.londonSessionColor || '#2962FF',
      colorKey: 'londonSessionColor' as const,
      startUtc: chartSettings.londonStartHourUtc ?? 7,
      startKey: 'londonStartHourUtc' as const,
      endUtc: chartSettings.londonEndHourUtc ?? 16,
      endKey: 'londonEndHourUtc' as const,
    },
    {
      id: 'NEWYORK',
      name: 'New York',
      enabled: chartSettings.showNewYorkSession ?? true,
      toggleKey: 'showNewYorkSession' as const,
      color: chartSettings.newYorkSessionColor || '#F59E0B',
      colorKey: 'newYorkSessionColor' as const,
      startUtc: chartSettings.newYorkStartHourUtc ?? 12,
      startKey: 'newYorkStartHourUtc' as const,
      endUtc: chartSettings.newYorkEndHourUtc ?? 21,
      endKey: 'newYorkEndHourUtc' as const,
    },
  ];

  return (
    <div
      data-testid="trading-sessions-settings-modal"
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
        data-testid="trading-sessions-settings-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '430px',
          maxWidth: '94vw',
          backgroundColor: isDark ? '#181C27' : '#FFFFFF',
          border: isDark ? '1px solid #2A2E39' : '1px solid #D1D4DC',
          borderRadius: '8px',
          boxShadow: '0 16px 40px rgba(0, 0, 0, 0.5)',
          color: isDark ? '#E0E3EB' : '#131722',
          overflow: 'hidden',
          fontSize: '12px',
          ...dragStyle,
        }}
      >
        {/* Header (Movable) */}
        <div
          data-testid="trading-sessions-settings-header"
          onMouseDown={headerDragProps.onMouseDown}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: isDark ? '1px solid #2A2E39' : '1px solid #E0E3EB',
            ...headerDragProps.style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600, fontSize: '13px' }}>
            <Clock size={15} color="#00E5FF" />
            <span>Trading Sessions Settings</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: '#787B86', cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Timezone Selector */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <span style={{ fontWeight: 600 }}>Display Timezone</span>
            <select
              data-testid="session-timezone-select"
              value={tzOffset}
              onChange={(e) => updateAndSave({ sessionTimezoneOffsetHours: parseFloat(e.target.value) })}
              style={{
                padding: '5px 8px',
                borderRadius: '4px',
                border: isDark ? '1px solid #2A2E39' : '1px solid #D1D4DC',
                backgroundColor: isDark ? '#131722' : '#FFFFFF',
                color: isDark ? '#FFFFFF' : '#131722',
                fontSize: '11.5px',
                cursor: 'pointer',
              }}
            >
              {TIMEZONE_OPTIONS.map((tz) => (
                <option key={tz.offset} value={tz.offset}>
                  {tz.label}
                </option>
              ))}
            </select>
          </div>

          {/* Border ON/OFF & Dashed Style */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '8px',
              padding: '8px 10px',
              borderRadius: '6px',
              backgroundColor: isDark ? 'rgba(0,0,0,0.22)' : '#F4F6FB',
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 600 }}>
              <input
                type="checkbox"
                data-testid="session-border-toggle"
                checked={showBorders}
                onChange={(e) => updateAndSave({ showSessionBorders: e.target.checked })}
              />
              <span>Show Borders</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={showHighLow}
                disabled={!showBorders}
                onChange={(e) => updateAndSave({ showSessionHighLow: e.target.checked })}
              />
              <span>Dashed High/Low</span>
            </label>
          </div>

          {/* Per-Session Color + UTC Hours + Local Timezone Preview */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {sessionRows.map((row) => (
              <div
                key={row.id}
                style={{
                  padding: '9px 10px',
                  borderRadius: '6px',
                  border: isDark ? '1px solid #2A2E39' : '1px solid #E0E3EB',
                  backgroundColor: isDark ? '#131722' : '#FAFAFC',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      onChange={(e) => updateAndSave({ [row.toggleKey]: e.target.checked })}
                    />
                    <span>{row.name}</span>
                  </label>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontSize: '10.5px', color: '#00E5FF', fontFamily: 'var(--font-ui)' }}>
                      {utcToLocalHour(row.startUtc, tzOffset)} – {utcToLocalHour(row.endUtc, tzOffset)}
                    </span>
                    <input
                      type="color"
                      data-testid={`session-color-${row.id.toLowerCase()}`}
                      value={row.color}
                      onChange={(e) => updateAndSave({ [row.colorKey]: e.target.value })}
                      title={`${row.name} Box & Border Color`}
                      style={{
                        width: '24px',
                        height: '20px',
                        padding: 0,
                        border: 'none',
                        borderRadius: '3px',
                        cursor: 'pointer',
                        background: 'transparent',
                      }}
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10.5px', color: '#8A8D98' }}>
                  <span>UTC Hours:</span>
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={row.startUtc}
                    onChange={(e) => updateAndSave({ [row.startKey]: parseInt(e.target.value, 10) || 0 })}
                    style={{
                      width: '48px',
                      padding: '2px 5px',
                      borderRadius: '3px',
                      border: isDark ? '1px solid #2A2E39' : '1px solid #D1D4DC',
                      backgroundColor: isDark ? '#181C27' : '#FFFFFF',
                      color: isDark ? '#FFF' : '#131722',
                    }}
                  />
                  <span>to</span>
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={row.endUtc}
                    onChange={(e) => updateAndSave({ [row.endKey]: parseInt(e.target.value, 10) || 0 })}
                    style={{
                      width: '48px',
                      padding: '2px 5px',
                      borderRadius: '3px',
                      border: isDark ? '1px solid #2A2E39' : '1px solid #D1D4DC',
                      backgroundColor: isDark ? '#181C27' : '#FFFFFF',
                      color: isDark ? '#FFF' : '#131722',
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 16px',
            borderTop: isDark ? '1px solid #2A2E39' : '1px solid #E0E3EB',
          }}
        >
          <button
            type="button"
            onClick={handleReset}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              background: 'transparent',
              border: 'none',
              color: '#8A8D98',
              cursor: 'pointer',
              fontSize: '11px',
              fontWeight: 600,
            }}
          >
            <RotateCcw size={12} />
            <span>Reset Defaults</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            style={{
              backgroundColor: '#2962FF',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '4px',
              padding: '6px 16px',
              fontSize: '11.5px',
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
