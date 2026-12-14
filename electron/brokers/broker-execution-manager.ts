import crypto from 'node:crypto';
import {
  TradingBrokerVault,
  type TradingBrokerId,
  type TradingBrokerSafeSummary,
  type TradingBrokerSecretRecord,
} from './trading-vault';
import {
  parseBrokerDeepLink,
  runBrowserOAuthFlow,
  type OAuthCallbackPayload,
} from './oauth-loopback';

export interface BrokerOrderRequest {
  broker: TradingBrokerId;
  symbol: string;
  instrumentId?: string;
  side: 'BUY' | 'SELL';
  orderType: 'MARKET' | 'LIMIT' | 'STOP';
  qty: number;
  price?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  productType?: 'INTRADAY' | 'CNC' | 'MARGIN';
}

export interface BrokerOrderResult {
  ok: boolean;
  broker: TradingBrokerId;
  executionMode: 'BROKER_LIVE' | 'LOCAL_DESK';
  brokerOrderId?: string;
  message: string;
  raw?: unknown;
}

export interface BrokerVerifyResult {
  ok: boolean;
  broker: TradingBrokerId;
  message: string;
  summary: TradingBrokerSafeSummary;
}

function normalizeCoinDcxMarket(symbol: string): string {
  const clean = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.endsWith('INR') || clean.endsWith('USDT') || clean.endsWith('BTC') || clean.endsWith('ETH')) {
    return clean;
  }
  return `${clean}USDT`;
}

function normalizeFyersSymbol(symbol: string, instrumentId?: string): string {
  const raw = (instrumentId || symbol || '').trim().toUpperCase();
  if (raw.startsWith('NSE:') || raw.startsWith('BSE:') || raw.startsWith('MCX:')) {
    return raw;
  }
  const clean = (symbol || raw.split(':').pop() || '').trim().toUpperCase();
  if (clean.includes(':')) return clean;
  const isBse = raw.includes(':BSE:') || clean.includes('SENSEX') || clean.includes('BANKEX');
  const exchange = isBse ? 'BSE' : 'NSE';
  // Futures & Options contracts must NOT get '-EQ' appended!
  const isDerivative =
    raw.includes(':FUTURES:') ||
    raw.includes(':OPTIONS:') ||
    raw.includes(':FUT:') ||
    raw.includes(':OPT:') ||
    /(FUT|CE|PE)$/.test(clean);
  if (isDerivative || clean.endsWith('-EQ') || clean.endsWith('-INDEX')) {
    return `${exchange}:${clean}`;
  }
  return `${exchange}:${clean}-EQ`;
}

/**
 * Pure TypeScript HTTP REST Broker Execution Manager.
 * Completely isolated from Chart Data Feed APIs (zero Python sidecars, zero WebSockets).
 * Supports FYERS (OAuth v3 + REST), CoinDCX (HMAC-SHA256 REST), and Exness (isolated Trading Desk/REST).
 */
export class TradingBrokerExecutionManager {
  private readonly vault: TradingBrokerVault;

  constructor(customDir?: string) {
    this.vault = new TradingBrokerVault(customDir);
  }

  listAccounts(): Record<TradingBrokerId, TradingBrokerSafeSummary> {
    return this.vault.listSafeSummaries();
  }

  getAccountSummary(broker: TradingBrokerId): TradingBrokerSafeSummary {
    return this.vault.getSafeSummary(broker);
  }

