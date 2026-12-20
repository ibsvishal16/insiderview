import React from 'react';
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  __resetCoinDcxPublicCachesForTests,
  cancelCoinDcxLiveOrder,
  connectCoinDcxLiveAccount,
  decodeChunkedHttpBodyBytes,
  disconnectCoinDcxLiveAccount,
  exitCoinDcxFuturesPosition,
  fetchCoinDcxLiveAccount,
  getCoinDcxLiveStatus,
  normalizeCoinDcxFuturesPair,
  normalizeCoinDcxSpotMarket,
  placeCoinDcxLiveOrder,
  setCoinDcxFuturesPositionTpSl,
  signCoinDcxBody,
} from '../../../cloudflare/worker/src/coindcxTrading';
import type { D1DatabaseLike, WorkerEnv } from '../../../cloudflare/worker/src/types';
import {
  computeCoinDcxOrderAudit,
  countStepDecimals,
  quantizeDownToStep,
  quantizeNearestTick,
  resolveCoinDcxEffectiveSafetyMarginPct,
  type CoinDcxInstrumentSpec,
} from '../../services/trading/CoinDcxRealMath';
import { calculateMobileEntryFeeAndMargin } from '../../services/trading/MobilePaperBrokerEngine';
import { buildOptionMarketDepth } from '../../services/trading/DualPaperAccounts';
import { resolveCoinDcxLiveMarketType } from '../../services/coindcxLiveClient';
import {
  buildDynamicCoinDcxLeveragePresets,
  MobileCoinDcxLivePanel,
  MobileCoinDcxOrderConfirmModal,
} from '../MobileCoinDcxLivePanel';
import { MobileCoinDcxConnectModal } from '../MobileCoinDcxConnectModal';
import type { MobilePalette } from '../MobileScreens';

const DARK_PALETTE: MobilePalette = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#1E293B',
  inputBg: '#0F172A',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#CBD5E1',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41, 98, 255, 0.16)',
  accentText: '#60A5FA',
  green: '#10B981',
  red: '#EF4444',
  legendBg: 'rgba(15, 23, 42, 0.85)',
  infoIcon: '#38BDF8',
};

const BTC_FUTURES_INR_SPEC: CoinDcxInstrumentSpec = {
  marketType: 'FUTURES',
  pair: 'B-BTC_USDT',
  symbol: 'BTCUSDT',
  status: 'active',
  exitOnly: false,
  quoteCurrency: 'USDT',
  baseCurrency: 'BTC',
  marginCurrency: 'INR',
  usdtInrConversionRate: 106.0,
  livePrice: 43800,
  liveMarkPrice: 43800,
  minQuantity: 0.001,
  maxQuantity: 950,
  maxMarketOrderQuantity: 120,
  quantityIncrement: 0.001,
  priceIncrement: 0.1,
  minPrice: 584.64,
  maxPrice: 438920,
  minNotional: 60,
  maxLeverageLong: 20,
  maxLeverageShort: 20,
  makerFeePct: 0.0236,
  takerFeePct: 0.059,
  safetyPercentage: 1.5,
  liquidationFeePct: 1.0,
  source: 'COINDCX_LIVE_SPEC',
};

function createInMemoryBrokerD1(): {
  db: D1DatabaseLike;
  rows: Map<string, Record<string, unknown>>;
} {
  const rows = new Map<string, Record<string, unknown>>();
  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt: ReturnType<D1DatabaseLike['prepare']> = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T>() {
          if (query.includes('FROM user_broker_connections')) {
            const key = `${bound[0]}::${bound[1]}`;
            return (rows.get(key) ?? null) as T | null;
          }
          return null as T | null;
        },
        async all<T>() {
          return { results: Array.from(rows.values()) as T[], success: true };
        },
        async run() {
          if (query.includes('INSERT INTO user_broker_connections')) {
            const key = `${bound[0]}::${bound[1]}`;
            rows.set(key, {
              user_id: bound[0],
              broker_id: bound[1],
              status: 'connected',
              verified: bound[2],
              is_primary: 0,
              connect_mode: 'manual',
              client_label: bound[3],
              encrypted_payload: bound[4],
              connected_at_ms: bound[5],
              updated_at_ms: bound[6],
            });
          } else if (query.includes('UPDATE user_broker_connections')) {
            const key = `${bound[2]}::${bound[3]}`;
            const cur = rows.get(key);
            if (cur) {
              cur.encrypted_payload = bound[0];
              cur.updated_at_ms = bound[1];
            }
          } else if (query.includes('DELETE FROM user_broker_connections')) {
            const key = `${bound[0]}::${bound[1]}`;
            rows.delete(key);
          }
          return { success: true };
        },
      };
      return stmt;
    },
    async batch() {
      return [];
    },
  };
  return { db, rows };
}

