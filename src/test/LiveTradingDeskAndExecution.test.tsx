import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TradingBrokerExecutionManager } from '../../electron/brokers/broker-execution-manager';
import { LiveTradingDesk } from '../components/layout/LiveTradingDesk';
import { useAppStore } from '../store/useAppStore';

const LIGHT_COLORS = {
  bg: '#ffffff',
  headerBg: '#f8f9fd',
  border: '#d6d6d6',
  borderSubtle: '#ebebeb',
  text: '#0f0f0f',
  textMuted: '#787b86',
  textSecondary: '#3d3d3d',
  inputBg: '#ffffff',
  inputBorder: '#d6d6d6',
  cardBg: '#f8f9fd',
};

describe('Live Trading Desk & Broker Execution Upgrades (Bucket 1)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-live-exec-'));
    vi.restoreAllMocks();
    useAppStore.setState({
      connectedTradingAccount: 'FYERS',
      isLiveChartOrderArmed: true,
      liveOrders: [],
      appTheme: 'light',
      selectedSymbol: 'RELIANCE',
      selectedInstrumentId: 'FYERS:EQUITY:RELIANCE',
      tradingBrokerVaultVersion: 0,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    if (window.insiderview) {
      delete (window as { insiderview?: unknown }).insiderview;
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows temp cleanup race
    }
  });

  it('enforces client-side burst rate limiting, executes CoinDCX Futures + SL/TP, and auto-refreshes expired FYERS tokens', async () => {
    const mgr = new TradingBrokerExecutionManager(tmpDir, {
      allowInsecurePlaintextInTests: true,
      orderBurstLimit: 2,
      orderBurstWindowMs: 10_000,
    });

    mgr.saveCredentials('COINDCX', { apiKey: 'cdx_key_1', apiSecret: 'cdx_sec_1' });
    mgr.saveCredentials('FYERS', {
      appId: 'FY12345-100',
      appSecret: 'fyers_sec_1',
      accessToken: 'expired_tok',
      refreshToken: 'refresh_tok_15d',
      pin: '4321',
    });

    let fyersOrderCalls = 0;
    let cdxFutCalls = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/derivatives/futures/orders/create')) {
        cdxFutCalls += 1;
        const body = JSON.parse(String(init?.body || '{}'));
        if (cdxFutCalls === 1) {
          expect(body.order.pair).toBe('B-BTC_INR');
          expect(body.order.leverage).toBe(10);
          expect(body.order.margin_currency_short_name).toBe('INR');
          expect(body.order.stop_loss_price).toBe(88000);
          expect(body.order.take_profit_price).toBe(96000);
        } else {
          expect(body.order.pair).toBe('B-ETH_INR');
        }
        return new Response(JSON.stringify([{ id: `cdx-fut-10${cdxFutCalls}` }]), { status: 200 });
      }
      if (url.includes('/api/v3/validate-refresh-token')) {
        const body = JSON.parse(String(init?.body || '{}'));
        expect(body.refresh_token).toBe('refresh_tok_15d');
        expect(body.pin).toBe('4321');
        return new Response(JSON.stringify({ s: 'ok', access_token: 'fresh_fyers_tok_999' }), { status: 200 });
      }
      if (url.includes('/api/v3/orders/sync') && init?.method === 'POST') {
        fyersOrderCalls += 1;
        if (fyersOrderCalls === 1) {
          return new Response(JSON.stringify({ s: 'error', code: -16, message: 'Token expired' }), { status: 401 });
        }
        const auth = String((init.headers as Record<string, string>)?.Authorization || '');
        expect(auth).toContain('fresh_fyers_tok_999');
        return new Response(JSON.stringify({ s: 'ok', id: 'fyers-ord-777' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    // 1. CoinDCX Futures order with SL/TP + 10x leverage succeeds
    const futRes = await mgr.placeOrder({
      broker: 'COINDCX',
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 0.05,
      stopLoss: 88000,
      takeProfit: 96000,
      marketType: 'FUTURES',
      leverage: 10,
      marginCurrency: 'INR',
    });
    expect(futRes.ok).toBe(true);
    expect(futRes.brokerOrderId).toBe('cdx-fut-101');

    // 2. Second CoinDCX Futures order succeeds, 3rd hits client-side burst rate limiter
    const futRes2 = await mgr.placeOrder({
      broker: 'COINDCX',
      symbol: 'ETHUSDT',
      side: 'SELL',
      orderType: 'LIMIT',
      qty: 0.5,
      price: 3200,
      marketType: 'FUTURES',
      leverage: 5,
      marginCurrency: 'INR',
    });
    expect(futRes2.ok).toBe(true);

    const futRes3 = await mgr.placeOrder({
      broker: 'COINDCX',
      symbol: 'SOLUSDT',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 2,
      marketType: 'FUTURES',
      leverage: 5,
      marginCurrency: 'INR',
    });
    expect(futRes3.ok).toBe(false);
    expect(futRes3.code).toBe('RATE_LIMITED');

    // 3. FYERS 401 automatically calls validate-refresh-token and retries seamlessly!
    const fyersRes = await mgr.placeOrder({
      broker: 'FYERS',
      symbol: 'RELIANCE',
      side: 'BUY',
      orderType: 'MARKET',
      qty: 1,
    });
    expect(fyersRes.ok).toBe(true);
    expect(fyersRes.brokerOrderId).toBe('fyers-ord-777');
    expect(fyersOrderCalls).toBe(2);
    expect(mgr.getAccountSummary('FYERS').hasRefreshToken).toBe(true);

    fetchSpy.mockRestore();
  });

  it('fetches live broker positions and modifies open orders across FYERS, CoinDCX Futures, and Exness/MT5 Bridge', async () => {
    const mgr = new TradingBrokerExecutionManager(tmpDir, { allowInsecurePlaintextInTests: true });
    mgr.saveCredentials('FYERS', { appId: 'FY111-100', appSecret: 'sec', accessToken: 'tok_fy' });
    mgr.saveCredentials('COINDCX', { apiKey: 'cdx_k', apiSecret: 'cdx_s' });
    mgr.saveCredentials('EXNESS', { accountId: '142589', executionBaseUrl: 'https://mt5-bridge.example.com', apiKey: 'mt5_k' });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('api-t1.fyers.in/api/v3/positions')) {
        return new Response(
          JSON.stringify({
            s: 'ok',
            netPositions: [
              { id: 'fy-pos-1', symbol: 'NSE:RELIANCE-EQ', netQty: 10, netAvg: 2920, ltp: 2945, unrealized_profit: 250, productType: 'INTRADAY' },
              { id: 'fy-pos-0', symbol: 'NSE:TCS-EQ', netQty: 0, netAvg: 4000 },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/derivatives/futures/positions')) {
        return new Response(
          JSON.stringify([
            { id: 'cdx-p1', pair: 'B-BTC_USDT', active_pos: -0.2, avg_price: 92000, mark_price: 91000, leverage: 10, margin_currency_short_name: 'USDT' },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('mt5-bridge.example.com/positions')) {
        return new Response(
          JSON.stringify({
            positions: [{ id: 'mt5-t1', symbol: 'XAUUSD', side: 'BUY', qty: 0.1, avgPrice: 2640, ltp: 2652, unrealizedPnl: 120, currency: 'USD' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('api-t1.fyers.in/api/v3/orders/sync') && init?.method === 'PATCH') {
        return new Response(JSON.stringify({ s: 'ok', id: 'fy-ord-1' }), { status: 200 });
      }
      if (url.includes('/derivatives/futures/orders/edit') && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'cdx-ord-1' }), { status: 200 });
      }
      if (url.includes('mt5-bridge.example.com/orders/mt5-ord-1') && init?.method === 'PATCH') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const fyPos = await mgr.fetchPositions('FYERS');
    expect(fyPos.ok).toBe(true);
    expect(fyPos.positions).toHaveLength(1);
    expect(fyPos.positions[0].symbol).toBe('NSE:RELIANCE-EQ');
    expect(fyPos.positions[0].unrealizedPnl).toBe(250);

    const cdxPos = await mgr.fetchPositions('COINDCX');
    expect(cdxPos.ok).toBe(true);
    expect(cdxPos.positions).toHaveLength(1);
    expect(cdxPos.positions[0].side).toBe('SELL');
    expect(cdxPos.positions[0].leverage).toBe(10);

    const mt5Pos = await mgr.fetchPositions('EXNESS');
    expect(mt5Pos.ok).toBe(true);
    expect(mt5Pos.positions).toHaveLength(1);
    expect(mt5Pos.positions[0].symbol).toBe('XAUUSD');

    expect((await mgr.modifyOrder({ broker: 'FYERS', brokerOrderId: 'fy-ord-1', qty: 5, price: 2910 })).ok).toBe(true);
    expect(
      (await mgr.modifyOrder({ broker: 'COINDCX', brokerOrderId: 'cdx-ord-1', marketType: 'FUTURES', price: 90500, stopLoss: 89000 })).ok,
    ).toBe(true);
    expect((await mgr.modifyOrder({ broker: 'EXNESS', brokerOrderId: 'mt5-ord-1', stopLoss: 2630, takeProfit: 2680 })).ok).toBe(true);
    expect((await mgr.modifyOrder({ broker: 'FYERS', brokerOrderId: 'fy-ord-1', price: -5 })).ok).toBe(false);

    fetchSpy.mockRestore();
  });

  it('renders LiveTradingDesk in Light theme, auto-reconciles orders, syncs live positions, supports CoinDCX Futures ticket, and modifies open orders inline', async () => {
    const modifyOrderMock = vi.fn().mockResolvedValue({
      ok: true,
      broker: 'FYERS',
      brokerOrderId: 'FY-ORD-88',
      message: 'FYERS order FY-ORD-88 modified.',
    });
    const refreshSessionMock = vi.fn().mockResolvedValue({
      ok: true,
      broker: 'FYERS',
      message: 'FYERS trading access token refreshed seamlessly.',
      summary: { broker: 'FYERS', connected: true, hasRefreshToken: true },
    });
    const placeOrderMock = vi.fn().mockResolvedValue({
      ok: true,
      broker: 'COINDCX',
      executionMode: 'BROKER_LIVE',
      brokerOrderId: 'CDX-FUT-55',
      message: 'CoinDCX Futures submitted.',
    });

    (window as unknown as { insiderview: Record<string, unknown> }).insiderview = {
      tradingBroker: {
        listAccounts: vi.fn().mockResolvedValue({
          FYERS: { broker: 'FYERS', connected: true, hasRefreshToken: true },
          COINDCX: { broker: 'COINDCX', connected: true },
          EXNESS: { broker: 'EXNESS', connected: false },
        }),
        getOpenOrders: vi.fn().mockResolvedValue({
          ok: true,
          broker: 'FYERS',
          orders: [
            { brokerOrderId: 'FY-ORD-88', symbol: 'NSE:RELIANCE-EQ', side: 'BUY', qty: 2, price: 2900, status: 'OPEN' },
          ],
          message: 'Synced 1 order',
        }),
        getPositions: vi.fn().mockResolvedValue({
          ok: true,
          broker: 'FYERS',
          positions: [
            {
              positionId: 'fy-live-1',
              broker: 'FYERS',
              symbol: 'NSE:RELIANCE-EQ',
              side: 'BUY',
              qty: 5,
              avgPrice: 2910,
              ltp: 2940,
              unrealizedPnl: 150,
              currency: 'INR',
            },
          ],
          message: 'Synced 1 live position',
        }),
        modifyOrder: modifyOrderMock,
        refreshSession: refreshSessionMock,
        placeOrder: placeOrderMock,
        cancelOrder: vi.fn().mockResolvedValue({ ok: true, message: 'Cancelled' }),
      },
    };

    useAppStore.setState({
      liveOrders: [
        {
          id: 'ord-local-1',
          broker: 'FYERS',
          instrumentId: 'FYERS:EQUITY:RELIANCE',
          symbol: 'RELIANCE',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: 2,
          price: 2900,
          stopLoss: 2860,
          takeProfit: 2980,
          status: 'OPEN',
          currency: 'INR',
          createdAtMs: Date.now(),
          brokerOrderId: 'FY-ORD-88',
          executionState: 'ACCEPTED',
        },
      ],
    });

    render(
      <LiveTradingDesk
        currentPrice={2940}
        selectedSymbol="RELIANCE"
        selectedInstrumentId="FYERS:EQUITY:RELIANCE"
        currency="INR"
        colors={LIGHT_COLORS}
      />,
    );

    // Light theme attribute + Risk Disclaimer + Refresh FYERS button
    expect(screen.getByTestId('bottom-live-trading-desk')).toHaveAttribute('data-theme', 'light');
    expect(screen.getByTestId('live-desk-risk-disclaimer')).toHaveTextContent('SEBI-registered');
    await waitFor(() => {
      expect(screen.getByTestId('live-desk-refresh-fyers-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('live-desk-refresh-fyers-btn'));
    await waitFor(() => {
      expect(refreshSessionMock).toHaveBeenCalledWith('FYERS');
    });

    // Switch to Positions tab -> auto-syncs remote FYERS position
    fireEvent.click(screen.getByTestId('live-tab-positions'));
    await waitFor(() => {
      expect(screen.getByTestId('live-remote-pos-fy-live-1')).toBeInTheDocument();
    });

    // Switch to Orders tab -> open inline Modify editor & save
    fireEvent.click(screen.getByTestId('live-tab-orders'));
    fireEvent.click(screen.getByTestId('live-modify-open-ord-local-1'));
    expect(screen.getByTestId('live-modify-row-ord-local-1')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('live-modify-price-ord-local-1'), { target: { value: '2905' } });
    fireEvent.change(screen.getByTestId('live-modify-sl-ord-local-1'), { target: { value: '2870' } });
    fireEvent.click(screen.getByTestId('live-modify-save-ord-local-1'));
    await waitFor(() => {
      expect(modifyOrderMock).toHaveBeenCalledWith(
        expect.objectContaining({
          broker: 'FYERS',
          brokerOrderId: 'FY-ORD-88',
          price: 2905,
          stopLoss: 2870,
        }),
      );
    });

    // Switch back to Ticket -> switch broker to CoinDCX -> enable Futures (SL/TP) & submit
    fireEvent.click(screen.getByTestId('live-tab-ticket'));
    fireEvent.click(screen.getByTestId('live-broker-coindcx'));
    expect(screen.getByTestId('live-coindcx-futures-controls')).toBeInTheDocument();
    expect(screen.getByTestId('live-sl-input')).toBeDisabled();

    fireEvent.click(screen.getByTestId('live-coindcx-mode-futures'));
    expect(screen.getByTestId('live-sl-input')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('live-coindcx-margin-inr'));
    fireEvent.change(screen.getByTestId('live-coindcx-leverage-select'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('live-sl-input'), { target: { value: '2850' } });
    fireEvent.change(screen.getByTestId('live-tp-input'), { target: { value: '3050' } });
    fireEvent.click(screen.getByTestId('live-submit-order-btn'));

    await waitFor(() => {
      expect(placeOrderMock).toHaveBeenCalledWith(
        expect.objectContaining({
          broker: 'COINDCX',
          marketType: 'FUTURES',
          leverage: 10,
          marginCurrency: 'INR',
          stopLoss: 2850,
          takeProfit: 3050,
        }),
      );
    });
  });
});