  saveCredentials(
    broker: TradingBrokerId,
    payload: Partial<TradingBrokerSecretRecord>,
  ): TradingBrokerSafeSummary {
    const patch: Partial<TradingBrokerSecretRecord> = {
      ...(payload.accountId !== undefined ? { accountId: payload.accountId.trim() } : {}),
      ...(payload.displayName !== undefined ? { displayName: payload.displayName.trim() } : {}),
      ...(payload.authMode !== undefined ? { authMode: payload.authMode } : {}),
      ...(payload.appId !== undefined ? { appId: payload.appId.trim() } : {}),
      ...(payload.appSecret !== undefined ? { appSecret: payload.appSecret.trim() } : {}),
      ...(payload.redirectUri !== undefined ? { redirectUri: payload.redirectUri.trim() } : {}),
      ...(payload.partnerLoginUrl !== undefined ? { partnerLoginUrl: payload.partnerLoginUrl.trim() } : {}),
      ...(payload.accessToken !== undefined ? { accessToken: payload.accessToken.trim() } : {}),
      ...(payload.apiKey !== undefined ? { apiKey: payload.apiKey.trim() } : {}),
      ...(payload.apiSecret !== undefined ? { apiSecret: payload.apiSecret.trim() } : {}),
      ...(payload.server !== undefined ? { server: payload.server.trim() } : {}),
      ...(payload.executionBaseUrl !== undefined ? { executionBaseUrl: payload.executionBaseUrl.trim() } : {}),
      lastError: null,
    };

    if (patch.accessToken && patch.accessToken !== '***') {
      patch.connectedAt = new Date().toISOString();
    }
    this.vault.updateRecord(broker, patch);
    return this.vault.getSafeSummary(broker);
  }

  disconnectAccount(broker: TradingBrokerId, wipeSecrets = false): TradingBrokerSafeSummary {
    if (wipeSecrets) {
      this.vault.clearAllBrokerCredentials(broker);
    } else {
      this.vault.clearSession(broker);
    }
    return this.vault.getSafeSummary(broker);
  }

  /**
   * Handles incoming deep-link callbacks (`insiderview://broker-auth?...`) from
   * TradingView-style Partner OAuth Cloud Auth Servers.
   */
  async handleDeepLink(rawUrl: string): Promise<BrokerVerifyResult | null> {
    const parsed = parseBrokerDeepLink(rawUrl);
    if (!parsed) return null;
    return this.completeOAuthCallback(parsed);
  }

  async startOAuthLogin(
    broker: TradingBrokerId,
    overrideOpts?: {
      appId?: string;
      appSecret?: string;
      redirectUri?: string;
      partnerLoginUrl?: string;
    },
  ): Promise<BrokerVerifyResult> {
    if (overrideOpts) {
      this.saveCredentials(broker, overrideOpts);
    }
    const rec = this.vault.getRecord(broker);

    if (rec.partnerLoginUrl) {
      if (!/^https?:\/\//i.test(rec.partnerLoginUrl)) {
        const msg = 'Partner OAuth Login URL must start with http:// or https://';
        this.vault.updateRecord(broker, { lastError: msg });
        return { ok: false, broker, message: msg, summary: this.vault.getSafeSummary(broker) };
      }
      try {
        const callbackPayload = await runBrowserOAuthFlow({
          broker,
          preferredRedirectUri: rec.redirectUri,
          buildAuthUrl: (redirectUri, state) => {
            const url = new URL(rec.partnerLoginUrl!);
            url.searchParams.set('broker', broker.toLowerCase());
            url.searchParams.set('redirect_uri', redirectUri);
            url.searchParams.set('state', state);
            return url.toString();
          },
        });
        return await this.completeOAuthCallback(callbackPayload);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.vault.updateRecord(broker, { lastError: msg });
        return { ok: false, broker, message: msg, summary: this.vault.getSafeSummary(broker) };
      }
    }

    if (broker === 'FYERS') {
      const rawAppId = (rec.appId || '').trim().toUpperCase();
      const appId = rawAppId && !rawAppId.includes('-') ? `${rawAppId}-100` : rawAppId;
      const appSecret = (rec.appSecret || '').trim();
      if (!appId || !appSecret) {
        const msg = 'Enter FYERS Trading App ID & Secret once (or Partner OAuth URL) to launch 1-click FYERS ID Browser Login.';
        this.vault.updateRecord('FYERS', { lastError: msg });
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }

      try {
        const callbackPayload = await runBrowserOAuthFlow({
          broker: 'FYERS',
          preferredRedirectUri: rec.redirectUri || 'http://127.0.0.1:41937/callback/fyers',
          buildAuthUrl: (redirectUri, state) => {
            const u = new URL('https://api-t1.fyers.in/api/v3/generate-authcode');
            u.searchParams.set('client_id', appId);
            u.searchParams.set('redirect_uri', redirectUri);
            u.searchParams.set('response_type', 'code');
            u.searchParams.set('state', state);
            return u.toString();
          },
        });
        return await this.completeOAuthCallback(callbackPayload);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.vault.updateRecord('FYERS', { lastError: msg });
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }
    }

    const msg = `${broker} direct browser OAuth requires a Partner OAuth URL. You can connect immediately with your ${broker} Trading API Key & Secret in this isolated vault.`;
    this.vault.updateRecord(broker, { lastError: msg });
    return { ok: false, broker, message: msg, summary: this.vault.getSafeSummary(broker) };
  }

