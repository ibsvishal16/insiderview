/**
 * Real Live Order Execution, Modify, Cancel, Order Book & Positions Engine
 * for All 10 Indian Brokers (FYERS v3, DhanHQ v2, Zerodha Kite v3, Upstox v2,
 * Angel One SmartAPI, Motilal Oswal MOFSL, Groww Trade API, Samco StockNote,
 * 5paisa XStream OpenAPI, and Sahi Trading API).
 *
 * Security & Isolation:
 *  - Strictly decrypts the authenticated user's own per-user AES-256-GCM broker vault row.
 *  - Zero cross-user token sharing; zero secret echo in responses.
 *  - Strict pre-trade parameter validation + 10s AbortController timeouts + 401 reauth flags.
 */

import type { WorkerEnv } from './types';
import {
  getConnectedBrokerSessionById,
  normalizeIndianRootSymbol,
  resolveDhanSecuritySpec,
  resolveUpstoxInstrumentKey,
  type IndianBrokerId,
} from './userBrokers';

export type LiveIndianExecutionBrokerId =
  | 'fyers'
  | 'dhan'
  | 'zerodha'
  | 'upstox'
  | 'angelone'
  | 'motilal'
  | 'groww'
  | 'samco'
  | 'fivepaisa'
  | 'sahi';

export function isLiveIndianExecutionBrokerId(raw: string): raw is LiveIndianExecutionBrokerId {
  return (
    raw === 'fyers' ||
    raw === 'dhan' ||
    raw === 'zerodha' ||
    raw === 'upstox' ||
    raw === 'angelone' ||
    raw === 'motilal' ||
    raw === 'groww' ||
    raw === 'samco' ||
    raw === 'fivepaisa' ||
    raw === 'sahi'
  );
}

export interface IndianBrokerOrderInput {
  brokerId: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT' | 'STOP';
  qty: number;
  price?: number;
  triggerPrice?: number;
  product?: 'INTRADAY' | 'DELIVERY' | 'MARGIN';
  exchange?: 'NSE' | 'BSE' | 'NFO' | 'MCX';
  securityId?: string | number;
  instrumentToken?: string;
  clientOrderId?: string;
}

export interface IndianBrokerModifyOrderInput {
  brokerId: string;
  orderId: string;
  qty?: number;
  price?: number;
  triggerPrice?: number;
  orderType?: 'MARKET' | 'LIMIT' | 'STOP';
}

export interface NormalizedIndianBrokerOrder {
  orderId: string;
  brokerId: LiveIndianExecutionBrokerId;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: string;
  qty: number;
  filledQty: number;
  price: number;
  status: string;
  product?: string;
  tag?: string;
  updatedAt?: string;
}

export interface NormalizedIndianBrokerPosition {
  positionId: string;
  brokerId: LiveIndianExecutionBrokerId;
  symbol: string;
  side: 'BUY' | 'SELL';
  qty: number;
  avgPrice: number;
  ltp?: number;
  unrealizedPnl?: number;
  realizedPnl?: number;
  product?: string;
  exchange?: string;
  currency: 'INR';
}

type BrokerFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const UPSTREAM_TIMEOUT_MS = 10_000;

function withTimeoutSignal(): { signal?: AbortSignal; clear: () => void } {
  if (typeof AbortController === 'undefined') {
    return { clear: () => {} };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), UPSTREAM_TIMEOUT_MS);
  return {
    signal: ac.signal,
    clear: () => clearTimeout(timer),
  };
}

function resolveExchange(symbol: string, explicit?: string): 'NSE' | 'BSE' | 'NFO' | 'MCX' {
  const up = String(explicit || '').trim().toUpperCase();
  if (up === 'NSE' || up === 'BSE' || up === 'NFO' || up === 'MCX') return up;
  const s = String(symbol || '').trim().toUpperCase();
  if (s.includes(':BSE:') || s.startsWith('BSE:')) return 'BSE';
  if (s.includes(':MCX:') || s.startsWith('MCX:')) return 'MCX';
  if (s.includes(':NFO:') || s.includes(':FUTURES:') || s.includes(':OPTIONS:') || /(FUT|CE|PE)$/.test(s)) {
    return 'NFO';
  }
  return 'NSE';
}

function sanitizeTag(raw?: string): string {
  const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20);
  return clean || `iv${Date.now().toString(36).slice(-8)}`;
}

/**
 * Places a live order on Dhan (DhanHQ v2), Zerodha (Kite Connect v3), or Upstox (API v2)
 * using the authenticated user's own encrypted vault credentials.
 */
