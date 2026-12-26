import { app, BrowserWindow, dialog, powerMonitor, screen } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { BackendSupervisor } from './backend-supervisor';
import { ShutdownOrchestrator } from './shutdown-orchestrator';
import { RuntimeHealthWatchdog } from './watchdog';
import { registerIpcHandlers } from './ipc-handlers';
import { getTradingBrokerManager } from './brokers/broker-execution-manager';
import { applySecurityPolicy } from './security';
import { logDesktopEvent } from './logger';
import {
  attachWindowStatePersistence,
  loadPersistedWindowState,
} from './window-state';

let mainWindow: BrowserWindow | null = null;
let supervisor: BackendSupervisor | null = null;
let orchestrator: ShutdownOrchestrator | null = null;
let healthWatchdog: RuntimeHealthWatchdog | null = null;
let isQuitting = false;

const allowDevCliFlags = !app.isPackaged;
const isDpapiTestMode = allowDevCliFlags && process.argv.includes('--dpapi-test');
const isDev = allowDevCliFlags && process.env.INSIDERVIEW_DEV === '1';
const appWindows = new Set<BrowserWindow>();

function broadcastToAppWindows(channel: string, payload: unknown): void {
  for (const win of appWindows) {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) continue;
    try {
      win.webContents.send(channel, payload);
    } catch {
      // Ignore closing window
    }
  }
}

// Enforce single-instance lock (skip only for isolated DPAPI test run)
const gotTheLock = isDpapiTestMode ? true : app.requestSingleInstanceLock();

