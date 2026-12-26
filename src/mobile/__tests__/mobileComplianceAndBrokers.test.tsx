import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { handleWorkerRequest } from '../../../cloudflare/worker/src/index';
import { signJwt } from '../../../cloudflare/worker/src/auth';
import {
  INDIAN_BROKER_CATALOG,
  buildBrokerDirectLoginUrl,
  connectUserBroker,
  decryptBrokerCredentials,
  encryptBrokerCredentials,
} from '../../../cloudflare/worker/src/userBrokers';
import type { D1DatabaseLike, WorkerEnv } from '../../../cloudflare/worker/src/types';
import { MobileMenuScreen } from '../MobileScreens';

const TEST_PALETTE = {
  bg: '#0B0F19',
  surface: '#111827',
  surfaceAlt: '#1E293B',
  border: '#1F2937',
  borderStrong: '#334155',
  text: '#E2E8F0',
  textStrong: '#F8FAFC',
  muted: '#94A3B8',
  accent: '#2962FF',
  accentSoft: 'rgba(41,98,255,0.18)',
  accentText: '#60A5FA',
  green: '#10B981',
  red: '#F23645',
  inputBg: '#0F172A',
  legendBg: 'rgba(11,15,25,0.9)',
  canvasBg: '#0B0F19',
  gridColor: '#1E293B',
  crosshair: '#64748B',
};

function createRecordingMockDb() {
  const executedSqls: Array<{ query: string; binds: unknown[] }> = [];
  const brokerStore = new Map<string, Record<string, unknown>>();

  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt: ReturnType<D1DatabaseLike['prepare']> = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T>() {
          if (query.includes('SELECT broker_id FROM user_broker_connections') && query.includes('is_primary = 1')) {
            for (const row of brokerStore.values()) {
              if (row.user_id === bound[0] && row.is_primary === 1) {
                return { broker_id: row.broker_id } as T;
              }
            }
          }
          if (query.includes('SELECT broker_id FROM user_broker_connections') && query.includes('broker_id = ?')) {
            const hit = brokerStore.get(`${bound[0]}:${bound[1]}`);
            return hit ? ({ broker_id: hit.broker_id } as T) : null;
          }
          if (query.includes('SELECT broker_id, encrypted_payload') && query.includes('FROM user_broker_connections')) {
            const rows = Array.from(brokerStore.values())
              .filter((r) => r.user_id === bound[0] && r.status === 'connected')
              .sort((a, b) => Number(b.is_primary || 0) - Number(a.is_primary || 0) || Number(b.updated_at_ms || 0) - Number(a.updated_at_ms || 0));
            return (rows[0] as T | undefined) ?? null;
          }
          return null as T | null;
        },
        async all<T>() {
          if (query.includes('FROM user_broker_connections')) {
            const rows = Array.from(brokerStore.values()).filter((r) => r.user_id === bound[0]);
            return { results: rows as T[], success: true };
          }
          return { results: [] as T[], success: true };
        },
        async run() {
          executedSqls.push({ query, binds: bound });
          if (query.includes('INSERT INTO user_broker_connections')) {
            const [userId, brokerId, verified, isPrimary, connectMode, clientLabel, encPayload, connectedAt, updatedAt] =
              bound;
            brokerStore.set(`${userId}:${brokerId}`, {
              user_id: userId,
              broker_id: brokerId,
              status: 'connected',
              verified,
              is_primary: isPrimary,
              connect_mode: connectMode,
              client_label: clientLabel,
              encrypted_payload: encPayload,
              connected_at_ms: connectedAt,
              updated_at_ms: updatedAt,
            });
          }
          if (query.includes('UPDATE user_broker_connections SET is_primary = 0 WHERE user_id = ?')) {
            for (const row of brokerStore.values()) {
              if (row.user_id === bound[0]) row.is_primary = 0;
            }
          }
          if (query.includes('UPDATE user_broker_connections SET is_primary = 1')) {
            const hit = brokerStore.get(`${bound[1]}:${bound[2]}`);
            if (hit) {
              hit.is_primary = 1;
              hit.updated_at_ms = bound[0];
            }
          }
          if (query.includes('DELETE FROM user_broker_connections WHERE user_id = ? AND broker_id = ?')) {
            brokerStore.delete(`${bound[0]}:${bound[1]}`);
          }
          return { success: true };
        },
      };
      return stmt;
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      for (const s of stmts) {
        await s.run();
      }
      return [];
    },
  };

  return { db, executedSqls, brokerStore };
}

