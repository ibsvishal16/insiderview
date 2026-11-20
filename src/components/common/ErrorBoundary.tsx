import { Component, ErrorInfo, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[ErrorBoundary] Uncaught application error:', error, errorInfo);
  }

  private handleReload = () => {
    this.setState({ hasError: false, error: null });
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div
          data-testid="error-boundary-fallback"
          style={{
            height: '100vh',
            width: '100vw',
            background: '#131722',
            color: '#d1d4dc',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif',
            padding: 24,
            userSelect: 'none',
          }}
        >
          <div
            style={{
              background: '#1e222d',
              border: '1px solid #2a2e39',
              borderRadius: 8,
              padding: 24,
              maxWidth: 480,
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
            }}
          >
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: '50%',
                background: 'rgba(242, 54, 69, 0.15)',
                color: '#F23645',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 16px auto',
                fontSize: 22,
                fontWeight: 'bold',
              }}
            >
              !
            </div>
            <h2 style={{ margin: '0 0 8px 0', fontSize: 16, color: '#ffffff' }}>
              Interface Rendering Recovery
            </h2>
            <p style={{ margin: '0 0 16px 0', fontSize: 12, color: '#787b86', lineHeight: '1.5' }}>
              The application encountered a rendering exception. You can restore the interface safely by clicking below.
            </p>
            {this.state.error?.message && (
              <div
                style={{
                  background: '#131722',
                  border: '1px solid #232733',
                  borderRadius: 4,
                  padding: '8px 12px',
                  fontSize: 11,
                  color: '#F23645',
                  marginBottom: 16,
                  fontFamily: 'monospace',
                  textAlign: 'left',
                  maxHeight: 80,
                  overflowY: 'auto',
                }}
              >
                {this.state.error.message}
              </div>
            )}
            <button
              type="button"
              onClick={this.handleReload}
              style={{
                background: '#2962FF',
                color: '#ffffff',
                border: 'none',
                borderRadius: 4,
                padding: '8px 18px',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Restore & Reload
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