if (!gotTheLock) {
  logDesktopEvent('single_instance_blocked', 'Secondary instance detected; quitting immediately', 'WARN');
  app.quit();
} else {
  const dispatchBrokerDeepLink = (rawUrl?: string) => {
    if (!rawUrl || !rawUrl.toLowerCase().startsWith('insiderview://')) return;
    void getTradingBrokerManager()
      .handleDeepLink(rawUrl)
      .then((result) => {
        if (result) {
          broadcastToAppWindows('trading-broker:auth-updated', result);
        }
      })
      .catch((err) => {
        logDesktopEvent('broker_deeplink_error', `Deep-link callback error: ${String(err)}`, 'WARN');
      });
  };

  try {
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('insiderview', process.execPath, [path.resolve(process.argv[1])]);
    } else {
      app.setAsDefaultProtocolClient('insiderview');
    }
  } catch {
    // Non-fatal in headless or sandboxed test runs
  }

  app.on('open-url', (event, url) => {
    event.preventDefault();
    dispatchBrokerDeepLink(url);
  });

  app.on('second-instance', (_event, commandLine) => {
    const deepLinkArg = commandLine.find((arg) => arg.toLowerCase().startsWith('insiderview://'));
    if (deepLinkArg) {
      dispatchBrokerDeepLink(deepLinkArg);
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  process.on('uncaughtException', (error) => {
    logDesktopEvent('unexpected_exception', `Uncaught exception in Electron Main: ${error.message}`, 'ERROR', {
      stack: error.stack,
    });
  });

  process.on('unhandledRejection', (reason) => {
    logDesktopEvent('unexpected_rejection', `Unhandled promise rejection in Electron Main: ${String(reason)}`, 'WARN');
  });

  app.on('child-process-gone', (_event, details) => {
    logDesktopEvent('child_process_gone', `Electron child process exited (${details.type}): ${details.reason}`, 'WARN', {
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
      name: details.name,
    });
  });

  app.whenReady().then(async () => {
    logDesktopEvent('electron_startup', 'Insiderview Desktop Electron main process starting', 'INFO', {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
    });

    const projectRoot = path.resolve(__dirname, '..');

    if (isDpapiTestMode) {
      const { runWindowsDpapiIntegrationTest } = await import('./dpapi-integration-test');
      const testResult = await runWindowsDpapiIntegrationTest();
      const outputPath = path.join(projectRoot, 'dpapi-test-results.json');
      fs.writeFileSync(outputPath, JSON.stringify(testResult, null, 2), 'utf-8');
      if (testResult.success) {
        logDesktopEvent('dpapi_integration_test_passed', 'Real Windows DPAPI test succeeded', 'INFO', testResult as any);
        app.exit(0);
      } else {
        logDesktopEvent('dpapi_integration_test_failed', 'Real Windows DPAPI test failed', 'ERROR', testResult as any);
        app.exit(1);
      }
      return;
    }

    supervisor = new BackendSupervisor(
      projectRoot,
      (status) => {
        broadcastToAppWindows('system:status-changed', status);
      },
      (streamEvent) => {
        broadcastToAppWindows('stream:event', streamEvent);
      },
      (streamBatch) => {
        if (streamBatch.length > 0) {
          broadcastToAppWindows('stream:batch', streamBatch);
        }
      },
    );

    const userDataPath = app.getPath('userData');
    const savedWindowState = loadPersistedWindowState(userDataPath, screen.getAllDisplays());

    const resolveDesktopIconPath = (): string | undefined => {
      const candidates = [
        process.resourcesPath ? path.join(process.resourcesPath, 'insiderview-icon.ico') : '',
        process.resourcesPath ? path.join(process.resourcesPath, 'icon.ico') : '',
        path.join(projectRoot, 'build', 'icon.ico'),
        path.resolve(process.cwd(), 'build', 'icon.ico'),
      ];
      for (const candidate of candidates) {
        if (candidate && fs.existsSync(candidate)) {
          return candidate;
        }
      }
      return undefined;
    };
    const appIconPath = resolveDesktopIconPath();

    mainWindow = new BrowserWindow({
      ...(typeof savedWindowState.x === 'number' && typeof savedWindowState.y === 'number'
        ? { x: savedWindowState.x, y: savedWindowState.y }
        : {}),
      width: savedWindowState.width,
      height: savedWindowState.height,
      minWidth: 1024,
      minHeight: 680,
      frame: false,
      backgroundColor: '#040508',
      title: 'Insiderview Desktop',
      ...(appIconPath ? { icon: appIconPath } : {}),
      show: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        // Let Chromium throttle hidden-window animation work to reduce idle CPU and GPU use.
        backgroundThrottling: true,
      },
    });

    appWindows.add(mainWindow);
    mainWindow.on('closed', () => {
      if (mainWindow) {
        appWindows.delete(mainWindow);
        mainWindow = null;
      }
    });

    if (savedWindowState.isFullScreen) {
      mainWindow.setFullScreen(true);
    } else if (savedWindowState.isMaximized) {
      mainWindow.maximize();
    }
    const disposeWindowState = attachWindowStatePersistence(mainWindow, userDataPath) as ((() => void) & {
      flushNow?: () => void;
    });

    applySecurityPolicy(mainWindow, isDev, appWindows);
    orchestrator = new ShutdownOrchestrator(
      () => mainWindow,
      () => supervisor,
      {
        onBeforeExit: async () => {
          try {
            disposeWindowState?.flushNow?.();
            disposeWindowState?.();
          } catch {
            // Non-fatal
          }
          await healthWatchdog?.stop().catch(() => {});
        },
      },
    );
    healthWatchdog = new RuntimeHealthWatchdog({
      lazySpawnWorker: true,
      getAppMetrics: () =>
        typeof app.getAppMetrics === 'function' ? app.getAppMetrics() : [],
      onMemoryPressure: async () => {
        await supervisor?.handleMemoryPressure();
      },
      onLog: (event, message, level, meta) => {
        logDesktopEvent(event, message, level, meta);
      },
    });
    healthWatchdog.start();
    registerIpcHandlers(mainWindow, supervisor, orchestrator, healthWatchdog, appWindows);

    // Handle OS termination signals cleanly through ShutdownOrchestrator
    const handleOsSignal = (signal: 'SIGINT' | 'SIGTERM') => {
      isQuitting = true;
      if (orchestrator) {
        void orchestrator.requestShutdown({ reason: signal });
      } else {
        app.quit();
      }
    };
    process.once('SIGINT', () => handleOsSignal('SIGINT'));
    process.once('SIGTERM', () => handleOsSignal('SIGTERM'));

    if (typeof powerMonitor?.on === 'function') {
      powerMonitor.on('resume', () => {
        logDesktopEvent('power_resume', 'System resumed from sleep — triggering feed gap-heal', 'INFO');
        void supervisor?.handleConnectionResume('power_resume').catch(() => {});
      });
      powerMonitor.on('unlock-screen', () => {
        void supervisor?.handleConnectionResume('unlock_screen').catch(() => {});
      });
    }

    // Native keyboard shortcuts & crash recovery (Alt+F4 to force close, F5/Ctrl+R to reload, F12 for DevTools)
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if ((input.alt && input.key.toLowerCase() === 'f4') || (input.control && input.key.toLowerCase() === 'w')) {
        event.preventDefault();
        mainWindow?.close();
      }
      if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) {
        event.preventDefault();
        mainWindow?.reload();
      }
      if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
        event.preventDefault();
        if (isDev) {
          mainWindow?.webContents.toggleDevTools();
        }
      }
    });

    mainWindow.on('unresponsive', () => {
      logDesktopEvent('window_unresponsive', 'Main window became unresponsive', 'WARN');
      healthWatchdog?.recordWindowUnresponsive();
    });

    mainWindow.on('responsive', () => {
      healthWatchdog?.recordWindowResponsive();
    });

    mainWindow.on('close', (event) => {
      if (orchestrator?.isWindowCloseAllowed()) {
        return;
      }
      const win = mainWindow;
      if (!win || win.isDestroyed()) {
        return;
      }
      event.preventDefault();
      void orchestrator?.requestShutdown({ reason: 'WINDOW_CLOSE' });
    });

    const crashStatePath = path.join(userDataPath, 'renderer-crash-state.json');
    const CRASH_WINDOW_MS = 180_000; // 3-minute sliding window catches 10-15s OOM freeze-crash cycles
    const readCrashTimestamps = (): number[] => {
      try {
        if (!fs.existsSync(crashStatePath)) return [];
        const raw = JSON.parse(fs.readFileSync(crashStatePath, 'utf-8')) as { timestamps?: unknown };
        if (!Array.isArray(raw?.timestamps)) return [];
        const now = Date.now();
        return raw.timestamps.filter(
          (ts): ts is number => typeof ts === 'number' && Number.isFinite(ts) && now - ts < CRASH_WINDOW_MS,
        );
      } catch {
        return [];
      }
    };
    const writeCrashTimestamps = (timestamps: number[]): void => {
      try {
        if (timestamps.length === 0) {
          if (fs.existsSync(crashStatePath)) fs.unlinkSync(crashStatePath);
        } else {
          fs.writeFileSync(crashStatePath, JSON.stringify({ timestamps }), 'utf-8');
        }
      } catch {
        // Non-fatal
      }
    };

    let activeSafeMode = false;
    const loadRendererWindow = async (safeMode: boolean): Promise<void> => {
      activeSafeMode = safeMode;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const searchStr = safeMode ? 'safeMode=1' : '';
      if (isDev) {
        const targetUrl = searchStr ? `http://127.0.0.1:5173/?${searchStr}` : 'http://127.0.0.1:5173';
        await mainWindow.loadURL(targetUrl);
      } else {
        const indexHtml = path.join(projectRoot, 'dist', 'index.html');
        if (fs.existsSync(indexHtml)) {
          await mainWindow.loadFile(indexHtml, searchStr ? { search: searchStr } : undefined);
        } else {
          logDesktopEvent('frontend_bundle_missing', `dist/index.html not found at ${indexHtml}`, 'ERROR');
          void dialog.showMessageBox(mainWindow, {
            type: 'error',
            title: 'Insiderview Desktop — Bundle Missing',
            message: 'The application UI bundle (dist/index.html) is missing.',
            detail: 'Please reinstall Insiderview Desktop or rebuild the frontend bundle.',
            buttons: ['Quit App'],
          }).finally(() => {
            isQuitting = true;
            void orchestrator?.requestShutdown({ reason: 'STARTUP_FAILURE', exitCode: 1 });
          });
        }
      }
    };

    let healthyRenderTimer: ReturnType<typeof setTimeout> | null = null;
    let isRecoveryDialogOpen = false;
    let loadFailRetries = 0;
    let loadRetryTimer: ReturnType<typeof setTimeout> | null = null;

    mainWindow.webContents.on('did-finish-load', () => {
      loadFailRetries = 0;
      if (loadRetryTimer) {
        clearTimeout(loadRetryTimer);
        loadRetryTimer = null;
      }
      if (healthyRenderTimer) clearTimeout(healthyRenderTimer);
      healthyRenderTimer = setTimeout(() => {
        healthyRenderTimer = null;
        writeCrashTimestamps([]);
      }, 30_000);
      if (typeof (healthyRenderTimer as { unref?: () => void }).unref === 'function') {
        (healthyRenderTimer as { unref: () => void }).unref();
      }
    });

    mainWindow.once('closed', () => {
      if (healthyRenderTimer) {
        clearTimeout(healthyRenderTimer);
        healthyRenderTimer = null;
      }
      if (loadRetryTimer) {
        clearTimeout(loadRetryTimer);
        loadRetryTimer = null;
      }
    });

    // Prevent an infinite solid #040508 black window if a main-frame load or reload fails
    mainWindow.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3 || orchestrator?.isShuttingDown() || isQuitting) {
          return;
        }
        logDesktopEvent(
          'renderer_load_failed',
          `Main frame load failed (${errorCode} ${errorDescription}) for ${validatedURL}`,
          'ERROR',
          { errorCode, errorDescription, validatedURL, retryAttempt: loadFailRetries },
        );
        if (loadFailRetries < 2 && mainWindow && !mainWindow.isDestroyed()) {
          loadFailRetries += 1;
          const retryDelayMs = loadFailRetries * 700;
          if (loadRetryTimer) clearTimeout(loadRetryTimer);
          loadRetryTimer = setTimeout(() => {
            loadRetryTimer = null;
            if (mainWindow && !mainWindow.isDestroyed() && !isQuitting) {
              void loadRendererWindow(activeSafeMode).catch(() => {});
            }
          }, retryDelayMs);
          return;
        }
        if (mainWindow && !mainWindow.isDestroyed() && !isRecoveryDialogOpen) {
          isRecoveryDialogOpen = true;
          void dialog
            .showMessageBox(mainWindow, {
              type: 'error',
              title: 'Insiderview Desktop — Load Interrupted',
              message: 'The Insiderview workspace could not load cleanly.',
              detail: `${errorDescription} (code ${errorCode}).\n\nClick Retry to reload the terminal cleanly.`,
              buttons: ['Retry', 'Quit App'],
              defaultId: 0,
              cancelId: 1,
            })
            .then(({ response }) => {
              isRecoveryDialogOpen = false;
              loadFailRetries = 0;
              if (response === 0 && mainWindow && !mainWindow.isDestroyed() && !isQuitting) {
                void loadRendererWindow(activeSafeMode).catch(() => {});
              } else {
                isQuitting = true;
                void orchestrator?.requestShutdown({ reason: 'RENDERER_CRASH' });
              }
            })
            .catch(() => {
              isRecoveryDialogOpen = false;
            });
        }
      },
    );

    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      if (healthyRenderTimer) {
        clearTimeout(healthyRenderTimer);
        healthyRenderTimer = null;
      }
      logDesktopEvent('renderer_crash', `Renderer process gone: ${details.reason}`, 'ERROR', {
        reason: details.reason,
        exitCode: details.exitCode,
      });
      void supervisor?.releaseAllRendererLeases().catch(() => {});
      if (orchestrator?.isShuttingDown() || isQuitting) {
        return;
      }
      const now = Date.now();
      const recentCrashes = readCrashTimestamps();
      recentCrashes.push(now);
      writeCrashTimestamps(recentCrashes);

      if (recentCrashes.length >= 2) {
        logDesktopEvent(
          'renderer_reload_suppressed',
          `Detected repeated renderer crash loop (${recentCrashes.length} crashes in 3m; reason=${details.reason}) — showing recovery prompt`,
          'ERROR',
        );
        if (mainWindow && !mainWindow.isDestroyed() && !isQuitting && !isRecoveryDialogOpen) {
          isRecoveryDialogOpen = true;
          void dialog
            .showMessageBox(mainWindow, {
              type: 'error',
              title: 'Insiderview Desktop — Safe Mode Recovery',
              message: 'The chart workspace froze or ran out of memory repeatedly.',
              detail: `Crash reason: ${details.reason} (code ${details.exitCode}).\n\nStarting in Safe Mode resets the active chart back to Candlestick (1h) without deleting your account, watchlists, or saved drawings.`,
              buttons: ['Restart in Safe Mode (Recommended)', 'Quit App'],
              defaultId: 0,
              cancelId: 1,
            })
            .then(({ response }) => {
              isRecoveryDialogOpen = false;
              writeCrashTimestamps([]);
              if (response === 0 && mainWindow && !mainWindow.isDestroyed() && !isQuitting) {
                void loadRendererWindow(true).catch(() => {});
              } else {
                isQuitting = true;
                void orchestrator?.requestShutdown({ reason: 'RENDERER_CRASH' });
              }
            })
            .catch(() => {
              isRecoveryDialogOpen = false;
              writeCrashTimestamps([]);
            });
        }
        return;
      }

      if (mainWindow && !mainWindow.isDestroyed() && !isQuitting) {
        logDesktopEvent(
          'renderer_auto_reload',
          'Reloading main window in Safe Mode after renderer crash',
          'WARN',
        );
        setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed() && !isQuitting) {
            void loadRendererWindow(true).catch(() => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.reload();
              }
            });
          }
        }, 400);
      }
    });

    // Start the zero-server TypeScript StorageEngine & MarketFeedManager in parallel with loading UI
    const backendStartPromise = supervisor.start().catch((err) => {
      logDesktopEvent('backend_start_error', `Supervisor failed during startup: ${String(err)}`, 'ERROR');
      return supervisor?.getStatus();
    });

    if (isDev) {
      mainWindow.webContents.on('console-message', (details) => {
        const msg = details.message ?? '';
        const lvl = details.level ?? 'info';
        if (msg.includes('[vite]') || lvl === 'warning' || lvl === 'error') {
          process.stdout.write(`[renderer] ${msg}\n`);
        }
      });

      process.on('message', (msg) => {
        if (msg === 'INSIDERVIEW_DEV_QUIT') {
          if (orchestrator) {
            void orchestrator.requestShutdown({ reason: 'DEV_QUIT' });
          } else {
            app.quit();
          }
        }
      });
    }

    const priorRecentCrashes = readCrashTimestamps();
    if (priorRecentCrashes.length > 0) {
      logDesktopEvent(
        'startup_safe_mode_engaged',
        `Detected ${priorRecentCrashes.length} recent renderer crash(es) before launch — starting in Safe Mode`,
        'WARN',
      );
    }
    await loadRendererWindow(priorRecentCrashes.length > 0);

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }

    const coldStartDeepLink = process.argv.find((arg) => arg.toLowerCase().startsWith('insiderview://'));
    if (coldStartDeepLink) {
      dispatchBrokerDeepLink(coldStartDeepLink);
    }

    const finalBackendStatus = await backendStartPromise;
    if (finalBackendStatus) {
      broadcastToAppWindows('system:status-changed', finalBackendStatus);
    }
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    void healthWatchdog?.stop().catch(() => {});
    if (orchestrator?.isAppQuitAllowed()) {
      return;
    }
    event.preventDefault();
    void orchestrator?.requestShutdown({ reason: 'APP_QUIT' });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      void orchestrator?.requestShutdown({ reason: 'WINDOW_CLOSE' });
    }
  });
}
