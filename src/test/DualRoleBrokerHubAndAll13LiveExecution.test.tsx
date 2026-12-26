import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import { connectUserBroker } from '../../cloudflare/worker/src/userBrokers';
import {
  cancelIndianBrokerOrder,
  fetchIndianBrokerOrders,
  fetchIndianBrokerPositions,
  isLiveIndianExecutionBrokerId,
  modifyIndianBrokerOrder,
  placeIndianBrokerOrder,
} from '../../cloudflare/worker/src/indianBrokerTrading';
import {
  BUILT_IN_DATA_FEEDS,
  UNIFIED_BROKER_CATALOG,
  getBrokerStatusBadge,
} from '../services/trading/brokerCatalog';
import { BrokerConnectPanel } from '../components/layout/BrokerConnectPanel';
import { MobileBrokerHubModal } from '../mobile/MobileBrokerHubModal';
import { sharedCloudSyncClient } from '../services/cloudSyncClient';
import { useAppStore } from '../store/useAppStore';

function createBrokerMockDb() {
  const rows = new Map<string, Record<string, unknown>>();
  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt: ReturnType<D1DatabaseLike['prepare']> = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          if (query.includes('FROM user_broker_connections') && query.includes('WHERE user_id = ? AND broker_id = ?')) {
            return (rows.get(`${String(bound[0])}:${String(bound[1])}`) as T | undefined) ?? null;
          }
          if (query.includes('SELECT COUNT(*)')) {
            let cnt = 0;
            for (const r of rows.values()) {
              if (r.user_id === bound[0]) cnt += 1;
            }
            return { cnt } as unknown as T;
          }
          return null;
        },
        async all<T = Record<string, unknown>>() {
          if (query.includes('FROM user_broker_connections') && query.includes('WHERE user_id = ?')) {
            const list = Array.from(rows.values()).filter((r) => r.user_id === bound[0]);
            return { results: list as T[], success: true };
          }
          return { results: [] as T[], success: true };
        },
        async run() {
          if (query.includes('INSERT INTO user_broker_connections')) {
            const [user_id, broker_id, verified, is_primary, connect_mode, client_label, encrypted_payload, connected_at_ms, updated_at_ms] = bound;
            rows.set(`${String(user_id)}:${String(broker_id)}`, {
              user_id,
              broker_id,
              status: 'connected',
              verified,
              is_primary,
              connect_mode,
              client_label,
              encrypted_payload,
              connected_at_ms,
              updated_at_ms,
            });
          } else if (query.includes('UPDATE user_broker_connections SET is_primary = 0')) {
            for (const r of rows.values()) {
              if (r.user_id === bound[0]) r.is_primary = 0;
            }
          } else if (query.includes('UPDATE user_broker_connections SET is_primary = 1')) {
            const existing = rows.get(`${String(bound[1])}:${String(bound[2])}`);
            if (existing) existing.is_primary = 1;
          }
          return { success: true };
        },
      };
      return stmt;
    },
    async batch<T = unknown>(stmts: Array<{ run: () => Promise<unknown> }>): Promise<T[]> {
      const out: unknown[] = [];
      for (const s of stmts) {
        out.push(await s.run());
      }
      return out as T[];
    },
  };
  return { db, rows };
}

const DESKTOP_COLORS = {
  bg: '#090D1F',
  headerBg: '#10162E',
  border: '#1B2342',
  borderSubtle: '#141B36',
  text: '#E5ECFF',
  textMuted: '#7C89AC',
  textSecondary: '#BAC5E2',
  inputBg: '#070B1C',
  inputBorder: '#28335C',
  cardBg: '#0C1229',
};

const MOBILE_PALETTE = {
  bg: '#060917',
  surface: '#090D1F',
  surfaceAlt: '#10162E',
  inputBg: '#070B1C',
  border: '#1B2342',
  borderStrong: '#28335C',
  text: '#BAC5E2',
  textStrong: '#E5ECFF',
  muted: '#7C89AC',
  accent: '#7C5CFF',
  accentSoft: 'rgba(124, 92, 255, 0.24)',
  accentText: '#A78BFA',
  green: '#36D6B8',
  red: '#F87185',
  legendBg: 'rgba(6, 9, 23, 0.90)',
};