describe('Play Store Compliance (A2/A3) & Public 8-Broker BYO Connect (A4)', () => {
  it('serves hosted /privacy, /terms (with SEBI disclaimer), and /account-delete HTML pages on Cloudflare Worker', async () => {
    const { db } = createRecordingMockDb();
    const env: WorkerEnv = { DB: db, JWT_SECRET: 'test-secret-key' };

    const privRes = await handleWorkerRequest(new Request('https://sync.insiderview.test/privacy'), env);
    expect(privRes.status).toBe(200);
    const privHtml = await privRes.text();
    expect(privHtml).toContain('Privacy Policy');
    expect(privHtml).toContain('AES-256-GCM');
    expect(privHtml).toContain('/account-delete');

    const termsRes = await handleWorkerRequest(new Request('https://sync.insiderview.test/terms'), env);
    expect(termsRes.status).toBe(200);
    const termsHtml = await termsRes.text();
    expect(termsHtml).toContain('SEBI-registered');
    expect(termsHtml).toContain('100% simulated Paper Trading');

    const delPageRes = await handleWorkerRequest(new Request('https://sync.insiderview.test/account-delete'), env);
    expect(delPageRes.status).toBe(200);
    const delHtml = await delPageRes.text();
    expect(delHtml).toContain('/api/auth/account/delete-by-credentials');
  });

  it('permanently erases all user tables via authenticated DELETE /api/auth/account', async () => {
    const { db, executedSqls } = createRecordingMockDb();
    const secret = 'test-secret-key-2026-secure-jwt';
    const env: WorkerEnv = { DB: db, JWT_SECRET: secret, JWT_ISSUER: 'insiderview-cloud' };
    const jwt = await signJwt(
      { sub: 'usr_del_1', email: 'trader@test.dev', name: 'Trader', iss: 'insiderview-cloud' },
      secret,
    );

    // Missing DELETE confirmation must fail with 400
    const badRes = await handleWorkerRequest(
      new Request('https://sync.insiderview.test/api/auth/account', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmText: 'NOPE' }),
      }),
      env,
    );
    expect(badRes.status).toBe(400);

    // Valid DELETE confirmation permanently wipes user + sync + push + broker connections
    const okRes = await handleWorkerRequest(
      new Request('https://sync.insiderview.test/api/auth/account', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmText: 'DELETE' }),
      }),
      env,
    );
    expect(okRes.status).toBe(200);
    const json = (await okRes.json()) as { ok: boolean; deleted: boolean; clearedScopes: string[] };
    expect(json.ok).toBe(true);
    expect(json.deleted).toBe(true);
    expect(json.clearedScopes).toEqual(
      expect.arrayContaining(['sync_entities', 'push_device_tokens', 'user_broker_connections', 'users']),
    );
    expect(executedSqls.some((s) => s.query.includes('DELETE FROM users WHERE id = ?'))).toBe(true);
  });

  it('exposes all 8 Indian brokers, isolates per-user AES-256-GCM vault keys, and verifies Dhan, Zerodha & Samco logins', async () => {
    expect(INDIAN_BROKER_CATALOG.map((b) => b.id)).toEqual([
      'dhan',
      'upstox',
      'fyers',
      'zerodha',
      'groww',
      'samco',
      'fivepaisa',
      'sahi',
      'angelone',
      'motilal',
    ]);

    const { db, brokerStore } = createRecordingMockDb();
    const env: WorkerEnv = { DB: db, JWT_SECRET: 'vault-test-secret' };

    // Per-user AES-256-GCM encryption isolation
    const enc = await encryptBrokerCredentials(env, 'user_A', { accessToken: 'secret_tok_123' });
    expect(enc).not.toContain('secret_tok_123');
    const decA = await decryptBrokerCredentials(env, 'user_A', enc);
    const decB = await decryptBrokerCredentials(env, 'user_B', enc);
    expect(decA?.accessToken).toBe('secret_tok_123');
    expect(decB).toBeNull();

    // Direct OAuth URLs for Zerodha, Upstox, FYERS, 5paisa
    expect(
      buildBrokerDirectLoginUrl('zerodha', { apiKey: 'kite_key_1' }, 'https://edge.test').loginUrl,
    ).toContain('kite.zerodha.com/connect/login');
    expect(
      buildBrokerDirectLoginUrl('upstox', { apiKey: 'upx_key_1' }, 'https://edge.test').loginUrl,
    ).toContain('api.upstox.com/v2/login/authorization/dialog');
    expect(
      buildBrokerDirectLoginUrl('fyers', { appId: 'FY12345-100' }, 'https://edge.test').loginUrl,
    ).toContain('api-t1.fyers.in/api/v3/generate-authcode');
    expect(
      buildBrokerDirectLoginUrl('fivepaisa', { apiKey: '5p_vendor' }, 'https://edge.test').loginUrl,
    ).toContain('dev-openapi.5paisa.com');

    // Live connect mock for Dhan, Zerodha OAuth, and Samco Direct Login (never stores Samco plaintext password!)
    const mockFetch = vi.fn(async (input: string) => {
      if (input.includes('api.dhan.co/v2/profile')) {
        return new Response(JSON.stringify({ dhanClientId: '1100998877' }), { status: 200 });
      }
      if (input.includes('api.kite.trade/session/token')) {
        return new Response(
          JSON.stringify({ status: 'success', data: { access_token: 'kite_live_tok', user_id: 'ZD9988' } }),
          { status: 200 },
        );
      }
      if (input.includes('api.kite.trade/quote')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: {
              'NSE:NIFTY 50': {
                last_price: 24865.4,
                ohlc: { close: 24720.0 },
                depth: { buy: [{ price: 24864.9 }], sell: [{ price: 24865.8 }] },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (input.includes('api.stocknote.com/login')) {
        return new Response(
          JSON.stringify({ status: 'Success', sessionToken: 'samco_live_session_tok' }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const dhanRes = await connectUserBroker(
      env,
      'user_A',
      { brokerId: 'dhan', mode: 'manual', credentials: { clientId: '1100998877', accessToken: 'dhan_jwt_1234567890' } },
      'https://edge.test',
      mockFetch,
    );
    expect(dhanRes.status).toBe(200);
    expect(dhanRes.body.verified).toBe(true);

    const zerodhaRes = await connectUserBroker(
      env,
      'user_A',
      {
        brokerId: 'zerodha',
        mode: 'oauth',
        authCodeOrUrl: 'https://edge.test/api/brokers/oauth-callback?broker=zerodha&request_token=req_xyz_99',
        credentials: { apiKey: 'kite_key_1', apiSecret: 'kite_sec_1' },
      },
      'https://edge.test',
      mockFetch,
    );
    expect(zerodhaRes.status).toBe(200);
    expect(zerodhaRes.body.verified).toBe(true);

    const samcoRes = await connectUserBroker(
      env,
      'user_A',
      {
        brokerId: 'samco',
        mode: 'oauth',
        credentials: { userId: 'DP88991', password: 'SuperSecretPassword!', yob: '1994' },
      },
      'https://edge.test',
      mockFetch,
    );
    expect(samcoRes.status).toBe(200);
    expect(samcoRes.body.verified).toBe(true);
    const savedSamco = brokerStore.get('user_A:samco');
    const decSamco = await decryptBrokerCredentials(env, 'user_A', String(savedSamco?.encrypted_payload || ''));
    expect(decSamco?.accessToken).toBe('samco_live_session_tok');
    expect(decSamco?.password).toBeUndefined();

    // Set Zerodha as user_A's primary NSE Live Data broker and verify /api/market/quote uses it privately
    const tokenA = await signJwt(
      { sub: 'user_A', email: 'usera@edge.test', name: 'Trader A', iss: 'insiderview-cloud' },
      String(env.JWT_SECRET),
    );
    const primaryRes = await handleWorkerRequest(
      new Request('https://edge.test/api/brokers/set-primary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ brokerId: 'zerodha' }),
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(primaryRes.status).toBe(200);

    const nseQuoteRes = await handleWorkerRequest(
      new Request('https://edge.test/api/market/quote?provider=FYERS&symbol=NIFTY50&live=1', {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(nseQuoteRes.status).toBe(200);
    expect(nseQuoteRes.headers.get('Cache-Control')).toContain('private');
    const nseQuoteJson = (await nseQuoteRes.json()) as { ok: boolean; price: number; source?: string };
    expect(nseQuoteJson.ok).toBe(true);
    expect(nseQuoteJson.price).toBe(24865.4);
    expect(nseQuoteJson.source).toBe('personal_broker:zerodha');
  });

  it('renders all 8 Indian broker cards, opens broker connect sheet, and runs 2-step DELETE Account flow in MobileMenuScreen', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/auth/account') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true, deleted: true }), { status: 200 });
      }
      if (url.includes('/api/brokers/connections')) {
        return new Response(JSON.stringify({ ok: true, connections: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const onAccountDeleted = vi.fn();
    try {
      render(
        <MobileMenuScreen
          palette={TEST_PALETTE}
          cloudState={{
            serverUrl: 'https://edge.test',
            token: 'jwt_test_tok',
            user: { id: 'u1', email: 'trader@insiderview.app', displayName: 'Vishal' },
            deviceId: 'dev_1',
            autoSyncEnabled: true,
            syncing: false,
            lastSyncedAtMs: Date.now(),
            lastSyncError: null,
            tombstones: {},
          }}
          theme="dark"
          onChangeTheme={vi.fn()}
          hapticsEnabled={false}
          onToggleHaptics={vi.fn()}
          drawingsCount={2}
          indicatorsCount={1}
          alertsCount={1}
          favoritesCount={5}
          onSignOut={vi.fn()}
          onAccountDeleted={onAccountDeleted}
        />,
      );

      // Indian Brokers dropdown displays NSE Live Data wording and expands to show all 8 brokers
      const brokerToggle = screen.getByTestId('mobile-menu-indian-brokers-toggle');
      expect(screen.getByText('Connect for NSE Live Data')).toBeInTheDocument();
      expect(brokerToggle).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByTestId('mobile-broker-card-dhan')).not.toBeInTheDocument();

      fireEvent.click(brokerToggle);
      expect(brokerToggle).toHaveAttribute('aria-expanded', 'true');
      for (const id of ['dhan', 'upstox', 'fyers', 'zerodha', 'groww', 'samco', 'fivepaisa', 'sahi']) {
        expect(screen.getByTestId(`mobile-broker-card-${id}`)).toBeInTheDocument();
      }

      // Clicking Dhan opens the Direct Connect sheet
      fireEvent.click(screen.getByTestId('mobile-broker-card-dhan'));
      expect(screen.getByTestId('mobile-broker-connect-modal')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('mobile-broker-modal-close'));
      expect(screen.queryByTestId('mobile-broker-connect-modal')).not.toBeInTheDocument();

      // Legal & Disclaimer card renders Privacy Policy, Terms & Delete Account
      expect(screen.getByTestId('mobile-menu-legal-card')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-menu-privacy-btn')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-menu-terms-btn')).toBeInTheDocument();

      // 2-step Permanent Delete Account flow requires typing DELETE
      fireEvent.click(screen.getByTestId('mobile-delete-account-open-btn'));
      const confirmBtn = screen.getByTestId('mobile-delete-account-confirm-btn') as HTMLButtonElement;
      expect(confirmBtn.disabled).toBe(true);
      fireEvent.change(screen.getByTestId('mobile-delete-account-confirm-input'), { target: { value: 'DELETE' } });
      expect(confirmBtn.disabled).toBe(false);
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(onAccountDeleted).toHaveBeenCalledTimes(1);
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