export async function placeIndianBrokerOrder(
  env: WorkerEnv,
  userId: string,
  input: IndianBrokerOrderInput,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const brokerRaw = String(input?.brokerId || '').trim().toLowerCase();
  if (!isLiveIndianExecutionBrokerId(brokerRaw)) {
    return {
      status: 400,
      body: {
        ok: false,
        code: 'VALIDATION_ERROR',
        error:
          'Unsupported Indian execution broker. Supported: FYERS, Dhan, Zerodha, Upstox, Angel One, Motilal Oswal, Groww, Samco, 5paisa, Sahi.',
      },
    };
  }
  const brokerId: LiveIndianExecutionBrokerId = brokerRaw;
  const symbol = String(input?.symbol || '').trim().slice(0, 64);
  if (!symbol) {
    return { status: 400, body: { ok: false, code: 'VALIDATION_ERROR', error: 'Order symbol is required.' } };
  }
  const side: 'BUY' | 'SELL' = String(input?.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const orderTypeRaw = String(input?.orderType || 'MARKET').toUpperCase();
  const orderType: 'MARKET' | 'LIMIT' | 'STOP' =
    orderTypeRaw === 'LIMIT' ? 'LIMIT' : orderTypeRaw === 'STOP' ? 'STOP' : 'MARKET';
  const qty = Number(input?.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > 1_000_000) {
    return {
      status: 400,
      body: { ok: false, code: 'VALIDATION_ERROR', error: 'Order quantity must be a positive integer (>= 1).' },
    };
  }
  const price = input?.price !== undefined && input?.price !== null ? Number(input.price) : undefined;
  if ((orderType === 'LIMIT' || orderType === 'STOP') && (price === undefined || !Number.isFinite(price) || price <= 0)) {
    return {
      status: 400,
      body: { ok: false, code: 'VALIDATION_ERROR', error: `${orderType} order requires a finite positive price.` },
    };
  }
  const triggerPrice =
    input?.triggerPrice !== undefined && input?.triggerPrice !== null ? Number(input.triggerPrice) : undefined;
  if (triggerPrice !== undefined && (!Number.isFinite(triggerPrice) || triggerPrice <= 0)) {
    return { status: 400, body: { ok: false, code: 'VALIDATION_ERROR', error: 'triggerPrice must be > 0.' } };
  }

  const productRaw = String(input?.product || 'INTRADAY').toUpperCase();
  const product: 'INTRADAY' | 'DELIVERY' | 'MARGIN' =
    productRaw === 'DELIVERY' || productRaw === 'CNC'
      ? 'DELIVERY'
      : productRaw === 'MARGIN' || productRaw === 'NRML'
        ? 'MARGIN'
        : 'INTRADAY';
  const exchange = resolveExchange(symbol, input?.exchange);
  const tag = sanitizeTag(input?.clientOrderId);

  const session = await getConnectedBrokerSessionById(env, userId, brokerId as IndianBrokerId);
  if (!session) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'AUTH_EXPIRED',
        reauthRequired: true,
        error: `${brokerId.toUpperCase()} is not connected in your encrypted vault. Connect first.`,
      },
    };
  }

  const { signal, clear } = withTimeoutSignal();
  try {
    // -------------------------------------------------------------------------
    // 1. DHAN (DhanHQ API v2)
    // -------------------------------------------------------------------------
    if (brokerId === 'dhan') {
      if (!session.clientId) {
        return {
          status: 401,
          body: { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, error: 'Missing Dhan Client ID in vault.' },
        };
      }
      const dhanSpec = resolveDhanSecuritySpec(symbol, input.securityId);
      if (!dhanSpec) {
        return {
          status: 400,
          body: {
            ok: false,
            code: 'VALIDATION_ERROR',
            error: `Provide Dhan securityId for "${symbol}" (not in built-in NSE liquid symbol map).`,
          },
        };
      }
      const dhanSegment =
        exchange === 'BSE'
          ? 'BSE_EQ'
          : exchange === 'NFO'
            ? 'NSE_FNO'
            : exchange === 'MCX'
              ? 'MCX_COMM'
              : dhanSpec.segment === 'IDX_I'
                ? 'NSE_EQ'
                : dhanSpec.segment;
      const dhanProduct = product === 'DELIVERY' ? 'CNC' : product === 'MARGIN' ? 'MARGIN' : 'INTRADAY';
      const dhanOrderType = orderType === 'MARKET' ? 'MARKET' : orderType === 'LIMIT' ? 'LIMIT' : 'STOP_LOSS';

      const r = await fetchFn('https://api.dhan.co/v2/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'access-token': session.accessToken,
          'client-id': session.clientId,
        },
        body: JSON.stringify({
          dhanClientId: session.clientId,
          correlationId: tag,
          transactionType: side,
          exchangeSegment: dhanSegment,
          productType: dhanProduct,
          orderType: dhanOrderType,
          validity: 'DAY',
          securityId: String(dhanSpec.securityId),
          quantity: qty,
          disclosedQuantity: 0,
          price: orderType === 'MARKET' ? 0 : price ?? 0,
          triggerPrice: orderType === 'STOP' ? triggerPrice ?? price ?? 0 : 0,
          afterMarketOrder: false,
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!r.ok) {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: {
            ok: false,
            brokerId,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            error: String(json.errorMessage || json.message || `Dhan order rejected (HTTP ${r.status}).`),
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          brokerId,
          orderId: String(json.orderId || ''),
          orderStatus: String(json.orderStatus || 'PENDING'),
          clientOrderId: tag,
          message: `Dhan ${side} ${qty} ${normalizeIndianRootSymbol(symbol)} (${dhanOrderType}) submitted.`,
        },
      };
    }

    // -------------------------------------------------------------------------
    // 2. ZERODHA (Kite Connect v3)
    // -------------------------------------------------------------------------
    if (brokerId === 'zerodha') {
      if (!session.apiKey) {
        return {
          status: 401,
          body: { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, error: 'Missing Zerodha Kite API Key in vault.' },
        };
      }
      const tradingsymbol = normalizeIndianRootSymbol(symbol);
      const kiteProduct = product === 'DELIVERY' ? 'CNC' : product === 'MARGIN' ? 'NRML' : 'MIS';
      const kiteOrderType = orderType === 'MARKET' ? 'MARKET' : orderType === 'LIMIT' ? 'LIMIT' : 'SL';

      const form = new URLSearchParams({
        tradingsymbol,
        exchange,
        transaction_type: side,
        order_type: kiteOrderType,
        quantity: String(qty),
        product: kiteProduct,
        validity: 'DAY',
        tag,
      });
      if (orderType === 'LIMIT' && price !== undefined) {
        form.set('price', String(price));
      } else if (orderType === 'STOP') {
        form.set('price', String(price ?? 0));
        form.set('trigger_price', String(triggerPrice ?? price ?? 0));
      }

      const r = await fetchFn('https://api.kite.trade/orders/regular', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          Authorization: `token ${session.apiKey}:${session.accessToken}`,
          'X-Kite-Version': '3',
        },
        body: form.toString(),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as {
        status?: string;
        data?: { order_id?: string };
        message?: string;
      };
      if (!r.ok || json.status === 'error') {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: {
            ok: false,
            brokerId,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            error: json.message || `Zerodha Kite order rejected (HTTP ${r.status}).`,
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          brokerId,
          orderId: String(json.data?.order_id || ''),
          orderStatus: 'OPEN',
          clientOrderId: tag,
          message: `Zerodha Kite ${side} ${qty} ${tradingsymbol} (${kiteOrderType}) submitted.`,
        },
      };
    }

    // -------------------------------------------------------------------------
    // 3. ANGEL ONE (SmartAPI)
    // -------------------------------------------------------------------------
    if (brokerId === 'angelone') {
      if (!session.apiKey) {
        return {
          status: 401,
          body: { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, error: 'Missing Angel One SmartAPI Key in vault.' },
        };
      }
      const root = normalizeIndianRootSymbol(symbol);
      const spec = resolveDhanSecuritySpec(symbol, input.securityId);
      const symboltoken = String(input.securityId ?? spec?.securityId ?? '').trim();
      if (!symboltoken) {
        return {
          status: 400,
          body: { ok: false, code: 'VALIDATION_ERROR', error: `Provide Angel One symboltoken (securityId) for "${symbol}".` },
        };
      }
      const angelTradingSymbol = exchange === 'NSE' && !root.endsWith('-EQ') && !/(FUT|CE|PE)$/.test(root) ? `${root}-EQ` : root;
      const angelProduct = product === 'DELIVERY' ? 'DELIVERY' : product === 'MARGIN' ? 'CARRYFORWARD' : 'INTRADAY';
      const angelOrderType = orderType === 'MARKET' ? 'MARKET' : orderType === 'LIMIT' ? 'LIMIT' : 'STOPLOSS_LIMIT';
      const r = await fetchFn('https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/placeOrder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1',
          'X-ClientPublicIP': '127.0.0.1',
          'X-MACAddress': '00:00:00:00:00:00',
          'X-PrivateKey': session.apiKey,
        },
        body: JSON.stringify({
          variety: orderType === 'STOP' ? 'STOPLOSS' : 'NORMAL',
          tradingsymbol: angelTradingSymbol,
          symboltoken,
          transactiontype: side,
          exchange,
          ordertype: angelOrderType,
          producttype: angelProduct,
          duration: 'DAY',
          price: String(orderType === 'MARKET' ? 0 : price ?? 0),
          triggerprice: String(orderType === 'STOP' ? triggerPrice ?? price ?? 0 : 0),
          squareoff: '0',
          stoploss: '0',
          quantity: String(qty),
          ordertag: tag,
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: { orderid?: string } };
      if (!r.ok || json.status === false || !json.data?.orderid) {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: {
            ok: false,
            brokerId,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            error: json.message || `Angel One order rejected (HTTP ${r.status}).`,
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          brokerId,
          orderId: String(json.data.orderid),
          orderStatus: 'OPEN',
          clientOrderId: tag,
          message: `Angel One ${side} ${qty} ${angelTradingSymbol} (${angelOrderType}) submitted.`,
        },
      };
    }

    // -------------------------------------------------------------------------
    // 4. MOTILAL OSWAL (MOFSL Open API)
    // -------------------------------------------------------------------------
    if (brokerId === 'motilal') {
      if (!session.apiKey || !session.clientId) {
        return {
          status: 401,
          body: { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, error: 'Missing Motilal Oswal API Key or Client ID.' },
        };
      }
      const spec = resolveDhanSecuritySpec(symbol, input.securityId);
      const symboltoken = Number(input.securityId ?? spec?.securityId ?? 0);
      if (!Number.isInteger(symboltoken) || symboltoken <= 0) {
        return {
          status: 400,
          body: { ok: false, code: 'VALIDATION_ERROR', error: `Provide MOFSL symboltoken (securityId) for "${symbol}".` },
        };
      }
      const mofslProduct = product === 'DELIVERY' ? 'DELIVERY' : product === 'MARGIN' ? 'NORMAL' : 'VALUEPLUS';
      const mofslOrderType = orderType === 'MARKET' ? 'MARKET' : orderType === 'LIMIT' ? 'LIMIT' : 'STOPLOSS';
      const r = await fetchFn('https://openapi.motilaloswal.com/rest/trans/v1/placeorder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: session.accessToken,
          ApiKey: session.apiKey,
          UserAgent: 'MOSL/V.1.1.0',
          SourceId: 'WEB',
          ClientLocalIp: '127.0.0.1',
          ClientPublicIp: '127.0.0.1',
          MacAddress: '00:00:00:00:00:00',
          vendorinfo: session.clientId,
        },
        body: JSON.stringify({
          clientcode: session.clientId,
          exchange,
          symboltoken,
          buyorsell: side,
          ordertype: mofslOrderType,
          producttype: mofslProduct,
          orderduration: 'DAY',
          price: orderType === 'MARKET' ? 0 : price ?? 0,
          triggerprice: orderType === 'STOP' ? triggerPrice ?? price ?? 0 : 0,
          quantityinlot: qty,
          disclosedquantity: 0,
          amoorder: 'N',
          tag,
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; message?: string; uniqueorderid?: string; data?: { uniqueorderid?: string } };
      const orderId = json.uniqueorderid || json.data?.uniqueorderid || '';
      if (!r.ok || String(json.status || '').toUpperCase() === 'ERROR' || !orderId) {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: {
            ok: false,
            brokerId,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            error: json.message || `Motilal Oswal order rejected (HTTP ${r.status}).`,
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          brokerId,
          orderId: String(orderId),
          orderStatus: 'OPEN',
          clientOrderId: tag,
          message: `Motilal Oswal ${side} ${qty} ${normalizeIndianRootSymbol(symbol)} (${mofslOrderType}) submitted.`,
        },
      };
    }

    // -------------------------------------------------------------------------
    // 5. GROWW (Groww Trade API v1)
    // -------------------------------------------------------------------------
    if (brokerId === 'groww') {
      const tradingsymbol = normalizeIndianRootSymbol(symbol);
      const growwSegment = exchange === 'NFO' ? 'FNO' : 'CASH';
      const growwProduct = product === 'DELIVERY' ? 'CNC' : product === 'MARGIN' ? 'NRML' : 'MIS';
      const growwOrderType = orderType === 'MARKET' ? 'MARKET' : orderType === 'LIMIT' ? 'LIMIT' : 'SL';
      const r = await fetchFn('https://api.groww.in/v1/order/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-API-VERSION': '1.0',
          ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
        },
        body: JSON.stringify({
          trading_symbol: tradingsymbol,
          quantity: qty,
          exchange: exchange === 'NFO' ? 'NSE' : exchange,
          segment: growwSegment,
          product: growwProduct,
          order_type: growwOrderType,
          transaction_type: side,
          validity: 'DAY',
          price: orderType === 'MARKET' ? 0 : price ?? 0,
          trigger_price: orderType === 'STOP' ? triggerPrice ?? price ?? 0 : 0,
          order_reference_id: tag,
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as {
        status?: string;
        message?: string;
        error?: { message?: string };
        payload?: { groww_order_id?: string; order_status?: string };
      };
      const orderId = String(json.payload?.groww_order_id || '');
      if (!r.ok || String(json.status || '').toUpperCase() === 'FAILURE' || !orderId) {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: {
            ok: false,
            brokerId,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            error: json.error?.message || json.message || `Groww order rejected (HTTP ${r.status}).`,
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          brokerId,
          orderId,
          orderStatus: String(json.payload?.order_status || 'OPEN'),
          clientOrderId: tag,
          message: `Groww ${side} ${qty} ${tradingsymbol} (${growwOrderType}) submitted.`,
        },
      };
    }

    // -------------------------------------------------------------------------
    // 6. SAMCO (StockNote API)
    // -------------------------------------------------------------------------
    if (brokerId === 'samco') {
      const tradingsymbol = normalizeIndianRootSymbol(symbol);
      const samcoProduct = product === 'DELIVERY' ? 'CNC' : product === 'MARGIN' ? 'NRML' : 'MIS';
      const samcoOrderType = orderType === 'MARKET' ? 'MKT' : orderType === 'LIMIT' ? 'L' : 'SL';
      const r = await fetchFn('https://api.stocknote.com/order/placeOrder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-session-token': session.accessToken,
        },
        body: JSON.stringify({
          symbolName: tradingsymbol,
          exchange,
          transactionType: side,
          orderType: samcoOrderType,
          quantity: String(qty),
          disclosedQuantity: '0',
          orderValidity: 'DAY',
          productType: samcoProduct,
          price: String(orderType === 'MARKET' ? 0 : price ?? 0),
          triggerPrice: String(orderType === 'STOP' ? triggerPrice ?? price ?? 0 : 0),
          afterMarketOrderFlag: 'NO',
          orderTag: tag,
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as {
        status?: string;
        statusMessage?: string;
        orderNumber?: string;
        orderDetails?: { orderStatus?: string };
      };
      const orderId = String(json.orderNumber || '');
      if (!r.ok || String(json.status || '').toLowerCase() === 'failure' || !orderId) {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: {
            ok: false,
            brokerId,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            error: json.statusMessage || `Samco StockNote order rejected (HTTP ${r.status}).`,
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          brokerId,
          orderId,
          orderStatus: String(json.orderDetails?.orderStatus || 'OPEN'),
          clientOrderId: tag,
          message: `Samco ${side} ${qty} ${tradingsymbol} (${samcoOrderType}) submitted.`,
        },
      };
    }

    // -------------------------------------------------------------------------
    // 7. 5PAISA (XStream OpenAPI)
    // -------------------------------------------------------------------------
    if (brokerId === 'fivepaisa') {
      if (!session.clientId) {
        return {
          status: 401,
          body: { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, error: 'Missing 5paisa Client Code in vault.' },
        };
      }
      const tradingsymbol = normalizeIndianRootSymbol(symbol);
      const spec = resolveDhanSecuritySpec(symbol, input.securityId);
      const scripCode = Number(input.securityId ?? spec?.securityId ?? 0);
      const r = await fetchFn('https://Openapi.5paisa.com/VendorsAPI/Service1.svc/V1/PlaceOrderRequest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `bearer ${session.accessToken}`,
        },
        body: JSON.stringify({
          head: { key: session.apiKey || session.clientId },
          body: {
            ClientCode: session.clientId,
            OrderType: side === 'BUY' ? 'B' : 'S',
            Exchange: exchange === 'BSE' ? 'B' : exchange === 'MCX' ? 'M' : 'N',
            ExchangeType: exchange === 'NFO' ? 'D' : 'C',
            ...(scripCode > 0 ? { ScripCode: scripCode } : { ScripData: tradingsymbol }),
            Price: orderType === 'MARKET' ? 0 : price ?? 0,
            Qty: qty,
            StopLossPrice: orderType === 'STOP' ? triggerPrice ?? price ?? 0 : 0,
            IsIntraday: product === 'INTRADAY',
            iOrderValidity: 0,
            DisQty: 0,
            RemoteOrderID: tag,
          },
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as {
        body?: { Status?: number; Message?: string; BrokerOrderId?: string | number; ExchOrderID?: string };
      };
      const orderId = String(json.body?.BrokerOrderId || json.body?.ExchOrderID || '');
      if (!r.ok || (json.body?.Status !== undefined && json.body.Status !== 0) || !orderId) {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: {
            ok: false,
            brokerId,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            error: json.body?.Message || `5paisa order rejected (HTTP ${r.status}).`,
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          brokerId,
          orderId,
          orderStatus: 'OPEN',
          clientOrderId: tag,
          message: `5paisa ${side} ${qty} ${tradingsymbol} (${orderType}) submitted.`,
        },
      };
    }

    // -------------------------------------------------------------------------
    // 8. SAHI (Sahi Trading API v1)
    // -------------------------------------------------------------------------
    if (brokerId === 'sahi') {
      const tradingsymbol = normalizeIndianRootSymbol(symbol);
      const sahiProduct = product === 'DELIVERY' ? 'CNC' : product === 'MARGIN' ? 'NRML' : 'MIS';
      const sahiOrderType = orderType === 'MARKET' ? 'MARKET' : orderType === 'LIMIT' ? 'LIMIT' : 'SL';
      const r = await fetchFn('https://api.sahi.com/v1/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
        },
        body: JSON.stringify({
          client_id: session.clientId,
          symbol: tradingsymbol,
          exchange,
          side,
          order_type: sahiOrderType,
          product: sahiProduct,
          quantity: qty,
          price: orderType === 'MARKET' ? 0 : price ?? 0,
          trigger_price: orderType === 'STOP' ? triggerPrice ?? price ?? 0 : 0,
          validity: 'DAY',
          tag,
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as {
        status?: string;
        message?: string;
        error?: string;
        data?: { order_id?: string; status?: string };
      };
      const orderId = String(json.data?.order_id || '');
      if (!r.ok || String(json.status || '').toLowerCase() === 'error' || !orderId) {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: {
            ok: false,
            brokerId,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            error: json.message || json.error || `Sahi order rejected (HTTP ${r.status}).`,
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          brokerId,
          orderId,
          orderStatus: String(json.data?.status || 'OPEN'),
          clientOrderId: tag,
          message: `Sahi ${side} ${qty} ${tradingsymbol} (${sahiOrderType}) submitted.`,
        },
      };
    }

    // -------------------------------------------------------------------------
    // 9. FYERS CLOUD (FYERS API v3 Orders Sync)
    // -------------------------------------------------------------------------
    if (brokerId === 'fyers') {
      const fyersAppId = session.apiKey || '';
      if (!fyersAppId) {
        return {
          status: 401,
          body: { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, error: 'Missing FYERS App ID in vault.' },
        };
      }
      const root = normalizeIndianRootSymbol(symbol);
      const fyersSym = symbol.includes(':')
        ? symbol
        : exchange === 'NSE' && !root.endsWith('-EQ') && !/(FUT|CE|PE)$/.test(root)
          ? `NSE:${root}-EQ`
          : `${exchange}:${root}`;
      const fyersType = orderType === 'MARKET' ? 2 : orderType === 'LIMIT' ? 1 : 4;
      const fyersProduct = product === 'DELIVERY' ? 'CNC' : product === 'MARGIN' ? 'MARGIN' : 'INTRADAY';
      const r = await fetchFn('https://api-t1.fyers.in/api/v3/orders/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `${fyersAppId}:${session.accessToken}`,
        },
        body: JSON.stringify({
          symbol: fyersSym,
          qty,
          type: fyersType,
          side: side === 'BUY' ? 1 : -1,
          productType: fyersProduct,
          limitPrice: orderType === 'MARKET' ? 0 : price ?? 0,
          stopPrice: orderType === 'STOP' ? triggerPrice ?? price ?? 0 : 0,
          validity: 'DAY',
          disclosedQty: 0,
          offlineOrder: false,
          orderTag: tag,
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { s?: string; id?: string; message?: string };
      const orderId = String(json.id || '');
      if (!r.ok || json.s === 'error' || !orderId) {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: {
            ok: false,
            brokerId,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            error: json.message || `FYERS order rejected (HTTP ${r.status}).`,
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          brokerId,
          orderId,
          orderStatus: 'OPEN',
          clientOrderId: tag,
          message: `FYERS ${side} ${qty} ${fyersSym} (${orderType}) submitted.`,
        },
      };
    }

    // -------------------------------------------------------------------------
    // 10. UPSTOX (Upstox API v2 HFT Order Place)
    // -------------------------------------------------------------------------
    const instrumentToken = (input.instrumentToken || '').trim() || resolveUpstoxInstrumentKey(symbol);
    const upstoxProduct = product === 'DELIVERY' ? 'D' : 'I';
    const upstoxOrderType = orderType === 'MARKET' ? 'MARKET' : orderType === 'LIMIT' ? 'LIMIT' : 'SL';

    const r = await fetchFn('https://api-hft.upstox.com/v2/order/place', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${session.accessToken}`,
      },
      body: JSON.stringify({
        quantity: qty,
        product: upstoxProduct,
        validity: 'DAY',
        price: orderType === 'MARKET' ? 0 : price ?? 0,
        tag,
        instrument_token: instrumentToken,
        order_type: upstoxOrderType,
        transaction_type: side,
        disclosed_quantity: 0,
        trigger_price: orderType === 'STOP' ? triggerPrice ?? price ?? 0 : 0,
        is_amo: false,
      }),
      signal,
    });
    const json = (await r.json().catch(() => ({}))) as {
      status?: string;
      data?: { order_id?: string };
      errors?: Array<{ message?: string }>;
      message?: string;
    };
    if (!r.ok || json.status === 'error') {
      const authExp = r.status === 401 || r.status === 403;
      return {
        status: authExp ? 401 : 400,
        body: {
          ok: false,
          brokerId,
          code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
          reauthRequired: authExp,
          error: json.errors?.[0]?.message || json.message || `Upstox order rejected (HTTP ${r.status}).`,
        },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        brokerId,
        orderId: String(json.data?.order_id || ''),
        orderStatus: 'OPEN',
        clientOrderId: tag,
        message: `Upstox ${side} ${qty} ${normalizeIndianRootSymbol(symbol)} (${upstoxOrderType}) submitted.`,
      },
    };
  } catch (err) {
    return {
      status: 504,
      body: {
        ok: false,
        brokerId,
        code: 'AMBIGUOUS_TIMEOUT',
        ambiguous: true,
        error: err instanceof Error ? err.message : `${brokerId} order request failed — verify order book before retrying.`,
      },
    };
  } finally {
    clear();
  }
}

/**
 * Modifies an open order on Dhan, Zerodha, or Upstox.
 */
export async function modifyIndianBrokerOrder(
  env: WorkerEnv,
  userId: string,
  input: IndianBrokerModifyOrderInput,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const brokerRaw = String(input?.brokerId || '').trim().toLowerCase();
  if (!isLiveIndianExecutionBrokerId(brokerRaw)) {
    return { status: 400, body: { ok: false, error: 'Unsupported live execution broker.' } };
  }
  const brokerId: LiveIndianExecutionBrokerId = brokerRaw;
  const orderId = String(input?.orderId || '').trim().slice(0, 96);
  if (!orderId) {
    return { status: 400, body: { ok: false, error: 'orderId is required.' } };
  }
  if (input.qty !== undefined && (!Number.isInteger(Number(input.qty)) || Number(input.qty) < 1)) {
    return { status: 400, body: { ok: false, error: 'Modified qty must be a positive integer.' } };
  }
  if (input.price !== undefined && (!Number.isFinite(Number(input.price)) || Number(input.price) <= 0)) {
    return { status: 400, body: { ok: false, error: 'Modified price must be > 0.' } };
  }

  const session = await getConnectedBrokerSessionById(env, userId, brokerId as IndianBrokerId);
  if (!session) {
    return { status: 401, body: { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, error: `${brokerId} not connected.` } };
  }

  const { signal, clear } = withTimeoutSignal();
  try {
    if (brokerId === 'dhan') {
      if (!session.clientId) {
        return { status: 401, body: { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, error: 'Missing Dhan Client ID.' } };
      }
      const r = await fetchFn(`https://api.dhan.co/v2/orders/${encodeURIComponent(orderId)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'access-token': session.accessToken,
          'client-id': session.clientId,
        },
        body: JSON.stringify({
          dhanClientId: session.clientId,
          orderId,
          orderType: input.orderType === 'MARKET' ? 'MARKET' : input.orderType === 'STOP' ? 'STOP_LOSS' : 'LIMIT',
          validity: 'DAY',
          ...(input.qty !== undefined ? { quantity: Number(input.qty) } : {}),
          ...(input.price !== undefined ? { price: Number(input.price) } : {}),
          ...(input.triggerPrice !== undefined ? { triggerPrice: Number(input.triggerPrice) } : {}),
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!r.ok) {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: { ok: false, reauthRequired: authExp, error: String(json.errorMessage || json.message || `Dhan modify failed (HTTP ${r.status}).`) },
        };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Dhan order ${orderId} modified.` } };
    }

    if (brokerId === 'zerodha') {
      if (!session.apiKey) {
        return { status: 401, body: { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, error: 'Missing Zerodha API Key.' } };
      }
      const form = new URLSearchParams();
      if (input.qty !== undefined) form.set('quantity', String(Number(input.qty)));
      if (input.price !== undefined) form.set('price', String(Number(input.price)));
      if (input.triggerPrice !== undefined) form.set('trigger_price', String(Number(input.triggerPrice)));
      if (input.orderType) {
        form.set('order_type', input.orderType === 'MARKET' ? 'MARKET' : input.orderType === 'STOP' ? 'SL' : 'LIMIT');
      }
      const r = await fetchFn(`https://api.kite.trade/orders/regular/${encodeURIComponent(orderId)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          Authorization: `token ${session.apiKey}:${session.accessToken}`,
          'X-Kite-Version': '3',
        },
        body: form.toString(),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; message?: string };
      if (!r.ok || json.status === 'error') {
        const authExp = r.status === 401 || r.status === 403;
        return {
          status: authExp ? 401 : 400,
          body: { ok: false, reauthRequired: authExp, error: json.message || `Zerodha modify failed (HTTP ${r.status}).` },
        };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Zerodha order ${orderId} modified.` } };
    }

    if (brokerId === 'angelone') {
      if (!session.apiKey) {
        return { status: 401, body: { ok: false, reauthRequired: true, error: 'Missing Angel One API Key.' } };
      }
      const r = await fetchFn('https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/modifyOrder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1',
          'X-ClientPublicIP': '127.0.0.1',
          'X-MACAddress': '00:00:00:00:00:00',
          'X-PrivateKey': session.apiKey,
        },
        body: JSON.stringify({
          variety: input.orderType === 'STOP' ? 'STOPLOSS' : 'NORMAL',
          orderid: orderId,
          ordertype: input.orderType === 'MARKET' ? 'MARKET' : input.orderType === 'STOP' ? 'STOPLOSS_LIMIT' : 'LIMIT',
          duration: 'DAY',
          ...(input.qty !== undefined ? { quantity: String(Number(input.qty)) } : {}),
          ...(input.price !== undefined ? { price: String(Number(input.price)) } : {}),
          ...(input.triggerPrice !== undefined ? { triggerprice: String(Number(input.triggerPrice)) } : {}),
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: boolean; message?: string };
      if (!r.ok || json.status === false) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.message || `Angel One modify failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Angel One order ${orderId} modified.` } };
    }

    if (brokerId === 'motilal') {
      if (!session.apiKey || !session.clientId) {
        return { status: 401, body: { ok: false, reauthRequired: true, error: 'Missing Motilal Oswal API Key or Client ID.' } };
      }
      const r = await fetchFn('https://openapi.motilaloswal.com/rest/trans/v1/modifyorder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: session.accessToken,
          ApiKey: session.apiKey,
          UserAgent: 'MOSL/V.1.1.0',
          SourceId: 'WEB',
          ClientLocalIp: '127.0.0.1',
          ClientPublicIp: '127.0.0.1',
          MacAddress: '00:00:00:00:00:00',
          vendorinfo: session.clientId,
        },
        body: JSON.stringify({
          clientcode: session.clientId,
          uniqueorderid: orderId,
          newordertype: input.orderType === 'MARKET' ? 'MARKET' : input.orderType === 'STOP' ? 'STOPLOSS' : 'LIMIT',
          neworderduration: 'DAY',
          ...(input.qty !== undefined ? { newquantityinlot: Number(input.qty) } : {}),
          ...(input.price !== undefined ? { newprice: Number(input.price) } : {}),
          ...(input.triggerPrice !== undefined ? { newtriggerprice: Number(input.triggerPrice) } : {}),
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; message?: string };
      if (!r.ok || String(json.status || '').toUpperCase() === 'ERROR') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.message || `Motilal Oswal modify failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Motilal Oswal order ${orderId} modified.` } };
    }

    if (brokerId === 'groww') {
      const r = await fetchFn('https://api.groww.in/v1/order/modify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-API-VERSION': '1.0',
          ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
        },
        body: JSON.stringify({
          groww_order_id: orderId,
          segment: 'CASH',
          order_type: input.orderType === 'MARKET' ? 'MARKET' : input.orderType === 'STOP' ? 'SL' : 'LIMIT',
          ...(input.qty !== undefined ? { quantity: Number(input.qty) } : {}),
          ...(input.price !== undefined ? { price: Number(input.price) } : {}),
          ...(input.triggerPrice !== undefined ? { trigger_price: Number(input.triggerPrice) } : {}),
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; message?: string; error?: { message?: string } };
      if (!r.ok || String(json.status || '').toUpperCase() === 'FAILURE') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.error?.message || json.message || `Groww modify failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Groww order ${orderId} modified.` } };
    }

    if (brokerId === 'samco') {
      const r = await fetchFn('https://api.stocknote.com/order/modifyOrder', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-session-token': session.accessToken,
        },
        body: JSON.stringify({
          orderNumber: orderId,
          orderType: input.orderType === 'MARKET' ? 'MKT' : input.orderType === 'STOP' ? 'SL' : 'L',
          orderValidity: 'DAY',
          ...(input.qty !== undefined ? { quantity: String(Number(input.qty)) } : {}),
          ...(input.price !== undefined ? { price: String(Number(input.price)) } : {}),
          ...(input.triggerPrice !== undefined ? { triggerPrice: String(Number(input.triggerPrice)) } : {}),
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; statusMessage?: string };
      if (!r.ok || String(json.status || '').toLowerCase() === 'failure') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.statusMessage || `Samco modify failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Samco order ${orderId} modified.` } };
    }

    if (brokerId === 'fivepaisa') {
      if (!session.clientId) {
        return { status: 401, body: { ok: false, reauthRequired: true, error: 'Missing 5paisa Client Code.' } };
      }
      const r = await fetchFn('https://Openapi.5paisa.com/VendorsAPI/Service1.svc/V1/ModifyOrderRequest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `bearer ${session.accessToken}`,
        },
        body: JSON.stringify({
          head: { key: session.apiKey || session.clientId },
          body: {
            ClientCode: session.clientId,
            ExchOrderID: orderId,
            ...(input.qty !== undefined ? { Qty: Number(input.qty) } : {}),
            ...(input.price !== undefined ? { Price: Number(input.price) } : {}),
            ...(input.triggerPrice !== undefined ? { StopLossPrice: Number(input.triggerPrice) } : {}),
          },
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { body?: { Status?: number; Message?: string } };
      if (!r.ok || (json.body?.Status !== undefined && json.body.Status !== 0)) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.body?.Message || `5paisa modify failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `5paisa order ${orderId} modified.` } };
    }

    if (brokerId === 'sahi') {
      const r = await fetchFn(`https://api.sahi.com/v1/orders/${encodeURIComponent(orderId)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
        },
        body: JSON.stringify({
          order_type: input.orderType === 'MARKET' ? 'MARKET' : input.orderType === 'STOP' ? 'SL' : 'LIMIT',
          ...(input.qty !== undefined ? { quantity: Number(input.qty) } : {}),
          ...(input.price !== undefined ? { price: Number(input.price) } : {}),
          ...(input.triggerPrice !== undefined ? { trigger_price: Number(input.triggerPrice) } : {}),
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; message?: string };
      if (!r.ok || String(json.status || '').toLowerCase() === 'error') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.message || `Sahi modify failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Sahi order ${orderId} modified.` } };
    }

    if (brokerId === 'fyers') {
      const fyersAppId = session.apiKey || '';
      if (!fyersAppId) {
        return { status: 401, body: { ok: false, reauthRequired: true, error: 'Missing FYERS App ID.' } };
      }
      const r = await fetchFn('https://api-t1.fyers.in/api/v3/orders/sync', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `${fyersAppId}:${session.accessToken}`,
        },
        body: JSON.stringify({
          id: orderId,
          type: input.orderType === 'MARKET' ? 2 : input.orderType === 'STOP' ? 4 : 1,
          ...(input.qty !== undefined ? { qty: Number(input.qty) } : {}),
          ...(input.price !== undefined ? { limitPrice: Number(input.price) } : {}),
          ...(input.triggerPrice !== undefined ? { stopPrice: Number(input.triggerPrice) } : {}),
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { s?: string; message?: string };
      if (!r.ok || json.s === 'error') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.message || `FYERS modify failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `FYERS order ${orderId} modified.` } };
    }

    // Upstox
    const r = await fetchFn('https://api-hft.upstox.com/v2/order/modify', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${session.accessToken}`,
      },
      body: JSON.stringify({
        order_id: orderId,
        validity: 'DAY',
        order_type: input.orderType === 'MARKET' ? 'MARKET' : input.orderType === 'STOP' ? 'SL' : 'LIMIT',
        ...(input.qty !== undefined ? { quantity: Number(input.qty) } : {}),
        ...(input.price !== undefined ? { price: Number(input.price) } : {}),
        ...(input.triggerPrice !== undefined ? { trigger_price: Number(input.triggerPrice) } : {}),
      }),
      signal,
    });
    const json = (await r.json().catch(() => ({}))) as { status?: string; errors?: Array<{ message?: string }>; message?: string };
    if (!r.ok || json.status === 'error') {
      const authExp = r.status === 401 || r.status === 403;
      return {
        status: authExp ? 401 : 400,
        body: { ok: false, reauthRequired: authExp, error: json.errors?.[0]?.message || json.message || `Upstox modify failed (HTTP ${r.status}).` },
      };
    }
    return { status: 200, body: { ok: true, brokerId, orderId, message: `Upstox order ${orderId} modified.` } };
  } catch (err) {
    return { status: 504, body: { ok: false, error: err instanceof Error ? err.message : 'Modify order timed out.' } };
  } finally {
    clear();
  }
}

/**
 * Cancels an open order on Dhan, Zerodha, or Upstox.
 */
export async function cancelIndianBrokerOrder(
  env: WorkerEnv,
  userId: string,
  brokerIdRaw: string,
  orderIdRaw: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const brokerRaw = String(brokerIdRaw || '').trim().toLowerCase();
  if (!isLiveIndianExecutionBrokerId(brokerRaw)) {
    return { status: 400, body: { ok: false, error: 'Unsupported live execution broker.' } };
  }
  const brokerId: LiveIndianExecutionBrokerId = brokerRaw;
  const orderId = String(orderIdRaw || '').trim().slice(0, 96);
  if (!orderId) {
    return { status: 400, body: { ok: false, error: 'orderId is required.' } };
  }
  const session = await getConnectedBrokerSessionById(env, userId, brokerId as IndianBrokerId);
  if (!session) {
    return { status: 401, body: { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, error: `${brokerId} not connected.` } };
  }

  const { signal, clear } = withTimeoutSignal();
  try {
    if (brokerId === 'dhan') {
      const r = await fetchFn(`https://api.dhan.co/v2/orders/${encodeURIComponent(orderId)}`, {
        method: 'DELETE',
        headers: {
          Accept: 'application/json',
          'access-token': session.accessToken,
          ...(session.clientId ? { 'client-id': session.clientId } : {}),
        },
        signal,
      });
      if (!r.ok) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: `Dhan cancel failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Dhan order ${orderId} cancelled.` } };
    }

    if (brokerId === 'zerodha') {
      if (!session.apiKey) {
        return { status: 401, body: { ok: false, reauthRequired: true, error: 'Missing Zerodha API Key.' } };
      }
      const r = await fetchFn(`https://api.kite.trade/orders/regular/${encodeURIComponent(orderId)}`, {
        method: 'DELETE',
        headers: {
          Accept: 'application/json',
          Authorization: `token ${session.apiKey}:${session.accessToken}`,
          'X-Kite-Version': '3',
        },
        signal,
      });
      if (!r.ok) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: `Zerodha cancel failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Zerodha order ${orderId} cancelled.` } };
    }

    if (brokerId === 'angelone') {
      if (!session.apiKey) {
        return { status: 401, body: { ok: false, reauthRequired: true, error: 'Missing Angel One API Key.' } };
      }
      const r = await fetchFn('https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/cancelOrder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1',
          'X-ClientPublicIP': '127.0.0.1',
          'X-MACAddress': '00:00:00:00:00:00',
          'X-PrivateKey': session.apiKey,
        },
        body: JSON.stringify({ variety: 'NORMAL', orderid: orderId }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: boolean; message?: string };
      if (!r.ok || json.status === false) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.message || `Angel One cancel failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Angel One order ${orderId} cancelled.` } };
    }

    if (brokerId === 'motilal') {
      if (!session.apiKey || !session.clientId) {
        return { status: 401, body: { ok: false, reauthRequired: true, error: 'Missing Motilal Oswal API Key or Client ID.' } };
      }
      const r = await fetchFn('https://openapi.motilaloswal.com/rest/trans/v1/cancelorder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: session.accessToken,
          ApiKey: session.apiKey,
          UserAgent: 'MOSL/V.1.1.0',
          SourceId: 'WEB',
          ClientLocalIp: '127.0.0.1',
          ClientPublicIp: '127.0.0.1',
          MacAddress: '00:00:00:00:00:00',
          vendorinfo: session.clientId,
        },
        body: JSON.stringify({ clientcode: session.clientId, uniqueorderid: orderId }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; message?: string };
      if (!r.ok || String(json.status || '').toUpperCase() === 'ERROR') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.message || `Motilal Oswal cancel failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Motilal Oswal order ${orderId} cancelled.` } };
    }

    if (brokerId === 'groww') {
      const r = await fetchFn('https://api.groww.in/v1/order/cancel', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-API-VERSION': '1.0',
          ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
        },
        body: JSON.stringify({ groww_order_id: orderId, segment: 'CASH' }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; message?: string; error?: { message?: string } };
      if (!r.ok || String(json.status || '').toUpperCase() === 'FAILURE') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.error?.message || json.message || `Groww cancel failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Groww order ${orderId} cancelled.` } };
    }

    if (brokerId === 'samco') {
      const r = await fetchFn(`https://api.stocknote.com/order/cancelOrder?orderNumber=${encodeURIComponent(orderId)}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json', 'x-session-token': session.accessToken },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; statusMessage?: string };
      if (!r.ok || String(json.status || '').toLowerCase() === 'failure') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.statusMessage || `Samco cancel failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Samco order ${orderId} cancelled.` } };
    }

    if (brokerId === 'fivepaisa') {
      if (!session.clientId) {
        return { status: 401, body: { ok: false, reauthRequired: true, error: 'Missing 5paisa Client Code.' } };
      }
      const r = await fetchFn('https://Openapi.5paisa.com/VendorsAPI/Service1.svc/V1/CancelOrderRequest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `bearer ${session.accessToken}`,
        },
        body: JSON.stringify({
          head: { key: session.apiKey || session.clientId },
          body: { ClientCode: session.clientId, ExchOrderID: orderId },
        }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { body?: { Status?: number; Message?: string } };
      if (!r.ok || (json.body?.Status !== undefined && json.body.Status !== 0)) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.body?.Message || `5paisa cancel failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `5paisa order ${orderId} cancelled.` } };
    }

    if (brokerId === 'sahi') {
      const r = await fetchFn(`https://api.sahi.com/v1/orders/${encodeURIComponent(orderId)}`, {
        method: 'DELETE',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
        },
        signal,
      });
      if (!r.ok) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: `Sahi cancel failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `Sahi order ${orderId} cancelled.` } };
    }

    if (brokerId === 'fyers') {
      const fyersAppId = session.apiKey || '';
      if (!fyersAppId) {
        return { status: 401, body: { ok: false, reauthRequired: true, error: 'Missing FYERS App ID.' } };
      }
      const r = await fetchFn('https://api-t1.fyers.in/api/v3/orders/sync', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `${fyersAppId}:${session.accessToken}`,
        },
        body: JSON.stringify({ id: orderId }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { s?: string; message?: string };
      if (!r.ok || json.s === 'error') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: json.message || `FYERS cancel failed (HTTP ${r.status}).` } };
      }
      return { status: 200, body: { ok: true, brokerId, orderId, message: `FYERS order ${orderId} cancelled.` } };
    }

    const r = await fetchFn(`https://api-hft.upstox.com/v2/order/cancel?order_id=${encodeURIComponent(orderId)}`, {
      method: 'DELETE',
      headers: { Accept: 'application/json', Authorization: `Bearer ${session.accessToken}` },
      signal,
    });
    if (!r.ok) {
      const authExp = r.status === 401 || r.status === 403;
      return { status: authExp ? 401 : 400, body: { ok: false, reauthRequired: authExp, error: `Upstox cancel failed (HTTP ${r.status}).` } };
    }
    return { status: 200, body: { ok: true, brokerId, orderId, message: `Upstox order ${orderId} cancelled.` } };
  } catch (err) {
    return { status: 504, body: { ok: false, error: err instanceof Error ? err.message : 'Cancel order timed out.' } };
  } finally {
    clear();
  }
}