  private async completeOAuthCallback(payload: OAuthCallbackPayload): Promise<BrokerVerifyResult> {
    const broker = payload.broker;
    if (payload.error) {
      const msg = `${broker} login failed: ${payload.error}`;
      this.vault.updateRecord(broker, { lastError: msg });
      return { ok: false, broker, message: msg, summary: this.vault.getSafeSummary(broker) };
    }

    if (payload.accessToken) {
      this.vault.updateRecord(broker, {
        accessToken: payload.accessToken,
        ...(payload.accountId ? { accountId: payload.accountId } : {}),
        connectedAt: new Date().toISOString(),
        lastError: null,
      });
      return this.verifyConnection(broker);
    }

    if (broker === 'FYERS' && payload.authCode) {
      const rec = this.vault.getRecord('FYERS');
      const rawAppId = (rec.appId || '').trim().toUpperCase();
      const appId = rawAppId && !rawAppId.includes('-') ? `${rawAppId}-100` : rawAppId;
      const appSecret = (rec.appSecret || '').trim();
      if (!appId || !appSecret) {
        const msg = 'FYERS Trading App ID & Secret are required to exchange auth_code.';
        this.vault.updateRecord('FYERS', { lastError: msg });
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }

      const appIdHash = crypto.createHash('sha256').update(`${appId}:${appSecret}`).digest('hex');
      const resp = await fetch('https://api-t1.fyers.in/api/v3/validate-authcode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({
          grant_type: 'authorization_code',
          appIdHash,
          code: payload.authCode,
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      const accessToken = typeof json.access_token === 'string' ? json.access_token : '';
      if (!resp.ok || !accessToken) {
        const msg = String(json.message || `FYERS token exchange failed (HTTP ${resp.status})`);
        this.vault.updateRecord('FYERS', { lastError: msg });
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }

      this.vault.updateRecord('FYERS', {
        accessToken,
        connectedAt: new Date().toISOString(),
        lastError: null,
      });
      return this.verifyConnection('FYERS');
    }

    const msg = `${broker} callback did not include a usable token.`;
    this.vault.updateRecord(broker, { lastError: msg });
    return { ok: false, broker, message: msg, summary: this.vault.getSafeSummary(broker) };
  }

  async verifyConnection(broker: TradingBrokerId): Promise<BrokerVerifyResult> {
    const rec = this.vault.getRecord(broker);

    if (broker === 'FYERS') {
      const appId = (rec.appId || '').trim();
      const token = (rec.accessToken || '').trim();
      if (!token) {
        const msg = 'FYERS trading session is not connected yet. Use Browser OAuth Login or paste an Access Token.';
        this.vault.updateRecord('FYERS', { lastError: msg });
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }

      try {
        const normAppId = appId && !appId.includes('-') ? `${appId}-100` : appId;
        if (!token.includes(':') && !normAppId) {
          const msg = 'FYERS App ID is required alongside a raw Access Token.';
          this.vault.updateRecord('FYERS', { lastError: msg });
          return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
        }
        const authHeader = !token.includes(':') ? `${normAppId}:${token}` : token;
        const resp = await fetch('https://api-t1.fyers.in/api/v3/profile', {
          method: 'GET',
          headers: { Authorization: authHeader },
          signal: AbortSignal.timeout(12_000),
        });
        const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
        if (!resp.ok || json.s === 'error') {
          const msg = String(json.message || `FYERS profile verification failed (HTTP ${resp.status})`);
          this.vault.updateRecord('FYERS', { lastError: msg });
          return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
        }
        const profile = json.data || {};
        const fyId = String(profile.fy_id || rec.accountId || 'FYERS');
        const name = String(profile.name || rec.displayName || 'FYERS Trading Account');

        // Fetch real live FYERS funds / available margin via /api/v3/funds
        let balanceSummary = rec.balanceSummary || '';
        try {
          const fundsResp = await fetch('https://api-t1.fyers.in/api/v3/funds', {
            method: 'GET',
            headers: { Authorization: authHeader },
            signal: AbortSignal.timeout(10_000),
          });
          const fundsJson = (await fundsResp.json().catch(() => ({}))) as Record<string, any>;
          if (fundsResp.ok && Array.isArray(fundsJson.fund_limit)) {
            const totalRow = fundsJson.fund_limit.find((r: any) =>
              String(r?.title || '').toLowerCase().includes('total balance'),
            );
            const availRow = fundsJson.fund_limit.find((r: any) =>
              String(r?.title || '').toLowerCase().includes('available balance'),
            );
            const fmtInr = (n: number) =>
              new Intl.NumberFormat('en-IN', {
                style: 'currency',
                currency: 'INR',
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              }).format(n);
            const parts: string[] = [];
            if (totalRow && Number.isFinite(Number(totalRow.equityAmount))) {
              parts.push(`Total ${fmtInr(Number(totalRow.equityAmount))}`);
            }
            if (availRow && Number.isFinite(Number(availRow.equityAmount))) {
              parts.push(`Avail ${fmtInr(Number(availRow.equityAmount))}`);
            }
            if (parts.length > 0) {
              balanceSummary = parts.join(' · ');
            }
          }
        } catch {
          // Funds fetch is non-fatal; profile already verified
        }

        this.vault.updateRecord('FYERS', {
          accountId: fyId,
          displayName: name,
          balanceSummary,
          connectedAt: new Date().toISOString(),
          lastError: null,
        });
        return {
          ok: true,
          broker: 'FYERS',
          message: balanceSummary
            ? `Connected to FYERS (${fyId}) · ${balanceSummary}`
            : `Connected to FYERS Trading Account (${fyId})`,
          summary: this.vault.getSafeSummary('FYERS'),
        };
      } catch (err) {
        const msg = `FYERS verification error: ${err instanceof Error ? err.message : String(err)}`;
        this.vault.updateRecord('FYERS', { lastError: msg });
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }
    }

    if (broker === 'COINDCX') {
      const apiKey = (rec.apiKey || '').trim();
      const apiSecret = (rec.apiSecret || '').trim();
      if (!apiKey || !apiSecret) {
        const msg = 'Enter your CoinDCX Trading API Key & API Secret (kept separate from Chart Data API).';
        this.vault.updateRecord('COINDCX', { lastError: msg });
        return { ok: false, broker: 'COINDCX', message: msg, summary: this.vault.getSafeSummary('COINDCX') };
      }

      try {
        const bodyObj = { timestamp: Date.now() };
        const bodyStr = JSON.stringify(bodyObj);
        const signature = crypto.createHmac('sha256', apiSecret).update(bodyStr).digest('hex');

        const resp = await fetch('https://api.coindcx.com/exchange/v1/users/balances', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-AUTH-APIKEY': apiKey,
            'X-AUTH-SIGNATURE': signature,
          },
          body: bodyStr,
        });
        const json = await resp.json().catch(() => null);
        if (!resp.ok || !Array.isArray(json)) {
          const errMsg =
            (json && typeof json === 'object' && 'message' in json ? String((json as any).message) : '') ||
            `CoinDCX authentication failed (HTTP ${resp.status})`;
          this.vault.updateRecord('COINDCX', { lastError: errMsg });
          return { ok: false, broker: 'COINDCX', message: errMsg, summary: this.vault.getSafeSummary('COINDCX') };
        }

        const inrRow = json.find((r: any) => String(r?.currency || '').toUpperCase() === 'INR');
        const usdtRow = json.find((r: any) => String(r?.currency || '').toUpperCase() === 'USDT');
        const parts: string[] = [];
        if (inrRow) parts.push(`INR ₹${Number(inrRow.balance || 0).toFixed(2)}`);
        if (usdtRow) parts.push(`USDT $${Number(usdtRow.balance || 0).toFixed(2)}`);
        const balanceSummary = parts.length > 0 ? parts.join(' · ') : `${json.length} wallets verified`;

        this.vault.updateRecord('COINDCX', {
          accountId: rec.accountId || 'CoinDCX-Live',
          displayName: rec.displayName || 'CoinDCX Live Account',
          balanceSummary,
          connectedAt: new Date().toISOString(),
          lastError: null,
        });
        return {
          ok: true,
          broker: 'COINDCX',
          message: `Connected to CoinDCX (${balanceSummary})`,
          summary: this.vault.getSafeSummary('COINDCX'),
        };
      } catch (err) {
        const msg = `CoinDCX verification error: ${err instanceof Error ? err.message : String(err)}`;
        this.vault.updateRecord('COINDCX', { lastError: msg });
        return { ok: false, broker: 'COINDCX', message: msg, summary: this.vault.getSafeSummary('COINDCX') };
      }
    }

