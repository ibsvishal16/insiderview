import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendClient } from '../services/backend-client';
import { useAppStore } from '../store/useAppStore';

describe('Workspace Save Concurrency & Logical Range Debounce Suite', () => {
  let savedKeys: Array<{ key: string; value: Record<string, unknown>; category?: string }> = [];
  let saveKeySpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    savedKeys = [];
    saveKeySpy = vi.fn().mockImplementation(async (params: { key: string; value: Record<string, unknown>; category?: string }) => {
      savedKeys.push({ ...params });
      return { ok: true, key: params.key, version: 1 };
    });

    window.insiderview = {
      workspace: {
        getAll: vi.fn().mockResolvedValue({ userId: 'test-user', settings: {} }),
        saveKey: saveKeySpy,
      },
    } as unknown as typeof window.insiderview;

    useAppStore.setState({
      authState: 'AUTHENTICATED',
      currentUser: { id: 'test-user', email: 'test@example.com', fullName: 'Test User' } as any,
      selectedInstrumentId: 'BINANCE:SPOT:BTCUSDT',
      selectedSymbol: 'BTCUSDT',
      activeTimeframe: '1h',
      chartVisibleLogicalRange: null,
      savedLogicalRanges: {},
    });
  });

  afterEach(() => {
    backendClient.cancelPendingLogicalRange();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. Rapid repeated zoom events: consolidates 20 updates into a single timer', async () => {
    const seriesKey = 'BINANCE:SPOT:BTCUSDT:1h';
    for (let i = 0; i < 20; i++) {
      backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 100 - i, to: 200 + i });
      vi.advanceTimersByTime(20);
    }
    // No save should have fired during rapid burst (total elapsed = 400ms < 1000ms debounce)
    expect(saveKeySpy).not.toHaveBeenCalled();

    // Advance remaining time past 1000ms after the last zoom event
    await vi.advanceTimersByTimeAsync(1000);
    expect(saveKeySpy).toHaveBeenCalledTimes(1);
    expect(savedKeys[0].key).toBe('workspace_profile');
    const profile = savedKeys[0].value as any;
    expect(profile.chartVisibleLogicalRange).toEqual({ from: 81, to: 219 });
    expect(profile.savedLogicalRanges[seriesKey]).toEqual({ from: 81, to: 219 });
  });

  it('2. Rapid horizontal scrolling: preserves latest resting range across continuous pan', async () => {
    const seriesKey = 'BINANCE:SPOT:BTCUSDT:1h';
    for (let i = 0; i < 15; i++) {
      backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 50 + i * 5, to: 150 + i * 5 });
      vi.advanceTimersByTime(50);
    }
    expect(saveKeySpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(saveKeySpy).toHaveBeenCalledTimes(1);
    const profile = savedKeys[0].value as any;
    expect(profile.chartVisibleLogicalRange).toEqual({ from: 120, to: 220 });
    expect(profile.savedLogicalRanges[seriesKey]).toEqual({ from: 120, to: 220 });
  });

  it('3. 1000ms trailing debounce: restarts timer on intermediate updates before 1000ms', async () => {
    const seriesKey = 'BINANCE:SPOT:BTCUSDT:1h';
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 10, to: 50 });

    // Advance 600ms (not yet expired)
    await vi.advanceTimersByTimeAsync(600);
    expect(saveKeySpy).not.toHaveBeenCalled();

    // Movement arrives at 600ms, resetting timer
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 15, to: 55 });

    // Advance another 600ms (total 1200ms from start, but only 600ms from second update)
    await vi.advanceTimersByTimeAsync(600);
    expect(saveKeySpy).not.toHaveBeenCalled();

    // Advance final 400ms to complete 1000ms debounce from second update
    await vi.advanceTimersByTimeAsync(400);
    expect(saveKeySpy).toHaveBeenCalledTimes(1);
    const profile = savedKeys[0].value as any;
    expect(profile.chartVisibleLogicalRange).toEqual({ from: 15, to: 55 });
  });

  it('4. Latest chart position is eventually saved: store and backend match final resting position', async () => {
    const seriesKey = 'BINANCE:SPOT:BTCUSDT:1h';
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 300, to: 450 });
    await vi.advanceTimersByTimeAsync(1000);

    const storeState = useAppStore.getState();
    expect(storeState.chartVisibleLogicalRange).toEqual({ from: 300, to: 450 });
    expect(storeState.savedLogicalRanges[seriesKey]).toEqual({ from: 300, to: 450 });
    expect(saveKeySpy).toHaveBeenCalledTimes(1);
  });

  it('5. New update arrives while a save is in progress: coalesces into exactly one follow-up save', async () => {
    let resolveFirstSave: (val: any) => void = () => {};
    saveKeySpy.mockImplementationOnce(
      (params: any) =>
        new Promise((resolve) => {
          savedKeys.push({ ...params });
          resolveFirstSave = resolve;
        }),
    );

    const seriesKey = 'BINANCE:SPOT:BTCUSDT:1h';
    // Trigger initial save
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 10, to: 20 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(saveKeySpy).toHaveBeenCalledTimes(1);

    // In-flight save is now running. Multiple rapid updates arrive during flight:
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 12, to: 22 });
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 14, to: 24 });
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 18, to: 28 });

    // Flush or advance debounce
    await vi.advanceTimersByTimeAsync(1000);

    // Still only 1 call fired because first is in flight
    expect(saveKeySpy).toHaveBeenCalledTimes(1);

    // First save now completes
    resolveFirstSave({ ok: true, key: 'workspace_profile' });
    await vi.advanceTimersByTimeAsync(50);
    expect(saveKeySpy).toHaveBeenCalledTimes(2);

    // Follow up save executed with the latest consolidated state (18 to 28)
    const secondCallProfile = savedKeys[1].value as any;
    expect(secondCallProfile.chartVisibleLogicalRange).toEqual({ from: 18, to: 28 });
  });

  it('6. Symbol changes during a pending save: flushes previous symbol without contaminating new symbol', async () => {
    const btcKey = 'BINANCE:SPOT:BTCUSDT:1h';
    backendClient.scheduleSaveChartLogicalRange(btcKey, { from: 500, to: 600 });

    // Before timer fires, symbol change triggers flush
    const flushed = await backendClient.flushPendingLogicalRange();
    expect(flushed).toBe(true);
    expect(saveKeySpy).toHaveBeenCalledTimes(1);
    expect((savedKeys[0].value as any).savedLogicalRanges[btcKey]).toEqual({ from: 500, to: 600 });

    // New symbol (ETH) starts clean; does not inherit BTC's range
    useAppStore.setState({
      selectedInstrumentId: 'BINANCE:SPOT:ETHUSDT',
      selectedSymbol: 'ETHUSDT',
      chartVisibleLogicalRange: null,
    });

    const ethKey = 'BINANCE:SPOT:ETHUSDT:1h';
    expect(useAppStore.getState().savedLogicalRanges[ethKey]).toBeUndefined();
    expect(useAppStore.getState().chartVisibleLogicalRange).toBeNull();
  });

  it('7. Timeframe changes during a pending save: flushes timeframe range cleanly', async () => {
    const tf1h = 'BINANCE:SPOT:BTCUSDT:1h';
    backendClient.scheduleSaveChartLogicalRange(tf1h, { from: 200, to: 300 });

    // Switching timeframe flushes 1h
    await backendClient.flushPendingLogicalRange();
    expect(saveKeySpy).toHaveBeenCalledTimes(1);

    // Switch to 15m
    useAppStore.setState({ activeTimeframe: '15m' });
    const tf15m = 'BINANCE:SPOT:BTCUSDT:15m';
    backendClient.scheduleSaveChartLogicalRange(tf15m, { from: 1000, to: 1200 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(saveKeySpy).toHaveBeenCalledTimes(2);
    const latestSaved = savedKeys[1].value as any;
    expect(latestSaved.savedLogicalRanges[tf1h]).toEqual({ from: 200, to: 300 });
    expect(latestSaved.savedLogicalRanges[tf15m]).toEqual({ from: 1000, to: 1200 });
  });

  it('8. Component unmount and cleanup: flushPendingLogicalRange commits pending state immediately', async () => {
    const seriesKey = 'BINANCE:SPOT:BTCUSDT:1h';
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 75, to: 150 });
    expect(saveKeySpy).not.toHaveBeenCalled();

    // Component unmounts: calls flushPendingLogicalRange
    await backendClient.flushPendingLogicalRange();
    expect(saveKeySpy).toHaveBeenCalledTimes(1);
    expect((savedKeys[0].value as any).chartVisibleLogicalRange).toEqual({ from: 75, to: 150 });

    // Verify timer is cleaned up, advancing time triggers no extra calls
    await vi.advanceTimersByTimeAsync(2000);
    expect(saveKeySpy).toHaveBeenCalledTimes(1);
  });

  it('9. SQLite busy/locked condition: transient backend retry succeeds', async () => {
    let callCount = 0;
    saveKeySpy.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        throw new Error('Database busy or locked during workspace save');
      }
      return { ok: true, key: 'workspace_profile' };
    });

    const seriesKey = 'BINANCE:SPOT:BTCUSDT:1h';
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 100, to: 200 });
    await vi.advanceTimersByTimeAsync(1000);

    // backendClient retries on attempt 1 after 90ms delay
    await vi.advanceTimersByTimeAsync(200);
    expect(callCount).toBe(2);
  });

  it('10. Recovery after temporary database contention: subsequent saves succeed cleanly', async () => {
    const seriesKey = 'BINANCE:SPOT:BTCUSDT:1h';

    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 10, to: 20 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(saveKeySpy).toHaveBeenCalledTimes(1);

    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 25, to: 35 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(saveKeySpy).toHaveBeenCalledTimes(2);
    expect((savedKeys[1].value as any).chartVisibleLogicalRange).toEqual({ from: 25, to: 35 });
  });

  it('11. No stale position overwrites a newer position: latest evaluated state wins', async () => {
    const seriesKey = 'BINANCE:SPOT:BTCUSDT:1h';
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 1, to: 10 });
    vi.advanceTimersByTime(200);
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 2, to: 20 });
    vi.advanceTimersByTime(200);
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 3, to: 30 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(saveKeySpy).toHaveBeenCalledTimes(1);
    const profile = savedKeys[0].value as any;
    expect(profile.chartVisibleLogicalRange).toEqual({ from: 3, to: 30 });
  });

  it('12. No lost final chart position: flushAllWorkspaceState flushes pending range on shutdown', async () => {
    const seriesKey = 'BINANCE:SPOT:BTCUSDT:1h';
    backendClient.scheduleSaveChartLogicalRange(seriesKey, { from: 88, to: 99 });
    expect(saveKeySpy).not.toHaveBeenCalled();

    // Shutdown / app transition triggers flushAllWorkspaceState
    const ok = await backendClient.flushAllWorkspaceState();
    expect(ok).toBe(true);

    const savedProfile = savedKeys.find((k) => k.key === 'workspace_profile');
    expect(savedProfile).toBeDefined();
    expect((savedProfile!.value as any).chartVisibleLogicalRange).toEqual({ from: 88, to: 99 });
  });

  it('13. Fast close flush skips redundant identical workspace saves once already persisted', async () => {
    const firstOk = await backendClient.flushAllWorkspaceState();
    expect(firstOk).toBe(true);
    const initialCalls = saveKeySpy.mock.calls.length;
    expect(initialCalls).toBe(5);

    // Second flush with identical unchanged state must perform zero extra IPC/DB writes
    const secondOk = await backendClient.flushAllWorkspaceState();
    expect(secondOk).toBe(true);
    expect(saveKeySpy.mock.calls.length).toBe(initialCalls);

    // Mutate only chartSettings -> flush saves only the modified key
    useAppStore.getState().updateChartSettings({ bigTradesOpacity: 0.5 });
    const thirdOk = await backendClient.flushAllWorkspaceState();
    expect(thirdOk).toBe(true);
    expect(saveKeySpy.mock.calls.length).toBe(initialCalls + 1);
    expect(savedKeys[savedKeys.length - 1].key).toBe('chart_settings');
  });
});
