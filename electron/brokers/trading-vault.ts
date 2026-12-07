import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';

export type TradingBrokerId = 'FYERS' | 'EXNESS' | 'COINDCX';

export interface TradingBrokerSecretRecord {
  broker: TradingBrokerId;
  accountId: string;
  displayName: string;
  authMode: 'oauth' | 'api' | 'partner_oauth';
  /** FYERS / OAuth App ID (separate from chart data feed) */
  appId?: string;
  /** FYERS / OAuth App Secret (separate from chart data feed) */
  appSecret?: string;
  /** Custom OAuth redirect URI or Partner OAuth start URL */
  redirectUri?: string;
  partnerLoginUrl?: string;
  /** Live OAuth session access token */
  accessToken?: string;
  /** CoinDCX / Exness Trading API Key (separate from chart data feed) */
  apiKey?: string;
  /** CoinDCX / Exness Trading API Secret (separate from chart data feed) */
  apiSecret?: string;
  /** Exness MT5 / Trading server & execution REST bridge URL */
  server?: string;
  executionBaseUrl?: string;
  /** Last verified balance summary */
  balanceSummary?: string;
  connectedAt?: string | null;
  expiresAt?: string | null;
  lastError?: string | null;
  updatedAt: string;
}

export interface TradingBrokerSafeSummary {
  broker: TradingBrokerId;
  connected: boolean;
  accountId: string;
  displayName: string;
  authMode: 'oauth' | 'api' | 'partner_oauth';
  hasSessionToken: boolean;
  hasAppCredentials: boolean;
  hasApiCredentials: boolean;
  appIdMasked: string;
  apiKeyMasked: string;
  redirectUri: string;
  partnerLoginUrl: string;
  server: string;
  executionBaseUrl: string;
  balanceSummary: string;
  connectedAt: string | null;
  expiresAt: string | null;
  lastError: string | null;
  isolatedFromChartFeed: true;
}

interface EncryptedVaultFile {
  version: 1;
  encrypted: boolean;
  payload: string;
  updatedAt: string;
}

const DEFAULT_RECORDS: Record<TradingBrokerId, TradingBrokerSecretRecord> = {
  FYERS: {
    broker: 'FYERS',
    accountId: '',
    displayName: 'FYERS Trading Account',
    authMode: 'oauth',
    redirectUri: 'http://127.0.0.1:41937/callback/fyers',
    partnerLoginUrl: '',
    updatedAt: new Date(0).toISOString(),
  },
  COINDCX: {
    broker: 'COINDCX',
    accountId: '',
    displayName: 'CoinDCX Trading Account',
    authMode: 'api',
    redirectUri: 'http://127.0.0.1:41937/callback/coindcx',
    partnerLoginUrl: '',
    updatedAt: new Date(0).toISOString(),
  },
  EXNESS: {
    broker: 'EXNESS',
    accountId: '',
    displayName: 'Exness Trading Account',
    authMode: 'api',
    server: '',
    executionBaseUrl: '',
    redirectUri: 'http://127.0.0.1:41937/callback/exness',
    partnerLoginUrl: '',
    updatedAt: new Date(0).toISOString(),
  },
};

