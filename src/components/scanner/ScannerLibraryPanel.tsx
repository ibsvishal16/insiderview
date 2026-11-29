import React, { useState } from 'react';
import {
  Copy,
  Edit2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Square,
  Trash2,
  Zap,
} from 'lucide-react';
import type { ScannerConfig, ScannerRuntimeStatus, ScannerState } from '../../types/scanner';

export interface ScannerLibraryPanelProps {
  scanners: ScannerConfig[];
  statuses: Record<string, ScannerRuntimeStatus>;
  selectedScannerId: string | null;
  onSelectScanner: (scannerId: string) => void;
  onCreateScanner: () => void;
  onEditScanner: (config: ScannerConfig) => void;
  onDuplicateScanner: (config: ScannerConfig) => void;
  onDeleteScanner: (scannerId: string) => void;
  onStartScanner: (scannerId: string) => void;
  onStopScanner: (scannerId: string) => void;
  onRefresh: () => void;
  isLoading?: boolean;
}

const renderStateBadge = (state?: ScannerState) => {
  const currentState = state || 'STOPPED';
  let bg = 'rgba(132, 142, 156, 0.15)';
  let color = '#848E9C';
  let border = '#848E9C';
  let label: string = currentState;

  if (currentState === 'RUNNING') {
    bg = 'rgba(0, 192, 118, 0.15)';
    color = '#00C076';
    border = '#00C076';
  } else if (currentState === 'WAITING_FOR_DATA' || currentState === 'STARTING') {
    bg = 'rgba(243, 156, 18, 0.15)';
    color = '#F39C12';
    border = '#F39C12';
    label = 'WAITING DATA';
  } else if (currentState === 'UNSUPPORTED') {
    bg = 'rgba(231, 76, 60, 0.15)';
    color = '#E74C3C';
    border = '#E74C3C';
  } else if (currentState === 'ERROR') {
    bg = 'rgba(255, 77, 77, 0.15)';
    color = '#FF4D4D';
    border = '#FF4D4D';
  } else if (currentState === 'PENDING_LIMITS') {
    bg = 'rgba(52, 152, 219, 0.15)';
    color = '#3498DB';
    border = '#3498DB';
  }

  return (
    <span
      data-testid="scanner-state-badge"
      data-state={currentState}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        padding: '2px 6px',
        borderRadius: '3px',
        fontSize: '10px',
        fontWeight: 600,
        background: bg,
        color: color,
        border: `1px solid ${border}`,
        textTransform: 'uppercase',
      }}
    >
      <span
        style={{
          width: '5px',
          height: '5px',
          borderRadius: '50%',
          background: color,
        }}
      />
      {label}
    </span>
  );
};

