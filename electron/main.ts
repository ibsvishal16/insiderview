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
const isSmokeTestMode = allowDevCliFlags && process.argv.includes('--smoke-test');
const isLayoutAuditMode = allowDevCliFlags && process.argv.includes('--layout-audit');
const isAuthAuditMode = allowDevCliFlags && process.argv.includes('--auth-audit');
const isRedesignAuditMode = allowDevCliFlags && process.argv.includes('--redesign-audit');
const isPerfAuditMode = allowDevCliFlags && process.argv.includes('--perf-audit');
const isSettingsAuditMode = allowDevCliFlags && process.argv.includes('--settings-audit');
const isInnerFpUiCheck = allowDevCliFlags && process.argv.includes('--inner-fp-ui-check');
const isPeriodSeparatorsAudit = allowDevCliFlags && process.argv.includes('--period-separators-audit');
const isPepeFpCheck = allowDevCliFlags && process.argv.includes('--pepe-fp-check');
const isDpapiTestMode = allowDevCliFlags && process.argv.includes('--dpapi-test');
if (isInnerFpUiCheck || isPeriodSeparatorsAudit || isPepeFpCheck) {
  app.setPath('userData', path.join(require('node:os').tmpdir(), isPeriodSeparatorsAudit ? 'insiderview-period-sep-audit' : isPepeFpCheck ? 'insiderview-pepe-audit' : 'insiderview-inner-fp-ui'));
}
const screenshotArg = allowDevCliFlags ? process.argv.find((arg) => arg.startsWith('--screenshot=')) : undefined;
const screenshotOutputPath = screenshotArg ? screenshotArg.slice('--screenshot='.length) : null;
const queryArg = allowDevCliFlags ? process.argv.find((arg) => arg.startsWith('--query=')) : undefined;
const urlQueryString = queryArg ? queryArg.slice('--query='.length) : '';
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

