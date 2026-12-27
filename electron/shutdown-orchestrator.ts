/**
 * Single Application-Owned Shutdown Coordinator for Insiderview Desktop (ISTS-3.4).
 *
 * Implements Workstreams 2, 3, 4, 5, and 6:
 * - Unified state machine for all shutdown entry points (User close, WM_CLOSE, IPC, app.quit, crashes).
 * - Strictly idempotent; multiple simultaneous calls return the same in-flight Promise.
 * - Explicit lifecycle states:
 *   RUNNING -> SHUTDOWN_REQUESTED -> RENDERER_NOTIFIED -> BACKEND_STOPPING -> BACKEND_STOPPED -> WINDOW_CLOSING -> EXITED
 * - Bounded renderer flush timeout (1200ms default; unresponsiveness never stalls shutdown).
 * - Bounded backend sidecar graceful stop with process-tree cleanup.
 * - State transition logging with unique correlation ID and explicit reason preservation.
 */

import { app, BrowserWindow } from 'electron';
import { BackendSupervisor } from './backend-supervisor';
import { logDesktopEvent } from './logger';

export type ShutdownState =
  | 'RUNNING'
  | 'SHUTDOWN_REQUESTED'
  | 'RENDERER_NOTIFIED'
  | 'BACKEND_STOPPING'
  | 'BACKEND_STOPPED'
  | 'WINDOW_CLOSING'
  | 'EXITED';

export type ShutdownReason =
  | 'WINDOW_CLOSE'
  | 'RENDERER_IPC'
  | 'APP_QUIT'
  | 'MENU_EXIT'
  | 'RENDERER_CRASH'
  | 'STARTUP_FAILURE'
  | 'DEV_QUIT'
  | 'SMOKE_TEST_COMPLETE'
  | 'SIGINT'
  | 'SIGTERM'
  | 'TEST_HARNESS';

export interface ShutdownOptions {
  reason: ShutdownReason;
  exitCode?: number;
  correlationId?: string;
  skipRendererNotify?: boolean;
}

export interface ShutdownOrchestratorConfig {
  rendererFlushTimeoutMs?: number;
  backendStopTimeoutMs?: number;
  onStateTransition?: (
    state: ShutdownState,
    correlationId: string,
    reason: ShutdownReason,
  ) => void;
  onBeforeExit?: () => Promise<void> | void;
  exitAppFn?: (exitCode: number) => void;
}

export class ShutdownOrchestrator {
  private state: ShutdownState = 'RUNNING';
  private shutdownPromise: Promise<void> | null = null;
  private correlationId: string | null = null;
  private shutdownReason: ShutdownReason | null = null;
  private exitCode = 0;
  private allowWindowClose = false;
  private allowAppQuit = false;
  private readonly config: ShutdownOrchestratorConfig;
  private readonly getMainWindow: () => BrowserWindow | null;
  private readonly getSupervisor: () => BackendSupervisor | null;

  constructor(
    getMainWindow: () => BrowserWindow | null,
    getSupervisor: () => BackendSupervisor | null,
    config: ShutdownOrchestratorConfig = {},
  ) {
    this.getMainWindow = getMainWindow;
    this.getSupervisor = getSupervisor;
    this.config = {
      rendererFlushTimeoutMs: 500,
      backendStopTimeoutMs: 3000,
      ...config,
    };
  }

  public getState(): ShutdownState {
    return this.state;
  }

  public getCorrelationId(): string | null {
    return this.correlationId;
  }

  public getShutdownReason(): ShutdownReason | null {
    return this.shutdownReason;
  }

  public getExitCode(): number {
    return this.exitCode;
  }

  public isWindowCloseAllowed(): boolean {
    return this.allowWindowClose;
  }

  public isAppQuitAllowed(): boolean {
    return this.allowAppQuit;
  }

  public isShuttingDown(): boolean {
    return this.state !== 'RUNNING';
  }

  private transitionTo(newState: ShutdownState): void {
    this.state = newState;
    if (this.config.onStateTransition && this.correlationId && this.shutdownReason) {
      try {
        this.config.onStateTransition(newState, this.correlationId, this.shutdownReason);
      } catch {
        // Observers must not interrupt state transitions
      }
    }
  }

  /**
   * Main entry point to initiate application shutdown.
   * Strictly idempotent: if a shutdown is already in progress, returns the existing Promise.
   */
  public async requestShutdown(options: ShutdownOptions): Promise<void> {
    if (this.shutdownPromise) {
      logDesktopEvent(
        'shutdown_duplicate_requested',
        `Duplicate shutdown requested (${options.reason}); joining active sequence (${this.shutdownReason})`,
        'INFO',
        {
          activeCorrelationId: this.correlationId,
          activeReason: this.shutdownReason,
          requestedReason: options.reason,
        },
      );
      return this.shutdownPromise;
    }

    this.shutdownPromise = this.performShutdown(options);
    return this.shutdownPromise;
  }