export const ScannerLibraryPanel: React.FC<ScannerLibraryPanelProps> = ({
  scanners,
  statuses,
  selectedScannerId,
  onSelectScanner,
  onCreateScanner,
  onEditScanner,
  onDuplicateScanner,
  onDeleteScanner,
  onStartScanner,
  onStopScanner,
  onRefresh,
  isLoading = false,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState<'ALL' | 'BINANCE' | 'COINDCX' | 'EXNESS'>('ALL');

  const filteredScanners = scanners.filter((s) => {
    const matchesQuery =
      s.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      s.scanner_id.toLowerCase().includes(searchQuery.toLowerCase()) ||
      s.instruments.some((inst) => inst.toLowerCase().includes(searchQuery.toLowerCase()));
    const matchesProvider = providerFilter === 'ALL' || s.provider === providerFilter;
    return matchesQuery && matchesProvider;
  });

  return (
    <aside
      className="scanner-library-panel"
      data-testid="scanner-library-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '320px',
        minWidth: '260px',
        background: '#0D1117',
        borderRight: '1px solid #1E232F',
        height: '100%',
        boxSizing: 'border-box',
      }}
    >
      {/* Panel Top Actions Header */}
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
            <Zap size={16} color="#2962FF" />
            <h2 style={{ margin: 0, fontSize: '13px', fontWeight: 600, color: '#E1E3E6' }}>
              Scanner Library
            </h2>
            <span style={{ fontSize: '11px', color: '#848E9C' }}>({scanners.length})</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <button
              type="button"
              className="scanner-icon-btn"
              data-testid="refresh-scanners-btn"
              title="Refresh scanners from backend"
              onClick={onRefresh}
              disabled={isLoading}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#848E9C',
                cursor: 'pointer',
                padding: '4px',
                borderRadius: '4px',
              }}
            >
              <RefreshCw size={14} className={isLoading ? 'spin-anim' : ''} />
            </button>

            <button
              type="button"
              className="scanner-create-btn"
              data-testid="create-scanner-btn"
              onClick={onCreateScanner}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                background: '#2962FF',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '4px',
                padding: '4px 8px',
                fontSize: '11px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Plus size={13} />
              <span>New Scanner</span>
            </button>
          </div>
        </div>

        {/* Search input */}
        <div style={{ position: 'relative', width: '100%' }}>
          <Search size={13} color="#848E9C" style={{ position: 'absolute', left: '8px', top: '7px' }} />
          <input
            type="text"
            data-testid="scanner-search-input"
            placeholder="Search scanners or symbols…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{
              width: '100%',
              padding: '5px 8px 5px 26px',
              background: '#161B22',
              border: '1px solid #283040',
              borderRadius: '4px',
              color: '#E1E3E6',
              fontSize: '11px',
              boxSizing: 'border-box',
              outline: 'none',
            }}
          />
        </div>

        {/* Provider filter pills */}
        <div style={{ display: 'flex', gap: '4px' }}>
          {(['ALL', 'BINANCE', 'COINDCX', 'EXNESS'] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setProviderFilter(p)}
              style={{
                flex: 1,
                padding: '2px 4px',
                fontSize: '9px',
                fontWeight: 600,
                background: providerFilter === p ? '#283040' : '#161B22',
                color: providerFilter === p ? '#2962FF' : '#848E9C',
                border: '1px solid',
                borderColor: providerFilter === p ? '#2962FF' : '#283040',
                borderRadius: '3px',
                cursor: 'pointer',
              }}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      {/* Scanners List */}
      <div
        className="scanner-cards-list"
        data-testid="scanner-cards-list"
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '8px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        {filteredScanners.length === 0 ? (
          <div
            data-testid="scanner-empty-state"
            style={{
              padding: '24px 12px',
              textAlign: 'center',
              color: '#848E9C',
              fontSize: '12px',
            }}
          >
            {scanners.length === 0 ? (
              <>
                <Zap size={24} color="#848E9C" style={{ opacity: 0.5, marginBottom: '8px' }} />
                <p style={{ margin: '0 0 8px 0' }}>No scanner configurations found.</p>
                <button
                  type="button"
                  onClick={onCreateScanner}
                  style={{
                    background: '#2962FF',
                    color: '#FFF',
                    border: 'none',
                    borderRadius: '4px',
                    padding: '4px 10px',
                    fontSize: '11px',
                    cursor: 'pointer',
                  }}
                >
                  Create your first scanner
                </button>
              </>
            ) : (
              <p style={{ margin: 0 }}>No scanners match the search filter.</p>
            )}
          </div>
        ) : (
          filteredScanners.map((scanner) => {
            const isSelected = scanner.scanner_id === selectedScannerId;
            const status = statuses[scanner.scanner_id];
            const isRunning = status?.state === 'RUNNING' || status?.state === 'WAITING_FOR_DATA';

            return (
              <div
                key={scanner.scanner_id}
                data-testid={`scanner-card-${scanner.scanner_id}`}
                onClick={() => onSelectScanner(scanner.scanner_id)}
                style={{
                  background: isSelected ? '#161B22' : '#0E131B',
                  border: `1px solid ${isSelected ? '#2962FF' : '#1E232F'}`,
                  borderRadius: '6px',
                  padding: '10px',
                  cursor: 'pointer',
                  transition: 'border-color 0.15s ease',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                {/* Header: Title & State */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span
                      style={{
                        fontSize: '12px',
                        fontWeight: 600,
                        color: isSelected ? '#FFFFFF' : '#E1E3E6',
                      }}
                    >
                      {scanner.name}
                    </span>
                    <span style={{ fontSize: '9px', color: '#848E9C', background: '#161B22', padding: '1px 4px', borderRadius: '2px' }}>
                      v{scanner.schema_version}
                    </span>
                  </div>
                  {renderStateBadge(status?.state)}
                </div>

                {/* Sub-line: Provider & Product & Instruments */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '10px', color: '#848E9C' }}>
                  <span style={{ background: '#1F2430', padding: '1px 5px', borderRadius: '3px', color: '#B0B5C0', fontWeight: 600 }}>
                    {scanner.provider} {scanner.product_type}
                  </span>
                  <span>•</span>
                  <span>{scanner.instruments.length} instrument{scanner.instruments.length !== 1 ? 's' : ''}</span>
                  <span>•</span>
                  <span>{scanner.conditions.length} rule{scanner.conditions.length !== 1 ? 's' : ''}</span>
                </div>

                {/* Condition tags */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                  {scanner.conditions.map((c, idx) => (
                    <span
                      key={idx}
                      style={{
                        fontSize: '9px',
                        padding: '1px 4px',
                        borderRadius: '2px',
                        background: 'rgba(41, 98, 255, 0.1)',
                        color: '#2962FF',
                        border: '1px solid rgba(41, 98, 255, 0.25)',
                      }}
                    >
                      {c.type}
                    </span>
                  ))}
                </div>

                {/* Metrics & Error Reason */}
                {status && (
                  <div style={{ fontSize: '10px', color: '#848E9C', display: 'flex', justifyContent: 'space-between', borderTop: '1px solid #1E232F', paddingTop: '4px' }}>
                    <span>Evaluations: <strong style={{ color: '#E1E3E6' }}>{status.evaluation_count}</strong></span>
                    <span>Triggers: <strong style={{ color: '#00C076' }}>{status.trigger_count}</strong></span>
                  </div>
                )}

                {status?.state_reason && status.state !== 'RUNNING' && status.state !== 'STOPPED' && (
                  <div style={{ fontSize: '10px', color: '#F39C12', background: 'rgba(243, 156, 18, 0.08)', padding: '2px 6px', borderRadius: '3px' }}>
                    {status.state_reason}
                  </div>
                )}

                {status?.last_error && (
                  <div style={{ fontSize: '10px', color: '#FF4D4D', background: 'rgba(255, 77, 77, 0.08)', padding: '2px 6px', borderRadius: '3px' }}>
                    {status.last_error}
                  </div>
                )}

                {/* Control Actions Row */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginTop: '2px',
                    paddingTop: '4px',
                    borderTop: '1px solid #161B22',
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div style={{ display: 'flex', gap: '4px' }}>
                    {isRunning ? (
                      <button
                        type="button"
                        data-testid={`stop-scanner-${scanner.scanner_id}`}
                        title="Stop Scanner Runtime"
                        onClick={() => onStopScanner(scanner.scanner_id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '3px',
                          background: 'rgba(231, 76, 60, 0.15)',
                          border: '1px solid #E74C3C',
                          color: '#E74C3C',
                          borderRadius: '3px',
                          padding: '2px 6px',
                          fontSize: '10px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        <Square size={9} fill="#E74C3C" />
                        <span>Stop</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid={`start-scanner-${scanner.scanner_id}`}
                        title="Start Scanner Runtime"
                        onClick={() => onStartScanner(scanner.scanner_id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '3px',
                          background: 'rgba(0, 192, 118, 0.15)',
                          border: '1px solid #00C076',
                          color: '#00C076',
                          borderRadius: '3px',
                          padding: '2px 6px',
                          fontSize: '10px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        <Play size={9} fill="#00C076" />
                        <span>Start</span>
                      </button>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: '4px' }}>
                    <button
                      type="button"
                      data-testid={`edit-scanner-${scanner.scanner_id}`}
                      title="Edit Scanner"
                      onClick={() => onEditScanner(scanner)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#848E9C',
                        cursor: 'pointer',
                        padding: '2px 4px',
                      }}
                    >
                      <Edit2 size={12} />
                    </button>

                    <button
                      type="button"
                      data-testid={`duplicate-scanner-${scanner.scanner_id}`}
                      title="Duplicate Scanner"
                      onClick={() => onDuplicateScanner(scanner)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#848E9C',
                        cursor: 'pointer',
                        padding: '2px 4px',
                      }}
                    >
                      <Copy size={12} />
                    </button>

                    <button
                      type="button"
                      data-testid={`delete-scanner-${scanner.scanner_id}`}
                      title="Delete Scanner"
                      onClick={() => onDeleteScanner(scanner.scanner_id)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#E74C3C',
                        cursor: 'pointer',
                        padding: '2px 4px',
                      }}
                    >
                      <Trash2 size={12} />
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
