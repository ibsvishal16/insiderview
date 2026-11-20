import React from 'react';
import {
  Bell,
  ExternalLink,
  VolumeX,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { alertAudioManager } from '../../utils/alert-audio';

export const TriggeredAlertModal: React.FC = () => {
  const activeTriggeredAlertToast = useAppStore((s) => s.activeTriggeredAlertToast);
  const dismissAlertToast = useAppStore((s) => s.dismissAlertToast);
  const setSelectedSymbol = useAppStore((s) => s.setSelectedSymbol);

  if (!activeTriggeredAlertToast) {
    return null;
  }

  const handleStopAlarm = () => {
    alertAudioManager.stopAlarm();
  };

  const handleViewChart = () => {
    alertAudioManager.stopAlarm();
    // Switch active chart to this alert's script/instrument
    const target =
      activeTriggeredAlertToast.instrumentId || activeTriggeredAlertToast.symbol;
    if (target) {
      setSelectedSymbol(target);
    }
    dismissAlertToast();
  };

  const handleClose = () => {
    alertAudioManager.stopAlarm();
    dismissAlertToast();
  };

  const conditionText = activeTriggeredAlertToast.condition
    .replace('_', ' ')
    .toUpperCase();

  return (
    <div
      className="alert-trigger-backdrop"
      data-testid="alert-trigger-backdrop"
      onClick={handleClose}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 10000,
        backdropFilter: 'blur(3px)',
      }}
    >
      <div
        className="triggered-alert-popup"
        data-testid="triggered-alert-popup"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 440,
          maxWidth: '92vw',
          borderRadius: 10,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 20px 48px rgba(0, 0, 0, 0.6)',
        }}
      >
        {/* Header */}
        <div
          className="triggered-alert-header"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: '50%',
                backgroundColor: 'rgba(41, 98, 255, 0.2)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#2962ff',
                flexShrink: 0,
              }}
            >
              <Bell size={18} />
            </div>
            <span style={{ fontWeight: 700, fontSize: 16 }}>Price Alert Triggered!</span>
          </div>
          <button
            type="button"
            data-testid="triggered-alert-close-btn"
            title="Close Alert Popup"
            onClick={handleClose}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--text-secondary, #787b86)',
              padding: 4,
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Content Body */}
        <div style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Symbol & Condition Highlight Box */}
          <div
            className="triggered-alert-info-box"
            style={{
              padding: '14px 16px',
              borderRadius: 8,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)', textTransform: 'uppercase' }}>
                Script Name
              </span>
              <span style={{ fontSize: 18, fontWeight: 700 }}>
                {activeTriggeredAlertToast.symbol}
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)', textTransform: 'uppercase' }}>
                Alert Target Price
              </span>
              <span
                style={{
                  fontSize: 18,
                  fontWeight: 700,
                  fontFamily: 'var(--font-mono, monospace)',
                  color: '#2962ff',
                }}
              >
                {activeTriggeredAlertToast.targetPrice.toLocaleString()}
              </span>
            </div>
          </div>

          {/* Condition Details & Message */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: 'var(--text-secondary, #787b86)' }}>Condition:</span>
              <span
                style={{
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: 4,
                  fontSize: 11,
                  backgroundColor: 'rgba(41, 98, 255, 0.15)',
                  color: '#2962ff',
                }}
              >
                {conditionText}
              </span>
            </div>
            {activeTriggeredAlertToast.message && (
              <div style={{ color: 'var(--text-secondary, #787b86)', fontSize: 12, marginTop: 4 }}>
                {activeTriggeredAlertToast.message}
              </div>
            )}
          </div>
        </div>

        {/* Action Buttons Footer */}
        <div
          className="triggered-alert-footer"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
            gap: 12,
          }}
        >
          <button
            type="button"
            data-testid="triggered-alert-stop-sound-btn"
            title="Mute / Stop Ringing Alarm"
            onClick={handleStopAlarm}
            className="triggered-btn-secondary"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 14px',
              borderRadius: 6,
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            <VolumeX size={15} />
            <span>Stop Sound</span>
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              data-testid="triggered-alert-dismiss-btn"
              onClick={handleClose}
              className="triggered-btn-secondary"
              style={{
                padding: '8px 16px',
                borderRadius: 6,
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 500,
              }}
            >
              Close
            </button>
            <button
              type="button"
              data-testid="triggered-alert-view-chart-btn"
              title={`Open ${activeTriggeredAlertToast.symbol} Chart`}
              onClick={handleViewChart}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 18px',
                borderRadius: 6,
                border: 'none',
                backgroundColor: '#2962ff',
                color: '#ffffff',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              <ExternalLink size={15} />
              <span>View Chart</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
