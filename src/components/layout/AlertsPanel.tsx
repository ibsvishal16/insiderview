import React from 'react';
import {
  Bell,
  BellOff,
  Clock,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { PriceAlertItem } from '../../types/market';

export const AlertsPanel: React.FC = () => {
  const alerts = useAppStore((s) => s.alerts);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const latestLiveCandle = useAppStore((s) => s.latestLiveCandle);
  const openCreateAlertModal = useAppStore((s) => s.openCreateAlertModal);
  const togglePriceAlertStatus = useAppStore((s) => s.togglePriceAlertStatus);
  const deletePriceAlert = useAppStore((s) => s.deletePriceAlert);

  const clearAllAlerts = () => {
    alerts.forEach((a) => deletePriceAlert(a.id));
  };

  const activeAlerts = alerts.filter((a) => a.status === 'ACTIVE');
  const pastAlerts = alerts.filter((a) => a.status !== 'ACTIVE');

  return (
    <div
      className="alerts-panel"
      data-testid="alerts-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        backgroundColor: 'var(--bg-primary, #131722)',
        color: 'var(--text-primary, #d1d4dc)',
        fontSize: 12,
        overflow: 'hidden',
      }}
    >
      {/* Top action bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          borderBottom: '1px solid var(--border-color, #2a2e39)',
        }}
      >
        <span style={{ fontWeight: 600, fontSize: 13, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          Alerts ({activeAlerts.length})
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {alerts.length > 0 && (
            <button
              type="button"
              data-testid="alerts-clear-all-btn"
              title="Remove All Alerts"
              onClick={clearAllAlerts}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 8px',
                backgroundColor: 'transparent',
                color: 'var(--text-secondary, #787b86)',
                border: '1px solid var(--border-color, #363c4e)',
                borderRadius: 4,
                cursor: 'pointer',
                fontSize: 11,
              }}
            >
              <Trash2 size={12} />
              <span>Clear</span>
            </button>
          )}
          <button
            type="button"
            data-testid="alerts-add-btn"
            title="Create New Alert"
            onClick={() =>
              openCreateAlertModal({
                symbol: selectedSymbol,
                instrumentId: selectedInstrumentId,
                price: latestLiveCandle?.close ?? 0,
              })
            }
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 8px',
              backgroundColor: '#2962ff',
              color: '#fff',
              border: 'none',
              borderRadius: 4,
              cursor: 'pointer',
              fontSize: 11,
              fontWeight: 500,
            }}
          >
            <Plus size={13} />
            <span>New Alert</span>
          </button>
        </div>
      </div>

      {/* Alerts list */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {alerts.length === 0 ? (
          <div
            style={{
              padding: '40px 16px',
              textAlign: 'center',
              color: 'var(--text-secondary, #787b86)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Bell size={28} strokeWidth={1.5} opacity={0.6} />
            <div style={{ fontWeight: 500 }}>No Alerts Set</div>
            <div style={{ fontSize: 11, maxWidth: 220 }}>
              Click + on the right or on any horizontal line to create price cross alerts.
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {activeAlerts.length > 0 && (
              <div>
                <div
                  style={{
                    padding: '6px 12px',
                    fontSize: 10,
                    fontWeight: 600,
                    textTransform: 'uppercase',
                    color: 'var(--text-secondary, #787b86)',
                    backgroundColor: 'rgba(255, 255, 255, 0.02)',
                  }}
                >
                  Active ({activeAlerts.length})
                </div>
                {activeAlerts.map((alert) => (
                  <AlertRow
                    key={alert.id}
                    alert={alert}
                    onToggle={() => togglePriceAlertStatus(alert.id)}
                    onDelete={() => deletePriceAlert(alert.id)}
                  />
                ))}
              </div>
            )}

            {pastAlerts.length > 0 && (
              <div>
                <div
                  style={{
                    padding: '6px 12px',
                    fontSize: 10,
                    fontWeight: 600,
                    textTransform: 'uppercase',
                    color: 'var(--text-secondary, #787b86)',
                    backgroundColor: 'rgba(255, 255, 255, 0.02)',
                  }}
                >
                  Triggered / Inactive ({pastAlerts.length})
                </div>
                {pastAlerts.map((alert) => (
                  <AlertRow
                    key={alert.id}
                    alert={alert}
                    onToggle={() => togglePriceAlertStatus(alert.id)}
                    onDelete={() => deletePriceAlert(alert.id)}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const AlertRow: React.FC<{
  alert: PriceAlertItem;
  onToggle: () => void;
  onDelete: () => void;
}> = ({ alert, onToggle, onDelete }) => {
  const isTriggered = alert.status === 'TRIGGERED';
  const isDisabled = alert.status === 'DISABLED';
  const isActive = alert.status === 'ACTIVE';

  return (
    <div
      className="alert-item-row"
      data-testid={`alert-item-${alert.id}`}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '10px 12px',
        borderBottom: '1px solid var(--border-color, #2a2e39)',
        opacity: isDisabled ? 0.5 : 1,
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontWeight: 600, color: '#fff' }}>{alert.symbol}</span>
          <span
            style={{
              padding: '1px 5px',
              borderRadius: 3,
              fontSize: 10,
              backgroundColor: isActive
                ? 'rgba(41, 98, 255, 0.15)'
                : isTriggered
                  ? 'rgba(8, 153, 129, 0.15)'
                  : 'rgba(120, 123, 134, 0.15)',
              color: isActive ? '#2962ff' : isTriggered ? '#089981' : '#787b86',
            }}
          >
            {alert.condition.replace('_', ' ').toUpperCase()}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
          <span style={{ fontFamily: 'var(--font-mono, monospace)', fontWeight: 500 }}>
            {alert.targetPrice.toLocaleString()}
          </span>
          {alert.triggerMode === 'once' && (
            <span style={{ color: 'var(--text-secondary, #787b86)', fontSize: 10 }}>[Once]</span>
          )}
          {alert.triggeredAtMs && (
            <span style={{ color: '#089981', fontSize: 10, display: 'flex', alignItems: 'center', gap: 2 }}>
              <Clock size={10} />
              <span>Triggered</span>
            </span>
          )}
        </div>
      </div>

      {/* Row actions */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button
          type="button"
          data-testid={`alert-toggle-${alert.id}`}
          title={isActive ? 'Pause Alert' : 'Activate Alert'}
          onClick={onToggle}
          style={{
            background: 'none',
            border: 'none',
            color: isActive ? '#2962ff' : 'var(--text-secondary, #787b86)',
            cursor: 'pointer',
            padding: 4,
          }}
        >
          {isActive ? <Bell size={15} /> : isDisabled ? <BellOff size={15} /> : <Play size={15} />}
        </button>
        <button
          type="button"
          data-testid={`alert-delete-${alert.id}`}
          title="Delete Alert"
          onClick={onDelete}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--text-secondary, #787b86)',
            cursor: 'pointer',
            padding: 4,
          }}
        >
          <Trash2 size={15} />
        </button>
      </div>
    </div>
  );
};
