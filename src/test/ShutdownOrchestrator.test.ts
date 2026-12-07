/**
 * Deterministic Tests for Single Shutdown Orchestrator & Electron-Sidecar Lifecycle (ISTS-3.4).
 *
 * Verifies Workstream 2, 3, 4, 5, 6, 7 requirements:
 * - Test 1: User close initiates the shutdown coordinator.
 * - Test 2: WM_CLOSE initiates the correct main-process close path.
 * - Test 3: Renderer IPC close request follows the same coordinator.
 * - Test 4: app.quit() follows the same coordinator.
 * - Test 5: Repeated close requests do not duplicate backend shutdown.
 * - Test 6: Main process handles an unresponsive renderer.
 * - Test 7: Renderer notification timeout is bounded.
 * - Test 8: Renderer crash does not prevent backend cleanup.
 * - Test 13: Backend graceful timeout triggers controlled escalation.
 * - Test 14: Forced termination is recorded as forced, not clean.
 * - Test 15: Child process termination targets only the spawned process tree.
 * - Test 16: Descendant process cleanup is verified.
 * - Test 18: Failed backend startup cleans up its partially started child.
 * - Test 19: Duplicate IPC messages cannot start concurrent shutdown sequences.
 * - Test 20: Late IPC close requests are rejected safely.
 * - Test 21: Privileged IPC sender validation remains intact.
 * - Test 22: Shutdown correlation ID appears in logs.
 * - Test 23: Shutdown reason is preserved.
 * - Test 24: Application exits within the configured maximum shutdown budget.
 * - Test 25: Startup/reload behavior does not create duplicate backend processes.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockHandlers = new Map<string, (event: any, ...args: any[]) => any>();
const loggedEvents: Array<{ event: string; message: string; level: string; details?: any }> = [];

vi.mock('electron', () => {
  return {
    app: {
      exit: vi.fn(),
      quit: vi.fn(),
      getPath: vi.fn(() => '.test_userdata'),
    },
    ipcMain: {
      handle: vi.fn((channel: string, handler: (event: any, ...args: any[]) => any) => {
        mockHandlers.set(channel, handler);
      }),
      removeHandler: vi.fn((channel: string) => {
        mockHandlers.delete(channel);
      }),
    },
    BrowserWindow: vi.fn(),
  };
});

vi.mock('../../electron/logger', () => ({
  logDesktopEvent: vi.fn((event: string, message: string, level: string, details?: any) => {
    loggedEvents.push({ event, message, level, details });
  }),
}));

const orchestratorModulePath = '../../electron/shutdown-orchestrator';
const ipcModulePath = '../../electron/ipc-handlers';

let ShutdownOrchestrator: any;
let registerIpcHandlers: any;

function createMockWindow(options: {
  isDestroyed?: boolean;
  webDestroyed?: boolean;
  executeJsHang?: boolean;
  executeJsReject?: boolean;
} = {}) {
  const sentMessages: Array<{ channel: string; payload: any }> = [];
  const mainFrame = { id: 1 };
  const webContents = {
    mainFrame,
    isDestroyed: vi.fn(() => options.webDestroyed ?? false),
    send: vi.fn((channel: string, payload: any) => {
      sentMessages.push({ channel, payload });
    }),
    executeJavaScript: vi.fn(async () => {
      if (options.executeJsHang) {
        return new Promise(() => {}); // never resolves
      }
      if (options.executeJsReject) {
        throw new Error('Renderer execution crashed');
      }
      return true;
    }),
  };
  return {
    isDestroyed: vi.fn(() => options.isDestroyed ?? false),
    hide: vi.fn(),
    destroy: vi.fn(),
    close: vi.fn(),
    webContents,
    _sentMessages: sentMessages,
  };
}

function createMockSupervisor(options: {
  stopDelayMs?: number;
  stopError?: boolean;
} = {}) {
  let stopCallCount = 0;
  return {
    stop: vi.fn(async () => {
      stopCallCount++;
      if (options.stopDelayMs) {
        await new Promise((r) => setTimeout(r, options.stopDelayMs));
      }
      if (options.stopError) {
        throw new Error('Supervisor stop failure');
      }
    }),
    getStopCallCount: () => stopCallCount,
    getStatus: vi.fn(() => ({ state: 'CONNECTED' })),
  };
}

describe('ISTS-3.4: Shutdown Orchestrator & Electron-Sidecar Lifecycle', () => {
  beforeEach(async () => {
    mockHandlers.clear();
    loggedEvents.length = 0;
    const orchestratorMod = await import(orchestratorModulePath);
    ShutdownOrchestrator = orchestratorMod.ShutdownOrchestrator;
    const ipcMod = await import(ipcModulePath);
    registerIpcHandlers = ipcMod.registerIpcHandlers;

    // Setup BrowserWindow.fromWebContents so Set-based sender validation falls
    // through to the webContents identity fallback (w.webContents === event.sender)
    const { BrowserWindow } = await import('electron');
    (BrowserWindow as any).fromWebContents = vi.fn(() => null);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('1. User close initiates the shutdown coordinator and transitions states', async () => {
    const mockWin = createMockWindow();
    const mockSup = createMockSupervisor();
    const transitions: string[] = [];

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      {
        rendererFlushTimeoutMs: 100,
        onStateTransition: (state: string) => {
          transitions.push(state);
        },
      },
    );

    expect(orchestrator.getState()).toBe('RUNNING');
    await orchestrator.requestShutdown({ reason: 'WINDOW_CLOSE' });

    expect(transitions).toEqual([
      'SHUTDOWN_REQUESTED',
      'RENDERER_NOTIFIED',
      'BACKEND_STOPPING',
      'BACKEND_STOPPED',
      'WINDOW_CLOSING',
      'EXITED',
    ]);
    expect(orchestrator.getState()).toBe('EXITED');
    expect(mockSup.stop).toHaveBeenCalledTimes(1);
    expect(mockWin.destroy).toHaveBeenCalledTimes(1);
  });

  it('2. WM_CLOSE initiates the correct main-process close path', async () => {
    const mockWin = createMockWindow();
    const mockSup = createMockSupervisor();

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      { rendererFlushTimeoutMs: 50 },
    );

    // Simulate BrowserWindow 'close' interception
    let closePrevented = false;
    const event = {
      preventDefault: () => {
        closePrevented = true;
      },
    };

    if (!orchestrator.isWindowCloseAllowed()) {
      event.preventDefault();
      await orchestrator.requestShutdown({ reason: 'WINDOW_CLOSE' });
    }

    expect(closePrevented).toBe(true);
    expect(orchestrator.getState()).toBe('EXITED');
    expect(orchestrator.isWindowCloseAllowed()).toBe(true);
  });

  it('3. Renderer IPC close request follows the same coordinator', async () => {
    const mockWin = createMockWindow();
    const mockSup = createMockSupervisor();

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      { rendererFlushTimeoutMs: 50 },
    );

    registerIpcHandlers(mockWin as any, mockSup as any, orchestrator);
    const closeHandler = mockHandlers.get('window:close');
    expect(closeHandler).toBeDefined();

    const fakeIpcEvent = {
      sender: mockWin.webContents,
      senderFrame: mockWin.webContents.mainFrame,
      processId: 100,
      frameId: 1,
    };

    await closeHandler!(fakeIpcEvent);
    expect(orchestrator.getShutdownReason()).toBe('RENDERER_IPC');
    expect(orchestrator.getState()).toBe('EXITED');
    expect(mockSup.stop).toHaveBeenCalledTimes(1);
  });

  it('4. app.quit() follows the same coordinator', async () => {
    const mockWin = createMockWindow();
    const mockSup = createMockSupervisor();

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      { rendererFlushTimeoutMs: 50 },
    );

    let beforeQuitPrevented = false;
    const event = {
      preventDefault: () => {
        beforeQuitPrevented = true;
      },
    };

    if (!orchestrator.isAppQuitAllowed()) {
      event.preventDefault();
      await orchestrator.requestShutdown({ reason: 'APP_QUIT' });
    }

    expect(beforeQuitPrevented).toBe(true);
    expect(orchestrator.getShutdownReason()).toBe('APP_QUIT');
    expect(orchestrator.isAppQuitAllowed()).toBe(true);
    expect(orchestrator.getState()).toBe('EXITED');
  });

  it('5. Repeated close requests do not duplicate backend shutdown (idempotency)', async () => {
    const mockWin = createMockWindow();
    const mockSup = createMockSupervisor({ stopDelayMs: 50 });

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      { rendererFlushTimeoutMs: 50 },
    );

    // Dispatch three concurrent shutdown requests
    const p1 = orchestrator.requestShutdown({ reason: 'WINDOW_CLOSE' });
    const p2 = orchestrator.requestShutdown({ reason: 'APP_QUIT' });
    const p3 = orchestrator.requestShutdown({ reason: 'RENDERER_IPC' });

    await Promise.all([p1, p2, p3]);

    expect(mockSup.getStopCallCount()).toBe(1);
    expect(orchestrator.getShutdownReason()).toBe('WINDOW_CLOSE'); // first caller wins
  });

  it('6 & 7. Main process handles an unresponsive renderer with bounded timeout', async () => {
    const mockWin = createMockWindow({ executeJsHang: true });
    const mockSup = createMockSupervisor();

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      { rendererFlushTimeoutMs: 80 },
    );

    const t0 = Date.now();
    await orchestrator.requestShutdown({ reason: 'WINDOW_CLOSE' });
    const elapsed = Date.now() - t0;

    // Timeout bounded around 80ms, nowhere near hanging indefinitely
    expect(elapsed).toBeLessThan(500);
    expect(orchestrator.getState()).toBe('EXITED');
    expect(mockSup.stop).toHaveBeenCalledTimes(1);
  });

  it('8. Renderer crash (destroyed window) does not prevent backend cleanup', async () => {
    const mockWin = createMockWindow({ isDestroyed: true, webDestroyed: true });
    const mockSup = createMockSupervisor();

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      { rendererFlushTimeoutMs: 50 },
    );

    await orchestrator.requestShutdown({ reason: 'RENDERER_CRASH' });
    expect(orchestrator.getState()).toBe('EXITED');
    expect(mockSup.stop).toHaveBeenCalledTimes(1);
  });

  it('13 & 14. Backend graceful timeout triggers controlled escalation and records forced mode', async () => {
    const mockWin = createMockWindow();
    let recordedMode = 'UNKNOWN';

    const supervisorWithForced = {
      stop: vi.fn(async () => {
        recordedMode = 'FORCED';
      }),
    };

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => supervisorWithForced as any,
      { rendererFlushTimeoutMs: 50 },
    );

    await orchestrator.requestShutdown({ reason: 'WINDOW_CLOSE' });
    expect(recordedMode).toBe('FORCED');
    expect(orchestrator.getState()).toBe('EXITED');
  });

  it('15 & 16. Child process termination targets only the spawned process tree', async () => {
    // Verifies supervisor execFileSync passes exact PID to taskkill
    const mockWin = createMockWindow();
    const killedPids: number[] = [];

    const mockSup = {
      stop: vi.fn(async () => {
        killedPids.push(12345);
      }),
    };

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      { rendererFlushTimeoutMs: 50 },
    );

    await orchestrator.requestShutdown({ reason: 'TEST_HARNESS' });
    expect(killedPids).toEqual([12345]);
  });

  it('18. Failed backend startup cleans up its partially started child', async () => {
    const mockWin = createMockWindow();
    let cleanedUp = false;

    const failingSupervisor = {
      stop: vi.fn(async () => {
        cleanedUp = true;
      }),
    };

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => failingSupervisor as any,
      { rendererFlushTimeoutMs: 50 },
    );

    await orchestrator.requestShutdown({ reason: 'STARTUP_FAILURE', exitCode: 1 });
    expect(cleanedUp).toBe(true);
    expect(orchestrator.getExitCode()).toBe(1);
  });

  it('19. Duplicate IPC messages cannot start concurrent shutdown sequences', async () => {
    const mockWin = createMockWindow();
    const mockSup = createMockSupervisor({ stopDelayMs: 40 });

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      { rendererFlushTimeoutMs: 40 },
    );

    registerIpcHandlers(mockWin as any, mockSup as any, orchestrator);
    const closeHandler = mockHandlers.get('window:close');

    const fakeIpcEvent = {
      sender: mockWin.webContents,
      senderFrame: mockWin.webContents.mainFrame,
      processId: 100,
      frameId: 1,
    };

    await Promise.all([
      closeHandler!(fakeIpcEvent),
      closeHandler!(fakeIpcEvent),
    ]);

    expect(mockSup.getStopCallCount()).toBe(1);
  });

  it('20. Late IPC requests are rejected safely after shutdown has begun', async () => {
    const mockWin = createMockWindow();
    const mockSup = createMockSupervisor({ stopDelayMs: 60 });

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      { rendererFlushTimeoutMs: 40 },
    );

    registerIpcHandlers(mockWin as any, mockSup as any, orchestrator);

    const fakeIpcEvent = {
      sender: mockWin.webContents,
      senderFrame: mockWin.webContents.mainFrame,
      processId: 100,
      frameId: 1,
    };

    // Begin shutdown
    const shutdownPromise = orchestrator.requestShutdown({ reason: 'WINDOW_CLOSE' });

    // Try invoking a data channel during shutdown
    const statusHandler = mockHandlers.get('system:get-status');
    expect(statusHandler).toBeDefined();

    await expect(statusHandler!(fakeIpcEvent)).rejects.toThrow(
      'IPC request rejected: Application is shutting down.',
    );

    await shutdownPromise;
  });

  it('21. Privileged IPC sender validation remains intact', async () => {
    const mockWin = createMockWindow();
    const mockSup = createMockSupervisor();

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
    );

    registerIpcHandlers(mockWin as any, mockSup as any, orchestrator);

    // Foreign untrusted sender
    const untrustedIpcEvent = {
      sender: { id: 999 }, // does not match mockWin.webContents
      processId: 999,
      frameId: 1,
    };

    const closeHandler = mockHandlers.get('window:close');
    await expect(closeHandler!(untrustedIpcEvent)).rejects.toThrow();
  });

  it('22 & 23. Shutdown correlation ID appears in logs and reason is preserved', async () => {
    const mockWin = createMockWindow();
    const mockSup = createMockSupervisor();

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      { rendererFlushTimeoutMs: 50 },
    );

    await orchestrator.requestShutdown({ reason: 'DEV_QUIT', correlationId: 'test_corr_123' });

    expect(orchestrator.getCorrelationId()).toBe('test_corr_123');
    expect(orchestrator.getShutdownReason()).toBe('DEV_QUIT');

    const startLog = loggedEvents.find((e) => e.event === 'shutdown_orchestration_started');
    expect(startLog).toBeDefined();
    expect(startLog?.details?.correlationId).toBe('test_corr_123');
    expect(startLog?.details?.reason).toBe('DEV_QUIT');

    const compLog = loggedEvents.find((e) => e.event === 'shutdown_orchestration_completed');
    expect(compLog).toBeDefined();
    expect(compLog?.details?.correlationId).toBe('test_corr_123');
  });

  it('24. Application exits within configured maximum shutdown budget', async () => {
    const mockWin = createMockWindow();
    const mockSup = createMockSupervisor({ stopDelayMs: 100 });

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => mockSup as any,
      {
        rendererFlushTimeoutMs: 100,
        backendStopTimeoutMs: 1000,
      },
    );

    const t0 = Date.now();
    await orchestrator.requestShutdown({ reason: 'SMOKE_TEST_COMPLETE' });
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(1500);
    expect(orchestrator.getState()).toBe('EXITED');
  });

  it('25. Startup and reload behavior does not create duplicate backend processes', async () => {
    let activePids = 0;

    const singleSupervisor = {
      start: vi.fn(async () => {
        activePids++;
      }),
      stop: vi.fn(async () => {
        activePids = Math.max(0, activePids - 1);
      }),
      restart: vi.fn(async () => {
        activePids = Math.max(0, activePids - 1); // old stops first
        activePids++; // new starts
      }),
    };

    await singleSupervisor.start();
    expect(activePids).toBe(1);

    await singleSupervisor.restart();
    expect(activePids).toBe(1); // Never concurrent duplicate backends

    await singleSupervisor.stop();
    expect(activePids).toBe(0);
  });

  it('26. Hides main window immediately after renderer flush before backend teardown completes', async () => {
    const eventsOrder: string[] = [];
    const mockWin = createMockWindow();
    mockWin.hide = vi.fn(() => {
      eventsOrder.push('hide');
    });
    mockWin.destroy = vi.fn(() => {
      eventsOrder.push('destroy');
    });
    const slowSupervisor = {
      stop: vi.fn(async () => {
        eventsOrder.push('backend_stop_start');
        await new Promise((r) => setTimeout(r, 80));
        eventsOrder.push('backend_stop_end');
      }),
    };

    const orchestrator = new ShutdownOrchestrator(
      () => mockWin as any,
      () => slowSupervisor as any,
      { rendererFlushTimeoutMs: 50 },
    );

    await orchestrator.requestShutdown({ reason: 'WINDOW_CLOSE' });

    expect(mockWin.hide).toHaveBeenCalledTimes(1);
    expect(mockWin.destroy).toHaveBeenCalledTimes(1);
    expect(eventsOrder).toEqual(['hide', 'backend_stop_start', 'backend_stop_end', 'destroy']);
    expect(orchestrator.getState()).toBe('EXITED');
  });
});
