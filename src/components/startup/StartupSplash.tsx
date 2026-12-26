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

  const runIdRef = useRef(0);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

  const setBackendStatus = useAppStore((s) => s.setBackendStatus);
  const setInstruments = useAppStore((s) => s.setInstruments);
  const setAuthenticatedSession = useAppStore((s) => s.setAuthenticatedSession);
  const clearAuthSessionAndResetWorkspace = useAppStore(
    (s) => s.clearAuthSessionAndResetWorkspace,
  );

  const isTestEnv =
    typeof process !== 'undefined' &&
    (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true');

  const executeStartupSequence = async () => {
    const runId = ++runIdRef.current;
    const isActiveRun = () => isMountedRef.current && runIdRef.current === runId;
    const safeUpdate = (pct: number, msg: string) => {
      if (!isActiveRun()) return;
      setProgress(Math.min(100, Math.max(0, pct)));
      setStatusMessage(msg);
    };

    if (fadeTimerRef.current !== null) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
    setIsFadingOut(false);
    setErrorMessage(null);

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
        if (!isActiveRun()) return;
        safeUpdate(100, 'Terminal ready');
        setIsFadingOut(true);
        fadeTimerRef.current = setTimeout(() => {
          fadeTimerRef.current = null;
          if (isActiveRun()) {
            onComplete();
          }
        }, isTestEnv ? 10 : 250);
        return;
      }

      safeUpdate(15, 'Starting market engine...');

      // -------------------------------------------------------------
      // Stage 2: Backend Process Startup & Readiness (15–25%)
      // Instant event-driven push via onStatusChanged (fallback 60ms poll)
      // -------------------------------------------------------------
      const pollDeadline = Date.now() + 90000;
      let backendReady = false;
      let pushError: string | null = null;
      let resolveWake: (() => void) | null = null;

      const unsubStatus = bridge.system.onStatusChanged?.((pushed) => {
        if (!isActiveRun() || !pushed) return;
        setBackendStatus(pushed as never);
        if (pushed.state === 'CONNECTED') {
          backendReady = true;
          resolveWake?.();
        } else if (pushed.state === 'ERROR') {
          pushError = pushed.errorMessage || 'Local security backend failed to initialize.';
          resolveWake?.();
        }
      });

      try {
        while (!backendReady && !pushError && Date.now() < pollDeadline) {
          let status: { state: string; errorMessage?: string | null } | null = null;
          try {
            status = await bridge.system.getStatus();
          } catch {
            // Ignore transient IPC error while backend process is spawning
          }
          if (!isActiveRun()) return;

          if (status) {
            setBackendStatus(status as never);
            if (status.state === 'CONNECTED') {
              backendReady = true;
              break;
            }
            if (status.state === 'ERROR') {
              pushError = status.errorMessage || 'Local security backend failed to initialize.';
              break;
            }
          }
          await new Promise<void>((r) => {
            resolveWake = r;
            setTimeout(() => {
              resolveWake = null;
              r();
            }, isTestEnv ? 10 : 60);
          });
          if (!isActiveRun()) return;
        }
      } finally {
        unsubStatus?.();
      }

      if (pushError) {
        throw new Error(pushError);
      }

      if (!backendReady) {
        throw new Error('Local market engine startup timed out. Please retry.');
      }

      safeUpdate(25, 'Verifying secure session...');

      // -------------------------------------------------------------
      // Stage 3: Secure Session Retrieval & Verification (25–40%)
      // -------------------------------------------------------------
      const session = await backendClient.getAuthSession();
      if (!isActiveRun()) return;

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
      safeUpdate(75, 'Restoring watchlists & catalog...');

      // -------------------------------------------------------------
      // Stage 6 & 7: Instrument Catalog Hydration (75–100%)
      // -------------------------------------------------------------
      const catalogOutcome = await bridge.instruments.list().catch(() => null);
      if (isActiveRun() && catalogOutcome?.instruments) {
        setInstruments(catalogOutcome.instruments);
      }

      if (!isActiveRun()) return;
      safeUpdate(100, 'Terminal ready');

      // On Web runtime, exit splash immediately to maximize Core Web Vitals (LCP / TTID)
      if (bridge.__isWebRuntime) {
        if (isActiveRun()) {
          onComplete();
        }
        return;
      }

      // Snappy fade-out once Desktop workspace is ready
      if (!isTestEnv) await new Promise((r) => setTimeout(r, 50));
      if (!isActiveRun()) return;

      setIsFadingOut(true);
      fadeTimerRef.current = setTimeout(() => {
        fadeTimerRef.current = null;
        if (isActiveRun()) {
          onComplete();
        }
      }, isTestEnv ? 10 : 130);
    } catch (err) {
      if (!isActiveRun()) return;
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
      if (onError) {
        onError(msg);
      }
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    if (autoAdvance) {
      void executeStartupSequence();
    }
    return () => {
      isMountedRef.current = false;
      runIdRef.current += 1;
      if (fadeTimerRef.current !== null) {
        clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = null;
      }
    };
  }, [autoAdvance]);

  const handleRetry = () => {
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
          <span className="splash-topbar-title">
            {typeof window !== 'undefined' && window.insiderview?.__isWebRuntime
              ? 'INSIDERVIEW WEB'
              : 'INSIDERVIEW DESKTOP'}
          </span>
        </div>
        <div className="splash-topbar-drag-spacer" />
        {!(typeof window !== 'undefined' && window.insiderview?.__isWebRuntime) && (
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
        )}
      </header>

      <div className="splash-stage">
        <div className="splash-brand-container">
          <div className="splash-logo-mark" data-testid="splash-logo-mark">
            <Activity size={34} color="#5B9CF6" strokeWidth={2.2} />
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
