import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import http from 'node:http';

const openExternalMock = vi.fn(async (_url: string) => {});
vi.mock('electron', () => ({
  shell: {
    openExternal: (url: string) => openExternalMock(url),
  },
}));

import { parseBrokerDeepLink, runBrowserOAuthFlow } from '../../electron/brokers/oauth-loopback';
import { handleWorkerRequest } from '../../cloudflare/worker/src/index';
import { signJwt } from '../../cloudflare/worker/src/auth';
import type { D1DatabaseLike, WorkerEnv } from '../../cloudflare/worker/src/types';
import {
  disconnectUserBrokerAccount,
  fetchBrokerIntegrationRequests,
  fetchUserBrokerConnections,
  getLegalUrls,
  setPrimaryBrokerAccount,
  submitBrokerIntegrationRequest,
} from '../services/userBrokerClient';
import { MobileCoinDcxConnectModal } from '../mobile/MobileCoinDcxConnectModal';
import { MobileBrokerHubModal } from '../mobile/MobileBrokerHubModal';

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

function createBrokerRequestMockDb() {
  const requests = new Map<
    string,
    {
      broker_key: string;
      broker_name: string;
      vote_count: number;
      last_platform: string;
      created_at_ms: number;
      updated_at_ms: number;
    }
  >();
  const votes = new Set<string>();

  const db: D1DatabaseLike = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const stmt: ReturnType<D1DatabaseLike['prepare']> = {
        bind(...values: unknown[]) {
          bound = values;
          return stmt;
        },
        async first<T>() {
          if (query.includes('FROM broker_request_votes')) {
            const key = `${bound[0]}::${bound[1]}`;
            return (votes.has(key) ? { broker_key: bound[1] } : null) as T | null;
          }
          if (query.includes('FROM broker_integration_requests') && query.includes('WHERE broker_key = ?')) {
            const hit = requests.get(String(bound[0]));
            return (hit ?? null) as T | null;
          }
          return null as T | null;
        },
        async all<T>() {
          if (query.includes('FROM broker_integration_requests')) {
            const limit = Number(bound[0]) || 25;
            const rows = Array.from(requests.values())
              .sort((a, b) => b.vote_count - a.vote_count || b.updated_at_ms - a.updated_at_ms)
              .slice(0, limit);
            return { results: rows as T[], success: true };
          }
          return { results: [] as T[], success: true };
        },
        async run() {
          if (query.includes('INSERT OR IGNORE INTO broker_request_votes')) {
            votes.add(`${bound[0]}::${bound[1]}`);
          } else if (query.includes('INSERT INTO broker_integration_requests')) {
            const [brokerKey, brokerName, platform, createdAt, updatedAt] = bound as [
              string,
              string,
              string,
              number,
              number,
            ];
            const prev = requests.get(brokerKey);
            if (prev) {
              prev.vote_count += 1;
              prev.last_platform = platform;
              prev.updated_at_ms = updatedAt;
            } else {
              requests.set(brokerKey, {
                broker_key: brokerKey,
                broker_name: brokerName,
                vote_count: 1,
                last_platform: platform,
                created_at_ms: createdAt,
                updated_at_ms: updatedAt,
              });
            }
          }
          return { success: true };
        },
      };
      return stmt;
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      for (const s of stmts) await s.run();
      return [];
    },
  };

  return { db, requests, votes };
}

function httpGetText(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += String(chunk);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
      })
      .on('error', reject);
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  openExternalMock.mockClear();
  try {
    window.localStorage?.clear?.();
  } catch {
    // Node 24 without --localstorage-file
  }
});