/**
 * Fetches live order book from Dhan, Zerodha, or Upstox.
 */
export async function fetchIndianBrokerOrders(
  env: WorkerEnv,
  userId: string,
  brokerIdRaw: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const brokerRaw = String(brokerIdRaw || '').trim().toLowerCase();
  if (!isLiveIndianExecutionBrokerId(brokerRaw)) {
    return { status: 400, body: { ok: false, orders: [], error: 'Unsupported live execution broker.' } };
  }
  const brokerId: LiveIndianExecutionBrokerId = brokerRaw;
  const session = await getConnectedBrokerSessionById(env, userId, brokerId as IndianBrokerId);
  if (!session) {
    return { status: 401, body: { ok: false, orders: [], reauthRequired: true, error: `${brokerId} not connected.` } };
  }

  const { signal, clear } = withTimeoutSignal();
  try {
    if (brokerId === 'dhan') {
      const r = await fetchFn('https://api.dhan.co/v2/orders', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'access-token': session.accessToken,
          ...(session.clientId ? { 'client-id': session.clientId } : {}),
        },
        signal,
      });
      const json = (await r.json().catch(() => ([]))) as unknown;
      if (!r.ok) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, orders: [], reauthRequired: authExp, error: `Dhan orders sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json) ? json : [];
      const orders: NormalizedIndianBrokerOrder[] = rows.map((row: any) => ({
        orderId: String(row.orderId || ''),
        brokerId: 'dhan',
        symbol: String(row.tradingSymbol || row.securityId || ''),
        side: String(row.transactionType || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        orderType: String(row.orderType || 'LIMIT'),
        qty: Number(row.quantity ?? 0),
        filledQty: Number(row.filledQty ?? 0),
        price: Number(row.price ?? 0),
        status: String(row.orderStatus || 'PENDING'),
        product: row.productType ? String(row.productType) : undefined,
        tag: row.correlationId ? String(row.correlationId) : undefined,
        updatedAt: row.updateTime ? String(row.updateTime) : undefined,
      }));
      return { status: 200, body: { ok: true, brokerId, orders } };
    }

    if (brokerId === 'zerodha') {
      if (!session.apiKey) {
        return { status: 401, body: { ok: false, orders: [], reauthRequired: true, error: 'Missing Zerodha API Key.' } };
      }
      const r = await fetchFn('https://api.kite.trade/orders', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `token ${session.apiKey}:${session.accessToken}`,
          'X-Kite-Version': '3',
        },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { data?: unknown[] };
      if (!r.ok) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, orders: [], reauthRequired: authExp, error: `Zerodha orders sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.data) ? json.data : [];
      const orders: NormalizedIndianBrokerOrder[] = rows.map((row: any) => ({
        orderId: String(row.order_id || ''),
        brokerId: 'zerodha',
        symbol: String(row.tradingsymbol || ''),
        side: String(row.transaction_type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        orderType: String(row.order_type || 'LIMIT'),
        qty: Number(row.quantity ?? 0),
        filledQty: Number(row.filled_quantity ?? 0),
        price: Number(row.average_price || row.price || 0),
        status: String(row.status || 'OPEN'),
        product: row.product ? String(row.product) : undefined,
        tag: row.tag ? String(row.tag) : undefined,
        updatedAt: row.order_timestamp ? String(row.order_timestamp) : undefined,
      }));
      return { status: 200, body: { ok: true, brokerId, orders } };
    }

    if (brokerId === 'angelone') {
      if (!session.apiKey) {
        return { status: 401, body: { ok: false, orders: [], reauthRequired: true, error: 'Missing Angel One API Key.' } };
      }
      const r = await fetchFn('https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/getOrderBook', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1',
          'X-ClientPublicIP': '127.0.0.1',
          'X-MACAddress': '00:00:00:00:00:00',
          'X-PrivateKey': session.apiKey,
        },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: boolean; data?: unknown[] };
      if (!r.ok || json.status === false) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, orders: [], reauthRequired: authExp, error: `Angel One orders sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.data) ? json.data : [];
      const orders: NormalizedIndianBrokerOrder[] = rows.map((row: any) => ({
        orderId: String(row.orderid || ''),
        brokerId: 'angelone',
        symbol: String(row.tradingsymbol || ''),
        side: String(row.transactiontype || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        orderType: String(row.ordertype || 'LIMIT'),
        qty: Number(row.quantity ?? 0),
        filledQty: Number(row.filledshares ?? 0),
        price: Number(row.averageprice || row.price || 0),
        status: String(row.orderstatus || row.status || 'OPEN'),
        product: row.producttype ? String(row.producttype) : undefined,
        tag: row.ordertag ? String(row.ordertag) : undefined,
        updatedAt: row.updatetime ? String(row.updatetime) : undefined,
      }));
      return { status: 200, body: { ok: true, brokerId, orders } };
    }

    if (brokerId === 'motilal') {
      if (!session.apiKey || !session.clientId) {
        return { status: 401, body: { ok: false, orders: [], reauthRequired: true, error: 'Missing Motilal Oswal API Key or Client ID.' } };
      }
      const r = await fetchFn('https://openapi.motilaloswal.com/rest/book/v2/getorderbook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: session.accessToken,
          ApiKey: session.apiKey,
          UserAgent: 'MOSL/V.1.1.0',
          SourceId: 'WEB',
          ClientLocalIp: '127.0.0.1',
          ClientPublicIp: '127.0.0.1',
          MacAddress: '00:00:00:00:00:00',
          vendorinfo: session.clientId,
        },
        body: JSON.stringify({ clientcode: session.clientId }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; data?: unknown[] };
      if (!r.ok || String(json.status || '').toUpperCase() === 'ERROR') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, orders: [], reauthRequired: authExp, error: `Motilal Oswal orders sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.data) ? json.data : [];
      const orders: NormalizedIndianBrokerOrder[] = rows.map((row: any) => ({
        orderId: String(row.uniqueorderid || row.orderid || ''),
        brokerId: 'motilal',
        symbol: String(row.symbol || row.tradingsymbol || ''),
        side: String(row.buyorsell || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        orderType: String(row.ordertype || 'LIMIT'),
        qty: Number(row.orderqty ?? row.quantityinlot ?? 0),
        filledQty: Number(row.qtytradedtoday ?? 0),
        price: Number(row.averageprice || row.price || 0),
        status: String(row.orderstatus || 'OPEN'),
        product: row.producttype ? String(row.producttype) : undefined,
        tag: row.tag ? String(row.tag) : undefined,
      }));
      return { status: 200, body: { ok: true, brokerId, orders } };
    }

    if (brokerId === 'groww') {
      const r = await fetchFn('https://api.groww.in/v1/order/list', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-API-VERSION': '1.0',
          ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
        },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; payload?: { order_list?: unknown[] } | unknown[] };
      if (!r.ok || String(json.status || '').toUpperCase() === 'FAILURE') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, orders: [], reauthRequired: authExp, error: `Groww orders sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.payload)
        ? json.payload
        : Array.isArray(json.payload?.order_list)
          ? json.payload.order_list
          : [];
      const orders: NormalizedIndianBrokerOrder[] = rows.map((row: any) => ({
        orderId: String(row.groww_order_id || row.order_id || ''),
        brokerId: 'groww',
        symbol: String(row.trading_symbol || ''),
        side: String(row.transaction_type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        orderType: String(row.order_type || 'LIMIT'),
        qty: Number(row.quantity ?? 0),
        filledQty: Number(row.filled_quantity ?? 0),
        price: Number(row.average_fill_price || row.price || 0),
        status: String(row.order_status || 'OPEN'),
        product: row.product ? String(row.product) : undefined,
        tag: row.order_reference_id ? String(row.order_reference_id) : undefined,
      }));
      return { status: 200, body: { ok: true, brokerId, orders } };
    }

    if (brokerId === 'samco') {
      const r = await fetchFn('https://api.stocknote.com/order/orderBook', {
        method: 'GET',
        headers: { Accept: 'application/json', 'x-session-token': session.accessToken },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; orderBookDetails?: unknown[] };
      if (!r.ok || String(json.status || '').toLowerCase() === 'failure') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, orders: [], reauthRequired: authExp, error: `Samco orders sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.orderBookDetails) ? json.orderBookDetails : [];
      const orders: NormalizedIndianBrokerOrder[] = rows.map((row: any) => ({
        orderId: String(row.orderNumber || ''),
        brokerId: 'samco',
        symbol: String(row.tradingSymbol || row.symbolName || ''),
        side: String(row.transactionType || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        orderType: String(row.orderType || 'LIMIT'),
        qty: Number(row.totalQuantity ?? row.quantity ?? 0),
        filledQty: Number(row.filledQuantity ?? 0),
        price: Number(row.averagePrice || row.orderPrice || 0),
        status: String(row.orderStatus || 'OPEN'),
        product: row.productCode ? String(row.productCode) : undefined,
        tag: row.orderTag ? String(row.orderTag) : undefined,
      }));
      return { status: 200, body: { ok: true, brokerId, orders } };
    }

    if (brokerId === 'fivepaisa') {
      if (!session.clientId) {
        return { status: 401, body: { ok: false, orders: [], reauthRequired: true, error: 'Missing 5paisa Client Code.' } };
      }
      const r = await fetchFn('https://Openapi.5paisa.com/VendorsAPI/Service1.svc/V2/OrderBook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `bearer ${session.accessToken}`,
        },
        body: JSON.stringify({ head: { key: session.apiKey || session.clientId }, body: { ClientCode: session.clientId } }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { body?: { Status?: number; OrderBookDetail?: unknown[] } };
      if (!r.ok || (json.body?.Status !== undefined && json.body.Status !== 0)) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, orders: [], reauthRequired: authExp, error: `5paisa orders sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.body?.OrderBookDetail) ? json.body.OrderBookDetail : [];
      const orders: NormalizedIndianBrokerOrder[] = rows.map((row: any) => ({
        orderId: String(row.BrokerOrderId || row.ExchOrderID || ''),
        brokerId: 'fivepaisa',
        symbol: String(row.ScripName || row.ScripCode || ''),
        side: String(row.BuySell || 'B').toUpperCase().startsWith('S') ? 'SELL' : 'BUY',
        orderType: row.AtMarket === 'Y' ? 'MARKET' : 'LIMIT',
        qty: Number(row.Qty ?? 0),
        filledQty: Number(row.TradedQty ?? 0),
        price: Number(row.Rate || 0),
        status: String(row.OrderStatus || 'OPEN'),
        product: row.DelvIntra === 'I' ? 'MIS' : 'CNC',
        tag: row.RemoteOrderID ? String(row.RemoteOrderID) : undefined,
      }));
      return { status: 200, body: { ok: true, brokerId, orders } };
    }

    if (brokerId === 'sahi') {
      const r = await fetchFn('https://api.sahi.com/v1/orders', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
        },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; data?: unknown[] };
      if (!r.ok || String(json.status || '').toLowerCase() === 'error') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, orders: [], reauthRequired: authExp, error: `Sahi orders sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.data) ? json.data : [];
      const orders: NormalizedIndianBrokerOrder[] = rows.map((row: any) => ({
        orderId: String(row.order_id || row.id || ''),
        brokerId: 'sahi',
        symbol: String(row.symbol || ''),
        side: String(row.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        orderType: String(row.order_type || 'LIMIT'),
        qty: Number(row.quantity ?? 0),
        filledQty: Number(row.filled_quantity ?? 0),
        price: Number(row.average_price || row.price || 0),
        status: String(row.status || 'OPEN'),
        product: row.product ? String(row.product) : undefined,
        tag: row.tag ? String(row.tag) : undefined,
      }));
      return { status: 200, body: { ok: true, brokerId, orders } };
    }

    if (brokerId === 'fyers') {
      const fyersAppId = session.apiKey || '';
      if (!fyersAppId) {
        return { status: 401, body: { ok: false, orders: [], reauthRequired: true, error: 'Missing FYERS App ID.' } };
      }
      const r = await fetchFn('https://api-t1.fyers.in/api/v3/orders', {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `${fyersAppId}:${session.accessToken}` },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { s?: string; orderBook?: unknown[] };
      if (!r.ok || json.s === 'error') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, orders: [], reauthRequired: authExp, error: `FYERS orders sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.orderBook) ? json.orderBook : [];
      const orders: NormalizedIndianBrokerOrder[] = rows.map((row: any) => ({
        orderId: String(row.id || ''),
        brokerId: 'fyers',
        symbol: String(row.symbol || ''),
        side: Number(row.side) === -1 ? 'SELL' : 'BUY',
        orderType: Number(row.type) === 2 ? 'MARKET' : Number(row.type) === 4 ? 'STOP' : 'LIMIT',
        qty: Number(row.qty ?? 0),
        filledQty: Number(row.filledQty ?? 0),
        price: Number(row.tradedPrice || row.limitPrice || 0),
        status: String(row.status ?? 'OPEN'),
        product: row.productType ? String(row.productType) : undefined,
        tag: row.orderTag ? String(row.orderTag) : undefined,
      }));
      return { status: 200, body: { ok: true, brokerId, orders } };
    }

    const r = await fetchFn('https://api.upstox.com/v2/order/retrieve-all', {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${session.accessToken}` },
      signal,
    });
    const json = (await r.json().catch(() => ({}))) as { data?: unknown[] };
    if (!r.ok) {
      const authExp = r.status === 401 || r.status === 403;
      return { status: authExp ? 401 : 400, body: { ok: false, orders: [], reauthRequired: authExp, error: `Upstox orders sync failed (HTTP ${r.status}).` } };
    }
    const rows = Array.isArray(json.data) ? json.data : [];
    const orders: NormalizedIndianBrokerOrder[] = rows.map((row: any) => ({
      orderId: String(row.order_id || ''),
      brokerId: 'upstox',
      symbol: String(row.trading_symbol || row.instrument_token || ''),
      side: String(row.transaction_type || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
      orderType: String(row.order_type || 'LIMIT'),
      qty: Number(row.quantity ?? 0),
      filledQty: Number(row.filled_quantity ?? 0),
      price: Number(row.average_price || row.price || 0),
      status: String(row.status || 'open'),
      product: row.product ? String(row.product) : undefined,
      tag: row.tag ? String(row.tag) : undefined,
      updatedAt: row.order_timestamp ? String(row.order_timestamp) : undefined,
    }));
    return { status: 200, body: { ok: true, brokerId, orders } };
  } catch (err) {
    return { status: 504, body: { ok: false, orders: [], error: err instanceof Error ? err.message : 'Orders sync timed out.' } };
  } finally {
    clear();
  }
}

