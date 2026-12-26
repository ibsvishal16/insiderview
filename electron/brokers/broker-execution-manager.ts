import crypto from 'node:crypto';
import {
  TradingBrokerVault,
  type TradingBrokerId,
  type TradingBrokerSafeSummary,
  type TradingBrokerSecretRecord,
  type TradingBrokerVaultOptions,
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
  productType?: 'INTRADAY' | 'CNC' | 'MARGIN' | 'BO' | 'CO';
  marketType?: 'SPOT' | 'FUTURES';
  leverage?: number;
  marginCurrency?: 'INR' | 'USDT';
  clientOrderId?: string;
  allowDuplicateTap?: boolean;
}

export type BrokerOrderErrorCode =
  | 'ORDER_IN_FLIGHT'
  | 'DUPLICATE_TAP_GUARD'
  | 'RATE_LIMITED'
  | 'AMBIGUOUS_TIMEOUT'
  | 'AUTH_EXPIRED'
  | 'VALIDATION_ERROR'
  | 'BROKER_REJECTED';

export interface BrokerOrderResult {
  ok: boolean;
  broker: TradingBrokerId;
  executionMode: 'BROKER_LIVE' | 'LOCAL_DESK';
  code?: BrokerOrderErrorCode;
  reauthRequired?: boolean;
  ambiguous?: boolean;
  brokerOrderId?: string;
  clientOrderId?: string;
  error?: string;
  message: string;
  raw?: unknown;
}

export interface BrokerOpenOrdersResult {
  ok: boolean;
  broker: TradingBrokerId;
  code?: BrokerOrderErrorCode;
  reauthRequired?: boolean;
  orders: Array<{
    brokerOrderId: string;
    clientOrderId?: string;
    symbol: string;
    side?: 'BUY' | 'SELL';
    qty?: number;
    price?: number;
    status: string;
  }>;
  message: string;
}

export interface BrokerPositionItem {
  positionId: string;
  broker: TradingBrokerId;
  symbol: string;
  side: 'BUY' | 'SELL';
  qty: number;
  avgPrice: number;
  ltp?: number;
  unrealizedPnl?: number;
  realizedPnl?: number;
  currency?: string;
  productType?: string;
  marketType?: 'SPOT' | 'FUTURES';
  leverage?: number;
  marginCurrency?: 'INR' | 'USDT';
}

export interface BrokerPositionsResult {
  ok: boolean;
  broker: TradingBrokerId;
  code?: BrokerOrderErrorCode;
  reauthRequired?: boolean;
  positions: BrokerPositionItem[];
  message: string;
}

export interface BrokerModifyOrderRequest {
  broker: TradingBrokerId;
  brokerOrderId: string;
  qty?: number;
  price?: number;
  stopPrice?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  orderType?: 'MARKET' | 'LIMIT' | 'STOP';
  marketType?: 'SPOT' | 'FUTURES';
}

export interface BrokerModifyOrderResult {
  ok: boolean;
  broker: TradingBrokerId;
  brokerOrderId?: string;
  code?: BrokerOrderErrorCode;
  ambiguous?: boolean;
  reauthRequired?: boolean;
  message: string;
}

const BROKER_HTTP_TIMEOUT_MS = 15_000;
const DUPLICATE_TAP_WINDOW_MS = 1_200;
const STALE_IN_FLIGHT_LOCK_MS = 60_000;
const DEFAULT_ORDER_BURST_LIMIT = 6;
const DEFAULT_ORDER_BURST_WINDOW_MS = 10_000;

function generateClientOrderId(order: BrokerOrderRequest, fingerprint: string, nowMs = Date.now()): string {
  if (typeof order.clientOrderId === 'string' && order.clientOrderId.trim().length > 0) {
    return order.clientOrderId.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36);
  }
  const timeBucket = Math.floor(nowMs / DUPLICATE_TAP_WINDOW_MS);
  const digest = crypto
    .createHash('sha256')
    .update(`${fingerprint}::${timeBucket}`)
    .digest('hex')
    .slice(0, 12);
  const prefix = order.broker === 'FYERS' ? 'ivf' : order.broker === 'COINDCX' ? 'ivc' : 'ive';
  // Keep <= 20 chars alphanumeric so FYERS `orderTag` (<= 20 alnum) and CoinDCX `client_order_id` both accept verbatim.
  return `${prefix}${timeBucket.toString(36).slice(-5)}${digest}`;
}

function buildOrderFingerprint(order: BrokerOrderRequest): string {
  const sym = String(order.instrumentId || order.symbol || '').trim().toUpperCase();
  const pxKey = order.orderType === 'MARKET' ? 'MARKET' : String(Number(order.price ?? 0));
  const slKey = order.stopLoss !== undefined && order.stopLoss !== null ? String(order.stopLoss) : '';
  const tpKey = order.takeProfit !== undefined && order.takeProfit !== null ? String(order.takeProfit) : '';
  const prodKey = String(order.productType || 'INTRADAY').toUpperCase();
  return `${order.broker}::${sym}::${order.side}::${order.orderType}::${order.qty}::${pxKey}::${slKey}::${tpKey}::${prodKey}`;
}

function isTimeoutOrDisconnectError(err: unknown): boolean {
  if (!err || (typeof err !== 'object' && typeof err !== 'string')) return false;
  const name = typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name || '') : '';
  const msg =
    typeof err === 'string'
      ? err
      : 'message' in err
        ? String((err as { message?: unknown }).message || '')
        : String(err);
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  return /timeout|timed out|abort|econnreset|etimedout|econnrefused|enotfound|socket hang up|fetch failed|network/i.test(
    msg,
  );
}

function isBrokerAuthExpired(status: number, json: Record<string, any>): boolean {
  if (status === 401 || status === 403) return true;
  const code = Number(json?.code);
  if (code === -15 || code === -16 || code === -17 || code === 401 || code === 403) return true;
  const msg = String(json?.message || json?.error || '');
  return /token.*expired|invalid.*token|unauthorized|re-authenticate|session.*expired/i.test(msg);
}

function isPrivateOrLinkLocalHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === '0.0.0.0' || h === '::' || h === 'metadata.google.internal') return true;
  if (/^169\.254\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(h)) return true;
  if (/^(fc|fd|fe80)/i.test(h)) return true;
  return false;
}

/**
 * Validates MT5 / Exness execution bridge URLs against plaintext remote leaks and SSRF:
 * - Remote hosts MUST use HTTPS and must not resolve to RFC1918/link-local/metadata IPs.
 * - Plaintext HTTP is permitted ONLY for local loopback (`127.0.0.1` / `localhost`) MT5 EA bridges.
 */
export function validateExecutionBridgeUrl(rawUrl: string): { ok: true; normalizedBase: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'MT5 / Exness Execution Bridge URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'MT5 / Exness Execution Bridge URL is not a valid URL.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Execution Bridge URL must not embed credentials.' };
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  if (parsed.protocol === 'http:') {
    if (!isLoopback) {
      return {
        ok: false,
        error: 'Remote MT5 / Exness Execution Bridge URLs must use HTTPS (plaintext HTTP is allowed only for local 127.0.0.1 bridges).',
      };
    }
    return { ok: true, normalizedBase: trimmed.replace(/\/+$/, '') };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'MT5 / Exness Execution Bridge URL must use https:// (or http://127.0.0.1 for local MT5 EA).' };
  }
  if (!isLoopback && isPrivateOrLinkLocalHost(host)) {
    return { ok: false, error: 'Private LAN / link-local / cloud metadata hosts are blocked for remote execution bridges.' };
  }
  return { ok: true, normalizedBase: trimmed.replace(/\/+$/, '') };
}

