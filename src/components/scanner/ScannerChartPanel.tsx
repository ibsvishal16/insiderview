import React, { useMemo } from 'react';
import {
  ExternalLink,
  Radio,
  X,
} from 'lucide-react';
import { CandlestickChartWorkspace } from '../chart/CandlestickChartWorkspace';
import { useAppStore } from '../../store/useAppStore';
import type { ScannerConfig, ScannerRuntimeStatus, UnifiedAlertEvent } from '../../types/scanner';

export interface ScannerChartPanelProps {
  scanners: ScannerConfig[];
  statuses: Record<string, ScannerRuntimeStatus>;
  inspectedEvent: UnifiedAlertEvent | null;
  onClearInspectedEvent: () => void;
  onInspectScanner: (scannerId: string) => void;
  onOpenChartWorkspace: () => void;
}

export const ScannerChartPanel: React.FC<ScannerChartPanelProps> = ({
  scanners,
  statuses,
  inspectedEvent,
  onClearInspectedEvent,
  onInspectScanner,
  onOpenChartWorkspace,
}) => {
  const selectedInstrumentId = useAppStore((s) => s.selectedInstrumentId);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const instruments = useAppStore((s) => s.instruments);

  const selectedInst = useMemo(() => {
    return (
      instruments.find(
        (i) => i.id === selectedInstrumentId || i.symbol === selectedSymbol
      ) || null
    );
  }, [instruments, selectedInstrumentId, selectedSymbol]);

  const provider = selectedInst?.dataProvider || 'BINANCE';
  const productType = selectedInst?.productType || 'SPOT';
  const dataQuality = selectedInst?.feedStatus || 'HEALTHY';

  // Compute actual active scanners monitoring this selected instrument
  const activeScannersMonitoringSymbol = useMemo(() => {
    const activeList: Array<{ id: string; name: string; version: number; state: string }> = [];
    const sym = selectedSymbol.toUpperCase();
    const instId = selectedInstrumentId.toUpperCase();

    Object.values(statuses).forEach((st) => {
      if (st.state === 'RUNNING' || st.state === 'WAITING_FOR_DATA') {
        const matches = st.instruments?.some(
          (i) => i.toUpperCase() === sym || i.toUpperCase() === instId
        );
        if (matches) {
          const cfg = scanners.find((c) => c.scanner_id === st.scanner_id);
          activeList.push({
            id: st.scanner_id,
            name: cfg?.name || st.name,
            version: cfg?.schema_version || 1,
            state: st.state,
          });
        }
      }
    });
    return activeList;
  }, [statuses, scanners, selectedSymbol, selectedInstrumentId]);

  return (
    <main
      className="scanner-chart-panel"
      data-testid="scanner-chart-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minWidth: 0,
        height: '100%',
        background: '#0B0E14',
        position: 'relative',
        boxSizing: 'border-box',
      }}
    >
      {/* Top Banner: Instrument Context & Active Scanners Identity */}
      <div
        className="scanner-chart-header"
        data-testid="scanner-chart-header"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 14px',
          background: '#0D1117',
          borderBottom: '1px solid #1E232F',
          gap: '12px',
          fontSize: '12px',
          flexWrap: 'wrap',
          zIndex: 10,
        }}
      >
        {/* Left: Instrument & Feed Quality */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span
            style={{
              fontWeight: 600,
              fontSize: '14px',
              color: '#FFFFFF',
              letterSpacing: '0.3px',
            }}
          >
            {selectedSymbol}
          </span>

          <span
            style={{
              padding: '1px 6px',
              borderRadius: '3px',
              fontSize: '10px',
              fontWeight: 600,
              background: '#1F2430',
              color: '#B0B5C0',
            }}
          >
            {provider} {productType}
          </span>

          {/* Data Quality Badge */}
          <span
            data-testid="chart-data-quality-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '1px 6px',
              borderRadius: '3px',
              fontSize: '10px',
              fontWeight: 600,
              background: dataQuality === 'HEALTHY' ? 'rgba(0, 192, 118, 0.1)' : 'rgba(231, 76, 60, 0.12)',
              color: dataQuality === 'HEALTHY' ? '#00C076' : '#E74C3C',
              border: `1px solid ${dataQuality === 'HEALTHY' ? '#00C076' : '#E74C3C'}`,
            }}
          >
            <span
              style={{
                width: '4px',
                height: '4px',
                borderRadius: '50%',
                background: dataQuality === 'HEALTHY' ? '#00C076' : '#E74C3C',
              }}
            />
            {dataQuality}
          </span>
        </div>

        {/* Center: Active Scanner Identity Requirement */}
        <div
          data-testid="active-scanners-identity-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            background: '#161B22',
            padding: '3px 10px',
            borderRadius: '4px',
            border: '1px solid #283040',
            maxWidth: '550px',
            overflow: 'hidden',
          }}
        >
          <Radio
            size={13}
            color={activeScannersMonitoringSymbol.length > 0 ? '#00C076' : '#848E9C'}
            className={activeScannersMonitoringSymbol.length > 0 ? 'pulse-anim' : ''}
          />

          <span style={{ fontSize: '11px', color: '#848E9C', whiteSpace: 'nowrap' }}>
            Active Scanners:
          </span>

          {activeScannersMonitoringSymbol.length === 0 ? (
            <span
              data-testid="no-active-scanners-label"
              style={{ fontSize: '11px', color: '#848E9C', fontStyle: 'italic' }}
            >
              No active scanners monitoring this instrument
            </span>
          ) : (
            <div style={{ display: 'flex', gap: '6px', overflowX: 'auto', alignItems: 'center' }}>
              {activeScannersMonitoringSymbol.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  data-testid={`active-scanner-chip-${sc.id}`}
                  onClick={() => onInspectScanner(sc.id)}
                  title={`Click to inspect scanner '${sc.name}' (${sc.id})`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    background: 'rgba(41, 98, 255, 0.15)',
                    border: '1px solid #2962FF',
                    color: '#2962FF',
                    borderRadius: '3px',
                    padding: '1px 6px',
                    fontSize: '11px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span>{sc.name} v{sc.version}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right: Switch to Chart Workspace Action */}
        <button
          type="button"
          data-testid="open-in-chart-workspace-btn"
          onClick={onOpenChartWorkspace}
          title="Open this instrument in full Chart Workspace"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            background: '#1F2430',
            color: '#E1E3E6',
            border: '1px solid #283040',
            borderRadius: '4px',
            padding: '4px 8px',
            fontSize: '11px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <ExternalLink size={12} />
          <span>Chart Workspace</span>
        </button>
      </div>

      {/* Inspected Event HUD Banner */}
      {inspectedEvent && (
        <div
          data-testid="inspected-event-hud"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 14px',
            background: 'rgba(41, 98, 255, 0.12)',
            borderBottom: '1px solid #2962FF',
            fontSize: '11px',
            color: '#E1E3E6',
            zIndex: 9,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontWeight: 600, color: '#2962FF' }}>
              EVENT INSPECTOR:
            </span>
            <span style={{ fontWeight: 600 }}>{inspectedEvent.title}</span>
            <span>•</span>
            <span>
              Price:{' '}
              <strong style={{ color: '#00C076' }}>
                {inspectedEvent.triggerPrice != null
                  ? `$${inspectedEvent.triggerPrice.toLocaleString()}`
                  : 'N/A'}
              </strong>
            </span>

            {inspectedEvent.executedQuantity != null && (
              <>
                <span>•</span>
                <span>
                  Executed Size:{' '}
                  <strong style={{ color: inspectedEvent.aggressorSide === 'BUY' ? '#00C076' : '#FF4D4D' }}>
                    {inspectedEvent.executedQuantity}{' '}
                    {inspectedEvent.aggressorSide ? `(${inspectedEvent.aggressorSide})` : ''}
                  </strong>
                </span>
              </>
            )}

            {inspectedEvent.wallPrice != null && (
              <>
                <span>•</span>
                <span>
                  Wall:{' '}
                  <strong>
                    {inspectedEvent.wallSide} @ {inspectedEvent.wallPrice} ({inspectedEvent.wallAction || 'ACTIVE'})
                  </strong>
                </span>
              </>
            )}

            <span>•</span>
            <span style={{ color: '#848E9C' }}>
              {new Date(inspectedEvent.timestampMs).toLocaleTimeString()}
            </span>
          </div>

          <button
            type="button"
            data-testid="close-inspected-event-btn"
            onClick={onClearInspectedEvent}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#848E9C',
              cursor: 'pointer',
              padding: '2px',
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Center Chart Workspace Canvas */}
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative' }}>
        <CandlestickChartWorkspace />
      </div>
    </main>
  );
};