describe('Bucket 4 — OAuth Loopback, D1 Broker Requests, Mobile CoinDCX Vela Tabs & Mobile Delta Connect', () => {
  it('parses valid insiderview:// broker deep links and rejects malformed or unsupported links', () => {
    expect(
      parseBrokerDeepLink('insiderview://broker-auth?broker=fyers&auth_code=AUTH_777&state=nonce42'),
    ).toEqual({
      broker: 'FYERS',
      authCode: 'AUTH_777',
      accessToken: undefined,
      accountId: undefined,
      state: 'nonce42',
      error: undefined,
    });

    expect(
      parseBrokerDeepLink('insiderview://broker-auth?broker=coindcx&token=TOK_1&account_id=ACC_9'),
    ).toEqual({
      broker: 'COINDCX',
      authCode: undefined,
      accessToken: 'TOK_1',
      accountId: 'ACC_9',
      state: undefined,
      error: undefined,
    });

    expect(parseBrokerDeepLink('insiderview://broker-auth?broker=exness&error=access_denied')).toEqual({
      broker: 'EXNESS',
      authCode: undefined,
      accessToken: undefined,
      accountId: undefined,
      state: undefined,
      error: 'access_denied',
    });

    expect(parseBrokerDeepLink('https://broker-auth?broker=fyers&auth_code=123')).toBeNull();
    expect(parseBrokerDeepLink('insiderview://other-route?broker=fyers&auth_code=123')).toBeNull();
    expect(parseBrokerDeepLink('insiderview://broker-auth?broker=unknown&auth_code=123')).toBeNull();
    expect(parseBrokerDeepLink('not a valid url')).toBeNull();
  });

  it('enforces CSRF state validation and resolves valid callbacks in runBrowserOAuthFlow', async () => {
    let capturedRedirectUri = '';
    let capturedState = '';

    // 1) CSRF mismatch returns HTTP 400 and error payload
    openExternalMock.mockImplementationOnce(async () => {
      const badUrl = `${capturedRedirectUri}?auth_code=STOLEN&state=wrong_state`;
      const res = await httpGetText(badUrl);
      expect(res.status).toBe(400);
      expect(res.body).toContain('Security Check Failed');
    });

    const mismatch = await runBrowserOAuthFlow({
      broker: 'FYERS',
      preferredRedirectUri: 'http://127.0.0.1:42931/callback/fyers',
      timeoutMs: 5_000,
      buildAuthUrl: (redirectUri, state) => {
        capturedRedirectUri = redirectUri;
        capturedState = state;
        return `https://api-t1.fyers.in/api/v3/generate-authcode?redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`;
      },
    });
    expect(mismatch.error).toContain('OAuth state mismatch');

    // 2) Valid state + auth_code resolves cleanly
    openExternalMock.mockImplementationOnce(async () => {
      const okUrl = `${capturedRedirectUri}?auth_code=LIVE_CODE_99&state=${capturedState}`;
      const res = await httpGetText(okUrl);
      expect(res.status).toBe(200);
      expect(res.body).toContain('FYERS Connected');
    });

    const success = await runBrowserOAuthFlow({
      broker: 'FYERS',
      preferredRedirectUri: 'http://127.0.0.1:42932/callback/fyers',
      timeoutMs: 5_000,
      buildAuthUrl: (redirectUri, state) => {
        capturedRedirectUri = redirectUri;
        capturedState = state;
        return `https://api-t1.fyers.in/api/v3/generate-authcode?redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`;
      },
    });
    expect(success).toEqual({
      broker: 'FYERS',
      authCode: 'LIVE_CODE_99',
      accessToken: undefined,
      accountId: undefined,
      state: capturedState,
    });
  });

  it('persists, deduplicates, and ranks community broker requests via D1 Worker endpoints and client helpers', async () => {
    const { db } = createBrokerRequestMockDb();
    const env: WorkerEnv = {
      DB: db,
      JWT_SECRET: 'bucket4-test-jwt-secret-32-chars-min',
      VAULT_MASTER_KEY: 'bucket4-test-vmk-secret-32-chars-min',
    };
    const jwtUser1 = await signJwt(
      { sub: 'u_alpha', email: 'alpha@test.dev', name: 'Alpha', iss: 'insiderview-cloud' },
      env.JWT_SECRET!,
    );
    const jwtUser2 = await signJwt(
      { sub: 'u_beta', email: 'beta@test.dev', name: 'Beta', iss: 'insiderview-cloud' },
      env.JWT_SECRET!,
    );

    const workerFetch: typeof fetch = async (input, init) => {
      const req = new Request(String(input), init);
      return handleWorkerRequest(req, env);
    };

    // Reject too-short name
    const invalid = await submitBrokerIntegrationRequest(
      'https://api.insiderview.dev',
      { brokerName: 'X', platform: 'desktop' },
      jwtUser1,
      workerFetch,
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toContain('at least 2 characters');

    // First vote by User 1
    const v1 = await submitBrokerIntegrationRequest(
      'https://api.insiderview.dev',
      { brokerName: 'Interactive Brokers', platform: 'desktop' },
      jwtUser1,
      workerFetch,
    );
    expect(v1.ok).toBe(true);
    expect(v1.alreadyVoted).toBe(false);
    expect(v1.request?.voteCount).toBe(1);
    expect(v1.request?.brokerKey).toBe('interactive-brokers');

    // Duplicate vote by User 1 does not double count
    const v1Dup = await submitBrokerIntegrationRequest(
      'https://api.insiderview.dev',
      { brokerName: 'interactive   brokers', platform: 'web' },
      jwtUser1,
      workerFetch,
    );
    expect(v1Dup.ok).toBe(true);
    expect(v1Dup.alreadyVoted).toBe(true);
    expect(v1Dup.request?.voteCount).toBe(1);

    // Vote by User 2 increments to 2
    const v2 = await submitBrokerIntegrationRequest(
      'https://api.insiderview.dev',
      { brokerName: 'Interactive Brokers', platform: 'mobile' },
      jwtUser2,
      workerFetch,
    );
    expect(v2.ok).toBe(true);
    expect(v2.alreadyVoted).toBe(false);
    expect(v2.request?.voteCount).toBe(2);

    // Vote for another broker by User 1 (1 vote)
    await submitBrokerIntegrationRequest(
      'https://api.insiderview.dev',
      { brokerName: 'Alice Blue', platform: 'web' },
      jwtUser1,
      workerFetch,
    );

    // GET /api/brokers/requests returns ranked list
    const top = await fetchBrokerIntegrationRequests('https://api.insiderview.dev', 10, workerFetch);
    expect(top.ok).toBe(true);
    expect(top.requests.map((r) => [r.brokerKey, r.voteCount])).toEqual([
      ['interactive-brokers', 2],
      ['alice-blue', 1],
    ]);

    // Verify helper URLs & client methods
    expect(getLegalUrls('https://api.insiderview.dev/')).toEqual({
      privacyUrl: 'https://api.insiderview.dev/privacy',
      termsUrl: 'https://api.insiderview.dev/terms',
      deleteAccountUrl: 'https://api.insiderview.dev/account-delete',
    });

    const mockApiFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/brokers/connections')) {
        return new Response(JSON.stringify({ ok: true, connections: [{ brokerId: 'dhan', connected: true }] }), {
          status: 200,
        });
      }
      if (String(url).includes('/api/brokers/set-primary') && init?.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, connections: [] }), { status: 200 });
      }
      if (String(url).includes('/api/brokers/disconnect') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true, connections: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });

    const conns = await fetchUserBrokerConnections('https://api.insiderview.dev', 'tok', mockApiFetch as unknown as typeof fetch);
    expect(conns).toHaveLength(1);
    const pri = await setPrimaryBrokerAccount('https://api.insiderview.dev', 'tok', 'dhan', mockApiFetch as unknown as typeof fetch);
    expect(pri.ok).toBe(true);
    const disc = await disconnectUserBrokerAccount('https://api.insiderview.dev', 'tok', 'dhan', mockApiFetch as unknown as typeof fetch);
    expect(disc.ok).toBe(true);
  });

  it('renders Vela Connect | Terms & Fees tabs and Where do I find my key guide in MobileCoinDcxConnectModal', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, caps: null }), { status: 200 }),
    );

    render(
      <MobileCoinDcxConnectModal
        open={true}
        palette={TEST_PALETTE}
        workerUrl="https://api.insiderview.dev"
        authToken="jwt-token"
        status={null}
        onUpdated={() => {}}
        onClose={() => {}}
      />,
    );

    // Default Connect tab shows inputs + key guide button
    expect(screen.getByTestId('coindcx-api-key-input')).toBeTruthy();
    expect(screen.queryByTestId('mobile-coindcx-where-key-content')).toBeNull();

    // Expand "Where do I find my key?"
    fireEvent.click(screen.getByTestId('mobile-coindcx-where-key-btn'));
    expect(screen.getByTestId('mobile-coindcx-where-key-content')).toBeTruthy();

    // Switch to Terms & Fees tab
    fireEvent.click(screen.getByTestId('mobile-coindcx-tab-terms'));
    expect(screen.getByTestId('mobile-coindcx-terms-view')).toBeTruthy();
    expect(screen.queryByTestId('coindcx-api-key-input')).toBeNull();

    // Switch back to Connect tab
    fireEvent.click(screen.getByTestId('mobile-coindcx-tab-connect'));
    expect(screen.getByTestId('coindcx-api-key-input')).toBeTruthy();
  });

  it('gates Mobile Delta Exchange behind allowCoinDcxRealTrading and connects + syncs broker requests when allowed', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/delta/status')) {
        return new Response(JSON.stringify({ ok: true, status: { connected: false, verified: false, maskedKey: null, environment: 'india', defaultLeverage: 5, connectedAtMs: null, updatedAtMs: null } }), {
          status: 200,
        });
      }
      if (url.includes('/api/delta/connect') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            message: 'Delta Exchange India connected & verified.',
            status: {
              connected: true,
              verified: true,
              maskedKey: 'dlta****99',
              environment: 'india',
              defaultLeverage: 10,
              connectedAtMs: Date.now(),
              updatedAtMs: Date.now(),
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/delta/disconnect') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes('/api/brokers/request') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            alreadyVoted: false,
            message: 'Recorded priority request for Shoonya (3 votes).',
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });

    // 1) Google Play build (allowCoinDcxRealTrading = false): Delta stays SOON & Play-safe preview
    const { rerender } = render(
      <MobileBrokerHubModal
        open={true}
        palette={TEST_PALETTE}
        workerUrl="https://api.insiderview.dev"
        authToken="jwt-token"
        brokerConnections={[]}
        allowCoinDcxRealTrading={false}
        coinDcxLiveStatus={null}
        onSelectIndianBroker={() => {}}
        onClose={() => {}}
      />,
    );

    expect(screen.getByTestId('mobile-hub-badge-delta').textContent).toBe('SOON');
    fireEvent.click(screen.getByTestId('mobile-hub-broker-card-delta'));
    expect(screen.getByTestId('mobile-broker-hub-preview')).toBeTruthy();
    expect(screen.queryByTestId('mobile-delta-connect-view')).toBeNull();
    expect(screen.getByText(/Google Play Build — Simulated Paper Only/i)).toBeTruthy();

    // 2) Direct APK build (allowCoinDcxRealTrading = true): Delta shows LIVE & opens real Connect sheet
    rerender(
      <MobileBrokerHubModal
        open={false}
        palette={TEST_PALETTE}
        workerUrl="https://api.insiderview.dev"
        authToken="jwt-token"
        brokerConnections={[]}
        allowCoinDcxRealTrading={true}
        coinDcxLiveStatus={null}
        onSelectIndianBroker={() => {}}
        onClose={() => {}}
      />,
    );
    rerender(
      <MobileBrokerHubModal
        open={true}
        palette={TEST_PALETTE}
        workerUrl="https://api.insiderview.dev"
        authToken="jwt-token"
        brokerConnections={[]}
        allowCoinDcxRealTrading={true}
        coinDcxLiveStatus={null}
        onSelectIndianBroker={() => {}}
        onClose={() => {}}
      />,
    );

    expect(screen.getByTestId('mobile-hub-badge-delta').textContent).toBe('LIVE');
    fireEvent.click(screen.getByTestId('mobile-hub-broker-card-delta'));
    expect(screen.getByTestId('mobile-delta-connect-view')).toBeTruthy();

    fireEvent.change(screen.getByTestId('mobile-delta-api-key'), { target: { value: 'dlta_live_key_99' } });
    fireEvent.change(screen.getByTestId('mobile-delta-api-secret'), { target: { value: 'dlta_live_secret_99' } });
    fireEvent.change(screen.getByTestId('mobile-delta-leverage'), { target: { value: '10' } });
    fireEvent.click(screen.getByTestId('mobile-delta-connect-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('mobile-delta-feedback').textContent).toContain('Delta Exchange India connected');
    });

    // Disconnect / Wipe keys works
    fireEvent.click(screen.getByTestId('mobile-delta-disconnect-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-delta-feedback').textContent).toContain('wiped from cloud vault');
    });

    // Back to hub & submit custom broker request -> syncs to Worker D1
    fireEvent.click(screen.getByTestId('mobile-delta-back-btn'));
    fireEvent.click(screen.getByTestId('mobile-broker-hub-request-toggle'));
    fireEvent.change(screen.getByTestId('mobile-broker-hub-request-input'), { target: { value: 'Shoonya' } });
    fireEvent.click(screen.getByTestId('mobile-broker-hub-request-submit'));

    await waitFor(() => {
      expect(screen.getByText(/Recorded priority request for Shoonya \(3 votes\)/i)).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.insiderview.dev/api/brokers/request',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