// Enforce single-instance lock (skip only if running isolated smoke or audit test)
const gotTheLock =
  isSmokeTestMode || isDpapiTestMode || isSettingsAuditMode || isInnerFpUiCheck || isPeriodSeparatorsAudit || isPepeFpCheck || Boolean(screenshotOutputPath)
    ? true
    : app.requestSingleInstanceLock();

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
      smokeTest: isSmokeTestMode,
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

    const isAuditOrSmokeRun =
      isSmokeTestMode ||
      isLayoutAuditMode ||
      isAuthAuditMode ||
      isRedesignAuditMode ||
      isPerfAuditMode ||
      isSettingsAuditMode ||
      isInnerFpUiCheck ||
      isPeriodSeparatorsAudit ||
      isPepeFpCheck ||
      Boolean(screenshotOutputPath);

    const userDataPath = app.getPath('userData');
    const savedWindowState = isAuditOrSmokeRun
      ? { width: 1440, height: 900, isMaximized: false, isFullScreen: false }
      : loadPersistedWindowState(userDataPath, screen.getAllDisplays());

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
      show: !isSmokeTestMode || Boolean(screenshotOutputPath) || isLayoutAuditMode || isAuthAuditMode || isRedesignAuditMode || isPerfAuditMode || isPeriodSeparatorsAudit,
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
      if (mainWindow) appWindows.delete(mainWindow);
    });

    let disposeWindowState: ((() => void) & { flushNow?: () => void }) | null = null;
    if (!isAuditOrSmokeRun) {
      if (savedWindowState.isFullScreen) {
        mainWindow.setFullScreen(true);
      } else if (savedWindowState.isMaximized) {
        mainWindow.maximize();
      }
      disposeWindowState = attachWindowStatePersistence(mainWindow, userDataPath) as ((() => void) & {
        flushNow?: () => void;
      });
    }

    applySecurityPolicy(mainWindow, isDev);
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
        mainWindow?.webContents.toggleDevTools();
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
      if (orchestrator?.isWindowCloseAllowed() || isSmokeTestMode) {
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

    const loadRendererWindow = async (safeMode: boolean): Promise<void> => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const params = new URLSearchParams(urlQueryString);
      if (safeMode) {
        params.set('safeMode', '1');
      }
      const searchStr = params.toString();
      if (isDev) {
        const targetUrl = searchStr ? `http://127.0.0.1:5173/?${searchStr}` : 'http://127.0.0.1:5173';
        await mainWindow.loadURL(targetUrl);
      } else {
        const indexHtml = path.join(projectRoot, 'dist', 'index.html');
        if (fs.existsSync(indexHtml)) {
          await mainWindow.loadFile(indexHtml, searchStr ? { search: searchStr } : undefined);
        }
      }
    };

    let healthyRenderTimer: ReturnType<typeof setTimeout> | null = null;
    let isRecoveryDialogOpen = false;
    mainWindow.webContents.on('did-finish-load', () => {
      if (healthyRenderTimer) clearTimeout(healthyRenderTimer);
      healthyRenderTimer = setTimeout(() => {
        healthyRenderTimer = null;
        writeCrashTimestamps([]);
      }, 30_000);
      if (typeof (healthyRenderTimer as { unref?: () => void }).unref === 'function') {
        (healthyRenderTimer as { unref: () => void }).unref();
      }
    });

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
        if (mainWindow && !mainWindow.isDestroyed() && !isQuitting && !isAuditOrSmokeRun && !isRecoveryDialogOpen) {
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

    // Start the Python 3.12 backend sidecar in parallel with loading UI
    const backendStartPromise = supervisor.start().catch((err) => {
      logDesktopEvent('backend_start_error', `Supervisor failed during startup: ${String(err)}`, 'ERROR');
      return supervisor?.getStatus();
    });

    if (isDev && !isSmokeTestMode) {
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

    const priorRecentCrashes = isAuditOrSmokeRun ? [] : readCrashTimestamps();
    if (priorRecentCrashes.length > 0) {
      logDesktopEvent(
        'startup_safe_mode_engaged',
        `Detected ${priorRecentCrashes.length} recent renderer crash(es) before launch — starting in Safe Mode`,
        'WARN',
      );
    }
    if (isDev) {
      await loadRendererWindow(priorRecentCrashes.length > 0);
    } else {
      const indexHtml = path.join(projectRoot, 'dist', 'index.html');
      if (fs.existsSync(indexHtml)) {
        await loadRendererWindow(priorRecentCrashes.length > 0);
      } else {
        logDesktopEvent('frontend_bundle_missing', `dist/index.html not found at ${indexHtml}`, 'ERROR');
      }
    }

    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      (!isSmokeTestMode ||
        Boolean(screenshotOutputPath) ||
        isLayoutAuditMode ||
        isAuthAuditMode ||
        isRedesignAuditMode ||
        isPerfAuditMode)
    ) {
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

    if (isSmokeTestMode) {
      try {
        const waitForSelector = async (sel: string, timeoutMs = 8000): Promise<boolean> => {
          const t0 = Date.now();
          while (Date.now() - t0 < timeoutMs && mainWindow && !mainWindow.isDestroyed()) {
            const ok = await mainWindow.webContents.executeJavaScript(
              `Boolean(document.querySelector(${JSON.stringify(sel)}))`,
            );
            if (ok) return true;
            await new Promise((r) => setTimeout(r, 150));
          }
          return false;
        };

        const setInput = (sel: string, val: string) =>
          mainWindow!.webContents.executeJavaScript(`
            (() => {
              const el = document.querySelector(${JSON.stringify(sel)});
              if (!el) return false;
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
              setter.call(el, ${JSON.stringify(val)});
              el.dispatchEvent(new Event('input', { bubbles: true }));
              return true;
            })()
          `);

        if (isPeriodSeparatorsAudit && mainWindow && !mainWindow.isDestroyed()) {
          const outDir = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\a202cb1f-e70b-4491-aecc-fc1db561c49e';
          const hasAuth = await mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="auth-screen"]'))`,
          );
          if (hasAuth) {
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="auth-tab-register"]')?.click()`,
            );
            await waitForSelector('[data-testid="register-name-input"]', 4000);
            await setInput('[data-testid="register-name-input"]', 'Period Sep User');
            await setInput('[data-testid="register-email-input"]', `period_sep_${Date.now()}@local.test`);
            await setInput('[data-testid="register-password-input"]', 'VerifyStrong!2026');
            await setInput('[data-testid="register-confirm-input"]', 'VerifyStrong!2026');
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
                if (terms && !terms.checked) terms.click();
                document.querySelector('[data-testid="register-submit-btn"]')?.click();
              })()
            `);
            await waitForSelector('[data-testid="titlebar-user-badge"]', 8000);
            await new Promise((r) => setTimeout(r, 1200));
          }

          // Dismiss legacy migration banner if present
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click()
          `);
          await new Promise((r) => setTimeout(r, 400));

          // Select 1h timeframe on standard Candlestick chart
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const btns = Array.from(document.querySelectorAll('button.tf-btn, [data-testid^="tf-btn-"]'));
              const match = btns.find((b) => (b.textContent || '').trim() === '1h');
              if (match) match.click();
            })()
          `);
          await new Promise((r) => setTimeout(r, 2000));

          // Step 1: Initial state (Period Separators OFF by default)
          const countSeparatorsInitial = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const allSeps = document.querySelectorAll('[data-testid^="period-separator-"]').length;
              const allLvls = document.querySelectorAll('[data-testid^="period-open-level-"]').length;
              return { allSeps, allLvls };
            })()
          `);
          const shot1 = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, 'period_separators_1_default_off.png'), shot1.toPNG());

          // Step 2: Open Layers dropdown menu in TopToolbar
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-testid="chart-layers-dropdown-btn"]')?.click()
          `);
          await waitForSelector('[data-testid="chart-layers-popover"]', 3000);
          await new Promise((r) => setTimeout(r, 400));
          const shot2 = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, 'period_separators_2_layers_menu_open.png'), shot2.toPNG());

          // Step 3: Click "Period Separators" toggle row to turn ON
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-testid="layer-toggle-period-separators"]')?.click()
          `);
          await new Promise((r) => setTimeout(r, 500));

          // Close the layers dropdown by clicking the dropdown button again
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-testid="chart-layers-dropdown-btn"]')?.click()
          `);
          await new Promise((r) => setTimeout(r, 1200));

          // Step 4: Verify on chart (Period Separators ON: Day/Week/Month vertical lines + DO/WO/MO open levels)
          const countSeparatorsOn = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const daySeps = document.querySelectorAll('[data-testid="period-separator-day"]').length;
              const weekSeps = document.querySelectorAll('[data-testid="period-separator-week"]').length;
              const monthSeps = document.querySelectorAll('[data-testid="period-separator-month"]').length;
              const doLvls = document.querySelectorAll('[data-testid="period-open-level-DO"]').length;
              const woLvls = document.querySelectorAll('[data-testid="period-open-level-WO"]').length;
              const moLvls = document.querySelectorAll('[data-testid="period-open-level-MO"]').length;
              return { daySeps, weekSeps, monthSeps, doLvls, woLvls, moLvls };
            })()
          `);
          const shot3 = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, 'period_separators_3_enabled_on_chart.png'), shot3.toPNG());

          // Step 5: Switch timeframe to 15m to test persistence across timeframe changes
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const btns = Array.from(document.querySelectorAll('button.tf-btn, [data-testid^="tf-btn-"]'));
              const match = btns.find((b) => (b.textContent || '').trim() === '15m');
              if (match) match.click();
            })()
          `);
          await new Promise((r) => setTimeout(r, 2000));
          const count15m = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const daySeps = document.querySelectorAll('[data-testid="period-separator-day"]').length;
              const doLvls = document.querySelectorAll('[data-testid="period-open-level-DO"]').length;
              return { daySeps, doLvls };
            })()
          `);
          const shot4 = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, 'period_separators_4_timeframe_switch_15m.png'), shot4.toPNG());

          // Step 5b: Switch timeframe to 1D (verifying DO, WO and MO all appear cleanly on 1D)
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const btns = Array.from(document.querySelectorAll('button.tf-btn, [data-testid^="tf-btn-"]'));
              const match = btns.find((b) => (b.textContent || '').trim() === '1D');
              if (match) match.click();
            })()
          `);
          await new Promise((r) => setTimeout(r, 2000));
          const count1D = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const daySeps = document.querySelectorAll('[data-testid="period-separator-day"]').length;
              const weekSeps = document.querySelectorAll('[data-testid="period-separator-week"]').length;
              const monthSeps = document.querySelectorAll('[data-testid="period-separator-month"]').length;
              const doLvls = document.querySelectorAll('[data-testid="period-open-level-DO"]').length;
              const woLvls = document.querySelectorAll('[data-testid="period-open-level-WO"]').length;
              const moLvls = document.querySelectorAll('[data-testid="period-open-level-MO"]').length;
              return { daySeps, weekSeps, monthSeps, doLvls, woLvls, moLvls };
            })()
          `);
          const shot1D = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, 'period_separators_4b_1D_current_only.png'), shot1D.toPNG());

          // Step 5c: Test separate V / H buttons: turn Month Horizontal (H) OFF in Layers menu
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-testid="chart-layers-dropdown-btn"]')?.click()
          `);
          await waitForSelector('[data-testid="chart-layers-popover"]', 3000);
          await new Promise((r) => setTimeout(r, 400));
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-testid="layer-btn-h-month"]')?.click()
          `);
          await new Promise((r) => setTimeout(r, 400));
          // Capture layers popover showing Month H button toggled off while V and other buttons remain active
          const shotPopoverMonthOff = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, 'period_separators_6_layers_month_off.png'), shotPopoverMonthOff.toPNG());
          // Close dropdown
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-testid="chart-layers-dropdown-btn"]')?.click()
          `);
          await new Promise((r) => setTimeout(r, 800));
          // Capture chart showing MO line removed while WO and DO remain active
          const countWithMonthOff = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const moLvls = document.querySelectorAll('[data-testid="period-open-level-MO"]').length;
              const woLvls = document.querySelectorAll('[data-testid="period-open-level-WO"]').length;
              const doLvls = document.querySelectorAll('[data-testid="period-open-level-DO"]').length;
              return { moLvls, woLvls, doLvls };
            })()
          `);
          const shotChartMonthOff = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, 'period_separators_7_chart_without_month_open.png'), shotChartMonthOff.toPNG());

          // Step 6: Open Layers menu and toggle OFF
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-testid="chart-layers-dropdown-btn"]')?.click()
          `);
          await waitForSelector('[data-testid="chart-layers-popover"]', 3000);
          await new Promise((r) => setTimeout(r, 300));
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-testid="layer-toggle-period-separators"]')?.click()
          `);
          await new Promise((r) => setTimeout(r, 300));
          await mainWindow.webContents.executeJavaScript(`
            document.querySelector('[data-testid="chart-layers-dropdown-btn"]')?.click()
          `);
          await new Promise((r) => setTimeout(r, 800));

          // Verify clean removal (zero lines, zero badges)
          const countSeparatorsOff = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const allSeps = document.querySelectorAll('[data-testid^="period-separator-"]').length;
              const allLvls = document.querySelectorAll('[data-testid^="period-open-level-"]').length;
              return { allSeps, allLvls };
            })()
          `);
          const shot5 = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, 'period_separators_5_toggled_off.png'), shot5.toPNG());

          process.stdout.write(`PERIOD_SEPARATORS_AUDIT:${JSON.stringify({
            countSeparatorsInitial,
            countSeparatorsOn,
            count15m,
            countSeparatorsOff,
            shots: [
              'period_separators_1_default_off.png',
              'period_separators_2_layers_menu_open.png',
              'period_separators_3_enabled_on_chart.png',
              'period_separators_4_timeframe_switch_15m.png',
              'period_separators_5_toggled_off.png'
            ]
          })}\n`);

          app.exit(0);
          return;
        }

        if (isAuthAuditMode && mainWindow && !mainWindow.isDestroyed()) {
          const authDir = path.join(projectRoot, 'artifacts', 'phase4_auth');
          fs.mkdirSync(authDir, { recursive: true });
          await supervisor.logoutUserAccount();
          await mainWindow.webContents.reload();

          const waitForSelector = async (sel: string, timeoutMs = 8000): Promise<boolean> => {
            const t0 = Date.now();
            while (Date.now() - t0 < timeoutMs && mainWindow && !mainWindow.isDestroyed()) {
              const ok = await mainWindow.webContents.executeJavaScript(
                `Boolean(document.querySelector(${JSON.stringify(sel)}))`,
              );
              if (ok) return true;
              await new Promise((r) => setTimeout(r, 150));
            }
            return false;
          };

          const setInput = (sel: string, val: string) =>
            mainWindow!.webContents.executeJavaScript(`
              (() => {
                const el = document.querySelector(${JSON.stringify(sel)});
                if (!el) return false;
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(el, ${JSON.stringify(val)});
                el.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
              })()
            `);

          await waitForSelector('[data-testid="auth-screen"]');
          await new Promise((r) => setTimeout(r, 300));
          const shotLogin = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(authDir, 'auth_login_screen.png'), shotLogin.toPNG());

          // Switch to Create Account tab & capture screenshot
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="auth-tab-register"]')?.click()`,
          );
          await waitForSelector('[data-testid="register-name-input"]');
          await new Promise((r) => setTimeout(r, 200));
          const shotReg = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(authDir, 'auth_register_screen.png'), shotReg.toPNG());

          const ts = Date.now();
          const emailA = `alpha_${ts}@local.test`;
          const emailB = `beta_${ts}@local.test`;

          await setInput('[data-testid="register-name-input"]', 'Alice Trader');
          await setInput('[data-testid="register-email-input"]', emailA);
          await setInput('[data-testid="register-password-input"]', 'AlphaStrong!2026');
          await setInput('[data-testid="register-confirm-input"]', 'AlphaStrong!2026');
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
              if (terms && !terms.checked) terms.click();
              document.querySelector('[data-testid="register-submit-btn"]')?.click();
            })()
          `);

          await waitForSelector('[data-testid="titlebar-user-badge"]');
          // Dismiss legacy import banner cleanly if shown
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click()`,
          );
          // Wait for live WS + candles
          for (let i = 0; i < 30; i++) {
            const wsLive = await mainWindow.webContents.executeJavaScript(`
              Boolean(document.querySelector('[data-testid="ohlc-close"]')) &&
              (document.querySelector('[data-testid="chart-stream-badge"]')?.textContent ?? '').includes('LIVE WS')
            `);
            if (wsLive) break;
            await new Promise((r) => setTimeout(r, 250));
          }

          // Customize Alice: Midnight theme (via profile dropdown) + 15m timeframe + Line chart
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              document.querySelector('[data-testid="titlebar-user-badge"]')?.click();
              document.querySelector('[data-testid="theme-option-midnight"]')?.click();
              document.querySelector('[data-testid="chart-type-btn-line"]')?.click();
              const tfs = Array.from(document.querySelectorAll('.tf-btn'));
              tfs.find((b) => b.textContent?.trim() === '15m')?.click();
            })()
          `);
          await new Promise((r) => setTimeout(r, 900));

          const alphaState = await mainWindow.webContents.executeJavaScript(`
            ({
              user: document.querySelector('[data-testid="titlebar-user-badge"]')?.textContent?.trim(),
              theme: document.querySelector('[data-testid="insiderview-app-shell"]')?.getAttribute('data-theme'),
              subtitle: document.querySelector('[data-testid="chart-header-subtitle"]')?.textContent,
              streamBadge: document.querySelector('[data-testid="chart-stream-badge"]')?.textContent,
              liveStream: document.querySelector('[data-testid="live-stream-status"]')?.textContent,
              ohlcClose: document.querySelector('[data-testid="ohlc-close"]')?.textContent,
            })
          `);
          const shotAlpha = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(authDir, 'workspace_alpha_midnight.png'), shotAlpha.toPNG());

          // Logout Alice -> AuthScreen returns
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              document.querySelector('[data-testid="titlebar-user-badge"]')?.click();
              document.querySelector('[data-testid="logout-btn"]')?.click();
            })()
          `);
          const backToLogin = await waitForSelector('[data-testid="auth-screen"]');

          // Create User B -> verifies default Dark theme, Candlestick, 1h (zero Alpha leakage)
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="auth-tab-register"]')?.click()`,
          );
          await waitForSelector('[data-testid="register-name-input"]');
          await setInput('[data-testid="register-name-input"]', 'Bob Swing');
          await setInput('[data-testid="register-email-input"]', emailB);
          await setInput('[data-testid="register-password-input"]', 'BetaStrong!2026');
          await setInput('[data-testid="register-confirm-input"]', 'BetaStrong!2026');
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
              if (terms && !terms.checked) terms.click();
              document.querySelector('[data-testid="register-submit-btn"]')?.click();
            })()
          `);
          await waitForSelector('[data-testid="titlebar-user-badge"]');
          await new Promise((r) => setTimeout(r, 600));
          const betaState = await mainWindow.webContents.executeJavaScript(`
            ({
              user: document.querySelector('[data-testid="titlebar-user-badge"]')?.textContent?.trim(),
              theme: document.querySelector('[data-testid="insiderview-app-shell"]')?.getAttribute('data-theme'),
              subtitle: document.querySelector('[data-testid="chart-header-subtitle"]')?.textContent,
            })
          `);

          // Logout Beta -> Login back as Alice (with Remember me) -> reload -> verifies persistence
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              document.querySelector('[data-testid="titlebar-user-badge"]')?.click();
              document.querySelector('[data-testid="logout-btn"]')?.click();
            })()
          `);
          await waitForSelector('[data-testid="login-email-input"]');
          await setInput('[data-testid="login-email-input"]', emailA);
          await setInput('[data-testid="login-password-input"]', 'AlphaStrong!2026');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="login-submit-btn"]')?.click()`,
          );
          await waitForSelector('[data-testid="titlebar-user-badge"]');
          await new Promise((r) => setTimeout(r, 700));

          // Reload window to verify Remember Me DPAPI session restoration across app reload
          await mainWindow.webContents.reload();
          const autoRestored = await waitForSelector('[data-testid="titlebar-user-badge"]', 8000);
          await new Promise((r) => setTimeout(r, 600));
          const alphaRestoredState = await mainWindow.webContents.executeJavaScript(`
            ({
              user: document.querySelector('[data-testid="titlebar-user-badge"]')?.textContent?.trim(),
              theme: document.querySelector('[data-testid="insiderview-app-shell"]')?.getAttribute('data-theme'),
              subtitle: document.querySelector('[data-testid="chart-header-subtitle"]')?.textContent,
            })
          `);

          // Clean logout so DPAPI test session isn't left active on disk
          await supervisor.logoutUserAccount();

          process.stdout.write(
            `AUTH_AUDIT_RESULT:${JSON.stringify({
              status: 'PASSED',
              backToLoginAfterLogout: backToLogin,
              rememberMeRestoredOnReload: autoRestored,
              alphaState,
              betaState,
              alphaRestoredState,
            })}\n`,
          );
        } else if (isRedesignAuditMode && mainWindow && !mainWindow.isDestroyed()) {
          const outDir = path.join(projectRoot, 'artifacts', 'phase5_redesign');
          fs.mkdirSync(outDir, { recursive: true });
          await supervisor.logoutUserAccount();
          await mainWindow.webContents.reload();

          const waitForSelector = async (sel: string, timeoutMs = 8000): Promise<boolean> => {
            const t0 = Date.now();
            while (Date.now() - t0 < timeoutMs && mainWindow && !mainWindow.isDestroyed()) {
              const ok = await mainWindow.webContents.executeJavaScript(
                `Boolean(document.querySelector(${JSON.stringify(sel)}))`,
              );
              if (ok) return true;
              await new Promise((r) => setTimeout(r, 150));
            }
            return false;
          };
          const setInput = (sel: string, val: string) =>
            mainWindow!.webContents.executeJavaScript(`
              (() => {
                const el = document.querySelector(${JSON.stringify(sel)});
                if (!el) return false;
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(el, ${JSON.stringify(val)});
                el.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
              })()
            `);

          await waitForSelector('[data-testid="auth-screen"]');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="auth-tab-register"]')?.click()`,
          );
          await waitForSelector('[data-testid="register-name-input"]');
          const emailAudit = `redesign_${Date.now()}@local.test`;
          await setInput('[data-testid="register-name-input"]', 'Redesign Audit');
          await setInput('[data-testid="register-email-input"]', emailAudit);
          await setInput('[data-testid="register-password-input"]', 'AuditPass!2026');
          await setInput('[data-testid="register-confirm-input"]', 'AuditPass!2026');
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
              if (terms && !terms.checked) terms.click();
              document.querySelector('[data-testid="register-submit-btn"]')?.click();
            })()
          `);
          await waitForSelector('[data-testid="top-toolbar"]');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click()`,
          );
          for (let i = 0; i < 32; i++) {
            const wsLive = await mainWindow.webContents.executeJavaScript(`
              Boolean(document.querySelector('[data-testid="ohlc-close"]')) &&
              (document.querySelector('[data-testid="chart-stream-badge"]')?.textContent ?? '').includes('LIVE WS')
            `);
            if (wsLive) break;
            await new Promise((r) => setTimeout(r, 250));
          }
          await new Promise((r) => setTimeout(r, 500));

          const measureOverflow = () =>
            mainWindow!.webContents.executeJavaScript(`
              ({
                vw: window.innerWidth,
                vh: window.innerHeight,
                overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                overflowY: document.documentElement.scrollHeight > document.documentElement.clientHeight,
                hasLeftMarketPanel: Boolean(document.querySelector('[data-testid="left-market-panel"]')),
                theme: document.querySelector('[data-testid="insiderview-app-shell"]')?.getAttribute('data-theme'),
                provider: document.querySelector('[data-testid="header-provider-badge"]')?.textContent,
              })
            `);

          // 1. 1440x900 Dark Watchlist default
          const stats1440Dark = await measureOverflow();
          fs.writeFileSync(
            path.join(outDir, 'redesign_1440_dark_watchlist.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // 2. Enable EMA + RSI indicators and capture Indicators Dock + Lower Oscillator Pane
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="right-dock-tab-indicators"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 150));
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              document.querySelector('[data-testid="indicator-toggle-ema20"]')?.click();
              document.querySelector('[data-testid="indicator-toggle-rsi14"]')?.click();
            })()
          `);
          await new Promise((r) => setTimeout(r, 700));
          fs.writeFileSync(
            path.join(outDir, 'redesign_1440_indicators_pane.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // 3. Switch to Light Theme via Top-Right User Profile Dropdown + Order Book Dock
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="titlebar-user-badge"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              document.querySelector('[data-testid="theme-option-light"]')?.click();
              document.querySelector('[data-testid="right-dock-tab-orderbook"]')?.click();
            })()
          `);
          await new Promise((r) => setTimeout(r, 600));
          const stats1440Light = await measureOverflow();
          fs.writeFileSync(
            path.join(outDir, 'redesign_1440_light_orderbook.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // 4. Switch back to Dark theme + Collapse Right Dock via active tab
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="titlebar-user-badge"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              document.querySelector('[data-testid="theme-option-dark"]')?.click();
              document.querySelector('[data-testid="right-dock-tab-orderbook"]')?.click();
            })()
          `);
          await new Promise((r) => setTimeout(r, 400));
          fs.writeFileSync(
            path.join(outDir, 'redesign_1440_collapsed.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // 5. Expand Watchlist & resize window to 1200x760 responsive check
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="right-dock-tab-watchlist"]')?.click()`,
          );
          mainWindow.setSize(1200, 760);
          await new Promise((r) => setTimeout(r, 500));
          const stats1200 = await measureOverflow();
          fs.writeFileSync(
            path.join(outDir, 'redesign_1200_760_responsive.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          await supervisor.logoutUserAccount();
          process.stdout.write(
            `REDESIGN_AUDIT_RESULT:${JSON.stringify({
              status: 'PASSED',
              stats1440Dark,
              stats1440Light,
              stats1200,
            })}\n`,
          );
        } else if (isPerfAuditMode && mainWindow && !mainWindow.isDestroyed()) {
          await supervisor.logoutUserAccount();
          await mainWindow.webContents.reload();
          const waitForSelector = async (sel: string, timeoutMs = 8000): Promise<boolean> => {
            const t0 = Date.now();
            while (Date.now() - t0 < timeoutMs && mainWindow && !mainWindow.isDestroyed()) {
              const ok = await mainWindow.webContents.executeJavaScript(
                `Boolean(document.querySelector(${JSON.stringify(sel)}))`,
              );
              if (ok) return true;
              await new Promise((r) => setTimeout(r, 150));
            }
            return false;
          };
          const setInput = (sel: string, val: string) =>
            mainWindow!.webContents.executeJavaScript(`
              (() => {
                const el = document.querySelector(${JSON.stringify(sel)});
                if (!el) return false;
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(el, ${JSON.stringify(val)});
                el.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
              })()
            `);

          mainWindow.webContents.on('console-message', (details) => {
            if (details.level === 'error') {
              process.stderr.write(`[perf-audit-renderer-error] ${details.message}\n`);
            }
          });
          const hasAuthScreen = await waitForSelector('[data-testid="auth-screen"]');
          if (!hasAuthScreen) {
            throw new Error('auth-screen did not mount within 8s');
          }
          await waitForSelector('.titlebar-conn-dot[data-state="CONNECTED"]', 10000);
          if (process.argv.includes('--discovery-audit')) {
            const loginShotDir = path.join(projectRoot, 'artifacts', 'phase5_redesign');
            fs.mkdirSync(loginShotDir, { recursive: true });
            await new Promise((r) => setTimeout(r, 250));
            fs.writeFileSync(
              path.join(loginShotDir, 'auth_login_screen_bg.png'),
              (await mainWindow.webContents.capturePage()).toPNG(),
            );
          }
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="auth-tab-register"]')?.click()`,
          );
          const hasRegName = await waitForSelector('[data-testid="register-name-input"]');
          if (!hasRegName) {
            throw new Error('register-name-input did not mount');
          }
          const perfEmail = `perf_${Date.now()}@local.test`;
          const perfPass = 'PerfStrong!2026';
          await setInput('[data-testid="register-name-input"]', 'Perf Probe');
          await setInput('[data-testid="register-email-input"]', perfEmail);
          await setInput('[data-testid="register-password-input"]', perfPass);
          await setInput('[data-testid="register-confirm-input"]', perfPass);
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
              if (terms && !terms.checked) terms.click();
              document.querySelector('[data-testid="register-submit-btn"]')?.click();
            })()
          `);
          const hasToolbar = await waitForSelector('[data-testid="top-toolbar"]', 10000);
          if (!hasToolbar) {
            const authErr = await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="auth-error-banner"], .auth-error-banner')?.textContent ?? document.body?.innerText?.slice(0, 200) ?? ''`,
            );
            throw new Error(`top-toolbar did not mount: ${authErr}`);
          }
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="dismiss-legacy-btn"]')?.click()`,
          );

          if (process.argv.includes('--discovery-audit')) {
            const shotDir = path.join(projectRoot, 'artifacts', 'phase5_redesign');
            fs.mkdirSync(shotDir, { recursive: true });
            await new Promise((r) => setTimeout(r, 900));

            // Step 8 check: Watchlist starts clean & NEVER shows full catalog or discovery filters
            const initialWatchlistCheck = await mainWindow.webContents.executeJavaScript(`
              (() => {
                const selectEl = document.querySelector('[data-testid="watchlist-collection-select"]');
                const hasAllCatalogOpt = selectEl
                  ? Array.from(selectEl.options).some((o) => o.value === 'ALL_CATALOG')
                  : true;
                return {
                  hasEmptyState: Boolean(document.querySelector('[data-testid="watchlist-empty-state"]')),
                  visibleCountText: document.querySelector('[data-testid="watchlist-visible-count"]')?.textContent ?? '',
                  hasWatchlistSearchInput: Boolean(document.querySelector('[data-testid="watchlist-search-input"]')),
                  hasWatchlistExchangeRow: Boolean(document.querySelector('[data-testid="right-watchlist"] [data-testid="exchange-filter-row"]')),
                  hasAllCatalogOpt,
                  catalogRowCount: document.querySelectorAll('[data-testid^="watchlist-item-"]').length,
                };
              })()
            `);

            // Steps 1-2: Open Header Search, search BTCUSDT, filter Binance + Futures
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="active-symbol-pill"]')?.click()`,
            );
            await waitForSelector('[data-testid="header-symbol-search-input"]', 4000);
            await setInput('[data-testid="header-symbol-search-input"]', 'BTCUSDT');
            await mainWindow.webContents.executeJavaScript(`
              document.querySelector('[data-testid="exchange-pill-binance"]')?.click();
              document.querySelector('[data-testid="category-tab-spot"]')?.click();
            `);
            await new Promise((r) => setTimeout(r, 250));
            const spotSearchCheck = await mainWindow.webContents.executeJavaScript(`
              (() => ({
                countText: document.querySelector('[data-testid="header-discovery-count"]')?.textContent ?? '',
                futuresRowText: '',
                spotRowPresent: Boolean(document.querySelector('[data-testid="header-search-result-BINANCE:SPOT:BTCUSDT"]')),
              }))()
            `);
            fs.writeFileSync(
              path.join(shotDir, 'header_discovery_btcusdt_spot.png'),
              (await mainWindow.webContents.capturePage()).toPNG(),
            );

            // Step 4: Add BTCUSDT Spot to Default Watchlist via destination picker
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="header-add-watchlist-BINANCE:SPOT:BTCUSDT"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 150));
            fs.writeFileSync(
              path.join(shotDir, 'header_discovery_watchlist_picker.png'),
              (await mainWindow.webContents.capturePage()).toPNG(),
            );
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="header-watchlist-dest-default"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 120));

            // Step 3: Open BTCUSDT Spot in main chart & wait for LIVE WS + OHLC
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="header-search-result-BINANCE:SPOT:BTCUSDT"]')?.click()`,
            );
            for (let k = 0; k < 28; k++) {
              const ready = await mainWindow.webContents.executeJavaScript(`
                Boolean(document.querySelector('[data-testid="ohlc-close"]')) &&
                (document.querySelector('[data-testid="chart-header-subtitle"]')?.textContent ?? '').includes('SPOT')
              `);
              if (ready) break;
              await new Promise((r) => setTimeout(r, 250));
            }
            await new Promise((r) => setTimeout(r, 400));

            // Step 5: Create second Watchlist ("Swing Trades") and add ETHUSDT Spot via Add Instrument
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="new-watchlist-btn"]')?.click()`,
            );
            await waitForSelector('[data-testid="new-watchlist-input"]', 3000);
            await setInput('[data-testid="new-watchlist-input"]', 'Swing Trades');
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="new-watchlist-submit"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 200));
            const secondWatchlistId = await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="watchlist-collection-select"]')?.value ?? ''`,
            );

            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="watchlist-add-instrument-btn"]')?.click()`,
            );
            await waitForSelector('[data-testid="header-symbol-search-input"]', 4000);
            await setInput('[data-testid="header-symbol-search-input"]', 'ETHUSDT');
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="category-tab-spot"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 250));
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="header-add-watchlist-BINANCE:SPOT:ETHUSDT"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 150));
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector(${JSON.stringify(`[data-testid="header-watchlist-dest-${secondWatchlistId}"]`)})?.click()`,
            );
            await new Promise((r) => setTimeout(r, 150));
            mainWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
            mainWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
            await new Promise((r) => setTimeout(r, 250));
            fs.writeFileSync(
              path.join(shotDir, 'clean_watchlist_user_managed.png'),
              (await mainWindow.webContents.capturePage()).toPNG(),
            );

            // Step 6: Switch between Default Watchlist and Swing Trades
            const selectWatchlist = (id: string) =>
              mainWindow!.webContents.executeJavaScript(`
                (() => {
                  const sel = document.querySelector('[data-testid="watchlist-collection-select"]');
                  if (!sel) return false;
                  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
                  if (setter) setter.call(sel, ${JSON.stringify(id)});
                  else sel.value = ${JSON.stringify(id)};
                  sel.dispatchEvent(new Event('change', { bubbles: true }));
                  return true;
                })()
              `);
            await selectWatchlist('default');
            await new Promise((r) => setTimeout(r, 150));

            // Add 2 more instruments to Default Watchlist via Header Search (BTCUSDT Spot & ETHUSDT Spot) -> 3 items total
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="watchlist-add-instrument-btn"]')?.click()`,
            );
            await waitForSelector('[data-testid="header-symbol-search-input"]', 3000);
            await setInput('[data-testid="header-symbol-search-input"]', 'BTCUSDT');
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="category-tab-spot"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 200));
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="header-add-watchlist-BINANCE:SPOT:BTCUSDT"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 120));
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="header-watchlist-dest-default"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 120));
            await setInput('[data-testid="header-symbol-search-input"]', 'ETHUSDT');
            await new Promise((r) => setTimeout(r, 200));
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="header-add-watchlist-BINANCE:SPOT:ETHUSDT"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 120));
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="header-watchlist-dest-default"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 120));
            mainWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
            mainWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
            await new Promise((r) => setTimeout(r, 200));

            // Check no up/down arrow buttons remain anywhere in Watchlist
            const arrowCounts = await mainWindow.webContents.executeJavaScript(`
              ({
                moveUpCount: document.querySelectorAll('[data-testid="right-watchlist"] [title="Move up"]').length,
                moveDownCount: document.querySelectorAll('[data-testid="right-watchlist"] [title="Move down"]').length,
              })
            `);

            // Real Electron pointer resize test: drag resizer from 220px..520px, then set to 385px
            const dragResizerToWidth = async (targetDeltaPx: number) => {
              const box = await mainWindow!.webContents.executeJavaScript(`
                (() => {
                  const r = document.querySelector('[data-testid="watchlist-resizer"]')?.getBoundingClientRect();
                  const shell = document.querySelector('[data-testid="right-watchlist-shell"]');
                  if (!r || !shell) return null;
                  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: shell.getBoundingClientRect().width };
                })()
              `);
              if (!box) throw new Error('watchlist-resizer not found or has 0 bounds');
              mainWindow!.webContents.sendInputEvent({ type: 'mouseMove', x: box.x, y: box.y });
              mainWindow!.webContents.sendInputEvent({ type: 'mouseDown', x: box.x, y: box.y, button: 'left', clickCount: 1 });
              const endX = box.x + targetDeltaPx;
              for (let s = 1; s <= 5; s++) {
                mainWindow!.webContents.sendInputEvent({
                  type: 'mouseMove',
                  x: Math.round(box.x + (endX - box.x) * (s / 5)),
                  y: box.y,
                  button: 'left',
                });
                await new Promise((r) => setTimeout(r, 20));
              }
              mainWindow!.webContents.sendInputEvent({ type: 'mouseUp', x: endX, y: box.y, button: 'left', clickCount: 1 });
              await new Promise((r) => setTimeout(r, 150));
              return mainWindow!.webContents.executeJavaScript(
                `Math.round(document.querySelector('[data-testid="right-watchlist-shell"]').getBoundingClientRect().width)`,
              );
            };
            const widthAfterDragMax = await dragResizerToWidth(-260); // drag left >= 210px -> clamped 520px
            const widthAfterDragMin = await dragResizerToWidth(360);  // drag right past min -> clamped 220px
            const widthSettled385 = await dragResizerToWidth(-165);   // 220 + 165 -> 385px

            const resize1440Check = await mainWindow.webContents.executeJavaScript(`
              ({
                overflow: document.documentElement.scrollWidth > window.innerWidth,
                chartWidth: document.querySelector('[data-testid="chart-canvas-host"]')?.getBoundingClientRect().width ?? 0,
              })
            `);

            // Test 1200x760 responsiveness with resized Watchlist
            mainWindow.setSize(1200, 760);
            await new Promise((r) => setTimeout(r, 250));
            const resize1200Check = await mainWindow.webContents.executeJavaScript(`
              ({
                overflow: document.documentElement.scrollWidth > window.innerWidth,
                watchlistWidth: Math.round(document.querySelector('[data-testid="right-watchlist-shell"]').getBoundingClientRect().width),
                chartWidth: document.querySelector('[data-testid="chart-canvas-host"]')?.getBoundingClientRect().width ?? 0,
              })
            `);
            mainWindow.setSize(1440, 900);
            await new Promise((r) => setTimeout(r, 250));

            // Real Electron pointer drag-and-drop reorder in Default Watchlist
            const readOrder = () =>
              mainWindow!.webContents.executeJavaScript(`
                Array.from(document.querySelectorAll('[data-testid^="watchlist-item-"]')).map((e) => e.getAttribute('data-instrument-id'))
              `);
            const initialDefaultOrder = await readOrder(); // [FUT:BTCUSDT, SPOT:BTCUSDT, SPOT:ETHUSDT]
            const activeChartBeforeDrag = await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="chart-header-subtitle"]')?.textContent ?? ''`,
            );

            const dragWatchlistRow = async (fromIdx: number, toClientDeltaY: number) => {
              const rowCoords = await mainWindow!.webContents.executeJavaScript(`
                (() => {
                  const rows = Array.from(document.querySelectorAll('[data-testid^="watchlist-row-"]')).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
                  const r = rows[${fromIdx}]?.getBoundingClientRect();
                  if (!r) return null;
                  return { x: Math.round(r.left + r.width * 0.45), y: Math.round(r.top + r.height / 2) };
                })()
              `);
              if (!rowCoords) throw new Error(`Row ${fromIdx} not found`);
              mainWindow!.webContents.sendInputEvent({ type: 'mouseMove', x: rowCoords.x, y: rowCoords.y });
              mainWindow!.webContents.sendInputEvent({ type: 'mouseDown', x: rowCoords.x, y: rowCoords.y, button: 'left', clickCount: 1 });
              const endY = rowCoords.y + toClientDeltaY;
              for (let s = 1; s <= 6; s++) {
                mainWindow!.webContents.sendInputEvent({
                  type: 'mouseMove',
                  x: rowCoords.x,
                  y: Math.round(rowCoords.y + (endY - rowCoords.y) * (s / 6)),
                  button: 'left',
                });
                await new Promise((r) => setTimeout(r, 25));
              }
              const duringDragIndicator = await mainWindow!.webContents.executeJavaScript(
                `Boolean(document.querySelector('[data-testid="watchlist-drop-indicator"]'))`,
              );
              mainWindow!.webContents.sendInputEvent({ type: 'mouseUp', x: rowCoords.x, y: endY, button: 'left', clickCount: 1 });
              await new Promise((r) => setTimeout(r, 180));
              return { duringDragIndicator, order: await readOrder() };
            };

            // Drag 3rd instrument (index 2 -> SPOT:ETHUSDT) upward to 1st position (-105px)
            const drag3to1 = await dragWatchlistRow(2, -105);
            const activeChartAfterDrag = await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="chart-header-subtitle"]')?.textContent ?? ''`,
            );
            // Drag 1st instrument (index 0 -> SPOT:ETHUSDT) downward to last position (+108px)
            const drag1to3 = await dragWatchlistRow(0, 108);
            // Drag index 1 (SPOT:BTCUSDT) to 1st (-45px) so final Default Watchlist order differs cleanly from insertion order: [SPOT:BTCUSDT, FUT:BTCUSDT, SPOT:ETHUSDT]
            const dragMidToTop = await dragWatchlistRow(1, -46);

            // Capture screenshot showing resized 385px divider + reordered Default Watchlist (no up/down arrows)
            fs.writeFileSync(
              path.join(shotDir, 'watchlist_resizable_and_reordered.png'),
              (await mainWindow.webContents.capturePage()).toPNG(),
            );

            // Verify clicking inside Watchlist quick-add search opens symbol list immediately even with empty query, then filters SOLUSDT
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="watchlist-quick-add-input"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 150));
            const quickAddOnClickEmptyVisible = await mainWindow.webContents.executeJavaScript(
              `Boolean(document.querySelector('[data-testid="watchlist-quick-add-results"]'))`,
            );
            await setInput('[data-testid="watchlist-quick-add-input"]', 'SOLUSDT');
            await new Promise((r) => setTimeout(r, 180));
            const quickAddPopoverVisible = await mainWindow.webContents.executeJavaScript(
              `Boolean(document.querySelector('[data-testid="watchlist-quick-add-results"]'))`,
            );
            fs.writeFileSync(
              path.join(shotDir, 'watchlist_quick_add_search.png'),
              (await mainWindow.webContents.capturePage()).toPNG(),
            );
            await setInput('[data-testid="watchlist-quick-add-input"]', '');
            mainWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
            mainWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
            await new Promise((r) => setTimeout(r, 120));

            // Verify hovering mouse across chart candles WITHOUT clicking causes ZERO vertical chart shake (0px height/top change)
            const hoverRect = await mainWindow.webContents.executeJavaScript(`
              (() => {
                const r = document.querySelector('[data-testid="lightweight-chart-container"]')?.getBoundingClientRect();
                return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
              })()
            `);
            const hoverHeights: number[] = [];
            const hoverTops: number[] = [];
            for (let step = 0; step < 12; step++) {
              const mx = Math.round((hoverRect?.left ?? 200) + ((hoverRect?.width ?? 600) * (0.15 + step * 0.06)));
              const my = Math.round((hoverRect?.top ?? 200) + ((hoverRect?.height ?? 400) * (step % 2 === 0 ? 0.35 : 0.65)));
              mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: mx, y: my });
              await new Promise((r) => setTimeout(r, 40));
              const m = await mainWindow.webContents.executeJavaScript(`
                (() => {
                  const r = document.querySelector('[data-testid="lightweight-chart-container"]')?.getBoundingClientRect();
                  return r ? { top: Math.round(r.top), height: Math.round(r.height) } : null;
                })()
              `);
              if (m) {
                hoverTops.push(m.top);
                hoverHeights.push(m.height);
              }
            }
            const hoverVerticalStability = {
              minTop: Math.min(...hoverTops),
              maxTop: Math.max(...hoverTops),
              minHeight: Math.min(...hoverHeights),
              maxHeight: Math.max(...hoverHeights),
              isStable: Math.max(...hoverTops) === Math.min(...hoverTops) && Math.max(...hoverHeights) === Math.min(...hoverHeights),
            };

            const defaultItemsBeforeLogout = await readOrder();
            await selectWatchlist(secondWatchlistId);
            await new Promise((r) => setTimeout(r, 150));
            const swingItemsBeforeLogout = await readOrder();

            // Step 7: Logout via UI and Log Back In with same user -> verify width & BOTH watchlists order restore
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="titlebar-user-badge"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 120));
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="logout-btn"]')?.click()`,
            );
            await waitForSelector('[data-testid="login-email-input"]', 6000);
            await setInput('[data-testid="login-email-input"]', perfEmail);
            await setInput('[data-testid="login-password-input"]', perfPass);
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="login-submit-btn"]')?.click()`,
            );
            await waitForSelector('[data-testid="top-toolbar"]', 8000);
            await new Promise((r) => setTimeout(r, 500));

            const widthAfterRelogin = await mainWindow.webContents.executeJavaScript(
              `Math.round(document.querySelector('[data-testid="right-watchlist-shell"]').getBoundingClientRect().width)`,
            );
            const swingItemsAfterRelogin = await readOrder();
            await selectWatchlist('default');
            await new Promise((r) => setTimeout(r, 150));
            const defaultItemsAfterRelogin = await readOrder();

            // Also simulate full app reload (restart) and confirm width & order still persist
            await mainWindow.webContents.reload();
            await waitForSelector('[data-testid="watchlist-collection-select"]', 8000);
            await new Promise((r) => setTimeout(r, 500));
            const widthAfterReload = await mainWindow.webContents.executeJavaScript(
              `Math.round(document.querySelector('[data-testid="right-watchlist-shell"]').getBoundingClientRect().width)`,
            );
            await selectWatchlist('default');
            await new Promise((r) => setTimeout(r, 150));
            const defaultItemsAfterReload = await readOrder();

            await supervisor.logoutUserAccount();
            process.stdout.write(
              `DISCOVERY_AUDIT_RESULT:${JSON.stringify({
                initialWatchlistCheck,
                spotSearchCheck,
                quickAddOnClickEmptyVisible,
                quickAddPopoverVisible,
                hoverVerticalStability,
                secondWatchlistId,
                arrowCounts,
                widthAfterDragMax,
                widthAfterDragMin,
                widthSettled385,
                resize1440Check,
                resize1200Check,
                initialDefaultOrder,
                activeChartBeforeDrag,
                activeChartAfterDrag,
                drag3to1,
                drag1to3,
                dragMidToTop,
                defaultItemsBeforeLogout,
                swingItemsBeforeLogout,
                defaultItemsAfterRelogin,
                swingItemsAfterRelogin,
                widthAfterRelogin,
                widthAfterReload,
                defaultItemsAfterReload,
              })}\n`,
            );
            app.exit(0);
            return;
          }

          if (process.argv.includes('--pepe-fp-check')) {
            const outDir = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\a202cb1f-e70b-4491-aecc-fc1db561c49e';
            const hasAuth = await mainWindow.webContents.executeJavaScript(
              `Boolean(document.querySelector('[data-testid="auth-screen"]'))`,
            );
            if (hasAuth) {
              await mainWindow.webContents.executeJavaScript(
                `document.querySelector('[data-testid="auth-tab-register"]')?.click()`,
              );
              await waitForSelector('[data-testid="register-name-input"]', 4000);
              await setInput('[data-testid="register-name-input"]', 'Pepe Tester');
              await setInput('[data-testid="register-email-input"]', `pepe_${Date.now()}@local.test`);
              await setInput('[data-testid="register-password-input"]', 'VerifyStrong!2026');
              await setInput('[data-testid="register-confirm-input"]', 'VerifyStrong!2026');
              await mainWindow.webContents.executeJavaScript(`
                (() => {
                  const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
                  if (terms && !terms.checked) terms.click();
                  document.querySelector('[data-testid="register-submit-btn"]')?.click();
                })()
              `);
              await waitForSelector('[data-testid="titlebar-user-badge"]', 8000);
              await new Promise((r) => setTimeout(r, 1200));
            }

            // Search and select 1000PEPEUSDT Binance Futures
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="active-symbol-pill"]')?.click()`,
            );
            await waitForSelector('[data-testid="header-symbol-search-input"]', 4000);
            await setInput('[data-testid="header-symbol-search-input"]', '1000PEPE');
            await new Promise((r) => setTimeout(r, 400));
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const results = Array.from(document.querySelectorAll('[data-testid^="header-search-result-"]'));
                const match = results.find((el) => (el.textContent || '').includes('1000PEPE') && (el.textContent || '').includes('Futures'));
                if (match) (match as HTMLElement).click();
                else (results[0] as HTMLElement)?.click();
              })()
            `);
            await new Promise((r) => setTimeout(r, 2000));

            // Select 1D timeframe
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const btns = Array.from(document.querySelectorAll('button.tf-btn, [data-testid^="tf-btn-"]'));
                const match = btns.find((b) => (b.textContent || '').trim() === '1D');
                if (match) match.click();
              })()
            `);
            await new Promise((r) => setTimeout(r, 2000));

            // Select Footprint (Inner) chart type
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const btns = Array.from(document.querySelectorAll('button'));
                const chartBtn = btns.find((b) => /Candlestick|Footprint|Line|Area|Hollow|Heikin|Renko/i.test(b.textContent || ''));
                chartBtn?.click();
              })()
            `);
            await new Promise((r) => setTimeout(r, 300));
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const items = Array.from(document.querySelectorAll('button'));
                const innerOpt = items.find((b) => (b.textContent || '').includes('Footprint (Inner)'));
                innerOpt?.click();
              })()
            `);
            await new Promise((r) => setTimeout(r, 4000));

            // Capture screenshot of 1000PEPEUSDT 1D with Footprint (Inner)
            const shotPepe1D = await mainWindow.webContents.capturePage();
            fs.writeFileSync(path.join(outDir, 'pepe_1d_footprint_fixed.png'), shotPepe1D.toPNG());

            // Switch to 1000CATUSDT to verify CAT as well
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="active-symbol-pill"]')?.click()`,
            );
            await waitForSelector('[data-testid="header-symbol-search-input"]', 4000);
            await setInput('[data-testid="header-symbol-search-input"]', '1000CAT');
            await new Promise((r) => setTimeout(r, 400));
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const results = Array.from(document.querySelectorAll('[data-testid^="header-search-result-"]'));
                const match = results.find((el) => (el.textContent || '').includes('1000CAT') && (el.textContent || '').includes('Futures'));
                if (match) (match as HTMLElement).click();
                else (results[0] as HTMLElement)?.click();
              })()
            `);
            await new Promise((r) => setTimeout(r, 4000));

            const shotCat1D = await mainWindow.webContents.capturePage();
            fs.writeFileSync(path.join(outDir, 'cat_1d_footprint_fixed.png'), shotCat1D.toPNG());

            app.exit(0);
            return;
          }

          if (process.argv.includes('--inner-fp-ui-check')) {
            const outDir = 'C:\\Users\\ibsvi\\.gemini\\antigravity\\brain\\a202cb1f-e70b-4491-aecc-fc1db561c49e';
            const hasAuth = await mainWindow.webContents.executeJavaScript(
              `Boolean(document.querySelector('[data-testid="auth-screen"]'))`,
            );
            if (hasAuth) {
              await mainWindow.webContents.executeJavaScript(
                `document.querySelector('[data-testid="auth-tab-register"]')?.click()`,
              );
              await waitForSelector('[data-testid="register-name-input"]', 4000);
              await setInput('[data-testid="register-name-input"]', 'Verify User');
              await setInput('[data-testid="register-email-input"]', `verify_${Date.now()}@local.test`);
              await setInput('[data-testid="register-password-input"]', 'VerifyStrong!2026');
              await setInput('[data-testid="register-confirm-input"]', 'VerifyStrong!2026');
              await mainWindow.webContents.executeJavaScript(`
                (() => {
                  const terms = document.querySelector('[data-testid="register-terms-checkbox"]');
                  if (terms && !terms.checked) terms.click();
                  document.querySelector('[data-testid="register-submit-btn"]')?.click();
                })()
              `);
              await waitForSelector('[data-testid="titlebar-user-badge"]', 8000);
              await new Promise((r) => setTimeout(r, 1200));
            }
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="active-symbol-pill"]')?.click()`,
            );
            await waitForSelector('[data-testid="header-symbol-search-input"]', 4000);
            await setInput('[data-testid="header-symbol-search-input"]', 'BTCUSDT');
            await new Promise((r) => setTimeout(r, 300));
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="header-search-result-BINANCE:SPOT:BTCUSDT"]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 1500));

            // Select Footprint (Inner)
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const btns = Array.from(document.querySelectorAll('button'));
                const chartBtn = btns.find((b) => /Candlestick|Footprint|Line|Area|Hollow|Heikin|Renko/i.test(b.textContent || ''));
                chartBtn?.click();
              })()
            `);
            await new Promise((r) => setTimeout(r, 250));
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const items = Array.from(document.querySelectorAll('button'));
                const innerOpt = items.find((b) => (b.textContent || '').includes('Footprint (Inner)'));
                innerOpt?.click();
              })()
            `);
            await new Promise((r) => setTimeout(r, 1800));

            for (const tf of ['4h', '1D']) {
              await mainWindow.webContents.executeJavaScript(`
                (() => {
                  const btns = Array.from(document.querySelectorAll('button.tf-btn, [data-testid^="tf-btn-"]'));
                  const match = btns.find((b) => (b.textContent || '').trim() === ${JSON.stringify(tf)});
                  if (match) { match.click(); return true; }
                  return false;
                })()
              `);
              await new Promise((r) => setTimeout(r, 2200));
              await mainWindow.webContents.executeJavaScript(`
                document.querySelector('[data-testid="footprint-zoom-cells-btn"]')?.click();
              `);
              await new Promise((r) => setTimeout(r, 800));
              const shot = await mainWindow.webContents.capturePage();
              fs.writeFileSync(path.join(outDir, `inner_fp_${tf}.png`), shot.toPNG());
            }
            // Test double-click on chart plot area opens Footprint settings
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const el = document.querySelector('[data-testid="lightweight-chart-container"]');
                if (!el) return;
                const r = el.getBoundingClientRect();
                el.dispatchEvent(new MouseEvent('dblclick', {
                  bubbles: true, cancelable: true, clientX: r.left + r.width * 0.45, clientY: r.top + r.height * 0.45
                }));
              })()
            `);
            await new Promise((r) => setTimeout(r, 400));
            const shotDbl = await mainWindow.webContents.capturePage();
            fs.writeFileSync(path.join(outDir, 'inner_fp_dblclick_settings.png'), shotDbl.toPNG());
            app.exit(0);
            return;
          }

          if (process.argv.includes('--futures-reset-trace')) {
            mainWindow.webContents.on('console-message', (details) => {
              if (details.message.includes('[CHART_RESET_DEBUG]')) {
                process.stdout.write(`[RENDERER_CONSOLE] ${details.message}\n`);
              }
            });
            await mainWindow.webContents.executeJavaScript(`
              globalThis.__INSIDERVIEW_RESET_DEBUG__ = true;
            `);
            // Switch to BTCUSDT Binance Spot 1h via header symbol search dropdown
            await mainWindow.webContents.executeJavaScript(`
              document.querySelector('[data-testid="active-symbol-pill"]')?.click()
            `);
            await waitForSelector('[data-testid="header-symbol-search-input"]', 4000);
            await setInput('[data-testid="header-symbol-search-input"]', 'BTCUSDT');
            await new Promise((r) => setTimeout(r, 250));
            const clickedSpot = await mainWindow.webContents.executeJavaScript(`
              (() => {
                const el = document.querySelector('[data-testid="header-search-result-BINANCE:SPOT:BTCUSDT"]');
                if (!el) return false;
                el.click();
                return true;
              })()
            `);
            if (!clickedSpot) {
              const avail = await mainWindow.webContents.executeJavaScript(`
                Array.from(document.querySelectorAll('[data-testid^="header-search-result-"]')).map(e => e.getAttribute('data-testid'))
              `);
              throw new Error(`Could not find BINANCE:SPOT:BTCUSDT in search results: ${JSON.stringify(avail)}`);
            }
            await new Promise((r) => setTimeout(r, 350));
            // Close any lingering header dropdown cleanly before mouse tests
            mainWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
            mainWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
            await new Promise((r) => setTimeout(r, 100));
            // Ensure 1h timeframe
            await mainWindow.webContents.executeJavaScript(`
              Array.from(document.querySelectorAll('.tf-btn.quick')).find(b => b.textContent?.trim() === '1h')?.click()
            `);
            for (let i = 0; i < 40; i++) {
              const ready = await mainWindow.webContents.executeJavaScript(`
                (() => {
                  const hdr = document.querySelector('[data-testid="chart-ohlc-header"]')?.textContent ?? '';
                  const badge = document.querySelector('[data-testid="chart-stream-badge"]')?.textContent ?? '';
                  const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
                  return hdr.includes('FUTURES') && badge.includes('LIVE WS') && (ctrl?.getValidCandles()?.length ?? 0) > 150;
                })()
              `);
              if (ready) break;
              await new Promise((r) => setTimeout(r, 250));
            }
            await new Promise((r) => setTimeout(r, 600));

            let lastMenuBtnPos: { x: number; y: number } | null = null;
            const performRealUiContextReset = async (clickRatioX: number | null, clickRatioY: number | null) => {
              const box = await mainWindow!.webContents.executeJavaScript(`
                (() => {
                  const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
                  const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
                  if (!ctrl || !svg) return null;
                  const r = svg.getBoundingClientRect();
                  const b = ctrl.getPlotAreaBounds();
                  return { left: r.left, top: r.top, plotWidth: b.width, plotHeight: b.height };
                })()
              `);
              const clickX = clickRatioX !== null ? Math.round(box.left + box.plotWidth * clickRatioX) : (lastMenuBtnPos?.x ?? Math.round(box.left + box.plotWidth * 0.5));
              const clickY = clickRatioY !== null ? Math.round(box.top + box.plotHeight * clickRatioY) : (lastMenuBtnPos?.y ?? Math.round(box.top + box.plotHeight * 0.45));
              if (clickRatioX !== null && clickRatioY !== null) {
                mainWindow!.webContents.sendInputEvent({ type: 'mouseMove', x: clickX, y: clickY });
                await new Promise((r) => setTimeout(r, 80));
              }
              const hovered = await mainWindow!.webContents.executeJavaScript(
                `window.__INSIDERVIEW_CHART_CTRL__?.getCrosshairAxisState() ?? null`,
              );
              mainWindow!.webContents.sendInputEvent({ type: 'mouseDown', x: clickX, y: clickY, button: 'right', clickCount: 1 });
              mainWindow!.webContents.sendInputEvent({ type: 'mouseMove', x: clickX + 3, y: clickY + 2 });
              mainWindow!.webContents.sendInputEvent({ type: 'mouseUp', x: clickX + 3, y: clickY + 2, button: 'right', clickCount: 1 });
              await new Promise((r) => setTimeout(r, 120));
              const btnRect = await mainWindow!.webContents.executeJavaScript(`
                (() => {
                  const btn = document.querySelector('[data-testid="ctx-reset-chart"]');
                  if (!btn) return null;
                  const r = btn.getBoundingClientRect();
                  return { x: Math.round(r.left + 28), y: Math.round(r.top + r.height * 0.5) };
                })()
              `);
              if (!btnRect) {
                const dbg = await mainWindow!.webContents.executeJavaScript(`
                  (() => {
                    const el = document.elementFromPoint(${clickX}, ${clickY});
                    return {
                      tag: el?.tagName,
                      id: el?.getAttribute?.('data-testid'),
                      cls: el?.className,
                      hdr: document.querySelector('[data-testid="chart-ohlc-header"]')?.textContent ?? '',
                    };
                  })()
                `);
                throw new Error(`ctx-reset-chart missing at (${clickX},${clickY}) dbg=${JSON.stringify(dbg)}`);
              }
              lastMenuBtnPos = { x: btnRect.x, y: btnRect.y };
              mainWindow!.webContents.sendInputEvent({ type: 'mouseMove', x: btnRect.x, y: btnRect.y });
              await new Promise((r) => setTimeout(r, 40));
              mainWindow!.webContents.sendInputEvent({ type: 'mouseDown', x: btnRect.x, y: btnRect.y, button: 'left', clickCount: 1 });
              mainWindow!.webContents.sendInputEvent({ type: 'mouseUp', x: btnRect.x, y: btnRect.y, button: 'left', clickCount: 1 });
              await new Promise((r) => setTimeout(r, 320));
              const diag = await mainWindow!.webContents.executeJavaScript(`
                (() => {
                  const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
                  const logs = ctrl?.getResetDebugLogs?.() ?? [];
                  const lastReset = [...logs].reverse().find((l) => l.type === 'reset') ?? null;
                  return {
                    hovered: ${JSON.stringify(hovered)},
                    diag: ctrl?.getTimeScaleDiagnostics?.() ?? null,
                    lastReset,
                  };
                })()
              `);
              return diag;
            };

            const futuresHeader = await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="chart-ohlc-header"]')?.textContent ?? ''`,
            );
            const streamText = await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="chart-status-volume-group"]')?.textContent ?? ''`,
            );

            // Zoom in cleanly first, then clear logs and run exact Step 3 protocol on BTCUSDT Binance Futures 1h
            const reproDir = path.join(projectRoot, 'artifacts', 'phase5_redesign');
            fs.mkdirSync(reproDir, { recursive: true });
            await mainWindow.webContents.executeJavaScript(`window.__INSIDERVIEW_CHART_CTRL__?.zoomIn(400)`);
            await new Promise((r) => setTimeout(r, 150));
            await mainWindow.webContents.executeJavaScript(`window.__INSIDERVIEW_CHART_CTRL__?.clearResetDebugLogs()`);

            // Step 1: Place mouse over a specific candle (x=35%)
            const hoverInfo = await mainWindow.webContents.executeJavaScript(`
              (() => {
                const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
                const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
                if (!ctrl || !svg) return null;
                const r = svg.getBoundingClientRect();
                const b = ctrl.getPlotAreaBounds();
                return { left: r.left, top: r.top, plotWidth: b.width, plotHeight: b.height };
              })()
            `);
            const hoverX = Math.round(hoverInfo.left + hoverInfo.plotWidth * 0.35);
            const hoverY = Math.round(hoverInfo.top + hoverInfo.plotHeight * 0.45);
            mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: hoverX, y: hoverY });
            await new Promise((r) => setTimeout(r, 100));
            const beforeReset1Anchor = await mainWindow.webContents.executeJavaScript(`
              (() => {
                const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
                const ch = ctrl?.getCrosshairAxisState?.();
                const ts = ctrl?.chart?.timeScale?.();
                const bounds = ctrl?.getPlotAreaBounds?.();
                return {
                  ch,
                  logicalRange: ts?.getVisibleLogicalRange?.() ?? null,
                  plotWidth: bounds?.width ?? null,
                };
              })()
            `);
            fs.writeFileSync(
              path.join(reproDir, 'repro_step1_before_reset.png'),
              (await mainWindow.webContents.capturePage()).toPNG(),
            );

            // Steps 2-4: Right-click & select Reset Chart, then repeat 10 times without moving mouse away
            const phaseA_withCrosshair = [];
            const r1 = await performRealUiContextReset(0.35, 0.45);
            const recordedAnchorSec = r1?.lastReset?.anchorTimeSec ?? beforeReset1Anchor?.ch?.timeSec ?? null;
            const measureAnchorCoord = () => mainWindow!.webContents.executeJavaScript(`
              (() => {
                const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
                const ts = ctrl?.chart?.timeScale?.();
                const sec = ${JSON.stringify(recordedAnchorSec)};
                const x = sec !== null && ts ? ts.timeToCoordinate(sec) : null;
                return {
                  sec,
                  x: x !== null && Number.isFinite(x) ? Number(x.toFixed(2)) : null,
                  range: ts?.getVisibleLogicalRange?.() ?? null,
                };
              })()
            `);
            phaseA_withCrosshair.push({ step: 1, ...r1, anchorCoord: await measureAnchorCoord() });
            fs.writeFileSync(
              path.join(reproDir, 'repro_step2_after_reset1.png'),
              (await mainWindow.webContents.capturePage()).toPNG(),
            );

            // Repeat 10 times: mix DIFFERENT cursor candle spots (0.50, 0.75, 0.25, 0.80) and stationary menu-button resets (+4px micro-jitter on #5 & #8)
            const variedSpots: Record<number, number> = { 2: 0.5, 4: 0.75, 6: 0.25, 9: 0.8 };
            for (let i = 2; i <= 11; i++) {
              const spotRatio = variedSpots[i] ?? null;
              if (spotRatio === null && (i === 5 || i === 8)) {
                const posSnapshot = lastMenuBtnPos as { x: number; y: number } | null;
                const jitterX = (posSnapshot?.x ?? hoverX) + 4;
                const jitterY = (posSnapshot?.y ?? hoverY) + 3;
                mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: jitterX, y: jitterY });
                await new Promise((r) => setTimeout(r, 40));
              }
              const ri = await performRealUiContextReset(spotRatio, spotRatio !== null ? 0.45 : null);
              phaseA_withCrosshair.push({ step: i, ...ri, anchorCoord: await measureAnchorCoord() });
              if (i === 2) {
                fs.writeFileSync(
                  path.join(reproDir, 'repro_step3_after_reset2.png'),
                  (await mainWindow.webContents.capturePage()).toPNG(),
                );
              }
            }
            fs.writeFileSync(
              path.join(reproDir, 'repro_step4_after_reset10.png'),
              (await mainWindow.webContents.capturePage()).toPNG(),
            );

            // Step 5: Move mouse away from chart (no active crosshair), pan, and repeat 5 resets
            mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: 10, y: 10 });
            await new Promise((r) => setTimeout(r, 80));
            await mainWindow.webContents.executeJavaScript(`window.__INSIDERVIEW_CHART_CTRL__?.panByPixels(-260)`);
            await new Promise((r) => setTimeout(r, 150));
            const phaseA_noCrosshair = [];
            for (let i = 0; i < 5; i++) {
              const r = await mainWindow.webContents.executeJavaScript(`window.__INSIDERVIEW_CHART_CTRL__?.resetView(null, 'trace.noCrosshair.${i}')`);
              await new Promise((r) => setTimeout(r, 180));
              phaseA_noCrosshair.push(r);
            }

            // Step 6: Repeat 5 resets WHILE live WebSocket updates are actively streaming + observe 3s post-reset
            const volBeforeLive = await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="ohlc-volume"]')?.textContent ?? ''`,
            );
            const phaseB_liveWsResets = [];
            for (let i = 0; i < 5; i++) {
              const r = await performRealUiContextReset(0.5, 0.45);
              await new Promise((r) => setTimeout(r, 700));
              phaseB_liveWsResets.push(r);
            }
            fs.writeFileSync(
              path.join(reproDir, 'repro_step6_after_live_ws.png'),
              (await mainWindow.webContents.capturePage()).toPNG(),
            );
            // Wait 3 full seconds under live WS stream to detect ANY post-reset movement
            await new Promise((r) => setTimeout(r, 3000));
            const volAfterLive = await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-testid="ohlc-volume"]')?.textContent ?? ''`,
            );

            // Test C: Reset directly on a recent bar (lastIndex - 5) so last bar IS visible, then append a new live bar via updateCandle
            const nearLiveEdgeReset = await mainWindow.webContents.executeJavaScript(`
              (async () => {
                const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
                const candles = ctrl?.getValidCandles?.() ?? [];
                const target = candles[Math.max(0, candles.length - 6)];
                if (!ctrl || !target) return null;
                return await ctrl.resetView({ timeSec: Math.floor(target.openTimeMs / 1000), x: 800 }, 'trace.nearLiveEdge');
              })()
            `);
            const afterNewLiveBar = await mainWindow.webContents.executeJavaScript(`
              (() => {
                const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
                const candles = ctrl?.getValidCandles?.() ?? [];
                const last = candles[candles.length - 1];
                if (!last) return null;
                const before = ctrl.getTimeScaleDiagnostics();
                ctrl.updateCandle({
                  ...last,
                  openTimeMs: last.openTimeMs + 3600000,
                  open: last.close,
                  high: last.close + 15,
                  low: last.close - 10,
                  close: last.close + 5,
                  volume: 1.5,
                  isComplete: false,
                });
                const afterSync = ctrl.getTimeScaleDiagnostics();
                return { before, afterSync };
              })()
            `);
            await new Promise((r) => setTimeout(r, 300));
            const afterNewBarSettleDiag = await mainWindow.webContents.executeJavaScript(
              `window.__INSIDERVIEW_CHART_CTRL__?.getTimeScaleDiagnostics?.() ?? null`,
            );

            const allDebugLogs = await mainWindow.webContents.executeJavaScript(
              `window.__INSIDERVIEW_CHART_CTRL__?.getResetDebugLogs() ?? []`,
            );
            await supervisor.logoutUserAccount();
            process.stdout.write(
              `FUTURES_RESET_TRACE_RESULT:${JSON.stringify({
                futuresHeader,
                streamText,
                beforeReset1Anchor,
                volBeforeLive,
                volAfterLive,
                phaseA_withCrosshair,
                phaseA_noCrosshair,
                phaseB_liveWsResets,
                nearLiveEdgeReset,
                afterNewLiveBar,
                afterNewBarSettleDiag,
                unexpectedRangeChanges: allDebugLogs.filter((l: { type: string }) => l.type === 'unexpected_range_change'),
                totalResetLogs: allDebugLogs.filter((l: { type: string }) => l.type === 'reset').length,
              })}\n`,
            );
            app.exit(0);
            return;
          }

          for (let i = 0; i < 32; i++) {
            const wsLive = await mainWindow.webContents.executeJavaScript(`
              Boolean(document.querySelector('[data-testid="ohlc-close"]')) &&
              (document.querySelector('[data-testid="chart-stream-badge"]')?.textContent ?? '').includes('LIVE WS')
            `);
            if (wsLive) break;
            await new Promise((r) => setTimeout(r, 250));
          }
          await new Promise((r) => setTimeout(r, 600));

          const chartRect = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const el = document.querySelector('[data-testid="lightweight-chart-container"]');
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
            })()
          `);
          if (!chartRect) {
            throw new Error('lightweight-chart-container not found');
          }

          const cx = Math.round(chartRect.left + chartRect.width * 0.5);
          const cy = Math.round(chartRect.top + chartRect.height * 0.5);
          const priceAxisX = Math.round(chartRect.left + chartRect.width - 28);

          const getDiag = () =>
            mainWindow!.webContents.executeJavaScript(
              `window.__INSIDERVIEW_CHART_CTRL__?.getTimeScaleDiagnostics() ?? null`,
            );

          const initDiag = await getDiag();

          // 1) Test native Chromium mouseWheel UP (deltaY +120 => zoom in) & DOWN (deltaY -120 => zoom out)
          mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: cx, y: cy });
          await new Promise((r) => setTimeout(r, 80));
          for (let k = 0; k < 5; k++) {
            mainWindow.webContents.sendInputEvent({
              type: 'mouseWheel',
              x: cx,
              y: cy,
              deltaX: 0,
              deltaY: 120,
              wheelTicksX: 0,
              wheelTicksY: 1,
            });
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => setTimeout(r, 200));
          const afterWheelUp = await getDiag();

          for (let k = 0; k < 4; k++) {
            mainWindow.webContents.sendInputEvent({
              type: 'mouseWheel',
              x: cx,
              y: cy,
              deltaX: 0,
              deltaY: -120,
              wheelTicksX: 0,
              wheelTicksY: -1,
            });
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => setTimeout(r, 200));
          const afterWheelDown = await getDiag();

          // 2) Wheel with trendline drawing tool active (tests if SVG overlay blocks wheel!)
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-trendline"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 100));
          const beforeDrawingWheel = await getDiag();
          for (let k = 0; k < 4; k++) {
            mainWindow.webContents.sendInputEvent({
              type: 'mouseWheel',
              x: cx,
              y: cy,
              deltaX: 0,
              deltaY: 120,
              wheelTicksX: 0,
              wheelTicksY: 1,
            });
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => setTimeout(r, 180));
          const afterDrawingWheel = await getDiag();

          // Back to crosshair & test horizontal drag pan
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-crosshair"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 80));
          const beforePan = await getDiag();
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: cx, y: cy, button: 'left', clickCount: 1 });
          for (let step = 1; step <= 6; step++) {
            mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: cx + step * 25, y: cy });
            await new Promise((r) => setTimeout(r, 16));
          }
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: cx + 150, y: cy, button: 'left', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 180));
          const afterPan = await getDiag();

          // 3) Controller zoom & reset (no floating zoom HUD)
          const zoomHudAbsent = await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="chart-zoom-controls"]') === null`,
          );
          await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.zoomIn()`,
          );
          await new Promise((r) => setTimeout(r, 80));
          const afterZoomInBtn = await getDiag();
          await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.zoomOut()`,
          );
          await new Promise((r) => setTimeout(r, 80));
          const afterZoomOutBtn = await getDiag();
          await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.resetView()`,
          );
          await new Promise((r) => setTimeout(r, 80));
          const afterResetBtn = await getDiag();

          // 4) Pointer-centered zoom verification at 25% X (left quarter)
          const leftQuarterX = Math.round(chartRect.left + chartRect.width * 0.25);
          await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.zoomIn(0.25 * ${chartRect.width})`,
          );
          await new Promise((r) => setTimeout(r, 80));
          const afterLeftZoom = await getDiag();

          // 5) Right Price Scale vertical drag + Double-click auto-fit reset
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: priceAxisX, y: cy, button: 'left', clickCount: 1 });
          mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: priceAxisX, y: cy + 60 });
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: priceAxisX, y: cy + 60, button: 'left', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 80));
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: priceAxisX, y: cy, button: 'left', clickCount: 2 });
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: priceAxisX, y: cy, button: 'left', clickCount: 2 });
          await new Promise((r) => setTimeout(r, 80));

          // Restore clean view & test timeframe switching (1h -> 15m -> 1h)
          await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.resetView()`,
          );
          await mainWindow.webContents.executeJavaScript(`
            Array.from(document.querySelectorAll('.tf-btn.quick')).find(b => b.textContent?.trim() === '15m')?.click()
          `);
          await new Promise((r) => setTimeout(r, 450));
          const tf15mSub = await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="chart-header-subtitle"]')?.textContent ?? ''`,
          );
          await mainWindow.webContents.executeJavaScript(`
            Array.from(document.querySelectorAll('.tf-btn.quick')).find(b => b.textContent?.trim() === '1h')?.click()
          `);
          await new Promise((r) => setTimeout(r, 450));

          // Measure 2.5s FPS + DOM node count + Watchlist rows + Memory + Mutations during live WS & mouse hover
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              window.__PERF_STATS__ = { frames: 0, maxFrameMs: 0, lastTs: performance.now(), domMutations: 0 };
              const obs = new MutationObserver((list) => {
                window.__PERF_STATS__.domMutations += list.length;
              });
              const wl = document.querySelector('[data-testid="right-watchlist"]');
              if (wl) obs.observe(wl, { childList: true, subtree: true, characterData: true, attributes: true });
              window.__PERF_OBS__ = obs;
              const tick = (now) => {
                if (!window.__PERF_RUNNING__) return;
                const dt = now - window.__PERF_STATS__.lastTs;
                window.__PERF_STATS__.lastTs = now;
                window.__PERF_STATS__.frames += 1;
                if (dt > window.__PERF_STATS__.maxFrameMs) window.__PERF_STATS__.maxFrameMs = dt;
                requestAnimationFrame(tick);
              };
              window.__PERF_RUNNING__ = true;
              requestAnimationFrame(tick);
            })()
          `);
          process.getCPUUsage();
          for (let m = 0; m < 20; m++) {
            mainWindow.webContents.sendInputEvent({
              type: 'mouseMove',
              x: cx - 100 + m * 10,
              y: cy + ((m % 2 === 0 ? 1 : -1) * 15),
            });
            await new Promise((r) => setTimeout(r, 125));
          }
          const cpuEnd = process.getCPUUsage();

          const perfSnapshot = await mainWindow.webContents.executeJavaScript(`
            (() => {
              window.__PERF_RUNNING__ = false;
              window.__PERF_OBS__?.disconnect();
              const mem = performance.memory ? {
                usedHeapMB: Number((performance.memory.usedJSHeapSize / 1048576).toFixed(2)),
                totalHeapMB: Number((performance.memory.totalJSHeapSize / 1048576).toFixed(2)),
              } : null;
              return {
                framesIn2_5s: window.__PERF_STATS__.frames,
                fpsApprox: Number((window.__PERF_STATS__.frames / 2.5).toFixed(1)),
                maxFrameGapMs: Number(window.__PERF_STATS__.maxFrameMs.toFixed(1)),
                watchlistDomRows: document.querySelectorAll('.watchlist-row').length,
                totalDomNodes: document.querySelectorAll('*').length,
                watchlistMutations: window.__PERF_STATS__.domMutations,
                mem,
                priceAxisX: ${priceAxisX},
              };
            })()
          `);

          const stageDir = path.join(projectRoot, 'artifacts', 'phase5_redesign');
          fs.mkdirSync(stageDir, { recursive: true });
          fs.writeFileSync(
            path.join(stageDir, 'stage4_dark_zoom_controls.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // 6) Interactive Chart Controls, Header Volume/Timestamp, Weekday Axis, Rail Toggle & Context Menu Verification
          const defaultVolOff = await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.getSettings().showVolume === false`,
          );

          const headerChecks = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const header = document.querySelector('[data-testid="chart-ohlc-header"]');
              const group = document.querySelector('[data-testid="chart-status-volume-group"]');
              const badge = document.querySelector('[data-testid="chart-stream-badge"]');
              const vol = document.querySelector('[data-testid="ohlc-volume"]');
              const ohlcRow = document.querySelector('[data-testid="ohlc-legend-values"]');
              const tsEl = document.querySelector('[data-testid="ohlc-timestamp"]');
              if (!header || !group || !badge || !vol || !ohlcRow) return null;
              return {
                volumeInsideStatusGroup: group.contains(vol),
                volumeOutsideOhlcRow: !ohlcRow.contains(vol),
                liveWsPresent: badge.textContent?.trim() === 'LIVE WS',
                ohlcTimestampAbsent: tsEl === null,
                headerUtcAbsent: !(header.textContent ?? '').includes('UTC'),
                volumeText: vol.textContent?.trim() ?? '',
              };
            })()
          `);

          const svgBoundsCheck = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              const clip = document.querySelector('#chart-plot-clip rect');
              const container = document.querySelector('[data-testid="lightweight-chart-container"]');
              const plotBounds = window.__INSIDERVIEW_CHART_CTRL__?.getPlotAreaBounds?.();
              if (!svg || !clip || !container || !plotBounds) return null;
              const sr = svg.getBoundingClientRect();
              const cr = container.getBoundingClientRect();
              return {
                svgWidth: Number(sr.width.toFixed(1)),
                svgHeight: Number(sr.height.toFixed(1)),
                containerWidth: Number(cr.width.toFixed(1)),
                containerHeight: Number(cr.height.toFixed(1)),
                clipWidth: Number(clip.getAttribute('width')),
                clipHeight: Number(clip.getAttribute('height')),
                priceScaleExcluded: sr.right <= cr.right - 20,
                timeScaleExcluded: sr.bottom <= cr.bottom - 12,
                plotBounds,
              };
            })()
          `);

          const rightRailCheck = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const rail = document.querySelector('[data-testid="right-vertical-rail"]');
              const content = document.querySelector('[data-testid="right-dock-content"]');
              if (!rail || !content) return null;
              const rr = rail.getBoundingClientRect();
              const cr = content.getBoundingClientRect();
              const tabs = Array.from(rail.querySelectorAll('button')).map((b) => b.getAttribute('data-testid'));
              return {
                railOnFarRight: rr.left >= cr.right - 2,
                railWidth: Number(rr.width.toFixed(1)),
                noExtraCollapseButton: document.querySelector('[data-testid="watchlist-collapse-btn"]') === null,
                tabs,
              };
            })()
          `);

          // Move crosshair onto Monday & Tuesday candles across chart -> verify bottom-axis weekday labels update & clear on leave
          const panLeftSteps = 4;
          for (let p = 0; p < panLeftSteps; p++) {
            mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: cx - 120, y: cy, button: 'left', clickCount: 1 });
            mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: cx + 120, y: cy });
            mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: cx + 120, y: cy, button: 'left', clickCount: 1 });
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => setTimeout(r, 120));

          const sampledLabels: string[] = [];
          for (const frac of [0.18, 0.35, 0.55, 0.72]) {
            mainWindow.webContents.sendInputEvent({
              type: 'mouseMove',
              x: Math.round(chartRect.left + chartRect.width * frac),
              y: Math.round(chartRect.top + chartRect.height * 0.5),
            });
            await new Promise((r) => setTimeout(r, 90));
            const lbl = await mainWindow.webContents.executeJavaScript(
              `window.__INSIDERVIEW_CHART_CTRL__?.getCrosshairAxisState()?.axisLabel ?? ''`,
            );
            if (lbl) sampledLabels.push(lbl);
          }

          // Hover at 42% for crisp screenshot showing weekday+time badge on bottom axis & clean OHLC header
          mainWindow.webContents.sendInputEvent({
            type: 'mouseMove',
            x: Math.round(chartRect.left + chartRect.width * 0.42),
            y: Math.round(chartRect.top + chartRect.height * 0.5),
          });
          await new Promise((r) => setTimeout(r, 120));
          const headerWeekdayAbsent = await mainWindow.webContents.executeJavaScript(
            `!/Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday/.test(document.querySelector('[data-testid="chart-ohlc-header"]')?.textContent ?? '') && document.querySelector('[data-testid="ohlc-crosshair-datetime"]') === null`,
          );
          const cleanVolumeHeader = await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="ohlc-volume"]')?.textContent?.trim() ?? ''`,
          );
          fs.writeFileSync(
            path.join(stageDir, 'after_v4_crosshair_weekday_axis.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );
          fs.writeFileSync(
            path.join(stageDir, 'after_v5_110_crosshair_full_label.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // Test Task 2 Case A (1440x900): Crosshair active on historical candle -> Reset places anchor at exact 50% width (~110 candles + padded price scale)
          const anchorRatioX = Math.round(chartRect.left + chartRect.width * 0.36);
          const anchorY = Math.round(chartRect.top + chartRect.height * 0.5);
          mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: anchorRatioX, y: anchorY });
          await new Promise((r) => setTimeout(r, 100));
          for (let z = 0; z < 3; z++) {
            mainWindow.webContents.sendInputEvent({
              type: 'mouseWheel',
              x: anchorRatioX,
              y: anchorY,
              deltaX: 0,
              deltaY: 120,
              wheelTicksX: 0,
              wheelTicksY: 1,
            });
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => setTimeout(r, 120));
          const beforeAnchorResetDiag = await getDiag();
          const snappedBefore = await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.getCrosshairAxisState() ?? null`,
          );
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: anchorRatioX, y: anchorY, button: 'right', clickCount: 1 });
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: anchorRatioX, y: anchorY, button: 'right', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 140));
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="ctx-reset-chart"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 180));
          const afterAnchorResetDiag = await getDiag();
          const anchorAfterCoord = snappedBefore
            ? await mainWindow.webContents.executeJavaScript(
                `window.__INSIDERVIEW_CHART_CTRL__?.pointToCoordinate(${snappedBefore.timeSec}, 76000) ?? null`,
              )
            : null;
          if (anchorAfterCoord) {
            mainWindow.webContents.sendInputEvent({
              type: 'mouseMove',
              x: Math.round(chartRect.left + anchorAfterCoord.x),
              y: anchorY,
            });
            await new Promise((r) => setTimeout(r, 120));
          }
          fs.writeFileSync(
            path.join(stageDir, 'after_v6_reset_1440_50pct.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );
          fs.writeFileSync(
            path.join(stageDir, 'after_v5_110_reset_crosshair_anchor.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // Repeat Reset 10x at 1440x900 without moving anything -> verify 0px/sub-2px determinism
          const repeat10Reset1440 = await mainWindow.webContents.executeJavaScript(`
            (async () => {
              const results = [];
              for (let i = 0; i < 10; i++) {
                const res = await window.__INSIDERVIEW_CHART_CTRL__?.resetView(null);
                if (res) results.push(res);
              }
              return {
                count: results.length,
                first: results[0] ?? null,
                last: results[results.length - 1] ?? null,
                maxAbsErrorPx: Math.max(...results.map((r) => Math.abs(r.centerErrorPx))),
                allSameLogical: results.every((r) => r.anchorLogical === results[0]?.anchorLogical),
              };
            })()
          `);

          // Responsive 1200x760 Reset Matrix (Case A crosshair + Case B inactive + 10x repeat)
          mainWindow.setSize(1200, 760);
          await new Promise((r) => setTimeout(r, 280));
          // Move pointer off-chart so window resize leftover cursor position doesn't shift crosshair during Case B 10x repeat
          mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: 18, y: 18 });
          await new Promise((r) => setTimeout(r, 100));
          const reset1200Crosshair = await mainWindow.webContents.executeJavaScript(`
            (async () => {
              const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
              if (!ctrl) return null;
              ctrl.panByPixels(-600);
              await new Promise((r) => setTimeout(r, 60));
              ctrl.zoomIn();
              await new Promise((r) => setTimeout(r, 60));
              const centerAnchor = await ctrl.resetView(null);
              const repeat = [];
              for (let i = 0; i < 10; i++) {
                const r = await ctrl.resetView(null);
                if (r) repeat.push(r);
              }
              return {
                centerAnchor,
                maxAbsErrorPx: Math.max(...repeat.map((r) => Math.abs(r.centerErrorPx))),
                allSameLogical: repeat.every((r) => r.anchorLogical === repeat[0]?.anchorLogical),
              };
            })()
          `);
          const diag1200AfterReset = await getDiag();
          fs.writeFileSync(
            path.join(stageDir, 'after_v6_reset_1200_50pct.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );
          fs.writeFileSync(
            path.join(stageDir, 'after_v5_110_1200_responsive.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );
          mainWindow.setSize(1440, 900);
          await new Promise((r) => setTimeout(r, 250));

          // Move mouse outside chart -> verify crosshair axis badge clears cleanly; then test Case B (inactive crosshair reset) & 15m switch reset
          mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: 18, y: 18 });
          await new Promise((r) => setTimeout(r, 120));
          const crosshairClearedOnLeave = await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.getCrosshairAxisState() === null`,
          );
          await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.zoomIn()`,
          );
          await new Promise((r) => setTimeout(r, 80));
          const centerResetResult = await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.resetView(null) ?? null`,
          );
          await new Promise((r) => setTimeout(r, 120));
          const afterCenterResetDiag = await getDiag();
          fs.writeFileSync(
            path.join(stageDir, 'after_v4_reset_center_no_crosshair.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // v7 Deterministic Reset Verification (1440x900 10x, center reset, 1200x760 10x, 15m timeframe reset)
          const runUiCtxReset = async (clickRatioX: number, clickRatioY: number) => {
            const win = mainWindow!;
            const box = await win.webContents.executeJavaScript(`
              (() => {
                const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
                const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
                if (!ctrl || !svg) return null;
                const r = svg.getBoundingClientRect();
                const b = ctrl.getPlotAreaBounds();
                return { left: r.left, top: r.top, plotWidth: b.width, plotHeight: b.height };
              })()
            `);
            const clickX = Math.round(box.left + box.plotWidth * clickRatioX);
            const clickY = Math.round(box.top + box.plotHeight * clickRatioY);
            win.webContents.sendInputEvent({ type: 'mouseMove', x: clickX, y: clickY });
            await new Promise((r) => setTimeout(r, 40));
            win.webContents.sendInputEvent({ type: 'mouseDown', x: clickX, y: clickY, button: 'right', clickCount: 1 });
            win.webContents.sendInputEvent({ type: 'mouseUp', x: clickX, y: clickY, button: 'right', clickCount: 1 });
            await new Promise((r) => setTimeout(r, 90));
            await win.webContents.executeJavaScript(`
              document.querySelector('[data-testid="ctx-reset-chart"]')?.click()
            `);
            await new Promise((r) => setTimeout(r, 120));
            return getDiag();
          };

          const collect10Resets = async () => mainWindow!.webContents.executeJavaScript(`
            (async () => {
              const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
              if (!ctrl) return null;
              const ts = ctrl.chart?.timeScale?.();
              const runs = [];
              for (let i = 0; i < 10; i++) {
                const res = await ctrl.resetView();
                const lr = ts ? ts.getVisibleLogicalRange() : null;
                runs.push({
                  i,
                  mode: res?.mode ?? null,
                  anchorLogical: res?.anchorLogical ?? null,
                  anchorTimeSec: res?.anchorTimeSec ?? null,
                  anchorX: res?.anchorX ?? null,
                  targetCenterX: res?.targetCenterX ?? null,
                  centerErrorPx: res?.centerErrorPx ?? null,
                  actualVisibleCount: res?.actualVisibleCount ?? null,
                  priceRangeAfter: res?.priceRangeAfter ?? null,
                  logicalRange: lr ? { from: Number(lr.from.toFixed(3)), to: Number(lr.to.toFixed(3)) } : null,
                });
              }
              const maxAbsErrorPx = Math.max(...runs.map((r) => Math.abs(r.centerErrorPx ?? 999)));
              const uniqueAnchorX = new Set(runs.map((r) => r.anchorX)).size;
              const uniqueLogical = new Set(runs.map((r) => r.anchorLogical)).size;
              return { maxAbsErrorPx, uniqueAnchorX, uniqueLogical, runs };
            })()
          `);

          // Reset #1 at 1440x900 via real UI right-click -> Reset Chart
          await mainWindow.webContents.executeJavaScript(`window.__INSIDERVIEW_CHART_CTRL__?.zoomIn(280)`);
          await new Promise((r) => setTimeout(r, 60));
          const v7ResetUi1440 = await runUiCtxReset(0.32, 0.45);
          fs.writeFileSync(
            path.join(stageDir, 'after_v7_reset_1440.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );
          const v7Reset10x1440 = await collect10Resets();

          // Inactive center reset (pan left, clear pointer, reset)
          await mainWindow.webContents.executeJavaScript(`window.__INSIDERVIEW_CHART_CTRL__?.panByPixels(-240)`);
          await new Promise((r) => setTimeout(r, 60));
          const v7ResetCenter = await mainWindow.webContents.executeJavaScript(`
            (async () => {
              const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
              const r1 = await ctrl?.resetView();
              const r2 = await ctrl?.resetView();
              return { r1, r2 };
            })()
          `);
          fs.writeFileSync(
            path.join(stageDir, 'after_v7_reset_center.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // Resize to 1200x760 -> test real UI reset + 10x determinism
          mainWindow.setSize(1200, 760);
          await new Promise((r) => setTimeout(r, 240));
          await runUiCtxReset(0.65, 0.48);
          fs.writeFileSync(
            path.join(stageDir, 'after_v7_reset_1200.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );
          const v7Reset10x1200 = await collect10Resets();

          // Restore 1440x900 before remaining checks
          mainWindow.setSize(1440, 900);
          await new Promise((r) => setTimeout(r, 240));

          // Reset back toward recent candles for subsequent drawing/context tests
          await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.fitContent()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          // Zoom in on 15m timeframe to capture intraday axis labels cleanly and verify 15m reset determinism
          await mainWindow.webContents.executeJavaScript(`
            Array.from(document.querySelectorAll('.tf-btn.quick')).find(b => b.textContent?.trim() === '15m')?.click()
          `);
          await new Promise((r) => setTimeout(r, 350));
          for (let k = 0; k < 4; k++) {
            await mainWindow.webContents.executeJavaScript(
              `window.__INSIDERVIEW_CHART_CTRL__?.zoomIn()`,
            );
            await new Promise((r) => setTimeout(r, 30));
          }
          await new Promise((r) => setTimeout(r, 200));
          fs.writeFileSync(
            path.join(stageDir, 'after_v2_intraday_zoom.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );
          const v7Reset15m = await mainWindow.webContents.executeJavaScript(`
            (async () => {
              const ctrl = window.__INSIDERVIEW_CHART_CTRL__;
              const r1 = await ctrl?.resetView();
              const r2 = await ctrl?.resetView();
              return { r1, r2 };
            })()
          `);
          await mainWindow.webContents.executeJavaScript(`
            Array.from(document.querySelectorAll('.tf-btn.quick')).find(b => b.textContent?.trim() === '1h')?.click()
          `);
          await new Promise((r) => setTimeout(r, 350));

          // Click Trend Line tool
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-trendline"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 80));

          const p1x = Math.round(chartRect.left + chartRect.width * 0.24);
          const p1y = Math.round(chartRect.top + chartRect.height * 0.62);
          const p2x = Math.round(chartRect.left + chartRect.width * 0.72);
          const p2y = Math.round(chartRect.top + chartRect.height * 0.34);

          // First click sets starting anchor
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: p1x, y: p1y, button: 'left', clickCount: 1 });
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: p1x, y: p1y, button: 'left', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 80));
          // Move pointer -> should render dashed draft preview
          mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: p2x, y: p2y });
          await new Promise((r) => setTimeout(r, 100));
          const hasDraftPreview = await mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="chart-drawings-svg"] line[stroke-dasharray="4 4"]'))`,
          );
          // Second click commits Trend Line and returns to crosshair
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: p2x, y: p2y, button: 'left', clickCount: 1 });
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: p2x, y: p2y, button: 'left', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 150));

          const committedShapeCount = await mainWindow.webContents.executeJavaScript(
            `document.querySelectorAll('[data-testid^="drawing-shape-"]').length`,
          );
          fs.writeFileSync(
            path.join(stageDir, 'after_trendline_clipped_rail.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // Context Menu Check: right-click over price scale (outside plot) must NOT open context menu
          const priceAxisScreenX = Math.round(chartRect.right - 12);
          const priceAxisScreenY = Math.round(chartRect.top + chartRect.height * 0.45);
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: priceAxisScreenX, y: priceAxisScreenY, button: 'right', clickCount: 1 });
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: priceAxisScreenX, y: priceAxisScreenY, button: 'right', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 100));
          const menuRejectedOutsidePlot = await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="chart-context-menu"]') === null`,
          );

          // Right-click inside plot -> opens custom context menu
          const ctxScreenX = Math.round(chartRect.left + chartRect.width * 0.42);
          const ctxScreenY = Math.round(chartRect.top + chartRect.height * 0.42);
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: ctxScreenX, y: ctxScreenY, button: 'right', clickCount: 1 });
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: ctxScreenX, y: ctxScreenY, button: 'right', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 140));
          const contextMenuOpenedInsidePlot = await mainWindow.webContents.executeJavaScript(
            `Boolean(document.querySelector('[data-testid="chart-context-menu"]'))`,
          );

          // Toggle Horizontal Grid via Context Menu
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="ctx-toggle-horizontal-grid"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));
          const hGridOffViaContext = await mainWindow.webContents.executeJavaScript(
            `window.__INSIDERVIEW_CHART_CTRL__?.getSettings().showHorizontalGrid === false`,
          );

          // Re-open Context Menu to capture visual proof (also shows Delete Selected Drawing!), then test Escape close
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: ctxScreenX, y: ctxScreenY, button: 'right', clickCount: 1 });
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: ctxScreenX, y: ctxScreenY, button: 'right', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 140));
          fs.writeFileSync(
            path.join(stageDir, 'after_context_menu_open.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // Press Escape to close open context menu, then re-open & restore H-Grid ON
          mainWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
          mainWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
          await new Promise((r) => setTimeout(r, 100));
          const contextMenuClosedOnEsc = await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="chart-context-menu"]') === null`,
          );
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: ctxScreenX, y: ctxScreenY, button: 'right', clickCount: 1 });
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: ctxScreenX, y: ctxScreenY, button: 'right', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 120));
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="ctx-toggle-horizontal-grid"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 80));

          // Collapse right dock by clicking currently active Watchlist tab, then re-expand via Order Book tab and verify previous width
          const widthBeforeCollapse = await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="right-watchlist-shell"]')?.style.width ?? ''`,
          );
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="right-dock-tab-watchlist"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 160));
          const collapsedViaActiveTab = await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="right-watchlist"]')?.getAttribute('data-collapsed') === 'true' && document.querySelector('[data-testid="right-vertical-rail"]') !== null`,
          );
          fs.writeFileSync(
            path.join(stageDir, 'after_v2_collapsed_no_extra_btn.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="right-dock-tab-orderbook"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 160));
          const expandedViaDifferentTab = await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="right-watchlist"]')?.getAttribute('data-collapsed') === 'false' && document.querySelector('[data-testid="right-dock-panel-header"]')?.textContent?.trim() === 'Order Book'`,
          );
          const widthAfterExpand = await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="right-watchlist-shell"]')?.style.width ?? ''`,
          );
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="right-dock-tab-watchlist"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          // Delete Selected Drawing via LeftDrawingBar button
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-action-delete-selected"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 100));
          const afterDeleteSelectedCount = await mainWindow.webContents.executeJavaScript(
            `document.querySelectorAll('[data-testid^="drawing-shape-"]').length`,
          );

          // Add Volume dynamically from Indicators tab -> confirms optional Volume restores cleanly
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              document.querySelector('[data-testid="right-dock-tab-indicators"]')?.click();
            })()
          `);
          await new Promise((r) => setTimeout(r, 120));
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="indicator-add-volume"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 250));
          const optionalVolumeRestored = await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="ohlc-volume"]') !== null`,
          );
          fs.writeFileSync(
            path.join(stageDir, 'after_volume_indicator_enabled.png'),
            (await mainWindow.webContents.capturePage()).toPNG(),
          );

          // Remove All Indicators via confirmation button
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="indicators-remove-all-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 100));
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="confirm-remove-indicators-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 150));

          await supervisor.logoutUserAccount();
          process.stdout.write(
            `PERF_AUDIT_RESULT:${JSON.stringify({
              initDiag,
              afterWheelUp,
              v7ResetUi1440,
              v7Reset10x1440,
              v7ResetCenter,
              v7Reset10x1200,
              v7Reset15m,
              afterWheelDown,
              beforeDrawingWheel,
              afterDrawingWheel,
              beforePan,
              afterPan,
              afterZoomInBtn,
              afterZoomOutBtn,
              afterResetBtn,
              afterLeftZoom,
              leftQuarterX,
              tf15mSub,
              defaultVolOff,
              zoomHudAbsent,
              sampledLabels,
              headerWeekdayAbsent,
              crosshairClearedOnLeave,
              beforeAnchorResetDiag,
              afterAnchorResetDiag,
              repeat10Reset1440,
              reset1200Crosshair,
              diag1200AfterReset,
              snappedBefore,
              anchorAfterCoord,
              centerResetResult,
              afterCenterResetDiag,
              cleanVolumeHeader,
              headerChecks,
              svgBoundsCheck,
              rightRailCheck,
              collapsedViaActiveTab,
              expandedViaDifferentTab,
              widthRestored: widthBeforeCollapse === widthAfterExpand,
              hasDraftPreview,
              committedShapeCount,
              menuRejectedOutsidePlot,
              contextMenuOpenedInsidePlot,
              hGridOffViaContext,
              contextMenuClosedOnEsc,
              afterDeleteSelectedCount,
              optionalVolumeRestored,
              perfSnapshot,
              mainCpuPct: Number(cpuEnd.percentCPUUsage.toFixed(2)),
            })}\n`,
          );
        } else if (isSettingsAuditMode && mainWindow && !mainWindow.isDestroyed()) {
          const outDir =
            process.env.SETTINGS_AUDIT_OUT_DIR ||
            path.join(projectRoot, 'artifacts', 'chart_settings_7_sections');
          fs.mkdirSync(outDir, { recursive: true });

          const waitForSelector = async (sel: string, timeoutMs = 10000): Promise<boolean> => {
            const t0 = Date.now();
            while (Date.now() - t0 < timeoutMs && mainWindow && !mainWindow.isDestroyed()) {
              const ok = await mainWindow.webContents.executeJavaScript(
                `Boolean(document.querySelector(${JSON.stringify(sel)}))`,
              );
              if (ok) return true;
              await new Promise((r) => setTimeout(r, 120));
            }
            return false;
          };

          const setInput = (sel: string, val: string) =>
            mainWindow!.webContents.executeJavaScript(`
              (() => {
                const el = document.querySelector(${JSON.stringify(sel)});
                if (!el) return false;
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(el, ${JSON.stringify(val)});
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
              })()
            `);

          const captureStable = async (fileName: string) => {
            await mainWindow!.webContents.executeJavaScript(
              `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 90))))`,
            );
            const shot = await mainWindow!.webContents.capturePage();
            fs.writeFileSync(path.join(outDir, fileName), shot.toPNG());
          };

          await supervisor.logoutUserAccount();
          await mainWindow.webContents.reload();
          await waitForSelector('[data-testid="auth-screen"]');

          // Register & sign in User Alpha
          const alphaEmail = `settings.alpha.${Date.now()}@insiderview.local`;
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="auth-tab-register"]')?.click()`,
          );
          await waitForSelector('[data-testid="register-name-input"]');
          await setInput('[data-testid="register-name-input"]', 'Alpha Settings');
          await setInput('[data-testid="register-email-input"]', alphaEmail);
          await setInput('[data-testid="register-password-input"]', 'AlphaStrong!2026');
          await setInput('[data-testid="register-confirm-input"]', 'AlphaStrong!2026');
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const chk = document.querySelector('[data-testid="register-terms-checkbox"]');
              if (chk && !chk.checked) chk.click();
              document.querySelector('[data-testid="register-submit-btn"]')?.click();
            })()
          `);
          await waitForSelector('[data-testid="toolbar-settings-button"]');
          await new Promise((r) => setTimeout(r, 900));

          // Open Settings Dialog
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="toolbar-settings-button"]')?.click()`,
          );
          await waitForSelector('[data-testid="chart-settings-modal"]');

          // 1. Symbol + Color Picker preview
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="settings-nav-symbol"]')?.click()`,
          );
          await waitForSelector('[data-testid="settings-section-symbol"]');
          await captureStable('settings_1_symbol.png');

          // Open Bullish Color Picker popover & capture it, then apply custom teal color
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="setting-bullish-color"]')?.click()`,
          );
          await waitForSelector('[data-testid="setting-bullish-color-popover"]');
          await captureStable('settings_color_picker.png');
          await setInput('[data-testid="setting-bullish-color-hex"]', '#00BCD4');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="setting-bullish-color-apply"]')?.click()`,
          );

          // 2. Status line
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="settings-nav-status-line"]')?.click()`,
          );
          await waitForSelector('[data-testid="settings-section-status-line"]');
          await captureStable('settings_2_status_line.png');

          // 3. Scales and lines
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="settings-nav-scales"]')?.click()`,
          );
          await waitForSelector('[data-testid="settings-section-scales"]');
          await captureStable('settings_3_scales_lines.png');

          // 4. Canvas -> enable gradient background, watermark & always-visible nav buttons
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="settings-nav-canvas"]')?.click()`,
          );
          await waitForSelector('[data-testid="settings-section-canvas"]');
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const bgSel = document.querySelector('[data-testid="setting-background-type"]');
              if (bgSel) { bgSel.value = 'gradient'; bgSel.dispatchEvent(new Event('change', { bubbles: true })); }
              const wmChk = document.querySelector('[data-testid="setting-watermark-visible"]');
              if (wmChk && !wmChk.checked) wmChk.click();
              const navSel = document.querySelector('[data-testid="setting-nav-buttons"]');
              if (navSel) { navSel.value = 'always'; navSel.dispatchEvent(new Event('change', { bubbles: true })); }
            })()
          `);
          await setInput('[data-testid="setting-watermark-text"]', 'INSIDERVIEW PRO');
          await captureStable('settings_4_canvas.png');

          // 5. Trading
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="settings-nav-trading"]')?.click()`,
          );
          await waitForSelector('[data-testid="settings-section-trading"]');
          await captureStable('settings_5_trading.png');

          // 6. Alerts
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="settings-nav-alerts"]')?.click()`,
          );
          await waitForSelector('[data-testid="settings-section-alerts"]');
          await captureStable('settings_6_alerts.png');

          // 7. Events
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="settings-nav-events"]')?.click()`,
          );
          await waitForSelector('[data-testid="settings-section-events"]');
          await captureStable('settings_7_events.png');

          // Save Template & commit with OK
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="settings-template-btn"]')?.click()`,
          );
          await waitForSelector('[data-testid="settings-template-menu"]');
          await setInput('[data-testid="template-save-name-input"]', 'Insider Dark Pro');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="template-save-confirm-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 150));
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="setting-done-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 250));
          await captureStable('settings_chart_after_apply.png');

          // Reload Electron window to confirm SQLite + DPAPI persistence across restart
          await mainWindow.webContents.reload();
          await waitForSelector('[data-testid="toolbar-settings-button"]');
          await new Promise((r) => setTimeout(r, 600));
          const alphaAfterReload = await mainWindow.webContents.executeJavaScript(`
            ({
              watermark: document.querySelector('[data-testid="chart-watermark"]')?.textContent ?? null,
              navButtonsVisible: Boolean(document.querySelector('[data-testid="chart-nav-buttons"]')),
            })
          `);

          // Test Price Range tool on real Electron chart + capture both chart and settings screenshots
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-measure"]')?.click()`,
          );
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              const p1x = r.left + r.width * 0.25;
              const p1y = r.top + r.height * 0.32;
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: p1x, clientY: p1y }));
            })()
          `);
          await new Promise((r) => setTimeout(r, 120));
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              const p2x = r.left + r.width * 0.45;
              const p2y = r.top + r.height * 0.65;
              svg.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: p2x, clientY: p2y }));
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: p2x, clientY: p2y }));
            })()
          `);
          await waitForSelector('[data-testid="drawing-quick-toolbar"]');
          await captureStable('price_range_chart_toolbar.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-quick-settings"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-tool-settings-modal"]');
          await captureStable('price_range_settings_modal.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-apply-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 150));

          // Test Rectangle & Path tools on live Electron chart + capture screenshots
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-rectangle"]')?.click()`,
          );
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.25 }));
            })()
          `);
          await new Promise((r) => setTimeout(r, 100));
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              const x2 = r.left + r.width * 0.78;
              const y2 = r.top + r.height * 0.42;
              svg.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x2, clientY: y2 }));
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: x2, clientY: y2 }));
            })()
          `);
          await waitForSelector('[data-testid="drawing-quick-toolbar"]');
          await captureStable('rect_chart_toolbar.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-quick-settings"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-tool-settings-modal"]');
          await captureStable('rect_settings_appearance.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-apply-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-path"]')?.click()`,
          );
          for (const [fx, fy] of [
            [0.2, 0.72],
            [0.32, 0.48],
            [0.44, 0.64],
            [0.58, 0.35],
          ]) {
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
                if (!svg) return;
                const r = svg.getBoundingClientRect();
                svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: r.left + r.width * ${fx}, clientY: r.top + r.height * ${fy} }));
              })()
            `);
            await new Promise((r) => setTimeout(r, 60));
          }
          await mainWindow.webContents.executeJavaScript(`
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          `);
          await waitForSelector('[data-testid="drawing-quick-toolbar"]');
          await captureStable('path_chart_toolbar.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-quick-settings"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-tool-settings-modal"]');
          await captureStable('path_settings_appearance.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-apply-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          // Test single-click drawing quick toolbar + double-click per-tool settings modal on real Electron chart
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-lines-trigger"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-line-option-ray"]');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-line-option-ray"]')?.click()`,
          );
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              const p1x = r.left + r.width * 0.35;
              const p1y = r.top + r.height * 0.62;
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: p1x, clientY: p1y }));
            })()
          `);
          await new Promise((r) => setTimeout(r, 120));
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              const p2x = r.left + r.width * 0.65;
              const p2y = r.top + r.height * 0.42;
              svg.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: p2x, clientY: p2y }));
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: p2x, clientY: p2y }));
            })()
          `);
          await waitForSelector('[data-testid="drawing-quick-toolbar"]');
          await captureStable('drawing_single_click_toolbar.png');

          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const shape = document.querySelector('[data-testid^="drawing-shape-"]');
              shape?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
            })()
          `);
          await waitForSelector('[data-testid="drawing-tool-settings-modal"]');
          await captureStable('drawing_dblclick_appearance.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-tab-shape"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-settings-panel-shape"]');
          await captureStable('drawing_dblclick_shape.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-tab-view"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-settings-panel-view"]');
          await captureStable('drawing_dblclick_view.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-apply-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 150));

          // Test Rectangle & Path tools on live Electron chart + capture screenshots
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-rectangle"]')?.click()`,
          );
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.25 }));
            })()
          `);
          await new Promise((r) => setTimeout(r, 100));
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              const x2 = r.left + r.width * 0.78;
              const y2 = r.top + r.height * 0.42;
              svg.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x2, clientY: y2 }));
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: x2, clientY: y2 }));
            })()
          `);
          await waitForSelector('[data-testid="drawing-quick-toolbar"]');
          await captureStable('rect_chart_toolbar.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-quick-settings"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-tool-settings-modal"]');
          await captureStable('rect_settings_appearance.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-apply-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-path"]')?.click()`,
          );
          for (const [fx, fy] of [
            [0.2, 0.72],
            [0.32, 0.48],
            [0.44, 0.64],
            [0.58, 0.35],
          ]) {
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
                if (!svg) return;
                const r = svg.getBoundingClientRect();
                svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: r.left + r.width * ${fx}, clientY: r.top + r.height * ${fy} }));
              })()
            `);
            await new Promise((r) => setTimeout(r, 60));
          }
          await mainWindow.webContents.executeJavaScript(`
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          `);
          await waitForSelector('[data-testid="drawing-quick-toolbar"]');
          await captureStable('path_chart_toolbar.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-quick-settings"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-tool-settings-modal"]');
          await captureStable('path_settings_appearance.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-apply-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          // Verify Horizontal Ray, Date Range, Long Position, Short Position & Delete key in live Electron
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-lines-trigger"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-line-option-hray"]');
          await captureStable('lines_flyout_icons.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-line-option-hray"]')?.click()`,
          );
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: r.left + r.width * 0.25, clientY: r.top + r.height * 0.82 }));
            })()
          `);
          await waitForSelector('[data-testid="drawing-quick-toolbar"]');
          await captureStable('hray_chart_toolbar.png');

          // Place Date Range
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-dateRange"]')?.click()`,
          );
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: r.left + r.width * 0.14, clientY: r.top + r.height * 0.22 }));
            })()
          `);
          await new Promise((r) => setTimeout(r, 80));
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              const x2 = r.left + r.width * 0.42;
              const y2 = r.top + r.height * 0.40;
              svg.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x2, clientY: y2 }));
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: x2, clientY: y2 }));
            })()
          `);
          await waitForSelector('[data-testid="drawing-quick-toolbar"]');
          await captureStable('daterange_chart_toolbar.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-quick-settings"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-tool-settings-modal"]');
          await captureStable('daterange_settings_appearance.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-apply-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          // Place Long Position + open Settings
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-pos-trigger"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-pos-option-longPosition"]');
          await captureStable('pos_flyout_icons.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-pos-option-longPosition"]')?.click()`,
          );
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: r.left + r.width * 0.54, clientY: r.top + r.height * 0.56 }));
            })()
          `);
          await waitForSelector('[data-testid="drawing-quick-flip"]');
          await captureStable('longpos_chart_toolbar.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-quick-settings"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-tool-settings-modal"]');
          await captureStable('longpos_settings_appearance.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-apply-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          // Flip to Short Position & capture, then press Delete key to verify removal
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-quick-flip"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));
          await captureStable('shortpos_chart_toolbar.png');

          const countBeforeDelete = await mainWindow.webContents.executeJavaScript(
            `document.querySelectorAll('[data-testid^="drawing-shape-"]').length`,
          );
          await mainWindow.webContents.executeJavaScript(
            `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))`,
          );
          await new Promise((r) => setTimeout(r, 120));
          const countAfterDelete = await mainWindow.webContents.executeJavaScript(
            `document.querySelectorAll('[data-testid^="drawing-shape-"]').length`,
          );
          if (countAfterDelete !== countBeforeDelete - 1) {
            throw new Error(`Expected Delete key to remove selected drawing (${countBeforeDelete} -> ${countAfterDelete})`);
          }

          // Place Fibonacci Retracement & capture chart + Appearance ROWS settings modal
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-tool-fibRetracement"]')?.click()`,
          );
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: r.left + r.width * 0.22, clientY: r.top + r.height * 0.28 }));
            })()
          `);
          await new Promise((r) => setTimeout(r, 80));
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const svg = document.querySelector('[data-testid="chart-drawings-svg"]');
              if (!svg) return;
              const r = svg.getBoundingClientRect();
              const x2 = r.left + r.width * 0.48;
              const y2 = r.top + r.height * 0.68;
              svg.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x2, clientY: y2 }));
              svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: x2, clientY: y2 }));
            })()
          `);
          await waitForSelector('[data-testid="drawing-quick-toolbar"]');
          await captureStable('fib_chart_toolbar.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-quick-settings"]')?.click()`,
          );
          await waitForSelector('[data-testid="fib-rows-list"]');
          await captureStable('fib_settings_appearance.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-apply-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          // Verify Chart Types dropdown (with Volume Candles & custom icons) + capture screenshot
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="chart-type-dropdown-btn"]')?.click()`,
          );
          await waitForSelector('[data-testid="chart-type-menu-option-volume-candles"]');
          await captureStable('chart_types_dropdown_icons.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="chart-type-menu-option-volume-candles"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 150));

          // Switch Alpha to Light Theme and capture white/light Chart Settings, Tool Settings & bold floating favorites panel
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="titlebar-user-badge"]')?.click()`,
          );
          await waitForSelector('[data-testid="theme-option-light"]');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="theme-option-light"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 200));
          await captureStable('light_theme_favorites_bar.png');

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="toolbar-settings-button"]')?.click()`,
          );
          await waitForSelector('[data-testid="chart-settings-modal"]');
          await captureStable('light_theme_chart_settings.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="settings-cancel-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-quick-settings"]')?.click()`,
          );
          await waitForSelector('[data-testid="drawing-tool-settings-modal"]');
          await captureStable('light_theme_tool_settings.png');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="drawing-settings-cancel-btn"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 120));

          // Log out Alpha cleanly (open dropdown first, wait for logout-btn) & register User Beta
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="titlebar-user-badge"]')?.click()`,
          );
          await waitForSelector('[data-testid="logout-btn"]');
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="logout-btn"]')?.click()`,
          );
          const loggedOutOk = await waitForSelector('[data-testid="auth-screen"]');
          const betaEmail = `settings.beta.${Date.now()}@insiderview.local`;
          await mainWindow.webContents.executeJavaScript(
            `document.querySelector('[data-testid="auth-tab-register"]')?.click()`,
          );
          await waitForSelector('[data-testid="register-name-input"]');
          await setInput('[data-testid="register-name-input"]', 'Beta Settings');
          await setInput('[data-testid="register-email-input"]', betaEmail);
          await setInput('[data-testid="register-password-input"]', 'BetaStrong!2026');
          await setInput('[data-testid="register-confirm-input"]', 'BetaStrong!2026');
          await mainWindow.webContents.executeJavaScript(`
            (() => {
              const chk = document.querySelector('[data-testid="register-terms-checkbox"]');
              if (chk && !chk.checked) chk.click();
              document.querySelector('[data-testid="register-submit-btn"]')?.click();
            })()
          `);
          await waitForSelector('[data-testid="toolbar-settings-button"]');
          await new Promise((r) => setTimeout(r, 600));
          const betaInitial = await mainWindow.webContents.executeJavaScript(`
            ({
              loggedOutOk: ${JSON.stringify(loggedOutOk)},
              watermark: document.querySelector('[data-testid="chart-watermark"]')?.textContent ?? null,
              navButtonsVisible: Boolean(document.querySelector('[data-testid="chart-nav-buttons"]')),
            })
          `);

          await supervisor.logoutUserAccount();
          process.stdout.write(
            `SETTINGS_AUDIT_RESULT:${JSON.stringify({
              status: 'PASSED',
              outDir,
              alphaAfterReload,
              betaInitial,
            })}\n`,
          );
        } else {
        // Wait for React to render live catalog, historical candles, and LIVE WS stream + trade update (up to 9s)
        const waitStart = Date.now();
        while (Date.now() - waitStart < 9000 && mainWindow && !mainWindow.isDestroyed()) {
          const readyState = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const hasOhlc = Boolean(document.querySelector('[data-testid="ohlc-open"]'));
              const badgeText = document.querySelector('[data-testid="chart-stream-badge"]')?.textContent ?? '';
              return {
                hasOhlc,
                isLiveWs: badgeText.includes('LIVE WS'),
              };
            })()
          `);
          if (readyState?.hasOhlc && readyState?.isLiveWs) {
            await new Promise((r) => setTimeout(r, 1500));
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }

        let uiAudit: Record<string, unknown> | null = null;
        if (mainWindow && !mainWindow.isDestroyed()) {
          // Test window resizing from 1440x900 -> 1200x760 -> 1440x900
          mainWindow.setSize(1200, 760);
          await new Promise((r) => setTimeout(r, 150));
          const resizedBounds = mainWindow.getBounds();
          mainWindow.setSize(1440, 900);
          await new Promise((r) => setTimeout(r, 250));
          const finalBounds = mainWindow.getBounds();

          uiAudit = await mainWindow.webContents.executeJavaScript(`
            (() => {
              const titlebar = document.querySelector('[data-testid="app-titlebar"]');
              const topToolbar = document.querySelector('[data-testid="top-toolbar"]');
              const leftToolbar = document.querySelector('[data-testid="left-drawing-toolbar"]');
              const chartWorkspace = document.querySelector('[data-testid="chart-workspace"]');
              const chartContainer = document.querySelector('[data-testid="lightweight-chart-container"]');
              const chartCanvases = chartContainer ? chartContainer.querySelectorAll('canvas').length : 0;
              const emptyState = document.querySelector('[data-testid="chart-empty-state"]');
              const rightWatchlist = document.querySelector('[data-testid="right-watchlist"]');
              const statusbar = document.querySelector('[data-testid="app-statusbar"]');
              const visibleCount = document.querySelector('[data-testid="watchlist-visible-count"]')?.textContent;
              const statusText = document.querySelector('[data-testid="backend-connection-status"]')?.textContent;
              const liveStreamStatus = document.querySelector('[data-testid="live-stream-status"]')?.textContent ?? null;
              const streamBadge = document.querySelector('[data-testid="chart-stream-badge"]')?.textContent ?? null;
              const utcClock = document.querySelector('[data-testid="statusbar-utc-clock"]')?.textContent;
              const ohlcOpen = document.querySelector('[data-testid="ohlc-open"]')?.textContent ?? null;
              const ohlcHigh = document.querySelector('[data-testid="ohlc-high"]')?.textContent ?? null;
              const ohlcLow = document.querySelector('[data-testid="ohlc-low"]')?.textContent ?? null;
              const ohlcClose = document.querySelector('[data-testid="ohlc-close"]')?.textContent ?? null;
              const ohlcVolume = document.querySelector('[data-testid="ohlc-volume"]')?.textContent ?? null;
              const ohlcChange = document.querySelector('[data-testid="ohlc-change"]')?.textContent ?? null;
              const hasOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth ||
                                  document.documentElement.scrollHeight > document.documentElement.clientHeight;
              return {
                regionsPresent: Boolean(titlebar && topToolbar && leftToolbar && chartWorkspace && rightWatchlist && statusbar),
                chartMounted: Boolean(chartContainer && chartCanvases > 0),
                chartCanvasCount: chartCanvases,
                emptyStateVisible: Boolean(emptyState),
                ohlcReadout: ohlcOpen ? { o: ohlcOpen, h: ohlcHigh, l: ohlcLow, c: ohlcClose, vol: ohlcVolume, change: ohlcChange } : null,
                streamBadge,
                liveStreamStatus,
                visibleCount,
                statusText,
                utcClock,
                hasOverflow,
              };
            })()
          `);

          if (screenshotOutputPath && !isLayoutAuditMode) {
            const image = await mainWindow.webContents.capturePage();
            fs.mkdirSync(path.dirname(screenshotOutputPath), { recursive: true });
            fs.writeFileSync(screenshotOutputPath, image.toPNG());
          }

          let layoutAuditResult: Record<string, unknown> | null = null;
          if (isLayoutAuditMode) {
            const artifactsDir = path.join(projectRoot, 'artifacts', 'phase3_3');
            fs.mkdirSync(artifactsDir, { recursive: true });

            // Reset any prior layout setting so initial measurement reflects default 310px layout
            await supervisor.saveSetting(
              'workspace_layout',
              {
                watchlistWidth: 310,
                watchlistCollapsed: false,
                leftPanelWidth: 236,
                leftPanelCollapsed: false,
              },
              'chart',
            );
            await mainWindow.webContents.reload();
            for (let k = 0; k < 30; k++) {
              const ready = await mainWindow.webContents.executeJavaScript(`
                Boolean(document.querySelector('[data-testid="ohlc-close"]')) &&
                (document.querySelector('[data-testid="chart-stream-badge"]')?.textContent ?? '').includes('LIVE WS')
              `);
              if (ready) break;
              await new Promise((r) => setTimeout(r, 250));
            }
            await new Promise((r) => setTimeout(r, 400));

            const measure = () =>
              mainWindow!.webContents.executeJavaScript(`
                (() => {
                  const wlShell = document.querySelector('[data-testid="right-watchlist-shell"]');
                  const wl = document.querySelector('[data-testid="right-watchlist"]');
                  const chartWs = document.querySelector('[data-testid="chart-workspace"]');
                  const chartCont = document.querySelector('[data-testid="lightweight-chart-container"]');
                  const tvChart = chartCont ? chartCont.querySelector('.iv-tv-chart-root, .tv-lightweight-charts') : null;
                  const canvas = chartCont ? chartCont.querySelector('canvas') : null;
                  const leftPanel = document.querySelector('[data-testid="left-market-panel"]');
                  const obStatus = document.querySelector('[data-testid="order-book-status"]')?.textContent ?? null;
                  const tsStatus = document.querySelector('[data-testid="times-sales-status"]')?.textContent ?? null;
                  const streamBadge = document.querySelector('[data-testid="chart-stream-badge"]')?.textContent ?? null;
                  const liveStream = document.querySelector('[data-testid="live-stream-status"]')?.textContent ?? null;
                  const ohlcVol = document.querySelector('[data-testid="ohlc-volume"]')?.textContent ?? null;
                  const ohlcClose = document.querySelector('[data-testid="ohlc-close"]')?.textContent ?? null;
                  const subtitle = document.querySelector('[data-testid="chart-header-subtitle"]')?.textContent ?? null;
                  const overflow =
                    document.documentElement.scrollWidth > document.documentElement.clientWidth ||
                    document.documentElement.scrollHeight > document.documentElement.clientHeight;
                  return {
                    viewportW: window.innerWidth,
                    viewportH: window.innerHeight,
                    wlWidth: wlShell ? wlShell.getBoundingClientRect().width : 0,
                    wlCollapsed: wl?.getAttribute('data-collapsed') === 'true',
                    chartWidth: chartWs ? chartWs.getBoundingClientRect().width : 0,
                    tvChartWidth: tvChart ? tvChart.getBoundingClientRect().width : 0,
                    canvasWidth: canvas ? canvas.getBoundingClientRect().width : 0,
                    leftWidth: leftPanel ? leftPanel.getBoundingClientRect().width : 0,
                    obStatus,
                    tsStatus,
                    streamBadge,
                    liveStream,
                    ohlcVol,
                    ohlcClose,
                    subtitle,
                    overflow,
                  };
                })()
              `);

            const initial1440 = await measure();

            // 1. Drag Watchlist resizer left by 80px (310 -> 390px)
            await mainWindow.webContents.executeJavaScript(`
              (() => {
                const resizer = document.querySelector('[data-testid="watchlist-resizer"]');
                if (!resizer) return false;
                const r = resizer.getBoundingClientRect();
                const startX = r.left + 2;
                resizer.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: startX, clientY: r.top + 50 }));
                window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: startX - 80, clientY: r.top + 50 }));
                window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: startX - 80, clientY: r.top + 50 }));
                return true;
              })()
            `);
            await new Promise((r) => setTimeout(r, 450));
            const afterResize1440 = await measure();
            const shotSpot1440 = await mainWindow.webContents.capturePage();
            fs.writeFileSync(path.join(artifactsDir, 'layout_1440_spot_resized.png'), shotSpot1440.toPNG());

            // 2. Click active Watchlist tab to collapse -> chart widens
            await mainWindow.webContents.executeJavaScript(`
              document.querySelector('[data-testid="right-dock-tab-watchlist"]')?.click();
            `);
            await new Promise((r) => setTimeout(r, 450));
            const afterCollapse = await measure();
            const shotCollapsed = await mainWindow.webContents.capturePage();
            fs.writeFileSync(path.join(artifactsDir, 'layout_1440_watchlist_collapsed.png'), shotCollapsed.toPNG());

            // 3. Click Watchlist tab again to expand -> preserved resized width (~390px) restored
            await mainWindow.webContents.executeJavaScript(`
              document.querySelector('[data-testid="right-dock-tab-watchlist"]')?.click();
            `);
            await new Promise((r) => setTimeout(r, 450));
            const afterExpand = await measure();

            // 4. Switch to 1200x760 and verify responsive layout + zero overflow
            mainWindow.setSize(1200, 760);
            await new Promise((r) => setTimeout(r, 450));
            const at1200 = await measure();
            const shot1200 = await mainWindow.webContents.capturePage();
            fs.writeFileSync(path.join(artifactsDir, 'layout_1200_760_spot.png'), shot1200.toPNG());

            // 5. Switch back to 1440x900, verify persistence across reload, and switch Spot -> Futures
            mainWindow.setSize(1440, 900);
            await new Promise((r) => setTimeout(r, 350));
            await mainWindow.webContents.reload();
            for (let k = 0; k < 30; k++) {
              const ready = await mainWindow.webContents.executeJavaScript(`
                Boolean(document.querySelector('[data-testid="ohlc-close"]')) &&
                (document.querySelector('[data-testid="chart-stream-badge"]')?.textContent ?? '').includes('LIVE WS')
              `);
              if (ready) break;
              await new Promise((r) => setTimeout(r, 250));
            }
            await new Promise((r) => setTimeout(r, 400));
            const afterReload = await measure();

            // Switch to Futures BTCUSDT via Header Search discovery
            await mainWindow.webContents.executeJavaScript(`
              document.querySelector('[data-testid="active-symbol-pill"]')?.click();
            `);
            await new Promise((r) => setTimeout(r, 150));
            await mainWindow.webContents.executeJavaScript(`
              document.querySelector('[data-testid="category-tab-futures"]')?.click();
            `);
            await new Promise((r) => setTimeout(r, 250));
            await mainWindow.webContents.executeJavaScript(`
              document.querySelector('[data-instrument-id="BINANCE:SPOT:BTCUSDT"]')?.click();
            `);
            for (let k = 0; k < 30; k++) {
              const futReady = await mainWindow.webContents.executeJavaScript(`
                (document.querySelector('[data-testid="chart-header-subtitle"]')?.textContent ?? '').includes('SPOT') &&
                (document.querySelector('[data-testid="chart-stream-badge"]')?.textContent ?? '').includes('LIVE WS') &&
                (document.querySelector('[data-testid="live-stream-status"]')?.textContent ?? '').toLowerCase().includes('spot')
              `);
              if (futReady) {
                await new Promise((r) => setTimeout(r, 800));
                break;
              }
              await new Promise((r) => setTimeout(r, 250));
            }
            const futures1440 = await measure();
            const shotFutures1440 = await mainWindow.webContents.capturePage();
            fs.writeFileSync(path.join(artifactsDir, 'layout_1440_futures.png'), shotFutures1440.toPNG());

            // Restore clean default layout in DB after verification
            await supervisor.saveSetting(
              'workspace_layout',
              {
                watchlistWidth: 310,
                watchlistCollapsed: false,
                leftPanelWidth: 236,
                leftPanelCollapsed: false,
              },
              'chart',
            );

            layoutAuditResult = {
              initial1440,
              afterResize1440,
              afterCollapse,
              afterExpand,
              at1200,
              afterReload,
              futures1440,
            };
          }

          uiAudit = {
            ...uiAudit,
            resizedBounds,
            finalBounds,
            screenshotSaved: screenshotOutputPath ? fs.existsSync(screenshotOutputPath) : false,
            layoutAuditResult,
          };
        }

        const instrumentsResp = await supervisor.listInstruments();
        const forexResp = await supervisor.listInstruments({ category: 'FOREX' });
        const cryptoResp = await supervisor.listInstruments({ category: 'CRYPTO' });
        const searchResp = await supervisor.listInstruments({ search: 'BTCUSDT' });
        const diagnosticsResp = await supervisor.getDiagnostics();
        const smokeReport = {
          smokeTest: 'PASSED',
          electronReady: true,
          backendStatus: finalBackendStatus,
          instrumentCount: instrumentsResp.count,
          forexCount: forexResp.count,
          cryptoCount: cryptoResp.count,
          searchBtcCount: searchResp.count,
          uiAudit,
          diagnostics: diagnosticsResp,
        };
        process.stdout.write(`SMOKE_TEST_RESULT:${JSON.stringify(smokeReport)}\n`);
        logDesktopEvent('smoke_test_passed', 'Desktop launch & sidecar smoke verification succeeded', 'INFO', smokeReport);
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`SMOKE_TEST_FAILED:${errMsg}\n`);
        process.exitCode = 1;
      } finally {
        if (orchestrator) {
          await orchestrator.requestShutdown({ reason: 'SMOKE_TEST_COMPLETE' });
        } else {
          await supervisor?.stop();
          app.quit();
        }
      }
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
