import React, { useMemo, useState } from 'react';
import {
  Check,
  Clock,
  ExternalLink,
  Eye,
  X,
  Zap,
} from 'lucide-react';
import type { AlertSeverity, ScannerConfig, UnifiedAlertEvent } from '../../types/scanner';

const MAX_RENDERED_ALERT_CARDS = 200;
const EVENT_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export interface ScannerLiveEventFeedProps {
  alerts: UnifiedAlertEvent[];
  scanners: ScannerConfig[];
  onOpenChart: (alert: UnifiedAlertEvent) => void;
  onInspectEvent: (alert: UnifiedAlertEvent) => void;
  onInspectScanner: (scannerId: string) => void;
  onAcknowledgeAlert: (alertId: string) => void;
  onDismissAlert: (alertId: string) => void;
  onClearAll: () => void;
}

export const ScannerLiveEventFeed: React.FC<ScannerLiveEventFeedProps> = ({
  alerts,
  scanners,
  onOpenChart,
  onInspectEvent,
  onInspectScanner,
  onAcknowledgeAlert,
  onDismissAlert,
  onClearAll,
}) => {
  const [selectedScannerFilter, setSelectedScannerFilter] = useState<string>('ALL');
  const [severityFilter, setSeverityFilter] = useState<'ALL' | AlertSeverity>('ALL');
  const [providerFilter, setProviderFilter] = useState<string>('ALL');

  // Scanner name lookup map
  const scannerNameMap = useMemo(() => {
    const map = new Map<string, { name: string; version: number }>();
    scanners.forEach((sc) => {
      map.set(sc.scanner_id, { name: sc.name, version: sc.schema_version });
    });
    return map;
  }, [scanners]);

  // Filtered alerts list
  const filteredAlerts = useMemo(() => {
    return alerts.filter((alert) => {
      if (selectedScannerFilter !== 'ALL' && alert.scannerId !== selectedScannerFilter) {
        return false;
      }
      if (severityFilter !== 'ALL' && alert.severity !== severityFilter) {
        return false;
      }
      if (providerFilter !== 'ALL' && alert.provider !== providerFilter) {
        return false;
      }
      return true;
    });
  }, [alerts, selectedScannerFilter, severityFilter, providerFilter]);

  const renderSeverityBadge = (sev: AlertSeverity) => {
    let color = '#3498DB';
    let bg = 'rgba(52, 152, 219, 0.15)';
    if (sev === 'WARNING') {
      color = '#F39C12';
      bg = 'rgba(243, 156, 18, 0.15)';
    } else if (sev === 'CRITICAL') {
      color = '#FF4D4D';
      bg = 'rgba(255, 77, 77, 0.15)';
    }

    return (
      <span
        style={{
          fontSize: '9px',
          fontWeight: 600,
          padding: '1px 4px',
          borderRadius: '2px',
          background: bg,
          color: color,
          textTransform: 'uppercase',
        }}
      >
        {sev}
      </span>
    );
  };

  return (
    <aside
      className="scanner-live-event-feed"
      data-testid="scanner-live-event-feed"
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '360px',
        minWidth: '280px',
        background: '#0D1117',
        borderLeft: '1px solid #1E232F',
        height: '100%',
        boxSizing: 'border-box',
      }}
    >
      {/* Header & Filter Controls */}
      <div
        style={{
          padding: '12px',
          borderBottom: '1px solid #1E232F',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Zap size={16} color="#00C076" />
            <h2 style={{ margin: 0, fontSize: '13px', fontWeight: 600, color: '#E1E3E6' }}>
              Live Event Feed
            </h2>
            <span style={{ fontSize: '11px', color: '#848E9C' }}>({filteredAlerts.length})</span>
          </div>

          {alerts.length > 0 && (
            <button
              type="button"
              data-testid="clear-all-alerts-btn"
              onClick={onClearAll}
              title="Clear all alerts"
              style={{
                background: 'transparent',
                border: 'none',
                color: '#848E9C',
                fontSize: '11px',
                cursor: 'pointer',
                padding: '2px 4px',
              }}
            >
              Clear
            </button>
          )}
        </div>

        {/* Filter Dropdowns Row */}
        <div style={{ display: 'flex', gap: '6px' }}>
          {/* Scanner Filter */}
          <select
            data-testid="scanner-event-filter"
            value={selectedScannerFilter}
            onChange={(e) => setSelectedScannerFilter(e.target.value)}
            style={{
              flex: 1,
              background: '#161B22',
              border: '1px solid #283040',
              borderRadius: '4px',
              color: '#E1E3E6',
              fontSize: '10px',
              padding: '4px 6px',
              outline: 'none',
            }}
          >
            <option value="ALL">All Scanners</option>
            {scanners.map((sc) => (
              <option key={sc.scanner_id} value={sc.scanner_id}>
                {sc.name}
              </option>
            ))}
          </select>

          {/* Severity Filter */}
          <select
            data-testid="severity-event-filter"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as 'ALL' | AlertSeverity)}
            style={{
              width: '85px',
              background: '#161B22',
              border: '1px solid #283040',
              borderRadius: '4px',
              color: '#E1E3E6',
              fontSize: '10px',
              padding: '4px 6px',
              outline: 'none',
            }}
          >
            <option value="ALL">All Severities</option>
            <option value="INFO">Info</option>
            <option value="WARNING">Warning</option>
            <option value="CRITICAL">Critical</option>
          </select>

          {/* Provider Filter */}
          <select
            data-testid="provider-event-filter"
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
            style={{
              width: '85px',
              background: '#161B22',
              border: '1px solid #283040',
              borderRadius: '4px',
              color: '#E1E3E6',
              fontSize: '10px',
              padding: '4px 6px',
              outline: 'none',
            }}
          >
            <option value="ALL">All Feeds</option>
            <option value="BINANCE">Binance</option>
            <option value="EXNESS">Exness</option>
          </select>
        </div>
      </div>

      {/* Events Stream List */}
      <div
        className="scanner-events-list"
        data-testid="scanner-events-list"
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '8px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        {filteredAlerts.length === 0 ? (
          <div
            data-testid="events-empty-state"
            style={{
              padding: '32px 16px',
              textAlign: 'center',
              color: '#848E9C',
              fontSize: '12px',
            }}
          >
            <Clock size={24} color="#848E9C" style={{ opacity: 0.5, marginBottom: '8px' }} />
            <p style={{ margin: 0 }}>No scanner events detected yet.</p>
            <p style={{ margin: '4px 0 0 0', fontSize: '11px', opacity: 0.7 }}>
              Events from active Big Order, Liquidity Wall, and Price Scanners will appear here in real-time.
            </p>
          </div>
        ) : (
          filteredAlerts.slice(0, MAX_RENDERED_ALERT_CARDS).map((alert) => {
            const scannerInfo = alert.scannerId ? scannerNameMap.get(alert.scannerId) : null;
            const isAck = alert.lifecycleState === 'ACKNOWLEDGED';
            const isDismissed = alert.lifecycleState === 'DISMISSED';

            return (
              <div
                key={alert.id}
                data-testid={`event-card-${alert.id}`}
                style={{
                  background: isDismissed ? 'rgba(14, 19, 27, 0.4)' : '#161B22',
                  border: `1px solid ${isDismissed ? '#1E232F' : alert.severity === 'CRITICAL' ? '#FF4D4D' : '#283040'}`,
                  borderRadius: '6px',
                  padding: '9px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '5px',
                  opacity: isDismissed ? 0.6 : 1,
                  transition: 'opacity 0.15s ease',
                }}
              >
                {/* Event Card Header */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {renderSeverityBadge(alert.severity)}
                    <span style={{ fontWeight: 600, fontSize: '11px', color: '#E1E3E6' }}>
                      {alert.symbol}
                    </span>
                    <span style={{ fontSize: '9px', color: '#848E9C' }}>
                      {alert.provider} {alert.productType}
                    </span>
                  </div>

                  <span style={{ fontSize: '10px', color: '#848E9C' }}>
                    {typeof alert.timestampMs === 'number' && Number.isFinite(alert.timestampMs)
                      ? EVENT_TIME_FORMATTER.format(alert.timestampMs)
                      : '--'}
                  </span>
                </div>

                {/* Event Title & Condition Summary */}
                <div style={{ fontSize: '11px', fontWeight: 600, color: '#FFFFFF' }}>
                  {alert.title}
                </div>

                <div style={{ fontSize: '11px', color: '#B0B5C0', lineHeight: 1.35 }}>
                  {alert.message}
                </div>

                {/* Metrics Breakdown */}
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '8px',
                    fontSize: '10px',
                    color: '#848E9C',
                    background: '#0D1117',
                    padding: '4px 6px',
                    borderRadius: '4px',
                  }}
                >
                  {typeof alert.triggerPrice === 'number' && Number.isFinite(alert.triggerPrice) && (
                    <span>
                      Price: <strong style={{ color: '#E1E3E6' }}>${alert.triggerPrice.toLocaleString()}</strong>
                    </span>
                  )}

                  {alert.executedQuantity != null && (
                    <span>
                      Qty:{' '}
                      <strong style={{ color: alert.aggressorSide === 'BUY' ? '#00C076' : '#FF4D4D' }}>
                        {alert.executedQuantity} {alert.aggressorSide ? `(${alert.aggressorSide})` : ''}
                      </strong>
                    </span>
                  )}

                  {typeof alert.quoteNotional === 'number' && Number.isFinite(alert.quoteNotional) && (
                    <span>
                      Notional: <strong style={{ color: '#E1E3E6' }}>${Math.round(alert.quoteNotional).toLocaleString()}</strong>
                    </span>
                  )}

                  {alert.wallSide != null && (
                    <span>
                      Wall: <strong style={{ color: alert.wallSide === 'BID' ? '#00C076' : '#FF4D4D' }}>{alert.wallSide} @ {alert.wallPrice}</strong> ({alert.wallAction || 'ACTIVE'})
                    </span>
                  )}
                </div>

                {/* Script Traceability Line */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: '10px',
                    color: '#848E9C',
                    paddingTop: '2px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <span>Source:</span>
                    {alert.scannerId ? (
                      <button
                        type="button"
                        data-testid={`event-source-link-${alert.id}`}
                        onClick={() => onInspectScanner(alert.scannerId!)}
                        title={`Originating scanner: ${scannerInfo?.name || alert.scannerId}`}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#2962FF',
                          fontSize: '10px',
                          cursor: 'pointer',
                          padding: 0,
                          textDecoration: 'underline',
                        }}
                      >
                        {scannerInfo?.name ? `${scannerInfo.name} v${scannerInfo.version}` : alert.scannerId}
                      </button>
                    ) : (
                      <span data-testid="source-unavailable-tag" style={{ fontStyle: 'italic', color: '#848E9C' }}>
                        Source attribution unavailable
                      </span>
                    )}
                  </div>

                  {/* Delivery / Ack Status */}
                  <span style={{ fontSize: '9px', color: isAck ? '#00C076' : '#848E9C' }}>
                    {isAck ? '✓ ACKNOWLEDGED' : isDismissed ? 'DISMISSED' : alert.lifecycleState}
                  </span>
                </div>

                {/* Action Buttons Row */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginTop: '2px',
                    paddingTop: '4px',
                    borderTop: '1px solid #1E232F',
                  }}
                >
                  <div style={{ display: 'flex', gap: '4px' }}>
                    <button
                      type="button"
                      data-testid={`event-view-chart-${alert.id}`}
                      onClick={() => onOpenChart(alert)}
                      title="Load symbol and coordinate in chart"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '3px',
                        background: '#2962FF',
                        border: 'none',
                        color: '#FFFFFF',
                        borderRadius: '3px',
                        padding: '2px 6px',
                        fontSize: '10px',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      <ExternalLink size={10} />
                      <span>View Chart</span>
                    </button>

                    <button
                      type="button"
                      data-testid={`event-inspect-${alert.id}`}
                      onClick={() => onInspectEvent(alert)}
                      title="Inspect event in chart HUD"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '3px',
                        background: '#1F2430',
                        border: '1px solid #283040',
                        color: '#B0B5C0',
                        borderRadius: '3px',
                        padding: '2px 6px',
                        fontSize: '10px',
                        cursor: 'pointer',
                      }}
                    >
                      <Eye size={10} />
                      <span>Inspect</span>
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: '4px' }}>
                    {!isAck && (
                      <button
                        type="button"
                        data-testid={`event-ack-${alert.id}`}
                        onClick={() => onAcknowledgeAlert(alert.id)}
                        title="Acknowledge alert"
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#00C076',
                          fontSize: '10px',
                          cursor: 'pointer',
                          padding: '2px',
                        }}
                      >
                        <Check size={12} />
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid={`event-dismiss-${alert.id}`}
                      onClick={() => onDismissAlert(alert.id)}
                      title="Dismiss alert"
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#848E9C',
                        fontSize: '10px',
                        cursor: 'pointer',
                        padding: '2px',
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
