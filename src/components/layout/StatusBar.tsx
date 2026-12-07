import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpCircle, Clock, Database, Maximize2, Search, ShieldCheck } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { isPlatformV2Enabled, v2Bridge } from '../../services/v2-bridge';
import type { BackendConnectionState } from '../../types/market';

const STATUS_LABELS: Record<BackendConnectionState, string> = {
  STARTING: 'Starting',
  CONNECTED: 'Connected',
  DISCONNECTED: 'Disconnected',
  ERROR: 'Error',
};

export function formatStorageBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb >= 100 ? mb.toFixed(1) : mb.toFixed(2)} MB`;
  }
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

const StatusBarClock: React.FC = React.memo(() => {
  const v2TimezoneSelection = useAppStore((s) => s.v2TimezoneSelection);
  const setV2TimezoneSelection = useAppStore((s) => s.setV2TimezoneSelection);
  const [, setTick] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setTick((n) => (n + 1) % 1_000_000);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const clock = v2Bridge.getUtcClock();
  const formatted = clock.formatFooterClock(v2TimezoneSelection);
  const timeString =
    v2TimezoneSelection.mode === 'OFFSET' && v2TimezoneSelection.offsetMinutes === 330
      ? `${formatted.slice(0, 19)} IST`
      : formatted;

  const handleToggleTz = () => {
    const nextIsIst = !(
      v2TimezoneSelection.mode === 'OFFSET' && v2TimezoneSelection.offsetMinutes === 330
    );
    const nextSel = nextIsIst
      ? ({ mode: 'OFFSET', offsetMinutes: 330, label: 'IST' } as const)
      : ({ mode: 'UTC', label: 'UTC' } as const);
    setV2TimezoneSelection(nextSel);
    v2Bridge.client?.workspaceStore.setActiveTimezone(nextIsIst ? 'UTC+05:30' : 'UTC');
  };

  return (
    <button
      type="button"
      className="status-chip-btn status-clock-btn"
      data-testid="statusbar-utc-clock"
      title="Click to toggle UTC / IST timezone"
      onClick={handleToggleTz}
    >
      <Clock size={11} color="var(--accent-primary)" />
      <span>{timeString}</span>
    </button>
  );
});

export const StatusBar: React.FC = () => {
  const connectionState = useAppStore((s) => s.connectionState);
  const backendStatus = useAppStore((s) => s.backendStatus);
  const activeDataProvider = useAppStore((s) => {
    const id = s.selectedInstrumentId;
    const sym = s.selectedSymbol;
    for (let idx = 0; idx < s.instruments.length; idx++) {
      const inst = s.instruments[idx];
      if (inst.id === id || inst.symbol === sym) {
        return inst.dataProvider;
      }
    }
    return '';
  });
  const catalogCount = useAppStore(
    (s) => s.instruments.length || s.backendStatus?.database?.instrumentCount || 0,
  );
  const streamState = useAppStore((s) => s.streamState);
  const streamChannel = useAppStore((s) => s.streamChannel);
  const v2FeedStatus = useAppStore((s) => s.v2FeedStatus);
  const updaterState = useAppStore((s) => s.updaterState);
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen);
  const toggleZenMode = useAppStore((s) => s.toggleZenMode);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);

  const hasAvailableUpdate =
    (updaterState?.status === 'update-available' || updaterState?.status === 'downloading') &&
    Boolean(updaterState?.candidate?.isNewerThanCurrent);

  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const diagWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!diagnosticsOpen) return;
    if (typeof window !== 'undefined' && window.insiderview?.system?.getStatus) {
      void window.insiderview.system
        .getStatus()
        .then((fresh) => {
          if (fresh) {
            useAppStore.getState().setBackendStatus(fresh);
          }
        })
        .catch(() => {});
    }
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

  const activeProvider =
    activeDataProvider === 'EXNESS_API'
      ? 'Exness'
      : activeDataProvider.startsWith('COINDCX')
        ? 'CoinDCX'
        : activeDataProvider.startsWith('BINANCE')
          ? 'Binance'
          : activeDataProvider === 'FYERS'
            ? 'FYERS'
            : 'Market';

  const label = STATUS_LABELS[connectionState];
  const dotClass = connectionState.toLowerCase();

  const v2ActiveBadge = isPlatformV2Enabled() ? v2FeedStatus : null;
  const streamColor = v2ActiveBadge
    ? v2ActiveBadge.tone === 'green'
      ? 'var(--color-bullish)'
      : v2ActiveBadge.tone === 'amber'
        ? 'var(--color-warning)'
        : v2ActiveBadge.tone === 'red'
          ? 'var(--color-bearish)'
          : 'var(--text-secondary)'
    : streamState === 'CONNECTED'
      ? 'var(--color-bullish)'
      : streamState === 'RECONNECTING' || streamState === 'CONNECTING'
        ? 'var(--color-warning)'
        : 'var(--text-secondary)';

  const streamLabel = v2ActiveBadge
    ? `${v2ActiveBadge.status}${streamChannel ? ` · ${streamChannel}` : ''}`
    : `${activeProvider} · ${streamState === 'CONNECTED' ? 'LIVE' : streamState}`;

  const engineHealthyLabel =
    connectionState === 'ERROR'
      ? 'Engine Error'
      : connectionState === 'DISCONNECTED'
        ? 'Engine Offline'
        : connectionState === 'STARTING'
          ? 'Engine Starting'
          : 'Engine Healthy';

  const dbInfo = backendStatus?.database ?? null;
  const totalDbBytes = dbInfo?.totalSizeBytes;
  const formattedTotalDbSize = formatStorageBytes(totalDbBytes);
  const dbBreakdownTitle =
    typeof totalDbBytes === 'number'
      ? `Local Database Size: ${formattedTotalDbSize} (SQLite: ${formatStorageBytes(dbInfo?.sqliteSizeBytes)} · DuckDB: ${formatStorageBytes(dbInfo?.duckdbSizeBytes)} · Parquet: ${formatStorageBytes(dbInfo?.parquetSizeBytes)})`
      : 'Local 3-Tier Database Size (SQLite + DuckDB + Parquet)';

  return (
    <footer className="statusbar" data-testid="app-statusbar">
      <div className="status-group">
        <div
          className="status-indicator"
          data-testid="backend-connection-status"
          title={
            backendStatus?.port
              ? `Backend Core listening on 127.0.0.1:${backendStatus.port} (Uptime: ${backendStatus.uptimeSeconds ?? 0}s)`
              : `Local 3-Tier Storage + HTTP REST Engine (Uptime: ${backendStatus?.uptimeSeconds ?? 0}s)`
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
              boxShadow:
                streamState === 'CONNECTED' || v2ActiveBadge?.status === 'LIVE REST'
                  ? '0 0 6px rgba(16, 185, 129, 0.45)'
                  : 'none',
            }}
          />
          <span>{streamLabel}</span>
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

        <button
          type="button"
          className="status-chip-btn"
          data-testid="statusbar-command-palette-btn"
          title="Quick Command & Symbol Palette (Ctrl+K)"
          onClick={() => setCommandPaletteOpen(true)}
        >
          <Search size={10} color="var(--text-secondary)" />
          <span>Ctrl+K</span>
        </button>

        <button
          type="button"
          className="status-chip-btn"
          data-testid="statusbar-zen-mode-btn"
          title="Focus / Zen Mode — Hide Sidebars (Shift+F)"
          onClick={() => toggleZenMode()}
        >
          <Maximize2 size={10} color="var(--text-secondary)" />
          <span>Focus</span>
        </button>

        {/* Clean Engine Diagnostics Popover (keeps technical details accessible without noise) */}
        <div className="status-diagnostics-wrap" ref={diagWrapRef}>
          <button
            type="button"
            className={`status-chip-btn ${diagnosticsOpen ? 'open' : ''}`}
            data-testid="statusbar-diagnostics-btn"
            aria-expanded={diagnosticsOpen}
            title={`${engineHealthyLabel} · ${dbBreakdownTitle}`}
            onClick={() => setDiagnosticsOpen((prev) => !prev)}
          >
            <Database size={10} color="var(--accent-primary)" />
            <span>System</span>
          </button>

          <div
            className={`status-diagnostics-popover ${diagnosticsOpen ? 'open' : ''}`}
            data-testid="statusbar-diagnostics-popover"
            role="region"
            aria-label="Engine Diagnostics"
          >
            <div className="diag-title">System & Storage Diagnostics</div>
            {backendStatus?.port && (
              <div className="diag-row">
                <span>Local IPC Endpoint</span>
                <span className="diag-val">127.0.0.1:{backendStatus.port}</span>
              </div>
            )}
            <div className="diag-row" data-testid="diag-total-db-size">
              <span>Total DB Size</span>
              <span className="diag-val">{formattedTotalDbSize}</span>
            </div>
            {typeof dbInfo?.sqliteSizeBytes === 'number' && (
              <div className="diag-row" data-testid="diag-sqlite-db-size">
                <span>SQLite (App + WAL)</span>
                <span className="diag-val">{formatStorageBytes(dbInfo.sqliteSizeBytes)}</span>
              </div>
            )}
            {typeof dbInfo?.duckdbSizeBytes === 'number' && (
              <div className="diag-row" data-testid="diag-duckdb-size">
                <span>DuckDB (Market)</span>
                <span className="diag-val">{formatStorageBytes(dbInfo.duckdbSizeBytes)}</span>
              </div>
            )}
            {typeof dbInfo?.parquetSizeBytes === 'number' && (
              <div className="diag-row" data-testid="diag-parquet-size">
                <span>Parquet Archive</span>
                <span className="diag-val">
                  {formatStorageBytes(dbInfo.parquetSizeBytes)}
                  {typeof dbInfo.parquetFilesCount === 'number' && dbInfo.parquetFilesCount > 0
                    ? ` (${dbInfo.parquetFilesCount})`
                    : ''}
                </span>
              </div>
            )}
            <div className="diag-row">
              <span>SQLite Journal</span>
              <span className="diag-val">
                {dbInfo
                  ? `${dbInfo.journalMode.toUpperCase()} · v${dbInfo.schemaVersion}`
                  : 'WAL · v6'}
              </span>
            </div>
            <div className="diag-row">
              <span>Instruments Catalog</span>
              <span className="diag-val">{catalogCount} Instruments</span>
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
