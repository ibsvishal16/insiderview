import React, { useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, Minus, RefreshCw, Square, X } from 'lucide-react';
import { backendClient } from '../../services/backend-client';
import { useAppStore } from '../../store/useAppStore';
import type { AuthSessionResponse } from '../../types/market';

export interface StartupSplashProps {
  onSessionResolved: (session: AuthSessionResponse) => void;
  onComplete: () => void;
  onError?: (error: string) => void;
  /** Whether the startup coordinator should auto-advance stages (defaults to true) */
  autoAdvance?: boolean;
}

export interface StartupStageInfo {
  progress: number;
  message: string;
}

export const StartupSplash: React.FC<StartupSplashProps> = ({
  onSessionResolved,
  onComplete,
  onError,
  autoAdvance = true,
}) => {
  const [progress, setProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState('Initializing Insiderview...');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isFadingOut, setIsFadingOut] = useState(false);

  const hasStartedRef = useRef(false);
  const isMountedRef = useRef(true);

  const setBackendStatus = useAppStore((s) => s.setBackendStatus);
  const setInstruments = useAppStore((s) => s.setInstruments);
  const setAuthenticatedSession = useAppStore((s) => s.setAuthenticatedSession);
  const clearAuthSessionAndResetWorkspace = useAppStore(
    (s) => s.clearAuthSessionAndResetWorkspace,
  );

  const safeUpdate = (pct: number, msg: string) => {
    if (!isMountedRef.current) return;
    setProgress(Math.min(100, Math.max(0, pct)));
    setStatusMessage(msg);
  };

  const isTestEnv =
    typeof process !== 'undefined' &&
    (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');

  const executeStartupSequence = async () => {
    setErrorMessage(null);
    hasStartedRef.current = true;

    try {
      // -------------------------------------------------------------
      // Stage 1: Electron & Preload Bridge Verification (0–15%)
      // -------------------------------------------------------------
      safeUpdate(5, 'Initializing Insiderview...');
      const bridge = window.insiderview;

      if (!bridge) {
        // Pure browser or decoupled environment: proceed with defaults
        safeUpdate(50, 'Configuring browser workspace...');
        if (!isTestEnv) await new Promise((r) => setTimeout(r, 60));
        safeUpdate(100, 'Terminal ready');
        setIsFadingOut(true);
        setTimeout(() => {
          if (isMountedRef.current) {
            onComplete();
          }
        }, isTestEnv ? 10 : 250);
        return;
      }

      safeUpdate(15, 'Starting market engine...');

      // -------------------------------------------------------------
      // Stage 2: Backend Process Startup & Readiness (15–25%)
      // -------------------------------------------------------------
      const pollDeadline = Date.now() + 90000;
      let backendReady = false;

      while (Date.now() < pollDeadline) {
        let status: { state: string; errorMessage?: string | null } | null = null;
        try {
          status = await bridge.system.getStatus();
        } catch {
          // Ignore transient IPC error while backend process is spawning
        }
        if (!isMountedRef.current) return;

        if (status) {
          setBackendStatus(status as never);
          if (status.state === 'CONNECTED') {
            backendReady = true;
            break;
          }
          if (status.state === 'ERROR') {
            throw new Error(
              status.errorMessage || 'Local security backend failed to initialize.',
            );
          }
        }
        await new Promise((r) => setTimeout(r, isTestEnv ? 10 : 120));
      }

      if (!backendReady) {
        throw new Error('Local market engine startup timed out. Please retry.');
      }

      safeUpdate(25, 'Verifying secure session...');

      // -------------------------------------------------------------
      // Stage 3: Secure Session Retrieval & Verification (25–40%)
      // -------------------------------------------------------------
      const session = await backendClient.getAuthSession();
      if (!isMountedRef.current) return;

      if (!session.authenticated || !session.user) {
        // First-time launch or returning after explicit logout
        // Immediately transition to unauthenticated login without fake progress
        clearAuthSessionAndResetWorkspace();
        onSessionResolved(session);
        return;
      }

      // Valid session found! Notify store and advance real progress
      setAuthenticatedSession(session);
      onSessionResolved(session);
      safeUpdate(40, 'Restoring your workspace...');

      // -------------------------------------------------------------
      // Stage 4: User Workspace Preferences Restoration (40–55%)
      // -------------------------------------------------------------
      if (!isTestEnv) await new Promise((r) => setTimeout(r, 40));
      safeUpdate(55, 'Loading chart configurations...');

      // -------------------------------------------------------------
      // Stage 5: Chart Workspace & Essential Configurations (55–75%)
      // -------------------------------------------------------------
      const state = useAppStore.getState();
      if (state.chartTabs.length === 0) {
        state.addChartTab();
      }
      // Safe-mode crash recovery: if Electron reloaded with ?safeMode=1 after a renderer crash/OOM,
      // automatically switch derived/custom chart state back to a guaranteed-safe Candlestick 1h view
      // and clear potentially corrupted Renko ATR locks so the app can never get stuck in a crash loop.
      try {
        const searchParams =
          typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
        if (searchParams?.get('safeMode') === '1') {
          const cur = useAppStore.getState();
          if (cur.activeChartType !== 'candlestick') {
            cur.setActiveChartType('candlestick');
          }
          if (cur.multiChartLayout !== '1x') {
            cur.setMultiChartLayout('1x');
          }
          const standardSafeTfs = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '1D', '1W', '1M']);
          if (!standardSafeTfs.has(cur.activeTimeframe)) {
            cur.setActiveTimeframe('1h');
          }
          const hasRenkoLocks =
            (cur.chartSettings.renkoLockedAtrBoxes &&
              Object.keys(cur.chartSettings.renkoLockedAtrBoxes).length > 0) ||
            (cur.chartSettings.renkoLockedAnchors &&
              Object.keys(cur.chartSettings.renkoLockedAnchors).length > 0);
          if (hasRenkoLocks) {
            cur.updateChartSettings({
              renkoLockedAtrBoxes: {},
              renkoLockedAnchors: {},
            });
          }
          // Strip safeMode=1 from URL so a later manual F5 reload does not re-reset user chart state
          if (typeof window !== 'undefined' && typeof window.history?.replaceState === 'function') {
            searchParams.delete('safeMode');
            const remaining = searchParams.toString();
            const cleanUrl = `${window.location.pathname}${remaining ? `?${remaining}` : ''}${window.location.hash || ''}`;
            window.history.replaceState(null, '', cleanUrl);
          }
          void backendClient.flushAllWorkspaceState().catch(() => {});
          console.warn(
            '[StartupSplash] Safe-Mode crash recovery active: reset active chart to Candlestick / standard timeframe.',
          );
        }
      } catch {
        // Non-fatal
      }
      safeUpdate(75, 'Restoring watchlists & scanner...');

      // -------------------------------------------------------------
      // Stage 6: Watchlists & Scanner Configuration Restoration (75–90%)
      // -------------------------------------------------------------
      try {
        await backendClient.fetchScanners();
      } catch {
        // Optional scanner error does not block startup
      }
      safeUpdate(90, 'Finalizing terminal...');

      // -------------------------------------------------------------
      // Stage 7: Renderer Readiness & Catalog Verification (90–100%)
      // -------------------------------------------------------------
      try {
        const catalog = await bridge.instruments.list();
        if (isMountedRef.current && catalog?.instruments) {
          setInstruments(catalog.instruments);
        }
      } catch {
        // Catalog refresh error is non-fatal
      }

      safeUpdate(100, 'Terminal ready');

      // Brief completed hold, then smooth fade out
      if (!isTestEnv) await new Promise((r) => setTimeout(r, 180));
      if (!isMountedRef.current) return;

      setIsFadingOut(true);
      setTimeout(() => {
        if (isMountedRef.current) {
          onComplete();
        }
      }, isTestEnv ? 10 : 250);
    } catch (err) {
      if (!isMountedRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
      if (onError) {
        onError(msg);
      }
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    if (autoAdvance && !hasStartedRef.current) {
      void executeStartupSequence();
    }
    return () => {
      isMountedRef.current = false;
    };
  }, [autoAdvance]);

  const handleRetry = () => {
    hasStartedRef.current = false;
    setProgress(0);
    setStatusMessage('Restarting initialization...');
    void executeStartupSequence();
  };

  const handleMinimize = () => {
    void window.insiderview?.windowControls?.minimize();
  };

  const handleToggleMaximize = () => {
    void window.insiderview?.windowControls?.toggleMaximize();
  };

  const handleClose = () => {
    void window.insiderview?.windowControls?.close();
  };

  return (
    <div
      className={`startup-splash-shell ${isFadingOut ? 'splash-fade-out' : ''}`}
      data-testid="startup-splash-screen"
      role="region"
      aria-label="Insiderview Startup Terminal"
    >
      {/* Top Header with App Drag Region and Window Controls (Minimize, Fullscreen, Close) */}
      <header className="splash-topbar" data-testid="splash-topbar">
        <div className="splash-topbar-brand">
          <Activity size={14} color="#38bdf8" />
          <span className="splash-topbar-title">INSIDERVIEW DESKTOP</span>
        </div>
        <div className="splash-topbar-drag-spacer" />
        <div className="splash-window-controls" data-testid="splash-window-controls">
          <button
            type="button"
            className="win-btn win-btn-minimize"
            data-testid="splash-win-minimize"
            onClick={handleMinimize}
            aria-label="Minimize"
            title="Minimize"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            className="win-btn win-btn-maximize"
            data-testid="splash-win-maximize"
            onClick={handleToggleMaximize}
            aria-label="Maximize / Fullscreen"
            title="Maximize / Fullscreen"
          >
            <Square size={11} />
          </button>
          <button
            type="button"
            className="win-btn win-btn-close close"
            data-testid="splash-win-close"
            onClick={handleClose}
            aria-label="Close"
            title="Close"
          >
            <X size={13} />
          </button>
        </div>
      </header>

      <div className="splash-stage">
        <div className="splash-brand-container">
          <div className="splash-logo-mark" data-testid="splash-logo-mark">
            <Activity size={36} color="#FFFFFF" strokeWidth={2.5} />
          </div>
          <div>
            <h1 className="splash-title" data-testid="splash-title">
              INSIDERVIEW
            </h1>
            <p className="splash-tagline" data-testid="splash-tagline">
              See the Flow. Understand the Market.
            </p>
          </div>
        </div>

        {errorMessage ? (
          <div
            className="splash-error-card"
            data-testid="splash-error-banner"
            role="alert"
          >
            <AlertTriangle size={20} color="#fca5a5" />
            <span>{errorMessage}</span>
            <button
              type="button"
              className="splash-retry-btn"
              data-testid="splash-retry-btn"
              onClick={handleRetry}
            >
              <RefreshCw size={13} style={{ marginRight: 6 }} />
              Retry Startup
            </button>
          </div>
        ) : (
          <div
            className="splash-progress-container"
            data-testid="splash-progress-container"
          >
            <div className="splash-progress-track" data-testid="splash-progress-bar">
              <div
                className="splash-progress-fill"
                data-testid="splash-progress-fill"
                style={{ width: `${progress}%` }}
              />
            </div>
            <div className="splash-progress-meta">
              <span
                className="splash-status-message"
                data-testid="splash-status-message"
              >
                {statusMessage}
              </span>
              <span
                className="splash-progress-pct"
                data-testid="splash-progress-pct"
              >
                {Math.round(progress)}%
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default StartupSplash;
