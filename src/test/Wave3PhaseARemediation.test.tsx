import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import path from 'node:path';
import fs from 'node:fs';
import { SecondaryChartSlot } from '../components/chart/SecondaryChartSlot';
import { useAppStore } from '../store/useAppStore';
import { backendClient } from '../services/backend-client';
import { historicalDataManager } from '../services/historical-data-manager';

const testUserDataDir = path.resolve(process.cwd(), '.test_userdata_wave3_phase_a');

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => testUserDataDir),
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((plain: string) => Buffer.from(plain)),
    decryptString: vi.fn((buf: Buffer) => buf.toString('utf-8')),
  },
  ipcMain: {
    handle: vi.fn(),
    removeHandler: vi.fn(),
  },
  BrowserWindow: vi.fn(),
}));

vi.mock('../../electron/logger', () => ({
  logDesktopEvent: vi.fn(),
}));

const supervisorModulePath = '../../electron/backend-supervisor';

describe('Phase 2 Wave 3 Phase A Reliability Remediation (Frontend & Electron)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    act(() => {
      useAppStore.setState({
        appTheme: 'dark',
        chartTabs: [
          {
            id: 'tab-active-1',
            title: 'BTCUSDT · 15m',
            instrumentId: 'BINANCE:SPOT:BTCUSDT',
            symbol: 'BTCUSDT',
            timeframe: '15m',
            chartType: 'candlestick',
          },
          {
            id: 'tab-sec-2',
            title: 'ETHUSDT · 1h',
            instrumentId: 'BINANCE:SPOT:ETHUSDT',
            symbol: 'ETHUSDT',
            timeframe: '1h',
            chartType: 'candlestick',
          },
        ],
        activeTabId: 'tab-active-1',
        selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
        selectedSymbol: 'BTCUSDT',
        activeTimeframe: '15m',
        activeChartType: 'candlestick',
      });
    });
  });

  afterEach(() => {
    if (fs.existsSync(testUserDataDir)) {
      fs.rmSync(testUserDataDir, { recursive: true, force: true });
    }
  });

  it('SecondaryChartSlot changing timeframe does not overwrite active tab and preserves chart across theme/slotIndex changes', async () => {
    const loadSpy = vi
      .spyOn(historicalDataManager, 'loadInitialWindow')
      .mockResolvedValue({
        candles: [],
        gaps: [],
        coverage: null,
        hasMoreBefore: true,
        hasMoreAfter: false,
        addedCount: 0,
        evictedCount: 0,
        fetchDurationMs: 1,
        error: null,
      });

    const secTab = useAppStore.getState().chartTabs[1];
    const onSelect = vi.fn();

    const { rerender } = render(
      <SecondaryChartSlot tab={secTab} isActive={false} slotIndex={1} onSelect={onSelect} />,
    );

    await waitFor(() => {
      expect(loadSpy).toHaveBeenCalledTimes(1);
    });

    // Change timeframe on secondary slot -> must NOT mutate activeTabId's tab timeframe
    const slotHeader = screen.getByTestId('slot-header-1');
    const btn4h = within(slotHeader).getByRole('button', { name: '4h' });
    act(() => {
      fireEvent.click(btn4h);
    });

    const afterTfState = useAppStore.getState();
    const activeTab = afterTfState.chartTabs.find((t) => t.id === 'tab-active-1');
    const updatedSecTab = afterTfState.chartTabs.find((t) => t.id === 'tab-sec-2');
    expect(activeTab?.timeframe).toBe('15m');
    expect(updatedSecTab?.timeframe).toBe('4h');

    // Sync props after timeframe change settles, then verify changing ONLY slotIndex & appTheme
    // does NOT tear down/re-run initial history load or create duplicate subscriptions.
    rerender(
      <SecondaryChartSlot tab={updatedSecTab!} isActive={false} slotIndex={1} onSelect={onSelect} />,
    );
    await waitFor(() => {
      expect(loadSpy).toHaveBeenCalledTimes(2);
    });

    const callsBeforeThemeAndSlot = loadSpy.mock.calls.length;
    act(() => {
      useAppStore.setState({ appTheme: 'light' });
    });
    rerender(
      <SecondaryChartSlot tab={updatedSecTab!} isActive={false} slotIndex={2} onSelect={onSelect} />,
    );
    expect(loadSpy.mock.calls.length).toBe(callsBeforeThemeAndSlot);
  });

  it('backendClient.fetchCandles does not let a 150-bar secondary load satisfy a 350-bar request unless hasMoreBefore=false', async () => {
    const tfMs = 15 * 60_000;
    const nowBucketMs = Math.floor(Date.now() / tfMs) * tfMs;
    const makeCandles = (count: number) => {
      const startMs = nowBucketMs - (count - 1) * tfMs;
      return Array.from({ length: count }, (_, idx) => ({
        openTimeMs: startMs + idx * tfMs,
        open: 100 + idx,
        high: 102 + idx,
        low: 99 + idx,
        close: 101 + idx,
        volume: 10,
      }));
    };

    const ipcCandles = vi
      .fn()
      .mockResolvedValueOnce({
        instrumentId: 'BINANCE:SPOT:SOLUSDT',
        symbol: 'SOLUSDT',
        timeframe: '15m',
        count: 150,
        hasMoreBefore: true,
        candles: makeCandles(150),
      })
      .mockResolvedValueOnce({
        instrumentId: 'BINANCE:SPOT:SOLUSDT',
        symbol: 'SOLUSDT',
        timeframe: '15m',
        count: 350,
        hasMoreBefore: false,
        candles: makeCandles(350),
      });

    const originalBridge = (window as any).insiderview;
    (window as any).insiderview = {
      ...(originalBridge || {}),
      candles: {
        ...(originalBridge?.candles || {}),
        get: ipcCandles,
      },
    };

    try {
      const shortRes = await backendClient.fetchCandles({
        symbol: 'SOLUSDT',
        instrumentId: 'BINANCE:SPOT:SOLUSDT',
        timeframe: '15m',
        limit: 150,
      });
      expect(shortRes.candles.length).toBe(150);

      // Larger window request MUST bypass short cache when hasMoreBefore !== false
      const fullRes = await backendClient.fetchCandles({
        symbol: 'SOLUSDT',
        instrumentId: 'BINANCE:SPOT:SOLUSDT',
        timeframe: '15m',
        limit: 350,
      });
      expect(fullRes.candles.length).toBe(350);
      expect(ipcCandles).toHaveBeenCalledTimes(2);

      // Now hasMoreBefore === false -> even limit 500 can safely serve cached 350 bars
      const cachedFullRes = await backendClient.fetchCandles({
        symbol: 'SOLUSDT',
        instrumentId: 'BINANCE:SPOT:SOLUSDT',
        timeframe: '15m',
        limit: 500,
      });
      expect(cachedFullRes.candles.length).toBe(350);
      expect(ipcCandles).toHaveBeenCalledTimes(2);
    } finally {
      (window as any).insiderview = originalBridge;
    }
  });

  it('BackendSupervisor schedules unexpected crash recovery and cleans timer on stop()', async () => {
    const supMod = await import(/* @vite-ignore */ supervisorModulePath);
    const supervisor = new supMod.BackendSupervisor(process.cwd());
    expect(supervisor.confirmAlertDelivery('alert-phase-a-1', 26)).toBe(false);

    vi.useFakeTimers();
    (supervisor as any).scheduleUnexpectedCrashRecovery();
    expect((supervisor as any).unexpectedRestartAttempts).toBe(1);
    expect((supervisor as any).unexpectedRestartTimer).not.toBeNull();

    await supervisor.stop();
    expect((supervisor as any).unexpectedRestartTimer).toBeNull();
    vi.useRealTimers();
  });
});