function validateBaseOrderRequest(order: BrokerOrderRequest): string | null {
  if (!order || typeof order.symbol !== 'string' || !order.symbol.trim()) {
    return 'Order symbol is required.';
  }
  if (typeof order.qty !== 'number' || !Number.isFinite(order.qty) || order.qty <= 0) {
    return 'Order quantity must be a finite positive number (> 0).';
  }
  if (
    (order.orderType === 'LIMIT' || order.orderType === 'STOP') &&
    (typeof order.price !== 'number' || !Number.isFinite(order.price) || order.price <= 0)
  ) {
    return `${order.orderType} order requires a finite positive price (> 0).`;
  }
  if (
    order.stopLoss !== undefined &&
    order.stopLoss !== null &&
    (typeof order.stopLoss !== 'number' || !Number.isFinite(order.stopLoss) || order.stopLoss <= 0)
  ) {
    return 'stopLoss must be a finite positive number (> 0) when provided.';
  }
  if (
    order.takeProfit !== undefined &&
    order.takeProfit !== null &&
    (typeof order.takeProfit !== 'number' || !Number.isFinite(order.takeProfit) || order.takeProfit <= 0)
  ) {
    return 'takeProfit must be a finite positive number (> 0) when provided.';
  }
  return null;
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

function normalizeCoinDcxFuturesPair(symbol: string, marginCurrency: 'INR' | 'USDT' = 'USDT'): string {
  const raw = String(symbol || '').trim().toUpperCase().replace(/^COINDCX(_FUTURES)?:/, '');
  if (/^B-[A-Z0-9]+_(USDT|INR)$/.test(raw)) return raw;
  const stripped = raw.replace(/[^A-Z0-9]/g, '');
  const base = stripped.replace(/(USDT|INR|USD|PERP)$/, '') || stripped;
  const quote = marginCurrency === 'INR' ? 'INR' : 'USDT';
  return `B-${base}_${quote}`;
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
export interface BrokerExecutionManagerOptions extends TradingBrokerVaultOptions {
  orderBurstLimit?: number;
  orderBurstWindowMs?: number;
}

export class TradingBrokerExecutionManager {
  private readonly vault: TradingBrokerVault;
  private readonly orderBurstLimit: number;
  private readonly orderBurstWindowMs: number;
  private readonly orderBurstTimestamps = new Map<TradingBrokerId, number[]>();
  private readonly inFlightOrders = new Map<string, { clientOrderId: string; startedAtMs: number }>();
  private readonly recentSubmittedOrders = new Map<
    string,
    { clientOrderId: string; finishedAtMs: number; ok: boolean; ambiguous?: boolean }
  >();
  private readonly inFlightCancels = new Set<string>();
  private readonly inFlightModifies = new Set<string>();
  private fyersRefreshInFlight: Promise<BrokerVerifyResult> | null = null;
  private readonly pendingDeepLinkStates = new Map<
    string,
    { broker: TradingBrokerId; expiresAtMs: number }
  >();

  private registerPendingOAuthState(broker: TradingBrokerId, state: string, ttlMs = 10 * 60_000): void {
    const now = Date.now();
    for (const [k, v] of this.pendingDeepLinkStates.entries()) {
      if (v.expiresAtMs <= now) {
        this.pendingDeepLinkStates.delete(k);
      }
    }
    this.pendingDeepLinkStates.set(state, { broker, expiresAtMs: now + ttlMs });
  }

  private consumePendingOAuthState(broker: TradingBrokerId, state: string | undefined): boolean {
    if (!state || typeof state !== 'string') return false;
    const now = Date.now();
    const stateBuf = Buffer.from(state, 'utf8');
    for (const [candidate, entry] of this.pendingDeepLinkStates.entries()) {
      if (entry.expiresAtMs <= now) {
        this.pendingDeepLinkStates.delete(candidate);
        continue;
      }
      if (entry.broker !== broker) continue;
      const candBuf = Buffer.from(candidate, 'utf8');
      if (candBuf.length === stateBuf.length && crypto.timingSafeEqual(candBuf, stateBuf)) {
        this.pendingDeepLinkStates.delete(candidate);
        return true;
      }
    }
    return false;
  }

  constructor(customDir?: string, vaultOptions?: BrokerExecutionManagerOptions) {
    this.vault = new TradingBrokerVault(customDir, vaultOptions);
    this.orderBurstLimit = Math.max(1, vaultOptions?.orderBurstLimit ?? DEFAULT_ORDER_BURST_LIMIT);
    this.orderBurstWindowMs = Math.max(500, vaultOptions?.orderBurstWindowMs ?? DEFAULT_ORDER_BURST_WINDOW_MS);
  }

  private checkAndRecordOrderBurst(broker: TradingBrokerId, nowMs: number): string | null {
    const prev = this.orderBurstTimestamps.get(broker) ?? [];
    const active = prev.filter((ts) => nowMs - ts < this.orderBurstWindowMs);
    if (active.length >= this.orderBurstLimit) {
      this.orderBurstTimestamps.set(broker, active);
      const waitSec = Math.max(1, Math.ceil((this.orderBurstWindowMs - (nowMs - active[0])) / 1000));
      return `Client-side burst throttle: max ${this.orderBurstLimit} live orders per ${Math.round(this.orderBurstWindowMs / 1000)}s for ${broker}. Wait ~${waitSec}s before placing another order.`;
    }
    active.push(nowMs);
    this.orderBurstTimestamps.set(broker, active);
    return null;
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
      ...(payload.refreshToken !== undefined ? { refreshToken: payload.refreshToken.trim() } : {}),
      ...(payload.pin !== undefined ? { pin: payload.pin.trim() } : {}),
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
   * Requires a matching single-use pending OAuth state nonce initiated by this desktop instance.
   */
  async handleDeepLink(rawUrl: string): Promise<BrokerVerifyResult | null> {
    const parsed = parseBrokerDeepLink(rawUrl);
    if (!parsed) return null;
    if (!this.consumePendingOAuthState(parsed.broker, parsed.state)) {
      const msg = `${parsed.broker} deep-link callback rejected: missing or unrecognized OAuth state (CSRF protection).`;
      this.tryRecordError(parsed.broker, msg);
      return {
        ok: false,
        broker: parsed.broker,
        message: msg,
        summary: this.vault.getSafeSummary(parsed.broker),
      };
    }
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
      let partnerParsed: URL | null = null;
      try {
        partnerParsed = new URL(rec.partnerLoginUrl);
      } catch {
        partnerParsed = null;
      }
      const isLocalLoopback =
        partnerParsed !== null &&
        partnerParsed.protocol === 'http:' &&
        (partnerParsed.hostname === '127.0.0.1' || partnerParsed.hostname === 'localhost');
      const isHttps = partnerParsed !== null && partnerParsed.protocol === 'https:';
      if (!partnerParsed || (!isHttps && !isLocalLoopback) || partnerParsed.username || partnerParsed.password) {
        const msg = 'Partner OAuth Login URL must use HTTPS (or local 127.0.0.1 in development).';
        this.tryRecordError(broker, msg);
        return { ok: false, broker, message: msg, summary: this.vault.getSafeSummary(broker) };
      }
      let generatedState: string | null = null;
      try {
        const callbackPayload = await runBrowserOAuthFlow({
          broker,
          preferredRedirectUri: rec.redirectUri,
          onStateGenerated: (state) => {
            generatedState = state;
            this.registerPendingOAuthState(broker, state);
          },
          buildAuthUrl: (redirectUri, state) => {
            const url = new URL(rec.partnerLoginUrl!);
            url.searchParams.set('broker', broker.toLowerCase());
            url.searchParams.set('redirect_uri', redirectUri);
            url.searchParams.set('state', state);
            return url.toString();
          },
        });
        if (generatedState) this.pendingDeepLinkStates.delete(generatedState);
        return await this.completeOAuthCallback(callbackPayload);
      } catch (err) {
        if (generatedState) this.pendingDeepLinkStates.delete(generatedState);
        const msg = err instanceof Error ? err.message : String(err);
        this.tryRecordError(broker, msg);
        return { ok: false, broker, message: msg, summary: this.vault.getSafeSummary(broker) };
      }
    }

    if (broker === 'FYERS') {
      const rawAppId = (rec.appId || '').trim().toUpperCase();
      const appId = rawAppId && !rawAppId.includes('-') ? `${rawAppId}-100` : rawAppId;
      const appSecret = (rec.appSecret || '').trim();
      if (!appId || !appSecret) {
        const msg = 'Enter FYERS Trading App ID & Secret once (or Partner OAuth URL) to launch 1-click FYERS ID Browser Login.';
        this.tryRecordError('FYERS', msg);
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }

      let generatedState: string | null = null;
      try {
        const callbackPayload = await runBrowserOAuthFlow({
          broker: 'FYERS',
          preferredRedirectUri: rec.redirectUri || 'http://127.0.0.1:41937/callback/fyers',
          onStateGenerated: (state) => {
            generatedState = state;
            this.registerPendingOAuthState('FYERS', state);
          },
          buildAuthUrl: (redirectUri, state) => {
            const u = new URL('https://api-t1.fyers.in/api/v3/generate-authcode');
            u.searchParams.set('client_id', appId);
            u.searchParams.set('redirect_uri', redirectUri);
            u.searchParams.set('response_type', 'code');
            u.searchParams.set('state', state);
            return u.toString();
          },
        });
        if (generatedState) this.pendingDeepLinkStates.delete(generatedState);
        return await this.completeOAuthCallback(callbackPayload);
      } catch (err) {
        if (generatedState) this.pendingDeepLinkStates.delete(generatedState);
        const msg = err instanceof Error ? err.message : String(err);
        this.tryRecordError('FYERS', msg);
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }
    }

    const msg = `${broker} direct browser OAuth requires a Partner OAuth URL. You can connect immediately with your ${broker} Trading API Key & Secret in this isolated vault.`;
    this.tryRecordError(broker, msg);
    return { ok: false, broker, message: msg, summary: this.vault.getSafeSummary(broker) };
  }

  private async completeOAuthCallback(payload: OAuthCallbackPayload): Promise<BrokerVerifyResult> {
    const broker = payload.broker;
    if (payload.error) {
      const msg = `${broker} login failed: ${payload.error}`;
      this.tryRecordError(broker, msg);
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
        this.tryRecordError('FYERS', msg);
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }

      const appIdHash = crypto.createHash('sha256').update(`${appId}:${appSecret}`).digest('hex');
      const resp = await fetch('https://api-t1.fyers.in/api/v3/validate-authcode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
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
        this.tryRecordError('FYERS', msg);
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }

      const refreshedTok = typeof json.refresh_token === 'string' ? json.refresh_token.trim() : '';
      this.vault.updateRecord('FYERS', {
        accessToken,
        ...(refreshedTok ? { refreshToken: refreshedTok } : {}),
        connectedAt: new Date().toISOString(),
        lastError: null,
      });
      return this.verifyConnection('FYERS');
    }

    const msg = `${broker} callback did not include a usable token.`;
    this.tryRecordError(broker, msg);
    return { ok: false, broker, message: msg, summary: this.vault.getSafeSummary(broker) };
  }

  /**
   * Refreshes an expired FYERS trading access token via official v3 `validate-refresh-token`
   * using a single-flight lock so concurrent requests never double-exchange the token.
   */
  async refreshSession(broker: TradingBrokerId): Promise<BrokerVerifyResult> {
    if (broker !== 'FYERS') {
      return this.verifyConnection(broker);
    }
    if (this.fyersRefreshInFlight) {
      return this.fyersRefreshInFlight;
    }
    const run = (async (): Promise<BrokerVerifyResult> => {
      const lockErr = this.vault.getVaultLockError();
      if (lockErr) {
        return { ok: false, broker: 'FYERS', message: lockErr, summary: this.vault.getSafeSummary('FYERS') };
      }
      const rec = this.vault.getRecord('FYERS');
      const rawAppId = (rec.appId || '').trim().toUpperCase();
      const appId = rawAppId && !rawAppId.includes('-') ? `${rawAppId}-100` : rawAppId;
      const appSecret = (rec.appSecret || '').trim();
      const refreshToken = (rec.refreshToken || '').trim();
      const pin = (rec.pin || '').trim();
      if (!appId || !appSecret || !refreshToken || !pin) {
        const msg =
          'FYERS auto-refresh requires App ID, App Secret, Refresh Token, and 4-digit PIN saved in the trading vault.';
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }
      try {
        const appIdHash = crypto.createHash('sha256').update(`${appId}:${appSecret}`).digest('hex');
        const resp = await fetch('https://api-t1.fyers.in/api/v3/validate-refresh-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
          body: JSON.stringify({
            grant_type: 'refresh_token',
            appIdHash,
            refresh_token: refreshToken,
            pin,
          }),
        });
        const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        const nextAccess = typeof json.access_token === 'string' ? json.access_token.trim() : '';
        const nextRefresh = typeof json.refresh_token === 'string' ? json.refresh_token.trim() : '';
        if (!resp.ok || !nextAccess) {
          const msg = String(json.message || `FYERS refresh token failed (HTTP ${resp.status})`);
          this.tryRecordError('FYERS', msg);
          return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
        }
        this.vault.updateRecord('FYERS', {
          accessToken: nextAccess,
          ...(nextRefresh ? { refreshToken: nextRefresh } : {}),
          connectedAt: new Date().toISOString(),
          lastError: null,
        });
        return {
          ok: true,
          broker: 'FYERS',
          message: 'FYERS trading access token refreshed seamlessly.',
          summary: this.vault.getSafeSummary('FYERS'),
        };
      } catch (err) {
        const msg = `FYERS refresh token error: ${err instanceof Error ? err.message : String(err)}`;
        this.tryRecordError('FYERS', msg);
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }
    })();

    this.fyersRefreshInFlight = run;
    try {
      return await run;
    } finally {
      this.fyersRefreshInFlight = null;
    }
  }

  private tryRecordError(broker: TradingBrokerId, message: string): void {
    if (this.vault.isReadOnlyLocked()) return;
    try {
      this.vault.updateRecord(broker, { lastError: message });
    } catch {
      // Do not mask primary broker error if vault encryption is unavailable
    }
  }

  async verifyConnection(broker: TradingBrokerId): Promise<BrokerVerifyResult> {
    const lockErr = this.vault.getVaultLockError();
    if (lockErr) {
      return { ok: false, broker, message: lockErr, summary: this.vault.getSafeSummary(broker) };
    }
    const rec = this.vault.getRecord(broker);

    if (broker === 'FYERS') {
      const appId = (rec.appId || '').trim();
      const token = (rec.accessToken || '').trim();
      if (!token) {
        const msg = 'FYERS trading session is not connected yet. Use Browser OAuth Login or paste an Access Token.';
        this.tryRecordError('FYERS', msg);
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }

      try {
        const normAppId = appId && !appId.includes('-') ? `${appId}-100` : appId;
        if (!token.includes(':') && !normAppId) {
          const msg = 'FYERS App ID is required alongside a raw Access Token.';
          this.tryRecordError('FYERS', msg);
          return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
        }
        const authHeader = !token.includes(':') ? `${normAppId}:${token}` : token;
        const resp = await fetch('https://api-t1.fyers.in/api/v3/profile', {
          method: 'GET',
          headers: { Authorization: authHeader },
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
        });
        const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
        if (!resp.ok || json.s === 'error') {
          const msg = String(json.message || `FYERS profile verification failed (HTTP ${resp.status})`);
          this.tryRecordError('FYERS', msg);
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
            signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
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
        this.tryRecordError('FYERS', msg);
        return { ok: false, broker: 'FYERS', message: msg, summary: this.vault.getSafeSummary('FYERS') };
      }
    }

    if (broker === 'COINDCX') {
      const apiKey = (rec.apiKey || '').trim();
      const apiSecret = (rec.apiSecret || '').trim();
      if (!apiKey || !apiSecret) {
        const msg = 'Enter your CoinDCX Trading API Key & API Secret (kept separate from Chart Data API).';
        this.tryRecordError('COINDCX', msg);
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
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
          body: bodyStr,
        });
        const json = await resp.json().catch(() => null);
        if (!resp.ok || !Array.isArray(json)) {
          const errMsg =
            (json && typeof json === 'object' && 'message' in json ? String((json as any).message) : '') ||
            `CoinDCX authentication failed (HTTP ${resp.status})`;
          this.tryRecordError('COINDCX', errMsg);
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
        this.tryRecordError('COINDCX', msg);
        return { ok: false, broker: 'COINDCX', message: msg, summary: this.vault.getSafeSummary('COINDCX') };
      }
    }

    // EXNESS isolated trading account
    const accountId = (rec.accountId || '').trim();
    if (!accountId && !(rec.apiKey || '').trim()) {
      const msg = 'Enter your Exness Trading Account ID (and optional Execution API Key/Bridge URL).';
      this.tryRecordError('EXNESS', msg);
      return { ok: false, broker: 'EXNESS', message: msg, summary: this.vault.getSafeSummary('EXNESS') };
    }

    let exnessBalanceSummary = rec.server ? `Server: ${rec.server}` : 'Trading Account Linked';
    if (rec.executionBaseUrl) {
      const bridgeCheck = validateExecutionBridgeUrl(rec.executionBaseUrl);
      if (!bridgeCheck.ok) {
        this.tryRecordError('EXNESS', bridgeCheck.error);
        return { ok: false, broker: 'EXNESS', message: bridgeCheck.error, summary: this.vault.getSafeSummary('EXNESS') };
      }
      const base = bridgeCheck.normalizedBase;
      const headers = rec.apiKey ? { Authorization: `Bearer ${rec.apiKey}` } : undefined;
      try {
        const resp = await fetch(`${base}/health`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
        });
        if (!resp.ok) {
          const msg = `Exness execution endpoint returned HTTP ${resp.status}`;
          this.tryRecordError('EXNESS', msg);
          return { ok: false, broker: 'EXNESS', message: msg, summary: this.vault.getSafeSummary('EXNESS') };
        }
      } catch (err) {
        const msg = `Exness execution endpoint unreachable: ${err instanceof Error ? err.message : String(err)}`;
        this.tryRecordError('EXNESS', msg);
        return { ok: false, broker: 'EXNESS', message: msg, summary: this.vault.getSafeSummary('EXNESS') };
      }

      // Optional live balance/equity fetch from user's Exness MT5 execution bridge
      try {
        const balResp = await fetch(`${base}/account`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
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
    const validationErr = validateBaseOrderRequest(order);
    if (validationErr) {
      return {
        ok: false,
        broker: order.broker,
        executionMode: 'BROKER_LIVE',
        code: 'VALIDATION_ERROR',
        error: validationErr,
        message: validationErr,
      };
    }

    const rec = this.vault.getRecord(order.broker);
    const lockErr = this.vault.getVaultLockError();
    if (lockErr) {
      return {
        ok: false,
        broker: order.broker,
        executionMode: 'BROKER_LIVE',
        code: 'VALIDATION_ERROR',
        error: lockErr,
        message: lockErr,
      };
    }

    const nowMs = Date.now();
    const fingerprint = buildOrderFingerprint(order);
    const existingFlight = this.inFlightOrders.get(fingerprint);
    if (existingFlight && nowMs - existingFlight.startedAtMs < STALE_IN_FLIGHT_LOCK_MS) {
      const msg = 'Order already submitting — please wait for broker confirmation.';
      return {
        ok: false,
        broker: order.broker,
        executionMode: 'BROKER_LIVE',
        code: 'ORDER_IN_FLIGHT',
        clientOrderId: existingFlight.clientOrderId,
        error: msg,
        message: msg,
      };
    }

    const recent = this.recentSubmittedOrders.get(fingerprint);
    if (
      recent &&
      !order.allowDuplicateTap &&
      (recent.ok || recent.ambiguous) &&
      nowMs - recent.finishedAtMs < DUPLICATE_TAP_WINDOW_MS
    ) {
      const msg = recent.ambiguous
        ? 'Previous order timed out — verify open orders before retrying.'
        : 'Duplicate order tap blocked — wait a moment before submitting the exact same order again.';
      return {
        ok: false,
        broker: order.broker,
        executionMode: 'BROKER_LIVE',
        code: 'DUPLICATE_TAP_GUARD',
        ambiguous: Boolean(recent.ambiguous),
        clientOrderId: recent.clientOrderId,
        error: msg,
        message: msg,
      };
    }

    const clientOrderId = generateClientOrderId(order, fingerprint, nowMs);
    const hasStopLoss = order.stopLoss !== undefined && order.stopLoss !== null;
    const hasTakeProfit = order.takeProfit !== undefined && order.takeProfit !== null;

    const burstErr = this.checkAndRecordOrderBurst(order.broker, nowMs);
    if (burstErr) {
      return {
        ok: false,
        broker: order.broker,
        executionMode: 'BROKER_LIVE',
        code: 'RATE_LIMITED',
        clientOrderId,
        error: burstErr,
        message: burstErr,
      };
    }

    this.inFlightOrders.set(fingerprint, { clientOrderId, startedAtMs: nowMs });
    let outcome: BrokerOrderResult | undefined;
    try {
    if (order.broker === 'COINDCX') {
      const apiKey = (rec.apiKey || '').trim();
      const apiSecret = (rec.apiSecret || '').trim();
      if (!apiKey || !apiSecret) {
        const msg = 'CoinDCX Trading API credentials are not configured.';
        return {
          ok: false,
          broker: 'COINDCX',
          executionMode: 'BROKER_LIVE',
          code: 'AUTH_EXPIRED',
          reauthRequired: true,
          clientOrderId,
          error: msg,
          message: msg,
        };
      }

      // CoinDCX Perpetual Futures (supports MARKET / LIMIT / STOP + Leverage + SL/TP brackets)
      if (order.marketType === 'FUTURES') {
        const safeLeverage = Math.min(100, Math.max(1, Math.round(Number(order.leverage) || 5)));
        const safeMargin: 'INR' | 'USDT' = order.marginCurrency === 'INR' ? 'INR' : 'USDT';
        const pair = normalizeCoinDcxFuturesPair(order.symbol, safeMargin);
        const futOrderType =
          order.orderType === 'MARKET'
            ? 'market_order'
            : order.orderType === 'STOP'
              ? 'stop_limit'
              : 'limit_order';
        const orderPayload: Record<string, unknown> = {
          side: order.side.toLowerCase(),
          pair,
          order_type: futOrderType,
          total_quantity: order.qty,
          leverage: safeLeverage,
          margin_currency_short_name: safeMargin,
          client_order_id: clientOrderId,
          notification: 'no_notification',
          time_in_force: order.orderType === 'MARKET' ? 'immediate_or_cancel' : 'good_till_cancel',
        };
        if (order.orderType === 'LIMIT') {
          orderPayload.price = order.price;
        } else if (order.orderType === 'STOP') {
          orderPayload.stop_price = order.price;
          orderPayload.price = order.price;
        }
        if (hasStopLoss) orderPayload.stop_loss_price = order.stopLoss;
        if (hasTakeProfit) orderPayload.take_profit_price = order.takeProfit;

        const bodyStr = JSON.stringify({ timestamp: Date.now(), order: orderPayload });
        const signature = crypto.createHmac('sha256', apiSecret).update(bodyStr).digest('hex');

        try {
          const resp = await fetch('https://api.coindcx.com/exchange/v1/derivatives/futures/orders/create', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-AUTH-APIKEY': apiKey,
              'X-AUTH-SIGNATURE': signature,
            },
            signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
            body: bodyStr,
          });
          const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
          if (!resp.ok) {
            if (isBrokerAuthExpired(resp.status, json)) {
              const authMsg = String(
                json.message || `CoinDCX Futures session expired (HTTP ${resp.status}). Re-authenticate before trading.`,
              );
              this.tryRecordError('COINDCX', authMsg);
              return {
                ok: false,
                broker: 'COINDCX',
                executionMode: 'BROKER_LIVE',
                code: 'AUTH_EXPIRED',
                reauthRequired: true,
                clientOrderId,
                error: authMsg,
                message: authMsg,
                raw: json,
              };
            }
            const errMsg = String(json.message || `CoinDCX Futures order rejected (HTTP ${resp.status})`);
            return {
              ok: false,
              broker: 'COINDCX',
              executionMode: 'BROKER_LIVE',
              code: 'BROKER_REJECTED',
              clientOrderId,
              error: errMsg,
              message: errMsg,
              raw: json,
            };
          }
          const created = Array.isArray(json) ? json[0] : Array.isArray(json.orders) ? json.orders[0] : json;
          outcome = {
            ok: true,
            broker: 'COINDCX',
            executionMode: 'BROKER_LIVE',
            brokerOrderId: created?.id ? String(created.id) : undefined,
            clientOrderId,
            message: `CoinDCX Futures ${order.side} ${order.qty} ${pair} (${safeLeverage}x ${safeMargin}) submitted.`,
            raw: json,
          };
          return outcome;
        } catch (err) {
          if (isTimeoutOrDisconnectError(err)) {
            const timeoutMsg = 'Broker response timed out — verifying order book before retrying';
            outcome = {
              ok: false,
              broker: 'COINDCX',
              executionMode: 'BROKER_LIVE',
              code: 'AMBIGUOUS_TIMEOUT',
              ambiguous: true,
              clientOrderId,
              error: timeoutMsg,
              message: timeoutMsg,
            };
            return outcome;
          }
          const errMsg = `CoinDCX Futures order error: ${err instanceof Error ? err.message : String(err)}`;
          return {
            ok: false,
            broker: 'COINDCX',
            executionMode: 'BROKER_LIVE',
            code: 'BROKER_REJECTED',
            clientOrderId,
            error: errMsg,
            message: errMsg,
          };
        }
      }

      if (order.orderType === 'STOP') {
        const msg =
          'CoinDCX spot /orders/create does not support standalone STOP market orders (stop_limit requires separate stop and limit prices); order rejected to avoid unintended limit fill.';
        return {
          ok: false,
          broker: 'COINDCX',
          executionMode: 'BROKER_LIVE',
          code: 'VALIDATION_ERROR',
          clientOrderId,
          error: msg,
          message: msg,
        };
      }

      if (hasStopLoss || hasTakeProfit) {
        const msg =
          'CoinDCX spot /orders/create does not support attached stopLoss/takeProfit brackets; order rejected to avoid unhedged execution.';
        return {
          ok: false,
          broker: 'COINDCX',
          executionMode: 'BROKER_LIVE',
          code: 'VALIDATION_ERROR',
          clientOrderId,
          error: msg,
          message: msg,
        };
      }

      try {
        const market = normalizeCoinDcxMarket(order.symbol);
        const bodyObj: Record<string, unknown> = {
          side: order.side.toLowerCase(),
          order_type: order.orderType === 'MARKET' ? 'market_order' : 'limit_order',
          market,
          total_quantity: order.qty,
          client_order_id: clientOrderId,
          timestamp: Date.now(),
        };
        if (order.orderType === 'LIMIT') {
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
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
          body: bodyStr,
        });
        const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
        if (!resp.ok) {
          if (isBrokerAuthExpired(resp.status, json)) {
            const authMsg = String(
              json.message || `CoinDCX session expired (HTTP ${resp.status}). Re-authenticate before trading.`,
            );
            this.tryRecordError('COINDCX', authMsg);
            return {
              ok: false,
              broker: 'COINDCX',
              executionMode: 'BROKER_LIVE',
              code: 'AUTH_EXPIRED',
              reauthRequired: true,
              clientOrderId,
              error: authMsg,
              message: authMsg,
              raw: json,
            };
          }
          const errMsg = String(json.message || `CoinDCX order rejected (HTTP ${resp.status})`);
          return {
            ok: false,
            broker: 'COINDCX',
            executionMode: 'BROKER_LIVE',
            code: 'BROKER_REJECTED',
            clientOrderId,
            error: errMsg,
            message: errMsg,
            raw: json,
          };
        }
        const firstOrder = Array.isArray(json.orders) ? json.orders[0] : json;
        outcome = {
          ok: true,
          broker: 'COINDCX',
          executionMode: 'BROKER_LIVE',
          brokerOrderId: firstOrder?.id ? String(firstOrder.id) : undefined,
          clientOrderId,
          message: `CoinDCX ${order.side} ${order.qty} ${market} submitted.`,
          raw: json,
        };
        return outcome;
      } catch (err) {
        if (isTimeoutOrDisconnectError(err)) {
          const timeoutMsg = 'Broker response timed out — verifying order book before retrying';
          outcome = {
            ok: false,
            broker: 'COINDCX',
            executionMode: 'BROKER_LIVE',
            code: 'AMBIGUOUS_TIMEOUT',
            ambiguous: true,
            clientOrderId,
            error: timeoutMsg,
            message: timeoutMsg,
          };
          return outcome;
        }
        const errMsg = `CoinDCX order error: ${err instanceof Error ? err.message : String(err)}`;
        return {
          ok: false,
          broker: 'COINDCX',
          executionMode: 'BROKER_LIVE',
          code: 'BROKER_REJECTED',
          clientOrderId,
          error: errMsg,
          message: errMsg,
        };
      }
    }

    if (order.broker === 'FYERS') {
      const rawAppId = (rec.appId || '').trim().toUpperCase();
      const appId = rawAppId && !rawAppId.includes('-') ? `${rawAppId}-100` : rawAppId;
      const token = (rec.accessToken || '').trim();
      if (!token || (!appId && !token.includes(':'))) {
        const msg = 'FYERS OAuth session is not active (missing access token or App ID). Re-authenticate before trading.';
        return {
          ok: false,
          broker: 'FYERS',
          executionMode: 'BROKER_LIVE',
          code: 'AUTH_EXPIRED',
          reauthRequired: true,
          clientOrderId,
          error: msg,
          message: msg,
        };
      }

      if (!Number.isInteger(order.qty) || order.qty < 1) {
        const msg = 'FYERS order quantity must be a positive integer (>= 1).';
        return {
          ok: false,
          broker: 'FYERS',
          executionMode: 'BROKER_LIVE',
          code: 'VALIDATION_ERROR',
          clientOrderId,
          error: msg,
          message: msg,
        };
      }

      const productType = order.productType || 'INTRADAY';
      if ((hasStopLoss || hasTakeProfit) && productType !== 'BO' && productType !== 'CO') {
        const msg = `FYERS productType '${productType}' does not support stopLoss/takeProfit; use BO or CO.`;
        return {
          ok: false,
          broker: 'FYERS',
          executionMode: 'BROKER_LIVE',
          code: 'VALIDATION_ERROR',
          clientOrderId,
          error: msg,
          message: msg,
        };
      }
      if (hasTakeProfit && productType === 'CO') {
        const msg = 'FYERS Cover Order (CO) does not support takeProfit; use BO for bracket target orders.';
        return {
          ok: false,
          broker: 'FYERS',
          executionMode: 'BROKER_LIVE',
          code: 'VALIDATION_ERROR',
          clientOrderId,
          error: msg,
          message: msg,
        };
      }

      try {
        const authHeader = appId && !token.includes(':') ? `${appId}:${token}` : token;
        const fyersSymbol = normalizeFyersSymbol(order.symbol, order.instrumentId);
        const orderTag = clientOrderId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
        const bodyObj: Record<string, unknown> = {
          symbol: fyersSymbol,
          qty: order.qty,
          type: order.orderType === 'MARKET' ? 2 : order.orderType === 'LIMIT' ? 1 : 3,
          side: order.side === 'BUY' ? 1 : -1,
          productType,
          validity: 'DAY',
          disclosedQty: 0,
          offlineOrder: false,
          orderTag,
        };
        if (order.orderType === 'LIMIT') {
          bodyObj.limitPrice = order.price;
        } else if (order.orderType === 'STOP') {
          bodyObj.stopPrice = order.price;
        }
        if ((productType === 'BO' || productType === 'CO') && hasStopLoss) {
          bodyObj.stopLoss = order.stopLoss;
        }
        if (productType === 'BO' && hasTakeProfit) {
          bodyObj.takeProfit = order.takeProfit;
        }

        const sendFyersOrder = async (hdr: string) => {
          const resp = await fetch('https://api-t1.fyers.in/api/v3/orders/sync', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: hdr,
            },
            signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
            body: JSON.stringify(bodyObj),
          });
          const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
          return { resp, json };
        };

        let { resp, json } = await sendFyersOrder(authHeader);
        if ((!resp.ok || json.s === 'error') && isBrokerAuthExpired(resp.status, json) && rec.refreshToken && rec.pin) {
          const refreshed = await this.refreshSession('FYERS');
          if (refreshed.ok) {
            const updatedRec = this.vault.getRecord('FYERS');
            const nextTok = (updatedRec.accessToken || '').trim();
            const nextHdr = appId && !nextTok.includes(':') ? `${appId}:${nextTok}` : nextTok;
            ({ resp, json } = await sendFyersOrder(nextHdr));
          }
        }
        if (!resp.ok || json.s === 'error') {
          if (isBrokerAuthExpired(resp.status, json)) {
            const authMsg = String(
              json.message || `FYERS session expired (HTTP ${resp.status}). Please re-authenticate.`,
            );
            this.tryRecordError('FYERS', authMsg);
            return {
              ok: false,
              broker: 'FYERS',
              executionMode: 'BROKER_LIVE',
              code: 'AUTH_EXPIRED',
              reauthRequired: true,
              clientOrderId,
              error: authMsg,
              message: authMsg,
              raw: json,
            };
          }
          const errMsg = String(json.message || `FYERS order rejected (HTTP ${resp.status})`);
          return {
            ok: false,
            broker: 'FYERS',
            executionMode: 'BROKER_LIVE',
            code: 'BROKER_REJECTED',
            clientOrderId,
            error: errMsg,
            message: errMsg,
            raw: json,
          };
        }
        outcome = {
          ok: true,
          broker: 'FYERS',
          executionMode: 'BROKER_LIVE',
          brokerOrderId: json.id ? String(json.id) : undefined,
          clientOrderId,
          message: `FYERS ${order.side} ${order.qty} ${fyersSymbol} submitted.`,
          raw: json,
        };
        return outcome;
      } catch (err) {
        if (isTimeoutOrDisconnectError(err)) {
          const timeoutMsg = 'Broker response timed out — verifying order book before retrying';
          outcome = {
            ok: false,
            broker: 'FYERS',
            executionMode: 'BROKER_LIVE',
            code: 'AMBIGUOUS_TIMEOUT',
            ambiguous: true,
            clientOrderId,
            error: timeoutMsg,
            message: timeoutMsg,
          };
          return outcome;
        }
        const errMsg = `FYERS order error: ${err instanceof Error ? err.message : String(err)}`;
        return {
          ok: false,
          broker: 'FYERS',
          executionMode: 'BROKER_LIVE',
          code: 'BROKER_REJECTED',
          clientOrderId,
          error: errMsg,
          message: errMsg,
        };
      }
    }

    // EXNESS
    const hasExnessAuth = Boolean((rec.accountId || '').trim() || (rec.apiKey || '').trim());
    const executionBaseUrl = (rec.executionBaseUrl || '').trim();
    if (!hasExnessAuth || !executionBaseUrl) {
      const msg = 'Exness trading credentials and Execution Bridge URL are not configured.';
      return {
        ok: false,
        broker: 'EXNESS',
        executionMode: 'BROKER_LIVE',
        code: 'AUTH_EXPIRED',
        reauthRequired: true,
        clientOrderId,
        error: msg,
        message: msg,
      };
    }

    const bridgeCheck = validateExecutionBridgeUrl(executionBaseUrl);
    if (!bridgeCheck.ok) {
      return {
        ok: false,
        broker: 'EXNESS',
        executionMode: 'BROKER_LIVE',
        code: 'VALIDATION_ERROR',
        clientOrderId,
        error: bridgeCheck.error,
        message: bridgeCheck.error,
      };
    }

    try {
      const resp = await fetch(`${bridgeCheck.normalizedBase}/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(rec.apiKey ? { Authorization: `Bearer ${rec.apiKey}` } : {}),
        },
        signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
        body: JSON.stringify({
          accountId: rec.accountId,
          server: rec.server,
          symbol: order.symbol,
          side: order.side,
          orderType: order.orderType,
          qty: order.qty,
          client_order_id: clientOrderId,
          ...(order.orderType !== 'MARKET' ? { price: order.price } : {}),
          ...(hasStopLoss ? { stopLoss: order.stopLoss } : {}),
          ...(hasTakeProfit ? { takeProfit: order.takeProfit } : {}),
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
      if (!resp.ok) {
        if (isBrokerAuthExpired(resp.status, json)) {
          const authMsg = String(
            json.message || json.error || `Exness bridge auth expired (HTTP ${resp.status}). Re-authenticate before trading.`,
          );
          this.tryRecordError('EXNESS', authMsg);
          return {
            ok: false,
            broker: 'EXNESS',
            executionMode: 'BROKER_LIVE',
            code: 'AUTH_EXPIRED',
            reauthRequired: true,
            clientOrderId,
            error: authMsg,
            message: authMsg,
            raw: json,
          };
        }
        const errMsg = String(
          json.message || json.error || json.detail || `Exness bridge rejected order (HTTP ${resp.status})`,
        );
        return {
          ok: false,
          broker: 'EXNESS',
          executionMode: 'BROKER_LIVE',
          code: 'BROKER_REJECTED',
          clientOrderId,
          error: errMsg,
          message: errMsg,
          raw: json,
        };
      }
      outcome = {
        ok: true,
        broker: 'EXNESS',
        executionMode: 'BROKER_LIVE',
        brokerOrderId: json.id || json.orderId ? String(json.id || json.orderId) : undefined,
        clientOrderId,
        message: `Exness ${order.side} ${order.qty} ${order.symbol} submitted.`,
        raw: json,
      };
      return outcome;
    } catch (err) {
      if (isTimeoutOrDisconnectError(err)) {
        const timeoutMsg = 'Broker response timed out — verifying order book before retrying';
        outcome = {
          ok: false,
          broker: 'EXNESS',
          executionMode: 'BROKER_LIVE',
          code: 'AMBIGUOUS_TIMEOUT',
          ambiguous: true,
          clientOrderId,
          error: timeoutMsg,
          message: timeoutMsg,
        };
        return outcome;
      }
      const errMsg = `Exness bridge error: ${err instanceof Error ? err.message : String(err)}`;
      return {
        ok: false,
        broker: 'EXNESS',
        executionMode: 'BROKER_LIVE',
        code: 'BROKER_REJECTED',
        clientOrderId,
        error: errMsg,
        message: errMsg,
      };
    }
    } finally {
      this.inFlightOrders.delete(fingerprint);
      if (outcome && (outcome.ok || outcome.ambiguous)) {
        if (this.recentSubmittedOrders.size >= 128) {
          const oldestKey = this.recentSubmittedOrders.keys().next().value;
          if (oldestKey !== undefined) this.recentSubmittedOrders.delete(oldestKey);
        }
        this.recentSubmittedOrders.set(fingerprint, {
          clientOrderId,
          finishedAtMs: Date.now(),
          ok: outcome.ok,
          ambiguous: outcome.ambiguous,
        });
      }
    }
  }

  /**
   * Read-only open orders / orderbook reconciliation fetch after ambiguous order timeouts.
   * Never creates or retries orders.
   */
  async fetchOpenOrders(broker: TradingBrokerId): Promise<BrokerOpenOrdersResult> {
    const rec = this.vault.getRecord(broker);
    const lockErr = this.vault.getVaultLockError();
    if (lockErr) {
      return { ok: false, broker, code: 'VALIDATION_ERROR', orders: [], message: lockErr };
    }

    if (broker === 'COINDCX') {
      const apiKey = (rec.apiKey || '').trim();
      const apiSecret = (rec.apiSecret || '').trim();
      if (!apiKey || !apiSecret) {
        return { ok: false, broker, code: 'AUTH_EXPIRED', reauthRequired: true, orders: [], message: 'CoinDCX credentials missing.' };
      }
      try {
        const bodyStr = JSON.stringify({ timestamp: Date.now() });
        const signature = crypto.createHmac('sha256', apiSecret).update(bodyStr).digest('hex');
        const resp = await fetch('https://api.coindcx.com/exchange/v1/orders/active_orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-AUTH-APIKEY': apiKey,
            'X-AUTH-SIGNATURE': signature,
          },
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
          body: bodyStr,
        });
        const json = (await resp.json().catch(() => null)) as any;
        if (!resp.ok) {
          const authExp = isBrokerAuthExpired(resp.status, (json && typeof json === 'object' ? json : {}) as Record<string, any>);
          return {
            ok: false,
            broker,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            orders: [],
            message: `CoinDCX open orders check failed (HTTP ${resp.status})`,
          };
        }
        const rows = Array.isArray(json?.orders) ? json.orders : Array.isArray(json) ? json : [];
        return {
          ok: true,
          broker,
          orders: rows.map((r: any) => ({
            brokerOrderId: String(r.id || ''),
            clientOrderId: r.client_order_id ? String(r.client_order_id) : undefined,
            symbol: String(r.market || ''),
            side: String(r.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
            qty: Number.isFinite(Number(r.total_quantity)) ? Number(r.total_quantity) : undefined,
            price: Number.isFinite(Number(r.price_per_unit)) ? Number(r.price_per_unit) : undefined,
            status: String(r.status || 'open'),
          })),
          message: `Synced ${rows.length} CoinDCX active order(s).`,
        };
      } catch (err) {
        return {
          ok: false,
          broker,
          orders: [],
          message: `CoinDCX open orders sync error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    if (broker === 'FYERS') {
      const rawAppId = (rec.appId || '').trim().toUpperCase();
      const appId = rawAppId && !rawAppId.includes('-') ? `${rawAppId}-100` : rawAppId;
      const token = (rec.accessToken || '').trim();
      if (!token || (!appId && !token.includes(':'))) {
        return { ok: false, broker, code: 'AUTH_EXPIRED', reauthRequired: true, orders: [], message: 'FYERS session missing.' };
      }
      try {
        const authHeader = appId && !token.includes(':') ? `${appId}:${token}` : token;
        const resp = await fetch('https://api-t1.fyers.in/api/v3/orders', {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: authHeader,
          },
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
        });
        const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
        if (!resp.ok || json.s === 'error') {
          const authExp = isBrokerAuthExpired(resp.status, json);
          return {
            ok: false,
            broker,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            orders: [],
            message: String(json.message || `FYERS open orders sync failed (HTTP ${resp.status})`),
          };
        }
        const rows = Array.isArray(json.orderBook) ? json.orderBook : [];
        return {
          ok: true,
          broker,
          orders: rows.map((r: any) => ({
            brokerOrderId: String(r.id || ''),
            clientOrderId: r.orderTag ? String(r.orderTag) : undefined,
            symbol: String(r.symbol || ''),
            side: Number(r.side) === -1 ? 'SELL' : 'BUY',
            qty: Number.isFinite(Number(r.qty)) ? Number(r.qty) : undefined,
            price: Number.isFinite(Number(r.limitPrice)) && Number(r.limitPrice) > 0 ? Number(r.limitPrice) : undefined,
            status: String(r.status ?? ''),
          })),
          message: `Synced ${rows.length} FYERS order book record(s).`,
        };
      } catch (err) {
        return {
          ok: false,
          broker,
          orders: [],
          message: `FYERS open orders sync error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    if (broker === 'EXNESS' && rec.executionBaseUrl) {
      const bridgeCheck = validateExecutionBridgeUrl(rec.executionBaseUrl);
      if (!bridgeCheck.ok) {
        return {
          ok: false,
          broker,
          code: 'VALIDATION_ERROR',
          orders: [],
          message: bridgeCheck.error,
        };
      }
      try {
        const base = bridgeCheck.normalizedBase;
        const resp = await fetch(`${base}/orders`, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            ...(rec.apiKey ? { Authorization: `Bearer ${rec.apiKey}` } : {}),
          },
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
        });
        const json = (await resp.json().catch(() => ({}))) as any;
        if (!resp.ok) {
          const authExp = isBrokerAuthExpired(resp.status, (json && typeof json === 'object' ? json : {}) as Record<string, any>);
          return {
            ok: false,
            broker,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            orders: [],
            message: `Exness open orders sync failed (HTTP ${resp.status})`,
          };
        }
        const rows = Array.isArray(json?.orders) ? json.orders : Array.isArray(json) ? json : [];
        return {
          ok: true,
          broker,
          orders: rows.map((r: any) => ({
            brokerOrderId: String(r.id || r.orderId || ''),
            clientOrderId: r.client_order_id ? String(r.client_order_id) : undefined,
            symbol: String(r.symbol || ''),
            status: String(r.status || 'OPEN'),
          })),
          message: `Synced ${rows.length} Exness order(s).`,
        };
      } catch (err) {
        return {
          ok: false,
          broker,
          orders: [],
          message: `Exness open orders sync error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    return { ok: false, broker, orders: [], message: `${broker} credentials not configured.` };
  }

  async cancelOrder(
    broker: TradingBrokerId,
    brokerOrderId: string,
  ): Promise<{
    ok: boolean;
    code?: BrokerOrderErrorCode;
    ambiguous?: boolean;
    reauthRequired?: boolean;
    message: string;
  }> {
    const cleanOrderId = String(brokerOrderId || '').trim();
    if (!cleanOrderId) {
      return { ok: false, code: 'VALIDATION_ERROR', message: 'Broker order ID is required to cancel.' };
    }
    const cancelKey = `${broker}::${cleanOrderId}`;
    if (this.inFlightCancels.has(cancelKey)) {
      return { ok: false, code: 'ORDER_IN_FLIGHT', message: 'Cancellation already in flight — please wait.' };
    }
    const rec = this.vault.getRecord(broker);
    const lockErr = this.vault.getVaultLockError();
    if (lockErr) {
      return { ok: false, code: 'VALIDATION_ERROR', message: lockErr };
    }
    this.inFlightCancels.add(cancelKey);
    try {
    if (broker === 'COINDCX' && rec.apiKey && rec.apiSecret) {
      try {
        const bodyStr = JSON.stringify({ id: cleanOrderId, timestamp: Date.now() });
        const signature = crypto.createHmac('sha256', rec.apiSecret).update(bodyStr).digest('hex');
        const resp = await fetch('https://api.coindcx.com/exchange/v1/orders/cancel', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-AUTH-APIKEY': rec.apiKey,
            'X-AUTH-SIGNATURE': signature,
          },
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
          body: bodyStr,
        });
        if (!resp.ok) {
          const authExp = resp.status === 401 || resp.status === 403;
          if (authExp) this.tryRecordError('COINDCX', `CoinDCX session expired (HTTP ${resp.status}).`);
          return {
            ok: false,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            message: authExp
              ? `CoinDCX session expired (HTTP ${resp.status}) — please re-authenticate.`
              : `CoinDCX cancel failed (HTTP ${resp.status})`,
          };
        }
        return { ok: true, message: `CoinDCX order ${cleanOrderId} cancelled.` };
      } catch (err) {
        const timedOut = isTimeoutOrDisconnectError(err);
        return {
          ok: false,
          code: timedOut ? 'AMBIGUOUS_TIMEOUT' : 'BROKER_REJECTED',
          ambiguous: timedOut,
          message: timedOut
            ? 'Broker response timed out — verifying order book before retrying'
            : `CoinDCX cancel error: ${err instanceof Error ? err.message : String(err)}`,
        };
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
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
          body: JSON.stringify({ id: cleanOrderId }),
        });
        const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (!resp.ok || json.s === 'error') {
          const authExp = isBrokerAuthExpired(resp.status, json as Record<string, any>);
          const msg = String(json.message || `FYERS cancel failed (HTTP ${resp.status})`);
          if (authExp) this.tryRecordError('FYERS', msg);
          return {
            ok: false,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            message: msg,
          };
        }
        return { ok: true, message: `FYERS order ${cleanOrderId} cancelled.` };
      } catch (err) {
        const timedOut = isTimeoutOrDisconnectError(err);
        return {
          ok: false,
          code: timedOut ? 'AMBIGUOUS_TIMEOUT' : 'BROKER_REJECTED',
          ambiguous: timedOut,
          message: timedOut
            ? 'Broker response timed out — verifying order book before retrying'
            : `FYERS cancel error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    if (broker === 'EXNESS' && rec.executionBaseUrl) {
      const bridgeCheck = validateExecutionBridgeUrl(rec.executionBaseUrl);
      if (!bridgeCheck.ok) {
        return { ok: false, code: 'VALIDATION_ERROR', message: bridgeCheck.error };
      }
      const base = bridgeCheck.normalizedBase;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(rec.apiKey ? { Authorization: `Bearer ${rec.apiKey}` } : {}),
      };
      try {
        const resp = await fetch(`${base}/orders/${encodeURIComponent(cleanOrderId)}`, {
          method: 'DELETE',
          headers,
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
        });
        if (!resp.ok) {
          const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
          const authExp = isBrokerAuthExpired(resp.status, json as Record<string, any>);
          return {
            ok: false,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            message: String(json.message || json.error || `Exness bridge cancel failed (HTTP ${resp.status})`),
          };
        }
        return { ok: true, message: `Exness order ${cleanOrderId} cancelled on bridge.` };
      } catch (err) {
        const timedOut = isTimeoutOrDisconnectError(err);
        return {
          ok: false,
          code: timedOut ? 'AMBIGUOUS_TIMEOUT' : 'BROKER_REJECTED',
          ambiguous: timedOut,
          message: timedOut
            ? 'Broker response timed out — verifying order book before retrying'
            : `Exness bridge cancel error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    return { ok: false, code: 'AUTH_EXPIRED', reauthRequired: true, message: `${broker} credentials not configured; cannot cancel order remotely.` };
    } finally {
      this.inFlightCancels.delete(cancelKey);
    }
  }

  /**
   * Fetches live open broker positions directly from FYERS, CoinDCX Futures, or Exness/MT5 Bridge.
   */
  async fetchPositions(broker: TradingBrokerId): Promise<BrokerPositionsResult> {
    const lockErr = this.vault.getVaultLockError();
    if (lockErr) {
      return { ok: false, broker, code: 'VALIDATION_ERROR', positions: [], message: lockErr };
    }
    const rec = this.vault.getRecord(broker);

    if (broker === 'FYERS' && rec.accessToken) {
      const rawAppId = (rec.appId || '').trim().toUpperCase();
      const appId = rawAppId && !rawAppId.includes('-') ? `${rawAppId}-100` : rawAppId;
      const makeAuth = (tok: string) => (appId && !tok.includes(':') ? `${appId}:${tok}` : tok);
      try {
        const call = async (hdr: string) => {
          const resp = await fetch('https://api-t1.fyers.in/api/v3/positions', {
            method: 'GET',
            headers: { Authorization: hdr, Accept: 'application/json' },
            signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
          });
          const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
          return { resp, json };
        };
        let { resp, json } = await call(makeAuth(rec.accessToken));
        if ((!resp.ok || json.s === 'error') && isBrokerAuthExpired(resp.status, json) && rec.refreshToken && rec.pin) {
          const refreshed = await this.refreshSession('FYERS');
          if (refreshed.ok) {
            const nextTok = (this.vault.getRecord('FYERS').accessToken || '').trim();
            ({ resp, json } = await call(makeAuth(nextTok)));
          }
        }
        if (!resp.ok || json.s === 'error') {
          const authExp = isBrokerAuthExpired(resp.status, json);
          if (authExp) this.tryRecordError('FYERS', String(json.message || `FYERS session expired (HTTP ${resp.status}).`));
          return {
            ok: false,
            broker,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            positions: [],
            message: String(json.message || `FYERS positions sync failed (HTTP ${resp.status})`),
          };
        }
        const netRows = Array.isArray(json.netPositions) ? json.netPositions : [];
        const positions: BrokerPositionItem[] = netRows
          .filter((r: any) => Number(r.netQty ?? r.qty ?? 0) !== 0)
          .map((r: any, idx: number) => {
            const netQty = Number(r.netQty ?? r.qty ?? 0);
            return {
              positionId: String(r.id || `${r.symbol || 'FYERS'}-${idx}`),
              broker: 'FYERS',
              symbol: String(r.symbol || ''),
              side: netQty >= 0 ? 'BUY' : 'SELL',
              qty: Math.abs(netQty),
              avgPrice: Number(r.netAvg ?? r.avgPrice ?? r.buyAvg ?? r.sellAvg ?? 0),
              ltp: Number.isFinite(Number(r.ltp)) ? Number(r.ltp) : undefined,
              unrealizedPnl: Number.isFinite(Number(r.unrealized_profit ?? r.pl))
                ? Number(r.unrealized_profit ?? r.pl)
                : undefined,
              realizedPnl: Number.isFinite(Number(r.realized_profit)) ? Number(r.realized_profit) : undefined,
              currency: 'INR',
              productType: r.productType ? String(r.productType) : 'INTRADAY',
            };
          });
        return {
          ok: true,
          broker,
          positions,
          message: `Synced ${positions.length} active FYERS position(s).`,
        };
      } catch (err) {
        return {
          ok: false,
          broker,
          positions: [],
          message: `FYERS positions sync error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    if (broker === 'COINDCX' && rec.apiKey && rec.apiSecret) {
      try {
        const bodyStr = JSON.stringify({
          timestamp: Date.now(),
          page: '1',
          size: '50',
          margin_currency_short_name: ['INR', 'USDT'],
        });
        const signature = crypto.createHmac('sha256', rec.apiSecret).update(bodyStr).digest('hex');
        const resp = await fetch('https://api.coindcx.com/exchange/v1/derivatives/futures/positions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-AUTH-APIKEY': rec.apiKey,
            'X-AUTH-SIGNATURE': signature,
          },
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
          body: bodyStr,
        });
        const json = (await resp.json().catch(() => ([]))) as any;
        if (!resp.ok) {
          const authExp = resp.status === 401 || resp.status === 403;
          if (authExp) this.tryRecordError('COINDCX', `CoinDCX session expired (HTTP ${resp.status}).`);
          return {
            ok: false,
            broker,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            positions: [],
            message: `CoinDCX positions sync failed (HTTP ${resp.status})`,
          };
        }
        const rows = Array.isArray(json) ? json : Array.isArray(json?.positions) ? json.positions : [];
        const positions: BrokerPositionItem[] = rows
          .filter((r: any) => Number(r.active_pos ?? 0) !== 0)
          .map((r: any, idx: number) => {
            const activePos = Number(r.active_pos ?? 0);
            const avgPrice = Number(r.avg_price ?? 0);
            const markPrice = Number.isFinite(Number(r.mark_price)) ? Number(r.mark_price) : undefined;
            const marginCurr: 'INR' | 'USDT' =
              String(r.margin_currency_short_name || '').toUpperCase() === 'INR' ? 'INR' : 'USDT';
            return {
              positionId: String(r.id || `coindcx-pos-${idx}`),
              broker: 'COINDCX',
              symbol: String(r.pair || r.symbol || ''),
              side: activePos >= 0 ? 'BUY' : 'SELL',
              qty: Math.abs(activePos),
              avgPrice,
              ltp: markPrice,
              unrealizedPnl: Number.isFinite(Number(r.unrealized_pnl))
                ? Number(r.unrealized_pnl)
                : markPrice !== undefined && avgPrice > 0
                  ? (markPrice - avgPrice) * activePos
                  : undefined,
              currency: marginCurr,
              marketType: 'FUTURES',
              leverage: Number.isFinite(Number(r.leverage)) ? Number(r.leverage) : undefined,
              marginCurrency: marginCurr,
            };
          });
        return {
          ok: true,
          broker,
          positions,
          message: `Synced ${positions.length} active CoinDCX Futures position(s).`,
        };
      } catch (err) {
        return {
          ok: false,
          broker,
          positions: [],
          message: `CoinDCX positions sync error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    if (broker === 'EXNESS' && rec.executionBaseUrl) {
      const bridgeCheck = validateExecutionBridgeUrl(rec.executionBaseUrl);
      if (!bridgeCheck.ok) {
        return { ok: false, broker, code: 'VALIDATION_ERROR', positions: [], message: bridgeCheck.error };
      }
      try {
        const resp = await fetch(`${bridgeCheck.normalizedBase}/positions`, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            ...(rec.apiKey ? { Authorization: `Bearer ${rec.apiKey}` } : {}),
          },
          signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
        });
        const json = (await resp.json().catch(() => ({}))) as any;
        if (!resp.ok) {
          const authExp = isBrokerAuthExpired(resp.status, (json && typeof json === 'object' ? json : {}) as Record<string, any>);
          return {
            ok: false,
            broker,
            code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
            reauthRequired: authExp,
            positions: [],
            message: `Exness/MT5 positions sync failed (HTTP ${resp.status})`,
          };
        }
        const rows = Array.isArray(json?.positions) ? json.positions : Array.isArray(json) ? json : [];
        const positions: BrokerPositionItem[] = rows
          .filter((r: any) => Number(r.qty ?? r.volume ?? 0) !== 0)
          .map((r: any, idx: number) => ({
            positionId: String(r.id || r.ticket || `mt5-pos-${idx}`),
            broker: 'EXNESS',
            symbol: String(r.symbol || ''),
            side: String(r.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
            qty: Math.abs(Number(r.qty ?? r.volume ?? 0)),
            avgPrice: Number(r.avgPrice ?? r.openPrice ?? r.price ?? 0),
            ltp: Number.isFinite(Number(r.ltp ?? r.currentPrice)) ? Number(r.ltp ?? r.currentPrice) : undefined,
            unrealizedPnl: Number.isFinite(Number(r.unrealizedPnl ?? r.profit))
              ? Number(r.unrealizedPnl ?? r.profit)
              : undefined,
            currency: String(r.currency || 'USD').toUpperCase(),
          }));
        return {
          ok: true,
          broker,
          positions,
          message: `Synced ${positions.length} active MT5 / Exness position(s).`,
        };
      } catch (err) {
        return {
          ok: false,
          broker,
          positions: [],
          message: `Exness/MT5 positions sync error: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    return { ok: false, broker, positions: [], message: `${broker} credentials not configured.` };
  }

  /**
   * Modifies price, quantity, stopLoss, or takeProfit on an existing open live broker order.
   */
  async modifyOrder(req: BrokerModifyOrderRequest): Promise<BrokerModifyOrderResult> {
    const cleanOrderId = String(req.brokerOrderId || '').trim();
    if (!cleanOrderId) {
      return { ok: false, broker: req.broker, code: 'VALIDATION_ERROR', message: 'Broker order ID is required to modify.' };
    }
    if (req.qty !== undefined && (!Number.isFinite(req.qty) || req.qty <= 0)) {
      return { ok: false, broker: req.broker, code: 'VALIDATION_ERROR', message: 'Modified qty must be > 0.' };
    }
    if (req.price !== undefined && (!Number.isFinite(req.price) || req.price <= 0)) {
      return { ok: false, broker: req.broker, code: 'VALIDATION_ERROR', message: 'Modified price must be > 0.' };
    }
    if (req.stopLoss !== undefined && req.stopLoss !== null && (!Number.isFinite(req.stopLoss) || req.stopLoss <= 0)) {
      return { ok: false, broker: req.broker, code: 'VALIDATION_ERROR', message: 'Modified stopLoss must be > 0.' };
    }
    if (req.takeProfit !== undefined && req.takeProfit !== null && (!Number.isFinite(req.takeProfit) || req.takeProfit <= 0)) {
      return { ok: false, broker: req.broker, code: 'VALIDATION_ERROR', message: 'Modified takeProfit must be > 0.' };
    }

    const modKey = `${req.broker}::${cleanOrderId}`;
    if (this.inFlightModifies.has(modKey)) {
      return { ok: false, broker: req.broker, code: 'ORDER_IN_FLIGHT', message: 'Order modification already in flight.' };
    }
    const lockErr = this.vault.getVaultLockError();
    if (lockErr) {
      return { ok: false, broker: req.broker, code: 'VALIDATION_ERROR', message: lockErr };
    }
    const rec = this.vault.getRecord(req.broker);
    this.inFlightModifies.add(modKey);

    try {
      if (req.broker === 'FYERS' && rec.accessToken) {
        const rawAppId = (rec.appId || '').trim().toUpperCase();
        const appId = rawAppId && !rawAppId.includes('-') ? `${rawAppId}-100` : rawAppId;
        const makeAuth = (tok: string) => (appId && !tok.includes(':') ? `${appId}:${tok}` : tok);
        const bodyObj: Record<string, unknown> = {
          id: cleanOrderId,
          ...(req.qty !== undefined ? { qty: Math.round(req.qty) } : {}),
          ...(req.price !== undefined ? { limitPrice: req.price } : {}),
          ...(req.stopPrice !== undefined ? { stopPrice: req.stopPrice } : {}),
          ...(req.orderType
            ? { type: req.orderType === 'MARKET' ? 2 : req.orderType === 'LIMIT' ? 1 : 3 }
            : {}),
        };
        try {
          const call = async (hdr: string) => {
            const resp = await fetch('https://api-t1.fyers.in/api/v3/orders/sync', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json', Authorization: hdr },
              signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
              body: JSON.stringify(bodyObj),
            });
            const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
            return { resp, json };
          };
          let { resp, json } = await call(makeAuth(rec.accessToken));
          if ((!resp.ok || json.s === 'error') && isBrokerAuthExpired(resp.status, json) && rec.refreshToken && rec.pin) {
            const refreshed = await this.refreshSession('FYERS');
            if (refreshed.ok) {
              const nextTok = (this.vault.getRecord('FYERS').accessToken || '').trim();
              ({ resp, json } = await call(makeAuth(nextTok)));
            }
          }
          if (!resp.ok || json.s === 'error') {
            const authExp = isBrokerAuthExpired(resp.status, json);
            if (authExp) this.tryRecordError('FYERS', String(json.message || `FYERS session expired (HTTP ${resp.status}).`));
            return {
              ok: false,
              broker: 'FYERS',
              brokerOrderId: cleanOrderId,
              code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
              reauthRequired: authExp,
              message: String(json.message || `FYERS modify failed (HTTP ${resp.status})`),
            };
          }
          return {
            ok: true,
            broker: 'FYERS',
            brokerOrderId: cleanOrderId,
            message: `FYERS order ${cleanOrderId} modified.`,
          };
        } catch (err) {
          const timedOut = isTimeoutOrDisconnectError(err);
          return {
            ok: false,
            broker: 'FYERS',
            brokerOrderId: cleanOrderId,
            code: timedOut ? 'AMBIGUOUS_TIMEOUT' : 'BROKER_REJECTED',
            ambiguous: timedOut,
            message: timedOut
              ? 'Broker response timed out — verifying order book before retrying'
              : `FYERS modify error: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      if (req.broker === 'COINDCX' && rec.apiKey && rec.apiSecret) {
        const isFutures = req.marketType === 'FUTURES';
        const endpoint = isFutures
          ? 'https://api.coindcx.com/exchange/v1/derivatives/futures/orders/edit'
          : 'https://api.coindcx.com/exchange/v1/orders/edit';
        const bodyObj: Record<string, unknown> = isFutures
          ? {
              timestamp: Date.now(),
              id: cleanOrderId,
              ...(req.qty !== undefined ? { total_quantity: req.qty } : {}),
              ...(req.price !== undefined ? { price: req.price } : {}),
              ...(req.stopLoss !== undefined && req.stopLoss !== null ? { stop_loss_price: req.stopLoss } : {}),
              ...(req.takeProfit !== undefined && req.takeProfit !== null ? { take_profit_price: req.takeProfit } : {}),
            }
          : {
              id: cleanOrderId,
              ...(req.price !== undefined ? { price_per_unit: req.price } : {}),
              timestamp: Date.now(),
            };
        const bodyStr = JSON.stringify(bodyObj);
        const signature = crypto.createHmac('sha256', rec.apiSecret).update(bodyStr).digest('hex');
        try {
          const resp = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-AUTH-APIKEY': rec.apiKey,
              'X-AUTH-SIGNATURE': signature,
            },
            signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
            body: bodyStr,
          });
          const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
          if (!resp.ok) {
            const authExp = resp.status === 401 || resp.status === 403;
            if (authExp) this.tryRecordError('COINDCX', `CoinDCX session expired (HTTP ${resp.status}).`);
            return {
              ok: false,
              broker: 'COINDCX',
              brokerOrderId: cleanOrderId,
              code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
              reauthRequired: authExp,
              message: String(json.message || `CoinDCX modify failed (HTTP ${resp.status})`),
            };
          }
          return {
            ok: true,
            broker: 'COINDCX',
            brokerOrderId: cleanOrderId,
            message: `CoinDCX ${isFutures ? 'Futures ' : ''}order ${cleanOrderId} modified.`,
          };
        } catch (err) {
          const timedOut = isTimeoutOrDisconnectError(err);
          return {
            ok: false,
            broker: 'COINDCX',
            brokerOrderId: cleanOrderId,
            code: timedOut ? 'AMBIGUOUS_TIMEOUT' : 'BROKER_REJECTED',
            ambiguous: timedOut,
            message: timedOut
              ? 'Broker response timed out — verifying order book before retrying'
              : `CoinDCX modify error: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      if (req.broker === 'EXNESS' && rec.executionBaseUrl) {
        const bridgeCheck = validateExecutionBridgeUrl(rec.executionBaseUrl);
        if (!bridgeCheck.ok) {
          return { ok: false, broker: 'EXNESS', code: 'VALIDATION_ERROR', message: bridgeCheck.error };
        }
        try {
          const resp = await fetch(`${bridgeCheck.normalizedBase}/orders/${encodeURIComponent(cleanOrderId)}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              ...(rec.apiKey ? { Authorization: `Bearer ${rec.apiKey}` } : {}),
            },
            signal: AbortSignal.timeout(BROKER_HTTP_TIMEOUT_MS),
            body: JSON.stringify({
              ...(req.qty !== undefined ? { qty: req.qty } : {}),
              ...(req.price !== undefined ? { price: req.price } : {}),
              ...(req.stopLoss !== undefined ? { stopLoss: req.stopLoss } : {}),
              ...(req.takeProfit !== undefined ? { takeProfit: req.takeProfit } : {}),
            }),
          });
          const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
          if (!resp.ok) {
            const authExp = isBrokerAuthExpired(resp.status, json);
            return {
              ok: false,
              broker: 'EXNESS',
              brokerOrderId: cleanOrderId,
              code: authExp ? 'AUTH_EXPIRED' : 'BROKER_REJECTED',
              reauthRequired: authExp,
              message: String(json.message || json.error || `Exness/MT5 bridge modify failed (HTTP ${resp.status})`),
            };
          }
          return {
            ok: true,
            broker: 'EXNESS',
            brokerOrderId: cleanOrderId,
            message: `Exness/MT5 order ${cleanOrderId} modified on bridge.`,
          };
        } catch (err) {
          const timedOut = isTimeoutOrDisconnectError(err);
          return {
            ok: false,
            broker: 'EXNESS',
            brokerOrderId: cleanOrderId,
            code: timedOut ? 'AMBIGUOUS_TIMEOUT' : 'BROKER_REJECTED',
            ambiguous: timedOut,
            message: timedOut
              ? 'Broker response timed out — verifying order book before retrying'
              : `Exness/MT5 modify error: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      return {
        ok: false,
        broker: req.broker,
        code: 'AUTH_EXPIRED',
        reauthRequired: true,
        message: `${req.broker} credentials not configured; cannot modify order remotely.`,
      };
    } finally {
      this.inFlightModifies.delete(modKey);
    }
  }
}

let sharedBrokerManager: TradingBrokerExecutionManager | null = null;

export function getTradingBrokerManager(): TradingBrokerExecutionManager {
  if (!sharedBrokerManager) {
    sharedBrokerManager = new TradingBrokerExecutionManager();
  }
  return sharedBrokerManager;
}

