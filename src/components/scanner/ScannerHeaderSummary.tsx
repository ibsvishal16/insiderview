import React from 'react';
import { Activity, AlertTriangle, CheckCircle2, Clock, XCircle, Zap } from 'lucide-react';
import type { ScannerConfig, ScannerRuntimeStatus } from '../../types/scanner';

export interface ScannerHeaderSummaryProps {
  scanners: ScannerConfig[];
  statuses: Record<string, ScannerRuntimeStatus>;
  totalEventsCount: number;
  lastEventTimestampMs?: number | null;
  deliveryHealth?: 'HEALTHY' | 'DEGRADED' | 'DISCONNECTED';
}

export const ScannerHeaderSummary: React.FC<ScannerHeaderSummaryProps> = ({
  scanners,
  statuses,
  totalEventsCount,
  lastEventTimestampMs,
  deliveryHealth = 'HEALTHY',
}) => {
  const statusValues = Object.values(statuses);

  const runningCount = statusValues.filter((s) => s.state === 'RUNNING').length;
  const waitingCount = statusValues.filter((s) => s.state === 'WAITING_FOR_DATA' || s.state === 'STARTING').length;
  const pendingLimitsCount = statusValues.filter((s) => s.state === 'PENDING_LIMITS').length;
  const errorCount = statusValues.filter((s) => s.state === 'ERROR').length;
  const unsupportedCount = statusValues.filter((s) => s.state === 'UNSUPPORTED').length;

  // Compute total unique monitored instruments across running scanners
  const monitoredInstruments = new Set<string>();
  statusValues.forEach((st) => {
    if (st.state === 'RUNNING' || st.state === 'WAITING_FOR_DATA') {
      st.instruments?.forEach((inst) => monitoredInstruments.add(inst));
    }
  });

  const formatLastEventTime = (ts?: number | null) => {
    if (!ts || ts <= 0) return 'None yet';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    return new Date(ts).toLocaleTimeString();
  };

  return (
    <div
      className="scanner-header-summary"
      data-testid="scanner-header-summary"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '8px 16px',
        background: '#0D1117',
        borderBottom: '1px solid #1E232F',
        gap: '16px',
        fontSize: '12px',
        flexWrap: 'wrap',
      }}
    >
      {/* Metrics Group */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }} title="Total stored declarative scanners">
          <Activity size={14} color="#848E9C" />
          <span style={{ color: '#848E9C' }}>Total Scanners:</span>
          <strong style={{ color: '#E1E3E6' }}>{scanners.length}</strong>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }} title="Active scanners running on backend">
          <CheckCircle2 size={14} color="#00C076" />
          <span style={{ color: '#848E9C' }}>Running:</span>
          <strong style={{ color: '#00C076' }}>{runningCount}</strong>
        </div>

        {waitingCount > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }} title="Scanners waiting for market data stream">
            <Clock size={14} color="#F39C12" />
            <span style={{ color: '#F39C12' }}>Waiting Data:</span>
            <strong style={{ color: '#F39C12' }}>{waitingCount}</strong>
          </div>
        )}

        {pendingLimitsCount > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }} title="Scanners waiting on rate limits">
            <Clock size={14} color="#3498DB" />
            <span style={{ color: '#3498DB' }}>Pending Limits:</span>
            <strong style={{ color: '#3498DB' }}>{pendingLimitsCount}</strong>
          </div>
        )}

        {unsupportedCount > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }} title="Scanners unsupported by provider capability">
            <AlertTriangle size={14} color="#E74C3C" />
            <span style={{ color: '#E74C3C' }}>Unsupported:</span>
            <strong style={{ color: '#E74C3C' }}>{unsupportedCount}</strong>
          </div>
        )}

        {errorCount > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }} title="Scanners in error state">
            <XCircle size={14} color="#FF4D4D" />
            <span style={{ color: '#FF4D4D' }}>Failed:</span>
            <strong style={{ color: '#FF4D4D' }}>{errorCount}</strong>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }} title="Unique symbols actively monitored across providers">
          <Zap size={14} color="#2962FF" />
          <span style={{ color: '#848E9C' }}>Monitored Instruments:</span>
          <strong style={{ color: '#2962FF' }}>{monitoredInstruments.size}</strong>
        </div>
      </div>

      {/* Health & Event Group */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ color: '#848E9C' }}>Recent Events:</span>
          <strong style={{ color: '#E1E3E6' }}>{totalEventsCount}</strong>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ color: '#848E9C' }}>Last Event:</span>
          <span style={{ color: '#E1E3E6' }}>{formatLastEventTime(lastEventTimestampMs)}</span>
        </div>

        <div
          data-testid="delivery-health-badge"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '2px 8px',
            borderRadius: '4px',
            background: deliveryHealth === 'HEALTHY' ? 'rgba(0, 192, 118, 0.12)' : 'rgba(231, 76, 60, 0.15)',
            border: `1px solid ${deliveryHealth === 'HEALTHY' ? '#00C076' : '#E74C3C'}`,
            color: deliveryHealth === 'HEALTHY' ? '#00C076' : '#E74C3C',
            fontSize: '11px',
            fontWeight: 600,
          }}
        >
          <span
            style={{
              width: '6px',
              height: '6px',
              borderRadius: '50%',
              background: deliveryHealth === 'HEALTHY' ? '#00C076' : '#E74C3C',
            }}
          />
          {deliveryHealth === 'HEALTHY' ? 'FEED HEALTHY' : deliveryHealth}
        </div>
      </div>
    </div>
  );
};
