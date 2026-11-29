import React, { useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  Clock,
  ExternalLink,
  Layers,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { PriceAlertItem } from '../../types/market';
import type { UnifiedAlertEvent } from '../../types/scanner';

export const AlertsPanel: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'UNIFIED' | 'PRICE'>('UNIFIED');

  const alerts = useAppStore((s) => s.alerts);
  const unifiedAlerts = useAppStore((s) => s.unifiedAlerts);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const latestLiveCandle = useAppStore((s) => s.latestLiveCandle);
  const openCreateAlertModal = useAppStore((s) => s.openCreateAlertModal);
  const togglePriceAlertStatus = useAppStore((s) => s.togglePriceAlertStatus);
  const deletePriceAlert = useAppStore((s) => s.deletePriceAlert);
  const acknowledgeUnifiedAlert = useAppStore((s) => s.acknowledgeUnifiedAlert);
  const dismissUnifiedAlert = useAppStore((s) => s.dismissUnifiedAlert);
  const clearAllUnifiedAlerts = useAppStore((s) => s.clearAllUnifiedAlerts);
  const navigateToAlertChart = useAppStore((s) => s.navigateToAlertChart);

  const clearAllPriceAlerts = () => {
    alerts.forEach((a) => deletePriceAlert(a.id));
  };

  const activePriceAlerts = alerts.filter((a) => a.status === 'ACTIVE');
  const pastPriceAlerts = alerts.filter((a) => a.status !== 'ACTIVE');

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
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            data-testid="alerts-tab-unified"
            onClick={() => setActiveTab('UNIFIED')}
            style={{
              padding: '3px 8px',
              borderRadius: 4,
              fontSize: 11,
              fontWeight: 600,
              border: 'none',
              cursor: 'pointer',
              backgroundColor: activeTab === 'UNIFIED' ? '#2962ff' : 'transparent',
              color: activeTab === 'UNIFIED' ? '#ffffff' : 'var(--text-secondary, #787b86)',
            }}
          >
            Flow & Walls ({unifiedAlerts.length})
          </button>
          <button
            type="button"
            data-testid="alerts-tab-price"
            onClick={() => setActiveTab('PRICE')}
            style={{
              padding: '3px 8px',
              borderRadius: 4,
              fontSize: 11,
              fontWeight: 600,
              border: 'none',
              cursor: 'pointer',
              backgroundColor: activeTab === 'PRICE' ? '#2962ff' : 'transparent',
              color: activeTab === 'PRICE' ? '#ffffff' : 'var(--text-secondary, #787b86)',
            }}
          >
            Price ({activePriceAlerts.length})
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {activeTab === 'UNIFIED' && unifiedAlerts.length > 0 && (
            <button
              type="button"
              data-testid="alerts-clear-unified-btn"
              title="Clear All Flow Alerts"
              onClick={clearAllUnifiedAlerts}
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

          {activeTab === 'PRICE' && (
            <>
              {alerts.length > 0 && (
                <button
                  type="button"
                  data-testid="alerts-clear-all-btn"
                  title="Remove All Alerts"
                  onClick={clearAllPriceAlerts}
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
                  fontWeight: 600,
                }}
              >
                <Plus size={13} />
                <span>New</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Alerts content body */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {activeTab === 'UNIFIED' ? (
          unifiedAlerts.length === 0 ? (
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
              <Layers size={28} strokeWidth={1.5} opacity={0.6} />
              <div style={{ fontWeight: 600 }}>No Flow & Wall Alerts</div>
              <div style={{ fontSize: 11, maxWidth: 220 }}>
                Live big trade detections and resting liquidity wall events will appear here in real time.
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {unifiedAlerts.map((ua) => (
                <UnifiedAlertRow
                  key={ua.id}
                  alert={ua}
                  onViewChart={() => navigateToAlertChart(ua)}
                  onAcknowledge={() => acknowledgeUnifiedAlert(ua.id)}
                  onDismiss={() => dismissUnifiedAlert(ua.id)}
                />
              ))}
            </div>
          )
        ) : alerts.length === 0 ? (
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
            <div style={{ fontWeight: 600 }}>No Price Alerts Set</div>
            <div style={{ fontSize: 11, maxWidth: 220 }}>
              Click New to create price crossing alerts on any active instrument.
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {activePriceAlerts.length > 0 && (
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
                  Active ({activePriceAlerts.length})
                </div>
                {activePriceAlerts.map((alert) => (
                  <PriceAlertRow
                    key={alert.id}
                    alert={alert}
                    onToggle={() => togglePriceAlertStatus(alert.id)}
                    onDelete={() => deletePriceAlert(alert.id)}
                  />
                ))}
              </div>
            )}

            {pastPriceAlerts.length > 0 && (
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
                  Triggered / Inactive ({pastPriceAlerts.length})
                </div>
                {pastPriceAlerts.map((alert) => (
                  <PriceAlertRow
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

const UnifiedAlertRow: React.FC<{
  alert: UnifiedAlertEvent;
  onViewChart: () => void;
  onAcknowledge: () => void;
  onDismiss: () => void;
}> = ({ alert, onViewChart, onAcknowledge, onDismiss }) => {
  const isAck = alert.lifecycleState === 'ACKNOWLEDGED';
  const isDismissed = alert.lifecycleState === 'DISMISSED';
  const isBuy = alert.aggressorSide === 'BUY' || alert.wallSide === 'BID';
  const isSell = alert.aggressorSide === 'SELL' || alert.wallSide === 'ASK';

  const badgeColor = isBuy ? '#089981' : isSell ? '#f23645' : '#787b86';
  const badgeBg = isBuy ? 'rgba(8, 153, 129, 0.15)' : isSell ? 'rgba(242, 54, 69, 0.15)' : 'rgba(120, 123, 134, 0.15)';

  return (
    <div
      className="unified-alert-item-row"
      data-testid={`unified-alert-item-${alert.id}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        padding: '10px 12px',
        borderBottom: '1px solid var(--border-color, #2a2e39)',
        opacity: isDismissed ? 0.4 : isAck ? 0.7 : 1,
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontWeight: 600, color: '#fff' }}>{alert.symbol}</span>
          <span
            style={{
              padding: '1px 5px',
              borderRadius: 3,
              fontSize: 10,
              fontWeight: 600,
              backgroundColor: badgeBg,
              color: badgeColor,
            }}
          >
            {alert.sourceType === 'BIG_TRADE'
              ? `TRADE ${alert.aggressorSide ?? ''}`
              : alert.sourceType === 'LIQUIDITY_WALL'
                ? `WALL ${alert.wallSide ?? ''} ${alert.wallAction ?? ''}`
                : alert.sourceType}
          </span>
          {alert.severity === 'WARNING' && (
            <span style={{ fontSize: 9, color: '#f59e0b', fontWeight: 600 }}>[WARN]</span>
          )}
        </div>

        {/* Action icons */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            data-testid={`alert-view-chart-${alert.id}`}
            title="View on Chart"
            onClick={onViewChart}
            style={{
              background: 'none',
              border: 'none',
              color: '#2962ff',
              cursor: 'pointer',
              padding: 3,
            }}
          >
            <ExternalLink size={13} />
          </button>
          {!isAck && !isDismissed && (
            <button
              type="button"
              data-testid={`alert-ack-${alert.id}`}
              title="Acknowledge Alert"
              onClick={onAcknowledge}
              style={{
                background: 'none',
                border: 'none',
                color: '#089981',
                cursor: 'pointer',
                padding: 3,
              }}
            >
              <Check size={14} />
            </button>
          )}
          {!isDismissed && (
            <button
              type="button"
              data-testid={`alert-dismiss-${alert.id}`}
              title="Dismiss Alert"
              onClick={onDismiss}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-secondary, #787b86)',
                cursor: 'pointer',
                padding: 3,
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      <div style={{ fontSize: 11, color: 'var(--text-secondary, #787b86)' }}>
        {alert.message}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 10, color: 'var(--text-secondary, #787b86)' }}>
        <span>{alert.provider}</span>
        <span>•</span>
        <span>{alert.productType}</span>
        {alert.triggerPrice && (
          <>
            <span>•</span>
            <span style={{ fontFamily: 'var(--font-ui)', color: '#d1d4dc' }}>
              ${alert.triggerPrice.toLocaleString()}
            </span>
          </>
        )}
      </div>
    </div>
  );
};

const PriceAlertRow: React.FC<{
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
          <span style={{ fontFamily: 'var(--font-ui)', fontWeight: 600 }}>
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