describe('Option 1 + Option 2: Dual-Role Broker & Data Hub + All-13 Live Order Execution', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      connectedTradingAccount: 'PAPER',
      unifiedBrokerModalId: null,
      tradingBrokerLoginModalBroker: null,
      appTheme: 'nebula',
    });
  });

  it('marks all 13 brokers LIVE on Desktop (and all 10 Indian brokers LIVE on Web & Direct Mobile, DATA on Play Mobile)', () => {
    for (const id of ['fyers', 'dhan', 'zerodha', 'upstox', 'angelone', 'motilal', 'groww', 'samco', 'fivepaisa', 'sahi'] as const) {
      expect(isLiveIndianExecutionBrokerId(id)).toBe(true);
    }

    for (const broker of UNIFIED_BROKER_CATALOG) {
      // Desktop: all 13 brokers are LIVE
      expect(getBrokerStatusBadge(broker, 'desktop')).toBe('LIVE');
      if (broker.id === 'mt5') {
        expect(getBrokerStatusBadge(broker, 'web')).toBe('SOON');
      } else {
        // Web: all 12 non-MT5 brokers (10 Indian + CoinDCX + Delta) are LIVE
        expect(getBrokerStatusBadge(broker, 'web')).toBe('LIVE');
      }
      if (broker.cloudIndianBrokerId) {
        expect(getBrokerStatusBadge(broker, 'mobile', { allowCoinDcxRealTrading: true })).toBe('LIVE');
        // Google Play compliance: Indian brokers remain honest DATA-only on Play builds
        expect(getBrokerStatusBadge(broker, 'mobile', { allowCoinDcxRealTrading: false })).toBe('DATA');
      }
    }
  });

  it('executes real Place / Modify / Cancel / Orders / Positions lifecycle for Groww, Samco, 5paisa, Sahi & FYERS Cloud', async () => {
    const { db } = createBrokerMockDb();
    const env: WorkerEnv = { DB: db, JWT_SECRET: 'test-jwt-secret-all-13-live-exec-2026' };

    const upstreamFetch = vi.fn(async (url: string, init?: RequestInit) => {
      // Profile verifications
      if (url.includes('api.groww.in/v1/user/detail')) {
        return new Response(JSON.stringify({ status: 'SUCCESS', payload: { ucc: 'GRW001' } }), { status: 200 });
      }
      if (url.includes('api.stocknote.com/login')) {
        return new Response(JSON.stringify({ status: 'Success', sessionToken: 'samco_tok_1' }), { status: 200 });
      }
      if (url.includes('Openapi.5paisa.com') && url.includes('Margin')) {
        return new Response(JSON.stringify({ body: { Status: 0, Message: 'Success' } }), { status: 200 });
      }
      if (url.includes('api.sahi.com/v1/profile')) {
        return new Response(JSON.stringify({ status: 'ok', data: { client_id: 'SH001' } }), { status: 200 });
      }
      if (url.includes('api-t1.fyers.in/api/v3/profile')) {
        return new Response(JSON.stringify({ s: 'ok', data: { fy_id: 'FY001' } }), { status: 200 });
      }

      // Groww live execution
      if (url === 'https://api.groww.in/v1/order/create') {
        return new Response(JSON.stringify({ status: 'SUCCESS', payload: { groww_order_id: 'GRW-ORD-1', order_status: 'OPEN' } }), { status: 200 });
      }
      if (url === 'https://api.groww.in/v1/order/modify' || url === 'https://api.groww.in/v1/order/cancel') {
        return new Response(JSON.stringify({ status: 'SUCCESS' }), { status: 200 });
      }
      if (url === 'https://api.groww.in/v1/order/list') {
        return new Response(JSON.stringify({ status: 'SUCCESS', payload: { order_list: [{ groww_order_id: 'GRW-ORD-1', trading_symbol: 'RELIANCE', transaction_type: 'BUY', order_type: 'LIMIT', quantity: 2, filled_quantity: 0, price: 2950, order_status: 'OPEN' }] } }), { status: 200 });
      }
      if (url === 'https://api.groww.in/v1/positions/user') {
        return new Response(JSON.stringify({ status: 'SUCCESS', payload: { positions: [{ trading_symbol: 'RELIANCE', quantity: 2, net_price: 2950, ltp: 2965, unrealised_pnl: 30, product: 'MIS' }] } }), { status: 200 });
      }

      // Samco live execution
      if (url === 'https://api.stocknote.com/order/placeOrder') {
        return new Response(JSON.stringify({ status: 'Success', orderNumber: 'SAM-ORD-2' }), { status: 200 });
      }
      if (url === 'https://api.stocknote.com/order/modifyOrder' || url.includes('api.stocknote.com/order/cancelOrder')) {
        return new Response(JSON.stringify({ status: 'Success' }), { status: 200 });
      }
      if (url === 'https://api.stocknote.com/order/orderBook') {
        return new Response(JSON.stringify({ status: 'Success', orderBookDetails: [{ orderNumber: 'SAM-ORD-2', tradingSymbol: 'TCS', transactionType: 'SELL', orderType: 'MKT', totalQuantity: 1, filledQuantity: 1, averagePrice: 4100, orderStatus: 'COMPLETE' }] }), { status: 200 });
      }
      if (url.includes('api.stocknote.com/position/getPositions')) {
        return new Response(JSON.stringify({ status: 'Success', positionDetails: [{ tradingSymbol: 'TCS', netQuantity: -1, averagePrice: 4100, lastTradedPrice: 4080, markToMarket: 20 }] }), { status: 200 });
      }

      // 5paisa live execution
      if (url.includes('PlaceOrderRequest')) {
        return new Response(JSON.stringify({ body: { Status: 0, BrokerOrderId: '5P-ORD-3' } }), { status: 200 });
      }
      if (url.includes('ModifyOrderRequest') || url.includes('CancelOrderRequest')) {
        return new Response(JSON.stringify({ body: { Status: 0 } }), { status: 200 });
      }
      if (url.includes('V2/OrderBook')) {
        return new Response(JSON.stringify({ body: { Status: 0, OrderBookDetail: [{ BrokerOrderId: '5P-ORD-3', ScripName: 'INFY', BuySell: 'B', AtMarket: 'N', Qty: 5, TradedQty: 0, Rate: 1850, OrderStatus: 'Pending' }] } }), { status: 200 });
      }
      if (url.includes('V2/NetPositionNetWise')) {
        return new Response(JSON.stringify({ body: { Status: 0, NetPositionDetail: [{ ScripCode: 1594, ScripName: 'INFY', NetQty: 5, BuyAvgRate: 1850, LTP: 1860, MTOM: 50 }] } }), { status: 200 });
      }

      // Sahi live execution
      if (url === 'https://api.sahi.com/v1/orders' && init?.method === 'POST') {
        return new Response(JSON.stringify({ status: 'ok', data: { order_id: 'SAHI-ORD-4', status: 'OPEN' } }), { status: 200 });
      }
      if (url === 'https://api.sahi.com/v1/orders/SAHI-ORD-4' && (init?.method === 'PUT' || init?.method === 'DELETE')) {
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
      }
      if (url === 'https://api.sahi.com/v1/orders' && init?.method === 'GET') {
        return new Response(JSON.stringify({ status: 'ok', data: [{ order_id: 'SAHI-ORD-4', symbol: 'SBIN', side: 'BUY', order_type: 'LIMIT', quantity: 10, filled_quantity: 0, price: 820, status: 'OPEN' }] }), { status: 200 });
      }
      if (url === 'https://api.sahi.com/v1/positions') {
        return new Response(JSON.stringify({ status: 'ok', data: [{ symbol: 'SBIN', net_qty: 10, avg_price: 820, ltp: 825, unrealized_pnl: 50 }] }), { status: 200 });
      }

      // FYERS Cloud live execution
      if (url === 'https://api-t1.fyers.in/api/v3/orders/sync' && init?.method === 'POST') {
        return new Response(JSON.stringify({ s: 'ok', id: 'FY-ORD-5' }), { status: 200 });
      }
      if (url === 'https://api-t1.fyers.in/api/v3/orders/sync' && (init?.method === 'PATCH' || init?.method === 'DELETE')) {
        return new Response(JSON.stringify({ s: 'ok' }), { status: 200 });
      }
      if (url === 'https://api-t1.fyers.in/api/v3/orders') {
        return new Response(JSON.stringify({ s: 'ok', orderBook: [{ id: 'FY-ORD-5', symbol: 'NSE:RELIANCE-EQ', side: 1, type: 2, qty: 3, filledQty: 3, tradedPrice: 2950, status: 2 }] }), { status: 200 });
      }
      if (url === 'https://api-t1.fyers.in/api/v3/positions') {
        return new Response(JSON.stringify({ s: 'ok', netPositions: [{ id: 'NSE:RELIANCE-EQ-INTRADAY', symbol: 'NSE:RELIANCE-EQ', netQty: 3, netAvg: 2950, ltp: 2970, pl: 60 }] }), { status: 200 });
      }

      return new Response(JSON.stringify({ error: `Unexpected URL: ${url}` }), { status: 404 });
    });

    // Connect all 5 newly upgraded cloud execution brokers
    await connectUserBroker(env, 'u_live', { brokerId: 'groww', mode: 'manual', credentials: { apiKey: 'gk1', accessToken: 'gtok_1' } }, 'https://edge.test', upstreamFetch);
    await connectUserBroker(env, 'u_live', { brokerId: 'samco', mode: 'oauth', credentials: { userId: 'DP1', password: 'pw', yob: '1995' } }, 'https://edge.test', upstreamFetch);
    await connectUserBroker(env, 'u_live', { brokerId: 'fivepaisa', mode: 'manual', credentials: { clientCode: '50123', apiKey: 'vkey', accessToken: '5ptok_1' } }, 'https://edge.test', upstreamFetch);
    await connectUserBroker(env, 'u_live', { brokerId: 'sahi', mode: 'manual', credentials: { clientId: 'SH001', accessToken: 'sahitok_1' } }, 'https://edge.test', upstreamFetch);
    await connectUserBroker(env, 'u_live', { brokerId: 'fyers', mode: 'manual', credentials: { appId: 'APP-100', accessToken: 'fytok_1' } }, 'https://edge.test', upstreamFetch);

    for (const [brokerId, expectedOrderId] of [
      ['groww', 'GRW-ORD-1'],
      ['samco', 'SAM-ORD-2'],
      ['fivepaisa', '5P-ORD-3'],
      ['sahi', 'SAHI-ORD-4'],
      ['fyers', 'FY-ORD-5'],
    ] as const) {
      const placed = await placeIndianBrokerOrder(
        env,
        'u_live',
        { brokerId, symbol: 'RELIANCE', side: 'BUY', orderType: 'LIMIT', qty: 2, price: 2950 },
        upstreamFetch,
      );
      expect(placed.status).toBe(200);
      expect(placed.body.ok).toBe(true);
      expect(placed.body.orderId).toBe(expectedOrderId);

      const modified = await modifyIndianBrokerOrder(
        env,
        'u_live',
        { brokerId, orderId: expectedOrderId, price: 2955, qty: 3 },
        upstreamFetch,
      );
      expect(modified.status).toBe(200);
      expect(modified.body.ok).toBe(true);

      const orders = await fetchIndianBrokerOrders(env, 'u_live', brokerId, upstreamFetch);
      expect(orders.status).toBe(200);
      expect((orders.body.orders as unknown[]).length).toBe(1);

      const positions = await fetchIndianBrokerPositions(env, 'u_live', brokerId, upstreamFetch);
      expect(positions.status).toBe(200);
      expect((positions.body.positions as unknown[]).length).toBe(1);

      const cancelled = await cancelIndianBrokerOrder(env, 'u_live', brokerId, expectedOrderId, upstreamFetch);
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.ok).toBe(true);
    }
  });

  it('renders Desktop/Web Dual-Role Status Strip (Execution + Chart Data) and switches cleanly to Data Feeds tab', async () => {
    vi.spyOn(sharedCloudSyncClient, 'getState').mockReturnValue({
      ...sharedCloudSyncClient.getState(),
      serverUrl: 'https://edge.test',
      token: 'mock-token',
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/brokers/connections')) {
        return new Response(
          JSON.stringify({
            ok: true,
            connections: [
              {
                brokerId: 'dhan',
                name: 'Dhan',
                shortName: 'Dhan',
                apiLabel: 'DhanHQ v2',
                accentColor: '#00D09C',
                connected: true,
                verified: true,
                isPrimary: true,
                connectMode: 'manual',
                clientLabel: 'DH***99',
                connectedAtMs: 1000,
                updatedAtMs: 1000,
              },
              {
                brokerId: 'groww',
                name: 'Groww',
                shortName: 'Groww',
                apiLabel: 'Groww Trade API',
                accentColor: '#10B981',
                connected: true,
                verified: true,
                isPrimary: false,
                connectMode: 'manual',
                clientLabel: 'GR***01',
                connectedAtMs: 1000,
                updatedAtMs: 1000,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/brokers/set-primary')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, connected: false }), { status: 200 });
    });

    render(<BrokerConnectPanel colors={DESKTOP_COLORS} />);

    // Dual-Role Status Strip displays independent Execution & Chart Data roles
    expect(screen.getByTestId('broker-hub-dual-status-strip')).toBeInTheDocument();
    expect(screen.getByTestId('broker-hub-exec-status-pill')).toHaveTextContent('Paper Trading');
    await waitFor(() => {
      expect(screen.getByTestId('broker-hub-data-status-pill')).toHaveTextContent('Dhan (Personal NSE)');
    });

    // Groww, Samco, 5paisa, Sahi show LIVE badge in Live Trading tab
    expect(screen.getByTestId('broker-badge-samco')).toHaveTextContent('LIVE');
    expect(screen.getByTestId('broker-badge-fivepaisa')).toHaveTextContent('LIVE');
    expect(screen.getByTestId('broker-badge-sahi')).toHaveTextContent('LIVE');

    // Switch to Data Feeds tab
    fireEvent.click(screen.getByTestId('broker-hub-tab-data'));
    expect(screen.getByTestId('broker-hub-data-feeds-view')).toBeInTheDocument();
    for (const feed of BUILT_IN_DATA_FEEDS) {
      expect(screen.getByTestId(`data-feed-builtin-${feed.id}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId('data-feed-primary-badge-dhan')).toHaveTextContent('PRIMARY FEED');
    expect(screen.getByTestId('data-feed-set-primary-groww')).toHaveTextContent('Use for Data');

    // Clicking "Use for Data" switches the active personal NSE chart data feed via /api/brokers/set-primary
    fireEvent.click(screen.getByTestId('data-feed-set-primary-groww'));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/brokers/set-primary'),
        expect.objectContaining({ method: 'POST' }),
      );
    });

    // Footer "Browse all & compare" and "Request a broker" must also work immediately on the Data Feeds tab!
    fireEvent.click(screen.getByTestId('broker-hub-compare-btn'));
    expect(screen.getByTestId('broker-hub-compare-table')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('broker-hub-request-btn'));
    expect(screen.getByTestId('broker-hub-request-form')).toBeInTheDocument();
  });

  it('renders Mobile Dual-Role Status Strip and Data Feeds tab cleanly in MobileBrokerHubModal', () => {
    render(
      <MobileBrokerHubModal
        open={true}
        palette={MOBILE_PALETTE}
        brokerConnections={[
          {
            brokerId: 'zerodha',
            name: 'Zerodha',
            shortName: 'Zerodha',
            apiLabel: 'Kite Connect v3',
            accentColor: '#FF5722',
            connected: true,
            verified: true,
            isPrimary: true,
            connectMode: 'oauth',
            clientLabel: 'ZD***01',
            connectedAtMs: 1000,
            updatedAtMs: 1000,
          },
        ]}
        allowCoinDcxRealTrading={true}
        coinDcxLiveStatus={null}
        onSelectIndianBroker={() => {}}
        onClose={() => {}}
      />,
    );

    expect(screen.getByTestId('mobile-broker-hub-dual-status-strip')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-hub-badge-groww')).toHaveTextContent('LIVE');
    expect(screen.getByTestId('mobile-hub-badge-samco')).toHaveTextContent('LIVE');
    expect(screen.getByTestId('mobile-hub-badge-fivepaisa')).toHaveTextContent('LIVE');
    expect(screen.getByTestId('mobile-hub-badge-sahi')).toHaveTextContent('LIVE');

    fireEvent.click(screen.getByTestId('mobile-broker-hub-tab-data'));
    expect(screen.getByTestId('mobile-broker-hub-data-feeds-view')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-data-feed-broker-zerodha')).toHaveTextContent('Active Primary NSE Feed');
  });
});
