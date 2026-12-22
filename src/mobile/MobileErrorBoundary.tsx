import React from 'react';
import { recordTelemetryError } from './mobileTelemetry';

interface MobileErrorBoundaryProps {
  children: React.ReactNode;
  sectionName?: string;
}

interface MobileErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class MobileErrorBoundary extends React.Component<
  MobileErrorBoundaryProps,
  MobileErrorBoundaryState
> {
  constructor(props: MobileErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): MobileErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected chart rendering interruption.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    recordTelemetryError(
      'react_crash',
      error?.message || 'React ErrorBoundary caught crash',
      `${error?.stack || ''}\n${info?.componentStack || ''}`.trim(),
    );
  }

  handleRetrySection = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  handleReload = (): void => {
    try {
      window.location.reload();
    } catch {
      this.setState({ hasError: false, errorMessage: '' });
    }
  };

  handleResetAndReload = (): void => {
    try {
      const keepKeys = new Set([
        'insiderview_cloud_sync_v1',
        'insiderview_mobile_telemetry_queue_v1',
      ]);
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (
          key &&
          (key.startsWith('insiderview_') || key.startsWith('iv_mobile_')) &&
          !keepKeys.has(key)
        ) {
          toRemove.push(key);
        }
      }
      toRemove.forEach((k) => localStorage.removeItem(k));
    } catch {
      // Ignore storage failures
    }
    try {
      if (typeof indexedDB !== 'undefined' && typeof indexedDB.deleteDatabase === 'function') {
        indexedDB.deleteDatabase('insiderview_web_ohlc_v1');
      }
    } catch {
      // Ignore IndexedDB failures
    }
    this.handleReload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isSection = Boolean(this.props.sectionName);
    return (
      <div
        data-testid={isSection ? 'mobile-section-error-boundary' : 'mobile-error-boundary'}
        style={{
          minHeight: isSection ? 220 : '100dvh',
          flex: isSection ? 1 : undefined,
          width: '100%',
          backgroundColor: '#0B0F19',
          color: '#E2E8F0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 20,
          boxSizing: 'border-box',
          fontFamily: "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 360,
            borderRadius: 16,
            backgroundColor: '#111827',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            padding: 20,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 800, color: '#F8FAFC' }}>
            {isSection ? `${this.props.sectionName} Interrupted` : 'Insiderview Terminal Interrupted'}
          </div>
          <div style={{ fontSize: 12.5, color: '#94A3B8', lineHeight: 1.5 }}>
            {isSection
              ? 'This panel hit a rendering error. Your active chart and workspace remain safe.'
              : 'A recovery snapshot was logged automatically. Your account & cloud-synced workspace are safe.'}
          </div>
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              backgroundColor: 'rgba(239, 68, 68, 0.1)',
              border: '1px solid rgba(239, 68, 68, 0.25)',
              color: '#FCA5A5',
              fontSize: 11,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              wordBreak: 'break-word',
            }}
          >
            {this.state.errorMessage}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button
              type="button"
              data-testid="mobile-error-reload-btn"
              onClick={isSection ? this.handleRetrySection : this.handleReload}
              style={{
                flex: 1,
                padding: '10px 12px',
                borderRadius: 10,
                border: 'none',
                backgroundColor: '#2962FF',
                color: '#FFFFFF',
                fontWeight: 700,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {isSection ? 'Retry Panel' : 'Reload Terminal'}
            </button>
            <button
              type="button"
              data-testid="mobile-error-reset-btn"
              onClick={this.handleResetAndReload}
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                border: '1px solid #334155',
                backgroundColor: '#1E293B',
                color: '#CBD5E1',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Reset UI Cache
            </button>
          </div>
        </div>
      </div>
    );
  }
}