describe('CoinDCX Real Trading Deep Financial Audit (FX, Margin, Fees, Liquidation, Guards & HMAC)', () => {
  beforeEach(() => {
    __resetCoinDcxPublicCachesForTests();
  });

  it('computes exact CoinDCX INR Futures margin, fees (incl. GST), liquidation price, SL/TP net PnL, and blocks unsafe orders', () => {
    // Quantization MUST floor quantity strictly down (never silently enlarge real orders!)
    expect(quantizeDownToStep(0.0119, 0.001)).toBe(0.011);
    expect(quantizeDownToStep(0.003, 0.001)).toBe(0.003);
    expect(quantizeNearestTick(43807.74, 0.1)).toBe(43807.7);

    // 0.01 BTC @ $43,800 at 5x Isolated INR margin (CoinDCX FX = ₹106/USDT):
    // Notional = 438 USDT = ₹46,428.00
    // Initial Margin = ₹46,428 / 5 = ₹9,285.60
    // Taker Fee (0.059% incl. 18% GST) = ₹46,428 * 0.00059 = ₹27.39
    // Total Required = ₹9,312.99
    // Est. Isolated Liq = 43800 * (1 - 0.2 + 0.015 + 0.00118 + 0.01) = $36,186.7
    const audit = computeCoinDcxOrderAudit({
      spec: BTC_FUTURES_INR_SPEC,
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.01,
      price: 43800,
      leverage: 5,
      marginCurrency: 'INR',
      marginMode: 'isolated',
      slPrice: 43000,
      tpPrice: 45800,
      availableWalletBalance: 15000,
    });
    expect(audit.valid).toBe(true);
    expect(audit.fxRateApplied).toBe(106);
    expect(audit.notionalQuote).toBe(438);
    expect(audit.notionalWallet).toBe(46428);
    expect(audit.initialMarginWallet).toBe(9285.6);
    expect(audit.estEntryFeeWallet).toBe(27.39);
    expect(audit.totalRequiredWallet).toBe(9312.99);
    expect(audit.estLiquidationPrice).toBe(36186.7);
    // Gross SL = (43000 - 43800) * 0.01 = -8 USDT * 106 = -₹848; minus entry fee ₹27.39 + exit fee on 43000 ₹26.89 -> -₹902.28
    expect(audit.estSlPnlWallet).toBe(-902.28);
    // Gross TP = (45800 - 43800) * 0.01 = +20 USDT * 106 = +₹2,120; minus entry fee ₹27.39 + exit fee on 45800 ₹28.64 -> +₹2,063.96
    expect(audit.estTpPnlWallet).toBe(2063.96);

    // Block insufficient wallet margin
    const lowMargin = computeCoinDcxOrderAudit({
      spec: BTC_FUTURES_INR_SPEC,
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.01,
      price: 43800,
      leverage: 5,
      marginCurrency: 'INR',
      marginMode: 'isolated',
      availableWalletBalance: 5000,
    });
    expect(lowMargin.valid).toBe(false);
    expect(lowMargin.blockingErrors.some((e) => /Insufficient INR Futures balance/i.test(e))).toBe(true);

    // Block below min_notional (0.001 BTC @ $43,800 = $43.80 < $60 min_notional on BTC!)
    const lowNotional = computeCoinDcxOrderAudit({
      spec: BTC_FUTURES_INR_SPEC,
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.001,
      price: 43800,
      leverage: 5,
      marginCurrency: 'INR',
    });
    expect(lowNotional.valid).toBe(false);
    expect(lowNotional.blockingErrors.some((e) => /below CoinDCX minimum/i.test(e))).toBe(true);

    // Block leverage above coin's real max_leverage (e.g. SOL max 5x)
    const solSpec: CoinDcxInstrumentSpec = { ...BTC_FUTURES_INR_SPEC, pair: 'B-SOL_USDT', maxLeverageLong: 5, maxLeverageShort: 5, minNotional: 6 };
    const highLev = computeCoinDcxOrderAudit({
      spec: solSpec,
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 1,
      price: 55,
      leverage: 10,
      marginCurrency: 'INR',
    });
    expect(highLev.valid).toBe(false);
    expect(highLev.blockingErrors.some((e) => /Max leverage for B-SOL_USDT.*is 5x/i.test(e))).toBe(true);

    // Block wrong-side Stop Loss on BUY (SL >= entry)
    const badSl = computeCoinDcxOrderAudit({
      spec: BTC_FUTURES_INR_SPEC,
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.01,
      price: 43800,
      leverage: 5,
      marginCurrency: 'INR',
      slPrice: 44100,
    });
    expect(badSl.valid).toBe(false);
    expect(badSl.blockingErrors.some((e) => /Stop Loss.*below/i.test(e))).toBe(true);

    // Spot SELL: computes 1% VDA TDS & warns Spot does not auto-attach SL/TP
    const spotInrSpec: CoinDcxInstrumentSpec = {
      ...BTC_FUTURES_INR_SPEC,
      marketType: 'SPOT',
      pair: 'BTCINR',
      symbol: 'BTCINR',
      quoteCurrency: 'INR',
      minQuantity: 0.00001,
      quantityIncrement: 0.00001,
      minPrice: 3511201,
      maxPrice: 31600800,
      minNotional: 100,
      maxLeverageLong: 1,
      maxLeverageShort: 1,
      makerFeePct: 0.59,
      takerFeePct: 0.59,
      usdtInrConversionRate: null,
    };
    const spotSell = computeCoinDcxOrderAudit({
      spec: spotInrSpec,
      side: 'SELL',
      orderType: 'LIMIT',
      quantity: 0.001,
      price: 4500000,
      slPrice: 4600000,
      availableBaseBalance: 0.002,
    });
    expect(spotSell.valid).toBe(true);
    expect(spotSell.notionalWallet).toBe(4500);
    // 1% VDA TDS on net consideration after 0.59% fee (4500 - 26.55 = 4473.45 * 1% = 44.73)
    expect(spotSell.estSpotSellTdsWallet).toBe(44.73);
    expect(spotSell.warnings.some((w) => /Spot API does not attach automatic SL\/TP/i.test(w))).toBe(true);
    expect(spotSell.warnings.some((w) => /1% VDA TDS/i.test(w))).toBe(true);

    // Block limit price outside exchange min_price / max_price band
    const outOfBand = computeCoinDcxOrderAudit({
      spec: spotInrSpec,
      side: 'SELL',
      orderType: 'LIMIT',
      quantity: 0.001,
      price: 99000000,
      availableBaseBalance: 0.002,
    });
    expect(outOfBand.valid).toBe(false);
    expect(outOfBand.blockingErrors.some((e) => /exceed CoinDCX max price/i.test(e))).toBe(true);
  });

  it('generates exact CoinDCX HMAC-SHA256 hex signatures and normalizes Spot/Futures pairs cleanly', async () => {
    const secret = 'cdx_super_secret_key_987654321';
    const body = JSON.stringify({ side: 'buy', pair: 'B-BTC_USDT', timestamp: 1705647376000 });
    const webCryptoHex = await signCoinDcxBody(secret, body);
    const nodeHex = crypto.createHmac('sha256', secret).update(body).digest('hex');
    expect(webCryptoHex).toBe(nodeHex);
    expect(webCryptoHex).toHaveLength(64);

    expect(normalizeCoinDcxFuturesPair('BTCUSDT')).toBe('B-BTC_USDT');
    expect(normalizeCoinDcxFuturesPair('COINDCX_FUTURES:ETHUSDT')).toBe('B-ETH_USDT');
    expect(normalizeCoinDcxFuturesPair('SOLUSDT', 'B-SOL_USDT')).toBe('B-SOL_USDT');
    expect(normalizeCoinDcxFuturesPair('BTCINR')).toBe('B-BTC_USDT');

    expect(normalizeCoinDcxSpotMarket('BTCINR', 'I-BTC_INR')).toBe('BTCINR');
    expect(normalizeCoinDcxSpotMarket('COINDCX_SPOT:ETHUSDT', 'B-ETH_USDT')).toBe('ETHUSDT');

    expect(resolveCoinDcxLiveMarketType({ id: 'COINDCX_FUTURES:BTCUSDT', provider: 'COINDCX_FUTURES' })).toBe('FUTURES');
    expect(resolveCoinDcxLiveMarketType({ id: 'COINDCX_SPOT:BTCINR', provider: 'COINDCX_SPOT' })).toBe('SPOT');
    expect(resolveCoinDcxLiveMarketType({ id: 'COINDCX_OPT:BTC:17DEC26:44000:CE', productType: 'OPTIONS' })).toBeNull();
    expect(resolveCoinDcxLiveMarketType({ id: 'BINANCE_SPOT:BTCUSDT', provider: 'BINANCE_SPOT' })).toBeNull();
  });

  it('enforces live spec server-side, overlays RT mark price + INR FX PnL on open positions, and sends isolated + client_order_id', async () => {
    const { db, rows } = createInMemoryBrokerD1();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'test-jwt-secret-for-coindcx-vault',
    };
    const apiKey = 'cdx_live_key_1234567890';
    const apiSecret = 'cdx_live_secret_abcdef1234567890';
    const seenPrivateCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    const mockFetch = vi.fn(async (input: string, init?: RequestInit) => {
      // Public CoinDCX endpoints (no HMAC headers)
      if (input.includes('/derivatives/futures/data/conversions')) {
        return new Response(
          JSON.stringify([{ symbol: 'USDTINR', conversion_price: 106.0 }]),
          { status: 200 },
        );
      }
      if (input.includes('/market_data/v3/current_prices/futures/rt')) {
        return new Response(
          JSON.stringify({
            prices: {
              'B-BTC_USDT': { ls: 44300, mp: 44300 },
            },
          }),
          { status: 200 },
        );
      }
      if (input.includes('/derivatives/futures/data/instrument')) {
        return new Response(
          JSON.stringify({
            instrument: {
              pair: 'B-BTC_USDT',
              status: 'active',
              exit_only: false,
              quote_currency_short_name: 'USDT',
              underlying_currency_short_name: 'BTC',
              min_quantity: 0.001,
              max_quantity: 950,
              max_market_order_quantity: 120,
              quantity_increment: 0.001,
              price_increment: 0.1,
              min_price: 584.64,
              max_price: 438920,
              min_notional: 60,
              max_leverage_long: 20,
              max_leverage_short: 20,
              maker_fee: 0.0236,
              taker_fee: 0.059,
              safety_percentage: 1.5,
              liquidation_fee: 1.0,
            },
          }),
          { status: 200 },
        );
      }
      if (input.includes('/exchange/v1/markets_details')) {
        return new Response(
          JSON.stringify([
            {
              coindcx_name: 'BTCINR',
              base_currency_short_name: 'INR',
              target_currency_short_name: 'BTC',
              base_currency_precision: 1,
              min_quantity: 0.00001,
              max_quantity: 2,
              max_quantity_market: 0.0158,
              step: 0.00001,
              min_notional: 100,
              min_price: 100000,
              max_price: 50000000,
              status: 'active',
            },
          ]),
          { status: 200 },
        );
      }

      // Private CoinDCX endpoints: MUST pass exact HMAC-SHA256 verification
      const rawBody = String(init?.body || '{}');
      const headers = (init?.headers || {}) as Record<string, string>;
      const expectedSig = crypto.createHmac('sha256', apiSecret).update(rawBody).digest('hex');
      expect(headers['X-AUTH-APIKEY']).toBe(apiKey);
      expect(headers['X-AUTH-SIGNATURE']).toBe(expectedSig);

      const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
      seenPrivateCalls.push({ url: input, body: parsedBody });

      if (input.endsWith('/exchange/v1/users/info')) {
        return new Response(JSON.stringify({ coindcx_id: 'cx_101', first_name: 'Vishal', last_name: 'Bisht' }), { status: 200 });
      }
      if (input.endsWith('/exchange/v1/users/balances')) {
        return new Response(
          JSON.stringify([
            { currency: 'INR', balance: '25000.50', locked_balance: '1000.00' },
            { currency: 'USDT', balance: '120.25', locked_balance: '0.0' },
          ]),
          { status: 200 },
        );
      }
      if (input.endsWith('/exchange/v1/derivatives/futures/wallets')) {
        return new Response(
          JSON.stringify([{ id: 'fw_inr', currency_short_name: 'INR', balance: '18500.00', locked_balance: '2100.00' }]),
          { status: 200 },
        );
      }
      if (input.endsWith('/exchange/v1/derivatives/futures/positions')) {
        return new Response(
          JSON.stringify([
            {
              id: 'pos_btc_1',
              pair: 'B-BTC_USDT',
              active_pos: 0.02,
              avg_price: 43800,
              // Stale mark price from /positions should be overridden by live RT mark price 44300!
              mark_price: 43810,
              liquidation_price: 39200,
              leverage: 10,
              margin_type: 'isolated',
              // Real CoinDCX `/positions` always reports `locked_margin` in USDT even on INR Futures (87.60 USDT * 106 = ₹9,285.60)
              locked_margin: 87.6,
              margin_currency_short_name: 'INR',
              settlement_currency_avg_price: 106.0,
            },
          ]),
          { status: 200 },
        );
      }
      if (input.endsWith('/exchange/v1/derivatives/futures/orders')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (input.endsWith('/exchange/v1/orders/active_orders')) {
        return new Response(
          JSON.stringify({
            orders: [
              {
                id: 'spot_open_1',
                market: 'BTCINR',
                side: 'buy',
                order_type: 'limit_order',
                status: 'open',
                price_per_unit: 3800000,
                total_quantity: 0.001,
                remaining_quantity: 0.001,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (input.endsWith('/exchange/v1/derivatives/futures/orders/create')) {
        return new Response(JSON.stringify([{ id: 'fut_ord_999', status: 'open' }]), { status: 200 });
      }
      if (input.endsWith('/exchange/v1/orders/create')) {
        return new Response(JSON.stringify({ orders: [{ id: 'spot_ord_777', status: 'open' }] }), { status: 200 });
      }
      if (
        input.endsWith('/exchange/v1/derivatives/futures/positions/exit') ||
        input.endsWith('/exchange/v1/derivatives/futures/positions/create_tpsl') ||
        input.endsWith('/exchange/v1/derivatives/futures/orders/cancel') ||
        input.endsWith('/exchange/v1/orders/cancel')
      ) {
        return new Response(JSON.stringify({ message: 'success' }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'unexpected endpoint' }), { status: 404 });
    });

    // 1. Connect & encrypt
    const conn = await connectCoinDcxLiveAccount(
      env,
      'user_1',
      {
        apiKey,
        apiSecret,
        defaultMarginCurrency: 'INR',
        defaultLeverage: 10,
        defaultMarginMode: 'isolated',
        withdrawDisabledConfirmed: true,
      },
      mockFetch,
    );
    expect(conn.status).toBe(200);
    expect(conn.body.status?.defaultMarginMode).toBe('isolated');
    expect(String(rows.get('user_1::coindcx_live')?.encrypted_payload)).not.toContain(apiSecret);

    // 2. Fetch live account: MUST use live RT mark price (44300) + INR FX (106) -> (44300-43800)*0.02 = +10 USDT = +₹1,060 & ROE +11.42% (consistent USDT/USDT!)
    const acct = await fetchCoinDcxLiveAccount(env, 'user_1', mockFetch, { spotMarket: 'BTCINR' });
    expect(acct.body.usdtInrRate).toBe(106);
    expect(acct.body.positions[0].markPrice).toBe(44300);
    expect(acct.body.positions[0].unrealizedPnlUsdt).toBe(10);
    expect(acct.body.positions[0].unrealizedPnl).toBe(1060);
    expect(acct.body.positions[0].lockedMargin).toBe(9285.6);
    expect(acct.body.positions[0].roePct).toBeCloseTo(11.42, 1);
    expect(acct.body.positions[0].marginMode).toBe('isolated');
    expect(acct.body.orders).toHaveLength(1);
    expect(acct.body.orders[0].marketType).toBe('SPOT');
    expect(acct.body.orders[0].id).toBe('spot_open_1');

    // 3. Server-side hard block: wrong SL direction on BUY MUST reject BEFORE calling CoinDCX
    const callsBeforeBadOrder = seenPrivateCalls.length;
    const rejectedBadSl = await placeCoinDcxLiveOrder(
      env,
      'user_1',
      {
        marketType: 'FUTURES',
        symbol: 'BTCUSDT',
        pair: 'B-BTC_USDT',
        side: 'BUY',
        orderType: 'MARKET',
        quantity: 0.01,
        leverage: 10,
        marginCurrency: 'INR',
        slPrice: 45000, // above live mark 44300!
      },
      mockFetch,
    );
    expect(rejectedBadSl.status).toBe(400);
    expect(rejectedBadSl.body.ok).toBe(false);
    expect(seenPrivateCalls.length).toBe(callsBeforeBadOrder);

    // 4. Valid Futures Market Order: quantizes qty down (0.0109 -> 0.01), follows official schema (no undocumented SL/TP/client_order_id), and attaches TP/SL via `/positions/create_tpsl`
    const futMarket = await placeCoinDcxLiveOrder(
      env,
      'user_1',
      {
        marketType: 'FUTURES',
        symbol: 'BTCUSDT',
        pair: 'B-BTC_USDT',
        side: 'BUY',
        orderType: 'MARKET',
        quantity: 0.0109,
        leverage: 10,
        marginCurrency: 'INR',
        marginMode: 'isolated',
        slPrice: 43000.04,
        tpPrice: 45500.06,
        clientOrderId: 'iv_idemp_001',
      },
      mockFetch,
    );
    expect(futMarket.body.ok).toBe(true);
    expect(futMarket.body.quantity).toBe(0.01);
    expect(futMarket.body.tpSlAttached).toBe(true);
    const futCreate = seenPrivateCalls.find((c) => c.url.endsWith('/derivatives/futures/orders/create'))!;
    const nested = futCreate.body.order as Record<string, unknown>;
    expect(nested.total_quantity).toBe(0.01);
    expect(nested.position_margin_type).toBe('isolated');
    expect(nested.client_order_id).toBeUndefined();
    expect(nested.time_in_force).toBeUndefined();
    expect(nested.stop_loss_price).toBeUndefined();
    expect(nested.take_profit_price).toBeUndefined();
    const tpslAttach = seenPrivateCalls.find((c) => c.url.endsWith('/derivatives/futures/positions/create_tpsl'))!;
    expect(tpslAttach.body.id).toBe('pos_btc_1');
    expect((tpslAttach.body.stop_loss as Record<string, unknown>).stop_price).toBe('43000');
    expect((tpslAttach.body.take_profit as Record<string, unknown>).stop_price).toBe('45500.1');

    // 5. Spot Limit Order + Cancel + Exit + Disconnect
    const spotLimit = await placeCoinDcxLiveOrder(
      env,
      'user_1',
      {
        marketType: 'SPOT',
        symbol: 'BTCINR',
        side: 'BUY',
        orderType: 'LIMIT',
        quantity: 0.002,
        price: 3800000,
        clientOrderId: 'iv_spot_001',
      },
      mockFetch,
    );
    expect(spotLimit.body.ok).toBe(true);
    const spotCreate = seenPrivateCalls.find((c) => c.url.endsWith('/exchange/v1/orders/create'))!;
    expect(spotCreate.body.client_order_id).toBe('iv_spot_001');

    expect((await setCoinDcxFuturesPositionTpSl(env, 'user_1', { positionId: 'pos_btc_1', slPrice: 43100, tpPrice: 45200 }, mockFetch)).body.ok).toBe(true);
    expect((await exitCoinDcxFuturesPosition(env, 'user_1', 'pos_btc_1', mockFetch)).body.ok).toBe(true);
    expect((await cancelCoinDcxLiveOrder(env, 'user_1', { orderId: 'spot_open_1', marketType: 'SPOT' }, mockFetch)).body.ok).toBe(true);
    expect((await disconnectCoinDcxLiveAccount(env, 'user_1')).body.ok).toBe(true);
    expect((await getCoinDcxLiveStatus(env, 'user_1')).connected).toBe(false);
  });

  it('displays exact INR margin & liquidation in Confirm Modal and blocks confirm button when wallet balance is insufficient', async () => {
    const onConfirmOrder = vi.fn();

    // Insufficient INR balance (₹2,000 available vs ₹9,312.99 needed) -> MUST disable Confirm button & show red error
    const { rerender } = render(
      <MobileCoinDcxOrderConfirmModal
        request={{
          marketType: 'FUTURES',
          symbol: 'BTCUSDT',
          pair: 'B-BTC_USDT',
          side: 'BUY',
          orderType: 'MARKET',
          quantity: 0.01,
          price: 43800,
          pricePrecision: 2,
        }}
        palette={DARK_PALETTE}
        account={{
          ok: true,
          connected: true,
          usdtInrRate: 106,
          spotBalances: [],
          futuresWallets: [{ id: 'w1', currency: 'INR', balance: 2000, lockedBalance: 0, crossOrderMargin: 0, crossUserMargin: 0 }],
          positions: [],
          orders: [],
          fetchedAtMs: Date.now(),
          warnings: [],
        }}
        initialSpec={BTC_FUTURES_INR_SPEC}
        defaultMarginCurrency="INR"
        defaultLeverage={5}
        defaultMarginMode="isolated"
        submitting={false}
        onConfirm={onConfirmOrder}
        onClose={() => {}}
      />,
    );

    expect(screen.getByTestId('mobile-coindcx-audit-margin').textContent).toBe('₹9285.60');
    expect(screen.getByTestId('mobile-coindcx-audit-liq').textContent).toBe('$36186.70');
    expect(screen.getByTestId('mobile-coindcx-audit-errors').textContent).toContain('Insufficient INR Futures balance');
    const confirmBtn = screen.getByTestId('mobile-coindcx-confirm-real-order-btn') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    // Sufficient balance (₹15,000 available) -> enables Confirm & submits quantized qty + isolated + clientOrderId
    rerender(
      <MobileCoinDcxOrderConfirmModal
        request={{
          marketType: 'FUTURES',
          symbol: 'BTCUSDT',
          pair: 'B-BTC_USDT',
          side: 'BUY',
          orderType: 'MARKET',
          quantity: 0.01,
          price: 43800,
          pricePrecision: 2,
        }}
        palette={DARK_PALETTE}
        account={{
          ok: true,
          connected: true,
          usdtInrRate: 106,
          spotBalances: [],
          futuresWallets: [{ id: 'w1', currency: 'INR', balance: 15000, lockedBalance: 0, crossOrderMargin: 0, crossUserMargin: 0 }],
          positions: [],
          orders: [],
          fetchedAtMs: Date.now(),
          warnings: [],
        }}
        initialSpec={BTC_FUTURES_INR_SPEC}
        defaultMarginCurrency="INR"
        defaultLeverage={5}
        defaultMarginMode="isolated"
        submitting={false}
        onConfirm={onConfirmOrder}
        onClose={() => {}}
      />,
    );

    expect(confirmBtn.disabled).toBe(false);
    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(onConfirmOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          marginCurrency: 'INR',
          marginMode: 'isolated',
          leverage: 5,
          quantity: 0.01,
        }),
      );
    });
  });

  it('renders Live Dashboard positions with ROE % and 2-tap exit confirmation + Connect Modal', () => {
    const onExit = vi.fn();
    const onCancel = vi.fn();

    render(
      <>
        <MobileCoinDcxLivePanel
          palette={DARK_PALETTE}
          isSignedIn={true}
          status={{
            connected: true,
            verified: true,
            maskedKey: '****7890',
            clientLabel: 'Vishal Bisht',
            defaultMarginCurrency: 'INR',
            defaultLeverage: 5,
            defaultMarginMode: 'isolated',
            connectedAtMs: Date.now(),
            updatedAtMs: Date.now(),
          }}
          account={{
            ok: true,
            connected: true,
            usdtInrRate: 106,
            spotBalances: [{ currency: 'INR', available: 12000, locked: 0, total: 12000 }],
            futuresWallets: [
              { id: 'w1', currency: 'INR', balance: 18500, lockedBalance: 2000, crossOrderMargin: 0, crossUserMargin: 0 },
            ],
            positions: [
              {
                id: 'pos_1',
                pair: 'B-BTC_USDT',
                symbol: 'BTCUSDT',
                side: 'LONG',
                quantity: 0.02,
                avgPrice: 43800,
                markPrice: 44300,
                liquidationPrice: 39000,
                leverage: 10,
                marginMode: 'isolated',
                lockedMargin: 9285.6,
                marginCurrency: 'INR',
                settlementRate: 106,
                unrealizedPnl: 1060,
                unrealizedPnlUsdt: 10,
                roePct: 11.42,
                takeProfitTrigger: null,
                stopLossTrigger: null,
                updatedAtMs: Date.now(),
              },
            ],
            orders: [
              {
                id: 'ord_1',
                marketType: 'SPOT',
                pair: 'BTCINR',
                symbol: 'BTCINR',
                side: 'BUY',
                orderType: 'limit_order',
                status: 'open',
                price: 3800000,
                stopPrice: null,
                quantity: 0.001,
                remainingQuantity: 0.001,
                leverage: null,
                marginCurrency: 'INR',
                createdAtMs: Date.now(),
              },
            ],
            fetchedAtMs: Date.now(),
            warnings: [],
          }}
          loading={false}
          onRefresh={() => {}}
          onOpenConnectModal={() => {}}
          onExitPosition={onExit}
          onCancelOrder={onCancel}
        />
        <MobileCoinDcxConnectModal
          open={true}
          palette={DARK_PALETTE}
          workerUrl="https://edge.test"
          authToken="jwt_tok"
          status={null}
          onUpdated={() => {}}
          onClose={() => {}}
        />
      </>,
    );

    expect(screen.getByTestId('mobile-coindcx-live-dashboard').textContent).toContain('₹106/USDT');
    expect(screen.getByTestId('mobile-coindcx-pos-pos_1').textContent).toContain('+₹1060.00');
    expect(screen.getByTestId('mobile-coindcx-pos-pos_1').textContent).toContain('+11.4% ROE');

    fireEvent.click(screen.getByTestId('mobile-coindcx-exit-pos_1'));
    expect(onExit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('mobile-coindcx-exit-pos_1'));
    expect(onExit).toHaveBeenCalledWith('pos_1');

    // Live order Cancel requires 2-tap confirmation to prevent accidental cancellation
    fireEvent.click(screen.getByTestId('mobile-coindcx-cancel-ord_1'));
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('mobile-coindcx-cancel-ord_1'));
    expect(onCancel).toHaveBeenCalledWith('ord_1', 'SPOT');
    expect(screen.getByTestId('mobile-coindcx-connect-modal')).toBeTruthy();
  });

  it('verifies Spot MARKET live ticker hydration, GET futures wallets + side-split orders, USD-quoted crypto option FX, and sub-$1 depth', async () => {
    // 1. Pair normalization & fractional step precision fixes
    expect(normalizeCoinDcxFuturesPair('BTC', 'B-BTC_INR')).toBe('B-BTC_USDT');
    expect(normalizeCoinDcxFuturesPair('BTC-PERP')).toBe('B-BTC_USDT');
    expect(normalizeCoinDcxFuturesPair('')).toBe('');
    expect(normalizeCoinDcxSpotMarket('C-ETH_INR')).toBe('ETHINR');
    expect(countStepDecimals(1.5)).toBe(1);
    expect(countStepDecimals(0.001)).toBe(3);

    // 2. CoinDCX Crypto Options (USD-quoted) convert USD premium into INR CoinDCX paper wallet via USDINR FX (~84.5x)
    const btcOptMargin = calculateMobileEntryFeeAndMargin({
      accountId: 'coindcx_usd',
      instrumentId: 'COINDCX_OPT:BTC:25DEC2026:95000:CE',
      symbol: 'BTC 25DEC 95000 CE',
      side: 'LONG',
      price: 1200,
      qty: 1,
      lots: 1,
      lotSize: 1,
      quotes: { 'EXNESS_API:FOREX:USDINR': { price: 85 } },
      optionMeta: {
        provider: 'COINDCX',
        underlying: 'BTC',
        expiry: '25DEC2026',
        strike: 95000,
        side: 'CALL',
        lotSize: 1,
        ltp: 1200,
        iv: 60,
      },
    });
    expect(btcOptMargin.marginRequired).toBeCloseTo(1200 * 85, 0);

    // 3. Sub-$1 DOGE/XRP crypto option depth does NOT clamp to $0.05
    const dogeDepth = buildOptionMarketDepth({
      ltp: 0.0085,
      bid: 0.0082,
      ask: 0.0088,
      oi: 5000,
      volume: 1200,
      lotSize: 1,
      iv: 75,
      strike: 0.2,
    });
    expect(dogeDepth.bids[0].price).toBeLessThan(0.01);
    expect(dogeDepth.asks[0].price).toBeLessThan(0.01);
    expect(dogeDepth.low).toBeLessThan(0.01);

    // 4. Spot MARKET order succeeds via live `/exchange/ticker` lookup + GET wallets + buy/sell side-split orders
    const { db } = createInMemoryBrokerD1();
    const env: WorkerEnv = { DB: db, JWT_SECRET: 'test-jwt-secret-for-coindcx-spot-mkt' };
    const apiKey = 'cdx_spot_key_12345678';
    const apiSecret = 'cdx_spot_sec_12345678';
    let walletMethod = '';
    const orderSidesSeen: string[] = [];

    const mockFetch = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes('/exchange/v1/markets_details')) {
        return new Response(
          JSON.stringify([
            {
              coindcx_name: 'BTCINR',
              base_currency_short_name: 'INR',
              target_currency_short_name: 'BTC',
              base_currency_precision: 1,
              min_quantity: 0.00001,
              max_quantity: 2,
              max_quantity_market: 0.0158,
              step: 0.00001,
              min_notional: 100,
              min_price: 100000,
              max_price: 50000000,
              status: 'active',
            },
          ]),
          { status: 200 },
        );
      }
      if (input.endsWith('/exchange/ticker')) {
        return new Response(JSON.stringify([{ market: 'BTCINR', last_price: '4650000' }]), { status: 200 });
      }
      if (input.includes('/derivatives/futures/data/conversions')) {
        return new Response(JSON.stringify([{ symbol: 'USDTINR', conversion_price: 106 }]), { status: 200 });
      }
      if (input.includes('/market_data/v3/current_prices/futures/rt')) {
        return new Response(JSON.stringify({ prices: {} }), { status: 200 });
      }
      if (input.endsWith('/exchange/v1/users/info')) {
        return new Response(JSON.stringify({ coindcx_id: 'cx_202', first_name: 'Test' }), { status: 200 });
      }
      if (input.endsWith('/exchange/v1/users/balances')) {
        return new Response(JSON.stringify([{ currency: 'INR', balance: '50000', locked_balance: '0' }]), { status: 200 });
      }
      if (input.endsWith('/exchange/v1/derivatives/futures/wallets')) {
        walletMethod = String(init?.method || '').toUpperCase();
        return new Response(JSON.stringify([{ id: 'w1', currency_short_name: 'INR', balance: '10000', locked_balance: '0' }]), { status: 200 });
      }
      if (input.endsWith('/exchange/v1/derivatives/futures/positions')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (input.endsWith('/exchange/v1/derivatives/futures/orders')) {
        const parsed = JSON.parse(String(init?.body || '{}')) as { side?: string };
        if (parsed.side) orderSidesSeen.push(parsed.side);
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (input.endsWith('/exchange/v1/orders/create')) {
        const parsed = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        expect(parsed.order_type).toBe('market_order');
        expect(parsed.price_per_unit).toBeUndefined();
        expect(String(parsed.client_order_id || '').length).toBeLessThanOrEqual(36);
        return new Response(JSON.stringify({ orders: [{ id: 'spot_mkt_1', status: 'filled' }] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    await connectCoinDcxLiveAccount(env, 'user_spot', { apiKey, apiSecret, withdrawDisabledConfirmed: true }, mockFetch);
    const acct = await fetchCoinDcxLiveAccount(env, 'user_spot', mockFetch);
    expect(acct.status).toBe(200);
    expect(walletMethod).toBe('GET');
    expect(orderSidesSeen.sort()).toEqual(['buy', 'sell']);

    const spotMkt = await placeCoinDcxLiveOrder(
      env,
      'user_spot',
      {
        marketType: 'SPOT',
        symbol: 'BTCINR',
        side: 'BUY',
        orderType: 'MARKET',
        quantity: 0.001,
      },
      mockFetch,
    );
    expect(spotMkt.status).toBe(200);
    expect(spotMkt.body.ok).toBe(true);
    expect(spotMkt.body.orderId).toBe('spot_mkt_1');

    // 5. Supports up to 100x CoinDCX Futures leverage when contract spec allows 100x
    const spec150x: CoinDcxInstrumentSpec = {
      ...BTC_FUTURES_INR_SPEC,
      livePrice: 42912.6,
      liveMarkPrice: 42912.6,
      maxLeverageLong: 20,
      maxLeverageShort: 20,
      dynamicPositionLeverageDetails: {
        '2': 33800000,
        '5': 19500000,
        '10': 16250000,
        '20': 9750000,
        '50': 650000,
        '100': 40000,
        '150': 15000,
      },
      dynamicSafetyMarginDetails: {
        '15000': 0.42,
        '40000': 0.5,
        '650000': 1.0,
      },
    };

    // Real CoinDCX screenshot math verification (incl. entry/exit fees + liquidationFeePct): BTC @ 42912.6 at 50x uses 0.42% MMR -> liq ≈ 42714.3 & min pay ≈ ₹187.32
    const audit50xReal = computeCoinDcxOrderAudit({
      spec: spec150x,
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.002,
      price: 42912.6,
      leverage: 50,
      marginCurrency: 'INR',
      marginMode: 'isolated',
      availableWalletBalance: 15000,
    });
    expect(audit50xReal.valid).toBe(true);
    expect(audit50xReal.pairMaxLeverage).toBe(150);
    expect(audit50xReal.effectiveSafetyMarginPct).toBe(0.42);
    expect(audit50xReal.minOrderPayWallet).toBeCloseTo(187.32, 0);
    expect(audit50xReal.estLiquidationPrice).toBeCloseTo(42714.3, 0);

    // Tiered notional bracket guard: $50,000 BTC order at 100x exceeds $40,000 100x cap -> blocks and suggests <= 50x
    const tooLargeFor100x = computeCoinDcxOrderAudit({
      spec: spec150x,
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 1.2,
      price: 42912.6,
      leverage: 100,
      marginCurrency: 'INR',
      marginMode: 'isolated',
      availableWalletBalance: 500000,
    });
    expect(tooLargeFor100x.valid).toBe(false);
    expect(tooLargeFor100x.maxLeverageAllowed).toBe(50);
    expect(tooLargeFor100x.blockingErrors.some((e) => /lower leverage to <= 50x/i.test(e))).toBe(true);

    const spec100x: CoinDcxInstrumentSpec = {
      ...BTC_FUTURES_INR_SPEC,
      maxLeverageLong: 20,
      maxLeverageShort: 20,
      dynamicPositionLeverageDetails: {
        '5': 19500000,
        '10': 16250000,
        '20': 9750000,
        '50': 650000,
        '100': 40000,
      },
      dynamicSafetyMarginDetails: {
        '40000': 0.5,
        '650000': 1.0,
      },
    };
    const audit100x = computeCoinDcxOrderAudit({
      spec: spec100x,
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.01,
      price: 43800,
      leverage: 100,
      marginCurrency: 'INR',
      marginMode: 'isolated',
      availableWalletBalance: 15000,
    });
    expect(audit100x.valid).toBe(true);
    expect(audit100x.effectiveLeverage).toBe(100);
    expect(audit100x.pairMaxLeverage).toBe(100);
    expect(audit100x.initialMarginWallet).toBe(464.28);

    const onConfirm100x = vi.fn();
    const onLeveragePrefsChange = vi.fn();
    render(
      <MobileCoinDcxOrderConfirmModal
        request={{
          marketType: 'FUTURES',
          symbol: 'BTCUSDT',
          pair: 'B-BTC_USDT',
          side: 'BUY',
          orderType: 'LIMIT',
          quantity: 0.01,
          price: 43800,
          pricePrecision: 1,
          slPrice: 43000,
          tpPrice: 45500,
        }}
        palette={DARK_PALETTE}
        account={{
          ok: true,
          connected: true,
          usdtInrRate: 106,
          spotBalances: [],
          futuresWallets: [
            {
              id: 'w1',
              currency: 'INR',
              balance: 15000,
              lockedBalance: 0,
              crossOrderMargin: 0,
              crossUserMargin: 0,
            },
          ],
          positions: [],
          orders: [],
          fetchedAtMs: Date.now(),
          warnings: [],
        }}
        defaultMarginCurrency="INR"
        defaultLeverage={50}
        defaultMarginMode="isolated"
        initialSpec={spec100x}
        onLeveragePrefsChange={onLeveragePrefsChange}
        submitting={false}
        onConfirm={onConfirm100x}
        onClose={vi.fn()}
      />,
    );
    // Open CoinDCX-style custom leverage picker ("50x Leverage ✎"), pick 100x, apply
    fireEvent.click(screen.getByTestId('mobile-coindcx-custom-lev-btn'));
    expect(screen.getByTestId('mobile-coindcx-leverage-picker-modal')).toBeTruthy();
    expect(screen.getByTestId('mobile-coindcx-picker-max-badge').textContent).toContain('Max 100x');
    fireEvent.click(screen.getByRole('button', { name: '100x' }));
    fireEvent.click(screen.getByTestId('mobile-coindcx-picker-apply-btn'));
    expect(screen.getByTestId('mobile-coindcx-audit-margin').textContent).toContain('464.28');
    expect(onLeveragePrefsChange).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: 'BTCUSDT', leverage: 100 }),
    );

    // 6. Per-script dynamic leverage presets tailor directly to each pair's real CoinDCX limit
    expect(buildDynamicCoinDcxLeveragePresets(5)).toEqual([1, 2, 3, 4, 5]);
    expect(buildDynamicCoinDcxLeveragePresets(10)).toEqual([1, 2, 3, 5, 7, 10]);
    expect(buildDynamicCoinDcxLeveragePresets(20)).toEqual([1, 2, 5, 10, 15, 20]);
    expect(buildDynamicCoinDcxLeveragePresets(25)).toEqual([1, 2, 5, 10, 15, 20, 25]);
    expect(buildDynamicCoinDcxLeveragePresets(50)).toEqual([1, 2, 5, 10, 20, 25, 35, 50]);
    expect(buildDynamicCoinDcxLeveragePresets(100)).toEqual([1, 2, 5, 10, 20, 25, 50, 75, 100]);
    expect(buildDynamicCoinDcxLeveragePresets(150, [2, 3, 4, 5, 10, 15, 20, 30, 40, 50, 100, 150])).toEqual([
      5, 10, 20, 50, 100, 150,
    ]);

    // 7. Paper Trading CoinDCX Futures respects per-symbol leverage override
    const paperFut50x = calculateMobileEntryFeeAndMargin({
      accountId: 'coindcx_usd',
      instrumentId: 'COINDCX_FUTURES:BTCUSDT',
      symbol: 'BTCUSDT',
      side: 'LONG',
      price: 43800,
      qty: 0.01,
      leverage: 50,
      quotes: { 'EXNESS_API:FOREX:USDINR': { price: 100 } },
    });
    expect(paperFut50x.marginRequired).toBeCloseTo((43800 * 0.01 * 100) / 50, 1);

    const sol5xSpec: CoinDcxInstrumentSpec = {
      ...BTC_FUTURES_INR_SPEC,
      pair: 'B-SOL_USDT',
      symbol: 'SOLUSDT',
      baseCurrency: 'SOL',
      maxLeverageLong: 5,
      maxLeverageShort: 5,
      minNotional: 6,
    };

    const { unmount } = render(
      <MobileCoinDcxOrderConfirmModal
        request={{
          marketType: 'FUTURES',
          symbol: 'SOLUSDT',
          pair: 'B-SOL_USDT',
          side: 'BUY',
          orderType: 'MARKET',
          quantity: 1,
          price: 55,
          pricePrecision: 2,
        }}
        palette={DARK_PALETTE}
        account={{
          ok: true,
          connected: true,
          usdtInrRate: 106,
          spotBalances: [],
          futuresWallets: [
            {
              id: 'w1',
              currency: 'INR',
              balance: 15000,
              lockedBalance: 0,
              crossOrderMargin: 0,
              crossUserMargin: 0,
            },
          ],
          positions: [],
          orders: [],
          fetchedAtMs: Date.now(),
          warnings: [],
        }}
        defaultMarginCurrency="INR"
        defaultLeverage={50}
        defaultMarginMode="isolated"
        initialSpec={sol5xSpec}
        submitting={false}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const presetRow = screen.getAllByTestId('mobile-coindcx-confirm-lev-presets').slice(-1)[0];
    expect(presetRow.textContent).toContain('5x');
    expect(presetRow.textContent).not.toContain('25x');
    expect(presetRow.textContent).not.toContain('100x');
    expect(screen.getAllByTestId('mobile-coindcx-pair-max-lev').slice(-1)[0].textContent).toContain('B-SOL_USDT Max: 5x');
    unmount();
  });

  it('passes deep live-trading audit guards: byte-chunked UTF-8, progressive MMR, INR Cross block, FALLBACK 503 block, TP/SL 200 leg failure, and non-destructive modal edits', async () => {
    // 1. Strict floor quantization never rounds 0.99999995 up to 1
    expect(quantizeDownToStep(0.99999995, 1)).toBe(0);
    expect(quantizeDownToStep(0.00099999995, 0.001)).toBe(0);

    // 2. Byte-accurate HTTP/1.1 chunked decoder handles multibyte UTF-8 ("₹" = 3 bytes) split across chunks + empty 0 terminator
    const enc = new TextEncoder();
    const symBytes = enc.encode('{"msg":"₹100"}'); // 16 bytes (14 UTF-16 chars)
    const part1 = symBytes.subarray(0, 9); // splits the 3-byte ₹ sequence mid-character!
    const part2 = symBytes.subarray(9);
    const chunkedStream = new Uint8Array([
      ...enc.encode(`${part1.byteLength.toString(16)};ext=1\r\n`),
      ...part1,
      ...enc.encode(`\r\n${part2.byteLength.toString(16)}\r\n`),
      ...part2,
      ...enc.encode('\r\n0\r\n\r\n'),
    ]);
    const decoded = decodeChunkedHttpBodyBytes(chunkedStream);
    expect(decoded).not.toBeNull();
    expect(new TextDecoder().decode(decoded!)).toBe('{"msg":"₹100"}');
    const emptyDecoded = decodeChunkedHttpBodyBytes(enc.encode('0\r\n\r\n'));
    expect(emptyDecoded).not.toBeNull();
    expect(emptyDecoded!.byteLength).toBe(0);

    // 3. Progressive (marginal) tiered MMR: $50,000 on 15k@0.42%, 40k@0.5%, 650k@1.0% = (15k*0.42 + 25k*0.5 + 10k*1.0)/50k = 0.576%
    const progSpec: CoinDcxInstrumentSpec = {
      ...BTC_FUTURES_INR_SPEC,
      dynamicSafetyMarginDetails: { '15000': 0.42, '40000': 0.5, '650000': 1.0 },
    };
    expect(resolveCoinDcxEffectiveSafetyMarginPct(progSpec, 50_000)).toBeCloseTo(0.576, 3);

    // 4. Cross Margin blocked on INR Futures, allowed on USDT Futures with null isolated liquidation price
    const inrCross = computeCoinDcxOrderAudit({
      spec: BTC_FUTURES_INR_SPEC,
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.01,
      price: 43800,
      leverage: 5,
      marginCurrency: 'INR',
      marginMode: 'crossed',
    });
    expect(inrCross.valid).toBe(false);
    expect(inrCross.blockingErrors.some((e) => /Cross margin is only supported on USDT/i.test(e))).toBe(true);
    expect(inrCross.estLiquidationPrice).toBeNull();

    const usdtCross = computeCoinDcxOrderAudit({
      spec: { ...BTC_FUTURES_INR_SPEC, marginCurrency: 'USDT' },
      side: 'BUY',
      orderType: 'MARKET',
      quantity: 0.01,
      price: 43800,
      leverage: 5,
      marginCurrency: 'USDT',
      marginMode: 'crossed',
    });
    expect(usdtCross.valid).toBe(true);
    expect(usdtCross.estLiquidationPrice).toBeNull();

    // 5. Server aborts with HTTP 503 when upstream returns FALLBACK spec, and catches HTTP 200 per-leg TP/SL failures
    const { db } = createInMemoryBrokerD1();
    const env: WorkerEnv = { DB: db, JWT_SECRET: 'test-jwt-secret-for-coindcx-audit' };
    const apiKey = 'cdx_audit_key_12345';
    const apiSecret = 'cdx_audit_sec_12345';
    const failSpecFetch = vi.fn(async (input: string) => {
      if (input.endsWith('/exchange/v1/users/info')) {
        return new Response(JSON.stringify({ coindcx_id: 'cx_aud', first_name: 'Audit' }), { status: 200 });
      }
      if (input.endsWith('/exchange/v1/derivatives/futures/positions/create_tpsl')) {
        return new Response(
          JSON.stringify({
            stop_loss: { success: true },
            take_profit: { success: false, error: 'TP already exists' },
          }),
          { status: 200 },
        );
      }
      return new Response('upstream unavailable', { status: 503 });
    });
    await connectCoinDcxLiveAccount(env, 'user_aud', { apiKey, apiSecret, withdrawDisabledConfirmed: true }, failSpecFetch);
    const fallbackBlocked = await placeCoinDcxLiveOrder(
      env,
      'user_aud',
      { marketType: 'FUTURES', symbol: 'DOGEUSDT', side: 'SELL', orderType: 'LIMIT', quantity: 100, price: 0.142 },
      failSpecFetch,
    );
    expect(fallbackBlocked.status).toBe(503);
    expect(fallbackBlocked.body.ok).toBe(false);

    const tpslLegFail = await setCoinDcxFuturesPositionTpSl(
      env,
      'user_aud',
      { positionId: 'pos_1', slPrice: 43000, tpPrice: 46000 },
      failSpecFetch,
    );
    expect(tpslLegFail.status).toBe(422);
    expect(tpslLegFail.body.ok).toBe(false);
    expect(tpslLegFail.body.error).toContain('TP already exists');

    // 6. P0-1 regression: changing leverage inside OrderConfirmModal MUST NOT wipe user's typed Qty when parent updates defaultLeverage prop
    const ConfirmHarness = () => {
      const [lev, setLev] = React.useState(5);
      const req = React.useMemo(
        () => ({
          marketType: 'FUTURES' as const,
          symbol: 'BTCUSDT',
          pair: 'B-BTC_USDT',
          side: 'BUY' as const,
          orderType: 'MARKET' as const,
          quantity: 0.01,
          price: 43800,
          pricePrecision: 1,
        }),
        [],
      );
      return (
        <MobileCoinDcxOrderConfirmModal
          request={req}
          palette={DARK_PALETTE}
          account={{
            ok: true,
            connected: true,
            usdtInrRate: 106,
            spotBalances: [],
            futuresWallets: [{ id: 'w1', currency: 'INR', balance: 50000, lockedBalance: 0, crossOrderMargin: 0, crossUserMargin: 0 }],
            positions: [],
            orders: [],
            fetchedAtMs: Date.now(),
            warnings: [],
          }}
          defaultMarginCurrency="INR"
          defaultLeverage={lev}
          defaultMarginMode="isolated"
          initialSpec={BTC_FUTURES_INR_SPEC}
          onLeveragePrefsChange={({ leverage: nextL }) => setLev(nextL)}
          submitting={false}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      );
    };
    const { unmount: unmountHarness } = render(<ConfirmHarness />);
    const qtyInput = screen.getByTestId('mobile-coindcx-confirm-qty-input') as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: '0.025' } });
    expect(qtyInput.value).toBe('0.025');
    fireEvent.click(screen.getByRole('button', { name: '3x' }));
    // Typed custom qty MUST remain 0.025 (never wiped back to 0.01!)
    expect((screen.getByTestId('mobile-coindcx-confirm-qty-input') as HTMLInputElement).value).toBe('0.025');
    unmountHarness();
  });
});
