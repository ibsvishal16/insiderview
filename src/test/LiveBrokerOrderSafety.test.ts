import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TradingBrokerExecutionManager } from '../../electron/brokers/broker-execution-manager';
import { backendClient } from '../services/backend-client';
import {
  cancelCoinDcxLiveOrderRequest,
  exitCoinDcxLivePosition,
  resetCoinDcxOrderGuardsForTesting,
  submitCoinDcxLiveOrder,
} from '../services/coindcxLiveClient';
import { HistoricalDataManager, getAdjacentTimeframes } from '../services/historical-data-manager';
import { useAppStore } from '../store/useAppStore';

describe('Phase 3 Live Broker Order Safety & Gentle Idle Adjacent-Timeframe Pre-Warming', () => {
  const tempDirs: string[] = [];

  function makeTempManager(broker: 'COINDCX' | 'FYERS') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-broker-safety-'));
    tempDirs.push(dir);
    const mgr = new TradingBrokerExecutionManager(dir, { allowInsecurePlaintextInTests: true });
    if (broker === 'COINDCX') {
      mgr.saveCredentials('COINDCX', {
        apiKey: 'cdx-test-key-1234',
        apiSecret: 'cdx-test-secret-5678',
      });
    } else {
      mgr.saveCredentials('FYERS', {
        appId: 'TESTAPP100',
        accessToken: 'fyers-test-access-token',
      });
    }
    return mgr;
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetCoinDcxOrderGuardsForTesting();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup locks on Windows
      }
    }
  });

  beforeEach(() => {
    resetCoinDcxOrderGuardsForTesting();
    useAppStore.getState().clearAuthSessionAndResetWorkspace();
  });

  it('blocks concurrent duplicate live orders in-flight at broker adapter and attaches deterministic clientOrderId / orderTag', async () => {
    const mgr = makeTempManager('FYERS');
    let resolveFetch!: (val: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const p1 = mgr.placeOrder({
      broker: 'FYERS',
      symbol: 'RELIANCE',
      instrumentId: 'FYERS:STOCK:RELIANCE',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 5,
    });
    const p2 = mgr.placeOrder({
      broker: 'FYERS',
      symbol: 'RELIANCE',
      instrumentId: 'FYERS:STOCK:RELIANCE',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 5,
    });

    // Second concurrent call fails immediately with ORDER_IN_FLIGHT before a second fetch happens
    const r2 = await p2;
    expect(r2.ok).toBe(false);
    expect(r2.code).toBe('ORDER_IN_FLIGHT');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const init = fetchSpy.mock.calls[0]?.[1];
    const sentBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    expect(typeof sentBody.orderTag).toBe('string');
    expect((sentBody.orderTag as string).length).toBeGreaterThan(0);
    expect((sentBody.orderTag as string).length).toBeLessThanOrEqual(20);

    resolveFetch(
      new Response(JSON.stringify({ s: 'ok', id: 'FY-ORD-1001' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const r1 = await p1;
    expect(r1.ok).toBe(true);
    expect(r1.brokerOrderId).toBe('FY-ORD-1001');
    expect(r1.clientOrderId).toBeTruthy();

    // Immediate accidental double-tap within 1200ms dedup window is also blocked
    const r3 = await mgr.placeOrder({
      broker: 'FYERS',
      symbol: 'RELIANCE',
      instrumentId: 'FYERS:STOCK:RELIANCE',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 5,
    });
    expect(r3.ok).toBe(false);
    expect(r3.code).toBe('DUPLICATE_TAP_GUARD');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Explicit allowDuplicateTap override allows confirmed re-submission cleanly
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ s: 'ok', id: 'FY-ORD-1002' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const r4 = await mgr.placeOrder({
      broker: 'FYERS',
      symbol: 'RELIANCE',
      instrumentId: 'FYERS:STOCK:RELIANCE',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 5,
      allowDuplicateTap: true,
    });
    expect(r4.ok).toBe(true);
    expect(r4.brokerOrderId).toBe('FY-ORD-1002');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('guards CoinDCX client orders, exits, and cancels with distinct deterministic clientOrderId, in-flight locks, 401 fast-fail, and timeout protection', async () => {
    let resolveFirst!: (val: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const p1 = submitCoinDcxLiveOrder('https://api.example.com', 'tok-1', {
      marketType: 'SPOT',
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.01,
    });
    const pDup = submitCoinDcxLiveOrder('https://api.example.com', 'tok-1', {
      marketType: 'SPOT',
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.01,
    });

    const dupRes = await pDup;
    expect(dupRes.ok).toBe(false);
    expect(dupRes.code).toBe('ORDER_IN_FLIGHT');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Different symbol within the same 1200ms bucket succeeds with a DIFFERENT deterministic clientOrderId
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, orderId: 'CDX-ETH-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const ethRes = await submitCoinDcxLiveOrder('https://api.example.com', 'tok-1', {
      marketType: 'SPOT',
      symbol: 'ETHUSDT',
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.5,
    });
    expect(ethRes.ok).toBe(true);

    resolveFirst(
      new Response(JSON.stringify({ ok: true, orderId: 'CDX-BTC-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const btcRes = await p1;
    expect(btcRes.ok).toBe(true);
    expect(btcRes.clientOrderId).toBeTruthy();
    expect(ethRes.clientOrderId).toBeTruthy();
    expect(btcRes.clientOrderId).not.toBe(ethRes.clientOrderId);

    // Exit & cancel 401/timeout fast-fail protection
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Token expired' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const exitAuth = await exitCoinDcxLivePosition('https://api.example.com', 'tok-1', 'pos-1');
    expect(exitAuth.ok).toBe(false);
    expect(exitAuth.code).toBe('AUTH_EXPIRED');
    expect(exitAuth.reauthRequired).toBe(true);

    fetchSpy.mockRejectedValueOnce(new DOMException('Request timed out', 'TimeoutError'));
    const cancelTimeout = await cancelCoinDcxLiveOrderRequest('https://api.example.com', 'tok-1', {
      orderId: 'ord-99',
      marketType: 'FUTURES',
    });
    expect(cancelTimeout.ok).toBe(false);
    expect(cancelTimeout.code).toBe('AMBIGUOUS_TIMEOUT');
    expect(cancelTimeout.ambiguous).toBe(true);
  });

  it('prevents duplicate cancel clicks from locally overwriting CANCEL_PENDING remote live orders', async () => {
    let resolveCancel!: (val: any) => void;
    const cancelMock = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCancel = resolve;
        }),
    );
    window.insiderview = {
      ...(window.insiderview || ({} as any)),
      tradingBroker: {
        listAccounts: vi.fn(),
        saveCredentials: vi.fn(),
        startOAuthLogin: vi.fn(),
        verifyConnection: vi.fn(),
        disconnectAccount: vi.fn(),
        placeOrder: vi.fn(),
        getOpenOrders: vi.fn(),
        cancelOrder: cancelMock,
      },
    };

    const ordId = useAppStore.getState().recordLiveOrder({
      broker: 'FYERS',
      symbol: 'TCS',
      instrumentId: 'FYERS:STOCK:TCS',
      side: 'BUY',
      orderType: 'LIMIT',
      qty: 1,
      price: 3900,
      stopLoss: null,
      takeProfit: null,
      currency: 'INR',
      status: 'OPEN',
      executionState: 'ACCEPTED',
      brokerOrderId: 'FY-ORD-77',
    });

    // First cancel enters CANCEL_PENDING; rapid second click must NOT overwrite status to CANCELLED locally!
    useAppStore.getState().cancelLiveOrder(ordId);
    useAppStore.getState().cancelLiveOrder(ordId);
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().liveOrders[0].status).toBe('OPEN');
    expect(useAppStore.getState().liveOrders[0].executionState).toBe('CANCEL_PENDING');

    resolveCancel({ ok: true, message: 'FYERS order FY-ORD-77 cancelled.' });
    await vi.waitFor(() => {
      expect(useAppStore.getState().liveOrders[0].status).toBe('CANCELLED');
      expect(useAppStore.getState().liveOrders[0].executionState).toBe('CANCELLED');
    });
  });

  it('prevents blind auto-retry on network timeout and triggers read-only open-orders reconciliation in UI store', async () => {
    const mgr = makeTempManager('COINDCX');
    const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(timeoutErr);

    const res = await mgr.placeOrder({
      broker: 'COINDCX',
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'LIMIT',
      qty: 0.05,
      price: 94000,
    });

    expect(res.ok).toBe(false);
    expect(res.code).toBe('AMBIGUOUS_TIMEOUT');
    expect(res.ambiguous).toBe(true);
    expect(res.message).toMatch(/timed out/i);
    // Strictly ZERO retries on ambiguous timeout
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // UI action layer: concurrent click blocked + timeout triggers read-only getOpenOrders reconciliation
    let resolveUiPlace!: (val: any) => void;
    const placeOrderMock = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUiPlace = resolve;
        }),
    );
    const getOpenOrdersMock = vi.fn().mockResolvedValue({
      ok: true,
      broker: 'FYERS',
      orders: [
        {
          brokerOrderId: 'RECONCILED-777',
          clientOrderId: 'placeholder-replaced-below',
          symbol: 'NSE:INFY-EQ',
          status: 'open',
        },
      ],
      message: 'Synced',
    });

    window.insiderview = {
      ...(window.insiderview || ({} as any)),
      tradingBroker: {
        listAccounts: vi.fn(),
        saveCredentials: vi.fn(),
        startOAuthLogin: vi.fn(),
        verifyConnection: vi.fn(),
        disconnectAccount: vi.fn(),
        placeOrder: placeOrderMock,
        getOpenOrders: getOpenOrdersMock,
        cancelOrder: vi.fn(),
      },
    };

    useAppStore.setState({
      connectedTradingAccount: 'FYERS',
      isLiveChartOrderArmed: true,
      liveOrders: [],
    });

    const ui1 = useAppStore.getState().placeChartRoutedOrder({
      broker: undefined as any,
      side: 'BUY',
      type: 'LIMIT',
      qty: 2,
      price: 1850,
      symbol: 'INFY',
      instrumentId: 'FYERS:STOCK:INFY',
    } as any);
    const ui2 = useAppStore.getState().placeChartRoutedOrder({
      side: 'BUY',
      type: 'LIMIT',
      qty: 2,
      price: 1850,
      symbol: 'INFY',
      instrumentId: 'FYERS:STOCK:INFY',
    });

    expect(ui1.ok).toBe(true);
    expect(ui2.ok).toBe(false);
    expect(ui2.code).toBe('ORDER_IN_FLIGHT');
    expect(placeOrderMock).toHaveBeenCalledTimes(1);

    const submittedClientId = placeOrderMock.mock.calls[0]?.[0]?.clientOrderId as string;
    getOpenOrdersMock.mockResolvedValueOnce({
      ok: true,
      broker: 'FYERS',
      orders: [
        {
          brokerOrderId: 'RECONCILED-777',
          clientOrderId: submittedClientId,
          symbol: 'NSE:INFY-EQ',
          status: 'open',
        },
      ],
      message: 'Synced',
    });

    resolveUiPlace({
      ok: false,
      broker: 'FYERS',
      executionMode: 'BROKER_LIVE',
      code: 'AMBIGUOUS_TIMEOUT',
      ambiguous: true,
      clientOrderId: submittedClientId,
      message: 'Broker response timed out — verifying order book before retrying',
    });

    await vi.waitFor(() => {
      const ord = useAppStore.getState().liveOrders[0];
      expect(getOpenOrdersMock).toHaveBeenCalledTimes(1);
      expect(ord?.executionState).toBe('ACCEPTED');
      expect(ord?.brokerOrderId).toBe('RECONCILED-777');
    });
    expect(placeOrderMock).toHaveBeenCalledTimes(1);
  });

  it('fails fast on 401/403 expired broker auth without retrying', async () => {
    const mgr = makeTempManager('COINDCX');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: 'Invalid API key or token expired' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const res = await mgr.placeOrder({
      broker: 'COINDCX',
      symbol: 'ETHUSDT',
      side: 'SELL',
      orderType: 'MARKET',
      qty: 0.25,
    });

    expect(res.ok).toBe(false);
    expect(res.code).toBe('AUTH_EXPIRED');
    expect(res.reauthRequired).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('pre-warms adjacent timeframes gently when idle and skips on 429 cooldown, Replay mode, hidden tabs, or quick switch', async () => {
    vi.useFakeTimers();
    const hdm = new HistoricalDataManager();

    expect(getAdjacentTimeframes('15m')).toEqual(['1h', '4h']);
    expect(getAdjacentTimeframes('1h')).toEqual(['15m', '4h']);
    expect(getAdjacentTimeframes('5s')).toEqual([]);

    const fetchSpy = vi.spyOn(backendClient, 'fetchCandles').mockImplementation(async (params) => ({
      instrumentId: params.instrumentId || params.symbol,
      symbol: params.symbol,
      timeframe: params.timeframe,
      count: 1,
      candles: [
        {
          instrumentId: params.instrumentId || params.symbol,
          symbol: params.symbol,
          timeframe: params.timeframe,
          openTimeMs: Date.now() - 60_000,
          open: 1.08,
          high: 1.09,
          low: 1.07,
          close: 1.085,
          volume: 100,
          isComplete: true,
          source: 'MOCK',
          ingestedAt: new Date().toISOString(),
        },
      ],
      gaps: [],
      hasMoreBefore: false,
    }));

    // 1. Pre-warms adjacent timeframes (1h, 4h) sequentially at low priority after 2500ms idle
    hdm.scheduleIdleAdjacentPrewarm({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '15m',
      limit: 350,
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_550);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]?.timeframe).toBe('1h');
    expect(fetchSpy.mock.calls[0]?.[0]?.priority).toBe('low');

    await vi.advanceTimersByTimeAsync(350);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[1]?.[0]?.timeframe).toBe('4h');
    expect(fetchSpy.mock.calls[1]?.[0]?.priority).toBe('low');

    // 2. Skips completely during Replay mode
    fetchSpy.mockClear();
    hdm.clear();
    hdm.scheduleIdleAdjacentPrewarm({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '15m',
      isReplayActive: () => true,
    });
    await vi.advanceTimersByTimeAsync(3_500);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3. Skips completely during HTTP 429 cooldown
    hdm.markRateLimitCooldown('EXNESS:FOREX:EURUSD', 30_000);
    hdm.scheduleIdleAdjacentPrewarm({
      instrumentId: 'EXNESS:FOREX:EURUSD',
      symbol: 'EURUSD',
      timeframe: '15m',
    });
    await vi.advanceTimersByTimeAsync(3_500);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 4. Immediately cancels pending pre-warm when user switches timeframe/symbol
    hdm.clearRateLimitCooldown();
    hdm.scheduleIdleAdjacentPrewarm({
      instrumentId: 'BINANCE:SPOT:BTCUSDT',
      symbol: 'BTCUSDT',
      timeframe: '1h',
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(hdm.isIdlePrewarmPending()).toBe(true);
    hdm.cancelIdlePrewarm();
    expect(hdm.isIdlePrewarmPending()).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 5. Immediately cancels pending pre-warm when tab becomes hidden (document.hidden = true)
    const origHiddenDesc = Object.getOwnPropertyDescriptor(document, 'hidden');
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      hdm.scheduleIdleAdjacentPrewarm({
        instrumentId: 'BINANCE:SPOT:BTCUSDT',
        symbol: 'BTCUSDT',
        timeframe: '15m',
      });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(hdm.isIdlePrewarmPending()).toBe(true);
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(hdm.isIdlePrewarmPending()).toBe(false);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      if (origHiddenDesc) {
        Object.defineProperty(document, 'hidden', origHiddenDesc);
      } else {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      }
    }
  });
});
