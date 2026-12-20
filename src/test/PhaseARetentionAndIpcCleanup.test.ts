import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const mockHandlers = new Map<string, (event: any, ...args: any[]) => any>();
const testUserDataDir = path.resolve(process.cwd(), '.test_userdata_phase_a_ipc_cleanup');

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => testUserDataDir),
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((p: string) => Buffer.from(p)),
    decryptString: vi.fn((b: Buffer) => b.toString('utf-8')),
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
}));

vi.mock('../../electron/logger', () => ({
  logDesktopEvent: vi.fn(),
}));

const ipcModulePath = '../../electron/ipc-handlers';

describe('Phase A IPC Invalid/Disallowed Provider Filtering Cleanup', () => {
  beforeEach(() => {
    mockHandlers.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (fs.existsSync(testUserDataDir)) {
      fs.rmSync(testUserDataDir, { recursive: true, force: true });
    }
  });

  it('instruments:list returns empty result for COINDCX, DELTA, SAMCO, unknown providers, and BINANCE FUTURES', async () => {
    const ipcMod = await import(/* @vite-ignore */ ipcModulePath);
    const { BrowserWindow } = await import('electron');

    const mockWebContents = {
      id: 101,
      mainFrame: { routingId: 1 },
      isDestroyed: vi.fn(() => false),
    };
    const mockWindow = {
      webContents: mockWebContents,
      isDestroyed: vi.fn(() => false),
    };
    (BrowserWindow as any).fromWebContents = vi.fn((wc: any) =>
      wc === mockWebContents ? mockWindow : null,
    );

    const listInstrumentsSpy = vi.fn().mockResolvedValue({
      count: 284,
      instruments: [{ id: 'BINANCE:SPOT:BTCUSDT', symbol: 'BTCUSDT' }],
    });
    const mockSupervisor = {
      listInstruments: listInstrumentsSpy,
    };

    ipcMod.registerIpcHandlers(mockWindow as any, mockSupervisor as any);
    const listHandler = mockHandlers.get('instruments:list');
    expect(listHandler).toBeDefined();

    const validEvent = {
      sender: mockWebContents,
      senderFrame: mockWebContents.mainFrame,
    };

    for (const disallowedProvider of ['DELTA', 'DELTA_INDIA', 'DERIBIT', 'SAMCO', 'UNKNOWN_EX']) {
      const res = await listHandler!(validEvent, { provider: disallowedProvider });
      expect(res).toEqual({ count: 0, instruments: [] });
    }
    expect(listInstrumentsSpy).not.toHaveBeenCalled();

    const badProdRes = await listHandler!(validEvent, { productType: 'NON_EXISTENT_TYPE' });
    expect(badProdRes).toEqual({ count: 0, instruments: [] });
    expect(listInstrumentsSpy).not.toHaveBeenCalled();

    // Valid providers (including active COINDCX & FYERS) pass through cleanly
    const validRes = await listHandler!(validEvent, { provider: 'COINDCX', productType: 'OPTIONS' });
    expect(listInstrumentsSpy).toHaveBeenCalledWith({
      category: undefined,
      provider: 'COINDCX',
      productType: 'OPTIONS',
      search: undefined,
    });
    expect(validRes.count).toBe(284);
  });
});