  private async performShutdown(options: ShutdownOptions): Promise<void> {
    this.exitCode = options.exitCode ?? 0;
    this.correlationId =
      options.correlationId ??
      `sd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.shutdownReason = options.reason;

    this.transitionTo('SHUTDOWN_REQUESTED');
    logDesktopEvent(
      'shutdown_orchestration_started',
      `Application shutdown initiated: reason=${this.shutdownReason}`,
      'INFO',
      {
        correlationId: this.correlationId,
        reason: this.shutdownReason,
        exitCode: this.exitCode,
      },
    );

    // 1. Notify Renderer & Flush Workspace State (best-effort, bounded timeout)
    this.transitionTo('RENDERER_NOTIFIED');
    if (!options.skipRendererNotify) {
      await this.notifyAndFlushRenderer();
    }

    // Hide the main window immediately after flush so close feels instant while backend drains
    const mainWin = this.getMainWindow();
    if (mainWin && !mainWin.isDestroyed() && typeof mainWin.hide === 'function') {
      try {
        mainWin.hide();
      } catch {
        // Window hide is best-effort only
      }
    }

    // 2. Stop Python FastAPI Sidecar (graceful REST call -> wait -> forced fallback)
    this.transitionTo('BACKEND_STOPPING');
    await this.stopBackend();
    this.transitionTo('BACKEND_STOPPED');

    // 3. Destroy Main Window
    this.transitionTo('WINDOW_CLOSING');
    if (this.config.onBeforeExit) {
      let beforeExitTimer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          Promise.resolve(this.config.onBeforeExit()),
          new Promise<void>((resolve) => {
            beforeExitTimer = setTimeout(resolve, 600);
            beforeExitTimer.unref?.();
          }),
        ]);
      } catch {
        // Cleanup hook failures must never block exit
      } finally {
        if (beforeExitTimer) {
          clearTimeout(beforeExitTimer);
          beforeExitTimer = null;
        }
      }
    }
    this.closeMainWindow();

    // 4. Final Exit
    this.transitionTo('EXITED');
    this.allowAppQuit = true;
    logDesktopEvent(
      'shutdown_orchestration_completed',
      `Application shutdown completed cleanly: correlationId=${this.correlationId}`,
      'INFO',
      {
        correlationId: this.correlationId,
        reason: this.shutdownReason,
        exitCode: this.exitCode,
      },
    );

    if (this.config.exitAppFn) {
      this.config.exitAppFn(this.exitCode);
    } else if (process.env.NODE_ENV !== 'test') {
      try {
        app.exit(this.exitCode);
      } catch {
        // App may already be terminating
      }
    }
  }

  private async notifyAndFlushRenderer(): Promise<void> {
    const win = this.getMainWindow();
    if (!win || win.isDestroyed()) {
      return;
    }
    const webContents = win.webContents;
    if (!webContents || webContents.isDestroyed()) {
      return;
    }

    const timeoutMs = this.config.rendererFlushTimeoutMs ?? 1200;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      // Dispatch non-blocking shutdown notification event
      webContents.send('app:shutting-down', {
        correlationId: this.correlationId,
        reason: this.shutdownReason,
      });

      // Best-effort flush call with strict bounded timeout
      const flushPromise = webContents
        .executeJavaScript('window.__INSIDERVIEW_FLUSH_WORKSPACE__?.() ?? false')
        .catch(() => false);

      await Promise.race([
        flushPromise,
        new Promise<void>((resolve) => {
          flushTimer = setTimeout(resolve, timeoutMs);
          flushTimer.unref?.();
        }),
      ]);
    } catch {
      // Renderer crash or error must never block shutdown progression
    } finally {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    }
  }

  private async stopBackend(): Promise<void> {
    const supervisor = this.getSupervisor();
    if (!supervisor) {
      return;
    }
    const timeoutMs = Math.max(500, this.config.backendStopTimeoutMs ?? 3000);
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        supervisor.stop(),
        new Promise<void>((resolve) => {
          timeoutHandle = setTimeout(() => {
            logDesktopEvent(
              'shutdown_backend_timeout',
              `Backend stop exceeded shutdown budget (${timeoutMs}ms); proceeding with exit`,
              'WARN',
              { correlationId: this.correlationId, timeoutMs },
            );
            resolve();
          }, timeoutMs);
          timeoutHandle.unref?.();
        }),
      ]);
    } catch (err) {
      logDesktopEvent(
        'shutdown_backend_error',
        `Backend stop encountered error during shutdown: ${String(err)}`,
        'WARN',
        {
          correlationId: this.correlationId,
          error: String(err),
        },
      );
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
    }
  }

  private closeMainWindow(): void {
    const win = this.getMainWindow();
    if (!win || win.isDestroyed()) {
      return;
    }
    this.allowWindowClose = true;
    try {
      win.destroy();
    } catch {
      // Window might already be destroyed
    }
  }
}
