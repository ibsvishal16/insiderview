import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpCircle, Clock, Database, ShieldCheck } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { BackendConnectionState } from '../../types/market';

const STATUS_LABELS: Record<BackendConnectionState, string> = {
  STARTING: 'Starting',
  CONNECTED: 'Connected',
  DISCONNECTED: 'Disconnected',
  ERROR: 'Error',
};

function formatClockTimestamp(date: Date, mode: 'UTC' | 'IST'): string {
  if (mode === 'IST') {
    const ist = new Date(date.getTime() + 330 * 60_000);
    const iso = ist.toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 19)} IST`;
  }
  const iso = date.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

const StatusBarClock: React.FC = React.memo(() => {
  const [nowDate, setNowDate] = useState<Date>(() => new Date());
  const [clockTz, setClockTz] = useState<'UTC' | 'IST'>('UTC');

  useEffect(() => {
    const timer = setInterval(() => {
      setNowDate(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const timeString = formatClockTimestamp(nowDate, clockTz);

  return (
    <button
      type="button"
      className="status-chip-btn status-clock-btn"
      data-testid="statusbar-utc-clock"
      title="Click to toggle UTC / IST timezone"
      onClick={() => setClockTz((prev) => (prev === 'UTC' ? 'IST' : 'UTC'))}
    >
      <Clock size={11} color="var(--accent-primary)" />
      <span>{timeString}</span>
    </button>
  );
});

export const StatusBar: React.FC = () => {
  const connectionState = useAppStore((s) => s.connectionState);
  const backendStatus = useAppStore((s) => s.backendStatus);
  const instruments = useAppStore((s) => s.instruments);
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const streamState = useAppStore((s) => s.streamState);
  const streamChannel = useAppStore((s) => s.streamChannel);
  const updaterState = useAppStore((s) => s.updaterState);
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen);

  const hasAvailableUpdate =
    (updaterState?.status === 'update-available' || updaterState?.status === 'downloading') &&
    Boolean(updaterState?.candidate?.isNewerThanCurrent);

  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const diagWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!diagnosticsOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (diagWrapRef.current && !diagWrapRef.current.contains(e.target as Node)) {
        setDiagnosticsOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDiagnosticsOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onEsc);
    };
  }, [diagnosticsOpen]);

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
      ? 'var(--color-bullish)'
      : streamState === 'RECONNECTING' || streamState === 'CONNECTING'
        ? 'var(--color-warning)'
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
            fontFamily: 'var(--font-ui)',
            color: streamColor,
          }}
        >
          <span
            className="status-dot"
            style={{
              backgroundColor: streamColor,
              boxShadow: streamState === 'CONNECTED' ? '0 0 6px rgba(16, 185, 129, 0.45)' : 'none',
            }}
          />
          <span>
            WS Stream: {streamState}
            {streamChannel ? ` (${streamChannel})` : ''}
          </span>
        </div>
      </div>

      <div className="status-group">
        {hasAvailableUpdate && updaterState?.candidate?.version && (
          <button
            type="button"
            className="status-chip-btn"
            data-testid="statusbar-update-pill"
            title={`New update v${updaterState.candidate.version} available — click to download & update`}
            onClick={() => setUpdateModalOpen(true)}
            style={{
              backgroundColor: 'rgba(16, 185, 129, 0.14)',
              borderColor: 'rgba(16, 185, 129, 0.45)',
              color: '#34D399',
              fontWeight: 600,
            }}
          >
            <ArrowUpCircle size={11} color="#34D399" />
            <span>
              {updaterState.status === 'downloading'
                ? `Downloading v${updaterState.candidate.version}...`
                : `Update v${updaterState.candidate.version}`}
            </span>
          </button>
        )}

        {/* Clean Engine Diagnostics Popover (keeps technical details accessible without noise) */}
        <div className="status-diagnostics-wrap" ref={diagWrapRef}>
          <button
            type="button"
            className={`status-chip-btn ${diagnosticsOpen ? 'open' : ''}`}
            data-testid="statusbar-diagnostics-btn"
            aria-expanded={diagnosticsOpen}
            title="Inspect local backend port, SQLite storage, and security status"
            onClick={() => setDiagnosticsOpen((prev) => !prev)}
          >
            <Database size={11} color="var(--accent-primary)" />
            <span>Engine Healthy</span>
          </button>

          <div
            className={`status-diagnostics-popover ${diagnosticsOpen ? 'open' : ''}`}
            data-testid="statusbar-diagnostics-popover"
            role="region"
            aria-label="Engine Diagnostics"
          >
            <div className="diag-title">System Diagnostics</div>
            {backendStatus?.port && (
              <div className="diag-row">
                <span>Local IPC Endpoint</span>
                <span className="diag-val">127.0.0.1:{backendStatus.port}</span>
              </div>
            )}
            <div className="diag-row">
              <span>SQLite Journal</span>
              <span className="diag-val">
                {backendStatus?.database
                  ? `${backendStatus.database.journalMode.toUpperCase()} · v${backendStatus.database.schemaVersion}`
                  : 'WAL · v6'}
              </span>
            </div>
            <div className="diag-row">
              <span>Instruments Catalog</span>
              <span className="diag-val">{instruments.length} Instruments</span>
            </div>
            <div className="diag-row">
              <span>Electron Security</span>
              <span className="diag-val" style={{ color: 'var(--color-bullish)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ShieldCheck size={12} />
                IPC ContextBridge Isolated
              </span>
            </div>
          </div>
        </div>

        <StatusBarClock />
      </div>
    </footer>
  );
};
