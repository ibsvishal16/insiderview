import React, { useEffect, useMemo, useState } from 'react';
import { Clock, Database, ShieldCheck } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { BackendConnectionState } from '../../types/market';

const STATUS_LABELS: Record<BackendConnectionState, string> = {
  STARTING: 'Starting',
  CONNECTED: 'Connected',
  DISCONNECTED: 'Disconnected',
  ERROR: 'Error',
};

function formatUtcTimestamp(date: Date): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

export const StatusBar: React.FC = () => {
  const connectionState = useAppStore((s) => s.connectionState);
  const backendStatus = useAppStore((s) => s.backendStatus);
  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const streamState = useAppStore((s) => s.streamState);
  const streamChannel = useAppStore((s) => s.streamChannel);
  const [utcTimeString, setUtcTimeString] = useState<string>(() => formatUtcTimestamp(new Date()));

  useEffect(() => {
    const timer = setInterval(() => {
      setUtcTimeString(formatUtcTimestamp(new Date()));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const activeInstrument = useMemo(
    () =>
      instruments.find(
        (i) => i.id === selectedInstrumentId || i.symbol === selectedSymbol,
      ),
    [instruments, selectedInstrumentId, selectedSymbol],
  );

  const activeProvider =
    activeInstrument?.dataProvider === 'EXNESS_API'
      ? 'Exness'
      : activeInstrument?.dataProvider === 'COINDCX'
        ? 'CoinDCX'
        : 'Market';

  const label = STATUS_LABELS[connectionState];
  const dotClass = connectionState.toLowerCase();

  const streamColor =
    streamState === 'CONNECTED'
      ? '#089981'
      : streamState === 'RECONNECTING' || streamState === 'CONNECTING'
        ? '#F59E0B'
        : 'var(--text-secondary)';

  return (
    <footer className="statusbar" data-testid="app-statusbar">
      <div className="status-group">
        <div
          className="status-indicator"
          data-testid="backend-connection-status"
          title={
            backendStatus?.port
              ? `Python Backend Core listening on 127.0.0.1:${backendStatus.port} (Uptime: ${backendStatus.uptimeSeconds ?? 0}s)`
              : 'Python Backend Engine Status'
          }
        >
          <span className={`status-dot ${dotClass}`} />
          <span>{connectionState === 'STARTING' ? 'Backend Starting' : label}</span>
        </div>

        {backendStatus?.port && (
          <span
            className="status-port-chip"
            style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}
            title="Local Loopback IPC Port"
          >
            127.0.0.1:{backendStatus.port}
          </span>
        )}

        {backendStatus?.errorMessage && (
          <span style={{ color: 'var(--color-bearish)' }} data-testid="backend-error-message">
            ({backendStatus.errorMessage})
          </span>
        )}

        <div className="status-separator" />

        <div
          className="status-indicator"
          data-testid="live-stream-status"
          title={
            streamChannel
              ? `Real-Time Market Stream: ${streamChannel} (${activeProvider})`
              : `${activeProvider} Live Stream: ${streamState}`
          }
          style={{
            fontFamily: 'var(--font-mono)',
            color: streamColor,
          }}
        >
          <span
            className="status-dot"
            style={{
              backgroundColor: streamColor,
              boxShadow: streamState === 'CONNECTED' ? '0 0 6px rgba(8, 153, 129, 0.45)' : 'none',
            }}
          />
          <span>
            WS Stream: {streamState}
            {streamChannel ? ` (${streamChannel})` : ''}
          </span>
        </div>
      </div>

      <div className="status-group">
        <span
          className="status-item"
          title="SQLite Database Storage & Journal Mode"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
        >
          <Database size={12} color="#2962FF" />
          <span>
            SQLite:{' '}
            {backendStatus?.database
              ? `${backendStatus.database.journalMode.toUpperCase()} · v${backendStatus.database.schemaVersion}`
              : 'WAL · v6'}
          </span>
        </span>

        <span
          className="status-item"
          title="Total Account & Feed Instruments Discovered"
        >
          Catalog: {instruments.length} Instruments
        </span>

        <span
          className="status-item"
          title="Electron ContextBridge IPC Security Active"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
        >
          <ShieldCheck size={12} color="#089981" />
          <span>IPC ContextBridge Isolated</span>
        </span>

        <span
          className="status-item status-clock"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontFamily: 'var(--font-mono)',
            fontVariantNumeric: 'tabular-nums',
            color: 'var(--text-bright)',
            fontWeight: 500,
          }}
          data-testid="statusbar-utc-clock"
          title="Current Coordinated Universal Time"
        >
          <Clock size={12} color="#2962FF" />
          <span>{utcTimeString}</span>
        </span>
      </div>
    </footer>
  );
};
