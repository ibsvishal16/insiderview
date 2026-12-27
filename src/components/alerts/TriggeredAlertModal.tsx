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
  const activeUnifiedAlertToast = useAppStore((s) => s.activeUnifiedAlertToast);
  const alertsNotificationsVisible = useAppStore((s) => s.chartSettings.alertsNotificationsVisible);
  const dismissAlertToast = useAppStore((s) => s.dismissAlertToast);
  const dismissUnifiedAlert = useAppStore((s) => s.dismissUnifiedAlert);
  const navigateToAlertChart = useAppStore((s) => s.navigateToAlertChart);
  const setSelectedSymbol = useAppStore((s) => s.setSelectedSymbol);

  if (alertsNotificationsVisible === false || (!activeTriggeredAlertToast && !activeUnifiedAlertToast)) {
    return null;
  }

  const handleStopAlarm = () => {
    alertAudioManager.stopAlarm();
  };

  const handleClose = () => {
    alertAudioManager.stopAlarm();
    // Dismiss ONLY whichever alert modal is currently rendered so a queued alert underneath isn't silently lost
    if (activeUnifiedAlertToast) {
      dismissUnifiedAlert(activeUnifiedAlertToast.id);
    } else if (activeTriggeredAlertToast) {
      dismissAlertToast();
    }
  };

  // If Unified alert is active
  if (activeUnifiedAlertToast) {
    const ua = activeUnifiedAlertToast;
    const isBuy = ua.aggressorSide === 'BUY' || ua.wallSide === 'BID';
    const isSell = ua.aggressorSide === 'SELL' || ua.wallSide === 'ASK';
    const accentColor = isBuy ? '#089981' : isSell ? '#f23645' : '#2962ff';

    const handleViewChartUnified = () => {
      alertAudioManager.stopAlarm();
      navigateToAlertChart(ua);
    };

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
            width: 460,
            maxWidth: '92vw',
            borderRadius: 10,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: 'var(--bg-secondary, #1e222d)',
            color: 'var(--text-primary, #d1d4dc)',
            boxShadow: '0 20px 48px rgba(0, 0, 0, 0.6)',
            border: `1px solid ${accentColor}`,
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
              borderBottom: '1px solid var(--border-color, #2a2e39)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: '50%',
                  backgroundColor: isBuy ? 'rgba(8, 153, 129, 0.2)' : isSell ? 'rgba(242, 54, 69, 0.2)' : 'rgba(41, 98, 255, 0.2)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: accentColor,
                  flexShrink: 0,
                }}
              >
                <Bell size={18} />
              </div>
              <span style={{ fontWeight: 600, fontSize: 16 }}>{ua.title}</span>
            </div>
            <button
              type="button"
              data-testid="triggered-alert-close-btn"
              title="Close Alert"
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

          {/* Body */}
          <div style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 8,
                backgroundColor: 'rgba(255, 255, 255, 0.03)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)', textTransform: 'uppercase' }}>
                  Instrument
                </span>
                <span style={{ fontSize: 18, fontWeight: 600, color: '#fff' }}>
                  {ua.symbol}
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-secondary, #787b86)' }}>
                  {ua.provider} • {ua.productType}
                </span>
              </div>
              {ua.triggerPrice && (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)', textTransform: 'uppercase' }}>
                    Trigger Price
                  </span>
                  <span
                    style={{
                      fontSize: 18,
                      fontWeight: 600,
                      fontFamily: 'var(--font-ui)',
                      color: accentColor,
                    }}
                  >
                    {(() => {
                      const prov = String(ua.provider || '').toUpperCase();
                      const sym = String(ua.symbol || '').toUpperCase();
                      const isInr = prov === 'FYERS' || prov === 'NSE' || prov === 'BSE' || prov === 'MCX' || sym.endsWith('INR');
                      return `${isInr ? '₹' : '$'}${ua.triggerPrice.toLocaleString()}`;
                    })()}
                  </span>
                </div>
              )}
            </div>

            <div style={{ fontSize: 13, color: 'var(--text-primary, #d1d4dc)' }}>
              {ua.message}
            </div>
          </div>

          {/* Footer */}
          <div
            className="triggered-alert-footer"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '14px 18px',
              borderTop: '1px solid var(--border-color, #2a2e39)',
              gap: 12,
            }}
          >
            <button
              type="button"
              data-testid="triggered-alert-stop-sound-btn"
              title="Mute Alarm"
              onClick={handleStopAlarm}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid var(--border-color, #363c4e)',
                backgroundColor: 'transparent',
                color: 'var(--text-secondary, #787b86)',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              <VolumeX size={15} />
              <span>Mute</span>
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <button
                type="button"
                data-testid="triggered-alert-dismiss-btn"
                onClick={handleClose}
                style={{
                  padding: '8px 16px',
                  borderRadius: 6,
                  border: '1px solid var(--border-color, #363c4e)',
                  backgroundColor: 'transparent',
                  color: 'var(--text-secondary, #787b86)',
                  cursor: 'pointer',
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                Close
              </button>
              <button
                type="button"
                data-testid="triggered-alert-view-chart-btn"
                title={`Open ${ua.symbol} Chart`}
                onClick={handleViewChartUnified}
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
  }

  // Price alert fallback
  const pa = activeTriggeredAlertToast!;
  const handleViewChart = () => {
    alertAudioManager.stopAlarm();
    const target = pa.instrumentId || pa.symbol;
    if (target) {
      setSelectedSymbol(target);
    }
    dismissAlertToast();
  };

  const conditionText = pa.condition.replace('_', ' ').toUpperCase();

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
          backgroundColor: 'var(--bg-secondary, #1e222d)',
          color: 'var(--text-primary, #d1d4dc)',
          boxShadow: '0 20px 48px rgba(0, 0, 0, 0.6)',
        }}
      >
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
            <span style={{ fontWeight: 600, fontSize: 16 }}>Price Alert Triggered!</span>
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

        <div style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div
            className="triggered-alert-info-box"
            style={{
              padding: '14px 16px',
              borderRadius: 8,
              backgroundColor: 'rgba(255, 255, 255, 0.03)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)', textTransform: 'uppercase' }}>
                Script Name
              </span>
              <span style={{ fontSize: 18, fontWeight: 600, color: '#fff' }}>
                {pa.symbol}
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)', textTransform: 'uppercase' }}>
                Alert Target Price
              </span>
              <span
                style={{
                  fontSize: 18,
                  fontWeight: 600,
                  fontFamily: 'var(--font-ui)',
                  color: '#2962ff',
                }}
              >
                {pa.targetPrice.toLocaleString()}
              </span>
            </div>
          </div>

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
            {pa.message && (
              <div style={{ color: 'var(--text-secondary, #787b86)', fontSize: 12, marginTop: 4 }}>
                {pa.message}
              </div>
            )}
          </div>
        </div>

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
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 14px',
              borderRadius: 6,
              border: '1px solid var(--border-color, #363c4e)',
              backgroundColor: 'transparent',
              color: 'var(--text-secondary, #787b86)',
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 600,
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
              style={{
                padding: '8px 16px',
                borderRadius: 6,
                border: '1px solid var(--border-color, #363c4e)',
                backgroundColor: 'transparent',
                color: 'var(--text-secondary, #787b86)',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              Close
            </button>
            <button
              type="button"
              data-testid="triggered-alert-view-chart-btn"
              title={`Open ${pa.symbol} Chart`}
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