/**
 * Fetches live net positions from Dhan, Zerodha, or Upstox.
 */
export async function fetchIndianBrokerPositions(
  env: WorkerEnv,
  userId: string,
  brokerIdRaw: string,
  fetchFn: BrokerFetchLike = (u, init) => fetch(u, init),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const brokerRaw = String(brokerIdRaw || '').trim().toLowerCase();
  if (!isLiveIndianExecutionBrokerId(brokerRaw)) {
    return { status: 400, body: { ok: false, positions: [], error: 'Unsupported live execution broker.' } };
  }
  const brokerId: LiveIndianExecutionBrokerId = brokerRaw;
  const session = await getConnectedBrokerSessionById(env, userId, brokerId as IndianBrokerId);
  if (!session) {
    return { status: 401, body: { ok: false, positions: [], reauthRequired: true, error: `${brokerId} not connected.` } };
  }

  const { signal, clear } = withTimeoutSignal();
  try {
    if (brokerId === 'dhan') {
      const r = await fetchFn('https://api.dhan.co/v2/positions', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'access-token': session.accessToken,
          ...(session.clientId ? { 'client-id': session.clientId } : {}),
        },
        signal,
      });
      const json = (await r.json().catch(() => ([]))) as unknown;
      if (!r.ok) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, positions: [], reauthRequired: authExp, error: `Dhan positions sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json) ? json : [];
      const positions: NormalizedIndianBrokerPosition[] = rows
        .filter((row: any) => Number(row.netQty ?? 0) !== 0)
        .map((row: any, idx: number) => {
          const netQty = Number(row.netQty ?? 0);
          return {
            positionId: String(row.securityId || `dhan-${idx}`),
            brokerId: 'dhan',
            symbol: String(row.tradingSymbol || row.securityId || ''),
            side: netQty >= 0 ? 'BUY' : 'SELL',
            qty: Math.abs(netQty),
            avgPrice: Number(row.costPrice ?? row.buyAvg ?? row.sellAvg ?? 0),
            unrealizedPnl: Number.isFinite(Number(row.unrealizedProfit)) ? Number(row.unrealizedProfit) : undefined,
            realizedPnl: Number.isFinite(Number(row.realizedProfit)) ? Number(row.realizedProfit) : undefined,
            product: row.productType ? String(row.productType) : undefined,
            exchange: row.exchangeSegment ? String(row.exchangeSegment) : undefined,
            currency: 'INR',
          };
        });
      return { status: 200, body: { ok: true, brokerId, positions } };
    }

    if (brokerId === 'zerodha') {
      if (!session.apiKey) {
        return { status: 401, body: { ok: false, positions: [], reauthRequired: true, error: 'Missing Zerodha API Key.' } };
      }
      const r = await fetchFn('https://api.kite.trade/portfolio/positions', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `token ${session.apiKey}:${session.accessToken}`,
          'X-Kite-Version': '3',
        },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { data?: { net?: unknown[] } };
      if (!r.ok) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, positions: [], reauthRequired: authExp, error: `Zerodha positions sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.data?.net) ? json.data.net : [];
      const positions: NormalizedIndianBrokerPosition[] = rows
        .filter((row: any) => Number(row.quantity ?? 0) !== 0)
        .map((row: any, idx: number) => {
          const qty = Number(row.quantity ?? 0);
          return {
            positionId: `${String(row.tradingsymbol || idx)}:${String(row.product || 'MIS')}`,
            brokerId: 'zerodha',
            symbol: String(row.tradingsymbol || ''),
            side: qty >= 0 ? 'BUY' : 'SELL',
            qty: Math.abs(qty),
            avgPrice: Number(row.average_price ?? 0),
            ltp: Number.isFinite(Number(row.last_price)) ? Number(row.last_price) : undefined,
            unrealizedPnl: Number.isFinite(Number(row.unrealised ?? row.pnl)) ? Number(row.unrealised ?? row.pnl) : undefined,
            realizedPnl: Number.isFinite(Number(row.realised)) ? Number(row.realised) : undefined,
            product: row.product ? String(row.product) : undefined,
            exchange: row.exchange ? String(row.exchange) : undefined,
            currency: 'INR',
          };
        });
      return { status: 200, body: { ok: true, brokerId, positions } };
    }

    if (brokerId === 'angelone') {
      if (!session.apiKey) {
        return { status: 401, body: { ok: false, positions: [], reauthRequired: true, error: 'Missing Angel One API Key.' } };
      }
      const r = await fetchFn('https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/getPosition', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1',
          'X-ClientPublicIP': '127.0.0.1',
          'X-MACAddress': '00:00:00:00:00:00',
          'X-PrivateKey': session.apiKey,
        },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: boolean; data?: unknown[] };
      if (!r.ok || json.status === false) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, positions: [], reauthRequired: authExp, error: `Angel One positions sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.data) ? json.data : [];
      const positions: NormalizedIndianBrokerPosition[] = rows
        .filter((row: any) => Number(row.netqty ?? 0) !== 0)
        .map((row: any, idx: number) => {
          const netQty = Number(row.netqty ?? 0);
          return {
            positionId: String(row.symboltoken || `angel-${idx}`),
            brokerId: 'angelone',
            symbol: String(row.tradingsymbol || ''),
            side: netQty >= 0 ? 'BUY' : 'SELL',
            qty: Math.abs(netQty),
            avgPrice: Number(row.avgnetprice ?? row.buyavgprice ?? row.sellavgprice ?? 0),
            ltp: Number.isFinite(Number(row.ltp)) ? Number(row.ltp) : undefined,
            unrealizedPnl: Number.isFinite(Number(row.unrealised ?? row.pnl)) ? Number(row.unrealised ?? row.pnl) : undefined,
            realizedPnl: Number.isFinite(Number(row.realised)) ? Number(row.realised) : undefined,
            product: row.producttype ? String(row.producttype) : undefined,
            exchange: row.exchange ? String(row.exchange) : undefined,
            currency: 'INR',
          };
        });
      return { status: 200, body: { ok: true, brokerId, positions } };
    }

    if (brokerId === 'motilal') {
      if (!session.apiKey || !session.clientId) {
        return { status: 401, body: { ok: false, positions: [], reauthRequired: true, error: 'Missing Motilal Oswal API Key or Client ID.' } };
      }
      const r = await fetchFn('https://openapi.motilaloswal.com/rest/book/v1/getposition', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: session.accessToken,
          ApiKey: session.apiKey,
          UserAgent: 'MOSL/V.1.1.0',
          SourceId: 'WEB',
          ClientLocalIp: '127.0.0.1',
          ClientPublicIp: '127.0.0.1',
          MacAddress: '00:00:00:00:00:00',
          vendorinfo: session.clientId,
        },
        body: JSON.stringify({ clientcode: session.clientId }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; data?: unknown[] };
      if (!r.ok || String(json.status || '').toUpperCase() === 'ERROR') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, positions: [], reauthRequired: authExp, error: `Motilal Oswal positions sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.data) ? json.data : [];
      const positions: NormalizedIndianBrokerPosition[] = rows
        .filter((row: any) => Number(row.buyquantity ?? 0) - Number(row.sellquantity ?? 0) !== 0)
        .map((row: any, idx: number) => {
          const netQty = Number(row.buyquantity ?? 0) - Number(row.sellquantity ?? 0);
          return {
            positionId: String(row.symboltoken || `mofsl-${idx}`),
            brokerId: 'motilal',
            symbol: String(row.symbol || ''),
            side: netQty >= 0 ? 'BUY' : 'SELL',
            qty: Math.abs(netQty),
            avgPrice: Number(row.actualbuyavgprice || row.actualsellavgprice || 0),
            ltp: Number.isFinite(Number(row.LTP ?? row.ltp)) ? Number(row.LTP ?? row.ltp) : undefined,
            unrealizedPnl: Number.isFinite(Number(row.marktomarket)) ? Number(row.marktomarket) : undefined,
            realizedPnl: Number.isFinite(Number(row.bookedprofitloss)) ? Number(row.bookedprofitloss) : undefined,
            product: row.productname ? String(row.productname) : undefined,
            exchange: row.exchange ? String(row.exchange) : undefined,
            currency: 'INR',
          };
        });
      return { status: 200, body: { ok: true, brokerId, positions } };
    }

    if (brokerId === 'groww') {
      const r = await fetchFn('https://api.groww.in/v1/positions/user', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          'X-API-VERSION': '1.0',
          ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
        },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; payload?: { positions?: unknown[] } | unknown[] };
      if (!r.ok || String(json.status || '').toUpperCase() === 'FAILURE') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, positions: [], reauthRequired: authExp, error: `Groww positions sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.payload)
        ? json.payload
        : Array.isArray(json.payload?.positions)
          ? json.payload.positions
          : [];
      const positions: NormalizedIndianBrokerPosition[] = rows
        .filter((row: any) => Number(row.quantity ?? 0) !== 0)
        .map((row: any, idx: number) => {
          const qty = Number(row.quantity ?? 0);
          return {
            positionId: `${String(row.trading_symbol || idx)}:${String(row.product || 'MIS')}`,
            brokerId: 'groww',
            symbol: String(row.trading_symbol || ''),
            side: qty >= 0 ? 'BUY' : 'SELL',
            qty: Math.abs(qty),
            avgPrice: Number(row.net_price ?? row.credit_price ?? row.debit_price ?? 0),
            ltp: Number.isFinite(Number(row.ltp)) ? Number(row.ltp) : undefined,
            unrealizedPnl: Number.isFinite(Number(row.unrealised_pnl ?? row.pnl)) ? Number(row.unrealised_pnl ?? row.pnl) : undefined,
            realizedPnl: Number.isFinite(Number(row.realised_pnl)) ? Number(row.realised_pnl) : undefined,
            product: row.product ? String(row.product) : undefined,
            exchange: row.exchange ? String(row.exchange) : undefined,
            currency: 'INR',
          };
        });
      return { status: 200, body: { ok: true, brokerId, positions } };
    }

    if (brokerId === 'samco') {
      const r = await fetchFn('https://api.stocknote.com/position/getPositions?positionType=NET', {
        method: 'GET',
        headers: { Accept: 'application/json', 'x-session-token': session.accessToken },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; positionDetails?: unknown[] };
      if (!r.ok || String(json.status || '').toLowerCase() === 'failure') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, positions: [], reauthRequired: authExp, error: `Samco positions sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.positionDetails) ? json.positionDetails : [];
      const positions: NormalizedIndianBrokerPosition[] = rows
        .filter((row: any) => Number(row.netQuantity ?? 0) !== 0)
        .map((row: any, idx: number) => {
          const netQty = Number(row.netQuantity ?? 0);
          return {
            positionId: `${String(row.tradingSymbol || idx)}:${String(row.productCode || 'MIS')}`,
            brokerId: 'samco',
            symbol: String(row.tradingSymbol || row.symbolName || ''),
            side: netQty >= 0 ? 'BUY' : 'SELL',
            qty: Math.abs(netQty),
            avgPrice: Number(row.averagePrice ?? 0),
            ltp: Number.isFinite(Number(row.lastTradedPrice)) ? Number(row.lastTradedPrice) : undefined,
            unrealizedPnl: Number.isFinite(Number(row.markToMarket)) ? Number(row.markToMarket) : undefined,
            realizedPnl: Number.isFinite(Number(row.realizedGainAndLoss)) ? Number(row.realizedGainAndLoss) : undefined,
            product: row.productCode ? String(row.productCode) : undefined,
            exchange: row.exchange ? String(row.exchange) : undefined,
            currency: 'INR',
          };
        });
      return { status: 200, body: { ok: true, brokerId, positions } };
    }

    if (brokerId === 'fivepaisa') {
      if (!session.clientId) {
        return { status: 401, body: { ok: false, positions: [], reauthRequired: true, error: 'Missing 5paisa Client Code.' } };
      }
      const r = await fetchFn('https://Openapi.5paisa.com/VendorsAPI/Service1.svc/V2/NetPositionNetWise', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `bearer ${session.accessToken}`,
        },
        body: JSON.stringify({ head: { key: session.apiKey || session.clientId }, body: { ClientCode: session.clientId } }),
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { body?: { Status?: number; NetPositionDetail?: unknown[] } };
      if (!r.ok || (json.body?.Status !== undefined && json.body.Status !== 0)) {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, positions: [], reauthRequired: authExp, error: `5paisa positions sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.body?.NetPositionDetail) ? json.body.NetPositionDetail : [];
      const positions: NormalizedIndianBrokerPosition[] = rows
        .filter((row: any) => Number(row.NetQty ?? 0) !== 0)
        .map((row: any, idx: number) => {
          const netQty = Number(row.NetQty ?? 0);
          return {
            positionId: String(row.ScripCode || `5p-${idx}`),
            brokerId: 'fivepaisa',
            symbol: String(row.ScripName || row.ScripCode || ''),
            side: netQty >= 0 ? 'BUY' : 'SELL',
            qty: Math.abs(netQty),
            avgPrice: Number(row.BuyAvgRate || row.SellAvgRate || 0),
            ltp: Number.isFinite(Number(row.LTP)) ? Number(row.LTP) : undefined,
            unrealizedPnl: Number.isFinite(Number(row.MTOM)) ? Number(row.MTOM) : undefined,
            realizedPnl: Number.isFinite(Number(row.BookedPL)) ? Number(row.BookedPL) : undefined,
            exchange: row.Exch ? String(row.Exch) : undefined,
            currency: 'INR',
          };
        });
      return { status: 200, body: { ok: true, brokerId, positions } };
    }

    if (brokerId === 'sahi') {
      const r = await fetchFn('https://api.sahi.com/v1/positions', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
          ...(session.apiKey ? { 'X-API-KEY': session.apiKey } : {}),
        },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { status?: string; data?: unknown[] };
      if (!r.ok || String(json.status || '').toLowerCase() === 'error') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, positions: [], reauthRequired: authExp, error: `Sahi positions sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.data) ? json.data : [];
      const positions: NormalizedIndianBrokerPosition[] = rows
        .filter((row: any) => Number(row.net_qty ?? row.quantity ?? 0) !== 0)
        .map((row: any, idx: number) => {
          const qty = Number(row.net_qty ?? row.quantity ?? 0);
          return {
            positionId: `${String(row.symbol || idx)}:${String(row.product || 'MIS')}`,
            brokerId: 'sahi',
            symbol: String(row.symbol || ''),
            side: qty >= 0 ? 'BUY' : 'SELL',
            qty: Math.abs(qty),
            avgPrice: Number(row.avg_price ?? row.average_price ?? 0),
            ltp: Number.isFinite(Number(row.ltp)) ? Number(row.ltp) : undefined,
            unrealizedPnl: Number.isFinite(Number(row.unrealized_pnl ?? row.pnl)) ? Number(row.unrealized_pnl ?? row.pnl) : undefined,
            realizedPnl: Number.isFinite(Number(row.realized_pnl)) ? Number(row.realized_pnl) : undefined,
            product: row.product ? String(row.product) : undefined,
            exchange: row.exchange ? String(row.exchange) : undefined,
            currency: 'INR',
          };
        });
      return { status: 200, body: { ok: true, brokerId, positions } };
    }

    if (brokerId === 'fyers') {
      const fyersAppId = session.apiKey || '';
      if (!fyersAppId) {
        return { status: 401, body: { ok: false, positions: [], reauthRequired: true, error: 'Missing FYERS App ID.' } };
      }
      const r = await fetchFn('https://api-t1.fyers.in/api/v3/positions', {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `${fyersAppId}:${session.accessToken}` },
        signal,
      });
      const json = (await r.json().catch(() => ({}))) as { s?: string; netPositions?: unknown[] };
      if (!r.ok || json.s === 'error') {
        const authExp = r.status === 401 || r.status === 403;
        return { status: authExp ? 401 : 400, body: { ok: false, positions: [], reauthRequired: authExp, error: `FYERS positions sync failed (HTTP ${r.status}).` } };
      }
      const rows = Array.isArray(json.netPositions) ? json.netPositions : [];
      const positions: NormalizedIndianBrokerPosition[] = rows
        .filter((row: any) => Number(row.netQty ?? 0) !== 0)
        .map((row: any, idx: number) => {
          const netQty = Number(row.netQty ?? 0);
          return {
            positionId: String(row.id || `fyers-${idx}`),
            brokerId: 'fyers',
            symbol: String(row.symbol || ''),
            side: netQty >= 0 ? 'BUY' : 'SELL',
            qty: Math.abs(netQty),
            avgPrice: Number(row.netAvg ?? row.buyAvg ?? row.sellAvg ?? 0),
            ltp: Number.isFinite(Number(row.ltp)) ? Number(row.ltp) : undefined,
            unrealizedPnl: Number.isFinite(Number(row.unrealized_profit ?? row.pl)) ? Number(row.unrealized_profit ?? row.pl) : undefined,
            realizedPnl: Number.isFinite(Number(row.realized_profit)) ? Number(row.realized_profit) : undefined,
            product: row.productType ? String(row.productType) : undefined,
            exchange: row.exchange ? String(row.exchange) : undefined,
            currency: 'INR',
          };
        });
      return { status: 200, body: { ok: true, brokerId, positions } };
    }

    const r = await fetchFn('https://api.upstox.com/v2/portfolio/short-term-positions', {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${session.accessToken}` },
      signal,
    });
    const json = (await r.json().catch(() => ({}))) as { data?: unknown[] };
    if (!r.ok) {
      const authExp = r.status === 401 || r.status === 403;
      return { status: authExp ? 401 : 400, body: { ok: false, positions: [], reauthRequired: authExp, error: `Upstox positions sync failed (HTTP ${r.status}).` } };
    }
    const rows = Array.isArray(json.data) ? json.data : [];
    const positions: NormalizedIndianBrokerPosition[] = rows
      .filter((row: any) => Number(row.quantity ?? 0) !== 0)
      .map((row: any, idx: number) => {
        const qty = Number(row.quantity ?? 0);
        return {
          positionId: String(row.instrument_token || `upstox-${idx}`),
          brokerId: 'upstox',
          symbol: String(row.trading_symbol || row.instrument_token || ''),
          side: qty >= 0 ? 'BUY' : 'SELL',
          qty: Math.abs(qty),
          avgPrice: Number(row.average_price ?? 0),
          ltp: Number.isFinite(Number(row.last_price)) ? Number(row.last_price) : undefined,
          unrealizedPnl: Number.isFinite(Number(row.unrealised ?? row.pnl)) ? Number(row.unrealised ?? row.pnl) : undefined,
          realizedPnl: Number.isFinite(Number(row.realised)) ? Number(row.realised) : undefined,
          product: row.product ? String(row.product) : undefined,
          exchange: row.exchange ? String(row.exchange) : undefined,
          currency: 'INR',
        };
      });
    return { status: 200, body: { ok: true, brokerId, positions } };
  } catch (err) {
    return { status: 504, body: { ok: false, positions: [], error: err instanceof Error ? err.message : 'Positions sync timed out.' } };
  } finally {
    clear();
  }
}