function maskSecret(val?: string): string {
  const s = (val || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '***';
  return `${s.slice(0, 3)}•••${s.slice(-3)}`;
}

/**
 * Isolated encrypted credential vault strictly for Live Trading Execution accounts
 * (FYERS, CoinDCX, Exness). Stored in its own dedicated file (`trading-execution-vault.json`)
 * completely separate from chart market-data feed configs.
 */
export class TradingBrokerVault {
  private readonly vaultPath: string;
  private cache: Record<TradingBrokerId, TradingBrokerSecretRecord> | null = null;

  constructor(customDir?: string) {
    const baseDir = customDir || (typeof app?.getPath === 'function' ? app.getPath('userData') : process.cwd());
    this.vaultPath = path.join(baseDir, 'trading-execution-vault.json');
  }

  private canUseDpapi(): boolean {
    try {
      return typeof safeStorage?.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  private loadAll(): Record<TradingBrokerId, TradingBrokerSecretRecord> {
    if (this.cache) return this.cache;

    const hydrated: Record<TradingBrokerId, TradingBrokerSecretRecord> = {
      FYERS: { ...DEFAULT_RECORDS.FYERS },
      COINDCX: { ...DEFAULT_RECORDS.COINDCX },
      EXNESS: { ...DEFAULT_RECORDS.EXNESS },
    };

    try {
      if (fs.existsSync(this.vaultPath)) {
        const rawText = fs.readFileSync(this.vaultPath, 'utf-8');
        const envelope = JSON.parse(rawText) as EncryptedVaultFile;
        if (envelope && typeof envelope.payload === 'string') {
          let jsonStr: string;
          if (envelope.encrypted && this.canUseDpapi()) {
            jsonStr = safeStorage.decryptString(Buffer.from(envelope.payload, 'base64'));
          } else {
            jsonStr = Buffer.from(envelope.payload, 'base64').toString('utf-8');
          }
          const parsed = JSON.parse(jsonStr) as Partial<Record<TradingBrokerId, TradingBrokerSecretRecord>>;
          for (const broker of ['FYERS', 'COINDCX', 'EXNESS'] as const) {
            if (parsed[broker]) {
              hydrated[broker] = {
                ...DEFAULT_RECORDS[broker],
                ...parsed[broker],
                broker,
              };
            }
          }
        }
      }
    } catch {
      // Corrupt or unreadable vault starts cleanly without crashing
    }

    this.cache = hydrated;
    return hydrated;
  }

  private persist(): void {
    if (!this.cache) return;
    const dir = path.dirname(this.vaultPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const plain = JSON.stringify(this.cache);
    const useDpapi = this.canUseDpapi();
    const payload = useDpapi
      ? safeStorage.encryptString(plain).toString('base64')
      : Buffer.from(plain, 'utf-8').toString('base64');

    const envelope: EncryptedVaultFile = {
      version: 1,
      encrypted: useDpapi,
      payload,
      updatedAt: new Date().toISOString(),
    };
    const tmpPath = `${this.vaultPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(envelope, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.vaultPath);
  }

  getRecord(broker: TradingBrokerId): TradingBrokerSecretRecord {
    return { ...this.loadAll()[broker] };
  }

  updateRecord(
    broker: TradingBrokerId,
    patch: Partial<TradingBrokerSecretRecord>,
  ): TradingBrokerSecretRecord {
    const all = this.loadAll();
    const current = all[broker];
    const next: TradingBrokerSecretRecord = {
      ...current,
      ...patch,
      broker,
      updatedAt: new Date().toISOString(),
    };
    // Preserve existing secrets if UI sent empty/masked placeholder
    if (patch.appSecret === '***' || patch.appSecret === '') {
      next.appSecret = current.appSecret;
    }
    if (patch.apiKey === '***') {
      next.apiKey = current.apiKey;
    }
    if (patch.apiSecret === '***' || patch.apiSecret === '') {
      next.apiSecret = current.apiSecret;
    }
    if (patch.accessToken === '***') {
      next.accessToken = current.accessToken;
    }
    all[broker] = next;
    this.persist();
    return { ...next };
  }

  clearSession(broker: TradingBrokerId): TradingBrokerSecretRecord {
    return this.updateRecord(broker, {
      accessToken: '',
      connectedAt: null,
      expiresAt: null,
      balanceSummary: '',
      lastError: null,
    });
  }

  clearAllBrokerCredentials(broker: TradingBrokerId): TradingBrokerSecretRecord {
    const all = this.loadAll();
    all[broker] = {
      ...DEFAULT_RECORDS[broker],
      updatedAt: new Date().toISOString(),
    };
    this.persist();
    return { ...all[broker] };
  }

  getSafeSummary(broker: TradingBrokerId): TradingBrokerSafeSummary {
    const rec = this.loadAll()[broker];
    const hasSessionToken = Boolean((rec.accessToken || '').trim());
    const hasAppCredentials = Boolean((rec.appId || '').trim() && (rec.appSecret || '').trim());
    const hasApiCredentials = Boolean((rec.apiKey || '').trim() && (rec.apiSecret || '').trim());
    const hasAuthFailure =
      typeof rec.lastError === 'string' &&
      rec.lastError.trim().length > 0 &&
      /(expired|invalid|unauthorized|401|403|failed|rejected)/i.test(rec.lastError);
    const connected =
      broker === 'FYERS'
        ? Boolean(hasSessionToken && !hasAuthFailure)
        : broker === 'COINDCX'
          ? Boolean((hasSessionToken || (hasApiCredentials && rec.connectedAt)) && !hasAuthFailure)
          : Boolean((hasSessionToken || ((rec.accountId || '').trim() && rec.connectedAt)) && !hasAuthFailure);

    return {
      broker,
      connected,
      accountId: rec.accountId || '',
      displayName: rec.displayName || DEFAULT_RECORDS[broker].displayName,
      authMode: rec.authMode || DEFAULT_RECORDS[broker].authMode,
      hasSessionToken,
      hasAppCredentials,
      hasApiCredentials,
      appIdMasked: maskSecret(rec.appId),
      apiKeyMasked: maskSecret(rec.apiKey),
      redirectUri: rec.redirectUri || DEFAULT_RECORDS[broker].redirectUri || '',
      partnerLoginUrl: rec.partnerLoginUrl || '',
      server: rec.server || '',
      executionBaseUrl: rec.executionBaseUrl || '',
      balanceSummary: rec.balanceSummary || '',
      connectedAt: rec.connectedAt || null,
      expiresAt: rec.expiresAt || null,
      lastError: rec.lastError || null,
      isolatedFromChartFeed: true,
    };
  }

  listSafeSummaries(): Record<TradingBrokerId, TradingBrokerSafeSummary> {
    return {
      FYERS: this.getSafeSummary('FYERS'),
      COINDCX: this.getSafeSummary('COINDCX'),
      EXNESS: this.getSafeSummary('EXNESS'),
    };
  }
}
