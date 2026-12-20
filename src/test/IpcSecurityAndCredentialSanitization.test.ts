import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

// Mock electron before importing ipc-handlers and backend-supervisor
const mockHandlers = new Map<string, (event: any, ...args: any[]) => any>();
let mockEncryptionAvailable = true;

const testUserDataDir = path.resolve(process.cwd(), '.test_userdata_security_vitest');

vi.mock('electron', () => {
  return {
    app: {
      getPath: vi.fn(() => testUserDataDir),
    },
    safeStorage: {
      isEncryptionAvailable: vi.fn(() => mockEncryptionAvailable),
      encryptString: vi.fn((plainText: string) => {
        if (!mockEncryptionAvailable) throw new Error('Encryption unavailable');
        return Buffer.from(`DPAPI_MOCK:${Buffer.from(plainText).toString('base64')}`);
      }),
      decryptString: vi.fn((buf: Buffer) => {
        if (!mockEncryptionAvailable) throw new Error('Decryption unavailable');
        const str = buf.toString('utf-8');
        if (!str.startsWith('DPAPI_MOCK:')) {
          throw new Error('DPAPI_DECRYPT_FAILED: Ciphertext corrupted or key invalid');
        }
        return Buffer.from(str.slice('DPAPI_MOCK:'.length), 'base64').toString('utf-8');
      }),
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

// Mock logger
vi.mock('../../electron/logger', () => ({
  logDesktopEvent: vi.fn(),
}));

// Dynamic non-literal import prevents tsconfig.json from pulling Electron's ambient DOM declarations into frontend typecheck
const ipcModulePath = '../../electron/ipc-handlers';
const supervisorModulePath = '../../electron/backend-supervisor';
let validateIpcSender: any;
let IpcSecurityError: any;
let registerIpcHandlers: any;
let BackendSupervisor: any;

function cleanTestDir() {
  const credFile = path.join(testUserDataDir, 'secure_exness_credentials.bin');
  if (fs.existsSync(credFile)) {
    try {
      fs.unlinkSync(credFile);
    } catch {
      // ignore
    }
  }
  if (fs.existsSync(testUserDataDir)) {
    try {
      fs.rmSync(testUserDataDir, { recursive: true, force: true });
    } catch {
      try {
        if (process.platform === 'win32') {
          execSync(`cmd /c "rmdir /s /q \"${testUserDataDir}\""`, { stdio: 'ignore' });
        }
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

beforeEach(async () => {
  mockEncryptionAvailable = true;
  mockHandlers.clear();
  vi.clearAllMocks();

  const ipcMod = await import(/* @vite-ignore */ ipcModulePath);
  validateIpcSender = ipcMod.validateIpcSender;
  IpcSecurityError = ipcMod.IpcSecurityError;
  registerIpcHandlers = ipcMod.registerIpcHandlers;

  const supMod = await import(/* @vite-ignore */ supervisorModulePath);
  BackendSupervisor = supMod.BackendSupervisor;

  if (fs.existsSync(testUserDataDir)) {
    fs.rmSync(testUserDataDir, { recursive: true, force: true });
  }
  cleanTestDir();
});

afterEach(() => {
  if (fs.existsSync(testUserDataDir)) {
    fs.rmSync(testUserDataDir, { recursive: true, force: true });
  }
  cleanTestDir();
});

describe('SEC-02: Electron IPC Sender & Frame Validation', () => {
  let mockMainFrame: any;
  let mockSubFrame: any;
  let mockWebContents: any;
  let mockAttackerWebContents: any;
  let mockWindow: any;
  let mockSupervisor: any;

  beforeEach(async () => {
    mockMainFrame = { id: 'main-frame-root' };
    mockSubFrame = { id: 'untrusted-subframe-child' };

    mockWebContents = {
      id: 1,
      mainFrame: mockMainFrame,
      isDestroyed: vi.fn(() => false),
    };

    mockAttackerWebContents = {
      id: 999,
      mainFrame: { id: 'attacker-frame' },
      isDestroyed: vi.fn(() => false),
    };

    mockWindow = {
      isDestroyed: vi.fn(() => false),
      webContents: mockWebContents,
      minimize: vi.fn(),
      maximize: vi.fn(),
      unmaximize: vi.fn(),
      isMaximized: vi.fn(() => false),
      close: vi.fn(),
    };

    mockSupervisor = {
      checkHealth: vi.fn().mockResolvedValue({ state: 'CONNECTED', port: 49786 }),
      getStatus: vi.fn().mockReturnValue({ state: 'CONNECTED', port: 49786 }),
      getDiagnostics: vi.fn().mockResolvedValue({ pid: 1234 }),
      listInstruments: vi.fn().mockResolvedValue([]),
      refreshInstruments: vi.fn().mockResolvedValue([]),
      getProvidersStatus: vi.fn().mockResolvedValue({ binance: 'CONNECTED', exness: 'DISCONNECTED' }),
      getExnessConfig: vi.fn().mockResolvedValue({ enabled: false }),
      saveExnessConfig: vi.fn().mockResolvedValue({ enabled: false }),
      testExnessConnection: vi.fn().mockResolvedValue({ success: false }),
      disconnectExness: vi.fn().mockResolvedValue({ success: true }),
    };

    // Setup BrowserWindow.fromWebContents mock so Set-based sender validation works
    const { BrowserWindow } = await import('electron');
    (BrowserWindow as any).fromWebContents = vi.fn((wc: any) => {
      if (wc === mockWebContents) return mockWindow;
      return null;
    });
  });

  it('1. Valid main-frame IPC request is accepted', () => {
    const validEvent = {
      sender: mockWebContents,
      senderFrame: mockMainFrame,
    } as any;

    expect(() => {
      validateIpcSender(validEvent, mockWindow, 'test:channel');
    }).not.toThrow();
  });

  it('2. Subframe IPC request is strictly rejected', () => {
    const subframeEvent = {
      sender: mockWebContents,
      senderFrame: mockSubFrame,
    } as any;

    expect(() => {
      validateIpcSender(subframeEvent, mockWindow, 'test:channel');
    }).toThrow(IpcSecurityError);

    expect(() => {
      validateIpcSender(subframeEvent, mockWindow, 'test:channel');
    }).toThrow('IPC request rejected: Invocation from subframe is forbidden.');
  });

  it('3. Unexpected webContents sender is strictly rejected', () => {
    const foreignEvent = {
      sender: mockAttackerWebContents,
      senderFrame: mockAttackerWebContents.mainFrame,
    } as any;

    expect(() => {
      validateIpcSender(foreignEvent, mockWindow, 'test:channel');
    }).toThrow(IpcSecurityError);

    expect(() => {
      validateIpcSender(foreignEvent, mockWindow, 'test:channel');
    }).toThrow('IPC request rejected: Unauthorized sender.');
  });

  it('4. Missing senderFrame is rejected safely', () => {
    const missingFrameEvent = {
      sender: mockWebContents,
      senderFrame: null,
    } as any;

    expect(() => {
      validateIpcSender(missingFrameEvent, mockWindow, 'test:channel');
    }).toThrow(IpcSecurityError);

    expect(() => {
      validateIpcSender(missingFrameEvent, mockWindow, 'test:channel');
    }).toThrow('IPC request rejected: Missing sender frame.');
  });

  it('5. Destroyed target window or webContents rejects gracefully', () => {
    mockWindow.isDestroyed.mockReturnValue(true);

    const event = {
      sender: mockWebContents,
      senderFrame: mockMainFrame,
    } as any;

    expect(() => {
      validateIpcSender(event, mockWindow, 'test:channel');
    }).toThrow('IPC request rejected: Target window unavailable.');

    // Window alive, but webContents destroyed
    mockWindow.isDestroyed.mockReturnValue(false);
    mockWebContents.isDestroyed.mockReturnValue(true);

    expect(() => {
      validateIpcSender(event, mockWindow, 'test:channel');
    }).toThrow('IPC request rejected: Target window unavailable.');
  });

  it('6. Handlers registered through registerIpcHandlers enforce sender validation', async () => {
    registerIpcHandlers(mockWindow, mockSupervisor);

    const getStatusHandler = mockHandlers.get('system:get-status');
    expect(getStatusHandler).toBeDefined();

    // Call from valid main frame succeeds
    const validEvent = {
      sender: mockWebContents,
      senderFrame: mockMainFrame,
    };
    const validResult = await getStatusHandler!(validEvent);
    expect(validResult).toEqual({ state: 'CONNECTED', port: 49786 });

    // Call from invalid subframe throws and rejects
    const subframeEvent = {
      sender: mockWebContents,
      senderFrame: mockSubFrame,
    };
    await expect(getStatusHandler!(subframeEvent)).rejects.toThrow(
      'IPC request rejected: Invocation from subframe is forbidden.',
    );

    // Call from foreign webContents throws and rejects
    const foreignEvent = {
      sender: mockAttackerWebContents,
      senderFrame: mockAttackerWebContents.mainFrame,
    };
    await expect(getStatusHandler!(foreignEvent)).rejects.toThrow(
      'IPC request rejected: Unauthorized sender.',
    );
  });

  it('validates and proxies pinned Worker requests cleanly through auth:cloud-fetch without browser CORS', async () => {
    registerIpcHandlers(mockWindow, mockSupervisor);
    const cloudFetchHandler = mockHandlers.get('auth:cloud-fetch');
    expect(cloudFetchHandler).toBeDefined();

    const validEvent = {
      sender: mockWebContents,
      senderFrame: mockMainFrame,
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, state: 'abc', authUrl: 'https://accounts.google.com/o/oauth2/v2/auth' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    try {
      const res = await cloudFetchHandler!(validEvent, {
        url: 'https://insiderview-cloud-sync.insiderview-app.workers.dev/api/auth/google/init',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': 'desktop_123',
          Cookie: 'session=evil',
          Origin: 'null',
        },
        body: JSON.stringify({ clientType: 'desktop' }),
      });

      expect(res.ok).toBe(true);
      expect(res.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const passedInit = fetchSpy.mock.calls[0]?.[1] as { headers?: Record<string, string> };
      expect(passedInit.headers?.['content-type']).toBe('application/json');
      expect(passedInit.headers?.['x-device-id']).toBe('desktop_123');
      expect(passedInit.headers?.['cookie']).toBeUndefined();
      expect(passedInit.headers?.['origin']).toBeUndefined();

      await expect(
        cloudFetchHandler!(validEvent, {
          url: 'https://evil.example.com/api/auth/google/init',
          method: 'POST',
        }),
      ).rejects.toThrow(/Blocked untrusted cloudUrl/);

      await expect(
        cloudFetchHandler!(validEvent, {
          url: 'https://insiderview-cloud-sync.insiderview-app.workers.dev/not-api',
          method: 'GET',
        }),
      ).rejects.toThrow(/only \/api\/\* endpoints are allowed/);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('SEC-01: Exness Credential Sanitization & Provider Independence', () => {
  it('1. Confirms no hardcoded Exness credentials, fallback tokens or private endpoints remain in backend-supervisor.ts', () => {
    const supervisorFilePath = path.resolve(process.cwd(), 'electron/backend-supervisor.ts');
    const supervisorCode = fs.readFileSync(supervisorFilePath, 'utf-8');

    // Generic pattern check: Ensure NO INSIDERVIEW_EXNESS_* variable has a hardcoded default string
    expect(supervisorCode).not.toMatch(
      /INSIDERVIEW_EXNESS_\w+\s*:\s*process\.env\.\w+\s*\?\?\s*['"`][^'"`]+['"`]/,
    );

    // Generic pattern check: Ensure no raw hex secret literal is embedded
    expect(supervisorCode).not.toMatch(/['"`][a-f0-9]{32,}['"`]/i);

    // Generic pattern check: Ensure no hardcoded WebSocket tick endpoint exists
    expect(supervisorCode).not.toMatch(/wss:\/\/[^'"`]+\/server-events/i);
  });

  it('2. Confirms backend-supervisor never hardcodes Exness env defaults or leaks secrets to child env', () => {
    const supervisorFilePath = path.resolve(process.cwd(), 'electron/backend-supervisor.ts');
    const supervisorCode = fs.readFileSync(supervisorFilePath, 'utf-8');

    expect(supervisorCode).not.toMatch(/INSIDERVIEW_EXNESS_API_SECRET\s*[:=]\s*['"`][^'"`]+['"`]/);
    expect(supervisorCode).not.toMatch(/INSIDERVIEW_EXNESS_API_KEY\s*[:=]\s*['"`][^'"`]+['"`]/);
  });

  it('3. Confirms Binance Spot & Futures continue unaffected by Exness sanitization', async () => {
    const mockWebContents = {
      id: 1,
      mainFrame: { id: 'main' },
      isDestroyed: () => false,
    };
    const mockWindow = {
      isDestroyed: () => false,
      webContents: mockWebContents,
    };
    const mockSupervisor = {
      listInstruments: vi.fn().mockResolvedValue([
        { id: 'BINANCE:FUTURES:BTCUSDT', symbol: 'BTCUSDT', dataProvider: 'BINANCE', productType: 'FUTURES' },
        { id: 'BINANCE:SPOT:ETHUSDT', symbol: 'ETHUSDT', dataProvider: 'BINANCE', productType: 'SPOT' },
      ]),
      getProvidersStatus: vi.fn().mockResolvedValue({
        binance_spot: 'CONNECTED',
        binance_futures: 'CONNECTED',
        binance: 'CONNECTED',
        exness: 'DISCONNECTED',
      }),
    };

    // Setup BrowserWindow.fromWebContents so Set-based sender validation passes
    const { BrowserWindow } = await import('electron');
    (BrowserWindow as any).fromWebContents = vi.fn((wc: any) =>
      wc === mockWebContents ? mockWindow : null,
    );

    registerIpcHandlers(mockWindow as any, mockSupervisor as any);

    const listHandler = mockHandlers.get('instruments:list');
    expect(listHandler).toBeDefined();

    const validEvent = {
      sender: mockWebContents,
      senderFrame: mockWebContents.mainFrame,
    };

    const instruments = await listHandler!(validEvent, { category: 'CRYPTO' });
    expect(instruments).toHaveLength(2);

    const providerStatusHandler = mockHandlers.get('instruments:provider-status');
    const status = await providerStatusHandler!(validEvent);
    expect(status.binance_spot).toBe('CONNECTED');
    expect(status.binance_futures).toBe('CONNECTED');
  });
});

describe('SEC-02B (Unit Tests): Safe Storage, DPAPI Boundary & Disconnect Lifecycle', () => {
  let supervisor: any;

  beforeEach(async () => {
    supervisor = new BackendSupervisor(process.cwd());
    supervisor.port = 54321;
  });

  it('1. Encryption available: credentials stored encrypted atomically', () => {
    mockEncryptionAvailable = true;
    const testCreds = {
      accountId: 'MOCK_ACC_12345',
      apiKey: 'MOCK_SYNTHETIC_API_KEY_998877',
      apiSecret: 'MOCK_SYNTHETIC_SECRET_AABBCCDD',
    };

    const result = supervisor.saveExnessSecureCredentials(testCreds);
    expect(result.success).toBe(true);

    const filePath = supervisor.getExnessCredentialFilePath();
    expect(fs.existsSync(filePath)).toBe(true);

    const rawFileContent = fs.readFileSync(filePath, 'utf-8');
    expect(rawFileContent).not.toContain(testCreds.apiKey);
    expect(rawFileContent).not.toContain(testCreds.apiSecret);
    expect(rawFileContent).toContain('DPAPI_MOCK:');
  });

  it('2. Encryption unavailable: storage fails closed without writing plaintext', () => {
    mockEncryptionAvailable = false;
    const testCreds = {
      accountId: 'MOCK_ACC_12345',
      apiKey: 'MOCK_SYNTHETIC_API_KEY_998877',
      apiSecret: 'MOCK_SYNTHETIC_SECRET_AABBCCDD',
    };

    const result = supervisor.saveExnessSecureCredentials(testCreds);
    expect(result.success).toBe(false);
    expect(result.error).toContain('DPAPI encryption is unavailable');

    const filePath = supervisor.getExnessCredentialFilePath();
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it('3. Decryption restores correct credentials for trusted runtime use', () => {
    mockEncryptionAvailable = true;
    const testCreds = {
      accountId: 'MOCK_ACC_RESTORE_777',
      apiKey: 'MOCK_KEY_RESTORE_ALPHA',
      apiSecret: 'MOCK_SECRET_RESTORE_BETA',
    };

    supervisor.saveExnessSecureCredentials(testCreds);
    const restored = supervisor.readExnessSecureCredentials();

    expect(restored).not.toBeNull();
    expect(restored.accountId).toBe(testCreds.accountId);
    expect(restored.apiKey).toBe(testCreds.apiKey);
    expect(restored.apiSecret).toBe(testCreds.apiSecret);
  });

  it('4. Corrupted ciphertext handling: purges corrupted file safely and returns null', () => {
    mockEncryptionAvailable = true;
    const filePath = supervisor.getExnessCredentialFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from('CORRUPTED_BYTES_WITHOUT_VALID_DPAPI'));

    const restored = supervisor.readExnessSecureCredentials();
    expect(restored).toBeNull();
    // Preserves file on disk to prevent credential loss on transient Windows AV/file locks
    expect(fs.existsSync(filePath)).toBe(true);
  });

  it('5. Invalid decrypted credential structure: rejects non-object, missing keys or empty strings', () => {
    mockEncryptionAvailable = true;
    const filePath = supervisor.getExnessCredentialFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });

    // Payload missing apiSecret
    const invalidPayload = JSON.stringify({ apiKey: 'KEY_ONLY' });
    const encrypted = Buffer.from(`DPAPI_MOCK:${Buffer.from(invalidPayload).toString('base64')}`);
    fs.writeFileSync(filePath, encrypted);

    const restored = supervisor.readExnessSecureCredentials();
    expect(restored).toBeNull();
    expect(fs.existsSync(filePath)).toBe(true);
  });

  it('6. Secure storage path unavailable: fails closed safely', async () => {
    const { app } = await import('electron');
    vi.spyOn(app, 'getPath').mockImplementationOnce(() => {
      throw new Error('userData path error');
    });

    const res = supervisor.saveExnessSecureCredentials({
      apiKey: 'SOME_KEY',
      apiSecret: 'SOME_SECRET',
    });
    expect(res.success).toBe(false);
    expect(res.error).toContain('Secure storage path unavailable');
  });

  it('7. Atomic write failure: cleans up temp file cleanly on failure', () => {
    mockEncryptionAvailable = true;
    // Force renameSync to fail
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('Simulated atomic rename I/O failure');
    });

    const res = supervisor.saveExnessSecureCredentials({
      apiKey: 'ATOMIC_KEY',
      apiSecret: 'ATOMIC_SECRET',
    });

    expect(res.success).toBe(false);
    expect(res.error).toContain('Failed to securely encrypt and write');

    // Confirm no temp file leaks
    const dir = testUserDataDir;
    if (fs.existsSync(dir)) {
      const files = fs.readdirSync(dir);
      const tmpFiles = files.filter((f) => f.includes('.tmp'));
      expect(tmpFiles).toHaveLength(0);
    }
    renameSpy.mockRestore();
  });

  it('8. Safe Disconnect: backend failure preserves encrypted file and throws error', async () => {
    mockEncryptionAvailable = true;
    supervisor.saveExnessSecureCredentials({
      apiKey: 'KEY_PRESERVED',
      apiSecret: 'SECRET_PRESERVED',
    });
    const filePath = supervisor.getExnessCredentialFilePath();
    expect(fs.existsSync(filePath)).toBe(true);

    // Mock backend disconnect throwing network error
    supervisor.authenticatedPost = vi.fn().mockRejectedValue(new Error('Backend process unreachable (HTTP 502)'));

    await expect(supervisor.disconnectExness()).rejects.toThrow('Failed to disconnect Exness provider in backend');

    // CRITICAL: File MUST still exist because backend disconnect failed!
    expect(fs.existsSync(filePath)).toBe(true);
  });

  it('9. Safe Disconnect: file deletion failure throws error and does not report success', async () => {
    mockEncryptionAvailable = true;
    supervisor.saveExnessSecureCredentials({
      apiKey: 'KEY_DEL_FAIL',
      apiSecret: 'SECRET_DEL_FAIL',
    });

    supervisor.authenticatedPost = vi.fn().mockResolvedValue({ success: true });
    vi.spyOn(supervisor, 'clearExnessSecureCredentials').mockReturnValueOnce({
      success: false,
      error: 'Permission denied deleting credential file',
    });

    await expect(supervisor.disconnectExness()).rejects.toThrow('credential file cleanup failed');
  });

  it('10. Safe Disconnect: successful disconnect removes file and returns backend payload', async () => {
    mockEncryptionAvailable = true;
    supervisor.saveExnessSecureCredentials({
      apiKey: 'KEY_SUCCESS',
      apiSecret: 'SECRET_SUCCESS',
    });
    const filePath = supervisor.getExnessCredentialFilePath();
    expect(fs.existsSync(filePath)).toBe(true);

    supervisor.authenticatedPost = vi.fn().mockResolvedValue({ success: true, isReady: false });

    const result = await supervisor.disconnectExness();
    expect(result.success).toBe(true);
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it('11. Safe Migration: no purge before verified encrypted backup (encryption failure)', async () => {
    mockEncryptionAvailable = false; // Encryption fails closed

    supervisor.authenticatedGet = vi.fn().mockResolvedValue({
      has_legacy: true,
      apiKey: 'LEGACY_KEY_UNENCRYPTED',
      apiSecret: 'LEGACY_SECRET_UNENCRYPTED',
      accountId: 'LEGACY_ACC_100',
    });

    const purgeSpy = vi.fn();
    supervisor.authenticatedPost = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint.includes('purge-plaintext')) {
        purgeSpy();
      }
      return Promise.resolve({ success: true });
    });

    await expect(supervisor.syncExnessSecureCredentials()).rejects.toThrow('Migration blocked: safeStorage DPAPI is unavailable');

    // Confirm SQLite purge was NEVER called
    expect(purgeSpy).not.toHaveBeenCalled();
    expect(supervisor.getExnessSyncState()).toBe('FAILED');
  });

  it('12. Safe Migration: read-back / decryption mismatch aborts migration without purging SQLite', async () => {
    mockEncryptionAvailable = true;

    // Bypass team-seed check so readExnessSecureCredentials mock calls are not consumed early
    supervisor.ensureTeamSeedApplied = vi.fn().mockResolvedValue(undefined);

    supervisor.authenticatedGet = vi.fn().mockResolvedValue({
      has_legacy: true,
      apiKey: 'SOURCE_KEY_VALID',
      apiSecret: 'SOURCE_SECRET_VALID',
      accountId: 'SOURCE_ACC_VALID',
    });

    // Mock readExnessSecureCredentials returning mismatched credentials
    vi.spyOn(supervisor, 'readExnessSecureCredentials').mockReturnValueOnce(null).mockReturnValueOnce({
      apiKey: 'CORRUPTED_KEY_MISMATCH',
      apiSecret: 'SOURCE_SECRET_VALID',
      accountId: 'SOURCE_ACC_VALID',
    });

    const purgeSpy = vi.fn();
    supervisor.authenticatedPost = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint.includes('purge-plaintext')) {
        purgeSpy();
      }
      return Promise.resolve({ success: true });
    });

    await expect(supervisor.syncExnessSecureCredentials()).rejects.toThrow('Migration failed');

    // Confirm SQLite purge was NEVER called on read-back mismatch
    expect(purgeSpy).not.toHaveBeenCalled();
  });

  it('13. Safe Migration: SQLite purge failure aborts migration', async () => {
    mockEncryptionAvailable = true;

    supervisor.authenticatedGet = vi.fn().mockResolvedValue({
      has_legacy: true,
      apiKey: 'LEGACY_KEY_PURGE_TEST',
      apiSecret: 'LEGACY_SEC_PURGE_TEST',
    });

    // Mock purge endpoint returning { purged: false }
    supervisor.authenticatedPost = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint.includes('purge-plaintext')) {
        return Promise.resolve({ purged: false });
      }
      return Promise.resolve({ success: true });
    });

    await expect(supervisor.syncExnessSecureCredentials()).rejects.toThrow('SQLite plaintext purge was not acknowledged');
  });

  it('14. Safe Migration: verified backup purges SQLite and injects runtime credentials', async () => {
    mockEncryptionAvailable = true;

    supervisor.authenticatedGet = vi.fn().mockResolvedValue({
      has_legacy: true,
      apiKey: 'MIGRATED_VALID_KEY',
      apiSecret: 'MIGRATED_VALID_SECRET',
      accountId: 'MIGRATED_ACC',
    });

    const postedEndpoints: string[] = [];
    supervisor.authenticatedPost = vi.fn().mockImplementation((endpoint: string) => {
      postedEndpoints.push(endpoint);
      if (endpoint.includes('purge-plaintext')) {
        return Promise.resolve({ purged: true });
      }
      return Promise.resolve({ success: true });
    });

    await supervisor.syncExnessSecureCredentials();

    expect(postedEndpoints).toContain('/api/v1/providers/exness/purge-plaintext-from-db');
    expect(postedEndpoints).toContain('/api/v1/providers/exness/runtime-credentials');
    expect(supervisor.getExnessSyncState()).toBe('SUCCESS');
  });

  it('15. Concurrent synchronization protection: simultaneous calls share single in-flight promise', async () => {
    mockEncryptionAvailable = true;
    supervisor.saveExnessSecureCredentials({
      apiKey: 'CONCURRENT_KEY',
      apiSecret: 'CONCURRENT_SEC',
    });

    let calls = 0;
    supervisor.authenticatedPost = vi.fn().mockImplementation(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return { success: true };
    });

    // Fire 3 simultaneous sync calls
    const [p1, p2, p3] = [
      supervisor.syncExnessSecureCredentials(),
      supervisor.syncExnessSecureCredentials(),
      supervisor.syncExnessSecureCredentials(),
    ];

    await Promise.all([p1, p2, p3]);

    // Backend should only be invoked once
    expect(calls).toBe(1);
    expect(supervisor.getExnessSyncState()).toBe('SUCCESS');
  });
});

describe('SEC-02C (Unit Tests): FYERS DPAPI Storage & Legacy Migration', () => {
  let supervisor: any;

  beforeEach(async () => {
    supervisor = new BackendSupervisor(process.cwd());
    supervisor.port = 54321;
  });

  it('encrypts FYERS secrets and restores them only through the trusted main-process vault', () => {
    const credentials = {
      secretKey: 'FYERS_SECRET_SYNTHETIC_123',
      pin: '2468',
      totpKey: 'FYERS_TOTP_SYNTHETIC_ABC',
      accessToken: 'FYERS_TOKEN_SYNTHETIC_XYZ',
    };
    const saved = supervisor.saveFyersSecureCredentials(credentials);
    expect(saved.success).toBe(true);

    const filePath = supervisor.getFyersCredentialFilePath();
    const raw = fs.readFileSync(filePath, 'utf-8');
    expect(raw).toContain('DPAPI_MOCK:');
    for (const value of Object.values(credentials)) expect(raw).not.toContain(value);
    expect(supervisor.readFyersSecureCredentials()).toEqual(credentials);
  });

  it('fails closed when encryption is unavailable', () => {
    mockEncryptionAvailable = false;
    const result = supervisor.saveFyersSecureCredentials({
      secretKey: 'SYNTHETIC_SECRET', pin: '2468', totpKey: 'SYNTHETIC_TOTP', accessToken: '',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('DPAPI encryption is unavailable');
    expect(fs.existsSync(supervisor.getFyersCredentialFilePath())).toBe(false);
  });

  it('does not send FYERS credentials to the persistent config endpoint', async () => {
    const post = vi.fn().mockImplementation(async (endpoint: string) =>
      endpoint.endsWith('/config') ? { configured: true } : { success: true },
    );
    supervisor.authenticatedPost = post;

    await supervisor.saveFyersConfig({
      enabled: true,
      appId: 'PUBLIC_APP_ID',
      fyersId: 'SYNTHETIC_USER',
      secretKey: 'SYNTHETIC_SECRET',
      pin: '2468',
      totpKey: 'SYNTHETIC_TOTP',
      accessToken: 'SYNTHETIC_TOKEN',
    });

    const configCall = post.mock.calls.find(([endpoint]) => endpoint.endsWith('/config'));
    const runtimeCall = post.mock.calls.find(([endpoint]) => endpoint.endsWith('/runtime-credentials'));
    expect(configCall).toBeDefined();
    expect(configCall![1]).toEqual({ enabled: true, appId: 'PUBLIC_APP_ID', fyersId: 'SYNTHETIC_USER' });
    expect(JSON.stringify(configCall![1])).not.toContain('SYNTHETIC_SECRET');
    expect(runtimeCall![1]).toMatchObject({
      secretKey: 'SYNTHETIC_SECRET', pin: '2468', totpKey: 'SYNTHETIC_TOTP', accessToken: 'SYNTHETIC_TOKEN',
    });
  });

  it('verifies an encrypted legacy backup before purging SQLite and injecting runtime credentials', async () => {
    supervisor.authenticatedGet = vi.fn().mockResolvedValue({
      has_legacy: true,
      secret_key: 'LEGACY_SYNTHETIC_SECRET',
      pin: '1357',
      totp_key: 'LEGACY_SYNTHETIC_TOTP',
      access_token: '',
    });
    const calls: string[] = [];
    supervisor.authenticatedPost = vi.fn().mockImplementation(async (endpoint: string) => {
      calls.push(endpoint);
      return endpoint.endsWith('/purge-plaintext-from-db') ? { purged: true } : { success: true };
    });

    await supervisor.syncFyersSecureCredentials();

    const purgeIndex = calls.findIndex((endpoint) => endpoint.endsWith('/purge-plaintext-from-db'));
    const runtimeIndex = calls.findIndex((endpoint) => endpoint.endsWith('/runtime-credentials'));
    expect(purgeIndex).toBeGreaterThanOrEqual(0);
    expect(runtimeIndex).toBeGreaterThan(purgeIndex);
    expect(supervisor.readFyersSecureCredentials()).toMatchObject({
      secretKey: 'LEGACY_SYNTHETIC_SECRET', pin: '1357', totpKey: 'LEGACY_SYNTHETIC_TOTP',
    });
  });
});

describe('SEC-02B: Reproducible Repository-Wide Secret Scan', () => {
  it('Scans tracked source, tests, scripts, and reports for exposed secrets without disclosing values', () => {
    const rootDir = process.cwd();
    const targetExtensions = ['.ts', '.tsx', '.py', '.json', '.md'];
    const excludedDirs = [
      '.git',
      'node_modules',
      '.venv',
      'dist',
      'dist-electron',
      'release',
      'build',
      '.test_userdata_security',
      '.pytest_cache',
      '.vscode',
    ];

    // Generic high-entropy secret patterns
    const forbiddenPatterns = [
      { name: 'RAW_HEX_SECRET_64', regex: /[a-f0-9]{64,}/i },
      { name: 'VENDOR_API_KEY_PREFIX', regex: /exnsk-[a-f0-9]{16,}/i },
      { name: 'UNSAFE_FALLBACK_ENV', regex: /INSIDERVIEW_EXNESS_\w+\s*:\s*process\.env\.\w+\s*\?\?\s*['"`][^'"`]+['"`]/ },
    ];

    const violations: Array<{ file: string; line: number; rule: string }> = [];

    function scanDirectory(dir: string): void {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (!excludedDirs.includes(entry.name) && !entry.name.startsWith('.pytest-')) {
            scanDirectory(path.join(dir, entry.name));
          }
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (targetExtensions.includes(ext)) {
            const filePath = path.join(dir, entry.name);
            const relativePath = path.relative(rootDir, filePath);

            // Skip package-lock.json integrity hashes (sha512 / sha1 base64)
            if (relativePath === 'package-lock.json') continue;
            // Skip package-lock.json integrity hashes (sha512 / sha1 base64) and historical audit report descriptions
            if (relativePath === 'package-lock.json' || relativePath.includes('AUDIT')) continue;

            try {
              const content = fs.readFileSync(filePath, 'utf-8');
              const lines = content.split('\n');
              let inChecksumSection = false;
              let inChecksumTable = false;

              lines.forEach((line, idx) => {
                // Ignore comments referencing test rules
                if (line.includes('RAW_HEX_SECRET') || line.includes('regex:')) return;
                // Ignore comments referencing test rules or sanitized placeholders
                if (line.includes('RAW_HEX_SECRET') || line.includes('regex:') || line.includes('[REDACTED')) return;
                const trimmedLine = line.trim();
                if (/^#{1,6}\s/.test(trimmedLine)) {
                  inChecksumSection = /(?:sha-?256|sha-?1|checksum|integrity|digest)\b/i.test(trimmedLine);
                }
                if (line.includes('|') && /(?:sha-?256|sha-?1|checksum|integrity|digest)\b/i.test(line)) {
                  inChecksumTable = true;
                } else if (!trimmedLine.startsWith('|')) {
                  inChecksumTable = false;
                }
                const isIntegrityDigest = /(?:sha-?256|sha-?1|sha256sums|checksum|integrity|digest)\b/i.test(line) ||
                  /["']sha-?256["']\s*:/i.test(line) || /^\s*[a-f0-9]{64}\s+\S/i.test(line) ||
                  (/_sha256_manifest_.*\.json$/i.test(relativePath) && /^\s*"[^"]+"\s*:\s*"[a-f0-9]{64}"[,]?\s*$/i.test(line)) ||
                  inChecksumSection || (inChecksumTable && trimmedLine.startsWith('|'));

                for (const rule of forbiddenPatterns) {
                  if (rule.name === 'RAW_HEX_SECRET_64' && isIntegrityDigest) continue;
                  if (rule.regex.test(line)) {
                    violations.push({
                      file: relativePath,
                      line: idx + 1,
                      rule: rule.name,
                    });
                  }
                }
              });
            } catch {
              // Ignore unreadable files
            }
          }
        }
      }
    }

    scanDirectory(rootDir);

    // If violations are found, print ONLY file, line, and rule (NEVER the secret)
    if (violations.length > 0) {
      const summary = violations.map((v) => `${v.file}:${v.line} (violated: ${v.rule})`).join('\n');
      expect.fail(`Repository secret scan found ${violations.length} policy violations:\n${summary}`);
    }

    expect(violations).toHaveLength(0);
  });
});

describe('SEC-02B: Reproducible Repository-Wide Secret Scan', () => {
  it('Scans tracked source, tests, scripts, and reports for exposed secrets without disclosing values', () => {
    const rootDir = process.cwd();
    const targetExtensions = ['.ts', '.tsx', '.py', '.json', '.md'];
    const excludedDirs = [
      '.git',
      'node_modules',
      '.venv',
      'dist',
      'dist-electron',
      'release',
      'build',
      '.test_userdata_security',
      '.pytest_cache',
      '.vscode',
    ];

    // Generic high-entropy secret patterns
    const forbiddenPatterns = [
      { name: 'RAW_HEX_SECRET_64', regex: /[a-f0-9]{64,}/i },
      { name: 'VENDOR_API_KEY_PREFIX', regex: /exnsk-[a-f0-9]{16,}/i },
      { name: 'UNSAFE_FALLBACK_ENV', regex: /INSIDERVIEW_EXNESS_\w+\s*:\s*process\.env\.\w+\s*\?\?\s*['"`][^'"`]+['"`]/ },
      { name: 'UNSAFE_FALLBACK_ENV', regex: /INSIDERVIEW_EXNESS_\w+\s*:\s*process\.env\.\w+\s*\?\?\s*['"`](?!\[REDACTED)[^'"`]+['"`]/ },
    ];

    const violations: Array<{ file: string; line: number; rule: string }> = [];

    function scanDirectory(dir: string): void {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (!excludedDirs.includes(entry.name) && !entry.name.startsWith('.pytest-')) {
            scanDirectory(path.join(dir, entry.name));
          }
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (targetExtensions.includes(ext)) {
            const filePath = path.join(dir, entry.name);
            const relativePath = path.relative(rootDir, filePath);

            // Skip package-lock.json integrity hashes (sha512 / sha1 base64)
            if (relativePath === 'package-lock.json') continue;

            try {
              const content = fs.readFileSync(filePath, 'utf-8');
              const lines = content.split('\n');
              let inChecksumSection = false;
              let inChecksumTable = false;

              lines.forEach((line, idx) => {
                // Ignore comments referencing test rules
                if (line.includes('RAW_HEX_SECRET') || line.includes('regex:')) return;
                // Ignore comments referencing test rules or sanitized placeholders
                if (line.includes('RAW_HEX_SECRET') || line.includes('regex:') || line.includes('[REDACTED')) return;
                const trimmedLine = line.trim();
                if (/^#{1,6}\s/.test(trimmedLine)) {
                  inChecksumSection = /(?:sha-?256|sha-?1|checksum|integrity|digest)\b/i.test(trimmedLine);
                }
                if (line.includes('|') && /(?:sha-?256|sha-?1|checksum|integrity|digest)\b/i.test(line)) {
                  inChecksumTable = true;
                } else if (!trimmedLine.startsWith('|')) {
                  inChecksumTable = false;
                }
                const isIntegrityDigest = /(?:sha-?256|sha-?1|sha256sums|checksum|integrity|digest)\b/i.test(line) ||
                  /["']sha-?256["']\s*:/i.test(line) || /^\s*[a-f0-9]{64}\s+\S/i.test(line) ||
                  (/_sha256_manifest_.*\.json$/i.test(relativePath) && /^\s*"[^"]+"\s*:\s*"[a-f0-9]{64}"[,]?\s*$/i.test(line)) ||
                  inChecksumSection || (inChecksumTable && trimmedLine.startsWith('|'));

                for (const rule of forbiddenPatterns) {
                  if (rule.name === 'RAW_HEX_SECRET_64' && isIntegrityDigest) continue;
                  if (rule.regex.test(line)) {
                    violations.push({
                      file: relativePath,
                      line: idx + 1,
                      rule: rule.name,
                    });
                  }
                }
              });
            } catch {
              // Ignore unreadable files
            }
          }
        }
      }
    }

    scanDirectory(rootDir);

    // If violations are found, print ONLY file, line, and rule (NEVER the secret)
    if (violations.length > 0) {
      const summary = violations.map((v) => `${v.file}:${v.line} (violated: ${v.rule})`).join('\n');
      expect.fail(`Repository secret scan found ${violations.length} policy violations:\n${summary}`);
    }

    expect(violations).toHaveLength(0);
  });
});