    // EXNESS isolated trading account
    const accountId = (rec.accountId || '').trim();
    if (!accountId && !(rec.apiKey || '').trim()) {
      const msg = 'Enter your Exness Trading Account ID (and optional Execution API Key/Bridge URL).';
      this.vault.updateRecord('EXNESS', { lastError: msg });
      return { ok: false, broker: 'EXNESS', message: msg, summary: this.vault.getSafeSummary('EXNESS') };
    }

    let exnessBalanceSummary = rec.server ? `Server: ${rec.server}` : 'Trading Account Linked';
    if (rec.executionBaseUrl) {
      const base = rec.executionBaseUrl.trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(base)) {
        const msg = 'Exness execution endpoint URL must start with http:// or https://';
        this.vault.updateRecord('EXNESS', { lastError: msg });
        return { ok: false, broker: 'EXNESS', message: msg, summary: this.vault.getSafeSummary('EXNESS') };
      }
      const headers = rec.apiKey ? { Authorization: `Bearer ${rec.apiKey}` } : undefined;
      try {
        const resp = await fetch(`${base}/health`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(10_000),
        });
        if (!resp.ok) {
          const msg = `Exness execution endpoint returned HTTP ${resp.status}`;
          this.vault.updateRecord('EXNESS', { lastError: msg });
          return { ok: false, broker: 'EXNESS', message: msg, summary: this.vault.getSafeSummary('EXNESS') };
        }
      } catch (err) {
        const msg = `Exness execution endpoint unreachable: ${err instanceof Error ? err.message : String(err)}`;
        this.vault.updateRecord('EXNESS', { lastError: msg });
        return { ok: false, broker: 'EXNESS', message: msg, summary: this.vault.getSafeSummary('EXNESS') };
      }

      // Optional live balance/equity fetch from user's Exness MT5 execution bridge
      try {
        const balResp = await fetch(`${base}/account`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(8_000),
        });
        if (balResp.ok) {
          const balJson = (await balResp.json().catch(() => null)) as Record<string, any> | null;
          if (balJson && (Number.isFinite(Number(balJson.balance)) || Number.isFinite(Number(balJson.equity)))) {
            const curr = String(balJson.currency || 'USD').toUpperCase();
            const sym = curr === 'INR' ? '₹' : '$';
            const parts: string[] = [];
            if (Number.isFinite(Number(balJson.balance))) {
              parts.push(`Bal ${sym}${Number(balJson.balance).toFixed(2)}`);
            }
            if (Number.isFinite(Number(balJson.equity))) {
              parts.push(`Eq ${sym}${Number(balJson.equity).toFixed(2)}`);
            }
            if (parts.length > 0) exnessBalanceSummary = parts.join(' · ');
          }
        }
      } catch {
        // Optional endpoint; health already verified
      }
    }

    this.vault.updateRecord('EXNESS', {
      accountId: accountId || 'Exness-Trading',
      displayName: rec.displayName || `Exness #${accountId || 'Live'}`,
      balanceSummary: exnessBalanceSummary,
      connectedAt: new Date().toISOString(),
      lastError: null,
    });
    return {
      ok: true,
      broker: 'EXNESS',
      message: `Connected to Exness (${accountId || 'Live'}) · ${exnessBalanceSummary}`,
      summary: this.vault.getSafeSummary('EXNESS'),
    };
  }

  async placeOrder(order: BrokerOrderRequest): Promise<BrokerOrderResult> {
    const rec = this.vault.getRecord(order.broker);

    if (order.broker === 'COINDCX') {
      const apiKey = (rec.apiKey || '').trim();
      const apiSecret = (rec.apiSecret || '').trim();
      if (!apiKey || !apiSecret) {
        return {
          ok: true,
          broker: 'COINDCX',
          executionMode: 'LOCAL_DESK',
          message: 'CoinDCX Trading API credentials not configured — order logged in local Live Desk.',
        };
      }

      try {
        const market = normalizeCoinDcxMarket(order.symbol);
        const bodyObj: Record<string, unknown> = {
          side: order.side.toLowerCase(),
          order_type: order.orderType === 'MARKET' ? 'market_order' : 'limit_order',
          market,
          total_quantity: order.qty,
          timestamp: Date.now(),
        };
        if (order.orderType !== 'MARKET' && order.price && order.price > 0) {
          bodyObj.price_per_unit = order.price;
        }
        const bodyStr = JSON.stringify(bodyObj);
        const signature = crypto.createHmac('sha256', apiSecret).update(bodyStr).digest('hex');

        const resp = await fetch('https://api.coindcx.com/exchange/v1/orders/create', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-AUTH-APIKEY': apiKey,
            'X-AUTH-SIGNATURE': signature,
          },
          body: bodyStr,
        });
        const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
        if (!resp.ok) {
          return {
            ok: false,
            broker: 'COINDCX',
            executionMode: 'BROKER_LIVE',
            message: String(json.message || `CoinDCX order rejected (HTTP ${resp.status})`),
            raw: json,
          };
        }
        const firstOrder = Array.isArray(json.orders) ? json.orders[0] : json;
        return {
          ok: true,
          broker: 'COINDCX',
          executionMode: 'BROKER_LIVE',
          brokerOrderId: firstOrder?.id ? String(firstOrder.id) : undefined,
          message: `CoinDCX ${order.side} ${order.qty} ${market} submitted.`,
          raw: json,
        };
      } catch (err) {
        return {
          ok: false,
          broker: 'COINDCX',
          executionMode: 'BROKER_LIVE',
          message: `CoinDCX order error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    if (order.broker === 'FYERS') {
      const rawAppId = (rec.appId || '').trim().toUpperCase();
      const appId = rawAppId && !rawAppId.includes('-') ? `${rawAppId}-100` : rawAppId;
      const token = (rec.accessToken || '').trim();
      if (!token) {
        return {
          ok: true,
          broker: 'FYERS',
          executionMode: 'LOCAL_DESK',
          message: 'FYERS OAuth session not active — order logged in local Live Desk.',
        };
      }

      try {
        const authHeader = appId && !token.includes(':') ? `${appId}:${token}` : token;
        const fyersSymbol = normalizeFyersSymbol(order.symbol, order.instrumentId);
        const bodyObj = {
          symbol: fyersSymbol,
          qty: Math.max(1, Math.round(order.qty)),
          type: order.orderType === 'MARKET' ? 2 : order.orderType === 'LIMIT' ? 1 : 3,
          side: order.side === 'BUY' ? 1 : -1,
          productType: order.productType || 'INTRADAY',
          limitPrice: order.orderType === 'LIMIT' ? Number(order.price || 0) : 0,
          stopPrice: order.orderType === 'STOP' ? Number(order.price || 0) : 0,
          validity: 'DAY',
          disclosedQty: 0,
          offlineOrder: false,
          stopLoss: Number(order.stopLoss || 0),
          takeProfit: Number(order.takeProfit || 0),
        };
        const resp = await fetch('https://api-t1.fyers.in/api/v3/orders/sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: authHeader,
          },
          signal: AbortSignal.timeout(12_000),
          body: JSON.stringify(bodyObj),
        });
        const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
        if (!resp.ok || json.s === 'error') {
          return {
            ok: false,
            broker: 'FYERS',
            executionMode: 'BROKER_LIVE',
            message: String(json.message || `FYERS order rejected (HTTP ${resp.status})`),
            raw: json,
          };
        }
        return {
          ok: true,
          broker: 'FYERS',
          executionMode: 'BROKER_LIVE',
          brokerOrderId: json.id ? String(json.id) : undefined,
          message: `FYERS ${order.side} ${order.qty} ${fyersSymbol} submitted.`,
          raw: json,
        };
      } catch (err) {
        return {
          ok: false,
          broker: 'FYERS',
          executionMode: 'BROKER_LIVE',
          message: `FYERS order error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    // EXNESS
    if (!Number.isFinite(order.qty) || order.qty <= 0) {
      return {
        ok: false,
        broker: 'EXNESS',
        executionMode: rec.executionBaseUrl ? 'BROKER_LIVE' : 'LOCAL_DESK',
        message: 'Order quantity must be greater than 0.',
      };
    }
    if (rec.executionBaseUrl) {
      if (!/^https?:\/\//i.test(rec.executionBaseUrl)) {
        return {
          ok: false,
          broker: 'EXNESS',
          executionMode: 'BROKER_LIVE',
          message: 'Exness Execution Bridge URL must start with http:// or https://',
        };
      }
      try {
        const resp = await fetch(`${rec.executionBaseUrl.replace(/\/+$/, '')}/orders`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(rec.apiKey ? { Authorization: `Bearer ${rec.apiKey}` } : {}),
          },
          signal: AbortSignal.timeout(12_000),
          body: JSON.stringify({
            accountId: rec.accountId,
            server: rec.server,
            symbol: order.symbol,
            side: order.side,
            orderType: order.orderType,
            qty: order.qty,
            price: order.price ?? null,
            stopLoss: order.stopLoss ?? null,
            takeProfit: order.takeProfit ?? null,
          }),
        });
        const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
        if (!resp.ok) {
          return {
            ok: false,
            broker: 'EXNESS',
            executionMode: 'BROKER_LIVE',
            message: String(json.message || json.error || json.detail || `Exness bridge rejected order (HTTP ${resp.status})`),
            raw: json,
          };
        }
        return {
          ok: true,
          broker: 'EXNESS',
          executionMode: 'BROKER_LIVE',
          brokerOrderId: json.id || json.orderId ? String(json.id || json.orderId) : undefined,
          message: `Exness ${order.side} ${order.qty} ${order.symbol} submitted.`,
          raw: json,
        };
      } catch (err) {
        return {
          ok: false,
          broker: 'EXNESS',
          executionMode: 'BROKER_LIVE',
          message: `Exness bridge error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    return {
      ok: true,
      broker: 'EXNESS',
      executionMode: 'LOCAL_DESK',
      message: `Exness ${order.side} ${order.qty} ${order.symbol} recorded in local Live Desk.`,
    };
  }

  async cancelOrder(broker: TradingBrokerId, brokerOrderId: string): Promise<{ ok: boolean; message: string }> {
    const rec = this.vault.getRecord(broker);
    if (broker === 'COINDCX' && rec.apiKey && rec.apiSecret) {
      try {
        const bodyStr = JSON.stringify({ id: brokerOrderId, timestamp: Date.now() });
        const signature = crypto.createHmac('sha256', rec.apiSecret).update(bodyStr).digest('hex');
        const resp = await fetch('https://api.coindcx.com/exchange/v1/orders/cancel', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-AUTH-APIKEY': rec.apiKey,
            'X-AUTH-SIGNATURE': signature,
          },
          body: bodyStr,
        });
        if (!resp.ok) {
          return { ok: false, message: `CoinDCX cancel failed (HTTP ${resp.status})` };
        }
        return { ok: true, message: `CoinDCX order ${brokerOrderId} cancelled.` };
      } catch (err) {
        return { ok: false, message: `CoinDCX cancel error: ${err instanceof Error ? err.message : String(err)}` };
      }
    }

    if (broker === 'FYERS' && rec.accessToken) {
      try {
        const normAppId = rec.appId && !rec.appId.includes('-') ? `${rec.appId}-100` : rec.appId;
        const authHeader = normAppId && !rec.accessToken.includes(':') ? `${normAppId}:${rec.accessToken}` : rec.accessToken;
        const resp = await fetch('https://api-t1.fyers.in/api/v3/orders/sync', {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            Authorization: authHeader,
          },
          signal: AbortSignal.timeout(12_000),
          body: JSON.stringify({ id: brokerOrderId }),
        });
        const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (!resp.ok || json.s === 'error') {
          return { ok: false, message: String(json.message || `FYERS cancel failed (HTTP ${resp.status})`) };
        }
        return { ok: true, message: `FYERS order ${brokerOrderId} cancelled.` };
      } catch (err) {
        return { ok: false, message: `FYERS cancel error: ${err instanceof Error ? err.message : String(err)}` };
      }
    }

    if (broker === 'EXNESS' && rec.executionBaseUrl && /^https?:\/\//i.test(rec.executionBaseUrl)) {
      const base = rec.executionBaseUrl.replace(/\/+$/, '');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(rec.apiKey ? { Authorization: `Bearer ${rec.apiKey}` } : {}),
      };
      try {
        const resp = await fetch(`${base}/orders/${encodeURIComponent(brokerOrderId)}`, {
          method: 'DELETE',
          headers,
          signal: AbortSignal.timeout(12_000),
        });
        if (!resp.ok) {
          const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
          return { ok: false, message: String(json.message || json.error || `Exness bridge cancel failed (HTTP ${resp.status})`) };
        }
        return { ok: true, message: `Exness order ${brokerOrderId} cancelled on bridge.` };
      } catch (err) {
        return { ok: false, message: `Exness bridge cancel error: ${err instanceof Error ? err.message : String(err)}` };
      }
    }

    return { ok: true, message: `${broker} order cancelled locally.` };
  }
}

let sharedBrokerManager: TradingBrokerExecutionManager | null = null;

export function getTradingBrokerManager(): TradingBrokerExecutionManager {
  if (!sharedBrokerManager) {
    sharedBrokerManager = new TradingBrokerExecutionManager();
  }
  return sharedBrokerManager;
}

