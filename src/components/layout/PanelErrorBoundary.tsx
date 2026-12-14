import React from 'react';
import { AlertTriangle, RotateCcw, X } from 'lucide-react';

export interface PanelErrorBoundaryProps {
  panelName: string;
  variant?: 'panel' | 'modal' | 'strip';
  resetKey?: string | number;
  onDismiss?: () => void;
  children: React.ReactNode;
}

interface PanelErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

function isDynamicChunkLoadError(message: string): boolean {
  const m = (message || '').toLowerCase();
  return (
    m.includes('failed to fetch dynamically imported module') ||
    m.includes('importing a module script failed') ||
    m.includes('loading chunk') ||
    m.includes('chunkloaderror')
  );
}

/**
 * Isolated per-panel / per-modal React Error Boundary.
 * Prevents a render exception in any individual panel, workspace tab, or modal
 * from taking down the entire trading terminal into the full-screen Recovery Mode.
 */
export class PanelErrorBoundary extends React.Component<
  PanelErrorBoundaryProps,
  PanelErrorBoundaryState
> {
  constructor(props: PanelErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): PanelErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || String(error) || 'Unexpected rendering error',
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error(`[PanelErrorBoundary:${this.props.panelName}] Isolated panel error:`, error, errorInfo);
    const msg = error?.message || String(error) || '';
    if (isDynamicChunkLoadError(msg) && typeof window !== 'undefined') {
      try {
        const key = 'insiderview:chunk-reload-ts';
        const last = Number(window.sessionStorage.getItem(key) || '0');
        if (!last || Date.now() - last > 15_000) {
          window.sessionStorage.setItem(key, String(Date.now()));
          const cacheStorage = typeof caches !== 'undefined' ? caches : null;
          if (cacheStorage) {
            cacheStorage.keys().then((keys) => Promise.all(keys.map((k) => cacheStorage.delete(k)))).finally(() => {
              window.location.reload();
            });
            return;
          }
          window.location.reload();
        }
      } catch {
        // ignore storage restrictions
      }
    }
  }

  componentDidUpdate(prevProps: PanelErrorBoundaryProps): void {
    if (
      this.state.hasError &&
      this.props.resetKey !== undefined &&
      this.props.resetKey !== prevProps.resetKey
    ) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  private handleRetry = (): void => {
    if (isDynamicChunkLoadError(this.state.errorMessage) && typeof window !== 'undefined') {
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, errorMessage: '' });
  };

  private handleDismiss = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onDismiss?.();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { panelName, variant = 'panel', onDismiss } = this.props;
    const slug = panelName.toLowerCase().replace(/[^a-z0-9]+/g, '-');

    if (variant === 'strip') {
      return (
        <div
          data-testid={`panel-error-fallback-${slug}`}
          role="alert"
          style={{
            height: 36,
            padding: '0 12px',
            backgroundColor: '#1E1420',
            borderTop: '1px solid rgba(244, 63, 94, 0.45)',
            color: '#FDA4AF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11.5,
            gap: 10,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <AlertTriangle size={14} color="#F43F5E" />
            <span style={{ fontWeight: 600 }}>{panelName} recovered from an error:</span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.9 }}>
              {this.state.errorMessage}
            </span>
          </div>
          <button
            type="button"
            data-testid={`panel-error-retry-${slug}`}
            onClick={this.handleRetry}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '3px 9px',
              borderRadius: 5,
              border: '1px solid rgba(244, 63, 94, 0.5)',
              backgroundColor: 'rgba(244, 63, 94, 0.16)',
              color: '#FFFFFF',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <RotateCcw size={11} />
            <span>Retry</span>
          </button>
        </div>
      );
    }

    if (variant === 'modal') {
      return (
        <div
          data-testid={`panel-error-fallback-${slug}`}
          role="dialog"
          aria-label={`${panelName} Error Recovery`}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1380,
            backgroundColor: 'rgba(2, 6, 15, 0.68)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget && onDismiss) {
              this.handleDismiss();
            }
          }}
        >
          <div
            style={{
              width: 'min(440px, 94vw)',
              backgroundColor: '#131926',
              border: '1px solid rgba(244, 63, 94, 0.45)',
              borderRadius: 12,
              padding: 20,
              color: '#F1F5F9',
              boxShadow: '0 20px 52px rgba(0,0,0,0.65)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 14 }}>
                <AlertTriangle size={17} color="#F43F5E" />
                <span>{panelName} Error</span>
              </div>
              {onDismiss && (
                <button
                  type="button"
                  aria-label={`Close ${panelName}`}
                  onClick={this.handleDismiss}
                  style={{ background: 'transparent', border: 'none', color: '#94A3B8', cursor: 'pointer' }}
                >
                  <X size={16} />
                </button>
              )}
            </div>
            <div style={{ fontSize: 12, color: '#94A3B8', lineHeight: 1.5 }}>
              This modal encountered an unexpected error. Your chart and terminal are unaffected.
            </div>
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                backgroundColor: 'rgba(0,0,0,0.35)',
                color: '#FDA4AF',
                fontSize: 11,
                fontFamily: 'monospace',
                wordBreak: 'break-word',
              }}
            >
              {this.state.errorMessage}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                data-testid={`panel-error-retry-${slug}`}
                onClick={this.handleRetry}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '6px 14px',
                  borderRadius: 6,
                  border: 'none',
                  backgroundColor: '#2962FF',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <RotateCcw size={12} />
                <span>Retry</span>
              </button>
              {onDismiss && (
                <button
                  type="button"
                  data-testid={`panel-error-close-${slug}`}
                  onClick={this.handleDismiss}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 6,
                    border: '1px solid #334155',
                    backgroundColor: 'transparent',
                    color: '#E2E8F0',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Close Modal
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        data-testid={`panel-error-fallback-${slug}`}
        role="alert"
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 120,
          display: 'grid',
          placeItems: 'center',
          padding: 20,
          backgroundColor: 'var(--bg-canvas, #0B101B)',
          color: 'var(--text-primary, #E2E8F0)',
        }}
      >
        <div
          style={{
            maxWidth: 420,
            width: '100%',
            padding: 18,
            borderRadius: 10,
            backgroundColor: 'var(--bg-panel-elevated, #131926)',
            border: '1px solid rgba(244, 63, 94, 0.4)',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            alignItems: 'center',
          }}
        >
          <AlertTriangle size={22} color="#F43F5E" />
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{panelName} Interrupted</div>
          <div
            style={{
              width: '100%',
              padding: '6px 10px',
              borderRadius: 6,
              backgroundColor: 'rgba(0,0,0,0.3)',
              color: '#FDA4AF',
              fontSize: 11,
              fontFamily: 'monospace',
              wordBreak: 'break-word',
            }}
          >
            {this.state.errorMessage}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              data-testid={`panel-error-retry-${slug}`}
              onClick={this.handleRetry}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 14px',
                borderRadius: 6,
                border: 'none',
                backgroundColor: '#2962FF',
                color: '#FFFFFF',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <RotateCcw size={12} />
              <span>Retry {panelName}</span>
            </button>
            {onDismiss && (
              <button
                type="button"
                data-testid={`panel-error-close-${slug}`}
                onClick={this.handleDismiss}
                style={{
                  padding: '6px 14px',
                  borderRadius: 6,
                  border: '1px solid #334155',
                  backgroundColor: 'transparent',
                  color: '#E2E8F0',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                Back to Chart
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
