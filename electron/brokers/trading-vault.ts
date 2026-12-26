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
  /** FYERS 15-day OAuth refresh token & 4-digit PIN (DPAPI-encrypted) */
  refreshToken?: string;
  pin?: string;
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
  hasRefreshToken?: boolean;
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

export interface TradingBrokerVaultOptions {
  /**
   * Explicit opt-in for isolated unit tests running without OS DPAPI/safeStorage.
   * Never enabled automatically in production execution.
   */
  allowInsecurePlaintextInTests?: boolean;
}

/**
 * Isolated encrypted credential vault strictly for Live Trading Execution accounts
 * (FYERS, CoinDCX, Exness). Stored in its own dedicated file (`trading-execution-vault.json`)
 * completely separate from chart market-data feed configs.
 */
export class TradingBrokerVault {
  private readonly vaultPath: string;
  private readonly allowInsecurePlaintextInTests: boolean;
  private cache: Record<TradingBrokerId, TradingBrokerSecretRecord> | null = null;
  private vaultLockedError: string | null = null;

  constructor(customDir?: string, options?: TradingBrokerVaultOptions) {
    const baseDir = customDir || (typeof app?.getPath === 'function' ? app.getPath('userData') : process.cwd());
    this.vaultPath = path.join(baseDir, 'trading-execution-vault.json');
    this.allowInsecurePlaintextInTests = Boolean(options?.allowInsecurePlaintextInTests);
  }

  public getVaultLockError(): string | null {
    return this.vaultLockedError;
  }

  public isReadOnlyLocked(): boolean {
    return this.vaultLockedError !== null;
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
        let envelope: EncryptedVaultFile | null = null;
        try {
          envelope = JSON.parse(rawText) as EncryptedVaultFile;
        } catch {
          if (rawText.trim().length > 0) {
            this.vaultLockedError =
              'Existing trading vault file is unreadable or corrupt; writes are locked to prevent overwriting saved credentials.';
          }
        }
        if (envelope && typeof envelope.payload === 'string') {
          if (envelope.encrypted) {
            if (!this.canUseDpapi()) {
              this.vaultLockedError =
                'Encrypted trading vault is locked because OS secure encryption (DPAPI/safeStorage) is unavailable; refusing to downgrade or overwrite existing credentials.';
            } else {
              try {
                const jsonStr = safeStorage.decryptString(Buffer.from(envelope.payload, 'base64'));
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
              } catch {
                this.vaultLockedError =
                  'Failed to decrypt existing encrypted trading vault; writes are locked to protect existing credentials on disk.';
              }
            }
          } else {
            const jsonStr = Buffer.from(envelope.payload, 'base64').toString('utf-8');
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
      }
    } catch {
      if (fs.existsSync(this.vaultPath)) {
        this.vaultLockedError =
          'Unable to read existing trading vault; writes are locked to prevent overwriting saved credentials.';
      }
    }

    if (this.vaultLockedError) {
      for (const broker of ['FYERS', 'COINDCX', 'EXNESS'] as const) {
        hydrated[broker].lastError = this.vaultLockedError;
      }
    }

    this.cache = hydrated;
    return hydrated;
  }

  private persist(): void {
    if (!this.cache) return;
    if (this.vaultLockedError) {
      throw new Error(this.vaultLockedError);
    }
    const useDpapi = this.canUseDpapi();
    if (!useDpapi && !this.allowInsecurePlaintextInTests) {
      throw new Error(
        'OS credential encryption (Electron safeStorage/DPAPI) is unavailable; refusing to store live broker secrets in plaintext.',
      );
    }
    const dir = path.dirname(this.vaultPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const plain = JSON.stringify(this.cache);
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
    const preserveMaskedSecret = (
      incoming: string | undefined,
      previous: string | undefined,
    ): string | undefined => (incoming === undefined || incoming === '***' ? previous : incoming);

    const next: TradingBrokerSecretRecord = {
      ...current,
      ...patch,
      broker,
      appSecret: preserveMaskedSecret(patch.appSecret, current.appSecret),
      apiKey: preserveMaskedSecret(patch.apiKey, current.apiKey),
      apiSecret: preserveMaskedSecret(patch.apiSecret, current.apiSecret),
      accessToken: preserveMaskedSecret(patch.accessToken, current.accessToken),
      refreshToken: preserveMaskedSecret(patch.refreshToken, current.refreshToken),
      pin: preserveMaskedSecret(patch.pin, current.pin),
      updatedAt: new Date().toISOString(),
    };
    all[broker] = next;
    try {
      this.persist();
    } catch (err) {
      all[broker] = current;
      throw err;
    }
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
    const current = all[broker];
    all[broker] = {
      ...DEFAULT_RECORDS[broker],
      updatedAt: new Date().toISOString(),
    };
    try {
      this.persist();
    } catch (err) {
      all[broker] = current;
      throw err;
    }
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
      hasRefreshToken: Boolean((rec.refreshToken || '').trim()),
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
